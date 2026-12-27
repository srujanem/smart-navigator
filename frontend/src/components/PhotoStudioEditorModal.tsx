import {
  CheckCircle2,
  Crop,
  Eraser,
  EyeOff,
  Loader2,
  RotateCcw,
  RotateCw,
  Save,
  ScanText,
  Sliders,
  Sparkles,
  SunMedium,
  Undo2,
  UserX,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { mediaUrl, replaceAdminPhotoFile } from '../lib/api';
import { extractSignboardTextFromImage } from '../lib/visionEngine';

export interface PhotoStudioEditorModalProps {
  open: boolean;
  onClose: () => void;
  slug: string;
  photoId: string;
  nodeId: string;
  roomName: string;
  photoUrl: string;
  initialOcrText?: string;
  allRooms?: { node_id: string; name: string; level: number }[];
  onSaved: () => Promise<void>;
}

type StudioToolMode = 'privacy_blur' | 'ocr_box' | 'crop';

interface NormalizedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface BlurStroke {
  radiusNorm: number; // fraction of canvas width
  points: { x: number; y: number }[]; // normalized 0..1 coordinates on transformed canvas
}

export function PhotoStudioEditorModal({
  open,
  onClose,
  slug,
  photoId,
  nodeId,
  roomName,
  photoUrl,
  initialOcrText = '',
  allRooms = [],
  onSaved,
}: PhotoStudioEditorModalProps) {
  const [sourceImg, setSourceImg] = useState<HTMLImageElement | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);

  // Transform & Lighting state
  const [quadrantRot, setQuadrantRot] = useState<0 | 90 | 180 | 270>(0);
  const [straightenDeg, setStraightenDeg] = useState<number>(0);
  const [brightness, setBrightness] = useState<number>(100);
  const [contrast, setContrast] = useState<number>(100);
  const [saturation, setSaturation] = useState<number>(100);
  const [cropRect, setCropRect] = useState<NormalizedRect | null>(null);

  // Interactive tool state
  const [toolMode, setToolMode] = useState<StudioToolMode>('privacy_blur');
  const [brushSizePx, setBrushSizePx] = useState<number>(34);
  const [blurStrokes, setBlurStrokes] = useState<BlurStroke[]>([]);
  const [activeDragBox, setActiveDragBox] = useState<NormalizedRect | null>(null);

  // OCR & Room reassignment state
  const [ocrText, setOcrText] = useState<string>(initialOcrText);
  const [targetNodeId, setTargetNodeId] = useState<string>(nodeId);
  const [ocrScanning, setOcrScanning] = useState<boolean>(false);
  const [ocrZoomPreviewUrl, setOcrZoomPreviewUrl] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [saving, setSaving] = useState<boolean>(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const isPaintingRef = useRef<boolean>(false);

  // Reset editor state whenever opened for a photo
  useEffect(() => {
    if (!open) return;
    setQuadrantRot(0);
    setStraightenDeg(0);
    setBrightness(100);
    setContrast(100);
    setSaturation(100);
    setCropRect(null);
    setBlurStrokes([]);
    setActiveDragBox(null);
    setOcrText(initialOcrText || '');
    setTargetNodeId(nodeId);
    setOcrZoomPreviewUrl(null);
    setStatusNote(null);
    setLoadErr(null);

    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (!cancelled) setSourceImg(img);
    };
    img.onerror = () => {
      if (!cancelled) setLoadErr('Could not load photo pixels for editing.');
    };
    img.src = mediaUrl(photoUrl);

    return () => {
      cancelled = true;
    };
  }, [open, photoUrl, initialOcrText, nodeId]);

  // Core renderer that composites transforms, crop, lighting, and privacy blur strokes onto a target canvas
  const renderCompositeToCanvas = useCallback(
    (targetCanvas: HTMLCanvasElement, maxDim: number, drawOverlayBox: NormalizedRect | null) => {
      if (!sourceImg) return;
      const swapped = quadrantRot === 90 || quadrantRot === 270;
      const baseW = swapped ? sourceImg.naturalHeight : sourceImg.naturalWidth;
      const baseH = swapped ? sourceImg.naturalWidth : sourceImg.naturalHeight;

      const cRect = cropRect ?? { x: 0, y: 0, w: 1, h: 1 };
      const croppedAspectW = Math.max(32, baseW * cRect.w);
      const croppedAspectH = Math.max(32, baseH * cRect.h);
      const scale = Math.min(1, maxDim / Math.max(croppedAspectW, croppedAspectH));

      const outW = Math.max(64, Math.round(croppedAspectW * scale));
      const outH = Math.max(64, Math.round(croppedAspectH * scale));
      if (targetCanvas.width !== outW || targetCanvas.height !== outH) {
        targetCanvas.width = outW;
        targetCanvas.height = outH;
      }

      const ctx = targetCanvas.getContext('2d');
      if (!ctx) return;

      // 1. Render full rotated + straightened + lit image to an intermediate buffer
      const fullW = Math.max(64, Math.round(baseW * scale));
      const fullH = Math.max(64, Math.round(baseH * scale));
      const stage = document.createElement('canvas');
      stage.width = fullW;
      stage.height = fullH;
      const sctx = stage.getContext('2d');
      if (!sctx) return;

      sctx.save();
      sctx.filter = `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturation}%)`;
      sctx.translate(fullW / 2, fullH / 2);
      const totalRad = ((quadrantRot + straightenDeg) * Math.PI) / 180;
      // Zoom slightly when fine-straightening so corners stay filled
      const fineRad = Math.abs((straightenDeg * Math.PI) / 180);
      const autoZoom = fineRad > 0.002 ? 1 + Math.sin(fineRad) * 1.15 : 1;
      sctx.rotate(totalRad);
      sctx.scale(autoZoom, autoZoom);
      const drawW = swapped ? fullH : fullW;
      const drawH = swapped ? fullW : fullH;
      sctx.drawImage(sourceImg, -drawW / 2, -drawH / 2, drawW, drawH);
      sctx.restore();

      // 2. Slice active crop into output canvas
      ctx.clearRect(0, 0, outW, outH);
      ctx.drawImage(
        stage,
        cRect.x * fullW,
        cRect.y * fullH,
        cRect.w * fullW,
        cRect.h * fullH,
        0,
        0,
        outW,
        outH,
      );

      // 3. Apply heavy pixelation + Gaussian blur along all privacy blur strokes
      if (blurStrokes.length > 0) {
        const pixelCanvas = document.createElement('canvas');
        const downW = Math.max(20, Math.round(outW / 18));
        const downH = Math.max(20, Math.round(outH / 18));
        pixelCanvas.width = downW;
        pixelCanvas.height = downH;
        const pctx = pixelCanvas.getContext('2d');
        if (pctx) {
          pctx.drawImage(targetCanvas, 0, 0, downW, downH);

          const blurredLayer = document.createElement('canvas');
          blurredLayer.width = outW;
          blurredLayer.height = outH;
          const bctx = blurredLayer.getContext('2d');
          if (bctx) {
            bctx.imageSmoothingEnabled = true;
            bctx.filter = 'blur(8px)';
            bctx.drawImage(pixelCanvas, 0, 0, downW, downH, 0, 0, outW, outH);
            bctx.filter = 'none';

            // Mask blurredLayer solely to painted brush strokes
            const mask = document.createElement('canvas');
            mask.width = outW;
            mask.height = outH;
            const mctx = mask.getContext('2d');
            if (mctx) {
              mctx.lineCap = 'round';
              mctx.lineJoin = 'round';
              mctx.strokeStyle = '#ffffff';
              mctx.fillStyle = '#ffffff';
              for (const stroke of blurStrokes) {
                if (stroke.points.length === 0) continue;
                const rPx = Math.max(8, stroke.radiusNorm * outW);
                mctx.lineWidth = rPx * 2;
                if (stroke.points.length === 1) {
                  mctx.beginPath();
                  mctx.arc(
                    stroke.points[0].x * outW,
                    stroke.points[0].y * outH,
                    rPx,
                    0,
                    Math.PI * 2,
                  );
                  mctx.fill();
                } else {
                  mctx.beginPath();
                  mctx.moveTo(stroke.points[0].x * outW, stroke.points[0].y * outH);
                  for (let i = 1; i < stroke.points.length; i++) {
                    mctx.lineTo(stroke.points[i].x * outW, stroke.points[i].y * outH);
                  }
                  mctx.stroke();
                }
              }

              bctx.globalCompositeOperation = 'destination-in';
              bctx.drawImage(mask, 0, 0);
              ctx.drawImage(blurredLayer, 0, 0);
            }
          }
        }
      }

      // 4. Optional live interactive selection overlay (OCR sign box or Crop box)
      if (drawOverlayBox && drawOverlayBox.w > 0.005 && drawOverlayBox.h > 0.005) {
        const bx = drawOverlayBox.x * outW;
        const by = drawOverlayBox.y * outH;
        const bw = drawOverlayBox.w * outW;
        const bh = drawOverlayBox.h * outH;
        ctx.save();
        ctx.strokeStyle = toolMode === 'ocr_box' ? '#22d3ee' : '#a855f7';
        ctx.lineWidth = 2.5;
        ctx.setLineDash([6, 4]);
        ctx.strokeRect(bx, by, bw, bh);
        ctx.fillStyle =
          toolMode === 'ocr_box' ? 'rgba(34, 211, 238, 0.14)' : 'rgba(168, 85, 247, 0.14)';
        ctx.fillRect(bx, by, bw, bh);
        ctx.restore();
      }
    },
    [
      sourceImg,
      quadrantRot,
      straightenDeg,
      brightness,
      contrast,
      saturation,
      cropRect,
      blurStrokes,
      toolMode,
    ],
  );

  // Redraw preview canvas whenever any parameter changes
  useEffect(() => {
    if (!open || !canvasRef.current || !sourceImg) return;
    renderCompositeToCanvas(canvasRef.current, 960, activeDragBox);
  }, [open, sourceImg, renderCompositeToCanvas, activeDragBox]);

  const getNormalizedPointer = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = ev.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.max(0, Math.min(1, (ev.clientY - rect.top) / Math.max(1, rect.height)));
    return { x, y, rectWidth: Math.max(1, rect.width) };
  };

  const handlePointerDown = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    ev.currentTarget.setPointerCapture(ev.pointerId);
    const pt = getNormalizedPointer(ev);
    if (toolMode === 'privacy_blur') {
      isPaintingRef.current = true;
      const radiusNorm = brushSizePx / pt.rectWidth;
      setBlurStrokes((prev) => [...prev, { radiusNorm, points: [{ x: pt.x, y: pt.y }] }]);
    } else {
      dragStartRef.current = { x: pt.x, y: pt.y };
      setActiveDragBox({ x: pt.x, y: pt.y, w: 0, h: 0 });
    }
  };

  const handlePointerMove = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = getNormalizedPointer(ev);
    if (toolMode === 'privacy_blur' && isPaintingRef.current) {
      setBlurStrokes((prev) => {
        if (prev.length === 0) return prev;
        const copy = [...prev];
        const last = copy[copy.length - 1];
        copy[copy.length - 1] = {
          ...last,
          points: [...last.points, { x: pt.x, y: pt.y }],
        };
        return copy;
      });
    } else if (dragStartRef.current) {
      const sx = dragStartRef.current.x;
      const sy = dragStartRef.current.y;
      setActiveDragBox({
        x: Math.min(sx, pt.x),
        y: Math.min(sy, pt.y),
        w: Math.abs(pt.x - sx),
        h: Math.abs(pt.y - sy),
      });
    }
  };

  const runZoomedSignOcr = async (box: NormalizedRect) => {
    const previewCanvas = canvasRef.current;
    if (!previewCanvas || box.w < 0.02 || box.h < 0.02) return;
    setOcrScanning(true);
    setStatusNote(null);
    try {
      // Render clean frame without dashed overlay first
      const clean = document.createElement('canvas');
      renderCompositeToCanvas(clean, 1400, null);

      const sx = Math.round(box.x * clean.width);
      const sy = Math.round(box.y * clean.height);
      const sw = Math.max(16, Math.round(box.w * clean.width));
      const sh = Math.max(16, Math.round(box.h * clean.height));

      // Upscale cropped doorplate 2.6x with contrast boost for crisp OCR recognition
      const zoom = document.createElement('canvas');
      zoom.width = Math.min(1200, Math.round(sw * 2.6));
      zoom.height = Math.min(900, Math.round(sh * 2.6));
      const zctx = zoom.getContext('2d');
      if (!zctx) return;
      zctx.filter = 'contrast(128%) brightness(106%)';
      zctx.drawImage(clean, sx, sy, sw, sh, 0, 0, zoom.width, zoom.height);
      zctx.filter = 'none';

      setOcrZoomPreviewUrl(zoom.toDataURL('image/png'));

      const blob = await new Promise<Blob | null>((res) => zoom.toBlob(res, 'image/png'));
      if (!blob) return;
      const cropFile = new File([blob], 'door_sign_crop.png', { type: 'image/png' });
      const ocrRes = await extractSignboardTextFromImage(cropFile);

      if (ocrRes.tokens.length > 0) {
        const merged = Array.from(
          new Set([
            ...ocrText
              .split(/\s+/)
              .map((t) => t.trim())
              .filter(Boolean),
            ...ocrRes.tokens,
          ]),
        ).join(' ');
        setOcrText(merged);
        setStatusNote(`Door sign OCR detected: "${ocrRes.tokens.join(' ')}"`);
      } else {
        setStatusNote(
          'Zoomed sign captured below — type or refine the sign text directly in the OCR box!',
        );
      }
    } finally {
      setOcrScanning(false);
    }
  };

  const handlePointerUp = () => {
    if (toolMode === 'privacy_blur') {
      isPaintingRef.current = false;
      return;
    }
    const box = activeDragBox;
    dragStartRef.current = null;
    setActiveDragBox(null);
    if (!box || box.w < 0.03 || box.h < 0.03) return;

    if (toolMode === 'crop') {
      setCropRect((prev) => {
        const base = prev ?? { x: 0, y: 0, w: 1, h: 1 };
        return {
          x: base.x + box.x * base.w,
          y: base.y + box.y * base.h,
          w: box.w * base.w,
          h: box.h * base.h,
        };
      });
      setBlurStrokes([]);
      setStatusNote('Crop applied! Click "Reset Crop" anytime to restore full frame.');
    } else if (toolMode === 'ocr_box') {
      void runZoomedSignOcr(box);
    }
  };

  // 1-Tap Auto-Detect Faces via hardware FaceDetector API (with smart fallback)
  const handleAutoDetectFaces = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const FD = (
      globalThis as unknown as {
        FaceDetector?: new () => {
          detect: (
            el: HTMLCanvasElement,
          ) => Promise<{ boundingBox: { x: number; y: number; width: number; height: number } }[]>;
        };
      }
    ).FaceDetector;

    if (FD) {
      try {
        const detector = new FD();
        const faces = await detector.detect(canvas);
        if (faces.length > 0) {
          const newStrokes: BlurStroke[] = faces.map((f) => {
            const cx = (f.boundingBox.x + f.boundingBox.width / 2) / canvas.width;
            const cy = (f.boundingBox.y + f.boundingBox.height / 2) / canvas.height;
            const rNorm =
              Math.max(f.boundingBox.width, f.boundingBox.height) / (canvas.width * 1.5);
            return { radiusNorm: Math.max(0.035, rNorm), points: [{ x: cx, y: cy }] };
          });
          setBlurStrokes((prev) => [...prev, ...newStrokes]);
          setStatusNote(`Auto-blurred ${faces.length} detected face(s)!`);
          return;
        }
      } catch {
        // Fall through to helpful brush prompt
      }
    }
    setToolMode('privacy_blur');
    setStatusNote(
      'No faces auto-detected by browser hardware — drag directly on the photo with the Privacy Blur Brush to blur faces, badges, or screens.',
    );
  };

  // Suggest matching room if OCR text matches another room's number
  const suggestedRoom = useMemo(() => {
    if (!ocrText.trim() || allRooms.length === 0) return null;
    const nums = ocrText.toLowerCase().match(/\b\d{2,4}[a-z]?\b/g) ?? [];
    if (nums.length === 0) return null;
    return (
      allRooms.find(
        (r) =>
          r.node_id !== targetNodeId &&
          nums.some((num) => r.name.toLowerCase().includes(num)),
      ) ?? null
    );
  }, [ocrText, allRooms, targetNodeId]);

  const handleSave = async () => {
    if (!sourceImg) return;
    setSaving(true);
    setStatusNote(null);
    try {
      const exportCanvas = document.createElement('canvas');
      renderCompositeToCanvas(exportCanvas, 1600, null);
      const blob = await new Promise<Blob | null>((res) =>
        exportCanvas.toBlob(res, 'image/webp', 0.9),
      );
      if (!blob) throw new Error('Failed to encode edited photo.');
      const editedFile = new File([blob], `edited-${photoId}.webp`, { type: 'image/webp' });

      await replaceAdminPhotoFile(slug, photoId, targetNodeId, editedFile, ocrText.trim());
      await onSaved();
      onClose();
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : 'Failed to save edited photo.');
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/85 backdrop-blur-md p-0 sm:p-4">
      <div className="relative w-full max-w-5xl max-h-[94dvh] flex flex-col rounded-t-3xl sm:rounded-3xl border border-violet-500/35 bg-slate-900 text-white shadow-2xl overflow-hidden safe-bottom-bar">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-6 py-3.5 border-b border-white/10 bg-gradient-to-r from-violet-500/15 via-fuchsia-500/10 to-cyan-500/10">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-violet-500/20 border border-violet-400/30 flex items-center justify-center text-violet-300">
              <Sliders className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display text-base sm:text-lg font-bold text-white">
                Photo Studio Editor — {roomName}
              </h2>
              <p className="text-xs text-slate-300">
                Straighten, brighten, paint Privacy Blur over faces/badges, or drag a box around a
                distant door sign to OCR!
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Workspace Grid */}
        <div className="flex-1 overflow-y-auto p-4 grid lg:grid-cols-[1fr_320px] gap-4">
          {/* Left: Interactive Canvas Stage */}
          <div className="flex flex-col gap-3">
            {/* Tool Mode Switcher */}
            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-2xl bg-white/[0.03] border border-white/10">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setToolMode('privacy_blur')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${
                    toolMode === 'privacy_blur'
                      ? 'bg-violet-500/25 border-violet-400 text-violet-200'
                      : 'bg-white/5 border-white/10 text-slate-300 hover:text-white'
                  }`}
                >
                  <EyeOff className="w-3.5 h-3.5" />
                  Privacy Blur Brush
                </button>
                <button
                  type="button"
                  onClick={() => setToolMode('ocr_box')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${
                    toolMode === 'ocr_box'
                      ? 'bg-cyan-500/25 border-cyan-400 text-cyan-200'
                      : 'bg-white/5 border-white/10 text-slate-300 hover:text-white'
                  }`}
                >
                  <ScanText className="w-3.5 h-3.5" />
                  Draw Box to OCR Sign
                </button>
                <button
                  type="button"
                  onClick={() => setToolMode('crop')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${
                    toolMode === 'crop'
                      ? 'bg-fuchsia-500/25 border-fuchsia-400 text-fuchsia-200'
                      : 'bg-white/5 border-white/10 text-slate-300 hover:text-white'
                  }`}
                >
                  <Crop className="w-3.5 h-3.5" />
                  Drag to Crop
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setQuadrantRot((r) => (((r + 270) % 360) as 0 | 90 | 180 | 270))
                  }
                  className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-200"
                  title="Rotate 90° Left"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setQuadrantRot((r) => (((r + 90) % 360) as 0 | 90 | 180 | 270))
                  }
                  className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-200"
                  title="Rotate 90° Right"
                >
                  <RotateCw className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Canvas Preview */}
            <div className="relative flex-1 min-h-[210px] sm:min-h-[290px] rounded-2xl bg-slate-950 border border-white/15 flex items-center justify-center p-2 overflow-hidden">
              {loadErr ? (
                <div className="text-xs text-rose-300">{loadErr}</div>
              ) : !sourceImg ? (
                <Loader2 className="w-7 h-7 animate-spin text-violet-400" />
              ) : (
                <canvas
                  ref={canvasRef}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  className="max-w-full max-h-[38dvh] lg:max-h-[54vh] rounded-xl shadow-xl touch-none cursor-crosshair"
                />
              )}

              {ocrScanning && (
                <div className="absolute bottom-3 left-3 px-3 py-1.5 rounded-xl bg-slate-950/90 border border-cyan-400/40 text-xs text-cyan-200 flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Upscaling sign &amp; extracting room text...
                </div>
              )}
            </div>

            {/*Contextual Helper Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300 px-1">
              <span>
                {toolMode === 'privacy_blur'
                  ? 'Paint over faces, patient/student IDs, or monitors to permanently pixel-blur them.'
                  : toolMode === 'ocr_box'
                    ? 'Drag a rectangle tightly around any distant door plaque or hanging room sign to zoom & OCR it.'
                    : 'Drag a rectangle around the corridor area you want to keep.'}
              </span>
              {cropRect && (
                <button
                  type="button"
                  onClick={() => setCropRect(null)}
                  className="text-fuchsia-300 hover:underline font-semibold"
                >
                  Reset Crop
                </button>
              )}
            </div>

            {statusNote && (
              <div className="p-2.5 rounded-xl bg-indigo-500/15 border border-indigo-400/30 text-xs text-indigo-200 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-cyan-300 shrink-0" />
                <span>{statusNote}</span>
              </div>
            )}
          </div>

          {/* Right: Sliders, Privacy Controls & Door-Sign OCR Inspector */}
          <div className="space-y-3.5">
            {/* Privacy Blur Controls */}
            <div className="p-3.5 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-white uppercase tracking-wider">
                  Privacy &amp; Face Blur
                </span>
                <span className="text-[11px] text-violet-300">{blurStrokes.length} stroke(s)</span>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-400 w-20">Brush: {brushSizePx}px</span>
                <input
                  type="range"
                  min={14}
                  max={72}
                  value={brushSizePx}
                  onChange={(e) => setBrushSizePx(Number(e.target.value))}
                  className="flex-1 accent-violet-400"
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleAutoDetectFaces()}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-violet-500/20 hover:bg-violet-500/30 border border-violet-400/30 text-xs font-semibold text-violet-200"
                >
                  <UserX className="w-3.5 h-3.5" />
                  Auto-Blur Faces
                </button>
                <button
                  type="button"
                  disabled={blurStrokes.length === 0}
                  onClick={() => setBlurStrokes((prev) => prev.slice(0, -1))}
                  className="px-2.5 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 disabled:opacity-35 text-xs text-slate-300"
                  title="Undo last blur stroke"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={blurStrokes.length === 0}
                  onClick={() => setBlurStrokes([])}
                  className="px-2.5 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 disabled:opacity-35 text-xs text-rose-300"
                  title="Clear all blur strokes"
                >
                  <Eraser className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Straighten & Lighting Sliders */}
            <div className="p-3.5 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-bold text-white uppercase tracking-wider">
                  Horizon &amp; Lighting
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setBrightness(114);
                      setContrast(116);
                      setSaturation(108);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-500/20 border border-amber-400/30 text-[11px] font-semibold text-amber-200"
                  >
                    <SunMedium className="w-3 h-3" />
                    1-Tap HDR
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setStraightenDeg(0);
                      setBrightness(100);
                      setContrast(100);
                      setSaturation(100);
                    }}
                    className="text-[11px] text-slate-400 hover:text-white"
                  >
                    Reset
                  </button>
                </div>
              </div>

              <label className="block">
                <div className="flex justify-between text-slate-300 mb-0.5">
                  <span>Straighten Horizon</span>
                  <span className="font-mono">{straightenDeg}°</span>
                </div>
                <input
                  type="range"
                  min={-15}
                  max={15}
                  step={0.5}
                  value={straightenDeg}
                  onChange={(e) => setStraightenDeg(Number(e.target.value))}
                  className="w-full accent-cyan-400"
                />
              </label>

              <label className="block">
                <div className="flex justify-between text-slate-300 mb-0.5">
                  <span>Exposure / Brightness</span>
                  <span className="font-mono">{brightness}%</span>
                </div>
                <input
                  type="range"
                  min={70}
                  max={150}
                  value={brightness}
                  onChange={(e) => setBrightness(Number(e.target.value))}
                  className="w-full accent-amber-400"
                />
              </label>

              <label className="block">
                <div className="flex justify-between text-slate-300 mb-0.5">
                  <span>Contrast</span>
                  <span className="font-mono">{contrast}%</span>
                </div>
                <input
                  type="range"
                  min={75}
                  max={150}
                  value={contrast}
                  onChange={(e) => setContrast(Number(e.target.value))}
                  className="w-full accent-indigo-400"
                />
              </label>

              <label className="block">
                <div className="flex justify-between text-slate-300 mb-0.5">
                  <span>Color Warmth / Saturation</span>
                  <span className="font-mono">{saturation}%</span>
                </div>
                <input
                  type="range"
                  min={55}
                  max={145}
                  value={saturation}
                  onChange={(e) => setSaturation(Number(e.target.value))}
                  className="w-full accent-fuchsia-400"
                />
              </label>
            </div>

            {/* Door Sign Zoom-OCR & Room Assignment */}
            <div className="p-3.5 rounded-2xl bg-white/[0.03] border border-cyan-400/25 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-bold text-cyan-200 uppercase tracking-wider flex items-center gap-1.5">
                  <ScanText className="w-3.5 h-3.5" />
                  Doorplate Sign OCR
                </span>
                <button
                  type="button"
                  onClick={() => setToolMode('ocr_box')}
                  className="text-[11px] text-cyan-300 hover:underline"
                >
                  Draw Sign Box
                </button>
              </div>

              {ocrZoomPreviewUrl && (
                <div className="p-2 rounded-xl bg-slate-950 border border-white/10">
                  <div className="text-[10px] text-slate-400 mb-1">2.6× Sharpened Sign Crop:</div>
                  <img
                    src={ocrZoomPreviewUrl}
                    alt="Zoomed door sign"
                    className="max-h-20 rounded-lg mx-auto object-contain"
                  />
                </div>
              )}

              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Indexed Sign Text (boosts AI Snap-to-Locate accuracy)
                </label>
                <input
                  value={ocrText}
                  onChange={(e) => setOcrText(e.target.value)}
                  placeholder="e.g. 204 ICU RADIOLOGY"
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/15 text-xs text-white"
                />
              </div>

              {allRooms.length > 0 && (
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Assigned Room Pin</label>
                  <select
                    value={targetNodeId}
                    onChange={(e) => setTargetNodeId(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-white/15 text-xs text-white"
                  >
                    {allRooms.map((r) => (
                      <option key={r.node_id} value={r.node_id}>
                        [L{r.level}] {r.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {suggestedRoom && (
                <button
                  type="button"
                  onClick={() => setTargetNodeId(suggestedRoom.node_id)}
                  className="w-full p-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/30 text-left text-[11px] text-emerald-200 flex items-center gap-1.5"
                >
                  <Sparkles className="w-3.5 h-3.5 shrink-0 text-emerald-300" />
                  <span>
                    Sign matches <strong>{suggestedRoom.name}</strong> — tap to move photo there!
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-white/10 bg-slate-950/70 flex items-center justify-between gap-3">
          <div className="text-xs text-slate-400">
            Recomputes 48-dim AI vision signature &amp; updates IndexedDB vault in place.
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-300"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving || !sourceImg}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-violet-500 to-cyan-500 hover:from-violet-400 hover:to-cyan-400 disabled:opacity-40 text-xs font-bold text-slate-950 shadow-lg"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              Save Edited Photo
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
