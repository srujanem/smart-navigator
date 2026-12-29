import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  ChevronDown,
  ChevronUp,
  Clock,
  Film,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Share2,
  ShieldCheck,
  Volume2,
  X,
} from 'lucide-react';
import type { GNode, Graph, Route, Step, VenueDetail } from '../lib/types';
import { mediaUrl } from '../lib/api';
import { formatLevel } from '../lib/locationStore';
import {
  type BlurBox,
  detectPersonBlurRegions,
  renderPrivacyBlurredVideoFrame,
} from '../lib/videoPrivacyBlur';

export interface FloorWalkVideoData {
  videoUrl: string;
  durationSec: number;
  level: number;
  stops: { nodeId: string; name: string; timeSec: number }[];
}

export interface GoogleSplitStreetViewProps {
  venue: VenueDetail;
  graph: Graph;
  route: Route;
  activePath: string[];
  activeStepIdx: number;
  floorWalkVideo: FloorWalkVideoData | null;
  dark?: boolean;
  onSelectStep: (step: Step, idx: number) => void;
  onBackToFullMap: () => void;
  onSpeakStep?: (step: Step) => void;
  onShareRoute?: () => void;
  onUploadWalkVideo?: (file: File, durationSec: number) => Promise<void>;
  onRecheckLocation?: () => void;
  onSaveVideoStops?: (
    stops: { nodeId: string; name: string; timeSec: number }[],
  ) => Promise<void>;
  canTagTimestamps?: boolean;
}

