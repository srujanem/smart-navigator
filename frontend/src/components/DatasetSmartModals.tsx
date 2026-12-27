import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type { DatasetNode } from '../lib/types';
import {
  auditVenueDatasetAccuracy,
  autoSortBulkPhotosToRooms,
  type DatasetAccuracyAudit,
  type SmartBulkSortedItem,
} from '../lib/datasetIntelligence';
import { syncVaultIntoBundle } from '../lib/adminVault';
import {
  autoConnectAdminGraph,
  createAdminNode,
  uploadAdminPhotos,
} from '../lib/api';

// ============================================================================
// 1. 1-CLICK DATASET ACCURACY & LOOKALIKE CORRIDOR TESTER MODAL
// ============================================================================

export const DatasetAccuracyAuditModal: React.FC<{
  open: boolean;
  onClose: () => void;
  slug: string;
  venueName: string;
  rooms: DatasetNode[];
  onOpenQrSheet?: () => void;
}> = ({ open, onClose, slug, venueName, rooms, onOpenQrSheet }) => {
  const [audit, setAudit] = useState<DatasetAccuracyAudit | null>(null);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setRunning(true);
    syncVaultIntoBundle()
      .then((bundle) => {
        if (cancelled) return;
        const sigs = bundle?.photo_index?.[slug] ?? [];
        setAudit(auditVenueDatasetAccuracy(rooms, sigs));
      })
      .finally(() => {
        if (!cancelled) setRunning(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, slug, rooms]);

  if (!open) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 !m-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/85 p-0 sm:p-6 overflow-y-auto"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Dataset Accuracy Audit for ${venueName}`}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[92dvh] overflow-y-auto smooth-scroll rounded-t-3xl sm:rounded-3xl bg-white p-5 sm:p-6 text-slate-900 shadow-2xl ring-1 ring-slate-200 space-y-4 safe-bottom-bar"
      >
        <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-emerald-600 text-white">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-base sm:text-lg font-extrabold text-slate-950 truncate">
                Dataset Accuracy &amp; Lookalike Audit
              </h2>
              <p className="text-xs text-slate-500 truncate">
                {venueName} · Pre-flight check for exact frame matching
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Dataset Audit"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600 hover:bg-slate-200"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {running || !audit ? (
          <div className="py-12 text-center space-y-2">
            <Loader2 className="h-7 w-7 animate-spin text-indigo-600 mx-auto" />
            <p className="text-xs font-semibold text-slate-600">
              Cross-checking visual descriptors, OCR doorplates &amp; corridor uniqueness...
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Readiness Hero Card */}
            <div className="rounded-2xl bg-gradient-to-br from-slate-950 via-[#0C1838] to-indigo-950 p-4 text-white flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <span className="text-[10px] font-black uppercase tracking-wider text-cyan-300">
                  Visual Localization Readiness
                </span>
                <div className="font-display text-3xl font-black">
                  {audit.readinessScore}%
                </div>
                <p className="text-xs text-slate-300">
                  {audit.coveredCount} of {audit.totalCount} rooms photographed ·{' '}
                  {audit.multiAngleCount} with multi-angle resilience
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2 text-center">
                <div className="rounded-xl bg-white/10 px-3 py-2">
                  <div className="text-base font-extrabold text-emerald-300">
                    {audit.ocrTaggedCount}
                  </div>
                  <div className="text-[10px] text-slate-300">OCR Signs</div>
                </div>
                <div className="rounded-xl bg-white/10 px-3 py-2">
                  <div className="text-base font-extrabold text-amber-300">
                    {audit.lookalikePairs.length}
                  </div>
                  <div className="text-[10px] text-slate-300">Lookalikes</div>
                </div>
              </div>
            </div>

            {/* Lookalike Corridor Warnings */}
            <div className="space-y-2">
              <div className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                Lookalike Frame Collision Check
              </div>
              {audit.lookalikePairs.length === 0 ? (
                <div className="flex items-center gap-2 rounded-2xl bg-emerald-50 p-3.5 text-xs font-semibold text-emerald-900 ring-1 ring-emerald-200">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                  <span>
                    {audit.coveredCount === 0
                      ? 'No lookalike collisions yet — upload room door photos with visible room numbers for 98%+ accuracy.'
                      : 'Zero ambiguous lookalike collisions! Every photographed room has distinct visual or OCR separation.'}
                  </span>
                </div>
              ) : (
                <div className="space-y-2">
                  {audit.lookalikePairs.map((pair, idx) => (
                    <div
                      key={idx}
                      className="rounded-2xl bg-amber-50 p-3.5 ring-1 ring-amber-200 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs font-extrabold text-amber-950">
                        <span className="flex items-center gap-1.5">
                          <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                          {pair.roomA} ↔ {pair.roomB}
                        </span>
                        <span className="rounded-full bg-amber-200/80 px-2 py-0.5 text-[10px]">
                          {pair.similarityPct}% similar
                        </span>
                      </div>
                      <p className="text-[11px] text-amber-900">{pair.advice}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Missing Photo Rooms */}
            {audit.missingRooms.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                  Rooms Needing 1 Reference Photo ({audit.missingRooms.length})
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto">
                  {audit.missingRooms.map((rm) => (
                    <span
                      key={rm.node_id}
                      className="rounded-xl bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700 ring-1 ring-slate-200"
                    >
                      📍 {rm.name}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-100">
              {onOpenQrSheet && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenQrSheet();
                  }}
                  className="min-h-[42px] rounded-xl bg-indigo-50 px-3.5 py-2 text-xs font-extrabold text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-100"
                >
                  Print Wall QR Checkpoints
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="min-h-[42px] rounded-xl bg-slate-900 px-4 py-2 text-xs font-extrabold text-white"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

// ============================================================================
// 2. SMART OCR AUTO-SORT BULK PHOTO UPLOADER MODAL
// ============================================================================

export const SmartBulkOcrSortModal: React.FC<{
  open: boolean;
  onClose: () => void;
  slug: string;
  venueName: string;
  rooms: DatasetNode[];
  defaultBuildingId: string;
  defaultFloorId: string;
  onSaved: (summaryMsg: string) => Promise<void>;
}> = ({
  open,
  onClose,
  slug,
  venueName,
  rooms,
  defaultBuildingId,
  defaultFloorId,
  onSaved,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<SmartBulkSortedItem[]>([]);
  const [scanning, setScanning] = useState<{ done: number; total: number; name: string } | null>(
    null,
  );
  const [saving, setSaving] = useState<{ pct: number; text: string } | null>(null);

  useEffect(() => {
    if (!open) {
      items.forEach((it) => URL.revokeObjectURL(it.previewUrl));
      setItems([]);
      setScanning(null);
      setSaving(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList).slice(0, 60);
    setScanning({ done: 0, total: files.length, name: files[0].name });
    try {
      const sorted = await autoSortBulkPhotosToRooms(files, rooms, (done, total, name) => {
        setScanning({ done, total, name });
      });
      setItems((prev) => [...prev, ...sorted]);
    } finally {
      setScanning(null);
    }
  };

  const handleApproveAndSaveAll = async () => {
    const actionable = items.filter((it) => it.targetRoomId !== '__skip__');
    if (actionable.length === 0) return;
    setSaving({ pct: 5, text: 'Preparing smart bulk room assignment...' });

    try {
      let savedPhotos = 0;
      let createdRooms = 0;
      const newRoomBySuggestedName = new Map<string, string>();

      for (let i = 0; i < actionable.length; i++) {
        const item = actionable[i];
        const pct = Math.min(95, Math.round(((i + 0.5) / actionable.length) * 90));
        setSaving({ pct, text: `Saving ${i + 1}/${actionable.length}: ${item.file.name}...` });

        let targetId = item.targetRoomId;
        if (targetId === '__new__') {
          const cleanName = item.suggestedNewName.trim() || `Room ${101 + i}`;
          const key = cleanName.toLowerCase();
          if (newRoomBySuggestedName.has(key)) {
            targetId = newRoomBySuggestedName.get(key)!;
          } else {
            const existing = rooms.find((r) => r.name.toLowerCase() === key);
            if (existing) {
              targetId = existing.node_id;
            } else {
              const created = await createAdminNode(slug, {
                building_id: defaultBuildingId,
                floor_id: defaultFloorId,
                name: cleanName,
                kind: 'room',
                category: 'rooms',
                x: 12 + ((rooms.length + createdRooms) % 5) * 10,
                y: 12 + Math.floor((rooms.length + createdRooms) / 5) * 9,
                is_place: true,
              });
              targetId = created.id;
              createdRooms += 1;
            }
            newRoomBySuggestedName.set(key, targetId);
          }
        }

        await uploadAdminPhotos(slug, targetId, [item.file]);
        savedPhotos += 1;
      }

      if (createdRooms > 0) {
        await autoConnectAdminGraph(slug);
      }

      setSaving({ pct: 100, text: 'Refreshing dataset...' });
      await onSaved(
        `Smart OCR Auto-Sort saved ${savedPhotos} photo${savedPhotos === 1 ? '' : 's'}${
          createdRooms > 0 ? ` & created ${createdRooms} new room${createdRooms === 1 ? '' : 's'}` : ''
        }!`,
      );
      onClose();
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Smart bulk save failed.');
      setSaving(null);
    }
  };

  const activeCount = items.filter((it) => it.targetRoomId !== '__skip__').length;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 !m-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/85 p-0 sm:p-6 overflow-y-auto"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Smart OCR Auto-Sort Photos for ${venueName}`}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[92dvh] overflow-y-auto smooth-scroll rounded-t-3xl sm:rounded-3xl bg-white p-5 sm:p-6 text-slate-900 shadow-2xl ring-1 ring-slate-200 space-y-4 safe-bottom-bar"
      >
        <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-indigo-600 text-white">
              <Sparkles className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-base sm:text-lg font-extrabold text-slate-950 truncate">
                Smart Signboard OCR Bulk Sorter
              </h2>
              <p className="text-xs text-slate-500">
                Drop up to 60 door/room photos — AI reads door numbers, filters blur, and maps each photo automatically!
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Smart Bulk Sorter"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600 hover:bg-slate-200"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            void handleFilesSelected(e.target.files);
            e.target.value = '';
          }}
        />

        {items.length === 0 && !scanning && (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => {
              if (e.dataTransfer?.types?.includes('Files')) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
              }
            }}
            onDrop={(e) => {
              if (e.dataTransfer?.files?.length) {
                e.preventDefault();
                void handleFilesSelected(e.dataTransfer.files);
              }
            }}
            className="w-full rounded-2xl border-2 border-dashed border-indigo-300 bg-indigo-50/50 p-8 text-center hover:bg-indigo-50 transition space-y-2"
          >
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-600 text-white shadow">
              <Upload className="h-6 w-6" />
            </div>
            <div className="font-display text-sm font-extrabold text-slate-950">
              Select or Drop Multiple Room Door Photos
            </div>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Tip: Keep the door number plate (e.g. 301, 308, AI Lab) visible — OCR locks each photo to its exact room automatically.
            </p>
          </button>
        )}

        {scanning && (
          <div className="rounded-2xl bg-indigo-50 p-4 ring-1 ring-indigo-200 space-y-2">
            <div className="flex items-center justify-between text-xs font-extrabold text-indigo-950">
              <span className="flex items-center gap-2 truncate">
                <Loader2 className="h-4 w-4 animate-spin text-indigo-600 shrink-0" />
                Scanning OCR &amp; sharpness ({scanning.done}/{scanning.total}): {scanning.name}
              </span>
              <span>{Math.round((scanning.done / Math.max(1, scanning.total)) * 100)}%</span>
            </div>
            <div className="h-2 w-full rounded-full bg-indigo-100 overflow-hidden">
              <div
                className="h-full bg-indigo-600 transition-all"
                style={{ width: `${Math.round((scanning.done / Math.max(1, scanning.total)) * 100)}%` }}
              />
            </div>
          </div>
        )}

        {items.length > 0 && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-extrabold text-slate-700">
                Review Auto-Matched Photos ({activeCount} ready to save)
              </span>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[40px] rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-200"
              >
                + Add More Photos
              </button>
            </div>

            <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
              {items.map((it, idx) => (
                <div
                  key={it.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-2xl bg-slate-50 p-2.5 ring-1 ring-slate-200"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <img
                      src={it.previewUrl}
                      alt=""
                      className="h-14 w-16 shrink-0 rounded-xl bg-slate-900 object-cover"
                    />
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-xs font-extrabold text-slate-900 truncate">
                        {it.file.name}
                      </div>
                      <div className="text-[11px] font-semibold text-indigo-700 truncate">
                        {it.matchReason}
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            it.qualityScore >= 55
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          Sharpness {it.qualityScore}/100
                        </span>
                        {it.ocrTokens.slice(0, 3).map((tok, tIdx) => (
                          <span
                            key={tIdx}
                            className="rounded bg-cyan-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-cyan-900"
                          >
                            OCR: {tok}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 sm:w-56 shrink-0">
                    <select
                      value={it.targetRoomId}
                      onChange={(e) => {
                        const val = e.target.value;
                        setItems((prev) =>
                          prev.map((row, rIdx) =>
                            rIdx === idx ? { ...row, targetRoomId: val } : row,
                          ),
                        );
                      }}
                      className="min-h-[42px] w-full rounded-xl bg-white px-2.5 py-1.5 text-xs font-bold text-slate-900 ring-1 ring-slate-200"
                      aria-label="Assigned room"
                    >
                      <option value="__new__">✨ Create: {it.suggestedNewName}</option>
                      {rooms.map((rm) => (
                        <option key={rm.node_id} value={rm.node_id}>
                          📍 {rm.name}
                        </option>
                      ))}
                      <option value="__skip__">🚫 Skip this photo</option>
                    </select>
                  </div>
                </div>
              ))}
            </div>

            {saving && (
              <div className="rounded-2xl bg-emerald-50 p-3 ring-1 ring-emerald-200 space-y-1.5">
                <div className="flex items-center justify-between text-xs font-extrabold text-emerald-950">
                  <span>{saving.text}</span>
                  <span>{saving.pct}%</span>
                </div>
                <div className="h-2 w-full rounded-full bg-emerald-100 overflow-hidden">
                  <div
                    className="h-full bg-emerald-600 transition-all"
                    style={{ width: `${saving.pct}%` }}
                  />
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={Boolean(saving)}
                onClick={onClose}
                className="min-h-[44px] rounded-xl bg-slate-100 px-4 py-2 text-xs font-bold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(saving) || activeCount === 0}
                onClick={() => void handleApproveAndSaveAll()}
                className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-600 px-5 py-2.5 text-xs font-extrabold text-white shadow disabled:opacity-50"
              >
                <CheckCircle2 className="h-4 w-4" />
                <span>Approve &amp; Save {activeCount} Photo{activeCount === 1 ? '' : 's'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
