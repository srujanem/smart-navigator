import React, { useEffect, useRef, useState } from 'react';
import { Check, Cpu, ScanLine, Sparkles } from 'lucide-react';
import type { OCRBox } from '../lib/types';

// ============================================================================
// 1. INTERACTIVE AI VISION X-RAY DRAG-COMPARISON SHOWCASE (Landing Page)
// ============================================================================

export const AiVisionXrayShowcase: React.FC = () => {
  const [splitPct, setSplitPct] = useState(54);

  return (
    <div className="rounded-3xl bg-[#070B18] p-5 sm:p-7 text-white ring-1 ring-white/10 shadow-2xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-cyan-500/15 px-3 py-1 text-xs font-extrabold uppercase tracking-wider text-cyan-300 ring-1 ring-cyan-400/35">
            <ScanLine className="h-3.5 w-3.5" />
            Interactive AI Vision X-Ray
          </span>
          <span className="hidden sm:inline text-xs text-slate-400">
            Drag slider to peel between Raw Camera Frame &amp; DINOv2 + OCR Feature Heatmap
          </span>
        </div>
        <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-mono font-bold text-emerald-300 ring-1 ring-emerald-400/35">
          98.6% Confidence Lock
        </span>
      </div>

      <div
        onTouchMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const t = e.touches[0];
          if (t && rect.width > 0) {
            setSplitPct(
              Math.max(8, Math.min(92, Math.round(((t.clientX - rect.left) / rect.width) * 100))),
            );
          }
        }}
        className="relative h-64 sm:h-80 w-full overflow-hidden rounded-2xl bg-[#050914] ring-1 ring-cyan-400/35 select-none"
      >
        {/* RIGHT / BASE LAYER: AI X-RAY FEATURE HEATMAP + OCR BOUNDING BOXES + KEYPOINT MESH */}
        <svg
          viewBox="0 0 640 320"
          preserveAspectRatio="xMidYMid slice"
          className="h-full w-full block"
          aria-hidden="true"
        >
          <defs>
            <radialGradient id="heatPlaque" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#10b981" stopOpacity="0.72" />
              <stop offset="55%" stopColor="#06b6d4" stopOpacity="0.32" />
              <stop offset="100%" stopColor="#06b6d4" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="heatDoor" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#f43f5e" stopOpacity="0.58" />
              <stop offset="55%" stopColor="#8b5cf6" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#6366f1" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="heatVanish" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.6" />
              <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
            </radialGradient>
          </defs>

          {/* X-Ray Architectural Wireframe Corridor */}
          <rect width="640" height="320" fill="#040814" />
          <line x1="0" y1="0" x2="210" y2="82" stroke="#22d3ee" strokeOpacity="0.45" strokeWidth="1.5" />
          <line x1="640" y1="0" x2="430" y2="82" stroke="#22d3ee" strokeOpacity="0.45" strokeWidth="1.5" />
          <line x1="0" y1="320" x2="210" y2="256" stroke="#22d3ee" strokeOpacity="0.55" strokeWidth="1.8" />
          <line x1="640" y1="320" x2="430" y2="256" stroke="#22d3ee" strokeOpacity="0.55" strokeWidth="1.8" />
          <rect x="210" y="82" width="220" height="174" fill="#081228" stroke="#38bdf8" strokeOpacity="0.5" strokeWidth="1.6" />

          {/* Left & Right Doorway Wireframes */}
          <polygon points="68,54 156,74 156,274 68,298" fill="rgba(14,165,233,0.08)" stroke="#38bdf8" strokeWidth="1.6" />
          <polygon points="572,54 484,74 484,274 572,298" fill="rgba(99,102,241,0.08)" stroke="#818cf8" strokeWidth="1.6" />
          <rect x="272" y="114" width="96" height="142" rx="4" fill="#0b1936" stroke="#22d3ee" strokeWidth="1.8" />

          {/* DINOv2 Spatial Attention Heatmap Clouds */}
          <circle cx="320" cy="74" r="68" fill="url(#heatPlaque)" />
          <circle cx="112" cy="170" r="78" fill="url(#heatDoor)" />
          <circle cx="528" cy="170" r="74" fill="url(#heatDoor)" />
          <circle cx="320" cy="182" r="82" fill="url(#heatVanish)" />

          {/* Structural Keypoint Triangulation Graph */}
          <g stroke="#22d3ee" strokeOpacity="0.55" strokeWidth="1.2" strokeDasharray="4 3">
            <line x1="112" y1="92" x2="282" y2="66" />
            <line x1="282" y1="66" x2="358" y2="66" />
            <line x1="358" y1="66" x2="526" y2="92" />
            <line x1="112" y1="92" x2="272" y2="180" />
            <line x1="526" y1="92" x2="368" y2="180" />
            <line x1="272" y1="180" x2="368" y2="180" />
          </g>
          {[
            [112, 92],
            [144, 210],
            [282, 66],
            [358, 66],
            [272, 180],
            [368, 180],
            [526, 92],
            [496, 210],
          ].map(([kx, ky], idx) => (
            <g key={idx} transform={`translate(${kx}, ${ky})`}>
              <circle r="7" fill="none" stroke="#34d399" strokeWidth="1.5" />
              <circle r="2.6" fill="#ffffff" />
            </g>
          ))}

          {/* Detected Signboard OCR Bounding Box */}
          <rect
            x="258"
            y="48"
            width="124"
            height="34"
            rx="5"
            fill="rgba(16, 185, 129, 0.2)"
            stroke="#34d399"
            strokeWidth="2.2"
          />
          <rect x="258" y="30" width="114" height="16" rx="3" fill="#10b981" />
          <text x="264" y="41" fill="#022c22" fontSize="9.5" fontFamily="monospace" fontWeight="900">
            OCR: &quot;LAB 308&quot; 99%
          </text>
          <text x="320" y="70" textAnchor="middle" fill="#ecfdf5" fontSize="14" fontFamily="monospace" fontWeight="900">
            LAB 308
          </text>
        </svg>

        <div className="pointer-events-none absolute inset-0 ai-hud-grid opacity-45" />
        <div className="ai-scan-beam pointer-events-none absolute inset-x-0 h-0.5 bg-gradient-to-r from-transparent via-cyan-300 to-transparent shadow-[0_0_16px_rgba(34,211,238,0.95)]" />

        {/* LEFT / CLIPPED LAYER: CLEAN NATURAL DAYLIGHT CORRIDOR PHOTOGRAPH SCENE */}
        <div
          className="absolute inset-0 overflow-hidden"
          style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
        >
          <svg
            viewBox="0 0 640 320"
            preserveAspectRatio="xMidYMid slice"
            className="h-full w-full block"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="rawWall" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#e2e8f0" />
                <stop offset="100%" stopColor="#cbd5e1" />
              </linearGradient>
              <linearGradient id="rawFloor" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#94a3b8" />
                <stop offset="100%" stopColor="#64748b" />
              </linearGradient>
            </defs>
            <rect width="640" height="320" fill="#f1f5f9" />
            <polygon points="0,0 640,0 430,82 210,82" fill="#f8fafc" />
            <polygon points="0,320 640,320 430,256 210,256" fill="url(#rawFloor)" />
            <polygon points="0,0 210,82 210,256 0,320" fill="url(#rawWall)" />
            <polygon points="640,0 430,82 430,256 640,320" fill="url(#rawWall)" />
            <rect x="210" y="82" width="220" height="174" fill="#e2e8f0" stroke="#94a3b8" strokeWidth="1.5" />
            {/* Natural Wooden / Glass Doors */}
            <polygon points="68,54 156,74 156,274 68,298" fill="#475569" stroke="#334155" strokeWidth="2" />
            <polygon points="572,54 484,74 484,274 572,298" fill="#475569" stroke="#334155" strokeWidth="2" />
            <rect x="272" y="114" width="96" height="142" rx="4" fill="#334155" stroke="#1e293b" strokeWidth="2" />
            <rect x="286" y="128" width="68" height="54" rx="2" fill="#bae6fd" opacity="0.65" />
            {/* Physical Door Plaque */}
            <rect x="266" y="53" width="108" height="26" rx="4" fill="#0f172a" />
            <text x="320" y="70" textAnchor="middle" fill="#ffffff" fontSize="13" fontFamily="sans-serif" fontWeight="800">
              LAB 308
            </text>
          </svg>
        </div>

        {/* Corner Mode Pills */}
        <span className="pointer-events-none absolute left-3 top-3 rounded-xl bg-white/90 px-2.5 py-1 text-[11px] font-extrabold text-slate-900 shadow">
          Raw Hallway Photo
        </span>
        <span className="pointer-events-none absolute right-3 top-3 inline-flex items-center gap-1 rounded-xl bg-slate-950/90 px-2.5 py-1 text-[11px] font-extrabold text-cyan-300 ring-1 ring-cyan-400/40 shadow">
          <Cpu className="h-3 w-3" />
          AI X-Ray Keypoints + OCR
        </span>

        {/* Draggable Split Handle */}
        <div
          className="pointer-events-none absolute inset-y-0 w-0.5 bg-cyan-300 shadow-[0_0_16px_rgba(34,211,238,1)]"
          style={{ left: `${splitPct}%` }}
        >
          <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 flex h-9 w-9 items-center justify-center rounded-full bg-slate-950 text-xs font-black text-cyan-300 ring-2 ring-cyan-400 shadow-xl">
            ↔
          </div>
        </div>

        <input
          type="range"
          min={8}
          max={92}
          value={splitPct}
          onChange={(e) => setSplitPct(Number(e.target.value))}
          aria-label="Compare raw photo with AI X-Ray vision"
          className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
        />
      </div>
    </div>
  );
};

