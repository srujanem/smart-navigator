import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Compass,
  Navigation,
  ScanLine,
  Volume2,
  X,
} from 'lucide-react';
import { mediaUrl } from '../lib/api';
import { formatLevel } from '../lib/locationStore';
import { computeOfflineRoute } from '../lib/offlineRouter';
import { matchTokensToFloorNode, scanLiveCameraDoorTokens } from '../lib/visionEngine';
import type { GNode, Graph, OCRBox, Route, Step, VenueDetail } from '../lib/types';

interface LiveCameraArModalProps {
  open: boolean;
  onClose: () => void;
  venue: VenueDetail;
  graph?: Graph | null;
  route: Route;
  activeStepIdx: number;
  onSelectStep: (step: Step, idx: number) => void;
  onSpeakStep?: (step: Step) => void;
  onRecenterAtNode?: (node: GNode) => void;
}

interface LiveSeenDoorState {
  node: GNode;
  matchedCode: string;
  box: OCRBox | null;
  isDestination: boolean;
  walkSide: 'left' | 'right' | 'straight' | 'behind';
  remainingMeters: number;
  actionText: string;
  subText: string;
  detectedAt: number;
}

function computeWallFacingGuidance(
  seenNode: GNode,
  destNode: GNode,
  graph: Graph,
  profile: Route['profile'],
): Omit<LiveSeenDoorState, 'node' | 'matchedCode' | 'box' | 'detectedAt'> {
  if (seenNode.id === destNode.id) {
    return {
      isDestination: true,
      walkSide: 'straight',
      remainingMeters: 0,
      actionText: `That's Your Room! (${seenNode.name})`,
      subText: 'You are standing right in front of your destination door.',
    };
  }

  let liveRoute: Route | null = null;
  try {
    liveRoute = computeOfflineRoute(graph, seenNode.id, destNode.id, profile);
  } catch {
    liveRoute = null;
  }

  const nodeMap = new Map<string, GNode>();
  graph.nodes.forEach((n) => nodeMap.set(n.id, n));

  const remainingMeters = liveRoute
    ? Math.max(1, Math.round(liveRoute.distance_m))
    : Math.max(1, Math.round(Math.hypot(destNode.x - seenNode.x, destNode.y - seenNode.y)));

  // Determine the user's forward camera vector (looking AT seenNode's door from the hallway)
  // and the hallway walking vector toward the next hop along liveRoute.
  let fx = 0;
  let fy = 0;
  let wx = 0;
  let wy = 0;

  if (liveRoute && liveRoute.path.length >= 2) {
    const hop1 = nodeMap.get(liveRoute.path[1]);
    const hop2 = liveRoute.path.length >= 3 ? nodeMap.get(liveRoute.path[2]) : null;

    if (hop1 && !hop1.is_place && hop2 && hop2.level === seenNode.level) {
      // Standard topology: seenNode (room) -> hop1 (corridor outside door) -> hop2 (down the corridor)
      fx = seenNode.x - hop1.x;
      fy = seenNode.y - hop1.y;
      wx = hop2.x - hop1.x;
      wy = hop2.y - hop1.y;
    } else if (hop1 && hop1.level === seenNode.level) {
      const sameFloor = graph.nodes.filter((n) => n.level === seenNode.level);
      const corridors = sameFloor.filter((n) => !n.is_place || n.kind === 'corridor');
      const pool = corridors.length >= 2 ? corridors : sameFloor;
      const cx = pool.reduce((s, n) => s + n.x, 0) / Math.max(1, pool.length);
      const cy = pool.reduce((s, n) => s + n.y, 0) / Math.max(1, pool.length);
      fx = seenNode.x - cx;
      fy = seenNode.y - cy;
      wx = hop1.x - seenNode.x;
      wy = hop1.y - seenNode.y;
    }
  }

  if (Math.hypot(wx, wy) < 0.4 && seenNode.level === destNode.level) {
    const sameFloor = graph.nodes.filter((n) => n.level === seenNode.level);
    const cx = sameFloor.reduce((s, n) => s + n.x, 0) / Math.max(1, sameFloor.length);
    const cy = sameFloor.reduce((s, n) => s + n.y, 0) / Math.max(1, sameFloor.length);
    fx = seenNode.x - cx;
    fy = seenNode.y - cy;
    wx = destNode.x - seenNode.x;
    wy = destNode.y - seenNode.y;
  }

  let walkSide: 'left' | 'right' | 'straight' | 'behind' = 'straight';
  const fMag = Math.hypot(fx, fy);
  const wMag = Math.hypot(wx, wy);

  if (fMag >= 0.35 && wMag >= 0.35) {
    const crossNorm = (fx * wy - fy * wx) / (fMag * wMag);
    const dotNorm = (fx * wx + fy * wy) / (fMag * wMag);
    if (Math.abs(crossNorm) < 0.28) {
      walkSide = dotNorm < -0.45 ? 'behind' : 'straight';
    } else {
      walkSide = crossNorm > 0 ? 'right' : 'left';
    }
  }

  // Check if destination is on another floor so we mention Stairs/Lift clearly
  const differentFloor = seenNode.level !== destNode.level;
  const transitStep = differentFloor
    ? liveRoute?.steps.find((s) => s.icon === 'lift' || s.icon === 'up' || s.icon === 'down')
    : undefined;
  const transitLabel =
    transitStep?.icon === 'lift'
      ? 'the Lift'
      : differentFloor
        ? 'the Stairs'
        : destNode.name;

  const targetPhrase = differentFloor
    ? `${transitLabel} (for ${destNode.name} on ${formatLevel(destNode.level)})`
    : destNode.name;

  const dirLabel =
    walkSide === 'left'
      ? 'Walk LEFT'
      : walkSide === 'right'
        ? 'Walk RIGHT'
        : walkSide === 'behind'
          ? 'Turn Around Behind You'
          : 'Walk Straight';

  return {
    isDestination: false,
    walkSide,
    remainingMeters,
    actionText: `${dirLabel} ${remainingMeters} m to ${differentFloor ? transitLabel : destNode.name}`,
    subText: `You're facing ${seenNode.name} — head toward ${targetPhrase}.`,
  };
}

