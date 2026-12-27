import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { Float, Line, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import {
  Box,
  ChevronLeft,
  ChevronRight,
  Compass,
  Eye,
  Layers,
  Moon,
  Navigation,
  Orbit,
  Plane,
  Radar,
  ScanLine,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react';
import type { BlueprintTransform, Building, GEdge, GNode, Graph, VenueDetail } from '../lib/types';
import { mediaUrl } from '../lib/api';
import { formatLevel } from '../lib/locationStore';

export type Camera3DMode = 'orbit' | 'chase' | 'first_person' | 'drone' | 'top_down';
export type Radar3DFilter = 'none' | 'emergency' | 'lift' | 'washroom';
export type TwinRenderStyle = 'cyber' | 'daylight' | 'xray';

export interface Venue3DProps {
  venue: VenueDetail;
  graph: Graph;
  selectedLevel: number | 'all';
  selectedNodeId?: string | null;
  startNodeId?: string | null;
  endNodeId?: string | null;
  routePath?: string[];
  walkerProgress?: number | null;
  isPlayingWalker?: boolean;
  onSelectNode?: (node: GNode) => void;
}

interface Transform3D {
  toWorld: (x: number, y: number, level: number) => [number, number, number];
  scale: number;
  levels: number[];
}

const BASE_LEVEL_GAP = 12;

function computeTransform(
  venue: VenueDetail,
  graph: Graph,
  explodeFactor = 1,
): Transform3D {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const levelSet = new Set<number>();

  for (const b of venue.buildings) {
    minX = Math.min(minX, b.x);
    maxX = Math.max(maxX, b.x + b.w);
    minY = Math.min(minY, b.y);
    maxY = Math.max(maxY, b.y + b.d);
    for (const f of b.floors) {
      levelSet.add(f.level);
    }
  }

  for (const n of graph.nodes) {
    minX = Math.min(minX, n.x);
    maxX = Math.max(maxX, n.x);
    minY = Math.min(minY, n.y);
    maxY = Math.max(maxY, n.y);
    levelSet.add(n.level);
  }

  if (!Number.isFinite(minX)) {
    minX = 0;
    maxX = 100;
    minY = 0;
    maxY = 100;
  }

  const levels = Array.from(levelSet).sort((a, b) => a - b);
  if (levels.length === 0) levels.push(0);

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const span = Math.max(maxX - minX, maxY - minY, 10);
  const scale = 54 / span;

  const levelIndexMap = new Map<number, number>();
  levels.forEach((lvl, idx) => levelIndexMap.set(lvl, idx));

  const gap = BASE_LEVEL_GAP * explodeFactor;
  const centerYOffset = ((levels.length - 1) * gap) / 2;

  return {
    scale,
    levels,
    toWorld: (x: number, y: number, level: number) => {
      const idx = levelIndexMap.get(level) ?? 0;
      return [
        (x - cx) * scale,
        idx * gap - centerYOffset,
        (y - cy) * scale,
      ];
    },
  };
}

function nodeColor(node: GNode): string {
  const k = node.kind.toLowerCase();
  if (k.includes('emergency')) return '#f43f5e';
  if (k.includes('entrance') || k.includes('exit')) return '#10b981';
  if (k.includes('lift')) return '#06b6d4';
  if (k.includes('stair')) return '#f59e0b';
  if (k.includes('washroom')) return '#a855f7';
  if (k.includes('cafe') || k.includes('food')) return '#f97316';
  if (k.includes('cabin') || k.includes('doctor')) return '#818cf8';
  return '#38bdf8';
}

function rectBorder(w: number, d: number): [number, number, number][] {
  const hw = w / 2;
  const hd = d / 2;
  return [
    [-hw, 0, -hd],
    [hw, 0, -hd],
    [hw, 0, hd],
    [-hw, 0, hd],
    [-hw, 0, -hd],
  ];
}

/**
 * Pure WebGL 3D Floating Billboard Callout Pill (Zero DOM Portals / Zero React 19 removeChild Issues)
 */
const FloatingSpriteCallout: React.FC<{
  text: string;
  accentColor: string;
  yOffset?: number;
}> = ({ text, accentColor, yOffset = 2.4 }) => {
  const texture = useMemo(() => {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = 420;
    canvas.height = 92;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    // Rounded frosted dark-glass pill
    const r = 26;
    const x = 10;
    const y = 10;
    const w = 400;
    const h = 72;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();

    ctx.fillStyle = 'rgba(7, 11, 24, 0.9)';
    ctx.fill();
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = accentColor;
    ctx.stroke();

    // Glowing indicator dot
    ctx.beginPath();
    ctx.arc(38, y + h / 2, 9, 0, Math.PI * 2);
    ctx.fillStyle = accentColor;
    ctx.fill();

    // Crisp label text
    ctx.font = '800 26px Inter, Segoe UI, system-ui, sans-serif';
    ctx.fillStyle = '#f8fafc';
    ctx.textBaseline = 'middle';
    const label = text.length > 21 ? `${text.slice(0, 20)}…` : text;
    ctx.fillText(label, 60, y + h / 2 + 1);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }, [text, accentColor]);

  useEffect(() => {
    return () => {
      texture?.dispose();
    };
  }, [texture]);

  if (!texture) return null;

  return (
    <sprite position={[0, yOffset, 0]} scale={[5.8, 1.28, 1]} renderOrder={14}>
      <spriteMaterial map={texture} transparent depthTest={false} depthWrite={false} />
    </sprite>
  );
};

/**
 * Projects a calibrated 2D architectural floorplan blueprint directly onto a 3D floor slab!
 */
const BlueprintSlabOverlay: React.FC<{
  blueprintUrl: string;
  sw: number;
  sd: number;
  tfScale: number;
  transform?: BlueprintTransform | null;
  opacity: number;
}> = ({ blueprintUrl, sw, sd, tfScale, transform, opacity }) => {
  const [loaded, setLoaded] = useState<{
    tex: THREE.Texture;
    natW: number;
    natH: number;
  } | null>(null);

  useEffect(() => {
    const fullUrl = mediaUrl(blueprintUrl);
    if (!fullUrl) return;
    let cancelled = false;
    let createdTex: THREE.Texture | null = null;
    const img = new Image();
    if (!fullUrl.startsWith('data:') && !fullUrl.startsWith('blob:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => {
      if (cancelled) return;
      const tex = new THREE.Texture(img);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      tex.needsUpdate = true;
      createdTex = tex;
      setLoaded({
        tex,
        natW: Math.max(1, img.naturalWidth || img.width || 1),
        natH: Math.max(1, img.naturalHeight || img.height || 1),
      });
    };
    img.src = fullUrl;
    return () => {
      cancelled = true;
      createdTex?.dispose();
    };
  }, [blueprintUrl]);

  if (!loaded) return null;

  const bpScale = transform?.scale ?? 1;
  const offX = (transform?.offsetX ?? 0) * tfScale;
  const offZ = (transform?.offsetY ?? 0) * tfScale;
  const rotRad = ((transform?.rotationDeg ?? 0) * Math.PI) / 180;
  const fitMode = transform?.fitMode ?? 'contain';

  let pw = sw * bpScale;
  let pd = sd * bpScale;
  if (fitMode === 'contain') {
    const s = Math.min(pw / loaded.natW, pd / loaded.natH);
    pw = loaded.natW * s;
    pd = loaded.natH * s;
  } else if (fitMode === 'cover') {
    const s = Math.max(pw / loaded.natW, pd / loaded.natH);
    pw = loaded.natW * s;
    pd = loaded.natH * s;
  }

  const finalOpacity = Math.max(
    0.05,
    Math.min(0.95, opacity * (transform?.opacity ?? 0.85)),
  );

  return (
    <mesh
      position={[offX, 0.185, offZ]}
      rotation={[-Math.PI / 2, 0, -rotRad]}
    >
      <planeGeometry args={[Math.max(0.5, pw), Math.max(0.5, pd)]} />
      <meshBasicMaterial
        map={loaded.tex}
        transparent
        opacity={finalOpacity}
        depthWrite={false}
      />
    </mesh>
  );
};

const AnimatedLiftCab: React.FC<{
  x: number;
  z: number;
  yMin: number;
  yMax: number;
  seed: number;
}> = ({ x, z, yMin, yMax, seed }) => {
  const cabRef = useRef<THREE.Mesh>(null);
  useFrame((state) => {
    if (!cabRef.current) return;
    const t = state.clock.getElapsedTime() * 0.45 + seed;
    const u = (Math.sin(t) + 1) / 2;
    cabRef.current.position.y = yMin + 1.0 + u * Math.max(0.5, yMax - yMin - 2.0);
  });
  return (
    <mesh ref={cabRef} position={[x, (yMin + yMax) / 2, z]}>
      <boxGeometry args={[1.25, 1.35, 1.25]} />
      <meshStandardMaterial
        color="#22d3ee"
        emissive="#06b6d4"
        emissiveIntensity={1.15}
        transparent
        opacity={0.86}
      />
    </mesh>
  );
};

const HolographicTurntableRings: React.FC<{ daylight: boolean; xray: boolean }> = ({
  daylight,
  xray,
}) => {
  const outerRef = useRef<THREE.Group>(null);
  const innerRef = useRef<THREE.Mesh>(null);
  useFrame((state) => {
    const t = state.clock.getElapsedTime();
    if (outerRef.current) outerRef.current.rotation.y = -t * 0.05;
    if (innerRef.current) innerRef.current.rotation.z = t * 0.08;
  });
  return (
    <group>
      <group ref={outerRef}>
        <mesh rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[36.4, 37.0, 64]} />
          <meshBasicMaterial
            color={xray ? '#22d3ee' : daylight ? '#0284c7' : '#38bdf8'}
            transparent
            opacity={daylight ? 0.2 : 0.32}
            side={THREE.DoubleSide}
          />
        </mesh>
        {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((i) => {
          const ang = (i * Math.PI) / 6;
          return (
            <mesh
              key={i}
              position={[Math.cos(ang) * 38.2, 0.08, Math.sin(ang) * 38.2]}
              rotation={[0, -ang, 0]}
            >
              <boxGeometry args={[i % 3 === 0 ? 1.5 : 0.85, 0.08, 0.24]} />
              <meshBasicMaterial
                color={i % 3 === 0 ? '#34d399' : '#38bdf8'}
                transparent
                opacity={daylight ? 0.45 : 0.65}
              />
            </mesh>
          );
        })}
      </group>
      <mesh ref={innerRef} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0]}>
        <ringGeometry args={[28.2, 28.55, 64]} />
        <meshBasicMaterial
          color="#818cf8"
          transparent
          opacity={daylight ? 0.16 : 0.26}
          side={THREE.DoubleSide}
        />
      </mesh>
    </group>
  );
};

