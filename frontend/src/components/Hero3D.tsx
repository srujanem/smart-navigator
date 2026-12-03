import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { Float, Line, OrbitControls } from '@react-three/drei';
import { Cpu, Moon, ScanLine, Sun } from 'lucide-react';
import * as THREE from 'three';

export type HeroVisualMode = 'cyber' | 'daylight' | 'xray';

interface SlabSpec {
  pos: [number, number, number];
  size: [number, number];
  level: number;
  wallHeight?: number;
}

const SLABS: SlabSpec[] = [
  // Ground complex
  { pos: [0, 0, 0], size: [11.8, 7.6], level: 0, wallHeight: 2.5 },
  { pos: [-6.3, 0, 1.4], size: [4.8, 5.2], level: 0, wallHeight: 2.5 },
  { pos: [6.1, 0, -1.2], size: [4.6, 5.0], level: 0, wallHeight: 2.5 },
  // Level 1
  { pos: [0, 2.5, 0], size: [10.8, 6.9], level: 1, wallHeight: 2.5 },
  { pos: [-5.9, 2.5, 1.4], size: [4.4, 4.8], level: 1, wallHeight: 2.4 },
  { pos: [5.8, 2.5, -1.2], size: [4.2, 4.6], level: 1, wallHeight: 2.5 },
  // Level 2
  { pos: [0, 5.0, 0], size: [9.6, 6.1], level: 2, wallHeight: 2.5 },
  { pos: [5.4, 5.0, -1.2], size: [3.9, 4.3], level: 2, wallHeight: 2.2 },
  // Level 3 Penthouse / Specialty Atrium
  { pos: [0.6, 7.5, -0.3], size: [6.8, 4.6], level: 3, wallHeight: 2.0 },
];

const SPATIAL_NODES: { pos: [number, number, number]; color: string }[] = [
  { pos: [-4.6, 0.18, 3.1], color: '#38bdf8' },
  { pos: [-1.8, 0.18, 1.6], color: '#818cf8' },
  { pos: [2.8, 0.18, 2.0], color: '#34d399' },
  { pos: [6.2, 0.18, -1.5], color: '#38bdf8' },
  { pos: [-5.6, 2.68, 1.2], color: '#818cf8' },
  { pos: [-2.2, 2.68, -1.5], color: '#38bdf8' },
  { pos: [3.2, 2.68, 1.4], color: '#34d399' },
  { pos: [5.8, 2.68, -1.0], color: '#f472b6' },
  { pos: [-2.8, 5.18, 1.3], color: '#38bdf8' },
  { pos: [2.5, 5.18, -1.1], color: '#818cf8' },
  { pos: [5.5, 5.18, -1.2], color: '#34d399' },
  { pos: [-1.2, 7.68, -0.4], color: '#38bdf8' },
  { pos: [2.4, 7.68, 0.5], color: '#34d399' },
];

const ROUTE_WAYPOINTS: [number, number, number][] = [
  [-4.6, 0.24, 3.1], // Ground Entrance
  [-2.0, 0.24, 3.1],
  [-2.0, 0.24, 0.3],
  [0.9, 0.24, 0.3], // Lift Core Ground
  [0.9, 2.74, 0.3], // Lift Core L1
  [0.9, 5.24, 0.3], // Lift Core L2
  [3.1, 5.24, 0.3],
  [3.1, 5.24, -1.2],
  [5.5, 5.24, -1.2], // Destination Node on L2 East Wing
];

const HERO_FLOW_CONES = 6;
const _heroConeTarget = new THREE.Vector3();