export const LiveCameraArModal: React.FC<LiveCameraArModalProps> = ({
  open,
  onClose,
  venue,
  graph,
  route,
  activeStepIdx,
  onSelectStep,
  onSpeakStep,
  onRecenterAtNode,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanningRef = useRef(false);
  const lastAnnouncedNodeIdRef = useRef<string>('');

  const [camActive, setCamActive] = useState(false);
  const [camFallback, setCamFallback] = useState(false);
  const [heading, setHeading] = useState<number>(0);
  const [liveDoor, setLiveDoor] = useState<LiveSeenDoorState | null>(null);
  const [scanningPulse, setScanningPulse] = useState(false);

  const activeStep = route.steps[activeStepIdx] ?? route.steps[0];
  const isFinal = activeStepIdx >= route.steps.length - 1;

  const destNode = useMemo<GNode | null>(() => {
    if (!graph) return null;
    return graph.nodes.find((n) => n.id === route.to_node) ?? null;
  }, [graph, route.to_node]);

  const stopCam = useCallback(() => {
    setCamActive(false);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => {
    if (!open) {
      stopCam();
      setLiveDoor(null);
      lastAnnouncedNodeIdRef.current = '';
      return;
    }
    let cancelled = false;
    setCamFallback(false);
    if (navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices
        .getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
          audio: false,
        })
        .then((stream) => {
          if (cancelled) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          streamRef.current = stream;
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            void videoRef.current.play().catch(() => {});
          }
          setCamActive(true);
        })
        .catch(() => {
          if (!cancelled) setCamFallback(true);
        });
    } else {
      setCamFallback(true);
    }

    const onOrient = (ev: DeviceOrientationEvent) => {
      const wk = (ev as DeviceOrientationEvent & { webkitCompassHeading?: number })
        .webkitCompassHeading;
      if (typeof wk === 'number') setHeading(Math.round(wk));
      else if (typeof ev.alpha === 'number') setHeading(Math.round((360 - ev.alpha) % 360));
    };
    window.addEventListener('deviceorientation', onOrient, true);

    return () => {
      cancelled = true;
      window.removeEventListener('deviceorientation', onOrient, true);
      stopCam();
    };
  }, [open, stopCam]);

  // Continuous On-Device Door Number Scanner (~1.2x/sec, zero server uploads)
  useEffect(() => {
    if (!open || !camActive || !graph || !destNode) return;
    let cancelled = false;

    // Prioritize matching current active floor first, then all building nodes
    const activeLvl = activeStep?.level ?? destNode.level;
    const orderedNodes = [
      ...graph.nodes.filter((n) => n.level === activeLvl),
      ...graph.nodes.filter((n) => n.level !== activeLvl),
    ];

    const tick = async () => {
      if (cancelled || scanningRef.current || !videoRef.current) return;
      scanningRef.current = true;
      setScanningPulse(true);
      try {
        const ocr = await scanLiveCameraDoorTokens(videoRef.current);
        if (cancelled) return;

        if (ocr.tokens.length > 0) {
          const hit = matchTokensToFloorNode(ocr.tokens, orderedNodes);
          if (hit) {
            const guidance = computeWallFacingGuidance(
              hit.node,
              destNode,
              graph,
              route.profile,
            );
            setLiveDoor({
              node: hit.node,
              matchedCode: hit.matchedCode,
              box: ocr.boxes[0] ?? null,
              ...guidance,
              detectedAt: Date.now(),
            });

            if (lastAnnouncedNodeIdRef.current !== hit.node.id) {
              lastAnnouncedNodeIdRef.current = hit.node.id;
              if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
                try {
                  navigator.vibrate(guidance.isDestination ? [110, 60, 150] : [75]);
                } catch {
                  // Ignore vibration permission errors
                }
              }
            }
            return;
          }
        }

        // Expire stale door overlay after 6.5s of pointing elsewhere
        setLiveDoor((prev) =>
          prev && Date.now() - prev.detectedAt > 6500 ? null : prev,
        );
      } catch {
        // Ignore transient frame decode errors
      } finally {
        scanningRef.current = false;
        if (!cancelled) setScanningPulse(false);
      }
    };

    const intervalId = window.setInterval(() => {
      void tick();
    }, 820);

    // First scan shortly after camera stabilizes
    const firstTimer = window.setTimeout(() => {
      void tick();
    }, 450);

    return () => {
      cancelled = true;
      window.clearTimeout(firstTimer);
      window.clearInterval(intervalId);
    };
  }, [open, camActive, graph, destNode, activeStep?.level, route.profile]);

  if (!open || !activeStep) return null;

  const arrowRotDeg = liveDoor
    ? liveDoor.walkSide === 'left'
      ? -68
      : liveDoor.walkSide === 'right'
        ? 68
        : liveDoor.walkSide === 'behind'
          ? 180
          : 0
    : activeStep.icon === 'left'
      ? -44
      : activeStep.icon === 'right'
        ? 44
        : 0;

  const showArrived = liveDoor ? liveDoor.isDestination : isFinal;

  return (
    <div className="fixed inset-0 !m-0 z-50 h-[100dvh] w-screen bg-slate-950 text-white overflow-hidden select-none flex flex-col justify-between">
      {/* Live Camera Feed (or Reference Corridor Fallback if camera permission blocked) */}
      {!camFallback ? (
        <video
          ref={videoRef}
          muted
          playsInline
          autoPlay
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : activeStep.photo_url ? (
        <img
          src={mediaUrl(activeStep.photo_url)}
          alt={activeStep.name}
          className="absolute inset-0 h-full w-full object-cover opacity-80"
        />
      ) : null}

      <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/75 via-transparent to-black/85" />

      {/* Live Detected Door Number Bounding Box Highlight */}
      {liveDoor?.box && camActive && (
        <div
          style={{
            left: `${Math.round(liveDoor.box.x * 100)}%`,
            top: `${Math.round(liveDoor.box.y * 100)}%`,
            width: `${Math.max(10, Math.round(liveDoor.box.w * 100))}%`,
            height: `${Math.max(6, Math.round(liveDoor.box.h * 100))}%`,
          }}
          className="pointer-events-none absolute z-10 rounded-xl border-2 border-emerald-400 bg-emerald-400/15 shadow-[0_0_24px_rgba(52,211,153,0.7)] transition-all duration-200 flex items-start justify-start"
        >
          <span className="-mt-6 rounded-md bg-emerald-500 px-2 py-0.5 text-[10px] font-black text-slate-950 shadow">
            {liveDoor.node.name} ✓
          </span>
        </div>
      )}

      {/* Top AR HUD Bar */}
      <div className="relative z-20 p-3.5 safe-top-header flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 rounded-full bg-black/80 px-3.5 py-2 ring-1 ring-cyan-400/40 backdrop-blur-md">
          <Camera className="h-4 w-4 text-cyan-400 shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-extrabold text-white truncate">
              {camActive ? 'Point Camera at Any Door Sign' : 'AR Wayfinding HUD'}
            </div>
            <div className="text-[10px] text-cyan-200 truncate flex items-center gap-1.5">
              <span>
                {venue.name} · {formatLevel(liveDoor?.node.level ?? activeStep.level)}
              </span>
              {camActive && graph && (
                <span className="inline-flex items-center gap-1 text-emerald-300 font-bold">
                  <ScanLine className={`h-3 w-3 ${scanningPulse ? 'animate-pulse' : ''}`} />
                  {liveDoor ? `Saw ${liveDoor.node.name}` : 'Reading doors live'}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span className="inline-flex min-h-[40px] items-center gap-1 rounded-full bg-black/80 px-2.5 py-1.5 text-xs font-bold text-emerald-300 ring-1 ring-white/20">
            <Compass className="h-3.5 w-3.5" />
            {heading}°
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Live AR"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-black/85 text-white ring-1 ring-white/25 hover:bg-rose-600 transition"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Center Floating 3D AR Direction Beacon + Live Door-Read Banner */}
      <div className="relative z-20 flex flex-col items-center justify-center gap-4 px-4">
        {liveDoor ? (
          <div
            className={`rounded-3xl px-5 py-3.5 text-center ring-2 shadow-2xl backdrop-blur-md max-w-sm space-y-2 ${
              liveDoor.isDestination
                ? 'bg-emerald-950/90 ring-emerald-300 shadow-[0_0_40px_rgba(16,185,129,0.5)]'
                : 'bg-slate-950/90 ring-cyan-400 shadow-[0_0_38px_rgba(34,211,238,0.42)]'
            }`}
          >
            <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/20 px-3 py-0.5 text-[11px] font-black uppercase tracking-wider text-emerald-300 ring-1 ring-emerald-400/40">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Door Detected: {liveDoor.node.name}
            </div>
            <div className="font-display text-lg sm:text-xl font-extrabold text-white">
              {liveDoor.actionText}
            </div>
            <p className="text-xs font-medium text-cyan-100 leading-snug">
              {liveDoor.subText}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {!liveDoor.isDestination &&
                onRecenterAtNode &&
                liveDoor.node.id !== route.from_node && (
                  <button
                    type="button"
                    onClick={() => {
                      onRecenterAtNode(liveDoor.node);
                      onClose();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400 px-3.5 py-1.5 text-xs font-black text-slate-950 shadow hover:bg-emerald-300 transition"
                  >
                    <Navigation className="h-3.5 w-3.5" />
                    <span>Update Route From {liveDoor.node.name}</span>
                  </button>
                )}
              <button
                type="button"
                onClick={() => setLiveDoor(null)}
                className="rounded-full bg-white/10 px-3 py-1.5 text-[11px] font-bold text-slate-200 hover:bg-white/20 transition"
              >
                Scan Another Door
              </button>
            </div>
          </div>
        ) : (
          <div className="pointer-events-none rounded-3xl bg-slate-950/85 px-5 py-3 text-center ring-2 ring-cyan-400/75 shadow-[0_0_35px_rgba(34,211,238,0.35)] backdrop-blur-md max-w-sm">
            <div className="text-[11px] font-black uppercase tracking-widest text-cyan-300">
              Step {activeStepIdx + 1} of {route.steps.length}
              {activeStep.distance_m > 0 ? ` · ${Math.round(activeStep.distance_m)} m` : ''}
            </div>
            <div className="font-display text-lg sm:text-xl font-extrabold text-white mt-0.5">
              {activeStep.short_action || activeStep.name}
            </div>
            {activeStep.door_side && activeStep.door_side !== 'ahead' && (
              <div className="mt-1 inline-flex items-center gap-1 rounded-full bg-emerald-500/25 px-2.5 py-0.5 text-[11px] font-extrabold text-emerald-200 ring-1 ring-emerald-400/40">
                🚪 Target Door on {activeStep.door_side.toUpperCase()} Wall
              </div>
            )}
            {camActive && (
              <div className="mt-1.5 text-[11px] font-semibold text-slate-300">
                Tip: Point your camera at any nearby room number to check your exact spot live.
              </div>
            )}
          </div>
        )}

        {/* 3D Perspective Floating AR Floor Arrow */}
        {!showArrived ? (
          <div
            style={{
              transform: `perspective(360px) rotateX(50deg) rotateZ(${arrowRotDeg}deg)`,
            }}
            className="pointer-events-none flex flex-col items-center -space-y-4 drop-shadow-[0_6px_24px_rgba(34,211,238,0.95)] transition-transform duration-300"
          >
            {[0, 1, 2].map((i) => (
              <svg
                key={i}
                viewBox="0 0 80 42"
                style={{ animationDelay: `${i * 180}ms` }}
                className="h-12 w-24 animate-pulse"
              >
                <path
                  d="M12 34 L40 8 L68 34"
                  fill="none"
                  stroke={i === 2 ? '#ffffff' : '#22d3ee'}
                  strokeWidth="8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            ))}
          </div>
        ) : (
          <div className="pointer-events-none rounded-full bg-emerald-500 px-6 py-3 text-sm font-black uppercase tracking-wider text-slate-950 shadow-2xl ring-4 ring-emerald-200">
            🎯 You Have Arrived at {destNode?.name || activeStep.name}!
          </div>
        )}
      </div>

      {/* Bottom Reference Landmark PiP + Step Thumb Controls */}
      <div className="relative z-20 p-4 space-y-3">
        <div className="mx-auto max-w-md rounded-2xl bg-slate-950/90 p-3 ring-1 ring-white/20 backdrop-blur-md flex items-center gap-3">
          {activeStep.photo_url && (
            <img
              src={mediaUrl(activeStep.photo_url)}
              alt={activeStep.name}
              className="h-14 w-16 shrink-0 rounded-xl object-cover object-center ring-1 ring-cyan-400/40"
            />
          )}
          <div className="min-w-0 flex-1">
            <div className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-300">
              Current Step Instruction
            </div>
            <div className="text-xs font-bold text-white leading-snug line-clamp-2">
              {activeStep.instruction}
            </div>
          </div>
        </div>

        <div className="mx-auto max-w-md flex items-center gap-2">
          <button
            type="button"
            disabled={activeStepIdx <= 0}
            onClick={() => {
              const prev = Math.max(0, activeStepIdx - 1);
              onSelectStep(route.steps[prev], prev);
            }}
            className="flex-1 inline-flex items-center justify-center gap-1 rounded-2xl bg-white/15 py-3.5 text-xs font-extrabold text-white ring-1 ring-white/20 disabled:opacity-35"
          >
            <ChevronLeft className="h-4 w-4" />
            Prev
          </button>

          {onSpeakStep && (
            <button
              type="button"
              onClick={() => onSpeakStep(activeStep)}
              className="rounded-2xl bg-indigo-600 px-4 py-3.5 text-white shadow"
              aria-label="Speak direction"
            >
              <Volume2 className="h-4 w-4" />
            </button>
          )}

          <button
            type="button"
            disabled={isFinal}
            onClick={() => {
              const nxt = Math.min(route.steps.length - 1, activeStepIdx + 1);
              onSelectStep(route.steps[nxt], nxt);
            }}
            className="flex-[1.6] inline-flex items-center justify-center gap-1 rounded-2xl bg-gradient-to-r from-cyan-400 to-emerald-400 py-3.5 text-xs font-black text-slate-950 shadow-xl disabled:opacity-35"
          >
            <span>{isFinal ? 'Arrived ✓' : 'Next Step'}</span>
            {!isFinal && <ChevronRight className="h-4 w-4" />}
          </button>
        </div>
      </div>
    </div>
  );
};