const GroundRadarSweep: React.FC<{ y: number; color: string }> = ({ y, color }) => {
  const ringRef = useRef<THREE.Mesh>(null);
  useFrame((state) => {
    if (!ringRef.current) return;
    const p = (state.clock.getElapsedTime() * 0.42) % 1;
    ringRef.current.scale.setScalar(1 + p * 28);
    (ringRef.current.material as THREE.MeshBasicMaterial).opacity = (1 - p) * 0.52;
  });
  return (
    <mesh ref={ringRef} rotation={[-Math.PI / 2, 0, 0]} position={[0, y, 0]}>
      <ringGeometry args={[0.92, 1.15, 48]} />
      <meshBasicMaterial
        color={color}
        transparent
        opacity={0.5}
        side={THREE.DoubleSide}
        depthWrite={false}
      />
    </mesh>
  );
};

const ROUTE_FLOW_CONES = 8;

// Static pre-allocated scratch vectors to eliminate garbage collection freezes in useFrame
const _scratchTop = new THREE.Vector3(0, 66, 0.01);
const _scratchOrigin = new THREE.Vector3(0, 0, 0);
const _scratchHoriz = new THREE.Vector3();
const _scratchDesiredCam = new THREE.Vector3();
const _scratchDesiredTarget = new THREE.Vector3();
const _scratchTargetLook = new THREE.Vector3();

