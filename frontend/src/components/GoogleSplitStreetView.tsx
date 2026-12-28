import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronUp,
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
import { FloorPlan2D } from './FloorPlan2D';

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
}

export const GoogleSplitStreetView: React.FC<GoogleSplitStreetViewProps> = ({
  venue,
  graph,
  route,
  activePath,
  activeStepIdx,
  floorWalkVideo,
  dark = false,
  onSelectStep,
  onBackToFullMap,
  onSpeakStep,
  onShareRoute,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const stepStopTargetRef = useRef<number | null>(null);
  const reverseRafRef = useRef<number | null>(null);

  const [zoom, setZoom] = useState(1);
  const [isAutoWalking, setIsAutoWalking] = useState(false);
  const [warping, setWarping] = useState(false);
  const [progress, setProgress] = useState<number>(() =>
    route.steps.length > 1 ? activeStepIdx / (route.steps.length - 1) : 0,
  );

  const nodeMap = useMemo(() => {
    const m = new Map<string, GNode>();
    graph.nodes.forEach((n) => m.set(n.id, n));
    return m;
  }, [graph.nodes]);

  const activeStep = route.steps[activeStepIdx] ?? route.steps[0] ?? null;
  const originNode = nodeMap.get(route.from_node);
  const destNode = nodeMap.get(route.to_node);

  // Determine video start/end time bounds matching this route's start -> destination direction
  const videoRange = useMemo(() => {
    if (!floorWalkVideo || floorWalkVideo.durationSec <= 0.3) return null;
    const dur = floorWalkVideo.durationSec;
    const startStop = floorWalkVideo.stops.find((s) => s.nodeId === route.from_node);
    const endStop = floorWalkVideo.stops.find((s) => s.nodeId === route.to_node);
    let startSec = startStop ? startStop.timeSec : 0;
    let endSec = endStop ? endStop.timeSec : dur;
    if (Math.abs(endSec - startSec) < 0.8) {
      startSec = 0;
      endSec = dur;
    }
    return {
      startSec: Math.max(0, Math.min(dur, startSec)),
      endSec: Math.max(0, Math.min(dur, endSec)),
      isReverse: startSec > endSec,
      spanSec: Math.max(0.5, Math.abs(endSec - startSec)),
    };
  }, [floorWalkVideo, route.from_node, route.to_node]);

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

  // Sync activeStepIdx whenever progress crosses a step threshold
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

  // Seek video when video loads initially
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !videoRange) return;
    const onLoaded = () => {
      try {
        v.currentTime = videoRange.startSec;
      } catch {
        // Ignore seek before ready
      }
    };
    if (v.readyState >= 1) {
      onLoaded();
    } else {
      v.addEventListener('loadedmetadata', onLoaded, { once: true });
    }
    return () => v.removeEventListener('loadedmetadata', onLoaded);
  }, [videoRange]);

  // Real-time progress loop when video is playing forward
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !videoRange) return;
    let raf = 0;
    const tick = () => {
      if (!v.paused && !v.ended) {
        const cur = v.currentTime;
        const p = videoTimeToProgress(cur);
        setProgress(p);
        syncStepFromProgress(p);

        if (stepStopTargetRef.current !== null && cur >= stepStopTargetRef.current) {
          stepStopTargetRef.current = null;
          v.pause();
          setIsAutoWalking(false);
        } else if (!videoRange.isReverse && cur >= videoRange.endSec - 0.06) {
          v.pause();
          setProgress(1);
          setIsAutoWalking(false);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [videoRange, videoTimeToProgress, syncStepFromProgress]);

  // Reverse-playback & photo-only auto-walk timer
  useEffect(() => {
    if (!isAutoWalking) {
      if (reverseRafRef.current) {
        cancelAnimationFrame(reverseRafRef.current);
        reverseRafRef.current = null;
      }
      return;
    }

    if (videoRange && !videoRange.isReverse && videoRef.current) {
      const v = videoRef.current;
      stepStopTargetRef.current = null;
      if (progress >= 0.98) {
        v.currentTime = videoRange.startSec;
        setProgress(0);
      }
      v.playbackRate = 1.0;
      void v.play().catch(() => setIsAutoWalking(false));
      return;
    }

    // Reverse video playback OR still-photo smooth walk
    let lastTs = performance.now();
    const totalMs = videoRange ? videoRange.spanSec * 1000 : Math.max(4500, route.steps.length * 2400);
    const step = (now: number) => {
      const dt = now - lastTs;
      lastTs = now;
      setProgress((prev) => {
        const next = Math.min(1, prev + dt / totalMs);
        if (videoRef.current && videoRange) {
          videoRef.current.currentTime = progressToVideoTime(next);
        }
        syncStepFromProgress(next);
        if (next >= 1) {
          setIsAutoWalking(false);
        }
        return next;
      });
      reverseRafRef.current = requestAnimationFrame(step);
    };
    reverseRafRef.current = requestAnimationFrame(step);
    return () => {
      if (reverseRafRef.current) {
        cancelAnimationFrame(reverseRafRef.current);
        reverseRafRef.current = null;
      }
    };
  }, [isAutoWalking, videoRange, progress, progressToVideoTime, syncStepFromProgress, route.steps.length]);

  // Google Street View Floor Arrow ("^") Click: smoothly glide forward 1 step!
  const handleStepForward = () => {
    setWarping(true);
    window.setTimeout(() => setWarping(false), 320);

    if (videoRange && videoRef.current) {
      const v = videoRef.current;
      const stepDeltaSec = Math.max(1.2, Math.min(2.4, videoRange.spanSec / Math.max(4, route.steps.length * 2)));
      if (!videoRange.isReverse) {
        const cur = v.currentTime;
        const target = Math.min(videoRange.endSec, cur + stepDeltaSec);
        stepStopTargetRef.current = target;
        v.playbackRate = 1.35;
        void v.play().catch(() => {
          v.currentTime = target;
          const p = videoTimeToProgress(target);
          setProgress(p);
          syncStepFromProgress(p);
        });
      } else {
        const nextP = Math.min(1, progress + stepDeltaSec / videoRange.spanSec);
        v.currentTime = progressToVideoTime(nextP);
        setProgress(nextP);
        syncStepFromProgress(nextP);
      }
      return;
    }

    // Photo-based fallback: advance to next step with warp transition
    if (route.steps.length > 1) {
      const nextIdx = Math.min(route.steps.length - 1, activeStepIdx + 1);
      const nextP = nextIdx / (route.steps.length - 1);
      setProgress(nextP);
      if (route.steps[nextIdx]) onSelectStep(route.steps[nextIdx], nextIdx);
    }
  };

  const handleStepBackward = () => {
    setIsAutoWalking(false);
    stepStopTargetRef.current = null;
    videoRef.current?.pause();
    if (videoRange && videoRef.current) {
      const stepDeltaSec = Math.max(1.2, Math.min(2.4, videoRange.spanSec / Math.max(4, route.steps.length * 2)));
      const nextP = Math.max(0, progress - stepDeltaSec / videoRange.spanSec);
      videoRef.current.currentTime = progressToVideoTime(nextP);
      setProgress(nextP);
      syncStepFromProgress(nextP);
      return;
    }
    if (route.steps.length > 1) {
      const prevIdx = Math.max(0, activeStepIdx - 1);
      const prevP = prevIdx / (route.steps.length - 1);
      setProgress(prevP);
      if (route.steps[prevIdx]) onSelectStep(route.steps[prevIdx], prevIdx);
    }
  };

  const handleScrub = (nextP: number) => {
    setIsAutoWalking(false);
    stepStopTargetRef.current = null;
    videoRef.current?.pause();
    const clamped = Math.max(0, Math.min(1, nextP));
    setProgress(clamped);
    if (videoRef.current && videoRange) {
      videoRef.current.currentTime = progressToVideoTime(clamped);
    }
    syncStepFromProgress(clamped);
  };

  // Best still photo fallback when no floor walkthrough video is uploaded yet
  const fallbackPhotoUrl = useMemo(() => {
    const cur = activeStep?.photo_url || nodeMap.get(activeStep?.node_id || '')?.photo_url;
    if (cur) return mediaUrl(cur);
    for (const st of route.steps) {
      const u = st.photo_url || nodeMap.get(st.node_id)?.photo_url;
      if (u) return mediaUrl(u);
    }
    return null;
  }, [activeStep, nodeMap, route.steps]);

  const currentLevel = activeStep?.level ?? route.levels[0] ?? 0;

  return (
    <div className="flex flex-col h-full w-full overflow-hidden rounded-2xl bg-slate-950 ring-1 ring-slate-200/80 shadow-xl">
      {/* ================================================================= */}
      {/* TOP HALF (58%): GOOGLE STREET VIEW / WALKTHROUGH VIDEO STAGE      */}
      {/* ================================================================= */}
      <div className="relative h-[58%] min-h-[270px] w-full overflow-hidden bg-slate-950 select-none">
        {floorWalkVideo ? (
          <video
            ref={videoRef}
            src={floorWalkVideo.videoUrl}
            playsInline
            muted
            preload="auto"
            onClick={handleStepForward}
            style={{
              transform: `scale(${warping ? (zoom * 1.07).toFixed(3) : zoom.toFixed(2)})`,
            }}
            className={`h-full w-full object-cover cursor-pointer transition-transform duration-300 ${
              warping ? 'blur-[1.5px]' : ''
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
          <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-slate-900 to-slate-950 p-6 text-center text-slate-300">
            <div className="text-3xl mb-2">🎬</div>
            <div className="text-sm font-bold text-white">No Walkthrough Video Uploaded Yet</div>
            <p className="text-xs text-slate-400 max-w-xs mt-1">
              Upload a corridor video in Admin → Map Studio → <strong>Blueprint + Video Auto-Map</strong> to enable live Google Street View video walking here!
            </p>
          </div>
        )}

        {/* Top-Left Google Maps Translucent Route Info Card */}
        <div className="absolute top-3 left-3 z-20 max-w-[78%] sm:max-w-xs rounded-2xl bg-slate-950/85 backdrop-blur-md px-3.5 py-2.5 text-white ring-1 ring-white/15 shadow-2xl space-y-1">
          <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-cyan-300">
            <span className="truncate">
              From: {originNode?.name || 'Start'} → {destNode?.name || 'Destination'}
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
          <div className="text-xs font-extrabold text-white leading-snug">
            {activeStep?.instruction || 'Follow the corridor ahead'}
          </div>
          <div className="flex items-center gap-2 text-[10px] font-semibold text-slate-300">
            <span>
              {floorWalkVideo ? '🎬 Corridor Video Sync' : '📷 Street View'}
            </span>
            <span>·</span>
            <span>{formatLevel(currentLevel)}</span>
            <span>·</span>
            <span>{Math.round(progress * 100)}%</span>
          </div>
        </div>

        {/* Top-Right Share Button */}
        {onShareRoute && (
          <button
            type="button"
            onClick={onShareRoute}
            className="absolute top-3 right-3 z-20 inline-flex items-center gap-1.5 rounded-xl bg-slate-950/80 backdrop-blur-md px-3 py-2 text-xs font-bold text-white ring-1 ring-white/15 hover:bg-slate-900 shadow-lg"
          >
            <Share2 className="h-3.5 w-3.5 text-cyan-300" />
            <span className="hidden sm:inline">Share</span>
          </button>
        )}

        {/* Center-Bottom Google Street View Floating Perspective Floor Chevron ("^") */}
        {(floorWalkVideo || fallbackPhotoUrl) && (
          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={handleStepForward}
              disabled={progress >= 0.99 && !floorWalkVideo}
              className="group flex h-12 w-20 items-center justify-center rounded-full bg-white/85 backdrop-blur-sm shadow-2xl ring-2 ring-white/70 hover:bg-white hover:scale-105 active:scale-95 transition disabled:opacity-40"
              style={{ transform: 'perspective(180px) rotateX(34deg)' }}
              title="Click to walk forward down the corridor (Google Street View)"
            >
              <ChevronUp className="h-7 w-7 text-slate-900 stroke-[3]" />
            </button>
            <div className="flex items-center gap-1.5 rounded-full bg-slate-950/85 backdrop-blur-md px-2 py-1 ring-1 ring-white/15 shadow-lg">
              <button
                type="button"
                onClick={handleStepBackward}
                disabled={progress <= 0.01}
                className="rounded-full px-2 py-0.5 text-[11px] font-bold text-slate-200 hover:bg-white/15 disabled:opacity-35"
                title="Step backward"
              >
                ◀ Back
              </button>
              <button
                type="button"
                onClick={() => {
                  if (progress >= 0.98) {
                    handleScrub(0);
                    setIsAutoWalking(true);
                  } else {
                    setIsAutoWalking((p) => !p);
                  }
                }}
                className="inline-flex items-center gap-1 rounded-full bg-emerald-500 px-3 py-0.5 text-[11px] font-black text-slate-950 hover:bg-emerald-400 transition"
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

        {/* Bottom-Left Google Maps "← Back to route" Pill */}
        <button
          type="button"
          onClick={onBackToFullMap}
          className="absolute bottom-3 left-3 z-20 inline-flex items-center gap-1.5 rounded-full bg-slate-950/85 backdrop-blur-md px-3.5 py-2 text-xs font-extrabold text-white ring-1 ring-white/20 hover:bg-slate-900 shadow-lg"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Full Map</span>
        </button>

        {/* Bottom-Right Google Maps Zoom (+ / -) Controls */}
        <div className="absolute bottom-3 right-3 z-20 flex flex-col gap-1">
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
      </div>

      {/* ================================================================= */}
      {/* INTERACTIVE SYNC SCRUBBER BAR BETWEEN VIDEO & BLUEPRINT MAP       */}
      {/* ================================================================= */}
      <div className="flex items-center gap-2.5 bg-slate-900 px-3.5 py-1.5 border-y border-white/10">
        <span className="text-[10px] font-extrabold uppercase tracking-wider text-cyan-300 shrink-0">
          {originNode?.name || 'Start'}
        </span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.005}
          value={progress}
          onChange={(e) => handleScrub(Number(e.target.value))}
          aria-label="Walkthrough position along route"
          className="flex-1 h-1.5 accent-cyan-400 cursor-pointer"
        />
        <span className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-300 shrink-0">
          {destNode?.name || 'End'}
        </span>
      </div>

      {/* ================================================================= */}
      {/* BOTTOM HALF (42%): LIVE SYNCED 2D BLUEPRINT MAP + MOVING PEGMAN   */}
      {/* ================================================================= */}
      <div className="relative flex-1 min-h-[210px] w-full bg-white">
        <FloorPlan2D
          venue={venue}
          graph={graph}
          selectedLevel={currentLevel}
          selectedNodeId={activeStep?.node_id}
          startNodeId={route.from_node}
          endNodeId={route.to_node}
          routePath={activePath}
          walkerNodeId={activeStep?.node_id}
          walkerProgress={progress}
          isPlayingWalker={false}
          onSelectNode={(n) => {
            const idx = route.steps.findIndex((s) => s.node_id === n.id);
            if (idx >= 0) {
              const p = route.steps.length > 1 ? idx / (route.steps.length - 1) : 0;
              handleScrub(p);
            }
          }}
          dark={dark}
        />
      </div>
    </div>
  );
};