// ============================================================================
// 2. LIVE PHOTO LOCALIZER X-RAY KEYPOINT CORRESPONDENCE VIEW (PhotoLocateModal)
// ============================================================================

const SYNTHETIC_KEYPOINT_PAIRS: {
  qx: number;
  qy: number;
  rx: number;
  ry: number;
  color: string;
}[] = [
  { qx: 24, qy: 28, rx: 74, ry: 27, color: '#22d3ee' },
  { qx: 34, qy: 44, rx: 83, ry: 45, color: '#34d399' },
  { qx: 18, qy: 62, rx: 69, ry: 63, color: '#818cf8' },
  { qx: 38, qy: 72, rx: 87, ry: 71, color: '#38bdf8' },
  { qx: 28, qy: 52, rx: 78, ry: 52, color: '#10b981' },
];

export const KeypointCorrespondenceStage: React.FC<{
  queryUrl: string;
  refUrl: string;
  refName: string;
  confidencePct: number;
  ocrBoxes: OCRBox[];
}> = ({ queryUrl, refUrl, refName, confidencePct, ocrBoxes }) => {
  return (
    <div className="relative overflow-hidden rounded-2xl bg-[#050A18] p-2.5 ring-2 ring-cyan-400/55 shadow-2xl space-y-2">
      <div className="relative grid grid-cols-2 gap-2.5 h-56 sm:h-64">
        {/* Left: Visitor Query Frame */}
        <div className="relative overflow-hidden rounded-xl bg-slate-950 ring-1 ring-cyan-400/35">
          <img
            src={queryUrl}
            alt="Query frame"
            className="h-full w-full object-cover brightness-90 contrast-110"
          />
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-tr from-cyan-500/20 via-transparent to-emerald-400/20 mix-blend-screen" />
          <div className="pointer-events-none absolute inset-0 ai-hud-grid opacity-40" />
          <div className="ai-scan-beam pointer-events-none absolute inset-x-0 h-0.5 bg-gradient-to-r from-transparent via-cyan-300 to-transparent" />
          {ocrBoxes.map((b, i) => (
            <div
              key={i}
              style={{
                left: `${Math.max(2, Math.min(90, b.x * 100))}%`,
                top: `${Math.max(4, Math.min(88, b.y * 100))}%`,
                width: `${Math.max(6, Math.min(92, b.w * 100))}%`,
                height: `${Math.max(7, Math.min(88, b.h * 100))}%`,
              }}
              className="pointer-events-none absolute rounded border-2 border-emerald-400 bg-emerald-400/20"
            />
          ))}
          <span className="pointer-events-none absolute left-2 top-2 rounded-md bg-slate-950/85 px-2 py-0.5 text-[10px] font-extrabold text-cyan-300 ring-1 ring-cyan-400/40">
            Query Descriptors
          </span>
        </div>

        {/* Right: Matched Venue Reference Frame */}
        <div className="relative overflow-hidden rounded-xl bg-slate-950 ring-1 ring-emerald-400/45">
          <img
            src={refUrl}
            alt={refName}
            className="h-full w-full object-cover brightness-90 contrast-110"
          />
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-tl from-emerald-500/20 via-transparent to-indigo-500/20 mix-blend-screen" />
          <div className="pointer-events-none absolute inset-0 ai-hud-grid opacity-35" />
          <span className="pointer-events-none absolute right-2 top-2 rounded-md bg-emerald-600/95 px-2 py-0.5 text-[10px] font-extrabold text-white">
            Ref: {refName}
          </span>
        </div>

        {/* Full-Span SVG Feature Correspondence Beams & Heatmap Nodes */}
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 h-full w-full z-10"
        >
          {SYNTHETIC_KEYPOINT_PAIRS.map((kp, idx) => (
            <g key={idx}>
              <line
                x1={kp.qx}
                y1={kp.qy}
                x2={kp.rx}
                y2={kp.ry}
                stroke={kp.color}
                strokeOpacity="0.78"
                strokeWidth="0.55"
                strokeDasharray="1.8 1.2"
                className="photon-route-stream"
              />
              <circle cx={kp.qx} cy={kp.qy} r="1.4" fill={kp.color} />
              <circle cx={kp.rx} cy={kp.ry} r="1.4" fill={kp.color} />
            </g>
          ))}
        </svg>
      </div>

      <div className="flex items-center justify-between px-1 text-[11px] font-semibold text-cyan-200">
        <span className="inline-flex items-center gap-1">
          <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
          Matched visual geometry &amp; doorplate invariants
        </span>
        <span className="font-mono font-extrabold text-emerald-300">
          Cosine Sim: {(confidencePct / 100).toFixed(2)}
        </span>
      </div>
    </div>
  );
};