const WalkerAndBeacons: React.FC<{
  routePoints: [number, number, number][];
  startPos: [number, number, number] | null;
  endPos: [number, number, number] | null;
  walkerProgress?: number | null;
  isPlayingWalker: boolean;
  cameraMode: Camera3DMode;
}> = ({
  routePoints,
  startPos,
  endPos,
  walkerProgress,
  isPlayingWalker,
  cameraMode,
}) => {
  const walkerGroupRef = useRef<THREE.Group>(null);
  const legLeftRef = useRef<THREE.Mesh>(null);
  const legRightRef = useRef<THREE.Mesh>(null);
  const armLeftRef = useRef<THREE.Mesh>(null);
  const armRightRef = useRef<THREE.Mesh>(null);
  const walkerAuraRef = useRef<THREE.Mesh>(null);
  const startRingRef = useRef<THREE.Mesh>(null);
  const endRingRef = useRef<THREE.Mesh>(null);
  const flowConeRefs = useRef<(THREE.Mesh | null)[]>([]);
  const internalProgress = useRef(0);
  const smoothLook = useRef(new THREE.Vector3());

  const curve = useMemo(() => {
    if (routePoints.length < 2) return null;
    const vecs = routePoints.map((p) => new THREE.Vector3(...p));
    if (vecs.length >= 3) {
      return new THREE.CatmullRomCurve3(vecs, false, 'centripetal', 0.2);
    }
    const path = new THREE.CurvePath<THREE.Vector3>();
    for (let i = 0; i < vecs.length - 1; i++) {
      if (vecs[i].distanceToSquared(vecs[i + 1]) > 0.0001) {
        path.add(new THREE.LineCurve3(vecs[i], vecs[i + 1]));
      }
    }
    return path.curves.length > 0 ? path : null;
  }, [routePoints]);

  useFrame((state, delta) => {
    const t = state.clock.getElapsedTime();

    if (cameraMode === 'top_down') {
      state.camera.position.lerp(_scratchTop, Math.min(1, delta * 3.5));
      smoothLook.current.lerp(_scratchOrigin, Math.min(1, delta * 4.5));
      state.camera.lookAt(smoothLook.current);
    } else if (cameraMode === 'drone' && !curve) {
      // Cinematic sweeping helicopter drone orbit when exploring a venue without an active route
      const orbitAngle = t * 0.24;
      const radius = 42 + Math.sin(t * 0.35) * 6;
      const height = 22 + Math.sin(t * 0.28) * 9;
      _scratchDesiredCam.set(
        Math.cos(orbitAngle) * radius,
        height,
        Math.sin(orbitAngle) * radius,
      );
      _scratchDesiredTarget.set(
        Math.sin(orbitAngle * 0.5) * 3,
        Math.sin(t * 0.3) * 2.5,
        Math.cos(orbitAngle * 0.5) * 3,
      );
      state.camera.position.lerp(_scratchDesiredCam, Math.min(1, delta * 2.4));
      smoothLook.current.lerp(_scratchDesiredTarget, Math.min(1, delta * 3.2));
      state.camera.lookAt(smoothLook.current);
    }

    if (curve && walkerGroupRef.current && walkerAuraRef.current) {
      let u = 0;
      if (typeof walkerProgress === 'number' && Number.isFinite(walkerProgress)) {
        u = Math.max(0, Math.min(1, walkerProgress));
        internalProgress.current = u;
      } else {
        if (isPlayingWalker || cameraMode === 'drone') {
          internalProgress.current = (internalProgress.current + delta * 0.11) % 1;
        }
        u = internalProgress.current;
      }
      const pt = curve.getPointAt(u);
      const tangent = curve.getTangentAt(Math.min(0.995, u));
      walkerGroupRef.current.position.copy(pt);
      _scratchTargetLook.set(pt.x + tangent.x, pt.y, pt.z + tangent.z);
      walkerGroupRef.current.lookAt(_scratchTargetLook);

      // Articulated walking stride swing
      const swing = isPlayingWalker || cameraMode === 'drone' ? Math.sin(t * 9.5) * 0.52 : 0;
      if (legLeftRef.current) legLeftRef.current.rotation.x = swing;
      if (legRightRef.current) legRightRef.current.rotation.x = -swing;
      if (armLeftRef.current) armLeftRef.current.rotation.x = -swing * 0.8;
      if (armRightRef.current) armRightRef.current.rotation.x = swing * 0.8;

      walkerAuraRef.current.position.copy(pt);
      walkerAuraRef.current.scale.setScalar(1 + Math.sin(t * 6) * 0.22);

      // Animate marching 3D laser flow cones along the route curve
      for (let i = 0; i < ROUTE_FLOW_CONES; i++) {
        const coneMesh = flowConeRefs.current[i];
        if (!coneMesh) continue;
        const coneU = (i / ROUTE_FLOW_CONES + t * 0.14) % 1;
        const conePt = curve.getPointAt(coneU);
        const coneTan = curve.getTangentAt(Math.min(0.995, coneU));
        coneMesh.position.set(conePt.x, conePt.y + 0.15, conePt.z);
        _scratchTargetLook.copy(conePt).add(coneTan);
        coneMesh.lookAt(_scratchTargetLook);
        coneMesh.rotateX(Math.PI / 2);
      }

      if (cameraMode === 'drone') {
        // Cinematic banking drone fly-through tracking the active route spline
        const bankAngle = t * 0.38;
        _scratchDesiredCam.set(
          pt.x + Math.cos(bankAngle) * 16 - tangent.x * 8,
          pt.y + 13.5 + Math.sin(t * 0.55) * 2.8,
          pt.z + Math.sin(bankAngle) * 16 - tangent.z * 8,
        );
        const lookAhead = curve.getPointAt(Math.min(1, u + 0.08));
        _scratchDesiredTarget.copy(lookAhead);
        state.camera.position.lerp(_scratchDesiredCam, Math.min(1, delta * 2.6));
        smoothLook.current.lerp(_scratchDesiredTarget, Math.min(1, delta * 3.8));
        state.camera.lookAt(smoothLook.current);
      } else if (cameraMode === 'chase' || cameraMode === 'first_person') {
        _scratchHoriz.set(tangent.x, 0, tangent.z);
        if (_scratchHoriz.lengthSq() < 0.01) {
          _scratchHoriz.set(0.6, 0, 0.8);
        }
        _scratchHoriz.normalize();

        if (cameraMode === 'first_person') {
          _scratchDesiredCam
            .copy(pt)
            .sub(_scratchHoriz.clone().multiplyScalar(2.2))
            .add({ x: 0, y: 2.1, z: 0 } as THREE.Vector3);
          _scratchDesiredTarget
            .copy(pt)
            .add(_scratchHoriz.clone().multiplyScalar(8.0))
            .add({ x: 0, y: 1.2, z: 0 } as THREE.Vector3);

          state.camera.position.lerp(_scratchDesiredCam, Math.min(1, delta * 4.2));
          smoothLook.current.lerp(_scratchDesiredTarget, Math.min(1, delta * 5.0));
          state.camera.lookAt(smoothLook.current);
        } else {
          _scratchDesiredCam
            .copy(pt)
            .sub(_scratchHoriz.clone().multiplyScalar(11.0))
            .add({ x: 0, y: 6.5, z: 0 } as THREE.Vector3);
          _scratchDesiredTarget.copy(pt).add(_scratchHoriz.clone().multiplyScalar(3.5));

          state.camera.position.lerp(_scratchDesiredCam, Math.min(1, delta * 3.8));
          smoothLook.current.lerp(_scratchDesiredTarget, Math.min(1, delta * 4.5));
          state.camera.lookAt(smoothLook.current);
        }
      }
    }

    if (startRingRef.current) {
      const p = (t * 0.75) % 1;
      startRingRef.current.scale.setScalar(0.7 + p * 2.3);
      (startRingRef.current.material as THREE.MeshBasicMaterial).opacity =
        (1 - p) * 0.75;
    }

    if (endRingRef.current) {
      const p = (t * 0.75 + 0.35) % 1;
      endRingRef.current.scale.setScalar(0.7 + p * 2.5);
      (endRingRef.current.material as THREE.MeshBasicMaterial).opacity =
        (1 - p) * 0.8;
    }
  });

  return (
    <>
      {curve && (
        <>
          {/* Articulated 3D Holographic Cyber-Walker Avatar */}
          <group ref={walkerGroupRef}>
            {/* Glowing Head */}
            <mesh position={[0, 1.55, 0]}>
              <sphereGeometry args={[0.28, 18, 18]} />
              <meshStandardMaterial color="#ffffff" emissive="#38bdf8" emissiveIntensity={1.5} />
            </mesh>
            {/* Torso */}
            <mesh position={[0, 0.98, 0]}>
              <boxGeometry args={[0.48, 0.68, 0.26]} />
              <meshStandardMaterial color="#22d3ee" emissive="#0284c7" emissiveIntensity={1.2} />
            </mesh>
            {/* Articulated Arms */}
            <mesh ref={armLeftRef} position={[-0.34, 1.0, 0]}>
              <boxGeometry args={[0.14, 0.56, 0.14]} />
              <meshStandardMaterial color="#7dd3fc" emissive="#0ea5e9" emissiveIntensity={0.9} />
            </mesh>
            <mesh ref={armRightRef} position={[0.34, 1.0, 0]}>
              <boxGeometry args={[0.14, 0.56, 0.14]} />
              <meshStandardMaterial color="#7dd3fc" emissive="#0ea5e9" emissiveIntensity={0.9} />
            </mesh>
            {/* Articulated Legs */}
            <mesh ref={legLeftRef} position={[-0.14, 0.36, 0]}>
              <boxGeometry args={[0.16, 0.62, 0.16]} />
              <meshStandardMaterial color="#38bdf8" emissive="#0369a1" emissiveIntensity={0.9} />
            </mesh>
            <mesh ref={legRightRef} position={[0.14, 0.36, 0]}>
              <boxGeometry args={[0.16, 0.62, 0.16]} />
              <meshStandardMaterial color="#38bdf8" emissive="#0369a1" emissiveIntensity={0.9} />
            </mesh>
          </group>
          <mesh ref={walkerAuraRef} rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[0.55, 1.15, 28]} />
            <meshBasicMaterial color="#22d3ee" transparent opacity={0.55} side={THREE.DoubleSide} />
          </mesh>
          {/* 3D Animated Marching Route Flow Chevrons / Cones */}
          {Array.from({ length: ROUTE_FLOW_CONES }).map((_, idx) => (
            <mesh
              key={`flow-cone-${idx}`}
              ref={(el) => {
                flowConeRefs.current[idx] = el;
              }}
            >
              <coneGeometry args={[0.28, 0.78, 12]} />
              <meshStandardMaterial
                color="#34d399"
                emissive="#10b981"
                emissiveIntensity={1.6}
                transparent
                opacity={0.9}
              />
            </mesh>
          ))}
        </>
      )}

      {startPos && (
        <group position={startPos}>
          {/* 3D Hologram Start Beacon Beam */}
          <mesh position={[0, 4.5, 0]}>
            <cylinderGeometry args={[0.14, 0.45, 9, 20, 1, true]} />
            <meshBasicMaterial
              color="#38bdf8"
              transparent
              opacity={0.22}
              side={THREE.DoubleSide}
              depthWrite={false}
            />
          </mesh>
          <mesh position={[0, 0.75, 0]}>
            <sphereGeometry args={[0.58, 24, 24]} />
            <meshStandardMaterial
              color="#38bdf8"
              emissive="#0284c7"
              emissiveIntensity={1.6}
            />
          </mesh>
          <mesh
            ref={startRingRef}
            rotation={[-Math.PI / 2, 0, 0]}
            position={[0, 0.15, 0]}
          >
            <ringGeometry args={[0.55, 0.9, 32]} />
            <meshBasicMaterial
              color="#38bdf8"
              transparent
              opacity={0.7}
              side={THREE.DoubleSide}
            />
          </mesh>
        </group>
      )}

      {endPos && (
        <group position={endPos}>
          {/* 3D Hologram Destination Beacon Beam */}
          <mesh position={[0, 5.2, 0]}>
            <cylinderGeometry args={[0.16, 0.52, 10.4, 20, 1, true]} />
            <meshBasicMaterial
              color="#fb7185"
              transparent
              opacity={0.25}
              side={THREE.DoubleSide}
              depthWrite={false}
            />
          </mesh>
          <mesh
            ref={endRingRef}
            rotation={[-Math.PI / 2, 0, 0]}
            position={[0, 0.15, 0]}
          >
            <ringGeometry args={[0.6, 0.98, 32]} />
            <meshBasicMaterial
              color="#fb7185"
              transparent
              opacity={0.75}
              side={THREE.DoubleSide}
            />
          </mesh>
          <Float speed={3.2} rotationIntensity={0.25} floatIntensity={0.5}>
            <group position={[0, 1.9, 0]}>
              <mesh position={[0, 0.55, 0]}>
                <sphereGeometry args={[0.62, 24, 24]} />
                <meshStandardMaterial
                  color="#fb7185"
                  emissive="#e11d48"
                  emissiveIntensity={1.4}
                />
              </mesh>
              <mesh position={[0, -0.25, 0]} rotation={[Math.PI, 0, 0]}>
                <coneGeometry args={[0.45, 1.15, 24]} />
                <meshStandardMaterial
                  color="#fb7185"
                  emissive="#be123c"
                  emissiveIntensity={1.2}
                />
              </mesh>
            </group>
          </Float>
        </group>
      )}
    </>
  );
};

function matchesRadarFilter(node: GNode, filter: Radar3DFilter): boolean {
  if (filter === 'none') return false;
  const k = `${node.kind} ${node.category} ${node.name}`.toLowerCase();
  if (filter === 'emergency') {
    return (
      k.includes('emergency') ||
      k.includes('entrance') ||
      k.includes('exit') ||
      k.includes('gate') ||
      k.includes('casualty')
    );
  }
  if (filter === 'lift') {
    return k.includes('lift') || k.includes('stair') || k.includes('elevator');
  }
  if (filter === 'washroom') {
    return k.includes('washroom') || k.includes('toilet') || k.includes('restroom');
  }
  return false;
}

const SceneContent: React.FC<
  Venue3DProps & {
    cameraMode: Camera3DMode;
    renderStyle: TwinRenderStyle;
    explodeFactor: number;
    autoPeel: boolean;
    showRoomVolumes: boolean;
    radarFilter: Radar3DFilter;
    onHoverNode?: (node: GNode | null) => void;
  }
