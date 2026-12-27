import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Plus,
  Minus,
  Share2,
  Volume2,
  X,
} from 'lucide-react';
import type { GNode, Graph, Route, Step, VenueDetail } from '../lib/types';
import { mediaUrl } from '../lib/api';
import { getVenueHotspots } from '../lib/examStore';
import { formatLevel } from '../lib/locationStore';

export interface GoogleStreetViewStageProps {
  venue: VenueDetail;
  graph: Graph;
  route: Route;
  activeStepIdx: number;
  onSelectStep: (step: Step, idx: number) => void;
  onClose?: () => void;
  onSpeakStep?: (step: Step) => void;
  onShareRoute?: () => void;
  onOpenLightbox?: (url: string, caption: string) => void;
  onChangeDestination?: (destNodeId: string) => void;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function normalizeAngle(deg: number): number {
  const r = ((deg + 180) % 360 + 360) % 360 - 180;
  return r;
}

/**
 * True 3D Spherical WebGL Equirectangular 360° Panorama Stage.
 * Renders inside an inverted 64x48 Three.js sphere with zero slice seams and 0% idle GPU drain.
 */
const WebGLSpherePanorama: React.FC<{
  img: HTMLImageElement | null;
  photoUrl: string;
  yaw: number;
  pitch: number;
  effectiveZoom: number;
  onWebGLUnavailable: () => void;
}> = ({ img, photoUrl, yaw, pitch, effectiveZoom, onWebGLUnavailable }) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const glStateRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    material: THREE.MeshBasicMaterial;
    geometry: THREE.SphereGeometry;
    texture: THREE.Texture | null;
  } | null>(null);

  const renderFrame = useCallback(() => {
    const st = glStateRef.current;
    const wrap = wrapRef.current;
    if (!st || !wrap) return;
    const w = Math.max(240, wrap.clientWidth || 640);
    const h = Math.max(180, wrap.clientHeight || 420);
    const curSize = st.renderer.getSize(new THREE.Vector2());
    if (Math.abs(curSize.x - w) > 1 || Math.abs(curSize.y - h) > 1) {
      st.renderer.setSize(w, h, false);
    }
    st.camera.aspect = w / h;
    st.camera.fov = clamp(78 / effectiveZoom, 32, 92);
    st.camera.updateProjectionMatrix();

    const phi = THREE.MathUtils.degToRad(90 - clamp(pitch, -65, 65));
    const theta = THREE.MathUtils.degToRad(yaw + 180);
    const target = new THREE.Vector3(
      50 * Math.sin(phi) * Math.cos(theta),
      50 * Math.cos(phi),
      50 * Math.sin(phi) * Math.sin(theta),
    );
    st.camera.lookAt(target);
    st.renderer.render(st.scene, st.camera);
  }, [yaw, pitch, effectiveZoom]);

  // Initialize WebGL renderer & inverted 3D sphere once
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: 'high-performance',
      });
    } catch {
      onWebGLUnavailable();
      return;
    }

    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    wrap.innerHTML = '';
    wrap.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(75, 1.5, 0.1, 200);
    camera.position.set(0, 0, 0);

    const geometry = new THREE.SphereGeometry(50, 64, 48);
    geometry.scale(-1, 1, 1); // Invert sphere normals inward for equirectangular 360° look-around
    const material = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const mesh = new THREE.Mesh(geometry, material);
    scene.add(mesh);

    glStateRef.current = {
      renderer,
      scene,
      camera,
      material,
      geometry,
      texture: null,
    };

    const onResize = () => renderFrame();
    window.addEventListener('resize', onResize);

    return () => {
      window.removeEventListener('resize', onResize);
      glStateRef.current?.texture?.dispose();
      geometry.dispose();
      material.dispose();
      renderer.dispose();
      glStateRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Upload decoded panorama image into GPU texture when photoUrl / img updates
  useEffect(() => {
    const st = glStateRef.current;
    if (!st || !img) return;
    st.texture?.dispose();
    const tex = new THREE.Texture(img);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    st.texture = tex;
    st.material.map = tex;
    st.material.needsUpdate = true;
    renderFrame();
  }, [img, photoUrl, renderFrame]);

  // Re-render smoothly whenever look orientation or zoom changes
  useEffect(() => {
    renderFrame();
  }, [renderFrame]);

  return <div ref={wrapRef} className="h-full w-full" />;
};