function fmtSec(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Full-Screen Google Maps Street View Motion Player:
 * - Plays ONLY the exact part of the corridor video between Start and Destination.
 * - Automatically blurs people and faces live on canvas for privacy.
 * - Shows a clear Left / Right door banner as you reach your destination.
 * - Includes a 1-tap "I'm Lost" button and an optional admin "Tag Times" tool.
 */
export const GoogleSplitStreetView: React.FC<GoogleSplitStreetViewProps> = ({
  graph,
  route,
  activeStepIdx,
  floorWalkVideo,
  onSelectStep,
  onBackToFullMap,
  onSpeakStep,
  onShareRoute,
  onUploadWalkVideo,
  onRecheckLocation,
  onSaveVideoStops,
  canTagTimestamps = false,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const blurCanvasRef = useRef<HTMLCanvasElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const stepStopTargetRef = useRef<number | null>(null);
  const rafAnimRef = useRef<number | null>(null);

  // Privacy blur detection refs (hold last boxes briefly to avoid flicker)
  const detectedBoxesRef = useRef<{ boxes: BlurBox[]; updatedAt: number }>({
    boxes: [],
    updatedAt: 0,
  });
  const detectingRef = useRef(false);
  const lastDetectAtRef = useRef(0);

  const [zoom, setZoom] = useState(1);
  const [videoDuration, setVideoDuration] = useState<number>(floorWalkVideo?.durationSec ?? 0);
  const [isAutoWalking, setIsAutoWalking] = useState(false);
  const [isStepping, setIsStepping] = useState(false);
  const [warping, setWarping] = useState(false);
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const [progress, setProgress] = useState<number>(0);

  // Admin "Tag Times" state (unlocks full-video scrubbing while open)
  const [tagPanelOpen, setTagPanelOpen] = useState(false);
  const [tagRoomId, setTagRoomId] = useState<string>('');
  const [tagTimeSec, setTagTimeSec] = useState<number>(0);
  const [savingStop, setSavingStop] = useState(false);

  // Keep live zoom/warp readable inside the canvas render loop without restarting it
  const zoomRef = useRef(1);
  const warpingRef = useRef(false);
  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);
  useEffect(() => {
    warpingRef.current = warping;
  }, [warping]);

  const nodeMap = useMemo(() => {
    const m = new Map<string, GNode>();
    graph.nodes.forEach((n) => m.set(n.id, n));
    return m;
  }, [graph.nodes]);

  const activeStep = route.steps[activeStepIdx] ?? route.steps[0] ?? null;
  const originNode = nodeMap.get(route.from_node);
  const destNode = nodeMap.get(route.to_node);
  const currentLevel = activeStep?.level ?? route.levels[0] ?? 0;

  const floorPlaces = useMemo(
    () =>
      graph.nodes
        .filter((n) => n.is_place && n.level === currentLevel)
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name)),
    [graph.nodes, currentLevel],
  );

  // =========================================================================
  // STRICT LOCATION-ONLY VIDEO CLIPPING (No extra rooms before or after!)
  // =========================================================================
  const videoRange = useMemo(() => {
    if (!floorWalkVideo) return null;
    const dur = Math.max(0.6, videoDuration || floorWalkVideo.durationSec || 1);
    const sortedStops = [...floorWalkVideo.stops]
      .filter((s) => s.nodeId && Number.isFinite(s.timeSec))
      .sort((a, b) => a.timeSec - b.timeSec);

    const floorPlacesAll = graph.nodes.filter(
      (n) => n.is_place && n.level === (originNode?.level ?? currentLevel),
    );
    const axisIsX = (() => {
      if (floorPlacesAll.length < 2) return true;
      const xs = floorPlacesAll.map((n) => n.x);
      const ys = floorPlacesAll.map((n) => n.y);
      return Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys);
    })();

    const estimateRoomTimeSec = (nodeId: string): number | null => {
      const exact = sortedStops.find((s) => s.nodeId === nodeId);
      if (exact) return Math.max(0, Math.min(dur, exact.timeSec));

      const target = nodeMap.get(nodeId);
      if (!target) return null;

      // Interpolate between blueprint positions of tagged video stops
      const anchored = sortedStops
        .map((s) => ({ stop: s, node: nodeMap.get(s.nodeId) }))
        .filter((x): x is { stop: { nodeId: string; name: string; timeSec: number }; node: GNode } =>
          Boolean(x.node),
        );
      if (anchored.length >= 2) {
        let bestTime = anchored[0].stop.timeSec;
        let bestDist = Infinity;
        for (let i = 0; i < anchored.length - 1; i++) {
          const a = anchored[i];
          const b = anchored[i + 1];
          const dx = b.node.x - a.node.x;
          const dy = b.node.y - a.node.y;
          const lenSq = dx * dx + dy * dy;
          const t =
            lenSq > 0.01
              ? Math.max(
                  0,
                  Math.min(1, ((target.x - a.node.x) * dx + (target.y - a.node.y) * dy) / lenSq),
                )
              : 0;
          const px = a.node.x + dx * t;
          const py = a.node.y + dy * t;
          const d = Math.hypot(target.x - px, target.y - py);
          if (d < bestDist) {
            bestDist = d;
            bestTime = a.stop.timeSec + (b.stop.timeSec - a.stop.timeSec) * t;
          }
        }
        return Math.max(0, Math.min(dur, bestTime));
      }

      // Dominant hallway-axis proportion fallback across all rooms on this floor
      if (floorPlacesAll.length >= 2) {
        const coords = floorPlacesAll.map((n) => (axisIsX ? n.x : n.y));
        const minC = Math.min(...coords);
        const maxC = Math.max(...coords);
        const span = maxC - minC;
        if (span > 0.1) {
          const frac = Math.max(0, Math.min(1, ((axisIsX ? target.x : target.y) - minC) / span));
          return frac * dur;
        }
      }
      return null;
    };

    const estStart = estimateRoomTimeSec(route.from_node);
    const estEnd = estimateRoomTimeSec(route.to_node);
    let startSec = estStart !== null ? estStart : 0;
    let endSec = estEnd !== null ? estEnd : dur;

    if (Math.abs(endSec - startSec) < 0.6) {
      const center = (startSec + endSec) * 0.5;
      startSec = Math.max(0, center - 1.5);
      endSec = Math.min(dur, center + 1.5);
      if (endSec - startSec < 0.6) {
        startSec = 0;
        endSec = dur;
      }
    }

    const minSec = Math.max(0, Math.min(startSec, endSec));
    const maxSec = Math.min(dur, Math.max(startSec, endSec));
    return {
      dur,
      startSec,
      endSec,
      minSec,
      maxSec,
      isReverse: startSec > endSec,
      spanSec: Math.max(0.6, maxSec - minSec),
    };
  }, [floorWalkVideo, videoDuration, graph.nodes, nodeMap, route.from_node, route.to_node, originNode?.level, currentLevel]);

  // Left / Right door indicator near the destination
  const destDoorSide = useMemo<'left' | 'right' | null>(() => {
    const lastStep = route.steps[route.steps.length - 1];
    if (lastStep?.door_side === 'left' || lastStep?.door_side === 'right') {
      return lastStep.door_side;
    }
    const path = route.path;
    if (path && path.length >= 3) {
      const a = nodeMap.get(path[path.length - 3]);
      const b = nodeMap.get(path[path.length - 2]);
      const c = nodeMap.get(path[path.length - 1]);
      if (a && b && c) {
        // Screen-space Y increases downward, so positive cross product means turning right
        const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
        if (Math.abs(cross) > 0.25) return cross > 0 ? 'right' : 'left';
      }
    }
    return null;
  }, [route.steps, route.path, nodeMap]);

  const progressToVideoTime = useCallback(
    (p: number) => {
      if (!videoRange) return 0;
      const clamped = Math.max(0, Math.min(1, p));
      const raw = videoRange.startSec + (videoRange.endSec - videoRange.startSec) * clamped;
      return Math.max(videoRange.minSec, Math.min(videoRange.maxSec, raw));
    },
    [videoRange],
  );

  const videoTimeToProgress = useCallback(
    (t: number) => {
      if (!videoRange) return 0;
      const denom = videoRange.endSec - videoRange.startSec;
      if (Math.abs(denom) < 0.01) return 0;
      return Math.max(0, Math.min(1, (t - videoRange.startSec) / denom));
    },
    [videoRange],
  );

  const syncStepFromProgress = useCallback(
    (p: number) => {
      if (route.steps.length <= 1) return;
      const idx = Math.max(
        0,
        Math.min(route.steps.length - 1, Math.round(p * (route.steps.length - 1))),
      );
      if (idx !== activeStepIdx && route.steps[idx]) {
        onSelectStep(route.steps[idx], idx);
      }
    },
    [route.steps, activeStepIdx, onSelectStep],
  );

  const stopAllMotion = useCallback(() => {
    stepStopTargetRef.current = null;
    if (rafAnimRef.current !== null) {
      cancelAnimationFrame(rafAnimRef.current);
      rafAnimRef.current = null;
    }
    if (videoRef.current && !videoRef.current.paused) {
      videoRef.current.pause();
    }
    setIsAutoWalking(false);
    setIsStepping(false);
  }, []);

  // Initialize video metadata & strictly clamp to route start
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !floorWalkVideo) return;
    const onLoaded = () => {
      if (Number.isFinite(v.duration) && v.duration > 0.3) {
        setVideoDuration(v.duration);
      }
      const startT = videoRange ? videoRange.startSec : 0;
      try {
        v.currentTime = startT;
      } catch {
        // Ignore early seek
      }
      setProgress(0);
      setTagTimeSec(startT);
    };
    if (v.readyState >= 1) {
      onLoaded();
    } else {
      v.addEventListener('loadedmetadata', onLoaded, { once: true });
    }
    return () => v.removeEventListener('loadedmetadata', onLoaded);
  }, [floorWalkVideo?.videoUrl, route.from_node, route.to_node]);

  // Live privacy-blur canvas rendering loop + non-overlapping person detection every 160ms
  useEffect(() => {
    if (!floorWalkVideo) return;
    let raf = 0;
    let cancelled = false;

    const renderLoop = (now: number) => {
      if (cancelled) return;
      const v = videoRef.current;
      const canvas = blurCanvasRef.current;
      if (v && canvas && v.readyState >= 2) {
        // Trigger non-overlapping detection at most every 160ms
        if (!detectingRef.current && now - lastDetectAtRef.current >= 160) {
          detectingRef.current = true;
          lastDetectAtRef.current = now;
          void detectPersonBlurRegions(v, now)
            .then((boxes) => {
              if (cancelled) return;
              if (boxes.length > 0) {
                detectedBoxesRef.current = { boxes, updatedAt: performance.now() };
              } else if (performance.now() - detectedBoxesRef.current.updatedAt > 450) {
                detectedBoxesRef.current = { boxes: [], updatedAt: performance.now() };
              }
            })
            .finally(() => {
              detectingRef.current = false;
            });
        }

        const holdValid = performance.now() - detectedBoxesRef.current.updatedAt <= 450;
        const activeBoxes = holdValid ? detectedBoxesRef.current.boxes : [];
        const effZoom = warpingRef.current ? zoomRef.current * 1.06 : zoomRef.current;
        renderPrivacyBlurredVideoFrame(v, canvas, activeBoxes, effZoom);
      }
      raf = requestAnimationFrame(renderLoop);
    };

    raf = requestAnimationFrame(renderLoop);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [floorWalkVideo]);

  // Monitor forward <video> playback and strictly clamp to [minSec, maxSec]
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !videoRange) return;
    let raf = 0;
    const monitor = () => {
      if (!v.paused && !v.ended && !tagPanelOpen) {
        const cur = v.currentTime;
        if (cur < videoRange.minSec - 0.15) {
          v.currentTime = videoRange.minSec;
        }
        const p = videoTimeToProgress(cur);
        setProgress(p);
        syncStepFromProgress(p);

        if (stepStopTargetRef.current !== null && cur >= stepStopTargetRef.current - 0.04) {
          stepStopTargetRef.current = null;
          v.pause();
          setIsStepping(false);
          setIsAutoWalking(false);
        } else if (!videoRange.isReverse && cur >= videoRange.maxSec - 0.05) {
          stepStopTargetRef.current = null;
          v.pause();
          v.currentTime = videoRange.maxSec;
          setProgress(1);
          setIsStepping(false);
          setIsAutoWalking(false);
        }
      }
      raf = requestAnimationFrame(monitor);
    };
    raf = requestAnimationFrame(monitor);
    return () => cancelAnimationFrame(raf);
  }, [videoRange, tagPanelOpen, videoTimeToProgress, syncStepFromProgress]);

  // Smooth RAF glide for reverse walks & fallback stepping (strictly clamped to [minSec, maxSec])
  const animateProgressTo = useCallback(
    (fromP: number, toP: number, durationMs: number) => {
      if (rafAnimRef.current !== null) {
        cancelAnimationFrame(rafAnimRef.current);
      }
      setIsStepping(true);
      const startTime = performance.now();
      const clampedTo = Math.max(0, Math.min(1, toP));

      const frame = (now: number) => {
        const elapsed = now - startTime;
        const rawT = Math.min(1, elapsed / Math.max(120, durationMs));
        const eased = 1 - Math.pow(1 - rawT, 3);
        const curP = fromP + (clampedTo - fromP) * eased;
        setProgress(curP);
        if (videoRef.current && videoRange) {
          try {
            videoRef.current.currentTime = progressToVideoTime(curP);
          } catch {
            // Ignore transient seek error
          }
        }
        syncStepFromProgress(curP);
        if (rawT < 1) {
          rafAnimRef.current = requestAnimationFrame(frame);
        } else {
          rafAnimRef.current = null;
          setIsStepping(false);
          setIsAutoWalking(false);
        }
      };
      rafAnimRef.current = requestAnimationFrame(frame);
    },
    [videoRange, progressToVideoTime, syncStepFromProgress],
  );

  // Continuous Auto-Walk strictly from startSec to endSec
  useEffect(() => {
    if (!isAutoWalking || tagPanelOpen) return;
    if (videoRange && !videoRange.isReverse && videoRef.current) {
      const v = videoRef.current;
      stepStopTargetRef.current = null;
      if (progress >= 0.98) {
        v.currentTime = videoRange.startSec;
        setProgress(0);
      } else if (v.currentTime < videoRange.minSec || v.currentTime > videoRange.maxSec) {
        v.currentTime = progressToVideoTime(progress);
      }
      v.playbackRate = 1.0;
      void v.play().catch(() => {
        animateProgressTo(progress >= 0.98 ? 0 : progress, 1, videoRange.spanSec * 1000);
      });
      return;
    }

    const startP = progress >= 0.98 ? 0 : progress;
    const totalMs = videoRange
      ? Math.max(1200, videoRange.spanSec * (1 - startP) * 1000)
      : Math.max(3500, route.steps.length * 2200);
    animateProgressTo(startP, 1, totalMs);
    return () => {
      if (rafAnimRef.current !== null) {
        cancelAnimationFrame(rafAnimRef.current);
        rafAnimRef.current = null;
      }
    };
  }, [isAutoWalking, tagPanelOpen]);

  useEffect(() => {
    return () => {
      if (rafAnimRef.current !== null) cancelAnimationFrame(rafAnimRef.current);
    };
  }, []);

  // Clicking the floor arrow ("^") moves forward ONLY inside [minSec, maxSec]
  const handleStepForward = () => {
    if (tagPanelOpen) return;
    setWarping(true);
    window.setTimeout(() => setWarping(false), 320);

    if (videoRange && videoRef.current) {
      const v = videoRef.current;
      const stepSec = Math.max(1.0, Math.min(2.4, videoRange.spanSec / 5));

      if (!videoRange.isReverse) {
        let curT = v.currentTime;
        if (curT >= videoRange.maxSec - 0.1 || curT < videoRange.minSec - 0.1) {
          curT = videoRange.startSec;
          v.currentTime = curT;
          setProgress(0);
        }
        const baseT =
          stepStopTargetRef.current !== null && stepStopTargetRef.current > curT
            ? stepStopTargetRef.current
            : curT;
        const nextTarget = Math.min(videoRange.maxSec, baseT + stepSec);
        stepStopTargetRef.current = nextTarget;
        setIsStepping(true);
        v.playbackRate = 1.25;
        void v.play().catch(() => {
          stepStopTargetRef.current = null;
          animateProgressTo(videoTimeToProgress(curT), videoTimeToProgress(nextTarget), 900);
        });
      } else {
        const curP = progress >= 0.98 ? 0 : progress;
        const nextP = Math.min(1, curP + stepSec / videoRange.spanSec);
        animateProgressTo(curP, nextP, 950);
      }
      return;
    }

    if (route.steps.length > 1) {
      const nextIdx = activeStepIdx < route.steps.length - 1 ? activeStepIdx + 1 : 0;
      const nextP = nextIdx / (route.steps.length - 1);
      setProgress(nextP);
      if (route.steps[nextIdx]) onSelectStep(route.steps[nextIdx], nextIdx);
    }
  };

  const handleStepBackward = () => {
    stopAllMotion();
    if (videoRange && videoRef.current) {
      const stepSec = Math.max(1.0, Math.min(2.4, videoRange.spanSec / 5));
      const nextP = Math.max(0, progress - stepSec / videoRange.spanSec);
      animateProgressTo(progress, nextP, 700);
      return;
    }
    if (route.steps.length > 1) {
      const prevIdx = Math.max(0, activeStepIdx - 1);
      setProgress(prevIdx / (route.steps.length - 1));
      if (route.steps[prevIdx]) onSelectStep(route.steps[prevIdx], prevIdx);
    }
  };

  const handleScrub = (nextP: number) => {
    stopAllMotion();
    const clamped = Math.max(0, Math.min(1, nextP));
    setProgress(clamped);
    if (videoRef.current && videoRange) {
      try {
        videoRef.current.currentTime = progressToVideoTime(clamped);
      } catch {
        // Ignore
      }
    }
    syncStepFromProgress(clamped);
  };

  // Admin full-video scrub inside Tag Times panel
  const handleAdminFullScrub = (sec: number) => {
    stopAllMotion();
    const dur = Math.max(0.6, videoDuration || floorWalkVideo?.durationSec || 1);
    const clamped = Math.max(0, Math.min(dur, sec));
    setTagTimeSec(clamped);
    if (videoRef.current) {
      try {
        videoRef.current.currentTime = clamped;
      } catch {
        // Ignore
      }
    }
  };

  const handleSaveRoomTimestamp = async () => {
    if (!onSaveVideoStops || !floorWalkVideo || !tagRoomId) return;
    const room = nodeMap.get(tagRoomId);
    if (!room) return;
    setSavingStop(true);
    try {
      const filtered = floorWalkVideo.stops.filter((s) => s.nodeId !== tagRoomId);
      const nextStops = [
        ...filtered,
        {
          nodeId: room.id,
          name: room.name,
          timeSec: Math.round(tagTimeSec * 10) / 10,
        },
      ].sort((a, b) => a.timeSec - b.timeSec);
      await onSaveVideoStops(nextStops);
    } finally {
      setSavingStop(false);
    }
  };

  const handleLocalVideoFilePicked = async (file: File | undefined) => {
    if (!file || !onUploadWalkVideo) return;
    setUploadingVideo(true);
    try {
      const tmpUrl = URL.createObjectURL(file);
      const dur = await new Promise<number>((resolve) => {
        const tv = document.createElement('video');
        tv.preload = 'metadata';
        tv.src = tmpUrl;
        tv.onloadedmetadata = () => {
          const d = Number.isFinite(tv.duration) && tv.duration > 0.3 ? tv.duration : 15;
          URL.revokeObjectURL(tmpUrl);
          resolve(d);
        };
        tv.onerror = () => {
          URL.revokeObjectURL(tmpUrl);
          resolve(15);
        };
      });
      await onUploadWalkVideo(file, dur);
    } finally {
      setUploadingVideo(false);
    }
  };

  const fallbackPhotoUrl = useMemo(() => {
    const cur = activeStep?.photo_url || nodeMap.get(activeStep?.node_id || '')?.photo_url;
    if (cur) return mediaUrl(cur);
    for (const st of route.steps) {
      const u = st.photo_url || nodeMap.get(st.node_id)?.photo_url;
      if (u) return mediaUrl(u);
    }
    return null;
  }, [activeStep, nodeMap, route.steps]);

  const showDestDoorBanner =
    destDoorSide !== null &&
    (progress >= 0.75 || activeStepIdx >= route.steps.length - 1);

  return (
    <div className="relative h-full w-full overflow-hidden rounded-2xl bg-slate-950 select-none">
      {/* Hidden 1-Click Video Loader */}
      <input
        ref={uploadInputRef}
        type="file"
        accept="video/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          void handleLocalVideoFilePicked(f);
        }}
      />

      {/* FULL-SCREEN WALKTHROUGH VIDEO (Hidden source + Live Privacy Blur Canvas) */}
      {floorWalkVideo ? (
        <>
          <video
            ref={videoRef}
            src={floorWalkVideo.videoUrl}
            crossOrigin="anonymous"
            playsInline
            muted
            preload="auto"
            className="pointer-events-none absolute opacity-0 h-1 w-1"
          />
          <canvas
            ref={blurCanvasRef}
            onClick={handleStepForward}
            className="block h-full w-full cursor-pointer"
          />
        </>
      ) : fallbackPhotoUrl ? (
        <img
          src={fallbackPhotoUrl}
          alt={activeStep?.name || 'Corridor View'}
          onClick={handleStepForward}
          style={{
            transform: `scale(${warping ? (zoom * 1.12).toFixed(3) : zoom.toFixed(2)})`,
          }}
          className={`h-full w-full object-cover cursor-pointer transition-all duration-300 ${
            warping ? 'blur-[2px] brightness-110' : ''
          }`}
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-slate-900 to-slate-950 p-6 text-center text-white space-y-3">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-cyan-500/20 text-cyan-300 ring-1 ring-cyan-400/40">
            <Film className="h-7 w-7" />
          </div>
          <div>
            <div className="text-base font-extrabold">
              {canTagTimestamps && onUploadWalkVideo
                ? 'Add Hallway Walkthrough Video'
                : 'No Hallway Video for This Floor Yet'}
            </div>
            <p className="text-xs text-slate-400 max-w-sm mt-1">
              {canTagTimestamps && onUploadWalkVideo
                ? 'Upload a short hallway video so visitors can click the white arrow to walk forward. People are blurred automatically.'
                : 'Switch to the Floor Map below to follow clear room-to-room directions on the floor plan.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={onBackToFullMap}
              className="inline-flex items-center gap-2 rounded-xl bg-white px-5 py-2.5 text-xs font-black text-slate-950 shadow-lg hover:bg-slate-100 transition"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>Open Floor Map</span>
            </button>
            {canTagTimestamps && onUploadWalkVideo && (
              <button
                type="button"
                disabled={uploadingVideo}
                onClick={() => uploadInputRef.current?.click()}
                className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-400 to-cyan-400 px-5 py-2.5 text-xs font-black text-slate-950 shadow-lg hover:brightness-105 transition"
              >
                <Film className="h-4 w-4" />
                <span>{uploadingVideo ? 'Saving Video...' : 'Upload Hallway Video (.mp4)'}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Top-Left Route Info Card */}
      <div className="absolute top-3 left-3 z-20 max-w-[68%] sm:max-w-sm rounded-2xl bg-slate-950/85 backdrop-blur-md px-3.5 py-2.5 text-white ring-1 ring-white/15 shadow-2xl space-y-1">
        <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-cyan-300">
          <span className="truncate">
            {originNode?.name || 'Start'} → {destNode?.name || 'Destination'}
          </span>
          {activeStep && onSpeakStep && (
            <button
              type="button"
              onClick={() => onSpeakStep(activeStep)}
              className="rounded-lg bg-white/10 p-1 text-white hover:bg-white/20 shrink-0"
              title="Read step aloud"
            >
              <Volume2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <div className="text-xs sm:text-sm font-extrabold text-white leading-snug">
          {activeStep?.instruction || 'Tap the white arrow below to walk forward'}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[10px] font-semibold text-slate-300">
          <span>{formatLevel(currentLevel)}</span>
          <span>·</span>
          <span>
            {floorWalkVideo
              ? `${Math.round(progress * 100)}% of way`
              : `Step ${activeStepIdx + 1} of ${route.steps.length}`}
          </span>
          {isStepping ? (
            <span className="text-emerald-400 font-extrabold">● Walking...</span>
          ) : (
            <span className="text-cyan-200">Tap ^ arrow to move forward</span>
          )}
        </div>
      </div>

      {/* Top-Right Privacy Shield + Admin Video Controls */}
      <div className="absolute top-3 right-3 z-20 flex flex-wrap items-center justify-end gap-1.5 max-w-[46%]">
        {floorWalkVideo && (
          <span
            className="inline-flex items-center gap-1 rounded-xl bg-emerald-950/90 backdrop-blur-md px-2.5 py-2 text-[11px] font-bold text-emerald-300 ring-1 ring-emerald-400/40 shadow-lg"
            title="People and faces in this video are blurred automatically for privacy"
          >
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden md:inline">Faces Blurred</span>
          </span>
        )}
        {canTagTimestamps && floorWalkVideo && onSaveVideoStops && (
          <button
            type="button"
            onClick={() => {
              stopAllMotion();
              const nextOpen = !tagPanelOpen;
              setTagPanelOpen(nextOpen);
              if (nextOpen) {
                const startT = videoRange ? videoRange.startSec : 0;
                setTagTimeSec(videoRef.current?.currentTime ?? startT);
                if (!tagRoomId && floorPlaces.length > 0) {
                  setTagRoomId(route.from_node || floorPlaces[0].id);
                }
              }
            }}
            className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-bold ring-1 shadow-lg transition ${
              tagPanelOpen
                ? 'bg-amber-400 text-slate-950 ring-amber-300'
                : 'bg-slate-950/85 text-amber-300 ring-amber-400/35 hover:bg-slate-900'
            }`}
            title="Set the exact second each room appears in the video"
          >
            <Clock className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden sm:inline">Tag Times</span>
          </button>
        )}
        {canTagTimestamps && onUploadWalkVideo && (
          <button
            type="button"
            disabled={uploadingVideo}
            onClick={() => uploadInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-950/85 backdrop-blur-md px-2.5 py-2 text-xs font-bold text-emerald-300 ring-1 ring-emerald-400/35 hover:bg-slate-900 shadow-lg"
            title="Upload or replace this floor's hallway video"
          >
            <Film className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden lg:inline">
              {uploadingVideo ? 'Loading...' : floorWalkVideo ? 'Change Video' : 'Add Video'}
            </span>
          </button>
        )}
        {onShareRoute && (
          <button
            type="button"
            onClick={onShareRoute}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-950/85 backdrop-blur-md px-2.5 py-2 text-xs font-bold text-white ring-1 ring-white/15 hover:bg-slate-900 shadow-lg"
          >
            <Share2 className="h-3.5 w-3.5 text-cyan-300 shrink-0" />
            <span className="hidden lg:inline">Share</span>
          </button>
        )}
      </div>

      {/* ADMIN ROOM TIMESTAMP TAGGER BAR */}
      {tagPanelOpen && floorWalkVideo && (
        <div className="absolute bottom-12 left-3 right-3 z-30 mx-auto max-w-xl rounded-2xl bg-slate-950/95 backdrop-blur-md p-3.5 text-white ring-2 ring-amber-400/60 shadow-2xl space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-amber-300">
              Mark Room Time in Full Video ({fmtSec(tagTimeSec)} /{' '}
              {fmtSec(videoDuration || floorWalkVideo.durationSec)})
            </span>
            <button
              type="button"
              onClick={() => setTagPanelOpen(false)}
              className="rounded-lg bg-white/10 p-1 text-slate-200 hover:bg-white/20"
              aria-label="Close timestamp tagger"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <input
            type="range"
            min={0}
            max={Math.max(1, videoDuration || floorWalkVideo.durationSec)}
            step={0.1}
            value={tagTimeSec}
            onChange={(e) => handleAdminFullScrub(Number(e.target.value))}
            className="w-full h-1.5 accent-amber-400 cursor-pointer"
            aria-label="Scrub full video to mark room time"
          />
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={tagRoomId}
              onChange={(e) => setTagRoomId(e.target.value)}
              className="min-h-[38px] flex-1 rounded-xl bg-white px-3 py-1.5 text-xs font-bold text-slate-950"
              aria-label="Select room to tag"
            >
              {floorPlaces.map((rm) => {
                const existing = floorWalkVideo.stops.find((s) => s.nodeId === rm.id);
                return (
                  <option key={rm.id} value={rm.id}>
                    {rm.name}
                    {existing ? ` (saved ${fmtSec(existing.timeSec)})` : ''}
                  </option>
                );
              })}
            </select>
            <button
              type="button"
              disabled={savingStop || !tagRoomId}
              onClick={() => void handleSaveRoomTimestamp()}
              className="min-h-[38px] rounded-xl bg-emerald-500 px-3.5 py-1.5 text-xs font-black text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              {savingStop ? 'Saving...' : `Save Room Time (${fmtSec(tagTimeSec)})`}
            </button>
          </div>
        </div>
      )}

      {/* CENTER-BOTTOM LEFT/RIGHT DOOR BADGE + FLOOR MOTION ARROWS */}
      {!tagPanelOpen && (floorWalkVideo || fallbackPhotoUrl) && (
        <div className="absolute bottom-10 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-2">
          {showDestDoorBanner && destDoorSide && (
            <div className="whitespace-nowrap rounded-full bg-emerald-600 px-4 py-1.5 text-xs sm:text-sm font-black text-white shadow-2xl ring-2 ring-emerald-200">
              {destDoorSide === 'left'
                ? `← ${destNode?.name || 'Destination'} — Door on your LEFT`
                : `${destNode?.name || 'Destination'} — Door on your RIGHT →`}
            </div>
          )}

          {/* Primary Floating White Perspective Floor Arrow — Click to Move Video Further */}
          <button
            type="button"
            onClick={handleStepForward}
            className="group flex h-14 w-24 items-center justify-center rounded-full bg-white/90 backdrop-blur-sm shadow-2xl ring-2 ring-white hover:bg-white hover:scale-105 active:scale-95 transition"
            style={{ transform: 'perspective(180px) rotateX(34deg)' }}
            title="Click to move forward down the corridor"
          >
            <ChevronUp className="h-8 w-8 text-slate-950 stroke-[3.2]" />
          </button>

          {/* Compact Motion Controls: Back Arrow + Auto-Walk */}
          <div className="flex items-center gap-1.5 rounded-full bg-slate-950/85 backdrop-blur-md px-2.5 py-1.5 ring-1 ring-white/15 shadow-xl">
            <button
              type="button"
              onClick={handleStepBackward}
              disabled={progress <= 0.01}
              className="inline-flex items-center gap-0.5 rounded-full px-2.5 py-1 text-[11px] font-bold text-slate-200 hover:bg-white/15 disabled:opacity-35 transition"
              title="Move backward"
            >
              <ChevronDown className="h-3.5 w-3.5" />
              <span>Back</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (isAutoWalking) {
                  stopAllMotion();
                } else {
                  if (progress >= 0.98) handleScrub(0);
                  setIsAutoWalking(true);
                }
              }}
              className="inline-flex items-center gap-1 rounded-full bg-emerald-500 px-3.5 py-1 text-[11px] font-black text-slate-950 hover:bg-emerald-400 transition"
            >
              {isAutoWalking ? (
                <>
                  <Pause className="h-3 w-3" /> Pause
                </>
              ) : progress >= 0.98 ? (
                <>
                  <RotateCcw className="h-3 w-3" /> Replay
                </>
              ) : (
                <>
                  <Play className="h-3 w-3" /> Auto-Walk
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Bottom-Left "Floor Map" + "I'm Lost" Buttons */}
      <div className="absolute bottom-10 left-3 z-20 flex items-center gap-1.5">
        <button
          type="button"
          onClick={onBackToFullMap}
          className="inline-flex items-center gap-1.5 rounded-full bg-slate-950/85 backdrop-blur-md px-3.5 py-2 text-xs font-extrabold text-white ring-1 ring-white/20 hover:bg-slate-900 shadow-lg"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Floor Map</span>
        </button>
        {onRecheckLocation && (
          <button
            type="button"
            onClick={onRecheckLocation}
            className="inline-flex items-center gap-1.5 rounded-full bg-amber-400 px-3 py-2 text-xs font-black text-slate-950 shadow-lg hover:bg-amber-300 transition"
            title="Take a photo of the nearest door number to find your spot again"
          >
            <Camera className="h-3.5 w-3.5" />
            <span>I&apos;m Lost</span>
          </button>
        )}
      </div>

      {/* Bottom-Right Zoom (+ / -) Controls */}
      <div className="absolute bottom-10 right-3 z-20 flex flex-col gap-1">
        <button
          type="button"
          onClick={() => setZoom((z) => Math.min(2.2, +(z + 0.2).toFixed(2)))}
          className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-950/85 text-white ring-1 ring-white/20 hover:bg-slate-800 shadow"
          title="Zoom in"
        >
          <Plus className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => setZoom((z) => Math.max(1, +(z - 0.2).toFixed(2)))}
          className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-950/85 text-white ring-1 ring-white/20 hover:bg-slate-800 shadow"
          title="Zoom out"
        >
          <Minus className="h-4 w-4" />
        </button>
      </div>

      {/* Sleek Bottom Edge Route-Only Progress Scrubber */}
      <div className="absolute bottom-0 left-0 right-0 z-20 flex items-center gap-2 bg-slate-950/90 px-3 py-1.5 border-t border-white/10">
        <span className="text-[10px] font-bold text-cyan-300 truncate max-w-[110px]">
          {originNode?.name || 'Start'}
        </span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.005}
          value={progress}
          onChange={(e) => handleScrub(Number(e.target.value))}
          aria-label="Corridor video position"
          className="flex-1 h-1.5 accent-emerald-400 cursor-pointer"
        />
        <span className="text-[10px] font-bold text-emerald-300 truncate max-w-[110px]">
          {destNode?.name || 'End'}
        </span>
      </div>
    </div>
  );
};