> = ({
  venue,
  graph,
  selectedLevel,
  selectedNodeId,
  startNodeId,
  endNodeId,
  routePath = [],
  walkerProgress = null,
  isPlayingWalker = true,
  onSelectNode,
  cameraMode,
  renderStyle,
  explodeFactor,
  autoPeel,
  showRoomVolumes,
  radarFilter,
  onHoverNode,
}) => {
  const daylight = renderStyle === 'daylight';
  const xray = renderStyle === 'xray';
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const ambientDust = useMemo(() => {
    const count = 140;
    const arr = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const s1 = Math.sin(i * 12.9898) * 43758.5453;
      const s2 = Math.sin(i * 78.233 + 1.9) * 43758.5453;
      const s3 = Math.sin(i * 41.123 + 3.4) * 43758.5453;
      arr[i * 3] = (s1 - Math.floor(s1) - 0.5) * 76;
      arr[i * 3 + 1] = (s2 - Math.floor(s2)) * 34 - 4;
      arr[i * 3 + 2] = (s3 - Math.floor(s3) - 0.5) * 76;
    }
    return arr;
  }, []);

  const tf = useMemo(
    () => computeTransform(venue, graph, explodeFactor),
    [venue, graph, explodeFactor],
  );

  const nodeById = useMemo(() => {
    const m = new Map<string, GNode>();
    for (const n of graph.nodes) m.set(n.id, n);
    return m;
  }, [graph.nodes]);

  const routeNodeSet = useMemo(() => new Set(routePath), [routePath]);

  const routePoints = useMemo(() => {
    const pts: [number, number, number][] = [];
    for (const id of routePath) {
      const n = nodeById.get(id);
      if (n) {
        const [wx, wy, wz] = tf.toWorld(n.x, n.y, n.level);
        pts.push([wx, wy + 0.52, wz]);
      }
    }
    return pts;
  }, [routePath, nodeById, tf]);

  const routeColors = useMemo(() => {
    if (routePoints.length < 2) return undefined;
    return routePoints.map((_, idx) => {
      const t = idx / (routePoints.length - 1);
      const c = new THREE.Color('#06b6d4').lerp(new THREE.Color('#10b981'), t);
      return [c.r, c.g, c.b] as [number, number, number];
    });
  }, [routePoints]);

  // Volumetric 3D Glowing Tube Ribbon along active route (low-poly radialSegments=8 for 60fps)
  const routeTubeGeo = useMemo(() => {
    if (routePoints.length < 2) return null;
    const path = new THREE.CurvePath<THREE.Vector3>();
    for (let i = 0; i < routePoints.length - 1; i++) {
      const a = new THREE.Vector3(...routePoints[i]);
      const b = new THREE.Vector3(...routePoints[i + 1]);
      if (a.distanceToSquared(b) > 0.001) {
        path.add(new THREE.LineCurve3(a, b));
      }
    }
    if (path.curves.length === 0) return null;
    const segs = Math.min(96, Math.max(24, path.curves.length * 10));
    return new THREE.TubeGeometry(path, segs, 0.22, 8, false);
  }, [routePoints]);

  useEffect(() => {
    return () => {
      routeTubeGeo?.dispose();
    };
  }, [routeTubeGeo]);

  const verticalShafts = useMemo(() => {
    const list: {
      id: string;
      x: number;
      z: number;
      yMin: number;
      yMax: number;
      yMid: number;
      height: number;
      kind: GEdge['kind'];
      closed: boolean;
    }[] = [];

    for (const e of graph.edges) {
      const s = nodeById.get(e.source);
      const t = nodeById.get(e.target);
      if (!s || !t || s.level === t.level) continue;
      const [sx, sy, sz] = tf.toWorld(s.x, s.y, s.level);
      const [tx, ty, tz] = tf.toWorld(t.x, t.y, t.level);
      list.push({
        id: e.id,
        x: (sx + tx) / 2,
        z: (sz + tz) / 2,
        yMin: Math.min(sy, ty),
        yMax: Math.max(sy, ty),
        yMid: (sy + ty) / 2,
        height: Math.abs(ty - sy),
        kind: e.kind,
        closed: e.closed,
      });
    }
    return list;
  }, [graph.edges, nodeById, tf]);

  const startNode = startNodeId ? nodeById.get(startNodeId) ?? null : null;
  const endNode = endNodeId ? nodeById.get(endNodeId) ?? null : null;

  const startPos = startNode
    ? tf.toWorld(startNode.x, startNode.y, startNode.level)
    : null;
  const endPos = endNode
    ? tf.toWorld(endNode.x, endNode.y, endNode.level)
    : null;

  const baseFloorY = tf.toWorld(0, 0, tf.levels[0])[1];

  // Determine active lower-floor cutaway peeling level when viewing 'all' floors
  const activePeelLevel = useMemo<number | null>(() => {
    if (!autoPeel || selectedLevel !== 'all' || tf.levels.length < 2) return null;
    if (selectedNodeId) {
      const selN = nodeById.get(selectedNodeId);
      if (selN) return selN.level;
    }
    if (routePath.length >= 2 && typeof walkerProgress === 'number' && Number.isFinite(walkerProgress)) {
      const idx = Math.min(
        routePath.length - 1,
        Math.max(0, Math.round(walkerProgress * (routePath.length - 1))),
      );
      const stepN = nodeById.get(routePath[idx]);
      if (stepN) return stepN.level;
    }
    return null;
  }, [autoPeel, selectedLevel, tf.levels.length, selectedNodeId, nodeById, routePath, walkerProgress]);

  return (
    <group>
      <gridHelper
        args={[
          92,
          46,
          xray ? '#0891b2' : daylight ? '#94a3b8' : '#1e293b',
          xray ? '#083344' : daylight ? '#cbd5e1' : '#0f172a',
        ]}
        position={[0, baseFloorY - 2.2, 0]}
      />

      {/* 3D Architectural Ground Compass Rose + Rotating Holographic Turntable */}
      <group position={[0, baseFloorY - 2.12, 0]}>
        <HolographicTurntableRings daylight={daylight} xray={xray} />
        <mesh rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[32.5, 33.1, 64]} />
          <meshBasicMaterial
            color={daylight ? '#0284c7' : '#38bdf8'}
            transparent
            opacity={daylight ? 0.25 : 0.28}
            side={THREE.DoubleSide}
          />
        </mesh>
        {/* Glowing North Pointer Cone */}
        <mesh position={[0, 0.25, -34.6]} rotation={[-Math.PI / 2, 0, 0]}>
          <coneGeometry args={[1.15, 2.8, 3]} />
          <meshStandardMaterial
            color="#38bdf8"
            emissive="#0284c7"
            emissiveIntensity={1.2}
          />
        </mesh>
        {/* Expanding 3D Radar Scan Wave when Facility Radar is active */}
        {radarFilter !== 'none' && (
          <GroundRadarSweep
            y={0.1}
            color={
              radarFilter === 'emergency'
                ? '#f43f5e'
                : radarFilter === 'lift'
                  ? '#06b6d4'
                  : '#a855f7'
            }
          />
        )}
      </group>

      {/* Ambient Spatial Hologram Particles in Night / X-Ray Modes */}
      {!daylight && (
        <points>
          <bufferGeometry>
            <bufferAttribute attach="attributes-position" args={[ambientDust, 3]} />
          </bufferGeometry>
          <pointsMaterial
            size={0.28}
            color={xray ? '#22d3ee' : '#7dd3fc'}
            transparent
            opacity={0.48}
            sizeAttenuation
          />
        </points>
      )}

      {/* Architectural Buildings: Slabs + Glass Curtain Walls + Structural Columns */}
      {venue.buildings.map((b: Building) => {
        const sortedFloors = [...b.floors].sort((x, y) => x.level - y.level);
        const topLvl =
          sortedFloors.length > 0
            ? sortedFloors[sortedFloors.length - 1].level
            : 0;
        const botLvl = sortedFloors.length > 0 ? sortedFloors[0].level : 0;
        const [bx, botY, bz] = tf.toWorld(b.x + b.w / 2, b.y + b.d / 2, botLvl);
        const [, topY] = tf.toWorld(b.x + b.w / 2, b.y + b.d / 2, topLvl);
        const sw = Math.max(b.w * tf.scale, 2.5);
        const sd = Math.max(b.d * tf.scale, 2.5);
        const totalBldgHeight = Math.max(topY - botY + 4.4, 4.4);
        const colCorners: [number, number][] = [
          [-sw / 2 + 0.25, -sd / 2 + 0.25],
          [sw / 2 - 0.25, -sd / 2 + 0.25],
          [sw / 2 - 0.25, sd / 2 - 0.25],
          [-sw / 2 + 0.25, sd / 2 - 0.25],
        ];

        return (
          <group key={b.id}>
            {/* Full-Height Corner Structural Pillars */}
            {selectedLevel === 'all' &&
              colCorners.map(([px, pz], idx) => (
                <mesh
                  key={idx}
                  position={[bx + px, botY + totalBldgHeight / 2 - 0.2, bz + pz]}
                >
                  <boxGeometry args={[0.28, totalBldgHeight, 0.28]} />
                  <meshStandardMaterial
                    color={daylight ? '#64748b' : '#38bdf8'}
                    transparent
                    opacity={0.42}
                  />
                </mesh>
              ))}

            {sortedFloors.map((fl) => {
              const isPeeledUpper =
                activePeelLevel !== null && fl.level > activePeelLevel;
              const isFocused =
                !isPeeledUpper &&
                (selectedLevel === 'all' || selectedLevel === fl.level);
              const [cx, wy, cz] = tf.toWorld(
                b.x + b.w / 2,
                b.y + b.d / 2,
                fl.level,
              );
              const border = rectBorder(sw, sd);
              const wallH = selectedLevel === 'all' ? 4.2 : 3.2;
              const cutawayLiftY =
                tf.levels.length === 1 && explodeFactor > 1
                  ? (explodeFactor - 1) * 3.8
                  : 0;
              const slabOpacity = isPeeledUpper
                ? 0.08
                : xray
                  ? isFocused
                    ? 0.45
                    : 0.14
                  : isFocused
                    ? daylight
                      ? 0.92
                      : 0.78
                    : 0.16;

              return (
                <group key={`${b.id}-${fl.id}`} position={[cx, wy, cz]}>
                  {/* Floor Slab - High-performance Standard Material */}
                  <mesh receiveShadow>
                    <boxGeometry args={[sw, 0.32, sd]} />
                    <meshStandardMaterial
                      color={
                        xray
                          ? '#082f49'
                          : daylight
                            ? isFocused
                              ? '#f1f5f9'
                              : '#e2e8f0'
                            : isFocused
                              ? '#111c38'
                              : '#090e1c'
                      }
                      wireframe={xray}
                      transparent
                      opacity={slabOpacity}
                      roughness={0.35}
                      metalness={0.15}
                    />
                  </mesh>

                  {/* Real Calibrated 2D Architectural Blueprint Projected onto 3D Slab */}
                  {fl.blueprint_url && (
                    <BlueprintSlabOverlay
                      blueprintUrl={fl.blueprint_url}
                      sw={sw}
                      sd={sd}
                      tfScale={tf.scale}
                      transform={fl.blueprint_transform}
                      opacity={isPeeledUpper ? 0.12 : isFocused ? 0.92 : 0.22}
                    />
                  )}

                  {/* Translucent Glass Curtain Wall + Mid-Height Louver Band (lifts upward in Exploded Cutaway!) */}
                  {isFocused && (
                    <group position={[0, cutawayLiftY, 0]}>
                      <mesh position={[0, wallH / 2 + 0.16, 0]}>
                        <boxGeometry args={[sw - 0.14, wallH, sd - 0.14]} />
                        <meshStandardMaterial
                          color={xray ? '#06b6d4' : daylight ? '#bae6fd' : '#1e3a8a'}
                          wireframe={xray}
                          transparent
                          opacity={xray ? 0.2 : daylight ? 0.12 : 0.07}
                          roughness={0.2}
                          depthWrite={false}
                        />
                      </mesh>
                      <Line
                        points={border}
                        position={[0, wallH * 0.52 + 0.16, 0]}
                        color={xray ? '#22d3ee' : daylight ? '#0284c7' : '#38bdf8'}
                        lineWidth={0.85}
                        transparent
                        opacity={xray ? 0.5 : 0.24}
                      />
                    </group>
                  )}

                  <Line
                    points={border}
                    position={[0, 0.18, 0]}
                    color={
                      isFocused
                        ? daylight
                          ? '#0284c7'
                          : '#38bdf8'
                        : '#475569'
                    }
                    lineWidth={isFocused ? 1.5 : 0.75}
                    transparent
                    opacity={isFocused ? 0.7 : 0.2}
                  />

                  {/* Rooftop Architectural Landmark on Top Floor (Helipad Cross / Skylight Crown) */}
                  {fl.level === topLvl && selectedLevel === 'all' && (
                    <group position={[0, wallH + 0.26 + cutawayLiftY * 1.35, 0]}>
                      <Line
                        points={border}
                        color={daylight ? '#0284c7' : '#22d3ee'}
                        lineWidth={1.2}
                        transparent
                        opacity={0.42}
                      />
                      {venue.type === 'hospital' ? (
                        <group position={[0, 0.05, 0]}>
                          <mesh rotation={[-Math.PI / 2, 0, 0]}>
                            <ringGeometry args={[1.65, 2.0, 28]} />
                            <meshBasicMaterial
                              color="#fb7185"
                              transparent
                              opacity={0.75}
                              side={THREE.DoubleSide}
                            />
                          </mesh>
                          <mesh position={[0, 0.04, 0]}>
                            <boxGeometry args={[1.8, 0.08, 0.45]} />
                            <meshStandardMaterial color="#f43f5e" emissive="#e11d48" emissiveIntensity={1.1} />
                          </mesh>
                          <mesh position={[0, 0.04, 0]}>
                            <boxGeometry args={[0.45, 0.08, 1.8]} />
                            <meshStandardMaterial color="#f43f5e" emissive="#e11d48" emissiveIntensity={1.1} />
                          </mesh>
                        </group>
                      ) : (
                        <mesh position={[0, 0.4, 0]}>
                          <boxGeometry args={[Math.min(sw * 0.45, 5.5), 0.7, Math.min(sd * 0.45, 4.2)]} />
                          <meshStandardMaterial
                            color={daylight ? '#38bdf8' : '#0ea5e9'}
                            transparent
                            opacity={0.22}
                            roughness={0.2}
                          />
                        </mesh>
                      )}
                    </group>
                  )}
                </group>
              );
            })}
          </group>
        );
      })}

      {/* Vertical Glass Lift Shafts + Moving Elevator Cars + Stepped Staircases */}
      {verticalShafts.map((sh, idx) => {
        const color = sh.closed
          ? '#f43f5e'
          : sh.kind === 'lift'
            ? '#06b6d4'
            : '#f59e0b';

        return (
          <group key={sh.id}>
            <group position={[sh.x, sh.yMid, sh.z]}>
              {sh.kind === 'lift' ? (
                <>
                  <mesh>
                    <boxGeometry args={[1.65, sh.height, 1.65]} />
                    <meshStandardMaterial
                      color={color}
                      emissive={color}
                      emissiveIntensity={0.3}
                      transparent
                      opacity={selectedLevel === 'all' ? 0.18 : 0.1}
                    />
                  </mesh>
                  <mesh>
                    <boxGeometry args={[1.66, sh.height, 1.66]} />
                    <meshBasicMaterial
                      color={color}
                      wireframe
                      transparent
                      opacity={0.35}
                    />
                  </mesh>
                </>
              ) : (
                <>
                  <mesh>
                    <cylinderGeometry args={[0.62, 0.62, sh.height, 16]} />
                    <meshStandardMaterial
                      color={color}
                      emissive={color}
                      emissiveIntensity={0.35}
                      transparent
                      opacity={selectedLevel === 'all' ? 0.28 : 0.14}
                    />
                  </mesh>
                  {/* Stepped Stair Treads */}
                  {selectedLevel === 'all' &&
                    [0.18, 0.36, 0.54, 0.72, 0.88].map((frac, sIdx) => (
                      <mesh
                        key={sIdx}
                        position={[
                          Math.cos(sIdx * 0.9) * 0.35,
                          -sh.height / 2 + sh.height * frac,
                          Math.sin(sIdx * 0.9) * 0.35,
                        ]}
                      >
                        <boxGeometry args={[0.9, 0.16, 0.55]} />
                        <meshStandardMaterial
                          color="#f59e0b"
                          emissive="#d97706"
                          emissiveIntensity={0.45}
                        />
                      </mesh>
                    ))}
                </>
              )}
            </group>

            {sh.kind === 'lift' && !sh.closed && selectedLevel === 'all' && (
              <AnimatedLiftCab
                x={sh.x}
                z={sh.z}
                yMin={sh.yMin}
                yMax={sh.yMax}
                seed={idx * 1.7}
              />
            )}
          </group>
        );
      })}

      {/* Corridor Graph Edges */}
      {graph.edges.map((e) => {
        const s = nodeById.get(e.source);
        const t = nodeById.get(e.target);
        if (!s || !t) return null;
        const onSelectedFloor =
          selectedLevel === 'all' ||
          s.level === selectedLevel ||
          t.level === selectedLevel;
        if (!onSelectedFloor) return null;

        const [sx, sy, sz] = tf.toWorld(s.x, s.y, s.level);
        const [tx, ty, tz] = tf.toWorld(t.x, t.y, t.level);

        return (
          <Line
            key={e.id}
            points={[
              [sx, sy + 0.24, sz],
              [tx, ty + 0.24, tz],
            ]}
            color={e.closed ? '#f43f5e' : daylight ? '#475569' : '#64748b'}
            lineWidth={e.closed ? 2.4 : 1.2}
            transparent
            opacity={e.closed ? 0.9 : 0.42}
          />
        );
      })}

      {/* Active Luminous 3D Route Ribbon + Volumetric Tube Aura */}
      {routePoints.length >= 2 && (
        <>
          <Line
            points={routePoints}
            vertexColors={routeColors}
            lineWidth={5.5}
            transparent
            opacity={0.98}
          />
          {routeTubeGeo && (
            <mesh geometry={routeTubeGeo}>
              <meshStandardMaterial
                color="#22d3ee"
                emissive="#06b6d4"
                emissiveIntensity={1.1}
                transparent
                opacity={0.42}
                depthWrite={false}
              />
            </mesh>
          )}
        </>
      )}

      {/* Place & Corridor Nodes + 3D Volumetric Rooms + Facility Radar Pillars */}
      {graph.nodes.map((node) => {
        const isStart = node.id === startNodeId;
        const isEnd = node.id === endNodeId;
        const isSelected = node.id === selectedNodeId;
        const isHovered = node.id === hoveredId;
        const inRoute = routeNodeSet.has(node.id);
        const isRadarMatch = matchesRadarFilter(node, radarFilter);
        const levelMatch =
          selectedLevel === 'all' || node.level === selectedLevel;

        if (
          !levelMatch &&
          !inRoute &&
          !isStart &&
          !isEnd &&
          !isSelected &&
          !isRadarMatch
        ) {
          return null;
        }
        if (!node.is_place && !inRoute && !isSelected && !isRadarMatch) {
          return null;
        }

        const [wx, wy, wz] = tf.toWorld(node.x, node.y, node.level);
        const color = isStart
          ? '#38bdf8'
          : isEnd
            ? '#fb7185'
            : isSelected
              ? '#c084fc'
              : nodeColor(node);

        const radius = node.is_place
          ? isSelected || isHovered
            ? 0.66
            : 0.46
          : 0.24;

        // Only show interactive HTML label on direct hover or when selected, preventing overlapping tag clutter
        const showLabel = isHovered || isSelected;

        const roomBoxW =
          node.kind.toLowerCase().includes('ward') ||
          node.kind.toLowerCase().includes('lobby') ||
          node.kind.toLowerCase().includes('mess')
            ? 3.1
            : 2.2;
        const roomBoxD =
          node.kind.toLowerCase().includes('ward') ||
          node.kind.toLowerCase().includes('lobby') ||
          node.kind.toLowerCase().includes('mess')
            ? 2.8
            : 2.0;
        const roomBoxH = 2.15;

        return (
          <group key={node.id} position={[wx, wy + 0.28, wz]}>
            {/* 3D Volumetric Architectural Room Enclosure - Optimized Standard Material */}
            {showRoomVolumes && node.is_place && levelMatch && (
              <group position={[0, roomBoxH / 2 - 0.08, 0]}>
                <mesh
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onSelectNode?.(node);
                  }}
                >
                  <boxGeometry args={[roomBoxW, roomBoxH, roomBoxD]} />
                  <meshStandardMaterial
                    color={color}
                    transparent
                    opacity={
                      isSelected || isStart || isEnd || inRoute ? 0.25 : 0.12
                    }
                    roughness={0.4}
                    depthWrite={false}
                  />
                </mesh>
                <Line
                  points={rectBorder(roomBoxW, roomBoxD)}
                  position={[0, roomBoxH / 2, 0]}
                  color={color}
                  lineWidth={isSelected || inRoute ? 1.6 : 0.8}
                  transparent
                  opacity={isSelected || inRoute ? 0.85 : 0.45}
                />
                {/* Sleek 3D Architectural Doorway Portal Accent */}
                {(isSelected || inRoute || isStart || isEnd) && (
                  <mesh position={[0, -roomBoxH * 0.12, roomBoxD / 2 + 0.04]}>
                    <boxGeometry args={[0.72, roomBoxH * 0.72, 0.08]} />
                    <meshStandardMaterial
                      color={color}
                      emissive={color}
                      emissiveIntensity={0.85}
                      transparent
                      opacity={0.78}
                    />
                  </mesh>
                )}
              </group>
            )}

            {/* Distinct Low-Poly 3D Floating Facility Landmark Beacons */}
            {levelMatch && !isStart && !isEnd && (() => {
              const nk = node.kind.toLowerCase();
              if (nk.includes('emergency') || nk.includes('exit')) {
                return (
                  <mesh position={[0, 2.55, 0]}>
                    <octahedronGeometry args={[0.42, 0]} />
                    <meshStandardMaterial
                      color="#fb7185"
                      emissive="#e11d48"
                      emissiveIntensity={1.35}
                    />
                  </mesh>
                );
              }
              if (nk.includes('washroom') || nk.includes('toilet')) {
                return (
                  <mesh position={[0, 2.35, 0]} rotation={[Math.PI / 4, 0, 0]}>
                    <torusGeometry args={[0.36, 0.11, 10, 22]} />
                    <meshStandardMaterial
                      color="#c084fc"
                      emissive="#9333ea"
                      emissiveIntensity={1.15}
                    />
                  </mesh>
                );
              }
              if (nk.includes('lift') || nk.includes('elevator')) {
                return (
                  <mesh position={[0, 2.45, 0]}>
                    <octahedronGeometry args={[0.38, 0]} />
                    <meshStandardMaterial
                      color="#22d3ee"
                      emissive="#0891b2"
                      emissiveIntensity={1.2}
                    />
                  </mesh>
                );
              }
              return null;
            })()}

            {/* 3D Facility Radar Highlight Beam */}
            {isRadarMatch && (
              <group position={[0, 4.2, 0]}>
                <mesh>
                  <cylinderGeometry args={[0.16, 0.58, 8.4, 20, 1, true]} />
                  <meshBasicMaterial
                    color={color}
                    transparent
                    opacity={0.38}
                    side={THREE.DoubleSide}
                    depthWrite={false}
                  />
                </mesh>
                <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -4.1, 0]}>
                  <ringGeometry args={[0.68, 1.15, 28]} />
                  <meshBasicMaterial
                    color={color}
                    transparent
                    opacity={0.85}
                    side={THREE.DoubleSide}
                  />
                </mesh>
              </group>
            )}

            <mesh
              onClick={(ev) => {
                ev.stopPropagation();
                onSelectNode?.(node);
              }}
              onPointerOver={(ev) => {
                ev.stopPropagation();
                setHoveredId(node.id);
                onHoverNode?.(node);
                document.body.style.cursor = 'pointer';
              }}
              onPointerOut={() => {
                setHoveredId((prev) => (prev === node.id ? null : prev));
                onHoverNode?.(null);
                document.body.style.cursor = 'auto';
              }}
            >
              <cylinderGeometry args={[radius, radius, 0.3, 22]} />
              <meshStandardMaterial
                color={color}
                emissive={color}
                emissiveIntensity={
                  isSelected || isHovered || isRadarMatch ? 1.65 : 0.95
                }
              />
            </mesh>

            {showLabel && (
              <>
                <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.22, 0]}>
                  <ringGeometry args={[radius + 0.15, radius + 0.42, 28]} />
                  <meshBasicMaterial
                    color={isEnd ? '#fb7185' : isStart ? '#38bdf8' : '#c084fc'}
                    transparent
                    opacity={0.92}
                    side={THREE.DoubleSide}
                  />
                </mesh>
                <FloatingSpriteCallout
                  text={node.name}
                  accentColor={isEnd ? '#fb7185' : isStart ? '#38bdf8' : '#a855f7'}
                  yOffset={isEnd ? 3.4 : 2.35}
                />
              </>
            )}
          </group>
        );
      })}

      {/* Animated Walker + Follow Camera + Start/Destination Beacons + Route Flow Cones */}
      <WalkerAndBeacons
        routePoints={routePoints}
        startPos={startPos}
        endPos={endPos}
        walkerProgress={walkerProgress}
        isPlayingWalker={isPlayingWalker}
        cameraMode={cameraMode}
      />
    </group>
  );
};