function buildRectBorder(w: number, d: number): [number, number, number][] {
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

const ArchitecturalWing: React.FC<{
  slab: SlabSpec;
  mode: HeroVisualMode;
}> = ({ slab, mode }) => {
  const [w, d] = slab.size;
  const wh = slab.wallHeight ?? 2.4;
  const daylight = mode === 'daylight';
  const xray = mode === 'xray';

  const borderPts = useMemo(() => buildRectBorder(w, d), [w, d]);
  const midMullionPts = useMemo(() => buildRectBorder(w - 0.06, d - 0.06), [w, d]);
  const hw = w / 2 - 0.16;
  const hd = d / 2 - 0.16;

  const corners: [number, number][] = [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ];

  const edgeColor = xray
    ? '#22d3ee'
    : slab.level === 2
      ? '#38bdf8'
      : slab.level === 3
        ? '#34d399'
        : daylight
          ? '#0284c7'
          : '#6366f1';

  return (
    <group position={slab.pos}>
      {/* Floor Slab */}
      <mesh>
        <boxGeometry args={[w, 0.16, d]} />
        <meshStandardMaterial
          color={xray ? '#082f49' : daylight ? '#e2e8f0' : '#0f1f44'}
          wireframe={xray}
          transparent
          opacity={xray ? 0.45 : daylight ? 0.88 : 0.68}
          roughness={0.3}
          metalness={0.2}
        />
      </mesh>

      {/* Architectural Glass Curtain Facade */}
      <mesh position={[0, wh / 2, 0]}>
        <boxGeometry args={[w - 0.08, wh - 0.16, d - 0.08]} />
        <meshStandardMaterial
          color={xray ? '#06b6d4' : daylight ? '#bae6fd' : '#1e3a8a'}
          wireframe={xray}
          transparent
          opacity={xray ? 0.22 : daylight ? 0.16 : 0.1}
          roughness={0.18}
          depthWrite={false}
        />
      </mesh>

      {/* 4 Structural Corner Columns */}
      {corners.map(([cx, cz], i) => (
        <mesh key={i} position={[cx, wh / 2, cz]}>
          <boxGeometry args={[0.15, wh, 0.15]} />
          <meshStandardMaterial
            color={daylight ? '#64748b' : '#38bdf8'}
            emissive={daylight ? '#0f172a' : '#0284c7'}
            emissiveIntensity={xray ? 0.85 : daylight ? 0.05 : 0.4}
            transparent
            opacity={xray ? 0.8 : 0.6}
          />
        </mesh>
      ))}

      {/* Floor, Mid-Height Louver & Ceiling Glowing Mullions */}
      <Line
        points={borderPts}
        position={[0, 0.09, 0]}
        color={edgeColor}
        lineWidth={xray ? 1.8 : 1.5}
        transparent
        opacity={xray ? 0.9 : 0.75}
      />
      <Line
        points={midMullionPts}
        position={[0, wh * 0.52, 0]}
        color={edgeColor}
        lineWidth={0.85}
        transparent
        opacity={xray ? 0.55 : 0.28}
      />
      <Line
        points={borderPts}
        position={[0, wh - 0.05, 0]}
        color={edgeColor}
        lineWidth={1.0}
        transparent
        opacity={xray ? 0.7 : 0.42}
      />

      {/* Penthouse Crown Skylight Atrium Dome on Level 3 */}
      {slab.level === 3 && (
        <group position={[0, wh + 0.02, 0]}>
          <mesh position={[0, 0.32, 0]}>
            <cylinderGeometry args={[1.1, 2.2, 0.65, 6]} />
            <meshStandardMaterial
              color={daylight ? '#38bdf8' : '#22d3ee'}
              emissive="#0891b2"
              emissiveIntensity={daylight ? 0.25 : 0.75}
              wireframe={xray}
              transparent
              opacity={0.34}
            />
          </mesh>
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.03, 0]}>
            <ringGeometry args={[1.8, 2.15, 32]} />
            <meshBasicMaterial
              color="#34d399"
              transparent
              opacity={0.65}
              side={THREE.DoubleSide}
            />
          </mesh>
        </group>
      )}
    </group>
  );
};

