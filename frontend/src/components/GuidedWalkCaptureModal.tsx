import {
  ArrowLeft,
  ArrowRight,
  Camera,
  CheckCircle2,
  Compass,
  Footprints,
  ImagePlus,
  Loader2,
  Sparkles,
  SunMedium,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { orderRoomsAlongWalkTour } from '../lib/adminPhotoPowerTools';
import {
  analyzeImageQualityGate,
  applySmartHdrRescue,
  mediaUrl,
  uploadAdminPhotos,
} from '../lib/api';
import { formatLevel } from '../lib/locationStore';
import type { DatasetNode } from '../lib/types';

export interface GuidedWalkCaptureModalProps {
  open: boolean;
  onClose: () => void;
  slug: string;
  rooms: DatasetNode[];
  onCaptured: () => Promise<void>;
}

const COMPASS_DIRS: { label: string; deg: number }[] = [
  { label: 'N', deg: 0 },
  { label: 'NE', deg: 45 },
  { label: 'E', deg: 90 },
  { label: 'SE', deg: 135 },
  { label: 'S', deg: 180 },
  { label: 'SW', deg: 225 },
  { label: 'W', deg: 270 },
  { label: 'NW', deg: 315 },
];

function degToCardinal(deg: number): string {
  const norm = ((deg % 360) + 360) % 360;
  const idx = Math.round(norm / 45) % 8;
  return COMPASS_DIRS[idx].label;
}

function getCoveredQuadrants(room: DatasetNode | undefined): {
  N: boolean;
  E: boolean;
  S: boolean;
  W: boolean;
} {
  const cov = { N: false, E: false, S: false, W: false };
  if (!room) return cov;
  for (const p of room.photos) {
    if (p.heading_deg == null) continue;
    const h = ((p.heading_deg % 360) + 360) % 360;
    if (h >= 315 || h < 45) cov.N = true;
    else if (h >= 45 && h < 135) cov.E = true;
    else if (h >= 135 && h < 225) cov.S = true;
    else cov.W = true;
  }
  return cov;
}

export function GuidedWalkCaptureModal({
  open,
  onClose,
  slug,
  rooms,
  onCaptured,
}: GuidedWalkCaptureModalProps) {
  const levels = useMemo(
    () => Array.from(new Set(rooms.map((r) => r.level))).sort((a, b) => a - b),
    [rooms],
  );

  const [selectedLevel, setSelectedLevel] = useState<number | 'all'>('all');
  const [missingOnly, setMissingOnly] = useState<boolean>(false);
  const [currentRoomId, setCurrentRoomId] = useState<string>('');
  const [autoAdvance, setAutoAdvance] = useState<boolean>(true);
  const [autoHdr, setAutoHdr] = useState<boolean>(true);

  // Compass heading (live sensor or manual tap)
  const [headingDeg, setHeadingDeg] = useState<number>(0);
  const [liveSensorActive, setLiveSensorActive] = useState<boolean>(false);
  const [needsIosCompassPerm, setNeedsIosCompassPerm] = useState<boolean>(false);

  // Camera stream state
  const [cameraReady, setCameraReady] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [capturing, setCapturing] = useState<boolean>(false);
  const [toast, setToast] = useState<string | null>(null);
  const [sessionCount, setSessionCount] = useState<number>(0);

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const walkTour = useMemo(() => {
    let pool =
      selectedLevel === 'all' ? rooms : rooms.filter((r) => r.level === selectedLevel);
    if (missingOnly) {
      const unphotographed = pool.filter((r) => r.photo_count === 0);
      if (unphotographed.length > 0) pool = unphotographed;
    }
    return orderRoomsAlongWalkTour(pool);
  }, [rooms, selectedLevel, missingOnly]);

  const currentIdx = useMemo(() => {
    if (walkTour.length === 0) return -1;
    const found = walkTour.findIndex((r) => r.node_id === currentRoomId);
    return found >= 0 ? found : 0;
  }, [walkTour, currentRoomId]);

  const currentRoom = currentIdx >= 0 ? walkTour[currentIdx] : undefined;
  const nextRoom =
    currentIdx >= 0 && currentIdx + 1 < walkTour.length ? walkTour[currentIdx + 1] : undefined;

  useEffect(() => {
    if (open && walkTour.length > 0 && !walkTour.some((r) => r.node_id === currentRoomId)) {
      const firstEmpty = walkTour.find((r) => r.photo_count === 0) ?? walkTour[0];
      setCurrentRoomId(firstEmpty.node_id);
    }
  }, [open, walkTour, currentRoomId]);

  // Live rear camera stream lifecycle
  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    const startCamera = async () => {
      setCameraError(null);
      setCameraReady(false);
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('Live viewfinder unavailable in this browser — use Snap / Pick Photo below.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1600 },
            height: { ideal: 1080 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => null);
        }
        setCameraReady(true);
      } catch {
        setCameraError(
          'Camera permission declined or no webcam attached — use Snap / Pick Photo below.',
        );
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      setCameraReady(false);
    };
  }, [open]);

  // Live device orientation compass listener
  const attachOrientationListener = useCallback(() => {
    const onOrient = (ev: DeviceOrientationEvent) => {
      const webkitCompass = (ev as DeviceOrientationEvent & { webkitCompassHeading?: number })
        .webkitCompassHeading;
      if (typeof webkitCompass === 'number' && Number.isFinite(webkitCompass)) {
        setHeadingDeg(Math.round(webkitCompass) % 360);
        setLiveSensorActive(true);
      } else if (typeof ev.alpha === 'number' && Number.isFinite(ev.alpha)) {
        const h = Math.round((360 - ev.alpha) % 360);
        setHeadingDeg(h);
        setLiveSensorActive(true);
      }
    };
    window.addEventListener('deviceorientationabsolute', onOrient as EventListener, true);
    window.addEventListener('deviceorientation', onOrient, true);
    return () => {
      window.removeEventListener('deviceorientationabsolute', onOrient as EventListener, true);
      window.removeEventListener('deviceorientation', onOrient, true);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const DOE = globalThis.DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (DOE && typeof DOE.requestPermission === 'function') {
      setNeedsIosCompassPerm(true);
      return;
    }
    return attachOrientationListener();
  }, [open, attachOrientationListener]);

  const requestIosCompass = async () => {
    const DOE = globalThis.DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (DOE?.requestPermission) {
      const res = await DOE.requestPermission().catch(() => 'denied');
      if (res === 'granted') {
        setNeedsIosCompassPerm(false);
        attachOrientationListener();
      }
    }
  };

  const processAndUploadFrame = async (rawFile: File) => {
    if (!currentRoom) return;
    setCapturing(true);
    setToast(null);
    try {
      const targetRoom = currentRoom;
      const nextTargetId = nextRoom?.node_id;

      const quality = await analyzeImageQualityGate(rawFile);
      let finalFile = rawFile;
      let hdrApplied = false;
      if (autoHdr && (quality.canAutoFix || quality.brightness < 95 || quality.glarePct > 18)) {
        finalFile = await applySmartHdrRescue(rawFile);
        hdrApplied = true;
      }

      await uploadAdminPhotos(slug, targetRoom.node_id, [finalFile], headingDeg, true);
      setSessionCount((c) => c + 1);
      await onCaptured();

      setToast(
        `Saved ${targetRoom.name} (${headingDeg}° ${degToCardinal(headingDeg)}${
          hdrApplied ? ' • HDR Rescued' : ''
        } • ${quality.score}% clarity)`,
      );

      if (autoAdvance && nextTargetId) {
        setCurrentRoomId(nextTargetId);
      } else if (!liveSensorActive) {
        // Rotate manual compass 90° clockwise for multi-angle 4-wall capture!
        setHeadingDeg((d) => (d + 90) % 360);
      }
    } finally {
      setCapturing(false);
    }
  };

  const handleLiveShutter = async () => {
    const video = videoRef.current;
    if (!video || !cameraReady || video.videoWidth < 32) {
      fileInputRef.current?.click();
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/webp', 0.9));
    if (!blob) return;
    const safeName = (currentRoom?.name || 'room').replace(/[^a-z0-9]+/gi, '_').toLowerCase();
    const file = new File([blob], `${safeName}_${headingDeg}deg.webp`, { type: 'image/webp' });
    await processAndUploadFrame(file);
  };

  if (!open) return null;

  const quadrants = getCoveredQuadrants(currentRoom);

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/90 backdrop-blur-md p-0 sm:p-4">
      <div className="relative w-full max-w-2xl max-h-[94dvh] flex flex-col rounded-t-3xl sm:rounded-3xl border border-emerald-500/30 bg-slate-900 text-white shadow-2xl overflow-hidden safe-bottom-bar">
        {/* Top Header */}
        <div className="flex items-center justify-between gap-2 px-5 py-3.5 border-b border-white/10 bg-gradient-to-r from-emerald-500/15 via-cyan-500/10 to-transparent">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-2xl bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center text-emerald-300">
              <Footprints className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display text-base font-bold text-white">
                Walk-the-Floor Guided Capture
              </h2>
              <p className="text-[11px] text-slate-300">
                1-tap shutter stamps compass heading, rescues dark corridors &amp; advances down the
                hall
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {sessionCount > 0 && (
              <span className="px-2.5 py-1 rounded-full bg-emerald-500/20 border border-emerald-400/30 text-[11px] font-bold text-emerald-200">
                +{sessionCount} Captured
              </span>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3.5">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void processAndUploadFrame(f);
              e.target.value = '';
            }}
          />

          {/* Floor & Tour Filter Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-2xl bg-white/[0.03] border border-white/10 text-xs">
            <div className="flex items-center gap-2">
              <select
                value={String(selectedLevel)}
                onChange={(e) =>
                  setSelectedLevel(e.target.value === 'all' ? 'all' : Number(e.target.value))
                }
                className="px-2.5 py-1.5 rounded-xl bg-slate-950 border border-white/10 text-white"
              >
                <option value="all">All Floors ({rooms.length})</option>
                {levels.map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {formatLevel(lvl)}
                  </option>
                ))}
              </select>

              <label className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-950 border border-white/10 cursor-pointer text-slate-200">
                <input
                  type="checkbox"
                  checked={missingOnly}
                  onChange={(e) => setMissingOnly(e.target.checked)}
                  className="rounded accent-emerald-500"
                />
                Empty rooms only
              </label>
            </div>

            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5 cursor-pointer text-slate-200">
                <input
                  type="checkbox"
                  checked={autoHdr}
                  onChange={(e) => setAutoHdr(e.target.checked)}
                  className="rounded accent-amber-400"
                />
                <SunMedium className="w-3.5 h-3.5 text-amber-300" />
                Auto-HDR
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer text-slate-200">
                <input
                  type="checkbox"
                  checked={autoAdvance}
                  onChange={(e) => setAutoAdvance(e.target.checked)}
                  className="rounded accent-emerald-400"
                />
                Auto-Advance
              </label>
            </div>
          </div>

          {/* Current Stop Banner + 4-Wall Coverage Ring */}
          {currentRoom ? (
            <div className="p-3.5 rounded-2xl bg-gradient-to-r from-emerald-500/15 via-slate-900 to-cyan-500/10 border border-emerald-400/30 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1 flex-1 min-w-[200px]">
                <div className="flex items-center gap-2 text-[11px] text-emerald-300 font-semibold uppercase tracking-wider">
                  <span>
                    Stop {currentIdx + 1} of {walkTour.length} • {formatLevel(currentRoom.level)}
                  </span>
                  {nextRoom && (
                    <span className="text-slate-400 normal-case">→ Next: {nextRoom.name}</span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={currentRoom.node_id}
                    onChange={(e) => setCurrentRoomId(e.target.value)}
                    className="px-3 py-1.5 rounded-xl bg-slate-950/90 border border-emerald-400/40 font-display text-sm font-bold text-white max-w-full"
                  >
                    {walkTour.map((r, idx) => (
                      <option key={r.node_id} value={r.node_id}>
                        #{idx + 1} {r.name} ({r.photo_count} photos)
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* 4-Wall Compass Coverage Ring */}
              <div className="flex items-center gap-2">
                <div className="text-[11px] text-slate-400 text-right">
                  <div className="text-white font-semibold">
                    {currentRoom.photo_count} Photo{currentRoom.photo_count === 1 ? '' : 's'}
                  </div>
                  <div>4-Wall Ring</div>
                </div>
                <div className="grid grid-cols-2 gap-1 p-1.5 rounded-xl bg-slate-950 border border-white/10 text-[10px] font-bold">
                  {(['N', 'E', 'W', 'S'] as const).map((q) => (
                    <span
                      key={q}
                      className={`w-6 h-6 rounded-lg flex items-center justify-center border ${
                        quadrants[q]
                          ? 'bg-emerald-500/25 border-emerald-400/50 text-emerald-200'
                          : 'bg-white/5 border-white/10 text-slate-500'
                      }`}
                    >
                      {q}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="p-6 text-center text-sm text-slate-400">
              No rooms exist on this floor yet. Add rooms or use Folder/.ZIP Import first.
            </div>
          )}

          {/* Live Camera Viewfinder */}
          <div className="relative rounded-2xl overflow-hidden bg-slate-950 border border-white/15 aspect-[4/3] sm:aspect-[16/10] flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className={`w-full h-full object-cover ${cameraReady ? 'opacity-100' : 'opacity-20'}`}
            />

            {/* Reticle + Live Compass HUD */}
            <div className="absolute top-3 left-3 right-3 flex items-center justify-between pointer-events-none">
              <div className="px-3 py-1 rounded-full bg-slate-950/80 border border-white/15 backdrop-blur-md flex items-center gap-1.5 text-xs font-semibold">
                <Compass className="w-3.5 h-3.5 text-cyan-300" />
                <span>
                  {headingDeg}° {degToCardinal(headingDeg)}
                </span>
                <span className="text-[10px] text-slate-400">
                  {liveSensorActive ? '(Live Sensor)' : '(Manual)'}
                </span>
              </div>

              {currentRoom && currentRoom.photos.length > 0 && (
                <img
                  src={mediaUrl(
                    currentRoom.photos[currentRoom.photos.length - 1].thumbnail_url ||
                      currentRoom.photos[currentRoom.photos.length - 1].url,
                  )}
                  alt="Latest"
                  className="w-11 h-11 rounded-xl object-cover border-2 border-emerald-400 shadow-lg"
                />
              )}
            </div>

            {!cameraReady && (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-5 text-center">
                <Camera className="w-9 h-9 text-slate-500 mb-2" />
                <p className="text-xs text-slate-300 max-w-sm">
                  {cameraError || 'Starting live rear camera viewfinder...'}
                </p>
              </div>
            )}
          </div>

          {/* Compass Heading Quick Pills (and iOS sensor unlock if needed) */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-nowrap sm:flex-wrap overflow-x-auto no-scrollbar items-center gap-1.5 w-full sm:w-auto pb-0.5">
              <span className="text-[11px] text-slate-400 mr-0.5 shrink-0">Facing:</span>
              {COMPASS_DIRS.map((d) => (
                <button
                  key={d.label}
                  type="button"
                  onClick={() => setHeadingDeg(d.deg)}
                  className={`min-h-[38px] shrink-0 px-3 py-1 rounded-lg text-xs font-bold border transition ${
                    Math.abs(headingDeg - d.deg) <= 22 || Math.abs(headingDeg - d.deg) >= 338
                      ? 'bg-cyan-500/25 border-cyan-400 text-cyan-200'
                      : 'bg-white/5 border-white/10 text-slate-400 hover:text-white'
                  }`}
                >
                  {d.label}
                </button>
              ))}
            </div>
            {needsIosCompassPerm && (
              <button
                type="button"
                onClick={() => void requestIosCompass()}
                className="px-2.5 py-1 rounded-lg bg-indigo-500/20 border border-indigo-400/30 text-[11px] text-indigo-200 font-semibold"
              >
                Enable Phone Compass
              </button>
            )}
          </div>

          {toast && (
            <div className="p-2.5 rounded-xl bg-emerald-500/15 border border-emerald-400/30 text-xs text-emerald-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />
              <span>{toast}</span>
            </div>
          )}

          {/* Thumb-Friendly Bottom Shutter Bar */}
          <div className="grid grid-cols-4 gap-2.5 pt-1">
            <button
              type="button"
              disabled={currentIdx <= 0 || capturing}
              onClick={() => currentIdx > 0 && setCurrentRoomId(walkTour[currentIdx - 1].node_id)}
              className="flex items-center justify-center gap-1.5 py-3 rounded-2xl bg-white/5 hover:bg-white/10 disabled:opacity-35 border border-white/10 text-xs font-semibold"
            >
              <ArrowLeft className="w-4 h-4" />
              Prev
            </button>

            <button
              type="button"
              disabled={!currentRoom || capturing}
              onClick={() => void handleLiveShutter()}
              className="col-span-2 flex items-center justify-center gap-2 py-3.5 rounded-2xl bg-gradient-to-r from-emerald-400 to-cyan-400 hover:from-emerald-300 hover:to-cyan-300 disabled:opacity-40 text-slate-950 font-display text-sm font-bold shadow-xl shadow-emerald-500/25"
            >
              {capturing ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  Saving...
                </>
              ) : cameraReady ? (
                <>
                  <Camera className="w-5 h-5" />
                  Snap &amp; {autoAdvance && nextRoom ? 'Advance' : 'Save'}
                </>
              ) : (
                <>
                  <ImagePlus className="w-5 h-5" />
                  Pick / Snap Photo
                </>
              )}
            </button>

            <button
              type="button"
              disabled={currentIdx < 0 || currentIdx >= walkTour.length - 1 || capturing}
              onClick={() =>
                currentIdx + 1 < walkTour.length &&
                setCurrentRoomId(walkTour[currentIdx + 1].node_id)
              }
              className="flex items-center justify-center gap-1.5 py-3 rounded-2xl bg-white/5 hover:bg-white/10 disabled:opacity-35 border border-white/10 text-xs font-semibold"
            >
              Skip
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

          {cameraReady && (
            <div className="text-center">
              <button
                type="button"
                disabled={capturing || !currentRoom}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 hover:text-cyan-300"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Or upload an existing photo from device gallery for {currentRoom?.name}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