// ============================================================================
// 3. CIRCULAR SVG ROUTE PROGRESS RING + CANVAS ARRIVAL CELEBRATION BURST
// ============================================================================

export const CircularRouteProgressRing: React.FC<{
  pct: number;
  arrived: boolean;
}> = ({ pct, arrived }) => {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const r = 16;
  const circ = 2 * Math.PI * r;
  const offset = circ - (clamped / 100) * circ;

  return (
    <div
      className="relative flex h-10 w-10 shrink-0 items-center justify-center"
      title={`Route progress: ${clamped}%`}
    >
      <svg viewBox="0 0 40 40" className="h-10 w-10 -rotate-90">
        <circle
          cx="20"
          cy="20"
          r={r}
          fill="none"
          stroke="rgba(255,255,255,0.12)"
          strokeWidth="3.5"
        />
        <circle
          cx="20"
          cy="20"
          r={r}
          fill="none"
          stroke={arrived ? '#34d399' : '#22d3ee'}
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          style={{ transition: 'stroke-dashoffset 380ms cubic-bezier(0.22, 1, 0.36, 1)' }}
        />
      </svg>
      {arrived ? (
        <Check className="absolute h-4 w-4 text-emerald-300 stroke-[3]" />
      ) : (
        <span className="absolute text-[10px] font-black text-cyan-200">{clamped}%</span>
      )}
    </div>
  );
};

