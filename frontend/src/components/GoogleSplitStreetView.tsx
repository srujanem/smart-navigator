import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpDown,
  Camera,
  ChevronDown,
  ChevronUp,
  Clock,
  Compass,
  Eye,
  Film,
  Footprints,
  Layers,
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
import {
  computeVideoMotionCurve,
  distanceFractionToVideoTime,
  videoTimeToDistanceFraction,
} from '../lib/videoMotionSync';

export interface FloorWalkVideoData {
  videoUrl: string;
  reverseVideoUrl?: string;
  reverseDurationSec?: number;
  durationSec: number;
  level: number;
  stops: { nodeId: string; name: string; timeSec: number }[];
  motionCurve?: number[];
}

export interface GoogleSplitStreetViewProps {
  venue: VenueDetail;
  graph: Graph;
  route: Route;
  activePath: string[];
  activeStepIdx: number;
  floorWalkVideo: FloorWalkVideoData | null;
  floorVideosByLevel?: Record<number, FloorWalkVideoData>;
  dark?: boolean;
  onSelectStep: (step: Step, idx: number) => void;
  onBackToFullMap: () => void;
  onSpeakStep?: (step: Step) => void;
  onShareRoute?: () => void;
  onUploadWalkVideo?: (
    file: File,
    durationSec: number,
    options?: { isReverse?: boolean; level?: number },
  ) => Promise<void>;
  onRecheckLocation?: () => void;
  onOpenLiveAr?: () => void;
  onSaveVideoStops?: (
    stops: { nodeId: string; name: string; timeSec: number }[],
    level?: number,
  ) => Promise<void>;
  canTagTimestamps?: boolean;
}

interface FloorSegment {
  segIdx: number;
  level: number;
  fromNodeId: string;
  toNodeId: string;
  firstStepIdx: number;
  lastStepIdx: number;
  nextLevel: number | null;
  nextTransitionKind: 'lift' | 'stairs' | null;
}

interface FloatingRoomOverlay {
  nodeId: string;
  name: string;
  side: 'left' | 'right';
  segProgress: number;
  isDestination: boolean;
  delta: number; // segProgress - currentProgress
}

