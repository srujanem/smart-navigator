import React, { useRef, useState } from 'react';
import { CheckCircle2, Film, Loader2, Sparkles, Upload, Video, X } from 'lucide-react';
import type { CorridorWalkReport } from '../lib/adminVault';

interface CorridorWalkVideoModalProps {
  open: boolean;
  onClose: () => void;
  venueName: string;
  floors: { buildingId: string; buildingName: string; floorId: string; level: number; label: string }[];
  defaultFloorId: string;
  onRunWalkVideo: (
    videoFile: File,
    buildingId: string,
    floorId: string,
    maxStops: number,
    onProgress: (pct: number, stage: string) => void,
  ) => Promise<CorridorWalkReport>;
}

export const CorridorWalkVideoModal: React.FC<CorridorWalkVideoModalProps> = ({
  open,
  onClose,
  venueName,
  floors,
  defaultFloorId,
  onRunWalkVideo,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const [floorId, setFloorId] = useState(defaultFloorId || floors[0]?.floorId || '');
  const [maxStops, setMaxStops] = useState(12);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ pct: number; stage: string } | null>(null);
  const [report, setReport] = useState<CorridorWalkReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const activeFloor = floors.find((f) => f.floorId === floorId) ?? floors[0];

  const handleVideoSelected = async (file: File | undefined) => {
    if (!file || !activeFloor) return;
    setRunning(true);
    setError(null);
    setReport(null);
    setProgress({ pct: 5, stage: 'Opening corridor walkthrough video...' });
    try {
      const res = await onRunWalkVideo(
        file,
        activeFloor.buildingId,
        activeFloor.floorId,
        maxStops,
        (pct, stage) => setProgress({ pct, stage }),
      );
      setReport(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process corridor walkthrough video.');
    } finally {
      setRunning(false);
      setProgress(null);
    }
  };

  return (
    <div
      onClick={() => !running && onClose()}
      className="fixed inset-0 !m-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/85 p-0 sm:p-4 overflow-y-auto backdrop-blur-md"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`1-Walk Video Auto-Mapper for ${venueName}`}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[92dvh] overflow-y-auto smooth-scroll rounded-t-3xl sm:rounded-3xl bg-white p-5 sm:p-6 text-slate-900 shadow-2xl ring-1 ring-slate-200 space-y-4 safe-bottom-bar"
      >
        <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-600 to-cyan-500 text-white shadow">
              <Film className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-base sm:text-lg font-extrabold text-slate-950 truncate">
                1-Walk Video Auto-Mapper
              </h2>
              <p className="text-xs text-slate-500 truncate">
                {venueName} · Walk hallway once to map rooms &amp; paths
              </p>
            </div>
          </div>
          {!running && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close video auto-mapper"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600 hover:bg-slate-200"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        <div className="rounded-2xl bg-slate-50 p-3.5 ring-1 ring-slate-200/80 text-xs text-slate-700 space-y-1.5">
          <div className="font-extrabold text-slate-900 flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
            <span>How Smart Video Auto-Mapping Works:</span>
          </div>
          <p className="leading-relaxed text-slate-600">
            Record a slow <strong>15–60s walk video</strong> pausing briefly at room doors. The engine discards motion-blurred frames, reads doorplate numbers via on-device OCR, creates/matches rooms on your chosen floor, and connects all walking paths automatically!
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">Target Floor</label>
            <select
              value={activeFloor?.floorId || ''}
              onChange={(e) => setFloorId(e.target.value)}
              disabled={running}
              className="w-full min-h-[44px] rounded-xl bg-slate-50 px-3 py-2.5 text-xs font-bold text-slate-900 ring-1 ring-slate-200"
            >
              {floors.map((fl) => (
                <option key={fl.floorId} value={fl.floorId}>
                  {fl.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              Max Keyframe Stops
            </label>
            <select
              value={String(maxStops)}
              onChange={(e) => setMaxStops(Number(e.target.value))}
              disabled={running}
              className="w-full min-h-[44px] rounded-xl bg-slate-50 px-3 py-2.5 text-xs font-bold text-slate-900 ring-1 ring-slate-200"
            >
              <option value="8">Up to 8 rooms / waypoints (Short Hallway)</option>
              <option value="12">Up to 12 rooms / waypoints (Standard Floor)</option>
              <option value="20">Up to 20 rooms / waypoints (Long Wing)</option>
            </select>
          </div>
        </div>

        {error && (
          <div className="rounded-xl bg-rose-50 px-3.5 py-2.5 text-xs font-bold text-rose-800 ring-1 ring-rose-200">
            {error}
          </div>
        )}

        {progress && (
          <div className="rounded-2xl bg-indigo-50 p-4 ring-1 ring-indigo-200 space-y-2">
            <div className="flex items-center justify-between text-xs font-extrabold text-indigo-950">
              <span className="flex items-center gap-1.5 truncate pr-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600 shrink-0" />
                <span className="truncate">{progress.stage}</span>
              </span>
              <span>{progress.pct}%</span>
            </div>
            <div className="h-2 w-full rounded-full bg-indigo-100 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-indigo-600 to-cyan-500 transition-all duration-200"
                style={{ width: `${progress.pct}%` }}
              />
            </div>
          </div>
        )}

        {report && (
          <div className="rounded-2xl bg-emerald-50 p-4 ring-1 ring-emerald-200 space-y-2 text-xs text-emerald-950">
            <div className="font-extrabold flex items-center gap-1.5 text-emerald-900">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              <span>Corridor Walkthrough Mapped Successfully!</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
              <div className="rounded-xl bg-white p-2.5 text-center ring-1 ring-emerald-200/80">
                <div className="font-display text-lg font-black text-emerald-700">
                  {report.keyframesSaved}
                </div>
                <div className="text-[10px] font-bold text-slate-500">Sharp Views</div>
              </div>
              <div className="rounded-xl bg-white p-2.5 text-center ring-1 ring-emerald-200/80">
                <div className="font-display text-lg font-black text-indigo-700">
                  {report.roomsCreated + report.roomsMatched}
                </div>
                <div className="text-[10px] font-bold text-slate-500">Rooms Mapped</div>
              </div>
              <div className="rounded-xl bg-white p-2.5 text-center ring-1 ring-emerald-200/80">
                <div className="font-display text-lg font-black text-cyan-700">
                  {report.ocrNumbersRead}
                </div>
                <div className="text-[10px] font-bold text-slate-500">OCR Signs</div>
              </div>
              <div className="rounded-xl bg-white p-2.5 text-center ring-1 ring-emerald-200/80">
                <div className="font-display text-lg font-black text-amber-700">
                  {report.blurrySkipped}
                </div>
                <div className="text-[10px] font-bold text-slate-500">Blurry Filtered</div>
              </div>
            </div>
          </div>
        )}

        <input
          ref={cameraRef}
          type="file"
          accept="video/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            void handleVideoSelected(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <input
          ref={fileRef}
          type="file"
          accept="video/*"
          className="hidden"
          onChange={(e) => {
            void handleVideoSelected(e.target.files?.[0]);
            e.target.value = '';
          }}
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
          <button
            type="button"
            disabled={running}
            onClick={() => cameraRef.current?.click()}
            className="inline-flex items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-indigo-600 to-cyan-500 px-4 py-3 text-xs font-extrabold text-white shadow hover:brightness-105 disabled:opacity-50 transition"
          >
            <Video className="h-4 w-4" />
            <span>Record Corridor Walk</span>
          </button>
          <button
            type="button"
            disabled={running}
            onClick={() => fileRef.current?.click()}
            className="inline-flex items-center justify-center gap-2 rounded-2xl bg-slate-900 px-4 py-3 text-xs font-extrabold text-white hover:bg-slate-800 disabled:opacity-50 transition"
          >
            <Upload className="h-4 w-4 text-cyan-400" />
            <span>Choose Walk Video File</span>
          </button>
        </div>
      </div>
    </div>
  );
};