const HologramComplex: React.FC<{ mode: HeroVisualMode }> = ({ mode }) => {
  const daylight = mode === 'daylight';
  const xray = mode === 'xray';

  const groupRef = useRef<THREE.Group>(null);
  const outerDialRef = useRef<THREE.Group>(null);
  const innerDialRef = useRef<THREE.Mesh>(null);
  const droneRef = useRef<THREE.Group>(null);
  const walkerRef = useRef<THREE.Mesh>(null);
  const walkerGlowRef = useRef<THREE.Mesh>(null);
  const elevatorCabRef = useRef<THREE.Mesh>(null);
  const pulseRing1Ref = useRef<THREE.Mesh>(null);
  const pulseRing2Ref = useRef<THREE.Mesh>(null);
  const startRingRef = useRef<THREE.Mesh>(null);
  const flowConeRefs = useRef<(THREE.Mesh | null)[]>([]);

  const curve = useMemo(() => {
    const pts = ROUTE_WAYPOINTS.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
    const path = new THREE.CurvePath<THREE.Vector3>();
    for (let i = 0; i < pts.length - 1; i++) {
      path.add(new THREE.LineCurve3(pts[i], pts[i + 1]));
    }
    return path;
  }, []);

  const routeTubeGeo = useMemo(() => {
    return new THREE.TubeGeometry(curve, 48, 0.085, 8, false);
  }, [curve]);

  useEffect(() => {
    return () => {
      routeTubeGeo.dispose();
    };
  }, [routeTubeGeo]);

  const routeColors = useMemo(() => {
    return ROUTE_WAYPOINTS.map((_, idx) => {
      const t = idx / (ROUTE_WAYPOINTS.length - 1);
      const c = new THREE.Color('#06b6d4').lerp(new THREE.Color('#10b981'), t);
      return [c.r, c.g, c.b] as [number, number, number];
    });
  }, []);

  const particles = useMemo(() => {
    const count = 150;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const s1 = Math.sin(i * 12.9898) * 43758.5453;
      const s2 = Math.sin(i * 78.233 + 1.5) * 43758.5453;
      const s3 = Math.sin(i * 39.425 + 3.1) * 43758.5453;
      const r1 = s1 - Math.floor(s1);
      const r2 = s2 - Math.floor(s2);
      const r3 = s3 - Math.floor(s3);
      positions[i * 3] = (r1 - 0.5) * 25;
      positions[i * 3 + 1] = r2 * 12 - 0.6;
      positions[i * 3 + 2] = (r3 - 0.5) * 19;
    }
    return positions;
  }, []);

  useFrame((state) => {
    const t = state.clock.getElapsedTime();

    if (groupRef.current) {
      const targetRotY = t * 0.13 + state.pointer.x * 0.32;
      const targetRotX = state.pointer.y * 0.1;
      groupRef.current.rotation.y = THREE.MathUtils.lerp(
        groupRef.current.rotation.y,
        targetRotY,
        0.04,
      );
      groupRef.current.rotation.x = THREE.MathUtils.lerp(
        groupRef.current.rotation.x,
        targetRotX,
        0.04,
      );
    }

    // Counter-rotating holographic turntable compass rings
    if (outerDialRef.current) {
      outerDialRef.current.rotation.y = -t * 0.08;
    }
    if (innerDialRef.current) {
      innerDialRef.current.rotation.z = t * 0.12;
    }

    // Autonomous Orbital Spatial Vision Scanner Drone
    if (droneRef.current) {
      const angle = t * 0.55;
      droneRef.current.position.set(
        Math.cos(angle) * 6.4,
        9.7 + Math.sin(t * 1.8) * 0.25,
        Math.sin(angle) * 4.8,
      );
      droneRef.current.rotation.y = -angle + Math.PI / 2;
    }

    const u = (t * 0.16) % 1;
    const pt = curve.getPointAt(u);
    if (walkerRef.current) {
      walkerRef.current.position.copy(pt);
    }
    if (walkerGlowRef.current) {
      walkerGlowRef.current.position.copy(pt);
      walkerGlowRef.current.scale.setScalar(1 + Math.sin(t * 6) * 0.24);
    }

    // Marching 3D directional arrowheads along the multi-floor route
    for (let i = 0; i < HERO_FLOW_CONES; i++) {
      const cone = flowConeRefs.current[i];
      if (!cone) continue;
      const cu = (i / HERO_FLOW_CONES + t * 0.16) % 1;
      const cpt = curve.getPointAt(cu);
      const ctan = curve.getTangentAt(Math.min(0.995, cu));
      cone.position.copy(cpt);
      _heroConeTarget.copy(cpt).add(ctan);
      cone.lookAt(_heroConeTarget);
      cone.rotateX(Math.PI / 2);
    }

    // Smoothly animate physical glass elevator cabin along shaft
    if (elevatorCabRef.current) {
      const cabY = Math.max(0.55, Math.min(7.8, pt.y + 0.35));
      elevatorCabRef.current.position.y = THREE.MathUtils.lerp(
        elevatorCabRef.current.position.y,
        cabY,
        0.12,
      );
    }

    if (pulseRing1Ref.current) {
      const p1 = (t * 0.7) % 1;
      pulseRing1Ref.current.scale.setScalar(0.6 + p1 * 2.3);
      (pulseRing1Ref.current.material as THREE.MeshBasicMaterial).opacity =
        (1 - p1) * 0.75;
    }
    if (pulseRing2Ref.current) {
      const p2 = (t * 0.7 + 0.5) % 1;
      pulseRing2Ref.current.scale.setScalar(0.6 + p2 * 2.3);
      (pulseRing2Ref.current.material as THREE.MeshBasicMaterial).opacity =
        (1 - p2) * 0.75;
    }
    if (startRingRef.current) {
      const ps = (t * 0.8) % 1;
      startRingRef.current.scale.setScalar(0.6 + ps * 2.0);
      (startRingRef.current.material as THREE.MeshBasicMaterial).opacity =
        (1 - ps) * 0.7;
    }
  });

  const dest = ROUTE_WAYPOINTS[ROUTE_WAYPOINTS.length - 1];
  const start = ROUTE_WAYPOINTS[0];

  return (
    <group ref={groupRef} position={[0, -2.7, 0]}>
      <gridHelper
        args={[
          36,
          36,
          xray ? '#0891b2' : daylight ? '#94a3b8' : '#1e3a8a',
          xray ? '#083344' : daylight ? '#cbd5e1' : '#0f172a',
        ]}
        position={[0, -0.5, 0]}
      />

      {/* Holographic Circular Turntable Pedestal & Rotating Degree Rings */}
      <group position={[0, -0.46, 0]}>
        <group ref={outerDialRef}>
          <mesh rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[10.4, 10.65, 64]} />
            <meshBasicMaterial
              color={daylight ? '#0284c7' : '#22d3ee'}
              transparent
              opacity={daylight ? 0.35 : 0.5}
              side={THREE.DoubleSide}
            />
          </mesh>
          {/* 8 Cardinal & Intercardinal Degree Tick Markers */}
          {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => {
            const ang = (i * Math.PI) / 4;
            return (
              <mesh
                key={i}
                position={[Math.cos(ang) * 11.1, 0.04, Math.sin(ang) * 11.1]}
                rotation={[0, -ang, 0]}
              >
                <boxGeometry args={[0.55, 0.05, 0.14]} />
                <meshBasicMaterial
                  color={i % 2 === 0 ? '#34d399' : '#38bdf8'}
                  transparent
                  opacity={0.75}
                />
              </mesh>
            );
          })}
        </group>

        <mesh ref={innerDialRef} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[8.5, 8.62, 48]} />
          <meshBasicMaterial
            color="#818cf8"
            transparent
            opacity={daylight ? 0.22 : 0.34}
            side={THREE.DoubleSide}
          />
        </mesh>
      </group>

      {/* Realistic Architectural Glass Floor Wings */}
      {SLABS.map((slab, idx) => (
        <ArchitecturalWing key={idx} slab={slab} mode={mode} />
      ))}

      {/* Enclosed Glass Skybridge Linking Level 1 East Wing */}
      <group position={[3.3, 2.55, -0.6]}>
        <mesh>
          <boxGeometry args={[2.3, 0.14, 1.35]} />
          <meshStandardMaterial
            color={daylight ? '#cbd5e1' : '#1e3a8a'}
            transparent
            opacity={0.82}
          />
        </mesh>
        <mesh position={[0, 0.6, 0]}>
          <boxGeometry args={[2.25, 1.05, 1.28]} />
          <meshStandardMaterial
            color="#38bdf8"
            wireframe={xray}
            transparent
            opacity={0.18}
            depthWrite={false}
          />
        </mesh>
      </group>

      {/* Ground Main Entrance Glowing Portal Arch */}
      <group position={[-4.6, 0.65, 3.72]}>
        <mesh>
          <boxGeometry args={[1.65, 1.25, 0.14]} />
          <meshStandardMaterial
            color="#38bdf8"
            emissive="#0284c7"
            emissiveIntensity={1.1}
            transparent
            opacity={0.55}
          />
        </mesh>
      </group>

      {/* Central Glass Elevator Core + Moving Glowing Cabin */}
      <group position={[0.9, 0, 0.3]}>
        <mesh position={[0, 4.3, 0]}>
          <boxGeometry args={[1.32, 8.8, 1.32]} />
          <meshStandardMaterial
            color="#38bdf8"
            emissive="#0284c7"
            emissiveIntensity={0.35}
            transparent
            opacity={0.15}
          />
        </mesh>
        <mesh position={[0, 4.3, 0]}>
          <boxGeometry args={[1.34, 8.8, 1.34]} />
          <meshBasicMaterial color="#38bdf8" wireframe transparent opacity={0.48} />
        </mesh>

        {/* Moving Elevator Car */}
        <mesh ref={elevatorCabRef} position={[0, 0.6, 0]}>
          <boxGeometry args={[1.04, 0.88, 1.04]} />
          <meshStandardMaterial
            color="#38bdf8"
            emissive="#22d3ee"
            emissiveIntensity={1.25}
            transparent
            opacity={0.88}
          />
        </mesh>
      </group>

      {/* West Wing 3D Stepped Staircase Flight */}
      <group position={[-5.8, 0.1, 1.4]}>
        {[0, 1, 2, 3, 4, 5, 6].map((stepIdx) => (
          <mesh
            key={stepIdx}
            position={[-0.45 + stepIdx * 0.16, stepIdx * 0.35 + 0.15, 0]}
          >
            <boxGeometry args={[0.24, 0.1, 0.95]} />
            <meshStandardMaterial
              color="#f59e0b"
              emissive="#d97706"
              emissiveIntensity={0.55}
              transparent
              opacity={0.85}
            />
          </mesh>
        ))}
      </group>

      {/* Autonomous Orbital AI Vision Scanner Drone + Volumetric LiDAR Cone */}
      <group ref={droneRef} position={[5, 9.7, 0]}>
        <mesh rotation={[Math.PI / 2, 0, 0]}>
          <torusGeometry args={[0.42, 0.06, 12, 28]} />
          <meshStandardMaterial
            color="#22d3ee"
            emissive="#06b6d4"
            emissiveIntensity={1.6}
          />
        </mesh>
        <mesh>
          <octahedronGeometry args={[0.2, 0]} />
          <meshBasicMaterial color="#ffffff" />
        </mesh>
        {/* Translucent LiDAR Downward Scan Cone */}
        <mesh position={[0, -2.4, 0]}>
          <coneGeometry args={[1.65, 4.8, 24, 1, true]} />
          <meshBasicMaterial
            color="#22d3ee"
            transparent
            opacity={daylight ? 0.08 : 0.13}
            side={THREE.DoubleSide}
            depthWrite={false}
          />
        </mesh>
      </group>

      {/* Glowing Spatial Place Nodes */}
      {SPATIAL_NODES.map((n, idx) => (
        <group key={idx} position={n.pos}>
          <mesh>
            <cylinderGeometry args={[0.2, 0.2, 0.16, 20]} />
            <meshStandardMaterial
              color={n.color}
              emissive={n.color}
              emissiveIntensity={1.3}
            />
          </mesh>
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.05, 0]}>
            <ringGeometry args={[0.24, 0.39, 24]} />
            <meshBasicMaterial
              color={n.color}
              transparent
              opacity={0.55}
              side={THREE.DoubleSide}
            />
          </mesh>
        </group>
      ))}

      {/* Luminous Multi-Floor Route Ribbon + Volumetric Tube Core */}
      <Line
        points={ROUTE_WAYPOINTS}
        vertexColors={routeColors}
        lineWidth={4.5}
        transparent
        opacity={0.98}
      />
      <mesh geometry={routeTubeGeo}>
        <meshStandardMaterial
          color="#22d3ee"
          emissive="#10b981"
          emissiveIntensity={1.1}
          transparent
          opacity={0.42}
          depthWrite={false}
        />
      </mesh>

      {/* Marching 3D Route Flow Cones */}
      {Array.from({ length: HERO_FLOW_CONES }).map((_, idx) => (
        <mesh
          key={`hero-cone-${idx}`}
          ref={(el) => {
            flowConeRefs.current[idx] = el;
          }}
        >
          <coneGeometry args={[0.14, 0.38, 12]} />
          <meshStandardMaterial
            color="#34d399"
            emissive="#10b981"
            emissiveIntensity={1.6}
          />
        </mesh>
      ))}

      {/* Animated Walker Sphere */}
      <mesh ref={walkerRef}>
        <sphereGeometry args={[0.24, 20, 20]} />
        <meshBasicMaterial color="#ffffff" />
      </mesh>
      <mesh ref={walkerGlowRef}>
        <sphereGeometry args={[0.5, 20, 20]} />
        <meshBasicMaterial color="#38bdf8" transparent opacity={0.45} />
      </mesh>

      {/* Start Photo-Localized Beacon + Vertical Light Pillar */}
      <group position={start}>
        <mesh position={[0, 1.6, 0]}>
          <cylinderGeometry args={[0.06, 0.22, 3.2, 16, 1, true]} />
          <meshBasicMaterial
            color="#38bdf8"
            transparent
            opacity={0.22}
            side={THREE.DoubleSide}
            depthWrite={false}
          />
        </mesh>
        <mesh position={[0, 0.34, 0]}>
          <sphereGeometry args={[0.25, 20, 20]} />
          <meshStandardMaterial
            color="#38bdf8"
            emissive="#0284c7"
            emissiveIntensity={1.6}
          />
        </mesh>
        <mesh
          ref={startRingRef}
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, 0.02, 0]}
        >
          <ringGeometry args={[0.28, 0.46, 32]} />
          <meshBasicMaterial
            color="#38bdf8"
            transparent
            opacity={0.65}
            side={THREE.DoubleSide}
          />
        </mesh>
      </group>

      {/* Floating 3D Destination Beacon Pin + Vertical Light Pillar */}
      <group position={dest}>
        <mesh position={[0, 1.9, 0]}>
          <cylinderGeometry args={[0.08, 0.26, 3.8, 16, 1, true]} />
          <meshBasicMaterial
            color="#34d399"
            transparent
            opacity={0.25}
            side={THREE.DoubleSide}
            depthWrite={false}
          />
        </mesh>
        <mesh
          ref={pulseRing1Ref}
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, 0.02, 0]}
        >
          <ringGeometry args={[0.3, 0.5, 32]} />
          <meshBasicMaterial
            color="#34d399"
            transparent
            opacity={0.75}
            side={THREE.DoubleSide}
          />
        </mesh>
        <mesh
          ref={pulseRing2Ref}
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, 0.02, 0]}
        >
          <ringGeometry args={[0.3, 0.5, 32]} />
          <meshBasicMaterial
            color="#38bdf8"
            transparent
            opacity={0.75}
            side={THREE.DoubleSide}
          />
        </mesh>

        <Float speed={3} rotationIntensity={0.3} floatIntensity={0.65}>
          <group position={[0, 1.1, 0]}>
            <mesh position={[0, 0.35, 0]}>
              <sphereGeometry args={[0.38, 24, 24]} />
              <meshStandardMaterial
                color="#34d399"
                emissive="#10b981"
                emissiveIntensity={1.45}
              />
            </mesh>
            <mesh position={[0, -0.15, 0]} rotation={[Math.PI, 0, 0]}>
              <coneGeometry args={[0.27, 0.68, 24]} />
              <meshStandardMaterial
                color="#34d399"
                emissive="#059669"
                emissiveIntensity={1.15}
              />
            </mesh>
          </group>
        </Float>
      </group>

      {/* Ambient Spatial Particles */}
      {!daylight && (
        <points>
          <bufferGeometry>
            <bufferAttribute
              attach="attributes-position"
              args={[particles, 3]}
            />
          </bufferGeometry>
          <pointsMaterial
            size={0.11}
            color={xray ? '#22d3ee' : '#7dd3fc'}
            transparent
            opacity={0.58}
            sizeAttenuation
          />
        </points>
      )}
    </group>
  );
};