export const ArrivalCelebrationBurst: React.FC<{ active: boolean }> = ({ active }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!active) {
      setVisible(false);
      return;
    }
    setVisible(true);
    const hideTimer = window.setTimeout(() => setVisible(false), 2800);
    return () => window.clearTimeout(hideTimer);
  }, [active]);

  useEffect(() => {
    if (!visible) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = (canvas.width = window.innerWidth);
    const h = (canvas.height = window.innerHeight);
    const palette = ['#34d399', '#22d3ee', '#818cf8', '#fbbf24', '#fb7185', '#ffffff'];

    const particles = Array.from({ length: 64 }, (_, i) => {
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.9;
      const speed = 5 + Math.random() * 9;
      return {
        x: w * (0.35 + (i % 3) * 0.15),
        y: h * 0.38,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 2,
        size: 4 + Math.random() * 5,
        rot: Math.random() * Math.PI,
        vRot: (Math.random() - 0.5) * 0.22,
        color: palette[i % palette.length],
        alpha: 1,
      };
    });

    let rafId = 0;
    const tick = () => {
      ctx.clearRect(0, 0, w, h);
      let alive = 0;
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.24; // gravity
        p.vx *= 0.985;
        p.rot += p.vRot;
        p.alpha -= 0.012;
        if (p.alpha <= 0) continue;
        alive++;
        ctx.save();
        ctx.globalAlpha = Math.max(0, p.alpha);
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.65);
        ctx.restore();
      }
      if (alive > 0) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [visible]);

  if (!visible) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-50 h-full w-full"
    />
  );
};
