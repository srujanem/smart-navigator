import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Film,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Share2,
  Volume2,
} from 'lucide-react';
import type { GNode, Graph, Route, Step, VenueDetail } from '../lib/types';
import { mediaUrl } from '../lib/api';
import { formatLevel } from '../lib/locationStore';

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
}

/**
 * Full-Screen Google Maps Street View Motion Player:
 * - No split-screen clutter: 100% full-bleed walkthrough video / Street View motion stage.
 * - Clicking the floating white floor chevron ("^") smoothly glides the uploaded video forward
 *   down the corridor (just like clicking the road arrow in Google Street View!).
 * - Rapid clicks chain smoothly; supports forward & reverse corridor walks, Auto-Walk, Back, and Zoom.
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
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const stepStopTargetRef = useRef<number | null>(null);
  const rafAnimRef = useRef<number | null>(null);

  const [zoom, setZoom] = useState(1);
  const [videoDuration, setVideoDuration] = useState<number>(floorWalkVideo?.durationSec ?? 0);
  const [isAutoWalking, setIsAutoWalking] = useState(false);
  const [isStepping, setIsStepping] = useState(false);
  const [warping, setWarping] = useState(false);
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const [progress, setProgress] = useState<number>(0);

  const nodeMap = useMemo(() => {
    const m = new Map<string, GNode>();
    graph.nodes.forEach((n) => m.set(n.id, n));
    return m;
  }, [graph.nodes]);

  const activeStep = route.steps[activeStepIdx] ?? route.steps[0] ?? null;
  const originNode = nodeMap.get(route.from_node);
  const destNode = nodeMap.get(route.to_node);
  const currentLevel = activeStep?.level ?? route.levels[0] ?? 0;

  // Determine video start/end time bounds matching route direction (forward OR reverse)
  const videoRange = useMemo(() => {
    if (!floorWalkVideo) return null;
    const dur = Math.max(0.5, videoDuration || floorWalkVideo.durationSec || 1);
    const startStop = floorWalkVideo.stops.find((s) => s.nodeId === route.from_node);
    const endStop = floorWalkVideo.stops.find((s) => s.nodeId === route.to_node);
    let startSec = startStop ? Math.min(dur, Math.max(0, startStop.timeSec)) : 0;
    let endSec = endStop ? Math.min(dur, Math.max(0, endStop.timeSec)) : dur;
    if (Math.abs(endSec - startSec) < 0.8) {
      startSec = 0;
      endSec = dur;
    }
    return {
      startSec,
      endSec,
      isReverse: startSec > endSec,
      spanSec: Math.max(0.5, Math.abs(endSec - startSec)),
    };
  }, [floorWalkVideo, videoDuration, route.from_node, route.to_node]);

  const progressToVideoTime = useCallback(
    (p: number) => {
      if (!videoRange) return 0;
      const clamped = Math.max(0, Math.min(1, p));
      return videoRange.startSec + (videoRange.endSec - videoRange.startSec) * clamped;
    },
    [videoRange],
  );

  const videoTimeToProgress = useCallback(
    (t: number) => {
      if (!videoRange) return 0;
      return Math.max(
        0,
        Math.min(1, (t - videoRange.startSec) / (videoRange.endSec - videoRange.startSec)),
      );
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

  // Initialize video metadata & seek to route start when video loads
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
    };
    if (v.readyState >= 1) {
      onLoaded();
    } else {
      v.addEventListener('loadedmetadata', onLoaded, { once: true });
    }
    return () => v.removeEventListener('loadedmetadata', onLoaded);
  }, [floorWalkVideo?.videoUrl]);

  // Monitor native forward <video> playback so stepping stops crisply at target timestamp
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !videoRange) return;
    let raf = 0;
    const monitor = () => {
      if (!v.paused && !v.ended) {
        const cur = v.currentTime;
        const p = videoTimeToProgress(cur);
        setProgress(p);
        syncStepFromProgress(p);

        if (stepStopTargetRef.current !== null && cur >= stepStopTargetRef.current - 0.04) {
          stepStopTargetRef.current = null;
          v.pause();
          setIsStepping(false);
          setIsAutoWalking(false);
        } else if (!videoRange.isReverse && cur >= videoRange.endSec - 0.06) {
          stepStopTargetRef.current = null;
          v.pause();
          setProgress(1);
          setIsStepping(false);
          setIsAutoWalking(false);
        }
      }
      raf = requestAnimationFrame(monitor);
    };
    raf = requestAnimationFrame(monitor);
    return () => cancelAnimationFrame(raf);
  }, [videoRange, videoTimeToProgress, syncStepFromProgress]);

  // Smoothly animate reverse video OR stepped video movement via requestAnimationFrame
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
        // Smooth ease-out cubic like Google Street View glide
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
        }
      };
      rafAnimRef.current = requestAnimationFrame(frame);
    },
    [videoRange, progressToVideoTime, syncStepFromProgress],
  );

  // Continuous Auto-Walk playback (forward native <video>, reverse RAF, or photo steps)
  useEffect(() => {
    if (!isAutoWalking) return;
    if (videoRange && !videoRange.isReverse && videoRef.current) {
      const v = videoRef.current;
      stepStopTargetRef.current = null;
      if (progress >= 0.98) {
        v.currentTime = videoRange.startSec;
        setProgress(0);
      }
      v.playbackRate = 1.0;
      void v.play().catch(() => {
        // Fallback to RAF time-step if browser autoplay blocks native play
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
  }, [isAutoWalking]);

  // Cleanup RAF on unmount
  useEffect(() => {
    return () => {
      if (rafAnimRef.current !== null) cancelAnimationFrame(rafAnimRef.current);
    };
  }, []);

  // =========================================================================
  // CLICKING THE GOOGLE STREET VIEW FLOOR ARROW ("^") -> MOVE VIDEO FURTHER!
  // =========================================================================
  const handleStepForward = () => {
    setWarping(true);
    window.setTimeout(() => setWarping(false), 320);

    if (videoRange && videoRef.current) {
      const v = videoRef.current;
      const stepSec = Math.max(1.2, Math.min(2.6, videoRange.spanSec / 5));

      if (!videoRange.isReverse) {
        // If already at end, wrap smoothly to start and step forward
        let curT = v.currentTime;
        if (curT >= videoRange.endSec - 0.15 || curT < videoRange.startSec - 0.1) {
          curT = videoRange.startSec;
          v.currentTime = curT;
          setProgress(0);
        }
        // If already stepping forward, extend the target further (rapid-click Google Street View!)
        const baseT =
          stepStopTargetRef.current !== null && stepStopTargetRef.current > curT
            ? stepStopTargetRef.current
            : curT;
        const nextTarget = Math.min(videoRange.endSec, baseT + stepSec);
        stepStopTargetRef.current = nextTarget;
        setIsStepping(true);
        v.playbackRate = 1.25;
        void v.play().catch(() => {
          // If play() is rejected for any reason, still smoothly glide the video frame forward!
          stepStopTargetRef.current = null;
          animateProgressTo(videoTimeToProgress(curT), videoTimeToProgress(nextTarget), 900);
        });
      } else {
        // Smooth reverse corridor glide
        const curP = progress >= 0.98 ? 0 : progress;
        const nextP = Math.min(1, curP + stepSec / videoRange.spanSec);
        animateProgressTo(curP, nextP, 950);
      }
      return;
    }

    // Fallback when no video uploaded yet: step through route photos with Google warp motion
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
      const stepSec = Math.max(1.2, Math.min(2.6, videoRange.spanSec / 5));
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

      {/* FULL-SCREEN WALKTHROUGH VIDEO / STREET VIEW MOTION STAGE */}
      {floorWalkVideo ? (
        <video
          ref={videoRef}
          src={floorWalkVideo.videoUrl}
          playsInline
          muted
          preload="auto"
          onClick={handleStepForward}
          style={{
            transform: `scale(${warping ? (zoom * 1.06).toFixed(3) : zoom.toFixed(2)})`,
          }}
          className={`h-full w-full object-cover cursor-pointer transition-transform duration-300 ${
            warping ? 'blur-[1.2px]' : ''
          }`}
        />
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
            <div className="text-base font-extrabold">Load Corridor Walkthrough Video</div>
            <p className="text-xs text-slate-400 max-w-sm mt-1">
              Select your recorded hallway video so clicking the floor arrow (^) moves smoothly forward through the corridor just like Google Street View!
            </p>
          </div>
          {onUploadWalkVideo && (
            <button
              type="button"
              disabled={uploadingVideo}
              onClick={() => uploadInputRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-400 to-cyan-400 px-5 py-2.5 text-xs font-black text-slate-950 shadow-lg hover:brightness-105 transition"
            >
              <Film className="h-4 w-4" />
              <span>{uploadingVideo ? 'Saving Video...' : 'Select Walkthrough Video (.mp4)'}</span>
            </button>
          )}
        </div>
      )}

      {/* Top-Left Google Maps Translucent Route Card */}
      <div className="absolute top-3 left-3 z-20 max-w-[74%] sm:max-w-sm rounded-2xl bg-slate-950/85 backdrop-blur-md px-3.5 py-2.5 text-white ring-1 ring-white/15 shadow-2xl space-y-1">
        <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-cyan-300">
          <span className="truncate">
            {originNode?.name || 'Start'} → {destNode?.name || 'Destination'}
          </span>
          {activeStep && onSpeakStep && (
            <button
              type="button"
              onClick={() => onSpeakStep(activeStep)}
              className="rounded-lg bg-white/10 p-1 text-white hover:bg-white/20 shrink-0"
              title="Speak turn aloud"
            >
              <Volume2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <div className="text-xs sm:text-sm font-extrabold text-white leading-snug">
          {activeStep?.instruction || 'Click the floor arrow to walk forward'}
        </div>
        <div className="flex items-center gap-2 text-[10px] font-semibold text-slate-300">
          <span>{formatLevel(currentLevel)}</span>
          <span>·</span>
          <span>
            {floorWalkVideo
              ? `${Math.round(progress * 100)}% walked`
              : `Step ${activeStepIdx + 1}/${route.steps.length}`}
          </span>
          {isStepping && <span className="text-emerald-400 font-extrabold">● Moving...</span>}
        </div>
      </div>

      {/* Top-Right Share & Load/Replace Video Buttons */}
      <div className="absolute top-3 right-3 z-20 flex items-center gap-1.5">
        {onUploadWalkVideo && (
          <button
            type="button"
            disabled={uploadingVideo}
            onClick={() => uploadInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-950/85 backdrop-blur-md px-3 py-2 text-xs font-bold text-emerald-300 ring-1 ring-emerald-400/35 hover:bg-slate-900 shadow-lg"
            title="Load or replace this floor's corridor walkthrough video"
          >
            <Film className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">
              {uploadingVideo ? 'Loading...' : floorWalkVideo ? 'Change Video' : 'Load Video'}
            </span>
          </button>
        )}
        {onShareRoute && (
          <button
            type="button"
            onClick={onShareRoute}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-950/85 backdrop-blur-md px-3 py-2 text-xs font-bold text-white ring-1 ring-white/15 hover:bg-slate-900 shadow-lg"
          >
            <Share2 className="h-3.5 w-3.5 text-cyan-300" />
            <span className="hidden sm:inline">Share</span>
          </button>
        )}
      </div>

      {/* CENTER-BOTTOM GOOGLE STREET VIEW FLOOR MOTION ARROWS ("^" Forward & "v" Back) */}
      {(floorWalkVideo || fallbackPhotoUrl) && (
        <div className="absolute bottom-9 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-2">
          {/* Primary Floating White Perspective Floor Arrow — Click to Move Video Further! */}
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

      {/* Bottom-Left "← 2D Map" Button */}
      <button
        type="button"
        onClick={onBackToFullMap}
        className="absolute bottom-9 left-3 z-20 inline-flex items-center gap-1.5 rounded-full bg-slate-950/85 backdrop-blur-md px-3.5 py-2 text-xs font-extrabold text-white ring-1 ring-white/20 hover:bg-slate-900 shadow-lg"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        <span>2D Map</span>
      </button>

      {/* Bottom-Right Google Maps Zoom (+ / -) Controls */}
      <div className="absolute bottom-9 right-3 z-20 flex flex-col gap-1">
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

      {/* Sleek Bottom Edge Video Progress Scrubber */}
      <div className="absolute bottom-0 left-0 right-0 z-20 flex items-center gap-2 bg-slate-950/90 px-3 py-1.5 border-t border-white/10">
        <span className="text-[10px] font-bold text-cyan-300 truncate max-w-[90px]">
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
        <span className="text-[10px] font-bold text-emerald-300 truncate max-w-[90px]">
          {destNode?.name || 'End'}
        </span>
      </div>
    </div>
  );
};