const Hero3D: React.FC = () => {
  const [mode, setMode] = useState<HeroVisualMode>('cyber');
  const [inView, setInView] = useState(true);
  const [tabVisible, setTabVisible] = useState(true);
  const [contextLost, setContextLost] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const isSmallScreen =
    typeof window !== 'undefined' && window.innerWidth < 768;
  const [mobileOrbit, setMobileOrbit] = useState(false);

  const daylight = mode === 'daylight';

  // Pause 3D render loop immediately when scrolled out of view or backgrounded on phones
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        setInView(entries[0]?.isIntersecting ?? true);
      },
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

  return (
    <div
      ref={containerRef}
      className={`relative h-full w-full select-none transition-colors duration-500 ${
        daylight
          ? 'bg-gradient-to-b from-sky-100 via-slate-100 to-slate-200'
          : mode === 'xray'
            ? 'bg-gradient-to-b from-[#020B16] via-[#041527] to-[#020813]'
            : 'bg-transparent'
      }`}
    >
      {contextLost ? (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-6 text-center text-white">
          <p className="text-xs font-bold text-slate-300">
            3D WebGL context paused by device GPU.
          </p>
          <button
            type="button"
            onClick={() => setContextLost(false)}
            className="min-h-[40px] rounded-xl bg-cyan-500 px-3.5 py-2 text-xs font-extrabold text-slate-950"
          >
            Resume 3D Twin
          </button>
        </div>
      ) : (
        <Canvas
          camera={{ position: [14.5, 10.6, 16.5], fov: 39 }}
          dpr={isSmallScreen ? 1 : [1, 1.35]}
          frameloop={shouldRender ? 'always' : 'never'}
          performance={{ min: 0.55 }}
          style={{ touchAction: isSmallScreen && !mobileOrbit ? 'pan-y' : 'none' }}
          gl={{
            antialias: !isSmallScreen,
            alpha: true,
            powerPreference: isSmallScreen ? 'default' : 'high-performance',
            stencil: false,
          }}
          onCreated={({ gl }) => {
            const canvas = gl.domElement;
            const handleLost = (e: Event) => {
              e.preventDefault();
              setContextLost(true);
            };
            const handleRestored = () => setContextLost(false);
            canvas.addEventListener('webglcontextlost', handleLost, false);
            canvas.addEventListener('webglcontextrestored', handleRestored, false);
          }}
        >
          <ambientLight intensity={daylight ? 1.35 : 0.95} />
          <directionalLight
            position={[14, 22, 12]}
            intensity={daylight ? 1.8 : 1.5}
            color={daylight ? '#ffffff' : '#e0f2fe'}
          />
          <pointLight
            position={[-10, 6, -8]}
            intensity={daylight ? 0.6 : 1.25}
            color="#6366f1"
          />
          <pointLight
            position={[8, 8, 6]}
            intensity={daylight ? 0.6 : 1.15}
            color="#38bdf8"
          />
          <HologramComplex mode={mode} />
          <OrbitControls
            enabled={!isSmallScreen || mobileOrbit}
            enableZoom={false}
            enablePan={false}
            minPolarAngle={Math.PI / 5}
            maxPolarAngle={Math.PI / 2.22}
          />
        </Canvas>
      )}

      {/* 3-Style Architectural Render Switcher + Mobile Orbit/Scroll Toggle (Zero Overlap, >=40px Touch Targets) */}
      <div className="absolute top-3 inset-x-3 sm:left-auto sm:right-3.5 z-20 flex items-center justify-between sm:justify-end gap-1.5 pointer-events-none">
        <button
          type="button"
          onClick={() => setMobileOrbit((v) => !v)}
          className={`pointer-events-auto sm:hidden inline-flex min-h-[40px] items-center justify-center gap-1 rounded-xl px-3 text-[11px] font-extrabold ring-1 shadow-lg transition ${
            mobileOrbit
              ? 'bg-cyan-500 text-slate-950 ring-cyan-300'
              : 'bg-slate-950/90 text-slate-200 ring-white/15'
          }`}
          title="Toggle 1-finger 3D spin vs page scrolling"
        >
          <span>{mobileOrbit ? '🕹️ Spin ON' : '📜 Scroll'}</span>
        </button>

        <div className="pointer-events-auto inline-flex items-center gap-1 rounded-xl bg-slate-950/90 p-1 text-[11px] font-bold text-white ring-1 ring-white/15 shadow-xl">
          <button
            type="button"
            onClick={() => setMode('cyber')}
            className={`inline-flex min-h-[40px] sm:min-h-[34px] items-center gap-1 rounded-lg px-2.5 sm:px-3 py-1 transition ${
              mode === 'cyber'
                ? 'bg-cyan-500 text-slate-950 font-extrabold shadow-sm'
                : 'text-slate-300 hover:text-white'
            }`}
            title="Cyber Hologram Mode"
          >
            <Moon className="h-3.5 w-3.5" />
            <span>Cyber</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('daylight')}
            className={`inline-flex min-h-[40px] sm:min-h-[34px] items-center gap-1 rounded-lg px-2.5 sm:px-3 py-1 transition ${
              mode === 'daylight'
                ? 'bg-amber-400 text-slate-950 font-extrabold shadow-sm'
                : 'text-slate-300 hover:text-white'
            }`}
            title="Architectural Daylight Mode"
          >
            <Sun className="h-3.5 w-3.5" />
            <span>Day</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('xray')}
            className={`inline-flex min-h-[40px] sm:min-h-[34px] items-center gap-1 rounded-lg px-2.5 sm:px-3 py-1 transition ${
              mode === 'xray'
                ? 'bg-indigo-500 text-white font-extrabold shadow-sm'
                : 'text-slate-300 hover:text-white'
            }`}
            title="Wireframe X-Ray Blueprint Mode"
          >
            <ScanLine className="h-3.5 w-3.5" />
            <span>X-Ray</span>
          </button>
        </div>
      </div>

      {/* Subtle AI Scanner Telemetry Pill */}
      <div className="pointer-events-none hidden sm:inline-flex absolute bottom-14 right-3.5 z-10 items-center gap-1.5 rounded-lg bg-slate-950/80 px-2.5 py-1 text-[10px] font-mono font-bold text-cyan-300 ring-1 ring-cyan-400/30">
        <Cpu className="h-3 w-3 text-emerald-400" />
        <span>ORBITAL LIDAR + A* ACTIVE</span>
      </div>
    </div>
  );
};

export default Hero3D;