function fmtSec(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Full-Screen Google Maps Live-View Motion Player:
 * 1. Cloud-streamed MP4/WebM support with live person/face privacy blur + CORS fallback.
 * 2. 3D glowing hallway floor walking line, turn arrows, and floating Left/Right room door pins.
 * 3. Two-way walking (smooth reverse stepping + optional Return Video + auto-flipped Left/Right door sides).
 * 4. Multi-floor video handoff (Ground Floor -> Stairs/Lift -> 2nd/3rd Floor video).
 */
export const GoogleSplitStreetView: React.FC<GoogleSplitStreetViewProps> = ({
  graph,
  route,
  activeStepIdx,
  floorWalkVideo,
  floorVideosByLevel,
  onSelectStep,
  onBackToFullMap,
  onSpeakStep,
  onShareRoute,
  onUploadWalkVideo,
  onRecheckLocation,
  onOpenLiveAr,
  onSaveVideoStops,
  canTagTimestamps = false,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const blurCanvasRef = useRef<HTMLCanvasElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const reverseUploadInputRef = useRef<HTMLInputElement>(null);
  const stepStopTargetRef = useRef<number | null>(null);
  const rafAnimRef = useRef<number | null>(null);
  const lastSeekWallMsRef = useRef<number>(0);

  // Privacy blur detection refs (hold last boxes briefly to avoid flicker)
  const detectedBoxesRef = useRef<{ boxes: BlurBox[]; updatedAt: number }>({
    boxes: [],
    updatedAt: 0,
  });
  const detectingRef = useRef(false);
  const lastDetectAtRef = useRef(0);

  const [zoom, setZoom] = useState(1);
  const [videoDuration, setVideoDuration] = useState<number>(0);
  const [isAutoWalking, setIsAutoWalking] = useState(false);
  const [isStepping, setIsStepping] = useState(false);
  const [warping, setWarping] = useState(false);
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const [progress, setProgress] = useState<number>(0);
  const [corsCanvasBlocked, setCorsCanvasBlocked] = useState(false);
  const [walkWithMe, setWalkWithMe] = useState(false);
  const [liveFootsteps, setLiveFootsteps] = useState(0);
  const [sensorNotice, setSensorNotice] = useState<string | null>(null);
  const [lazyMotionCurve, setLazyMotionCurve] = useState<number[] | undefined>(undefined);

  // Live compass + wrong-way turn-around alert state
  const [rawCompassDeg, setRawCompassDeg] = useState<number | null>(null);
  const rawCompassRef = useRef<number | null>(null);
  const [compassOffsetDeg, setCompassOffsetDeg] = useState<number>(0);
  const [wrongWayAngleDiff, setWrongWayAngleDiff] = useState<number | null>(null);
  const [dismissedWrongWayKey, setDismissedWrongWayKey] = useState<string>('');
  const wrongWayVibratedKeyRef = useRef<string>('');

  const progressRef = useRef(0);
  useEffect(() => {
    progressRef.current = progress;
  }, [progress]);

  // Admin "Tag Times" state (unlocks full-video scrubbing while open)
  const [tagPanelOpen, setTagPanelOpen] = useState(false);
  const [tagRoomId, setTagRoomId] = useState<string>('');
  const [tagTimeSec, setTagTimeSec] = useState<number>(0);
  const [savingStop, setSavingStop] = useState(false);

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

  // =========================================================================
  // UPGRADE 4: SPLIT MULTI-FLOOR ROUTE INTO CONTIGUOUS FLOOR SEGMENTS
  // =========================================================================
  const floorSegments = useMemo<FloorSegment[]>(() => {
    if (!route.steps || route.steps.length === 0) {
      const originLvl = nodeMap.get(route.from_node)?.level ?? route.levels[0] ?? 0;
      return [
        {
          segIdx: 0,
          level: originLvl,
          fromNodeId: route.from_node,
          toNodeId: route.to_node,
          firstStepIdx: 0,
          lastStepIdx: 0,
          nextLevel: null,
          nextTransitionKind: null,
        },
      ];
    }

    const raw: {
      level: number;
      firstStepIdx: number;
      lastStepIdx: number;
      fromNodeId: string;
      toNodeId: string;
    }[] = [];

    route.steps.forEach((st, idx) => {
      const prev = raw[raw.length - 1];
      if (!prev || prev.level !== st.level) {
        raw.push({
          level: st.level,
          firstStepIdx: idx,
          lastStepIdx: idx,
          fromNodeId: st.node_id,
          toNodeId: st.node_id,
        });
      } else {
        prev.lastStepIdx = idx;
        prev.toNodeId = st.node_id;
      }
    });

    return raw.map((seg, i) => {
      const nxt = raw[i + 1] ?? null;
      let kind: 'lift' | 'stairs' | null = null;
      if (nxt) {
        const bridgeStep = route.steps[nxt.firstStepIdx] ?? route.steps[seg.lastStepIdx];
        const endNode = nodeMap.get(seg.toNodeId);
        if (
          bridgeStep?.icon === 'lift' ||
          endNode?.kind.toLowerCase().includes('lift')
        ) {
          kind = 'lift';
        } else {
          kind = 'stairs';
        }
      }
      return {
        segIdx: i,
        level: seg.level,
        fromNodeId: seg.fromNodeId,
        toNodeId: seg.toNodeId,
        firstStepIdx: seg.firstStepIdx,
        lastStepIdx: seg.lastStepIdx,
        nextLevel: nxt ? nxt.level : null,
        nextTransitionKind: kind,
      };
    });
  }, [route.steps, route.from_node, route.to_node, route.levels, nodeMap]);

  const activeSeg = useMemo<FloorSegment>(() => {
    const found = floorSegments.find(
      (s) => activeStepIdx >= s.firstStepIdx && activeStepIdx <= s.lastStepIdx,
    );
    return found ?? floorSegments[0];
  }, [floorSegments, activeStepIdx]);

  const activeStep = route.steps[activeStepIdx] ?? route.steps[0] ?? null;
  const currentLevel = activeSeg.level;
  const segOriginNode = nodeMap.get(activeSeg.fromNodeId);
  const segDestNode = nodeMap.get(activeSeg.toNodeId);

  // Pick the video belonging to the active floor segment
  const activeFloorVideo = useMemo<FloorWalkVideoData | null>(() => {
    if (floorVideosByLevel && floorVideosByLevel[currentLevel]) {
      return floorVideosByLevel[currentLevel];
    }
    if (
      floorWalkVideo &&
      (floorWalkVideo.level === currentLevel || floorSegments.length === 1)
    ) {
      return floorWalkVideo;
    }
    return null;
  }, [floorVideosByLevel, currentLevel, floorWalkVideo, floorSegments.length]);

  // Check if a later floor segment DOES have a video when current floor doesn't
  const nextFloorWithVideo = useMemo<FloorSegment | null>(() => {
    if (activeFloorVideo || floorSegments.length <= 1 || !floorVideosByLevel) return null;
    for (let i = activeSeg.segIdx + 1; i < floorSegments.length; i++) {
      if (floorVideosByLevel[floorSegments[i].level]) {
        return floorSegments[i];
      }
    }
    return null;
  }, [activeFloorVideo, floorSegments, activeSeg.segIdx, floorVideosByLevel]);

  const floorPlaces = useMemo(
    () =>
      graph.nodes
        .filter((n) => n.is_place && n.level === currentLevel)
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name)),
    [graph.nodes, currentLevel],
  );

  // =========================================================================
  // WALKING-SPEED MOTION CURVE (AUTO-FIXES CAMERAMAN PAUSES & SPEED CHANGES)
  // =========================================================================
  useEffect(() => {
    if (!activeFloorVideo?.videoUrl) {
      setLazyMotionCurve(undefined);
      return;
    }
    if (activeFloorVideo.motionCurve && activeFloorVideo.motionCurve.length >= 3) {
      setLazyMotionCurve(undefined);
      return;
    }
    let cancelled = false;
    void computeVideoMotionCurve(activeFloorVideo.videoUrl, 28)
      .then((curve) => {
        if (!cancelled && curve && curve.length >= 3) {
          setLazyMotionCurve(curve);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeFloorVideo?.videoUrl, activeFloorVideo?.motionCurve]);

  const effMotionCurve = useMemo<number[] | undefined>(() => {
    if (activeFloorVideo?.motionCurve && activeFloorVideo.motionCurve.length >= 3) {
      return activeFloorVideo.motionCurve;
    }
    return lazyMotionCurve;
  }, [activeFloorVideo?.motionCurve, lazyMotionCurve]);

  // =========================================================================
  // UPGRADES 1 & 3: STRICT SEGMENT CLIPPING + TWO-WAY (FORWARD & REVERSE)
  // =========================================================================
  const estimatePrimaryTimeForNode = useCallback(
    (nodeId: string, baseDur: number): number | null => {
      if (!activeFloorVideo) return null;
      const dur = Math.max(0.6, baseDur);
      const sortedStops = [...activeFloorVideo.stops]
        .filter((s) => s.nodeId && Number.isFinite(s.timeSec))
        .sort((a, b) => a.timeSec - b.timeSec);

      const exact = sortedStops.find((s) => s.nodeId === nodeId);
      if (exact) return Math.max(0, Math.min(dur, exact.timeSec));

      const target = nodeMap.get(nodeId);
      if (!target) return null;

      const anchored = sortedStops
        .map((s) => ({ stop: s, node: nodeMap.get(s.nodeId) }))
        .filter(
          (
            x,
          ): x is {
            stop: { nodeId: string; name: string; timeSec: number };
            node: GNode;
          } => Boolean(x.node && x.node.level === currentLevel),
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
                  Math.min(
                    1,
                    ((target.x - a.node.x) * dx + (target.y - a.node.y) * dy) / lenSq,
                  ),
                )
              : 0;
          const px = a.node.x + dx * t;
          const py = a.node.y + dy * t;
          const d = Math.hypot(target.x - px, target.y - py);
          if (d < bestDist) {
            bestDist = d;
            const dA = videoTimeToDistanceFraction(a.stop.timeSec, dur, effMotionCurve);
            const dB = videoTimeToDistanceFraction(b.stop.timeSec, dur, effMotionCurve);
            const dInterp = dA + (dB - dA) * t;
            bestTime = distanceFractionToVideoTime(dInterp, dur, effMotionCurve);
          }
        }
        return Math.max(0, Math.min(dur, bestTime));
      }

      const floorAll = graph.nodes.filter(
        (n) => (n.is_place || n.kind === 'stairs' || n.kind === 'lift') && n.level === currentLevel,
      );
      if (floorAll.length >= 2) {
        const xs = floorAll.map((n) => n.x);
        const ys = floorAll.map((n) => n.y);
        const axisIsX = Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys);
        const coords = floorAll.map((n) => (axisIsX ? n.x : n.y));
        const minC = Math.min(...coords);
        const maxC = Math.max(...coords);
        const span = maxC - minC;
        if (span > 0.1) {
          const frac = Math.max(
            0,
            Math.min(1, ((axisIsX ? target.x : target.y) - minC) / span),
          );
          return distanceFractionToVideoTime(frac, dur, effMotionCurve);
        }
      }
      return null;
    },
    [activeFloorVideo, nodeMap, currentLevel, graph.nodes, effMotionCurve],
  );

  const videoPlan = useMemo(() => {
    if (!activeFloorVideo) return null;
    const baseDur = Math.max(0.6, activeFloorVideo.durationSec || videoDuration || 1);
    const estStart = estimatePrimaryTimeForNode(activeSeg.fromNodeId, baseDur);
    const estEnd = estimatePrimaryTimeForNode(activeSeg.toNodeId, baseDur);

    let pStart = estStart !== null ? estStart : 0;
    let pEnd = estEnd !== null ? estEnd : baseDur;

    if (Math.abs(pEnd - pStart) < 0.6) {
      const center = (pStart + pEnd) * 0.5;
      pStart = Math.max(0, center - 1.5);
      pEnd = Math.min(baseDur, center + 1.5);
      if (pEnd - pStart < 0.6) {
        pStart = 0;
        pEnd = baseDur;
      }
    }

    const walkingOpposite = pStart > pEnd;

    // If walking opposite direction AND admin uploaded a dedicated Return Video, play Return Video forward!
    if (walkingOpposite && activeFloorVideo.reverseVideoUrl && !tagPanelOpen) {
      const revDur = Math.max(
        0.6,
        videoDuration || activeFloorVideo.reverseDurationSec || baseDur,
      );
      const startFrac = Math.max(0, Math.min(1, 1 - pStart / baseDur));
      const endFrac = Math.max(0, Math.min(1, 1 - pEnd / baseDur));
      const rStart = startFrac * revDur;
      const rEnd = Math.max(rStart + 0.6, Math.min(revDur, endFrac * revDur));
      return {
        srcUrl: activeFloorVideo.reverseVideoUrl,
        usingReturnVideo: true,
        walkingOpposite: true,
        isReversePlayback: false,
        dur: revDur,
        startSec: rStart,
        endSec: rEnd,
        minSec: Math.min(rStart, rEnd),
        maxSec: Math.max(rStart, rEnd),
        spanSec: Math.max(0.6, Math.abs(rEnd - rStart)),
        primaryStartSec: pStart,
        primaryEndSec: pEnd,
        primaryBaseDur: baseDur,
      };
    }

    const liveDur = Math.max(0.6, videoDuration || baseDur);
    const scale = liveDur / baseDur;
    const startSec = Math.max(0, Math.min(liveDur, pStart * scale));
    const endSec = Math.max(0, Math.min(liveDur, pEnd * scale));
    const minSec = Math.min(startSec, endSec);
    const maxSec = Math.max(startSec, endSec);

    return {
      srcUrl: activeFloorVideo.videoUrl,
      usingReturnVideo: false,
      walkingOpposite,
      isReversePlayback: startSec > endSec,
      dur: liveDur,
      startSec,
      endSec,
      minSec,
      maxSec,
      spanSec: Math.max(0.6, maxSec - minSec),
      primaryStartSec: pStart,
      primaryEndSec: pEnd,
      primaryBaseDur: baseDur,
    };
  }, [
    activeFloorVideo,
    videoDuration,
    estimatePrimaryTimeForNode,
    activeSeg.fromNodeId,
    activeSeg.toNodeId,
    tagPanelOpen,
  ]);

  // =========================================================================
  // DIRECTION-AWARE LEFT / RIGHT DOOR SIDE & FLOATING ROOM TAGS (UPGRADES 2 & 3)
  // =========================================================================
  const floorCorridorCenter = useMemo(() => {
    const floorNodes = graph.nodes.filter((n) => n.level === currentLevel);
    const corridors = floorNodes.filter((n) => !n.is_place || n.kind === 'corridor');
    const pool = corridors.length >= 2 ? corridors : floorNodes;
    if (pool.length === 0) return { cx: 0, cy: 0 };
    const cx = pool.reduce((s, n) => s + n.x, 0) / pool.length;
    const cy = pool.reduce((s, n) => s + n.y, 0) / pool.length;
    return { cx, cy };
  }, [graph.nodes, currentLevel]);

  // Computes true Left/Right side of any room relative to the visitor's actual walking vector!
  const computeSideRelativeToWalk = useCallback(
    (room: GNode): 'left' | 'right' | null => {
      if (!segOriginNode || !segDestNode) return null;
      let dx = segDestNode.x - segOriginNode.x;
      let dy = segDestNode.y - segOriginNode.y;

      // If start & end are directly across the same hallway spot, fall back to last route edge vector
      if (Math.hypot(dx, dy) < 1.2) {
        const segSteps = route.steps.slice(activeSeg.firstStepIdx, activeSeg.lastStepIdx + 1);
        if (segSteps.length >= 2) {
          const a = nodeMap.get(segSteps[0].node_id);
          const b = nodeMap.get(segSteps[segSteps.length - 1].node_id);
          if (a && b) {
            dx = b.x - a.x;
            dy = b.y - a.y;
          }
        }
      }
      if (Math.hypot(dx, dy) < 0.4) return null;

      // Project along dominant hallway axis so cross-corridor room offset doesn't skew the hallway heading
      const dominantX = Math.abs(dx) >= Math.abs(dy);
      const hDx = dominantX ? Math.sign(dx) : 0;
      const hDy = dominantX ? 0 : Math.sign(dy);

      const rx = room.x - floorCorridorCenter.cx;
      const ry = room.y - floorCorridorCenter.cy;
      // In screen coordinates (+X right, +Y down), positive cross = RIGHT hand, negative = LEFT hand
      const cross = hDx * ry - hDy * rx;
      if (Math.abs(cross) < 0.35) return null;
      return cross > 0 ? 'right' : 'left';
    },
    [
      segOriginNode,
      segDestNode,
      route.steps,
      activeSeg.firstStepIdx,
      activeSeg.lastStepIdx,
      nodeMap,
      floorCorridorCenter.cx,
      floorCorridorCenter.cy,
    ],
  );

  const destDoorSide = useMemo<'left' | 'right' | null>(() => {
    if (segDestNode && segDestNode.is_place) {
      const vecSide = computeSideRelativeToWalk(segDestNode);
      if (vecSide) return vecSide;
    }
    const segLastStep = route.steps[activeSeg.lastStepIdx];
    if (segLastStep?.door_side === 'left' || segLastStep?.door_side === 'right') {
      return segLastStep.door_side;
    }
    return null;
  }, [segDestNode, computeSideRelativeToWalk, route.steps, activeSeg.lastStepIdx]);

  // Build floating AR room tags along the current hallway segment
  const floatingRoomOverlays = useMemo<FloatingRoomOverlay[]>(() => {
    if (tagPanelOpen || floorPlaces.length === 0) return [];
    const results: FloatingRoomOverlay[] = [];

    for (const rm of floorPlaces) {
      if (rm.id === activeSeg.fromNodeId && progress > 0.14) continue;
      const side = computeSideRelativeToWalk(rm);
      if (!side) continue;

      let segP: number | null = null;
      if (videoPlan) {
        const rmTime = estimatePrimaryTimeForNode(rm.id, videoPlan.primaryBaseDur);
        if (rmTime !== null) {
          const sDist = videoTimeToDistanceFraction(
            videoPlan.primaryStartSec,
            videoPlan.primaryBaseDur,
            effMotionCurve,
          );
          const eDist = videoTimeToDistanceFraction(
            videoPlan.primaryEndSec,
            videoPlan.primaryBaseDur,
            effMotionCurve,
          );
          const rDist = videoTimeToDistanceFraction(
            rmTime,
            videoPlan.primaryBaseDur,
            effMotionCurve,
          );
          const denom = eDist - sDist;
          if (Math.abs(denom) > 0.015) {
            const rawP = (rDist - sDist) / denom;
            if (rawP >= -0.06 && rawP <= 1.08) {
              segP = Math.max(0, Math.min(1, rawP));
            }
          }
        }
      } else if (segOriginNode && segDestNode) {
        const dx = segDestNode.x - segOriginNode.x;
        const dy = segDestNode.y - segOriginNode.y;
        const lenSq = dx * dx + dy * dy;
        if (lenSq > 1) {
          const rawP = ((rm.x - segOriginNode.x) * dx + (rm.y - segOriginNode.y) * dy) / lenSq;
          if (rawP >= -0.05 && rawP <= 1.06) {
            segP = Math.max(0, Math.min(1, rawP));
          }
        }
      }

      if (segP === null) continue;
      const delta = segP - progress;
      const isDest = rm.id === activeSeg.toNodeId;
      // Show nearby doors ahead/beside the walker (and always show destination once within 30%)
      if ((delta >= -0.08 && delta <= 0.26) || (isDest && progress >= 0.7)) {
        results.push({
          nodeId: rm.id,
          name: rm.name,
          side,
          segProgress: segP,
          isDestination: isDest,
          delta,
        });
      }
    }

    // Sort closest to walker first; keep at most 1 left + 1 right so video never gets cluttered
    results.sort((a, b) => {
      if (a.isDestination !== b.isDestination) return a.isDestination ? -1 : 1;
      return Math.abs(a.delta) - Math.abs(b.delta);
    });

    const picked: FloatingRoomOverlay[] = [];
    let hasLeft = false;
    let hasRight = false;
    for (const item of results) {
      if (item.side === 'left' && !hasLeft) {
        hasLeft = true;
        picked.push(item);
      } else if (item.side === 'right' && !hasRight) {
        hasRight = true;
        picked.push(item);
      }
      if (hasLeft && hasRight) break;
    }
    return picked;
  }, [
    tagPanelOpen,
    floorPlaces,
    activeSeg.fromNodeId,
    activeSeg.toNodeId,
    progress,
    computeSideRelativeToWalk,
    videoPlan,
    effMotionCurve,
    estimatePrimaryTimeForNode,
    segOriginNode,
    segDestNode,
  ]);

  // Determine 3D floor path turn direction ('straight' | 'left' | 'right')
  const floorPathDirection = useMemo<'straight' | 'left' | 'right'>(() => {
    if (progress >= 0.74 && destDoorSide) {
      return destDoorSide;
    }
    if (activeStep?.icon === 'left') return 'left';
    if (activeStep?.icon === 'right') return 'right';
    return 'straight';
  }, [progress, destDoorSide, activeStep?.icon]);

  const progressToVideoTime = useCallback(
    (p: number) => {
      if (!videoPlan) return 0;
      const clamped = Math.max(0, Math.min(1, p));
      if (!videoPlan.usingReturnVideo && effMotionCurve && effMotionCurve.length >= 3) {
        const dStart = videoTimeToDistanceFraction(
          videoPlan.startSec,
          videoPlan.dur,
          effMotionCurve,
        );
        const dEnd = videoTimeToDistanceFraction(
          videoPlan.endSec,
          videoPlan.dur,
          effMotionCurve,
        );
        const dCur = dStart + (dEnd - dStart) * clamped;
        const warped = distanceFractionToVideoTime(dCur, videoPlan.dur, effMotionCurve);
        return Math.max(videoPlan.minSec, Math.min(videoPlan.maxSec, warped));
      }
      const raw = videoPlan.startSec + (videoPlan.endSec - videoPlan.startSec) * clamped;
      return Math.max(videoPlan.minSec, Math.min(videoPlan.maxSec, raw));
    },
    [videoPlan, effMotionCurve],
  );

  const videoTimeToProgress = useCallback(
    (t: number) => {
      if (!videoPlan) return 0;
      if (!videoPlan.usingReturnVideo && effMotionCurve && effMotionCurve.length >= 3) {
        const dStart = videoTimeToDistanceFraction(
          videoPlan.startSec,
          videoPlan.dur,
          effMotionCurve,
        );
        const dEnd = videoTimeToDistanceFraction(
          videoPlan.endSec,
          videoPlan.dur,
          effMotionCurve,
        );
        const denomD = dEnd - dStart;
        if (Math.abs(denomD) > 0.008) {
          const dCur = videoTimeToDistanceFraction(t, videoPlan.dur, effMotionCurve);
          return Math.max(0, Math.min(1, (dCur - dStart) / denomD));
        }
      }
      const denom = videoPlan.endSec - videoPlan.startSec;
      if (Math.abs(denom) < 0.01) return 0;
      return Math.max(0, Math.min(1, (t - videoPlan.startSec) / denom));
    },
    [videoPlan, effMotionCurve],
  );

  // =========================================================================
  // LIVE COMPASS + GYROSCOPE TURN-AROUND / WRONG-WAY ALERT
  // =========================================================================
  const expectedBearingDeg = useMemo<number | null>(() => {
    const curSt = route.steps[activeStepIdx];
    const nxtSt = route.steps[activeStepIdx + 1];
    if (curSt && nxtSt && curSt.level === nxtSt.level) {
      const a = nodeMap.get(curSt.node_id);
      const b = nodeMap.get(nxtSt.node_id);
      if (a && b && Math.hypot(b.x - a.x, b.y - a.y) >= 1.5) {
        return (((Math.atan2(b.x - a.x, -(b.y - a.y)) * 180) / Math.PI) + 360) % 360;
      }
    }
    if (segOriginNode && segDestNode) {
      const dx = segDestNode.x - segOriginNode.x;
      const dy = segDestNode.y - segOriginNode.y;
      if (Math.hypot(dx, dy) >= 1.5) {
        return (((Math.atan2(dx, -dy) * 180) / Math.PI) + 360) % 360;
      }
    }
    return null;
  }, [route.steps, activeStepIdx, nodeMap, segOriginNode, segDestNode]);

  // Listen to phone compass + smooth gyroscope yaw changes
  useEffect(() => {
    let lastGyroMs = 0;
    const onOrient = (ev: DeviceOrientationEvent) => {
      const wk = (ev as DeviceOrientationEvent & { webkitCompassHeading?: number })
        .webkitCompassHeading;
      if (typeof wk === 'number' && Number.isFinite(wk)) {
        const h = ((wk % 360) + 360) % 360;
        rawCompassRef.current = h;
        setRawCompassDeg(Math.round(h));
      } else if (typeof ev.alpha === 'number' && Number.isFinite(ev.alpha)) {
        const h = ((360 - ev.alpha) % 360 + 360) % 360;
        rawCompassRef.current = h;
        setRawCompassDeg(Math.round(h));
      }
    };
    const onGyro = (ev: DeviceMotionEvent) => {
      const rr = ev.rotationRate;
      if (!rr || rr.alpha === null || rawCompassRef.current !== null) return;
      const now = performance.now();
      if (lastGyroMs > 0 && now - lastGyroMs < 180) {
        const dt = (now - lastGyroMs) / 1000;
        const base = expectedBearingDeg ?? 0;
        const prev = rawCompassRef.current ?? base;
        const next = ((prev - rr.alpha * dt) % 360 + 360) % 360;
        rawCompassRef.current = next;
        setRawCompassDeg(Math.round(next));
      }
      lastGyroMs = now;
    };
    window.addEventListener('deviceorientationabsolute', onOrient as EventListener, true);
    window.addEventListener('deviceorientation', onOrient, true);
    window.addEventListener('devicemotion', onGyro);
    return () => {
      window.removeEventListener('deviceorientationabsolute', onOrient as EventListener, true);
      window.removeEventListener('deviceorientation', onOrient, true);
      window.removeEventListener('devicemotion', onGyro);
    };
  }, [expectedBearingDeg]);

  const calibrateCompassFacing = useCallback(() => {
    if (rawCompassRef.current === null || expectedBearingDeg === null) return;
    const offset = ((expectedBearingDeg - rawCompassRef.current) % 360 + 360) % 360;
    setCompassOffsetDeg(offset);
    setWrongWayAngleDiff(null);
  }, [expectedBearingDeg]);

  const wrongWayEpisodeKey = `${activeSeg.segIdx}:${activeStepIdx}`;

  // Detect sustained ~180° wrong-way facing (> 900 ms) so momentary phone tilts don't false-alarm
  useEffect(() => {
    if (
      tagPanelOpen ||
      progress >= 0.94 ||
      rawCompassDeg === null ||
      expectedBearingDeg === null ||
      dismissedWrongWayKey === wrongWayEpisodeKey
    ) {
      setWrongWayAngleDiff(null);
      return;
    }
    const calibratedHeading = ((rawCompassDeg + compassOffsetDeg) % 360 + 360) % 360;
    let diff = Math.abs(calibratedHeading - expectedBearingDeg);
    if (diff > 180) diff = 360 - diff;

    if (diff < 132) {
      setWrongWayAngleDiff(null);
      return;
    }

    const timer = window.setTimeout(() => {
      setWrongWayAngleDiff(Math.round(diff));
      if (
        wrongWayVibratedKeyRef.current !== wrongWayEpisodeKey &&
        typeof navigator !== 'undefined' &&
        typeof navigator.vibrate === 'function'
      ) {
        wrongWayVibratedKeyRef.current = wrongWayEpisodeKey;
        try {
          navigator.vibrate([130, 70, 170]);
        } catch {
          // Ignore vibration permission errors
        }
      }
    }, 900);

    return () => window.clearTimeout(timer);
  }, [
    tagPanelOpen,
    progress,
    rawCompassDeg,
    compassOffsetDeg,
    expectedBearingDeg,
    dismissedWrongWayKey,
    wrongWayEpisodeKey,
  ]);

  const syncStepFromProgress = useCallback(
    (p: number) => {
      const spanSteps = activeSeg.lastStepIdx - activeSeg.firstStepIdx;
      if (spanSteps <= 0) return;
      const idx =
        activeSeg.firstStepIdx +
        Math.max(0, Math.min(spanSteps, Math.round(p * spanSteps)));
      if (idx !== activeStepIdx && route.steps[idx]) {
        onSelectStep(route.steps[idx], idx);
      }
    },
    [activeSeg.firstStepIdx, activeSeg.lastStepIdx, activeStepIdx, route.steps, onSelectStep],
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

  // Estimated footsteps for the active floor segment (~0.72m per human step)
  const segmentTargetSteps = useMemo(() => {
    let meters = 0;
    for (let i = activeSeg.firstStepIdx; i <= activeSeg.lastStepIdx; i++) {
      meters += route.steps[i]?.distance_m || 0;
    }
    if (meters < 3 && videoPlan) {
      meters = videoPlan.spanSec * 1.15;
    }
    return Math.max(6, Math.min(180, Math.round(Math.max(4.5, meters) / 0.72)));
  }, [activeSeg.firstStepIdx, activeSeg.lastStepIdx, route.steps, videoPlan]);

  // Advance video smoothly by 1 real human footstep (pauses automatically as soon as you stop walking!)
  const advanceByOneFootstep = useCallback(() => {
    if (tagPanelOpen) return;
    setLiveFootsteps((c) => c + 1);
    setSensorNotice(null);

    if (videoPlan && videoRef.current) {
      const v = videoRef.current;
      const stepSec = Math.max(0.45, Math.min(1.6, videoPlan.spanSec / segmentTargetSteps));

      if (!videoPlan.isReversePlayback) {
        let curT = v.currentTime;
        if (curT < videoPlan.minSec - 0.1) {
          curT = videoPlan.startSec;
          v.currentTime = curT;
        }
        if (curT >= videoPlan.maxSec - 0.06) {
          setProgress(1);
          setIsStepping(false);
          return;
        }
        const baseT =
          stepStopTargetRef.current !== null && stepStopTargetRef.current > curT
            ? Math.min(curT + stepSec * 1.35, stepStopTargetRef.current)
            : curT;
        const nextTarget = Math.min(videoPlan.maxSec, baseT + stepSec);
        stepStopTargetRef.current = nextTarget;
        setIsStepping(true);
        v.playbackRate = 1.05;
        void v.play().catch(() => {
          stepStopTargetRef.current = null;
          const curP = progressRef.current;
          const nextP = Math.min(1, curP + 1 / segmentTargetSteps);
          progressRef.current = nextP;
          setProgress(nextP);
          try {
            v.currentTime = progressToVideoTime(nextP);
          } catch {
            // Ignore
          }
          syncStepFromProgress(nextP);
        });
        return;
      }

      // Reverse-direction single-video footstep
      const curP = progressRef.current;
      const nextP = Math.min(1, curP + 1 / segmentTargetSteps);
      progressRef.current = nextP;
      setProgress(nextP);
      try {
        v.currentTime = progressToVideoTime(nextP);
      } catch {
        // Ignore
      }
      syncStepFromProgress(nextP);
      return;
    }

    // Photo fallback footstep
    const nextP = Math.min(1, progressRef.current + 1 / segmentTargetSteps);
    progressRef.current = nextP;
    setProgress(nextP);
    syncStepFromProgress(nextP);
  }, [tagPanelOpen, videoPlan, segmentTargetSteps, progressToVideoTime, syncStepFromProgress]);

  const handleToggleWalkWithMe = async () => {
    if (walkWithMe) {
      setWalkWithMe(false);
      setSensorNotice(null);
      stopAllMotion();
      return;
    }
    stopAllMotion();
    if (progress >= 0.98) {
      setProgress(0);
      progressRef.current = 0;
      if (videoRef.current && videoPlan) {
        try {
          videoRef.current.currentTime = videoPlan.startSec;
        } catch {
          // Ignore
        }
      }
    }

    // Request iOS 13+ motion & compass sensor permissions on user tap
    try {
      const dm = (typeof window !== 'undefined'
        ? (window as unknown as {
            DeviceMotionEvent?: { requestPermission?: () => Promise<string> };
          }).DeviceMotionEvent
        : undefined);
      if (dm && typeof dm.requestPermission === 'function') {
        const res = await dm.requestPermission();
        if (res !== 'granted') {
          setSensorNotice('Motion permission blocked — tap ^ arrow to walk.');
          return;
        }
      }
      const doEvt = (typeof window !== 'undefined'
        ? (window as unknown as {
            DeviceOrientationEvent?: { requestPermission?: () => Promise<string> };
          }).DeviceOrientationEvent
        : undefined);
      if (doEvt && typeof doEvt.requestPermission === 'function') {
        await doEvt.requestPermission().catch(() => {});
      }
    } catch {
      // Non-iOS browsers do not require requestPermission
    }

    // If hand-drawn blueprint is rotated sideways (~40°–128° off magnetic North), auto-align hallway axis
    if (progress <= 0.15 && rawCompassRef.current !== null && expectedBearingDeg !== null) {
      let rawDiff = Math.abs(
        (((rawCompassRef.current + compassOffsetDeg) % 360) - expectedBearingDeg + 360) % 360,
      );
      if (rawDiff > 180) rawDiff = 360 - rawDiff;
      if (rawDiff >= 38 && rawDiff <= 125) {
        calibrateCompassFacing();
      }
    }

    setLiveFootsteps(0);
    setWalkWithMe(true);
    setSensorNotice('Start walking — video moves with your steps!');
  };

  // Real-time phone accelerometer step detector + laptop Up-Arrow step test
  useEffect(() => {
    if (!walkWithMe || tagPanelOpen) return;
    let gravityMag = 9.81;
    let initialized = false;
    let lastStepAt = 0;
    let gotSensorSample = false;

    const onDeviceMotion = (ev: DeviceMotionEvent) => {
      const acc = ev.accelerationIncludingGravity;
      if (!acc || acc.x === null || acc.y === null || acc.z === null) return;
      gotSensorSample = true;
      const mag = Math.hypot(acc.x, acc.y, acc.z);
      if (!initialized) {
        gravityMag = mag;
        initialized = true;
        return;
      }
      gravityMag = gravityMag * 0.88 + mag * 0.12;
      const impulse = mag - gravityMag;
      const now = performance.now();
      // Natural human walking cadence gate (340ms min interval prevents hand-shake double counts)
      if (impulse > 1.22 && now - lastStepAt > 340) {
        lastStepAt = now;
        advanceByOneFootstep();
      }
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'ArrowUp' || ev.key === 'w' || ev.key === 'W') {
        ev.preventDefault();
        advanceByOneFootstep();
      }
    };

    window.addEventListener('devicemotion', onDeviceMotion);
    window.addEventListener('keydown', onKeyDown);

    const desktopCheck = window.setTimeout(() => {
      if (!gotSensorSample) {
        setSensorNotice('Walk with phone (or press ↑ key on laptop to test steps)');
      }
    }, 2400);

    return () => {
      window.clearTimeout(desktopCheck);
      window.removeEventListener('devicemotion', onDeviceMotion);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [walkWithMe, tagPanelOpen, advanceByOneFootstep]);

  const jumpToFloorSegment = useCallback(
    (targetSeg: FloorSegment, autoPlayAfter = false) => {
      stopAllMotion();
      setProgress(0);
      setVideoDuration(0);
      const st = route.steps[targetSeg.firstStepIdx];
      if (st) {
        onSelectStep(st, targetSeg.firstStepIdx);
      }
      if (autoPlayAfter) {
        window.setTimeout(() => setIsAutoWalking(true), 260);
      }
    },
    [stopAllMotion, route.steps, onSelectStep],
  );

  // Reset CORS canvas state when video source changes
  useEffect(() => {
    setCorsCanvasBlocked(false);
    setVideoDuration(0);
  }, [videoPlan?.srcUrl]);

  // Initialize video metadata & clamp to current floor segment start
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !videoPlan) return;
    const onLoaded = () => {
      if (Number.isFinite(v.duration) && v.duration > 0.3) {
        setVideoDuration(v.duration);
      }
      try {
        v.currentTime = videoPlan.startSec;
      } catch {
        // Ignore early seek
      }
      setProgress(0);
      setTagTimeSec(videoPlan.startSec);
    };
    if (v.readyState >= 1) {
      onLoaded();
    } else {
      v.addEventListener('loadedmetadata', onLoaded, { once: true });
    }
    return () => v.removeEventListener('loadedmetadata', onLoaded);
  }, [videoPlan?.srcUrl, activeSeg.fromNodeId, activeSeg.toNodeId, activeSeg.level]);

  // Live privacy-blur canvas rendering loop + graceful CORS fallback
  useEffect(() => {
    if (!videoPlan || corsCanvasBlocked) return;
    let raf = 0;
    let cancelled = false;

    const renderLoop = (now: number) => {
      if (cancelled) return;
      const v = videoRef.current;
      const canvas = blurCanvasRef.current;
      if (v && canvas && v.readyState >= 2) {
        if (!detectingRef.current && now - lastDetectAtRef.current >= 170) {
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
            .catch(() => {})
            .finally(() => {
              detectingRef.current = false;
            });
        }

        const holdValid = performance.now() - detectedBoxesRef.current.updatedAt <= 450;
        const activeBoxes = holdValid ? detectedBoxesRef.current.boxes : [];
        const effZoom = warpingRef.current ? zoomRef.current * 1.06 : zoomRef.current;
        try {
          renderPrivacyBlurredVideoFrame(v, canvas, activeBoxes, effZoom);
        } catch {
          setCorsCanvasBlocked(true);
          return;
        }
      }
      raf = requestAnimationFrame(renderLoop);
    };

    raf = requestAnimationFrame(renderLoop);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [videoPlan?.srcUrl, corsCanvasBlocked]);

  // Monitor forward <video> playback and clamp strictly to [minSec, maxSec]
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !videoPlan) return;
    let raf = 0;
    const monitor = () => {
      if (!v.paused && !v.ended && !tagPanelOpen) {
        const cur = v.currentTime;
        if (cur < videoPlan.minSec - 0.15) {
          v.currentTime = videoPlan.minSec;
        }
        const p = videoTimeToProgress(cur);
        setProgress(p);
        syncStepFromProgress(p);

        if (stepStopTargetRef.current !== null && cur >= stepStopTargetRef.current - 0.04) {
          stepStopTargetRef.current = null;
          v.pause();
          setIsStepping(false);
          setIsAutoWalking(false);
        } else if (!videoPlan.isReversePlayback && cur >= videoPlan.maxSec - 0.05) {
          stepStopTargetRef.current = null;
          v.pause();
          v.currentTime = videoPlan.maxSec;
          setProgress(1);
          setIsStepping(false);
          setIsAutoWalking(false);
        }
      }
      raf = requestAnimationFrame(monitor);
    };
    raf = requestAnimationFrame(monitor);
    return () => cancelAnimationFrame(raf);
  }, [videoPlan, tagPanelOpen, videoTimeToProgress, syncStepFromProgress]);

  // Smooth RAF glide for reverse-direction walks (throttles video.currentTime seeks to ~14 fps so mobile decoders stay silky smooth!)
  const animateProgressTo = useCallback(
    (fromP: number, toP: number, durationMs: number, keepAutoWalkFlag = false) => {
      if (rafAnimRef.current !== null) {
        cancelAnimationFrame(rafAnimRef.current);
      }
      if (videoRef.current && !videoRef.current.paused) {
        videoRef.current.pause();
      }
      setIsStepping(true);
      const startTime = performance.now();
      const clampedTo = Math.max(0, Math.min(1, toP));

      const frame = (now: number) => {
        const elapsed = now - startTime;
        const rawT = Math.min(1, elapsed / Math.max(140, durationMs));
        const eased = keepAutoWalkFlag ? rawT : 1 - Math.pow(1 - rawT, 2.6);
        const curP = fromP + (clampedTo - fromP) * eased;
        setProgress(curP);

        if (videoRef.current && videoPlan && (now - lastSeekWallMsRef.current >= 68 || rawT >= 1)) {
          lastSeekWallMsRef.current = now;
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
    [videoPlan, progressToVideoTime, syncStepFromProgress],
  );

  // Continuous Auto-Walk for current floor segment
  useEffect(() => {
    if (!isAutoWalking || tagPanelOpen) return;
    if (videoPlan && !videoPlan.isReversePlayback && videoRef.current) {
      const v = videoRef.current;
      stepStopTargetRef.current = null;
      if (progress >= 0.98) {
        v.currentTime = videoPlan.startSec;
        setProgress(0);
      } else if (v.currentTime < videoPlan.minSec || v.currentTime > videoPlan.maxSec) {
        v.currentTime = progressToVideoTime(progress);
      }
      v.playbackRate = 1.0;
      void v.play().catch(() => {
        animateProgressTo(progress >= 0.98 ? 0 : progress, 1, videoPlan.spanSec * 1000, true);
      });
      return;
    }

    const startP = progress >= 0.98 ? 0 : progress;
    const totalMs = videoPlan
      ? Math.max(1500, videoPlan.spanSec * (1 - startP) * 1000)
      : Math.max(3200, (activeSeg.lastStepIdx - activeSeg.firstStepIdx + 1) * 2000);
    animateProgressTo(startP, 1, totalMs, true);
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

  const hasNextFloorSegment = activeSeg.segIdx < floorSegments.length - 1;
  const reachedFloorTransition = hasNextFloorSegment && progress >= 0.95;

  // Clicking the floor arrow ("^") moves forward along the active floor segment (or advances to the next floor if at stairs/lift!)
  const handleStepForward = () => {
    if (tagPanelOpen) return;

    if (reachedFloorTransition) {
      const nextSeg = floorSegments[activeSeg.segIdx + 1];
      if (nextSeg) {
        jumpToFloorSegment(nextSeg, false);
        return;
      }
    }

    setWarping(true);
    window.setTimeout(() => setWarping(false), 320);

    if (videoPlan && videoRef.current) {
      const v = videoRef.current;
      const stepSec = Math.max(1.0, Math.min(2.4, videoPlan.spanSec / 5));

      if (!videoPlan.isReversePlayback) {
        let curT = v.currentTime;
        if (curT >= videoPlan.maxSec - 0.1 || curT < videoPlan.minSec - 0.1) {
          curT = videoPlan.startSec;
          v.currentTime = curT;
          setProgress(0);
        }
        const baseT =
          stepStopTargetRef.current !== null && stepStopTargetRef.current > curT
            ? stepStopTargetRef.current
            : curT;
        const nextTarget = Math.min(videoPlan.maxSec, baseT + stepSec);
        stepStopTargetRef.current = nextTarget;
        setIsStepping(true);
        v.playbackRate = 1.25;
        void v.play().catch(() => {
          stepStopTargetRef.current = null;
          animateProgressTo(videoTimeToProgress(curT), videoTimeToProgress(nextTarget), 900);
        });
      } else {
        const curP = progress >= 0.98 ? 0 : progress;
        const nextP = Math.min(1, curP + stepSec / videoPlan.spanSec);
        animateProgressTo(curP, nextP, 950);
      }
      return;
    }

    const spanSteps = activeSeg.lastStepIdx - activeSeg.firstStepIdx;
    if (spanSteps >= 1) {
      const nextIdx =
        activeStepIdx < activeSeg.lastStepIdx ? activeStepIdx + 1 : activeSeg.firstStepIdx;
      const nextP = (nextIdx - activeSeg.firstStepIdx) / spanSteps;
      setProgress(nextP);
      if (route.steps[nextIdx]) onSelectStep(route.steps[nextIdx], nextIdx);
    } else if (hasNextFloorSegment) {
      jumpToFloorSegment(floorSegments[activeSeg.segIdx + 1], false);
    }
  };

  const handleStepBackward = () => {
    stopAllMotion();
    if (progress <= 0.02 && activeSeg.segIdx > 0) {
      jumpToFloorSegment(floorSegments[activeSeg.segIdx - 1], false);
      return;
    }
    if (videoPlan && videoRef.current) {
      const stepSec = Math.max(1.0, Math.min(2.4, videoPlan.spanSec / 5));
      const nextP = Math.max(0, progress - stepSec / videoPlan.spanSec);
      animateProgressTo(progress, nextP, 700);
      return;
    }
    if (activeStepIdx > activeSeg.firstStepIdx) {
      const prevIdx = activeStepIdx - 1;
      const spanSteps = Math.max(1, activeSeg.lastStepIdx - activeSeg.firstStepIdx);
      setProgress((prevIdx - activeSeg.firstStepIdx) / spanSteps);
      if (route.steps[prevIdx]) onSelectStep(route.steps[prevIdx], prevIdx);
    }
  };

  const handleScrub = (nextP: number) => {
    stopAllMotion();
    const clamped = Math.max(0, Math.min(1, nextP));
    setProgress(clamped);
    if (videoRef.current && videoPlan) {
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
    const dur = Math.max(0.6, videoDuration || activeFloorVideo?.durationSec || 1);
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
    if (!onSaveVideoStops || !activeFloorVideo || !tagRoomId) return;
    const room = nodeMap.get(tagRoomId);
    if (!room) return;
    setSavingStop(true);
    try {
      const filtered = activeFloorVideo.stops.filter((s) => s.nodeId !== tagRoomId);
      const nextStops = [
        ...filtered,
        {
          nodeId: room.id,
          name: room.name,
          timeSec: Math.round(tagTimeSec * 10) / 10,
        },
      ].sort((a, b) => a.timeSec - b.timeSec);
      await onSaveVideoStops(nextStops, currentLevel);
    } finally {
      setSavingStop(false);
    }
  };

  const handleLocalVideoFilePicked = async (file: File | undefined, isReverse = false) => {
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
      await onUploadWalkVideo(file, dur, { isReverse, level: currentLevel });
    } finally {
      setUploadingVideo(false);
    }
  };

  const fallbackPhotoUrl = useMemo(() => {
    const cur = activeStep?.photo_url || nodeMap.get(activeStep?.node_id || '')?.photo_url;
    if (cur) return mediaUrl(cur);
    for (let i = activeSeg.firstStepIdx; i <= activeSeg.lastStepIdx; i++) {
      const st = route.steps[i];
      const u = st?.photo_url || (st ? nodeMap.get(st.node_id)?.photo_url : null);
      if (u) return mediaUrl(u);
    }
    return null;
  }, [activeStep, nodeMap, route.steps, activeSeg.firstStepIdx, activeSeg.lastStepIdx]);

  const showDestDoorBanner =
    !hasNextFloorSegment &&
    destDoorSide !== null &&
    (progress >= 0.72 || activeStepIdx >= activeSeg.lastStepIdx);

  // SVG 3D Floor Path Geometry (curves left, straight, or right)
  const floorPathD =
    floorPathDirection === 'left'
      ? 'M 200 184 Q 196 112 72 64'
      : floorPathDirection === 'right'
        ? 'M 200 184 Q 204 112 328 64'
        : 'M 200 184 L 200 44';

  return (
    <div className="relative h-full w-full overflow-hidden rounded-2xl bg-slate-950 select-none">
      {/* Hidden Video File Pickers (Primary + Optional Opposite-Direction Return Video) */}
      <input
        ref={uploadInputRef}
        type="file"
        accept="video/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          void handleLocalVideoFilePicked(f, false);
        }}
      />
      <input
        ref={reverseUploadInputRef}
        type="file"
        accept="video/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          void handleLocalVideoFilePicked(f, true);
        }}
      />

      {/* FULL-SCREEN WALKTHROUGH VIDEO (Live Privacy Blur Canvas + Graceful CORS Video Fallback) */}
      {videoPlan ? (
        <>
          <video
            ref={videoRef}
            src={videoPlan.srcUrl}
            crossOrigin={corsCanvasBlocked ? undefined : 'anonymous'}
            playsInline
            muted
            preload="auto"
            onClick={handleStepForward}
            onError={() => {
              if (!corsCanvasBlocked) setCorsCanvasBlocked(true);
            }}
            className={
              corsCanvasBlocked
                ? 'block h-full w-full object-cover cursor-pointer'
                : 'pointer-events-none absolute opacity-0 h-1 w-1'
            }
          />
          {!corsCanvasBlocked && (
            <canvas
              ref={blurCanvasRef}
              onClick={handleStepForward}
              className="block h-full w-full cursor-pointer"
            />
          )}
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
        <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-slate-900 to-slate-950 p-6 text-center text-white space-y-3.5">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-cyan-500/20 text-cyan-300 ring-1 ring-cyan-400/40">
            <Film className="h-7 w-7" />
          </div>
          <div>
            <div className="text-base font-extrabold">
              {canTagTimestamps && onUploadWalkVideo
                ? `Add Hallway Video for ${formatLevel(currentLevel)}`
                : `No Hallway Video for ${formatLevel(currentLevel)} Yet`}
            </div>
            <p className="text-xs text-slate-400 max-w-sm mt-1">
              {nextFloorWithVideo
                ? `${formatLevel(nextFloorWithVideo.level)} has a hallway video ready! Tap below to jump to ${formatLevel(nextFloorWithVideo.level)}, or open the Floor Map.`
                : canTagTimestamps && onUploadWalkVideo
                  ? 'Upload a short hallway video so visitors can tap the white arrow to walk forward. It syncs to all phones automatically.'
                  : 'Switch to the Floor Map below to follow clear room-to-room directions on the floor plan.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {nextFloorWithVideo && (
              <button
                type="button"
                onClick={() => jumpToFloorSegment(nextFloorWithVideo, false)}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-xs font-black text-slate-950 shadow-lg hover:bg-emerald-400 transition"
              >
                <span>Open {formatLevel(nextFloorWithVideo.level)} Video</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            )}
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
                <span>{uploadingVideo ? 'Uploading...' : `Upload ${formatLevel(currentLevel)} Video`}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* UPGRADE 2A: GOOGLE-MAPS-LIVE-VIEW 3D GLOWING FLOOR PATH & CHEVRONS  */}
      {/* =================================================================== */}
      {!tagPanelOpen && (videoPlan || fallbackPhotoUrl) && (
        <div className="pointer-events-none absolute inset-x-0 bottom-12 h-52 z-10 flex items-end justify-center overflow-hidden">
          <svg
            viewBox="0 0 400 190"
            className="w-full max-w-xl h-full opacity-90"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="liveFloorRibbon" x1="0%" y1="100%" x2="0%" y2="0%">
                <stop offset="0%" stopColor="#06b6d4" stopOpacity="0.55" />
                <stop offset="55%" stopColor="#10b981" stopOpacity="0.72" />
                <stop offset="100%" stopColor="#34d399" stopOpacity="0.15" />
              </linearGradient>
              <filter id="floorGlow" x="-30%" y="-30%" width="160%" height="160%">
                <feGaussianBlur stdDeviation="6" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* Wide glowing floor carpet aura */}
            <path
              d={floorPathD}
              fill="none"
              stroke="url(#liveFloorRibbon)"
              strokeWidth="34"
              strokeLinecap="round"
              filter="url(#floorGlow)"
            />
            {/* Crisp animated center walking line */}
            <path
              d={floorPathD}
              fill="none"
              stroke="#a7f3d0"
              strokeWidth="4.5"
              strokeDasharray="12 10"
              strokeLinecap="round"
              className="route-dash"
            />

            {/* 3D Perspective Forward Chevrons on the Floor */}
            {floorPathDirection === 'straight' && (
              <g stroke="#ffffff" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" fill="none">
                <polyline points="184,142 200,130 216,142" opacity="0.85" />
                <polyline points="188,104 200,94 212,104" opacity="0.65" />
                <polyline points="191,72 200,64 209,72" opacity="0.45" />
              </g>
            )}
            {floorPathDirection === 'left' && (
              <g stroke="#6ee7b7" strokeWidth="3.8" strokeLinecap="round" strokeLinejoin="round" fill="none">
                <polyline points="92,52 68,64 84,82" />
              </g>
            )}
            {floorPathDirection === 'right' && (
              <g stroke="#6ee7b7" strokeWidth="3.8" strokeLinecap="round" strokeLinejoin="round" fill="none">
                <polyline points="308,52 332,64 316,82" />
              </g>
            )}
          </svg>
        </div>
      )}

      {/* =================================================================== */}
      {/* UPGRADE 2B: FLOATING LIVE LEFT / RIGHT ROOM DOOR PINS ON VIDEO      */}
      {/* =================================================================== */}
      {!tagPanelOpen &&
        (videoPlan || fallbackPhotoUrl) &&
        floatingRoomOverlays.map((rm) => {
          const closeness = 1 - Math.min(1, Math.abs(rm.delta) / 0.28);
          const topPct = Math.round(40 + closeness * 12);
          return (
            <div
              key={`ar-door-${rm.nodeId}`}
              style={{ top: `${topPct}%` }}
              className={`pointer-events-none absolute z-20 ${
                rm.side === 'left' ? 'left-3 sm:left-5' : 'right-3 sm:right-5'
              } transition-all duration-300`}
            >
              <div
                className={`inline-flex items-center gap-1.5 rounded-2xl px-3 py-1.5 text-xs font-black shadow-2xl backdrop-blur-md ring-2 ${
                  rm.isDestination
                    ? 'bg-emerald-600/95 text-white ring-emerald-200 scale-105'
                    : 'bg-slate-950/80 text-cyan-200 ring-cyan-400/50'
                }`}
              >
                {rm.side === 'left' && <span>←</span>}
                <span>
                  {rm.isDestination ? `🏁 ${rm.name} (Your Door)` : rm.name}
                </span>
                {rm.side === 'right' && <span>→</span>}
              </div>
            </div>
          );
        })}

      {/* =================================================================== */}
      {/* UPGRADE 4A: MULTI-FLOOR JOURNEY PILLS BAR (WHEN ROUTE SPANS 2+ FLRS)*/}
      {/* =================================================================== */}
      {floorSegments.length > 1 && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-30 hidden sm:flex items-center gap-1 rounded-full bg-slate-950/90 backdrop-blur-md px-2.5 py-1.5 ring-1 ring-white/20 shadow-xl">
          <Layers className="h-3.5 w-3.5 text-cyan-400 mr-1" />
          {floorSegments.map((seg, idx) => {
            const isCur = seg.segIdx === activeSeg.segIdx;
            return (
              <React.Fragment key={`fseg-${seg.segIdx}`}>
                <button
                  type="button"
                  onClick={() => jumpToFloorSegment(seg, false)}
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-extrabold transition ${
                    isCur
                      ? 'bg-emerald-500 text-slate-950 shadow'
                      : 'text-slate-300 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {formatLevel(seg.level)}
                </button>
                {idx < floorSegments.length - 1 && (
                  <span className="text-[11px] text-amber-300 font-bold px-0.5">
                    {seg.nextTransitionKind === 'lift' ? '🛗→' : '🪜→'}
                  </span>
                )}
              </React.Fragment>
            );
          })}
        </div>
      )}

      {/* Top-Left Route Info Card */}
      <div className="absolute top-3 left-3 z-20 max-w-[66%] sm:max-w-xs rounded-2xl bg-slate-950/85 backdrop-blur-md px-3.5 py-2.5 text-white ring-1 ring-white/15 shadow-2xl space-y-1">
        <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-cyan-300">
          <span className="truncate">
            {segOriginNode?.name || 'Start'} → {segDestNode?.name || 'Destination'}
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
          {reachedFloorTransition && activeSeg.nextLevel !== null
            ? `Take ${activeSeg.nextTransitionKind === 'lift' ? 'Lift' : 'Stairs'} to ${formatLevel(activeSeg.nextLevel)}`
            : activeStep?.instruction || 'Tap the white arrow below to walk forward'}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-semibold text-slate-300">
          <span className="rounded bg-white/10 px-1.5 py-0.5 text-cyan-200 font-bold">
            {formatLevel(currentLevel)}
          </span>
          <span>
            {videoPlan
              ? `${Math.round(progress * 100)}% on floor`
              : `Step ${activeStepIdx + 1}/${route.steps.length}`}
          </span>
          {walkWithMe && (
            <span className="rounded bg-emerald-500/25 px-1.5 py-0.5 text-[9px] font-extrabold text-emerald-200 ring-1 ring-emerald-400/40">
              🚶 {liveFootsteps} {liveFootsteps === 1 ? 'step' : 'steps'}
              {isStepping ? ' · Moving' : ' · Waiting for step'}
            </span>
          )}
          {videoPlan?.walkingOpposite && (
            <span className="rounded bg-indigo-500/25 px-1.5 py-0.5 text-[9px] font-bold text-indigo-200 ring-1 ring-indigo-400/35">
              {videoPlan.usingReturnVideo ? '⇄ Return Video' : '↺ Reverse Walk · Sides Adjusted'}
            </span>
          )}
        </div>
      </div>

      {/* Top-Right Privacy Shield + Admin Video Controls */}
      <div className="absolute top-3 right-3 z-20 flex flex-wrap items-center justify-end gap-1.5 max-w-[46%]">
        {videoPlan && !corsCanvasBlocked && (
          <span
            className="inline-flex items-center gap-1 rounded-xl bg-emerald-950/90 backdrop-blur-md px-2.5 py-2 text-[11px] font-bold text-emerald-300 ring-1 ring-emerald-400/40 shadow-lg"
            title="Whole-body person and face privacy blur is active"
          >
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden md:inline">People Blurred</span>
          </span>
        )}
        {canTagTimestamps && activeFloorVideo && onSaveVideoStops && (
          <button
            type="button"
            onClick={() => {
              stopAllMotion();
              const nextOpen = !tagPanelOpen;
              setTagPanelOpen(nextOpen);
              if (nextOpen) {
                const startT = videoPlan ? videoPlan.startSec : 0;
                setTagTimeSec(videoRef.current?.currentTime ?? startT);
                if (!tagRoomId && floorPlaces.length > 0) {
                  setTagRoomId(activeSeg.fromNodeId || floorPlaces[0].id);
                }
              }
            }}
            className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-bold ring-1 shadow-lg transition ${
              tagPanelOpen
                ? 'bg-amber-400 text-slate-950 ring-amber-300'
                : 'bg-slate-950/85 text-amber-300 ring-amber-400/35 hover:bg-slate-900'
            }`}
            title="Mark the exact second each room appears in this floor's video"
          >
            <Clock className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden sm:inline">Tag Times</span>
          </button>
        )}
        {canTagTimestamps && onUploadWalkVideo && (
          <>
            <button
              type="button"
              disabled={uploadingVideo}
              onClick={() => uploadInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-950/85 backdrop-blur-md px-2.5 py-2 text-xs font-bold text-emerald-300 ring-1 ring-emerald-400/35 hover:bg-slate-900 shadow-lg"
              title="Upload or replace this floor's hallway video"
            >
              <Film className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden lg:inline">
                {uploadingVideo ? 'Uploading...' : activeFloorVideo ? 'Change Video' : 'Add Video'}
              </span>
            </button>
            {activeFloorVideo && (
              <button
                type="button"
                disabled={uploadingVideo}
                onClick={() => reverseUploadInputRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-xl bg-slate-950/85 backdrop-blur-md px-2.5 py-2 text-xs font-bold text-indigo-300 ring-1 ring-indigo-400/35 hover:bg-slate-900 shadow-lg"
                title="Optional: Upload a video recorded walking the opposite direction down this hallway"
              >
                <ArrowUpDown className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden xl:inline">
                  {activeFloorVideo.reverseVideoUrl ? 'Return Video ✓' : 'Return Video'}
                </span>
              </button>
            )}
          </>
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

      {/* =================================================================== */}
      {/* UPGRADE 3: WRONG-WAY / TURN-AROUND COMPASS ALERT BANNER             */}
      {/* =================================================================== */}
      {!tagPanelOpen && wrongWayAngleDiff !== null && (
        <div className="absolute top-14 sm:top-12 left-1/2 -translate-x-1/2 z-30 w-[92%] max-w-md rounded-2xl bg-rose-600/95 backdrop-blur-md px-3.5 py-2.5 text-white ring-2 ring-amber-200 shadow-2xl flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Compass className="h-5 w-5 text-amber-200 shrink-0 animate-spin" style={{ animationDuration: '4s' }} />
            <div className="min-w-0">
              <div className="text-xs font-black uppercase tracking-wide text-amber-100">
                ↺ Wrong Direction — Turn Around
              </div>
              <div className="text-[11px] font-semibold text-white truncate">
                Face the opposite way down this corridor toward {segDestNode?.name || 'your room'}.
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 ml-auto shrink-0">
            <button
              type="button"
              onClick={calibrateCompassFacing}
              className="rounded-xl bg-white px-2.5 py-1 text-[11px] font-black text-slate-950 hover:bg-amber-100 transition"
              title="Tap if your floor sketch isn't drawn to Magnetic North and you are already facing the right way"
            >
              I&apos;m Facing Right Way
            </button>
            <button
              type="button"
              onClick={() => setDismissedWrongWayKey(wrongWayEpisodeKey)}
              className="rounded-lg bg-black/25 p-1 text-white hover:bg-black/40"
              aria-label="Dismiss wrong direction alert"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* UPGRADE 4B: FLOOR-TO-FLOOR STAIRS / LIFT HANDOFF OVERLAY CARD       */}
      {/* =================================================================== */}
      {!tagPanelOpen &&
        reachedFloorTransition &&
        activeSeg.nextLevel !== null &&
        floorSegments[activeSeg.segIdx + 1] && (
          <div className="absolute inset-x-4 top-1/2 -translate-y-1/2 z-30 mx-auto max-w-sm rounded-3xl bg-slate-950/95 backdrop-blur-xl p-5 text-center text-white ring-2 ring-emerald-400 shadow-2xl space-y-3">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/20 text-2xl ring-1 ring-emerald-400/50">
              {activeSeg.nextTransitionKind === 'lift' ? '🛗' : '🪜'}
            </div>
            <div>
              <div className="text-xs font-extrabold uppercase tracking-wider text-emerald-300">
                Floor Change · {formatLevel(currentLevel)} → {formatLevel(activeSeg.nextLevel)}
              </div>
              <h3 className="font-display text-base sm:text-lg font-extrabold mt-0.5">
                Take the {activeSeg.nextTransitionKind === 'lift' ? 'Elevator / Lift' : 'Stairs'} to{' '}
                {formatLevel(activeSeg.nextLevel)}
              </h3>
              <p className="text-xs text-slate-300 mt-1">
                Once you reach {formatLevel(activeSeg.nextLevel)}, tap below to continue walking straight to{' '}
                <strong>
                  {nodeMap.get(floorSegments[activeSeg.segIdx + 1].toNodeId)?.name || 'your room'}
                </strong>
                .
              </p>
            </div>
            <button
              type="button"
              onClick={() => jumpToFloorSegment(floorSegments[activeSeg.segIdx + 1], true)}
              className="w-full inline-flex items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-emerald-400 to-cyan-400 px-5 py-3 text-xs sm:text-sm font-black text-slate-950 shadow-lg hover:brightness-105 active:scale-95 transition"
            >
              <span>Continue on {formatLevel(activeSeg.nextLevel)}</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        )}

      {/* ADMIN ROOM TIMESTAMP TAGGER BAR */}
      {tagPanelOpen && activeFloorVideo && (
        <div className="absolute bottom-12 left-3 right-3 z-30 mx-auto max-w-xl rounded-2xl bg-slate-950/95 backdrop-blur-md p-3.5 text-white ring-2 ring-amber-400/60 shadow-2xl space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-amber-300">
              Mark Room Time on {formatLevel(currentLevel)} ({fmtSec(tagTimeSec)} /{' '}
              {fmtSec(videoDuration || activeFloorVideo.durationSec)})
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
            max={Math.max(1, videoDuration || activeFloorVideo.durationSec)}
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
                const existing = activeFloorVideo.stops.find((s) => s.nodeId === rm.id);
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
      {!tagPanelOpen && (videoPlan || fallbackPhotoUrl) && (
        <div className="absolute bottom-10 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-2">
          {sensorNotice && walkWithMe && (
            <div className="whitespace-nowrap rounded-full bg-slate-950/90 px-3.5 py-1 text-[11px] font-bold text-cyan-200 ring-1 ring-cyan-400/40 shadow-lg">
              {sensorNotice}
            </div>
          )}
          {showDestDoorBanner && destDoorSide && (
            <div className="whitespace-nowrap rounded-full bg-emerald-600 px-4 py-1.5 text-xs sm:text-sm font-black text-white shadow-2xl ring-2 ring-emerald-200">
              {destDoorSide === 'left'
                ? `← ${segDestNode?.name || 'Destination'} — Door on your LEFT`
                : `${segDestNode?.name || 'Destination'} — Door on your RIGHT →`}
            </div>
          )}

          {/* Primary Floating White Perspective Floor Arrow — Click to Move Video Further */}
          <button
            type="button"
            onClick={handleStepForward}
            className="group flex h-14 w-24 items-center justify-center rounded-full bg-white/95 backdrop-blur-sm shadow-2xl ring-2 ring-cyan-300 hover:bg-white hover:scale-105 active:scale-95 transition"
            style={{ transform: 'perspective(180px) rotateX(34deg)' }}
            title="Tap to walk forward down the corridor"
          >
            <ChevronUp className="h-8 w-8 text-slate-950 stroke-[3.2]" />
          </button>

          {/* Compact Motion Controls: Back Arrow + Walk With Me (Step Sensor) + Auto-Walk */}
          <div className="flex items-center gap-1.5 rounded-full bg-slate-950/85 backdrop-blur-md px-2.5 py-1.5 ring-1 ring-white/15 shadow-xl">
            <button
              type="button"
              onClick={() => {
                if (walkWithMe) setWalkWithMe(false);
                handleStepBackward();
              }}
              disabled={progress <= 0.01 && activeSeg.segIdx === 0}
              className="inline-flex items-center gap-0.5 rounded-full px-2.5 py-1 text-[11px] font-bold text-slate-200 hover:bg-white/15 disabled:opacity-35 transition"
              title="Step backward"
            >
              <ChevronDown className="h-3.5 w-3.5" />
              <span>Back</span>
            </button>
            <button
              type="button"
              onClick={() => void handleToggleWalkWithMe()}
              className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-black transition ${
                walkWithMe
                  ? 'bg-cyan-400 text-slate-950 ring-2 ring-white shadow'
                  : 'bg-white/10 text-cyan-200 hover:bg-white/20'
              }`}
              title="Move the video automatically as you take real footsteps — pauses when you stop walking"
            >
              <Footprints className="h-3 w-3 shrink-0" />
              <span>{walkWithMe ? `Walking (${liveFootsteps})` : 'Walk With Me'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (walkWithMe) setWalkWithMe(false);
                if (isAutoWalking) {
                  stopAllMotion();
                } else if (reachedFloorTransition && floorSegments[activeSeg.segIdx + 1]) {
                  jumpToFloorSegment(floorSegments[activeSeg.segIdx + 1], true);
                } else {
                  if (progress >= 0.98) handleScrub(0);
                  setIsAutoWalking(true);
                }
              }}
              className="inline-flex items-center gap-1 rounded-full bg-emerald-500 px-3 py-1 text-[11px] font-black text-slate-950 hover:bg-emerald-400 transition"
            >
              {isAutoWalking ? (
                <>
                  <Pause className="h-3 w-3" /> Pause
                </>
              ) : reachedFloorTransition && activeSeg.nextLevel !== null ? (
                <>
                  <Play className="h-3 w-3" /> {formatLevel(activeSeg.nextLevel)} →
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

      {/* Bottom-Left "Floor Map" + "I'm Lost" + "Live AR" Buttons */}
      <div className="absolute bottom-10 left-3 z-20 flex flex-wrap items-center gap-1.5">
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
        {onOpenLiveAr && (
          <button
            type="button"
            onClick={onOpenLiveAr}
            className="inline-flex items-center gap-1.5 rounded-full bg-cyan-400 px-3 py-2 text-xs font-black text-slate-950 shadow-lg hover:bg-cyan-300 transition"
            title="Point your live phone camera at any door number to see a live 3D direction arrow"
          >
            <Eye className="h-3.5 w-3.5" />
            <span>Live AR</span>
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

      {/* Sleek Bottom Edge Floor Segment Progress Scrubber */}
      <div className="absolute bottom-0 left-0 right-0 z-20 flex items-center gap-2 bg-slate-950/90 px-3 py-1.5 border-t border-white/10">
        <span className="text-[10px] font-bold text-cyan-300 truncate max-w-[110px]">
          {segOriginNode?.name || 'Start'}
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
          {segDestNode?.name || 'End'}
        </span>
      </div>
    </div>
  );
};