export const GoogleStreetViewStage: React.FC<GoogleStreetViewStageProps> = ({
  venue,
  graph,
  route,
  activeStepIdx,
  onSelectStep,
  onClose,
  onSpeakStep,
  onShareRoute,
  onOpenLightbox,
  onChangeDestination,
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const panoCanvasRef = useRef<HTMLCanvasElement>(null);
  const [panoImg, setPanoImg] = useState<HTMLImageElement | null>(null);
  const steps = route.steps;
  const activeStep = steps[activeStepIdx] ?? steps[0];
  const nextStep = activeStepIdx < steps.length - 1 ? steps[activeStepIdx + 1] : null;
  const prevStep = activeStepIdx > 0 ? steps[activeStepIdx - 1] : null;

  const nodeMap = useMemo(() => {
    const m = new Map<string, GNode>();
    graph.nodes.forEach((n) => m.set(n.id, n));
    return m;
  }, [graph.nodes]);

  const activeNode = activeStep ? nodeMap.get(activeStep.node_id) ?? null : null;
  const nextNode = nextStep ? nodeMap.get(nextStep.node_id) ?? null : null;

  // Compute natural route forward bearing in world degrees (0° = North / -Y)
  const routeForwardHeading = useMemo(() => {
    if (activeNode && nextNode && activeNode.level === nextNode.level) {
      const dx = nextNode.x - activeNode.x;
      const dy = nextNode.y - activeNode.y;
      if (Math.hypot(dx, dy) > 0.05) {
        return (Math.atan2(dx, -dy) * 180) / Math.PI;
      }
    }
    if (activeNode && prevStep) {
      const prevN = nodeMap.get(prevStep.node_id);
      if (prevN && prevN.level === activeNode.level) {
        const dx = activeNode.x - prevN.x;
        const dy = activeNode.y - prevN.y;
        if (Math.hypot(dx, dy) > 0.05) {
          return (Math.atan2(dx, -dy) * 180) / Math.PI;
        }
      }
    }
    return 0;
  }, [activeNode, nextNode, prevStep, nodeMap]);

  // 360° interactive look-around state: yaw (-180..+180 relative to forward route), pitch (-24..+24), zoom (1..2.2)
  const [yaw, setYaw] = useState<number>(0);
  const [pitch, setPitch] = useState<number>(-4);
  const [fovZoom, setFovZoom] = useState<number>(1);
  const [isDraggingLook, setIsDraggingLook] = useState(false);
  const [autoWalk, setAutoWalk] = useState(false);
  const [miniMapExpanded, setMiniMapExpanded] = useState(false);
  const [gyroEnabled, setGyroEnabled] = useState(false);
  const [signboardZoom, setSignboardZoom] = useState(false);
  const [isTruePanorama, setIsTruePanorama] = useState(false);
  const [webglPanoSupported, setWebglPanoSupported] = useState(true);
  const [failedUrls, setFailedUrls] = useState<Set<string>>(() => new Set());
  const gyroBaseRef = useRef<{ alpha: number; beta: number } | null>(null);

  // Google Street View forward dolly-zoom transition state
  const [dollyTransition, setDollyTransition] = useState<{
    fromUrl: string | null;
    dir: 'forward' | 'backward';
  } | null>(null);

  const dragRef = useRef<{
    startX: number;
    startY: number;
    initYaw: number;
    initPitch: number;
    moved: boolean;
  } | null>(null);

  // Phone Gyroscope 360° Move-Phone-to-Look-Around Mode
  const toggleGyroMode = useCallback(async () => {
    if (gyroEnabled) {
      setGyroEnabled(false);
      gyroBaseRef.current = null;
      return;
    }
    try {
      const DOE = window.DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<'granted' | 'denied'>;
      };
      if (DOE && typeof DOE.requestPermission === 'function') {
        const res = await DOE.requestPermission();
        if (res !== 'granted') return;
      }
    } catch {
      // Non-iOS browsers do not require requestPermission
    }
    gyroBaseRef.current = null;
    setGyroEnabled(true);
  }, [gyroEnabled]);

  useEffect(() => {
    if (!gyroEnabled) return;
    const onOrient = (e: DeviceOrientationEvent) => {
      if (e.alpha == null || e.beta == null) return;
      if (!gyroBaseRef.current) {
        gyroBaseRef.current = { alpha: e.alpha, beta: e.beta };
        return;
      }
      const dAlpha = normalizeAngle(gyroBaseRef.current.alpha - e.alpha);
      const dBeta = clamp((e.beta - gyroBaseRef.current.beta) * 0.45, -22, 22);
      setYaw(clamp(dAlpha, -165, 165));
      setPitch(dBeta);
    };
    window.addEventListener('deviceorientation', onOrient);
    return () => window.removeEventListener('deviceorientation', onOrient);
  }, [gyroEnabled]);

  // Resolve best display photo for any step (falls back along nearby route steps so Street View always has a rich corridor photo)
  const resolveStepPhotoUrl = useCallback(
    (idx: number): string | null => {
      const st = steps[idx];
      if (!st) return null;
      if (st.photo_url && !failedUrls.has(st.photo_url)) {
        return mediaUrl(st.photo_url);
      }
      const n = nodeMap.get(st.node_id);
      if (n?.photo_url && !failedUrls.has(n.photo_url)) {
        return mediaUrl(n.photo_url);
      }
      // Look ahead/behind for nearest corridor photo on same floor
      for (let d = 1; d < steps.length; d++) {
        const fwd = steps[idx + d];
        if (fwd && fwd.photo_url && !failedUrls.has(fwd.photo_url)) {
          return mediaUrl(fwd.photo_url);
        }
        const bwd = steps[idx - d];
        if (bwd && bwd.photo_url && !failedUrls.has(bwd.photo_url)) {
          return mediaUrl(bwd.photo_url);
        }
      }
      return null;
    },
    [steps, nodeMap, failedUrls],
  );

  const currentPhotoUrl = useMemo(
    () => resolveStepPhotoUrl(activeStepIdx),
    [resolveStepPhotoUrl, activeStepIdx],
  );

  // Detect true 2:1 / cylindrical 360° panorama vs standard doorway/corridor photo cleanly on every URL change
  useEffect(() => {
    setIsTruePanorama(false);
    setPanoImg(null);
    if (!currentPhotoUrl) return;
    let cancelled = false;
    const im = new Image();
    im.crossOrigin = 'anonymous';
    im.onload = () => {
      if (cancelled) return;
      const ratio = (im.naturalWidth || 1) / Math.max(1, im.naturalHeight || 1);
      setPanoImg(im);
      setIsTruePanorama(ratio >= 1.65);
    };
    im.onerror = () => {
      if (!cancelled && activeStep?.photo_url) {
        setFailedUrls((prev) => new Set(prev).add(activeStep.photo_url!));
      }
    };
    im.src = currentPhotoUrl;
    return () => {
      cancelled = true;
    };
  }, [currentPhotoUrl, activeStep?.photo_url]);

  // True Spherical / Cylindrical Perspective 360° Canvas Projection Renderer
  useEffect(() => {
    if (!isTruePanorama) return;
    const canvas = panoCanvasRef.current;
    const img = panoImg;
    if (!canvas || !img || webglPanoSupported) return;
    const rect = canvas.parentElement?.getBoundingClientRect();
    const cw = Math.max(320, Math.round((rect?.width || 640) * Math.min(2, window.devicePixelRatio || 1)));
    const ch = Math.max(240, Math.round((rect?.height || 480) * Math.min(2, window.devicePixelRatio || 1)));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const effectiveZoom = (signboardZoom ? 1.55 : fovZoom) * (dollyTransition ? 1.16 : 1);
    const hfovDeg = clamp(88 / effectiveZoom, 38, 100);
    const hfovRad = (hfovDeg * Math.PI) / 180;
    const focal = (cw * 0.5) / Math.tan(hfovRad * 0.5);
    const yawCenterFrac = ((((yaw + 180) % 360) + 360) % 360) / 360;
    const pitchFrac = clamp(-pitch / 95, -0.26, 0.26);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    // Render 72 perspective-curved vertical slices across the 360° cylinder
    const cols = 72;
    const colW = cw / cols;
    for (let c = 0; c < cols; c++) {
      const screenX = (c + 0.5) * colW - cw * 0.5;
      const dTheta = Math.atan2(screenX, focal);
      const uFrac = ((yawCenterFrac + dTheta / (2 * Math.PI)) % 1 + 1) % 1;
      const sx = Math.min(iw - 2, Math.floor(uFrac * iw));
      const swSlice = Math.max(2, Math.ceil((iw * (hfovRad / cols)) / (2 * Math.PI)));

      // Perspective vertical curvature cos(dTheta) makes straight walls bend naturally like real 360°!
      const cosT = Math.cos(dTheta);
      const vSpan = clamp((ih * 0.74) / effectiveZoom, ih * 0.28, ih * 0.94);
      const syCenter = ih * (0.5 + pitchFrac);
      const sy0 = clamp(syCenter - (vSpan * 0.5) / cosT, 0, ih - 2);
      const shSlice = clamp(vSpan / cosT, 2, ih - sy0);

      ctx.drawImage(
        img,
        sx,
        sy0,
        Math.min(iw - sx, swSlice),
        shSlice,
        Math.floor(c * colW),
        0,
        Math.ceil(colW) + 0.8,
        ch,
      );
    }
  }, [isTruePanorama, panoImg, webglPanoSupported, yaw, pitch, fovZoom, signboardZoom, dollyTransition, currentPhotoUrl]);

  // Smoothly recenter yaw towards the upcoming turn when step changes
  useEffect(() => {
    setYaw(0);
    setPitch(-4);
    setSignboardZoom(false);
  }, [activeStepIdx]);

  // Step forward / backward with Google Street View dolly-zoom animation
  const triggerStepMove = useCallback(
    (targetIdx: number, dir: 'forward' | 'backward') => {
      if (targetIdx < 0 || targetIdx >= steps.length || targetIdx === activeStepIdx) {
        setAutoWalk(false);
        return;
      }
      setDollyTransition({
        fromUrl: currentPhotoUrl,
        dir,
      });
      onSelectStep(steps[targetIdx], targetIdx);
      window.setTimeout(() => {
        setDollyTransition(null);
      }, 420);
    },
    [steps, activeStepIdx, currentPhotoUrl, onSelectStep],
  );

  // Auto-Walk tour timer
  useEffect(() => {
    if (!autoWalk) return;
    if (activeStepIdx >= steps.length - 1) {
      setAutoWalk(false);
      return;
    }
    const timer = window.setTimeout(() => {
      triggerStepMove(activeStepIdx + 1, 'forward');
    }, 2400);
    return () => window.clearTimeout(timer);
  }, [autoWalk, activeStepIdx, steps.length, triggerStepMove]);

  // Keyboard navigation (Arrow keys to pan/walk just like Google Street View)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        document.activeElement &&
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)
      ) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        setYaw((y) => normalizeAngle(y - 18));
      } else if (e.key === 'ArrowRight') {
        setYaw((y) => normalizeAngle(y + 18));
      } else if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') {
        if (activeStepIdx < steps.length - 1) {
          e.preventDefault();
          triggerStepMove(activeStepIdx + 1, 'forward');
        }
      } else if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') {
        if (activeStepIdx > 0) {
          e.preventDefault();
          triggerStepMove(activeStepIdx - 1, 'backward');
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeStepIdx, steps.length, triggerStepMove]);

  // Turn deflection angle for the ground-projected Google Street View corridor path
  const turnDeflectionDeg = useMemo(() => {
    const ic = activeStep?.icon;
    if (ic === 'left') return -34;
    if (ic === 'right') return 34;
    if (nextStep?.icon === 'left') return -22;
    if (nextStep?.icon === 'right') return 22;
    return 0;
  }, [activeStep?.icon, nextStep?.icon]);

  // Ground road rotation combines upcoming turn deflection minus current camera yaw
  const groundRoadAngle = clamp(turnDeflectionDeg - yaw * 0.72, -68, 68);

  // Corridor floor printed label (just like "Moodabidri - Karkala Rd" printed on the road in Google Maps Street View!)
  const corridorFloorTitle = useMemo(() => {
    if (!activeStep) return venue.name;
    if (nextStep && nextStep.name !== activeStep.name) {
      return `${activeStep.name} → ${nextStep.name}`;
    }
    return activeStep.name;
  }, [activeStep, nextStep, venue.name]);

  // Clickable 360° Door Portal Hotspots placed by Admin on this node
  const activeDoorHotspots = useMemo(() => {
    if (!activeStep) return [];
    return getVenueHotspots(venue.slug, graph.nodes).filter(
      (h) => h.fromNodeId === activeStep.node_id,
    );
  }, [venue.slug, graph.nodes, activeStep]);

  // Nearby rooms on the same floor to render as 3D world-space pins as you pan around
  const nearbyWorldPins = useMemo(() => {
    if (!activeNode) return [];
    const pins: {
      id: string;
      name: string;
      relYaw: number;
      distM: number;
      isDest: boolean;
    }[] = [];

    for (const n of graph.nodes) {
      if (n.id === activeNode.id || n.level !== activeNode.level) continue;
      if (!n.is_place && n.id !== route.to_node) continue;
      const dx = n.x - activeNode.x;
      const dy = n.y - activeNode.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 34 && n.id !== route.to_node) continue;
      const absBearing = (Math.atan2(dx, -dy) * 180) / Math.PI;
      const relYaw = normalizeAngle(absBearing - routeForwardHeading);
      pins.push({
        id: n.id,
        name: n.name,
        relYaw,
        distM: Math.max(1, Math.round(dist)),
        isDest: n.id === route.to_node,
      });
    }
    return pins.sort((a, b) => (a.isDest === b.isDest ? a.distM - b.distM : a.isDest ? -1 : 1)).slice(0, 5);
  }, [activeNode, graph.nodes, route.to_node, routeForwardHeading]);

  // Mini-Map bounds tightly framed around the floor nodes & active route so the blue line & Yellow Pegman fill the mini-map cleanly
  const miniMapData = useMemo(() => {
    const curLevel = activeStep?.level ?? 0;
    const floorNodes = graph.nodes.filter((n) => n.level === curLevel);
    const allN = floorNodes.length > 0 ? floorNodes : graph.nodes;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of allN) {
      minX = Math.min(minX, n.x);
      maxX = Math.max(maxX, n.x);
      minY = Math.min(minY, n.y);
      maxY = Math.max(maxY, n.y);
    }
    if (!Number.isFinite(minX)) {
      minX = 0;
      maxX = 100;
      minY = 0;
      maxY = 100;
    }
    const spanX = Math.max(maxX - minX, 18);
    const spanY = Math.max(maxY - minY, 18);
    const padX = Math.max(spanX * 0.25, 8);
    const padY = Math.max(spanY * 0.25, 8);
    const vx = minX - padX;
    const vy = minY - padY;
    const vw = spanX + padX * 2;
    const vh = spanY + padY * 2;
    const unit = Math.max(vw, vh) / 100;

    // Route polyline points on this floor
    const pts: string[] = [];
    for (const nid of route.path) {
      const n = nodeMap.get(nid);
      if (n && n.level === curLevel) {
        pts.push(`${n.x},${n.y}`);
      }
    }

    return {
      viewBox: `${vx} ${vy} ${vw} ${vh}`,
      unit,
      floorNodes: allN,
      polyline: pts.join(' '),
      curLevel,
    };
  }, [activeStep?.level, graph.nodes, route.path, nodeMap]);

  const absCompassHeading = normalizeAngle(routeForwardHeading + yaw);
  const isFinalStep = activeStepIdx >= steps.length - 1;

  // Pan offset for standard (non-360°) doorway/corridor photos: gentle ±9% parallax so it NEVER pans into dark sidebars!
  const panShiftPct = isTruePanorama ? clamp((-yaw / 180) * 34, -34, 34) : clamp((-yaw / 60) * 8, -8, 8);
  const tiltShiftPct = isTruePanorama ? clamp((pitch / 24) * 10, -10, 10) : clamp((pitch / 24) * 4, -4, 4);

  return (
    <div
      ref={stageRef}
      style={{ touchAction: 'pan-y' }}
      className={`relative h-full w-full overflow-hidden select-none bg-[#070B14] text-white ${
        isDraggingLook ? 'cursor-grabbing' : 'cursor-grab'
      }`}
      onMouseDown={(e) => {
        if ((e.target as HTMLElement).closest('button, a, [data-no-drag="true"]')) return;
        setIsDraggingLook(true);
        dragRef.current = {
          startX: e.clientX,
          startY: e.clientY,
          initYaw: yaw,
          initPitch: pitch,
          moved: false,
        };
      }}
      onMouseMove={(e) => {
        if (!dragRef.current) return;
        const dx = e.clientX - dragRef.current.startX;
        const dy = e.clientY - dragRef.current.startY;
        if (Math.hypot(dx, dy) > 5) {
          dragRef.current.moved = true;
        }
        setYaw(normalizeAngle(dragRef.current.initYaw - dx * 0.35));
        const maxPitch = isTruePanorama ? 58 : 24;
        setPitch(clamp(dragRef.current.initPitch + dy * 0.22, -maxPitch, maxPitch));
      }}
      onMouseUp={(e) => {
        const wasMoved = dragRef.current?.moved ?? false;
        dragRef.current = null;
        setIsDraggingLook(false);

        // If user clicked the floor road area without dragging, walk forward just like Google Street View!
        if (!wasMoved && !(e.target as HTMLElement).closest('button, a, [data-no-drag="true"]')) {
          const rect = stageRef.current?.getBoundingClientRect();
          if (rect) {
            const relY = (e.clientY - rect.top) / rect.height;
            if (relY >= 0.54 && activeStepIdx < steps.length - 1) {
              triggerStepMove(activeStepIdx + 1, 'forward');
            }
          }
        }
      }}
      onMouseLeave={() => {
        dragRef.current = null;
        setIsDraggingLook(false);
      }}
      onTouchStart={(e) => {
        if ((e.target as HTMLElement).closest('button, a, [data-no-drag="true"]')) return;
        if (e.touches.length === 1) {
          const t = e.touches[0];
          dragRef.current = {
            startX: t.clientX,
            startY: t.clientY,
            initYaw: yaw,
            initPitch: pitch,
            moved: false,
          };
        }
      }}
      onTouchMove={(e) => {
        if (!dragRef.current || e.touches.length !== 1) return;
        const t = e.touches[0];
        const dx = t.clientX - dragRef.current.startX;
        const dy = t.clientY - dragRef.current.startY;
        if (Math.hypot(dx, dy) > 6) {
          dragRef.current.moved = true;
        }
        setYaw(normalizeAngle(dragRef.current.initYaw - dx * 0.42));
        const maxPitch = isTruePanorama ? 58 : 24;
        setPitch(clamp(dragRef.current.initPitch + dy * 0.24, -maxPitch, maxPitch));
      }}
      onTouchEnd={() => {
        dragRef.current = null;
      }}
      onWheel={(e) => {
        const delta = e.deltaY < 0 ? 0.14 : -0.14;
        setFovZoom((z) => clamp(+(z + delta).toFixed(2), 1, 2.2));
      }}
    >
      {/* ===================================================================== */}
      {/* 1. 360° PANORAMIC CORRIDOR PHOTO STAGE + DOLLY-ZOOM MOTION TRANSITION */}
      {/* ===================================================================== */}
      <div className="absolute inset-0 overflow-hidden bg-[#060A14]">
        {currentPhotoUrl ? (
          isTruePanorama ? (
            /* TRUE 3D SPHERICAL WEBGL 360° PANORAMA STAGE (WITH 2D CANVAS FALLBACK) */
            <div className="relative h-full w-full">
              {webglPanoSupported ? (
                <WebGLSpherePanorama
                  img={panoImg}
                  photoUrl={currentPhotoUrl}
                  yaw={yaw}
                  pitch={pitch}
                  effectiveZoom={
                    (signboardZoom ? 1.55 : fovZoom) * (dollyTransition ? 1.16 : 1)
                  }
                  onWebGLUnavailable={() => setWebglPanoSupported(false)}
                />
              ) : (
                <canvas
                  ref={panoCanvasRef}
                  className="h-full w-full block"
                />
              )}
            </div>
          ) : (
            /* FULL-BLEED CRISP CORRIDOR / DOORWAY PHOTO STAGE (ZERO BLACK SIDEBARS!) */
            <div
              style={{
                transform: `scale(${
                  (signboardZoom ? 1.55 : Math.max(1.14, fovZoom * 1.12)) * (dollyTransition ? 1.18 : 1)
                }) translate3d(${panShiftPct}%, ${signboardZoom ? 12 : tiltShiftPct}%, 0)`,
                transition: isDraggingLook
                  ? 'none'
                  : dollyTransition
                    ? 'transform 420ms cubic-bezier(0.22, 1, 0.36, 1)'
                    : 'transform 200ms ease-out',
              }}
              className="relative h-full w-full overflow-hidden flex items-center justify-center"
            >
              <img
                src={currentPhotoUrl}
                alt={activeStep?.name || venue.name}
                onError={() => {
                  if (activeStep?.photo_url) {
                    setFailedUrls((prev) => new Set(prev).add(activeStep.photo_url!));
                  }
                }}
                className={`h-full w-full object-cover object-center transition-all duration-300 ${
                  dollyTransition ? 'scale-105 blur-[1px]' : 'scale-100'
                }`}
              />
            </div>
          )
        ) : (
          /* INTERACTIVE 3D PERSPECTIVE ARCHITECTURAL CORRIDOR STAGE (Zero-Photo Fallback!) */
          (() => {
            const vpX = clamp(200 - yaw * 1.45 + turnDeflectionDeg * 0.85, 75, 325);
            const vpY = clamp(106 + pitch * 1.65, 68, 142);
            const isLiftOrStair =
              activeStep?.icon === 'lift' ||
              activeStep?.icon === 'up' ||
              activeStep?.icon === 'down';
            const portalW = 68;
            const portalH = 74;
            const pLeft = vpX - portalW / 2;
            const pRight = vpX + portalW / 2;
            const pTop = vpY - portalH * 0.48;
            const pBot = vpY + portalH * 0.52;
            const accentHex = isFinalStep ? '#10b981' : '#38bdf8';

            return (
              <div
                style={{
                  transform: `scale(${
                    (signboardZoom ? 1.42 : fovZoom) * (dollyTransition ? 1.15 : 1)
                  })`,
                  transition: isDraggingLook
                    ? 'none'
                    : dollyTransition
                      ? 'transform 400ms cubic-bezier(0.22, 1, 0.36, 1)'
                      : 'transform 160ms ease-out',
                }}
                className="relative h-full w-full overflow-hidden bg-[#050A18]"
              >
                <svg
                  viewBox="0 0 400 240"
                  preserveAspectRatio="xMidYMid slice"
                  className="h-full w-full block"
                  aria-hidden="true"
                >
                  <defs>
                    <linearGradient id="corridorCeil" x1="0%" y1="0%" x2="0%" y2="100%">
                      <stop offset="0%" stopColor="#091328" />
                      <stop offset="100%" stopColor="#0F2042" />
                    </linearGradient>
                    <linearGradient id="corridorFloor" x1="0%" y1="0%" x2="0%" y2="100%">
                      <stop offset="0%" stopColor="#0B1730" />
                      <stop offset="100%" stopColor="#050914" />
                    </linearGradient>
                    <linearGradient id="corridorWallL" x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor="#081226" />
                      <stop offset="100%" stopColor="#102347" />
                    </linearGradient>
                    <linearGradient id="corridorWallR" x1="100%" y1="0%" x2="0%" y2="0%">
                      <stop offset="0%" stopColor="#081226" />
                      <stop offset="100%" stopColor="#102347" />
                    </linearGradient>
                    <radialGradient id="portalGlow" cx="50%" cy="50%" r="60%">
                      <stop offset="0%" stopColor={accentHex} stopOpacity="0.38" />
                      <stop offset="100%" stopColor="#070E20" stopOpacity="0.95" />
                    </radialGradient>
                  </defs>

                  {/* 3D Perspective Ceiling, Floor, Left & Right Architectural Corridor Walls */}
                  <polygon points={`0,0 400,0 ${pRight},${pTop} ${pLeft},${pTop}`} fill="url(#corridorCeil)" />
                  <polygon points={`0,240 400,240 ${pRight},${pBot} ${pLeft},${pBot}`} fill="url(#corridorFloor)" />
                  <polygon points={`0,0 ${pLeft},${pTop} ${pLeft},${pBot} 0,240`} fill="url(#corridorWallL)" />
                  <polygon points={`400,0 ${pRight},${pTop} ${pRight},${pBot} 400,240`} fill="url(#corridorWallR)" />

                  {/* Perspective Floor Tile Grid Lines */}
                  {[-0.75, -0.45, -0.18, 0.18, 0.45, 0.75].map((f, idx) => (
                    <line
                      key={`fl-${idx}`}
                      x1={vpX + f * (portalW * 0.48)}
                      y1={pBot}
                      x2={200 + f * 240}
                      y2={240}
                      stroke="#38bdf8"
                      strokeOpacity="0.14"
                      strokeWidth="0.9"
                    />
                  ))}
                  {[0.22, 0.48, 0.76].map((t, idx) => {
                    const y = pBot + (240 - pBot) * t;
                    const xl = pLeft * (1 - t);
                    const xr = pRight + (400 - pRight) * t;
                    return (
                      <line
                        key={`ft-${idx}`}
                        x1={xl}
                        y1={y}
                        x2={xr}
                        y2={y}
                        stroke="#38bdf8"
                        strokeOpacity={0.1 + t * 0.12}
                        strokeWidth="0.9"
                      />
                    );
                  })}

                  {/* Linear Ceiling Skylight LED Strips */}
                  {[0.18, 0.46, 0.78].map((t, idx) => {
                    const y = pTop * (1 - t);
                    const halfW = (portalW * 0.28) * (1 - t) + 64 * t;
                    const cx = vpX * (1 - t) + 200 * t;
                    return (
                      <line
                        key={`led-${idx}`}
                        x1={cx - halfW}
                        y1={y}
                        x2={cx + halfW}
                        y2={y}
                        stroke="#bae6fd"
                        strokeOpacity={0.55 - t * 0.15}
                        strokeWidth={2.2 + t * 2}
                        strokeLinecap="round"
                      />
                    );
                  })}

                  {/* Glowing Architectural Cove & Baseboard Neon Trim */}
                  <line x1="0" y1="0" x2={pLeft} y2={pTop} stroke="#38bdf8" strokeOpacity="0.45" strokeWidth="1.4" />
                  <line x1="400" y1="0" x2={pRight} y2={pTop} stroke="#38bdf8" strokeOpacity="0.45" strokeWidth="1.4" />
                  <line x1="0" y1="240" x2={pLeft} y2={pBot} stroke={accentHex} strokeOpacity="0.72" strokeWidth="2" />
                  <line x1="400" y1="240" x2={pRight} y2={pBot} stroke={accentHex} strokeOpacity="0.72" strokeWidth="2" />

                  {/* Receding Left & Right Glass Room Doorway Frames */}
                  {[0.28, 0.64].map((t, idx) => {
                    const xL1 = pLeft * (1 - t);
                    const xL2 = pLeft * (1 - (t + 0.16));
                    const yB1 = pBot + (240 - pBot) * t;
                    const yB2 = pBot + (240 - pBot) * (t + 0.16);
                    const yT1 = pTop * (1 - t) + 18 * t;
                    const yT2 = pTop * (1 - (t + 0.16)) + 18 * (t + 0.16);

                    const xR1 = pRight + (400 - pRight) * t;
                    const xR2 = pRight + (400 - pRight) * (t + 0.16);
                    return (
                      <React.Fragment key={`doors-${idx}`}>
                        <polygon
                          points={`${xL1},${yT1 + 14} ${xL2},${yT2 + 16} ${xL2},${yB2} ${xL1},${yB1}`}
                          fill="rgba(14, 165, 233, 0.08)"
                          stroke="#38bdf8"
                          strokeOpacity="0.42"
                          strokeWidth="1.1"
                        />
                        <polygon
                          points={`${xR1},${yT1 + 14} ${xR2},${yT2 + 16} ${xR2},${yB2} ${xR1},${yB1}`}
                          fill="rgba(99, 102, 241, 0.08)"
                          stroke="#818cf8"
                          strokeOpacity="0.42"
                          strokeWidth="1.1"
                        />
                      </React.Fragment>
                    );
                  })}

                  {/* End-of-Corridor 3D Glass Atrium / Lift / Destination Portal */}
                  <rect
                    x={pLeft}
                    y={pTop}
                    width={portalW}
                    height={portalH}
                    rx="4"
                    fill="url(#portalGlow)"
                    stroke={accentHex}
                    strokeWidth="1.8"
                  />
                  {isLiftOrStair ? (
                    <g>
                      <line
                        x1={vpX}
                        y1={pTop + 8}
                        x2={vpX}
                        y2={pBot}
                        stroke="#22d3ee"
                        strokeWidth="1.4"
                      />
                      <rect
                        x={vpX - 18}
                        y={pTop + 10}
                        width="36"
                        height={portalH - 12}
                        fill="rgba(34,211,238,0.14)"
                        stroke="#67e8f9"
                        strokeWidth="1"
                      />
                    </g>
                  ) : (
                    <g>
                      <rect
                        x={vpX - 16}
                        y={pTop + 16}
                        width="32"
                        height={portalH - 16}
                        rx="2"
                        fill="rgba(15, 23, 42, 0.72)"
                        stroke={accentHex}
                        strokeOpacity="0.7"
                        strokeWidth="1.2"
                      />
                      <rect
                        x={vpX - 22}
                        y={pTop + 5}
                        width="44"
                        height="8"
                        rx="2"
                        fill="rgba(16, 185, 129, 0.25)"
                        stroke="#34d399"
                        strokeWidth="0.9"
                      />
                    </g>
                  )}
                </svg>
              </div>
            );
          })()
        )}

        {/* Previous frame dolly-zoom cross-fade overlay (matches frame_2.jpg forward motion transition!) */}
        {dollyTransition?.fromUrl && (
          <img
            src={dollyTransition.fromUrl}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-[3] h-full w-full object-cover opacity-0 scale-150 blur-sm transition-all duration-400"
          />
        )}

        {/* Subtle Google Street View Horizon & Ground Vignette */}
        <div className="pointer-events-none absolute inset-0 z-[4] bg-gradient-to-t from-black/75 via-transparent to-black/35" />

        {/* Interactive Click-on-Door 360° Street View Portal Hotspots */}
        {activeDoorHotspots.map((hs) => {
          const shiftedX = isTruePanorama
            ? ((((hs.xPct - (yaw / 360) * 100) % 100) + 100) % 100)
            : clamp(hs.xPct + panShiftPct * 0.8, 8, 92);
          if (shiftedX < 6 || shiftedX > 94) return null;
          return (
            <button
              key={hs.id}
              type="button"
              data-no-drag="true"
              style={{ left: `${shiftedX}%`, top: `${hs.yPct}%` }}
              onClick={(e) => {
                e.stopPropagation();
                const stepIdx = steps.findIndex((s) => s.node_id === hs.toNodeId);
                if (stepIdx >= 0) {
                  triggerStepMove(stepIdx, stepIdx > activeStepIdx ? 'forward' : 'backward');
                } else if (onChangeDestination) {
                  onChangeDestination(hs.toNodeId);
                }
              }}
              className="pointer-events-auto -translate-x-1/2 -translate-y-1/2 absolute z-[14] inline-flex items-center gap-1.5 rounded-full bg-emerald-500/95 px-3 py-1.5 text-[11px] font-black text-slate-950 shadow-[0_0_22px_rgba(16,185,129,0.75)] ring-2 ring-white hover:scale-105 active:scale-95 transition"
            >
              <span>🚪 Enter {hs.toName} →</span>
            </button>
          );
        })}
      </div>

      {/* ===================================================================== */}
      {/* 2. GOOGLE MAPS LIVE VIEW AR WALL DOOR PINS (LEFT / RIGHT CORRIDOR)   */}
      {/* ===================================================================== */}
      {(() => {
        const leftWallPin =
          activeStep?.door_side === 'left'
            ? {
                label: activeStep.name,
                sub: isFinalStep ? '🎯 Target Door · Left Wall' : '🚪 Door on Left',
                isDest: isFinalStep,
              }
            : nextStep?.door_side === 'left'
              ? {
                  label: nextStep.name,
                  sub: `Ahead Left · ~${nextStep.steps_count || Math.max(1, Math.round((nextStep.distance_m || 4) / 0.72))} steps`,
                  isDest: activeStepIdx + 1 === steps.length - 1,
                }
              : nearbyWorldPins.find((p) => p.relYaw < -6 && p.relYaw > -115)
                ? {
                    label: nearbyWorldPins.find((p) => p.relYaw < -6 && p.relYaw > -115)!.name,
                    sub: `Left Wall · ${nearbyWorldPins.find((p) => p.relYaw < -6 && p.relYaw > -115)!.distM}m`,
                    isDest: nearbyWorldPins.find((p) => p.relYaw < -6 && p.relYaw > -115)!.isDest,
                  }
                : null;

        const rightWallPin =
          activeStep?.door_side === 'right'
            ? {
                label: activeStep.name,
                sub: isFinalStep ? '🎯 Target Door · Right Wall' : '🚪 Door on Right',
                isDest: isFinalStep,
              }
            : nextStep?.door_side === 'right'
              ? {
                  label: nextStep.name,
                  sub: `Ahead Right · ~${nextStep.steps_count || Math.max(1, Math.round((nextStep.distance_m || 4) / 0.72))} steps`,
                  isDest: activeStepIdx + 1 === steps.length - 1,
                }
              : nearbyWorldPins.find((p) => p.relYaw > 6 && p.relYaw < 115)
                ? {
                    label: nearbyWorldPins.find((p) => p.relYaw > 6 && p.relYaw < 115)!.name,
                    sub: `Right Wall · ${nearbyWorldPins.find((p) => p.relYaw > 6 && p.relYaw < 115)!.distM}m`,
                    isDest: nearbyWorldPins.find((p) => p.relYaw > 6 && p.relYaw < 115)!.isDest,
                  }
                : null;

        return (
          <div className="pointer-events-none absolute inset-x-2.5 top-[39%] z-[11] flex items-center justify-between gap-2">
            {/* Left Corridor Wall Floating AR Pin */}
            {leftWallPin ? (
              <div
                style={{
                  transform: `perspective(320px) rotateY(14deg) translateX(${clamp(-yaw * 0.25, -14, 14)}px)`,
                }}
                className={`flex items-center gap-1.5 rounded-2xl px-2.5 py-1.5 ring-1 shadow-xl transition-transform duration-150 max-w-[162px] sm:max-w-[210px] ${
                  leftWallPin.isDest
                    ? 'bg-emerald-600/95 text-white ring-emerald-300 shadow-emerald-950/60'
                    : 'bg-slate-950/85 text-cyan-100 ring-cyan-400/45 shadow-black/70'
                }`}
              >
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/15 text-[11px] font-black">
                  ⬅
                </span>
                <div className="min-w-0">
                  <div className="truncate text-[11px] sm:text-xs font-extrabold leading-tight">
                    {leftWallPin.label}
                  </div>
                  <div className="truncate text-[9px] font-bold opacity-85">
                    {leftWallPin.sub}
                  </div>
                </div>
              </div>
            ) : (
              <div />
            )}

            {/* Right Corridor Wall Floating AR Pin */}
            {rightWallPin ? (
              <div
                style={{
                  transform: `perspective(320px) rotateY(-14deg) translateX(${clamp(-yaw * 0.25, -14, 14)}px)`,
                }}
                className={`flex items-center gap-1.5 rounded-2xl px-2.5 py-1.5 ring-1 shadow-xl transition-transform duration-150 max-w-[162px] sm:max-w-[210px] ${
                  rightWallPin.isDest
                    ? 'bg-emerald-600/95 text-white ring-emerald-300 shadow-emerald-950/60'
                    : 'bg-slate-950/85 text-cyan-100 ring-cyan-400/45 shadow-black/70'
                }`}
              >
                <div className="min-w-0 text-right">
                  <div className="truncate text-[11px] sm:text-xs font-extrabold leading-tight">
                    {rightWallPin.label}
                  </div>
                  <div className="truncate text-[9px] font-bold opacity-85">
                    {rightWallPin.sub}
                  </div>
                </div>
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/15 text-[11px] font-black">
                  ➡
                </span>
              </div>
            ) : (
              <div />
            )}
          </div>
        );
      })()}

      {/* ===================================================================== */}
      {/* 3. GOOGLE STREET VIEW 3D GROUND-PROJECTED ROAD, CHEVRONS & DISC (^)   */}
      {/* ===================================================================== */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[54%] z-[9] flex items-end justify-center overflow-hidden">
        {/* 3D Perspective Road / Corridor Carpet on the Floor */}
        <div
          style={{
            transform: `perspective(360px) rotateX(${clamp(60 - pitch * 0.35, 50, 70)}deg) rotateZ(${groundRoadAngle}deg)`,
            transformOrigin: '50% 100%',
          }}
          className="relative w-52 sm:w-80 h-full flex flex-col items-center justify-start pt-2 transition-transform duration-100"
        >
          {/* Google Street View Translucent Corridor Path Strip */}
          <div
            className="absolute inset-x-4 inset-y-0 rounded-t-full"
            style={{
              background: isFinalStep
                ? 'linear-gradient(to top, rgba(16, 185, 129, 0.45) 0%, rgba(52, 211, 153, 0.28) 65%, rgba(52, 211, 153, 0.04) 100%)'
                : 'linear-gradient(to top, rgba(37, 99, 235, 0.48) 0%, rgba(56, 189, 248, 0.34) 65%, rgba(56, 189, 248, 0.05) 100%)',
              boxShadow: isFinalStep
                ? 'inset 0 0 28px rgba(52, 211, 153, 0.38)'
                : 'inset 0 0 28px rgba(56, 189, 248, 0.38)',
              borderLeft: isFinalStep
                ? '2.5px solid rgba(167, 243, 208, 0.65)'
                : '2.5px solid rgba(186, 230, 253, 0.65)',
              borderRight: isFinalStep
                ? '2.5px solid rgba(167, 243, 208, 0.65)'
                : '2.5px solid rgba(186, 230, 253, 0.65)',
            }}
          />

          {/* Google Street View White 'X' Intersection Waypoint + Staggered 3D Perspective Neon Floor Chevrons */}
          {!isFinalStep && (
            <div className="relative z-10 flex flex-col items-center gap-1.5 pt-1 select-none">
              <div className="text-cyan-100 font-sans text-lg sm:text-xl font-black tracking-widest drop-shadow-[0_2px_6px_rgba(34,211,238,0.95)]">
                ✕
              </div>
              {(['street-chevron-1', 'street-chevron-2', 'street-chevron-3'] as const).map(
                (animCls, idx) => (
                  <svg
                    key={idx}
                    viewBox="0 0 56 24"
                    className={`h-5 w-14 sm:h-6 sm:w-16 ${animCls} drop-shadow-[0_4px_10px_rgba(34,211,238,0.9)]`}
                  >
                    <path
                      d="M6 19 L28 5 L50 19"
                      fill="none"
                      stroke="#0284c7"
                      strokeWidth="7.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M6 19 L28 5 L50 19"
                      fill="none"
                      stroke="#F0F9FF"
                      strokeWidth="4.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                ),
              )}
            </div>
          )}
        </div>
      </div>

      {/* Centered 3D Floor Text + Clickable Ground Chevron Disc ( ( ^ ) ) — Never Overlapped by Mini-Map! */}
      <div className="pointer-events-none absolute inset-x-0 bottom-[21%] sm:bottom-[20%] z-[15] flex flex-col items-center justify-center gap-2">
        {/* 3D Perspective Corridor Name Badge on Floor */}
        <div
          style={{
            transform: 'perspective(300px) rotateX(28deg)',
            textShadow: '0 2px 6px rgba(0,0,0,0.95)',
          }}
          className="rounded-full bg-slate-950/75 px-3.5 py-1 font-display text-xs sm:text-sm font-black uppercase tracking-wider text-white ring-1 ring-white/25 shadow-lg max-w-[230px] sm:max-w-xs truncate"
        >
          {corridorFloorTitle}
        </div>

        {!isFinalStep ? (
          <button
            type="button"
            data-no-drag="true"
            onClick={(e) => {
              e.stopPropagation();
              triggerStepMove(activeStepIdx + 1, 'forward');
            }}
            title={`Walk forward to ${nextStep?.name || 'next step'}`}
            style={{
              transform: `perspective(260px) rotateX(46deg) rotateZ(${clamp(groundRoadAngle * 0.5, -35, 35)}deg)`,
            }}
            className="pointer-events-auto group flex h-16 w-20 sm:h-20 sm:w-24 items-center justify-center rounded-full bg-white/60 ring-4 ring-white shadow-[0_8px_32px_rgba(0,0,0,0.7)] hover:bg-white/85 hover:scale-110 active:scale-95 transition-all cursor-pointer"
          >
            <svg viewBox="0 0 48 48" className="h-11 w-11 drop-shadow-[0_2px_4px_rgba(0,0,0,0.75)]">
              <path
                d="M11 30 L24 16 L37 30"
                fill="none"
                stroke="#0f172a"
                strokeWidth="7"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M11 30 L24 16 L37 30"
                fill="none"
                stroke="#ffffff"
                strokeWidth="4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        ) : (
          <div
            data-no-drag="true"
            className="pointer-events-auto flex flex-col items-center gap-1.5 rounded-2xl bg-slate-950/90 px-3.5 py-2.5 ring-2 ring-emerald-400/80 shadow-2xl max-w-[270px] sm:max-w-sm"
          >
            <div className="flex items-center gap-1.5 rounded-full bg-emerald-600 px-3 py-1 text-[11px] sm:text-xs font-black uppercase tracking-wider text-white shadow">
              <span>
                🎯 Arrived · {activeStep?.name}
                {activeStep?.door_side && activeStep.door_side !== 'ahead'
                  ? ` (${activeStep.door_side.toUpperCase()})`
                  : ''}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-1.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setSignboardZoom((z) => !z);
                }}
                className={`rounded-xl px-2.5 py-1 text-[10px] sm:text-[11px] font-extrabold ring-1 transition ${
                  signboardZoom
                    ? 'bg-amber-400 text-slate-950 ring-amber-200'
                    : 'bg-white/15 text-cyan-200 ring-white/20 hover:bg-white/25'
                }`}
              >
                {signboardZoom ? '🔍 Reset View' : '🔍 Zoom Door Plate'}
              </button>

              {steps.length > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectStep(steps[0], 0);
                  }}
                  className="rounded-xl bg-white/15 px-2.5 py-1 text-[10px] sm:text-[11px] font-extrabold text-white ring-1 ring-white/20 hover:bg-white/25 transition"
                >
                  ↺ Replay Walk
                </button>
              )}
            </div>

            {onChangeDestination && (
              <div className="w-full pt-1 border-t border-white/15 flex items-center gap-1 overflow-x-auto no-scrollbar">
                <span className="text-[9px] font-extrabold uppercase tracking-wider text-emerald-300 shrink-0">
                  Next:
                </span>
                {graph.nodes
                  .filter((n) => n.is_place && n.id !== activeStep?.node_id)
                  .slice(0, 6)
                  .map((rm) => (
                    <button
                      key={`arr-next-${rm.id}`}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onChangeDestination(rm.id);
                      }}
                      className="shrink-0 rounded-lg bg-emerald-500/20 px-2 py-0.5 text-[10px] font-extrabold text-emerald-200 ring-1 ring-emerald-400/40 hover:bg-emerald-500 hover:text-slate-950 transition"
                    >
                      {rm.name}
                    </button>
                  ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ===================================================================== */}
      {/* 4. TOP BAR: GOOGLE MAPS STREET VIEW CARD + ACTION BUTTONS (0 OVERLAP) */}
      {/* ===================================================================== */}
      <div
        data-no-drag="true"
        className="absolute top-2.5 inset-x-2.5 z-20 flex items-start justify-between gap-2 pointer-events-none"
      >
        {/* Left: Compact Google Street View Info Card */}
        <div className="pointer-events-auto min-w-0 flex-1 max-w-[235px] sm:max-w-[325px] rounded-2xl bg-[#11161F]/95 p-2.5 sm:p-3.5 text-white ring-1 ring-white/20 shadow-2xl">
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-white text-[10px] font-black text-blue-600">
                G
              </span>
              <h3 className="font-display text-xs sm:text-sm font-extrabold text-white truncate">
                {activeStep?.short_action || activeStep?.name || venue.name}
              </h3>
            </div>
            <span className="shrink-0 rounded-md bg-blue-600 px-1.5 py-0.5 text-[10px] font-extrabold text-white">
              {activeStepIdx + 1}/{steps.length}
            </span>
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-slate-300">
            <span className="truncate">
              {formatLevel(activeStep?.level ?? 0, activeNode?.floor_name)}
            </span>
            {activeStep && activeStep.distance_m > 0 && (
              <span className="rounded bg-emerald-500/20 px-1.5 py-0.2 font-extrabold text-emerald-300">
                {Math.round(activeStep.distance_m)}m · ~{activeStep.steps_count || Math.max(1, Math.round(activeStep.distance_m / 0.72))} steps
              </span>
            )}
            {activeStep?.door_side && activeStep.door_side !== 'ahead' && (
              <span className="rounded bg-amber-500/25 px-1.5 py-0.2 font-extrabold text-amber-200">
                🚪 {activeStep.door_side.toUpperCase()}
              </span>
            )}
          </div>

          <p className="mt-1 text-[11px] font-semibold text-slate-100 leading-snug line-clamp-2">
            {activeStep?.instruction}
          </p>

          {/* Desktop-Only Card Button Row (Mobile uses bottom thumb bar + top-right Auto-Walk pill!) */}
          <div className="hidden sm:flex mt-2.5 items-center gap-1.5 border-t border-white/10 pt-2">
            <button
              type="button"
              disabled={activeStepIdx <= 0}
              onClick={() => triggerStepMove(activeStepIdx - 1, 'backward')}
              className="inline-flex items-center justify-center rounded-xl bg-white/10 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-white/20 disabled:opacity-35 transition"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              Prev
            </button>
            <button
              type="button"
              onClick={() => setAutoWalk((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-[11px] font-extrabold transition ${
                autoWalk
                  ? 'bg-amber-400 text-slate-950 shadow-md'
                  : 'bg-white/10 text-cyan-300 hover:bg-white/20'
              }`}
            >
              {autoWalk ? (
                <>
                  <Pause className="h-3 w-3" /> Pause
                </>
              ) : (
                <>
                  <Play className="h-3 w-3" /> Auto-Walk
                </>
              )}
            </button>
            {onSpeakStep && activeStep && (
              <button
                type="button"
                onClick={() => onSpeakStep(activeStep)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-xl bg-white/10 text-slate-200 hover:bg-white/20 transition"
                title="Speak direction"
              >
                <Volume2 className="h-3.5 w-3.5 text-cyan-300" />
              </button>
            )}
            <button
              type="button"
              disabled={isFinalStep}
              onClick={() => triggerStepMove(activeStepIdx + 1, 'forward')}
              className="ml-auto inline-flex items-center gap-1 rounded-xl bg-blue-600 px-3 py-1.5 text-[11px] font-extrabold text-white hover:bg-blue-500 disabled:opacity-35 transition shadow-md"
            >
              Step
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Right: Non-Overlapping Quick Action Pills (Auto-Walk + Gyro 360° + Zoom + Share, all >=40px!) */}
        <div className="pointer-events-auto flex flex-col sm:flex-row items-end sm:items-center gap-1.5 shrink-0">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setAutoWalk((v) => !v)}
              className={`sm:hidden inline-flex min-h-[40px] items-center gap-1 rounded-full px-3 py-1.5 text-xs font-extrabold ring-1 shadow-lg transition ${
                autoWalk
                  ? 'bg-amber-400 text-slate-950 ring-amber-200'
                  : 'bg-[#11161F]/95 text-cyan-300 ring-white/20'
              }`}
              title="Auto-Walk Route"
            >
              {autoWalk ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              <span>{autoWalk ? 'Pause' : 'Walk'}</span>
            </button>

            {isTruePanorama ? (
              <button
                type="button"
                onClick={() => void toggleGyroMode()}
                className={`inline-flex min-h-[40px] items-center gap-1 rounded-full px-3 py-1.5 text-xs font-extrabold ring-1 shadow-lg transition ${
                  gyroEnabled
                    ? 'bg-cyan-400 text-slate-950 ring-cyan-200'
                    : 'bg-[#11161F]/95 text-emerald-300 ring-white/20 hover:bg-[#1B2230]'
                }`}
                title="Move your phone to look around in 360° (Gyroscope Sensor)"
              >
                <span>🌐 {gyroEnabled ? '360° ON' : '360° Gyro'}</span>
              </button>
            ) : (
              <span className="hidden sm:inline-flex items-center gap-1 rounded-full bg-[#11161F]/95 px-2.5 py-1.5 text-[10px] font-extrabold text-cyan-200 ring-1 ring-white/20 shadow-lg">
                📷 HD View
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {currentPhotoUrl && onOpenLightbox && (
              <button
                type="button"
                onClick={() =>
                  onOpenLightbox(
                    currentPhotoUrl,
                    `${activeStep?.name || venue.name} (${formatLevel(activeStep?.level ?? 0)})`,
                  )
                }
                className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[#11161F]/95 text-white ring-1 ring-white/20 shadow-lg hover:bg-[#1B2230] transition"
                title="Inspect full photo"
                aria-label="Inspect full photo"
              >
                <Maximize2 className="h-4 w-4 text-cyan-300" />
              </button>
            )}
            {onShareRoute && (
              <button
                type="button"
                onClick={onShareRoute}
                className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[#11161F]/95 text-white ring-1 ring-white/20 shadow-lg hover:bg-[#1B2230] transition"
                title="Share Route"
                aria-label="Share Route"
              >
                <Share2 className="h-4 w-4" />
              </button>
            )}
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                className="hidden sm:inline-flex h-10 w-10 items-center justify-center rounded-full bg-[#11161F]/95 text-white ring-1 ring-white/20 shadow-lg hover:bg-[#1B2230] transition"
                title="Exit Street View"
                aria-label="Exit Street View"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* 6. BOTTOM-LEFT LIVE PIP RADAR MINI-MAP WITH BLUEPRINT & ROTATING FOV CONE */}
      {/* ===================================================================== */}
      <div
        data-no-drag="true"
        className={`absolute bottom-2.5 left-2.5 z-20 overflow-hidden rounded-2xl bg-[#070D1F]/92 ring-1 ring-cyan-400/45 shadow-[0_12px_32px_rgba(0,0,0,0.75)] backdrop-blur-md transition-all duration-200 ${
          miniMapExpanded
            ? 'h-48 w-60 sm:h-56 sm:w-72'
            : 'h-24 w-32 sm:h-28 sm:w-44'
        }`}
      >
        <svg
          viewBox={miniMapData.viewBox}
          preserveAspectRatio="xMidYMid meet"
          className="h-full w-full bg-[#080F24]"
        >
          <defs>
            <radialGradient id="pipRadarCone" cx="50%" cy="100%" r="100%">
              <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.65" />
              <stop offset="70%" stopColor="#38bdf8" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
            </radialGradient>
          </defs>

          {/* Building Floor Outlines + Optional Blueprint Overlay */}
          {venue.buildings.map((b) => {
            const fl = b.floors.find((f) => f.level === miniMapData.curLevel);
            return (
              <g key={b.id}>
                <rect
                  x={b.x}
                  y={b.y}
                  width={b.w}
                  height={b.d}
                  rx={miniMapData.unit * 1.6}
                  fill="#0F172A"
                  stroke="#38BDF8"
                  strokeOpacity={0.35}
                  strokeWidth={miniMapData.unit * 0.6}
                />
                {fl?.blueprint_url && (
                  <image
                    href={mediaUrl(fl.blueprint_url)}
                    x={b.x}
                    y={b.y}
                    width={b.w}
                    height={b.d}
                    preserveAspectRatio="xMidYMid meet"
                    opacity={0.42}
                  />
                )}
              </g>
            );
          })}

          {/* Glowing Neon Route Polyline */}
          {miniMapData.polyline && (
            <>
              <polyline
                points={miniMapData.polyline}
                fill="none"
                stroke="#06B6D4"
                strokeOpacity={0.32}
                strokeWidth={miniMapData.unit * 4.2}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <polyline
                points={miniMapData.polyline}
                fill="none"
                stroke="#38BDF8"
                strokeWidth={miniMapData.unit * 2.0}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </>
          )}

          {/* Floor Nodes (click any node on mini-map to jump to that step!) */}
          {miniMapData.floorNodes.map((n) => {
            const stepMatchIdx = steps.findIndex((s) => s.node_id === n.id);
            const isDest = n.id === route.to_node;
            return (
              <circle
                key={n.id}
                cx={n.x}
                cy={n.y}
                r={isDest ? miniMapData.unit * 2.4 : miniMapData.unit * 1.25}
                fill={isDest ? '#FB7185' : stepMatchIdx >= 0 ? '#38BDF8' : '#475569'}
                stroke="#0F172A"
                strokeWidth={miniMapData.unit * 0.45}
                className={stepMatchIdx >= 0 ? 'cursor-pointer' : ''}
                onClick={(e) => {
                  e.stopPropagation();
                  if (stepMatchIdx >= 0) {
                    onSelectStep(steps[stepMatchIdx], stepMatchIdx);
                  }
                }}
              />
            );
          })}

          {/* Radar Beacon + Live Rotating FOV Sweep Cone at Current Position */}
          {activeNode && (
            <g transform={`translate(${activeNode.x}, ${activeNode.y})`}>
              <g transform={`rotate(${absCompassHeading})`}>
                <path
                  d={`M 0 0 L ${-miniMapData.unit * 6.2} ${-miniMapData.unit * 11.5} A ${miniMapData.unit * 12.5} ${miniMapData.unit * 12.5} 0 0 1 ${miniMapData.unit * 6.2} ${-miniMapData.unit * 11.5} Z`}
                  fill="url(#pipRadarCone)"
                />
              </g>
              <circle
                r={miniMapData.unit * 3.2}
                fill="#22D3EE"
                opacity={0.28}
              />
              <circle
                r={miniMapData.unit * 2.2}
                fill="#FACC15"
                stroke="#FFFFFF"
                strokeWidth={miniMapData.unit * 0.6}
              />
            </g>
          )}
        </svg>

        {/* Top-right 40x40px Expand Mini-Map Button */}
        <button
          type="button"
          onClick={() => setMiniMapExpanded((v) => !v)}
          className="absolute top-1.5 right-1.5 flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-xl bg-slate-950/85 text-cyan-300 shadow-md ring-1 ring-white/20 hover:bg-slate-900 active:scale-95 transition"
          title={miniMapExpanded ? 'Shrink radar mini-map' : 'Expand radar mini-map'}
          aria-label={miniMapExpanded ? 'Shrink radar mini-map' : 'Expand radar mini-map'}
        >
          {miniMapExpanded ? (
            <Minimize2 className="h-3.5 w-3.5" />
          ) : (
            <Maximize2 className="h-3.5 w-3.5" />
          )}
        </button>

        <span className="pointer-events-none absolute bottom-1.5 left-1.5 right-1.5 truncate rounded bg-slate-950/85 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-cyan-200 ring-1 ring-white/10 shadow-sm text-center">
          {activeNode?.name || venue.name}
        </span>
      </div>

      {/* ===================================================================== */}
      {/* 7. BOTTOM-RIGHT 3D COMPASS NEEDLE (N/S) + ZOOM (+/-) CONTROLS         */}
      {/* ===================================================================== */}
      <div
        data-no-drag="true"
        className="absolute bottom-2.5 right-2.5 z-20 flex flex-col items-center gap-1.5"
      >
        {/* Rotating Google Street View Compass Needle (Tap to Reset Heading Straight Ahead) */}
        <button
          type="button"
          onClick={() => {
            setYaw(0);
            setPitch(-4);
            setFovZoom(1);
          }}
          title="Reset camera heading straight down the corridor"
          aria-label="Reset camera heading"
          className="flex h-10 w-10 items-center justify-center rounded-full bg-[#11161F]/95 ring-1 ring-white/20 shadow-xl hover:bg-[#1B2230] transition"
        >
          <svg
            viewBox="0 0 36 36"
            style={{ transform: `rotate(${-absCompassHeading}deg)` }}
            className="h-7 w-7 transition-transform duration-75"
          >
            {/* Red North Needle */}
            <polygon points="18,4 22,18 14,18" fill="#EF4444" />
            {/* White South Needle */}
            <polygon points="18,32 22,18 14,18" fill="#F8FAFC" />
            <circle cx="18" cy="18" r="2.2" fill="#0F172A" />
          </svg>
        </button>

        {/* + / - Zoom Stack (40x40px touch targets) */}
        <div className="flex flex-col overflow-hidden rounded-xl bg-[#11161F]/95 ring-1 ring-white/20 shadow-xl">
          <button
            type="button"
            onClick={() => setFovZoom((z) => clamp(+(z + 0.25).toFixed(2), 1, 2.2))}
            className="flex h-10 w-10 items-center justify-center text-white hover:bg-white/15 border-b border-white/10 transition"
            title="Zoom in"
            aria-label="Zoom in"
          >
            <Plus className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setFovZoom((z) => clamp(+(z - 0.25).toFixed(2), 1, 2.2))}
            className="flex h-10 w-10 items-center justify-center text-white hover:bg-white/15 transition"
            title="Zoom out"
            aria-label="Zoom out"
          >
            <Minus className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Bottom Center Google Maps Style Watermark & Drag Hint */}
      <div className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 z-10 hidden sm:flex items-center gap-1.5 rounded-full bg-black/55 px-3 py-1 text-[11px] font-semibold text-white/85">
        <span>Drag to look 360° · Click floor arrow (^) to walk forward</span>
      </div>
    </div>
  );
};

export default GoogleStreetViewStage;