const Venue3D: React.FC<Venue3DProps> = (props) => {
  const hasRoute = (props.routePath?.length ?? 0) >= 2;
  const isSmallScreen =
    typeof window !== 'undefined' && window.innerWidth < 768;
  const [cameraMode, setCameraMode] = useState<Camera3DMode>('orbit');
  const [explodeFactor, setExplodeFactor] = useState<number>(1);
  const [autoPeel, setAutoPeel] = useState<boolean>(true);
  const [showRoomVolumes, setShowRoomVolumes] = useState<boolean>(() => !isSmallScreen);
  const [radarFilter, setRadarFilter] = useState<Radar3DFilter>('none');
  const [renderStyle, setRenderStyle] = useState<TwinRenderStyle>('cyber');
  const daylight = renderStyle === 'daylight';
  const [mobileTouchOrbit, setMobileTouchOrbit] = useState(() => !isSmallScreen);
  const [mobileToolsOpen, setMobileToolsOpen] = useState(false);
  const [inspectedNode, setInspectedNode] = useState<GNode | null>(null);
  const [hoveredNode, setHoveredNode] = useState<GNode | null>(null);
  const [inView, setInView] = useState(true);
  const [tabVisible, setTabVisible] = useState(true);
  const [contextLost, setContextLost] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => setInView(entries[0]?.isIntersecting ?? true),
      { threshold: 0.05 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const onVis = () => setTabVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  const shouldRender = inView && tabVisible && !contextLost;

  useEffect(() => {
    return () => {
      document.body.style.cursor = 'auto';
    };
  }, []);

  // Sync selectedNodeId prop with inspected node (on mobile route view, bottom dock handles active step so 3D view stays unobstructed until tapped)
  useEffect(() => {
    if (props.selectedNodeId) {
      if (isSmallScreen && hasRoute) return;
      const match = props.graph.nodes.find((n) => n.id === props.selectedNodeId);
      if (match) setInspectedNode(match);
    }
  }, [props.selectedNodeId, props.graph.nodes, isSmallScreen, hasRoute]);

  // Reset chase/first_person camera mode if route is cleared
  useEffect(() => {
    if (!hasRoute && (cameraMode === 'chase' || cameraMode === 'first_person')) {
      setCameraMode('orbit');
    }
  }, [hasRoute, cameraMode]);

  // Route place nodes for sequential landmark carousel
  const routePlaces = useMemo(() => {
    if (!props.routePath || props.routePath.length === 0) return [];
    const placeMap = new Map<string, GNode>();
    for (const nid of props.routePath) {
      const n = props.graph.nodes.find((node) => node.id === nid);
      if (n && (n.is_place || n.photo_url)) {
        placeMap.set(n.id, n);
      }
    }
    return Array.from(placeMap.values());
  }, [props.routePath, props.graph.nodes]);

  const routePlaceIndex = useMemo(() => {
    if (!inspectedNode) return -1;
    return routePlaces.findIndex((p) => p.id === inspectedNode.id);
  }, [inspectedNode, routePlaces]);

  const handlePrevPlace = () => {
    if (routePlaces.length === 0) return;
    const curIdx = routePlaceIndex >= 0 ? routePlaceIndex : 0;
    const prevIdx = (curIdx - 1 + routePlaces.length) % routePlaces.length;
    const nextNode = routePlaces[prevIdx];
    setInspectedNode(nextNode);
    props.onSelectNode?.(nextNode);
  };

  const handleNextPlace = () => {
    if (routePlaces.length === 0) return;
    const curIdx = routePlaceIndex >= 0 ? routePlaceIndex : 0;
    const nextIdx = (curIdx + 1) % routePlaces.length;
    const nextNode = routePlaces[nextIdx];
    setInspectedNode(nextNode);
    props.onSelectNode?.(nextNode);
  };

  const cycleExplodeFactor = () => {
    setExplodeFactor((prev) => (prev === 1 ? 1.7 : prev === 1.7 ? 2.5 : 1));
  };

  return (
    <div
      ref={containerRef}
      className={`relative h-full w-full select-none rounded-2xl overflow-hidden transition-colors duration-300 ${
        daylight
          ? 'bg-gradient-to-b from-sky-100 via-slate-100 to-slate-200 ring-1 ring-slate-300'
          : 'bg-[#060A16]'
      }`}
    >
      {contextLost ? (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center text-white">
          <p className="text-xs font-bold text-slate-300">
            3D WebGL graphics paused to save phone memory.
          </p>
          <button
            type="button"
            onClick={() => setContextLost(false)}
            className="rounded-xl bg-cyan-500 px-4 py-2 text-xs font-extrabold text-slate-950"
          >
            Reload 3D View
          </button>
        </div>
      ) : (
        <Canvas
          camera={{ position: [34, 30, 38], fov: 41 }}
          dpr={isSmallScreen ? 1 : [1, 1.25]}
          frameloop={shouldRender ? 'always' : 'never'}
          performance={{ min: 0.55 }}
          style={{ touchAction: mobileTouchOrbit ? 'none' : 'pan-y' }}
          gl={{
            antialias: !isSmallScreen,
            powerPreference: isSmallScreen ? 'default' : 'high-performance',
            stencil: false,
            depth: true,
          }}
          onCreated={({ gl }) => {
            const canvas = gl.domElement;
            const onLost = (e: Event) => {
              e.preventDefault();
              setContextLost(true);
            };
            const onRestored = () => setContextLost(false);
            canvas.addEventListener('webglcontextlost', onLost, false);
            canvas.addEventListener('webglcontextrestored', onRestored, false);
          }}
        >
        <color
          attach="background"
          args={[
            daylight
              ? '#eef4fb'
              : renderStyle === 'xray'
                ? '#020B16'
                : '#060A16',
          ]}
        />
        <fog
          attach="fog"
          args={[
            daylight
              ? '#eef4fb'
              : renderStyle === 'xray'
                ? '#020B16'
                : '#060A16',
            75,
            165,
          ]}
        />
        <ambientLight intensity={daylight ? 1.35 : 0.95} />
        <directionalLight
          position={[25, 48, 25]}
          intensity={daylight ? 1.75 : 1.4}
          color={daylight ? '#ffffff' : '#f0f9ff'}
        />
        <pointLight
          position={[-25, 20, -20]}
          intensity={daylight ? 0.45 : 0.85}
          color="#6366f1"
        />
        <pointLight
          position={[20, 15, 20]}
          intensity={daylight ? 0.45 : 0.85}
          color="#38bdf8"
        />
        <SceneContent
          {...props}
          cameraMode={cameraMode}
          renderStyle={renderStyle}
          explodeFactor={explodeFactor}
          autoPeel={autoPeel}
          showRoomVolumes={showRoomVolumes}
          radarFilter={radarFilter}
          onHoverNode={setHoveredNode}
          onSelectNode={(node) => {
            setInspectedNode(node);
            props.onSelectNode?.(node);
          }}
        />
        {cameraMode === 'orbit' && (
          <OrbitControls
            makeDefault
            enabled={mobileTouchOrbit}
            enableDamping
            dampingFactor={0.08}
            rotateSpeed={isSmallScreen ? 0.65 : 0.82}
            zoomSpeed={0.95}
            panSpeed={0.85}
            minDistance={12}
            maxDistance={135}
            maxPolarAngle={Math.PI / 2.04}
            touches={{ ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN }}
          />
        )}
      </Canvas>
      )}

      {/* Unified Responsive Top HUD (Zero Overlap & Zero Clipping on 320-360px Phones + >=40px Touch Targets!) */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className="pointer-events-none absolute top-2 inset-x-2 sm:top-2.5 sm:inset-x-2.5 z-30 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1.5"
      >
        {/* Row 1 / Left: Camera Mode Ribbon + Mobile 3D Options Toggle */}
        <div className="pointer-events-auto flex items-center gap-0.5 sm:gap-1 rounded-xl bg-slate-950/95 p-1 text-xs ring-1 ring-white/15 shadow-lg w-full sm:w-auto overflow-hidden">
          <button
            type="button"
            onClick={() => setCameraMode('orbit')}
            className={`flex-1 sm:flex-none min-w-0 min-h-[40px] sm:min-h-[34px] inline-flex items-center justify-center gap-1 rounded-lg px-1.5 sm:px-2.5 py-1 text-[11px] font-bold transition ${
              cameraMode === 'orbit'
                ? 'bg-cyan-500 text-slate-950 shadow-sm'
                : 'text-slate-300 hover:bg-white/10'
            }`}
          >
            <Orbit className={`${hasRoute ? 'hidden sm:block' : 'block'} h-3.5 w-3.5 shrink-0`} />
            <span className="truncate">Orbit</span>
          </button>

          {hasRoute && (
            <>
              <button
                type="button"
                onClick={() => setCameraMode('chase')}
                className={`flex-1 sm:flex-none min-w-0 min-h-[40px] sm:min-h-[34px] inline-flex items-center justify-center gap-1 rounded-lg px-1.5 sm:px-2.5 py-1 text-[11px] font-bold transition ${
                  cameraMode === 'chase'
                    ? 'bg-emerald-400 text-slate-950 shadow-sm'
                    : 'text-slate-300 hover:bg-white/10'
                }`}
              >
                <Navigation className="hidden sm:block h-3.5 w-3.5 shrink-0" />
                <span className="truncate">Chase</span>
              </button>
              <button
                type="button"
                onClick={() => setCameraMode('first_person')}
                className={`flex-1 sm:flex-none min-w-0 min-h-[40px] sm:min-h-[34px] inline-flex items-center justify-center gap-1 rounded-lg px-1.5 sm:px-2.5 py-1 text-[11px] font-bold transition ${
                  cameraMode === 'first_person'
                    ? 'bg-purple-400 text-slate-950 shadow-sm'
                    : 'text-slate-300 hover:bg-white/10'
                }`}
              >
                <Eye className="hidden sm:block h-3.5 w-3.5 shrink-0" />
                <span className="truncate">Walk</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() =>
              setCameraMode((m) => (m === 'drone' ? 'orbit' : 'drone'))
            }
            className={`flex-1 sm:flex-none min-w-0 min-h-[40px] sm:min-h-[34px] inline-flex items-center justify-center gap-1 rounded-lg px-1.5 sm:px-2.5 py-1 text-[11px] font-bold transition ${
              cameraMode === 'drone'
                ? 'bg-gradient-to-r from-cyan-400 to-indigo-500 text-white shadow-sm'
                : 'text-slate-300 hover:bg-white/10'
            }`}
            title="Cinematic 3D Drone Fly-Through Tour"
          >
            <Plane className={`${hasRoute ? 'hidden sm:block' : 'block'} h-3.5 w-3.5 shrink-0`} />
            <span className="truncate">Drone</span>
          </button>

          <button
            type="button"
            onClick={() =>
              setCameraMode((m) => (m === 'top_down' ? 'orbit' : 'top_down'))
            }
            className={`flex-1 sm:flex-none min-w-0 min-h-[40px] sm:min-h-[34px] inline-flex items-center justify-center gap-1 rounded-lg px-1.5 sm:px-2.5 py-1 text-[11px] font-bold transition ${
              cameraMode === 'top_down'
                ? 'bg-amber-400 text-slate-950 shadow-sm'
                : 'text-slate-300 hover:bg-white/10'
            }`}
            title="Top-down architectural drone view"
          >
            <Compass className={`${hasRoute ? 'hidden sm:block' : 'block'} h-3.5 w-3.5 shrink-0`} />
            <span className="truncate">Top</span>
          </button>

          <button
            type="button"
            onClick={() => setMobileToolsOpen((v) => !v)}
            className={`sm:hidden min-h-[40px] inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1 text-[11px] font-extrabold transition shrink-0 ${
              mobileToolsOpen
                ? 'bg-indigo-500 text-white shadow-sm'
                : 'bg-white/10 text-cyan-200'
            }`}
            aria-label="Toggle 3D render and radar tools"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
            <span>3D</span>
          </button>
        </div>

        {/* Row 2 (Collapsible on Phones) / Right on Desktop: Architectural Tools + Direct 3-Style Switcher */}
        <div
          className={`pointer-events-auto ${
            mobileToolsOpen ? 'grid grid-cols-2' : 'hidden'
          } sm:flex sm:flex-wrap items-center justify-end gap-1 rounded-xl bg-slate-950/95 p-1.5 sm:p-1 text-xs ring-1 ring-white/15 shadow-xl w-full sm:w-auto`}
        >
          {props.selectedLevel === 'all' && (
            <>
              <button
                type="button"
                onClick={cycleExplodeFactor}
                className={`min-h-[40px] sm:min-h-[34px] inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                  explodeFactor > 1
                    ? 'bg-indigo-500 text-white shadow-sm'
                    : 'bg-white/[0.06] sm:bg-transparent text-slate-200 hover:bg-white/10'
                }`}
                title="Explode floor / cutaway spacing"
              >
                <Layers className="h-3.5 w-3.5 text-cyan-300 shrink-0" />
                <span>Cutaway {explodeFactor}×</span>
              </button>
              <button
                type="button"
                onClick={() => setAutoPeel((v) => !v)}
                className={`min-h-[40px] sm:min-h-[34px] inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                  autoPeel
                    ? 'bg-sky-500/90 text-slate-950 shadow-sm'
                    : 'bg-white/[0.06] sm:bg-transparent text-slate-200 hover:bg-white/10'
                }`}
                title="Auto Floor-Peeling Cutaway: fades upper floors into ghost glass when inspecting lower floors"
              >
                <span>Peel {autoPeel ? 'ON' : 'OFF'}</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => setShowRoomVolumes((v) => !v)}
            className={`min-h-[40px] sm:min-h-[34px] inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
              showRoomVolumes
                ? 'bg-cyan-500/90 text-slate-950 shadow-sm'
                : 'bg-white/[0.06] sm:bg-transparent text-slate-200 hover:bg-white/10'
            }`}
            title="Toggle 3D Rooms"
          >
            <Box className="h-3.5 w-3.5 shrink-0" />
            <span>Rooms</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setRadarFilter((cur) =>
                cur === 'none'
                  ? 'emergency'
                  : cur === 'emergency'
                    ? 'lift'
                    : cur === 'lift'
                      ? 'washroom'
                      : 'none',
              );
            }}
            className={`min-h-[40px] sm:min-h-[34px] inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
              radarFilter !== 'none'
                ? 'bg-emerald-500 text-slate-950 shadow-sm'
                : 'bg-white/[0.06] sm:bg-transparent text-slate-200 hover:bg-white/10'
            }`}
            title="Cycle 3D Radar Highlights: Off → Exits → Lifts → WC"
          >
            <Radar className="h-3.5 w-3.5 shrink-0" />
            <span>
              {radarFilter === 'none'
                ? 'Radar'
                : radarFilter === 'emergency'
                  ? '🚨 Exit'
                  : radarFilter === 'lift'
                    ? '🛗 Lift'
                    : '🚻 WC'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setMobileTouchOrbit((v) => !v)}
            className={`sm:hidden min-h-[40px] inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
              mobileTouchOrbit
                ? 'bg-cyan-500 text-slate-950'
                : 'bg-white/10 text-slate-200'
            }`}
            title="Toggle 3D Orbit vs Page Scroll on Mobile"
          >
            {mobileTouchOrbit ? '🕹️ Spin ON' : '📜 Scroll'}
          </button>

          <div className="col-span-2 sm:col-span-1 grid grid-cols-3 sm:inline-flex items-center gap-1 rounded-lg bg-white/[0.07] p-0.5">
            <button
              type="button"
              onClick={() => setRenderStyle('cyber')}
              className={`min-h-[40px] sm:min-h-[32px] inline-flex items-center justify-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-extrabold transition ${
                renderStyle === 'cyber'
                  ? 'bg-cyan-500 text-slate-950 shadow-sm'
                  : 'text-slate-300 hover:text-white'
              }`}
              title="Cyber Hologram Mode"
            >
              <Moon className="h-3 w-3 shrink-0" />
              <span>Cyber</span>
            </button>
            <button
              type="button"
              onClick={() => setRenderStyle('daylight')}
              className={`min-h-[40px] sm:min-h-[32px] inline-flex items-center justify-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-extrabold transition ${
                renderStyle === 'daylight'
                  ? 'bg-amber-400 text-slate-950 shadow-sm'
                  : 'text-slate-300 hover:text-white'
              }`}
              title="Architectural Daylight Mode"
            >
              <Sun className="h-3 w-3 shrink-0" />
              <span>Day</span>
            </button>
            <button
              type="button"
              onClick={() => setRenderStyle('xray')}
              className={`min-h-[40px] sm:min-h-[32px] inline-flex items-center justify-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-extrabold transition ${
                renderStyle === 'xray'
                  ? 'bg-indigo-500 text-white shadow-sm'
                  : 'text-slate-300 hover:text-white'
              }`}
              title="Wireframe X-Ray Blueprint Mode"
            >
              <ScanLine className="h-3 w-3 shrink-0" />
              <span>X-Ray</span>
            </button>
          </div>
        </div>
      </div>

      {/* Floating Native React Hover Pill (Zero Portal removeChild Conflicts) */}
      {hoveredNode && (
        <div className="pointer-events-none absolute top-14 left-1/2 -translate-x-1/2 z-10 whitespace-nowrap rounded-lg bg-slate-950/90 px-3 py-1 text-[11px] font-bold text-white shadow-xl ring-1 ring-cyan-400/40 backdrop-blur-md">
          <span>
            {hoveredNode.id === props.startNodeId
              ? '📍 Start: '
              : hoveredNode.id === props.endNodeId
                ? '🏁 Dest: '
                : ''}
            {hoveredNode.name}
          </span>
          <span className="ml-1.5 text-[10px] text-cyan-300">
            ({formatLevel(hoveredNode.level, hoveredNode.floor_name)})
          </span>
        </div>
      )}

      {/* FIXED ANCHOR INSPECTOR PANEL & LANDMARK CAROUSEL (Compact on mobile when no media so 3D scene stays clear) */}
      {inspectedNode && (
        <div className="absolute bottom-2.5 inset-x-2.5 sm:inset-x-auto sm:bottom-4 sm:right-4 z-20 sm:w-80 rounded-2xl bg-slate-950/95 p-3 text-white ring-1 ring-white/20 shadow-2xl backdrop-blur-xl transition-all">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="h-2 w-2 rounded-full bg-cyan-400 shrink-0 animate-pulse" />
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-cyan-300 truncate">
                {inspectedNode.building_name} ·{' '}
                {formatLevel(inspectedNode.level, inspectedNode.floor_name)}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setInspectedNode(null)}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-300 bg-white/10 hover:text-white hover:bg-white/20"
              title="Close panel"
              aria-label="Close panel"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Media View (Video or High-DPI Photo; compact badge on mobile when empty) */}
          {inspectedNode.video_url || inspectedNode.photo_url ? (
            <div className="relative h-36 sm:h-40 w-full overflow-hidden rounded-xl bg-slate-900 ring-1 ring-white/10">
              {inspectedNode.video_url ? (
                <video
                  src={mediaUrl(inspectedNode.video_url)}
                  poster={
                    inspectedNode.photo_url
                      ? mediaUrl(inspectedNode.photo_url)
                      : undefined
                  }
                  autoPlay
                  loop
                  muted
                  playsInline
                  className="h-full w-full object-cover"
                />
              ) : (
                <img
                  src={mediaUrl(inspectedNode.photo_url)}
                  alt={inspectedNode.name}
                  loading="lazy"
                  className="h-full w-full object-contain bg-slate-950"
                />
              )}
              <span className="absolute bottom-2 left-2 rounded-md bg-slate-950/80 px-2 py-0.5 text-[10px] font-bold text-cyan-300">
                {inspectedNode.kind}
              </span>
            </div>
          ) : (
            <div className="flex items-center justify-between rounded-xl bg-slate-900/90 px-3 py-2 text-xs text-slate-400 ring-1 ring-white/10">
              <span>No preview photo for this spot</span>
              <span className="rounded-md bg-slate-950 px-2 py-0.5 text-[10px] font-bold text-cyan-300">
                {inspectedNode.kind}
              </span>
            </div>
          )}

          <div className="mt-2.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h4 className="font-display text-sm font-bold truncate">
                {inspectedNode.id === props.startNodeId
                  ? '📍 '
                  : inspectedNode.id === props.endNodeId
                    ? '🏁 '
                    : ''}
                {inspectedNode.name}
              </h4>
              <p className="text-[11px] text-slate-400 truncate">
                {inspectedNode.category || inspectedNode.kind}
              </p>
            </div>

            {/* Landmark Carousel Buttons */}
            {routePlaces.length > 1 && (
              <div className="flex items-center gap-1 shrink-0 bg-white/10 rounded-xl p-1">
                <button
                  type="button"
                  onClick={handlePrevPlace}
                  className="flex h-10 w-10 items-center justify-center rounded-lg text-white hover:bg-white/20 transition"
                  title="Previous route landmark"
                  aria-label="Previous route landmark"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <span className="text-[11px] font-mono font-bold px-1.5 text-cyan-300">
                  {routePlaceIndex >= 0
                    ? `${routePlaceIndex + 1}/${routePlaces.length}`
                    : `1/${routePlaces.length}`}
                </span>
                <button
                  type="button"
                  onClick={handleNextPlace}
                  className="flex h-10 w-10 items-center justify-center rounded-lg text-white hover:bg-white/20 transition"
                  title="Next route landmark"
                  aria-label="Next route landmark"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Subtle 3D Legend Overlay (only when panel is not open or on desktop) */}
      {!inspectedNode && (
        <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap items-center gap-2 rounded-xl bg-slate-950/80 px-3 py-1.5 text-[11px] text-slate-200 ring-1 ring-white/10 backdrop-blur-md">
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-sky-400" /> 3D Rooms
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-emerald-400" /> Flow Cones
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-cyan-400" /> Moving Lift
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-amber-400" /> 3D Stairs
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-rose-500" /> Destination
          </span>
          <span className="hidden sm:inline text-slate-400 ml-1">
            · Tap any room/pin to inspect
          </span>
        </div>
      )}
    </div>
  );
};

export default Venue3D;
