import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, CheckCircle2, Image as ImageIcon, MapPin, QrCode, X } from 'lucide-react';
import { detectQrRawValue, resolveRoomFromQrPayload } from '../lib/visionEngine';
import { formatLevel } from '../lib/locationStore';
import type { GNode } from '../lib/types';

interface QrScannerModalProps {
  open: boolean;
  onClose: () => void;
  venueName: string;
  nodes: GNode[];
  onDetectedRoom: (node: GNode, optionalDestNodeId?: string) => void;
}

export const QrScannerModal: React.FC<QrScannerModalProps> = ({
  open,
  onClose,
  venueName,
  nodes,
  onDetectedRoom,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [camReady, setCamReady] = useState(false);
  const [camError, setCamError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string>('Point camera at any Room QR sticker');

  const stopCamera = useCallback(() => {
    setCamReady(false);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const handleQrText = useCallback(
    (rawText: string): boolean => {
      const resolved = resolveRoomFromQrPayload(rawText, nodes);
      if (resolved) {
        try {
          navigator.vibrate?.([70]);
        } catch {
          // Ignore
        }
        stopCamera();
        onDetectedRoom(resolved.node, resolved.toNodeId);
        onClose();
        return true;
      }
      setStatusMsg(`Scanned QR ("${rawText.slice(0, 34)}"), not a room sticker in ${venueName}.`);
      return false;
    },
    [nodes, onClose, onDetectedRoom, stopCamera, venueName],
  );

  useEffect(() => {
    if (!open) {
      stopCamera();
      return;
    }
    let cancelled = false;
    setCamError(null);
    setStatusMsg('Point camera at any Room QR sticker');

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
          setCamReady(true);
        })
        .catch(() => {
          if (!cancelled) {
            setCamError('Camera permission unavailable — upload a QR photo or pick a room below.');
          }
        });
    } else {
      setCamError('Live camera unsupported in this browser — upload a QR photo below.');
    }

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [open, stopCamera]);

  // 7 fps non-blocking QR scan loop
  useEffect(() => {
    if (!open || !camReady) return;
    let active = true;
    let busy = false;
    if (!scratchCanvasRef.current) {
      scratchCanvasRef.current = document.createElement('canvas');
    }

    const timer = window.setInterval(async () => {
      if (!active || busy || !videoRef.current || videoRef.current.readyState < 2) return;
      busy = true;
      try {
        const raw = await detectQrRawValue(videoRef.current, scratchCanvasRef.current ?? undefined);
        if (active && raw) {
          handleQrText(raw);
        }
      } finally {
        busy = false;
      }
    }, 150);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [open, camReady, handleQrText]);

  const handleImageFileScan = async (file: File | undefined) => {
    if (!file) return;
    try {
      const bmp = await createImageBitmap(file);
      const raw = await detectQrRawValue(bmp);
      bmp.close();
      if (raw) {
        handleQrText(raw);
      } else {
        setStatusMsg('No QR code found in the selected image.');
      }
    } catch {
      setStatusMsg('Could not read QR image.');
    }
  };

  if (!open) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 !m-0 z-50 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-md"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md overflow-hidden rounded-3xl bg-[#0B1226] text-white shadow-2xl ring-1 ring-white/15 space-y-4 p-5"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40">
              <QrCode className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-display text-base font-extrabold">Scan Door QR Sticker</h2>
              <p className="text-[11px] text-slate-400">{venueName} · Instant zero-typing lock</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-2 text-slate-400 hover:bg-white/10 hover:text-white"
            aria-label="Close QR scanner"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Camera Viewfinder */}
        <div className="relative aspect-[4/3] w-full overflow-hidden rounded-2xl bg-slate-950 ring-1 ring-white/15 flex items-center justify-center">
          {!camError ? (
            <>
              <video
                ref={videoRef}
                muted
                playsInline
                autoPlay
                className="h-full w-full object-cover"
              />
              {/* Targeting Reticle */}
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="h-44 w-44 rounded-3xl border-2 border-emerald-400/90 shadow-[0_0_0_9999px_rgba(2,6,23,0.45)] relative">
                  <div className="absolute inset-x-3 top-1/2 h-0.5 bg-gradient-to-r from-transparent via-cyan-300 to-transparent animate-pulse" />
                </div>
              </div>
            </>
          ) : (
            <div className="p-6 text-center space-y-2">
              <Camera className="h-7 w-7 text-slate-500 mx-auto" />
              <p className="text-xs text-slate-300">{camError}</p>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 rounded-xl bg-white/[0.06] px-3.5 py-2.5 text-xs text-cyan-200 ring-1 ring-white/10">
          <span className="truncate">{statusMsg}</span>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              void handleImageFileScan(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-white/15 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-white/25"
          >
            <ImageIcon className="h-3.5 w-3.5 text-cyan-300" />
            <span>QR Photo</span>
          </button>
        </div>

        {/* Quick Tap Fallback Room List */}
        {nodes.length > 0 && (
          <div className="space-y-1.5 pt-1 border-t border-white/10">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Or tap nearest doorway directly:
            </div>
            <div className="max-h-32 overflow-y-auto grid grid-cols-2 gap-1.5 pr-1 thin-scrollbar">
              {nodes
                .filter((n) => n.is_place)
                .slice(0, 12)
                .map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => {
                      stopCamera();
                      onDetectedRoom(n);
                      onClose();
                    }}
                    className="flex items-center gap-1.5 rounded-xl bg-white/[0.06] px-2.5 py-2 text-left text-xs font-bold text-slate-200 hover:bg-emerald-500/20 hover:text-emerald-200 ring-1 ring-white/10 truncate transition"
                  >
                    <MapPin className="h-3 w-3 text-emerald-400 shrink-0" />
                    <span className="truncate">
                      {n.name} ({formatLevel(n.level)})
                    </span>
                  </button>
                ))}
            </div>
          </div>
        )}

        <div className="flex items-center justify-center gap-1.5 text-[11px] text-slate-400">
          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
          <span>Works with all Printable Wall QR Stickers from Admin Studio</span>
        </div>
      </div>
    </div>
  );
};
