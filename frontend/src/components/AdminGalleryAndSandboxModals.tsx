import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  CheckSquare,
  Compass,
  FlaskConical,
  Grid,
  Loader2,
  PlusCircle,
  RotateCw,
  ScanText,
  Search,
  Sliders,
  Sparkles,
  Square,
  SunMedium,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  detectDuplicateAndLowQualityPhotos,
  type PhotoCleanupFinding,
} from '../lib/adminPhotoPowerTools';
import { syncVaultIntoBundle } from '../lib/adminVault';
import {
  analyzeImageQualityGate,
  applySmartHdrRescue,
  deleteAdminPhoto,
  localizePhoto,
  mediaUrl,
  replaceAdminPhotoFile,
  rotateAdminPhoto90,
  updateAdminPhoto,
  uploadAdminPhotos,
} from '../lib/api';
import { formatLevel } from '../lib/locationStore';
import type { DatasetNode, DatasetPhoto, LocalizeResult } from '../lib/types';
import { extractSignboardTextFromImage, type ImageQualityReport } from '../lib/visionEngine';

// ============================================================================
// TOOL #5: BULK GALLERY MANAGER + 1-CLICK DUPLICATE & BLURRY SHOT CLEANER
// ============================================================================

export interface BulkGalleryManagerModalProps {
  open: boolean;
  onClose: () => void;
  slug: string;
  rooms: DatasetNode[];
  onChanged: () => Promise<void>;
  onEditPhotoInStudio: (target: {
    photoId: string;
    nodeId: string;
    roomName: string;
    photoUrl: string;
    ocrText?: string;
  }) => void;
}

interface FlatGalleryPhoto extends DatasetPhoto {
  nodeId: string;
  roomName: string;
  buildingName: string;
  level: number;
}

async function fetchPhotoAsFile(photoUrl: string, nameHint: string): Promise<File | null> {
  try {
    const res = await fetch(mediaUrl(photoUrl));
    if (!res.ok) return null;
    const blob = await res.blob();
    return new File([blob], `${nameHint}.webp`, { type: blob.type || 'image/webp' });
  } catch {
    return null;
  }
}

export function BulkGalleryManagerModal({
  open,
  onClose,
  slug,
  rooms,
  onChanged,
  onEditPhotoInStudio,
}: BulkGalleryManagerModalProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [levelFilter, setLevelFilter] = useState<number | 'all'>('all');
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const [findings, setFindings] = useState<PhotoCleanupFinding[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [moveTargetNodeId, setMoveTargetNodeId] = useState<string>('');
  const [batchBusy, setBatchBusy] = useState<{ text: string; pct: number } | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const lastClickedIdxRef = useRef<number | null>(null);

  const allPhotos: FlatGalleryPhoto[] = useMemo(() => {
    const out: FlatGalleryPhoto[] = [];
    for (const r of rooms) {
      for (const p of r.photos) {
        out.push({
          ...p,
          nodeId: r.node_id,
          roomName: r.name,
          buildingName: r.building_name,
          level: r.level,
        });
      }
    }
    return out;
  }, [rooms]);

  const levels = useMemo(
    () => Array.from(new Set(rooms.map((r) => r.level))).sort((a, b) => a - b),
    [rooms],
  );

  useEffect(() => {
    if (!open) return;
    setSelectedIds(new Set());
    setToast(null);
    let cancelled = false;
    void syncVaultIntoBundle().then((bundle) => {
      if (cancelled) return;
      const sigs = bundle?.photo_index?.[slug] ?? [];
      setFindings(detectDuplicateAndLowQualityPhotos(rooms, sigs));
    });
    return () => {
      cancelled = true;
    };
  }, [open, slug, rooms]);

  const findingByPhotoId = useMemo(() => {
    const m = new Map<string, PhotoCleanupFinding>();
    for (const f of findings) m.set(f.photoId, f);
    return m;
  }, [findings]);

  const visiblePhotos = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allPhotos.filter((p) => {
      if (levelFilter !== 'all' && p.level !== levelFilter) return false;
      if (onlyFlagged && !findingByPhotoId.has(p.id)) return false;
      if (q) {
        const hay = `${p.roomName} ${p.buildingName} ${p.ocr_text || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allPhotos, levelFilter, onlyFlagged, findingByPhotoId, searchQuery]);

  const handleTileSelect = (photoId: string, visibleIdx: number, shiftKey: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastClickedIdxRef.current !== null) {
        const a = Math.min(lastClickedIdxRef.current, visibleIdx);
        const b = Math.max(lastClickedIdxRef.current, visibleIdx);
        for (let i = a; i <= b; i++) {
          if (visiblePhotos[i]) next.add(visiblePhotos[i].id);
        }
      } else if (next.has(photoId)) {
        next.delete(photoId);
      } else {
        next.add(photoId);
      }
      lastClickedIdxRef.current = visibleIdx;
      return next;
    });
  };

  const selectAllDuplicates = () => {
    const dupIds = findings.filter((f) => f.reason === 'duplicate').map((f) => f.photoId);
    setSelectedIds(new Set(dupIds));
    if (dupIds.length > 0) {
      setToast(`Selected ${dupIds.length} redundant burst duplicate(s) — click Delete to clean!`);
    } else {
      setToast('Zero duplicate burst shots detected across all rooms!');
    }
  };

  const selectedList = useMemo(
    () => allPhotos.filter((p) => selectedIds.has(p.id)),
    [allPhotos, selectedIds],
  );

  const runBatchDelete = async () => {
    if (selectedList.length === 0) return;
    setBatchBusy({ text: `Deleting ${selectedList.length} photo(s)...`, pct: 10 });
    try {
      for (let i = 0; i < selectedList.length; i++) {
        await deleteAdminPhoto(selectedList[i].id);
        setBatchBusy({
          text: `Deleting ${i + 1}/${selectedList.length}...`,
          pct: Math.round(((i + 1) / selectedList.length) * 100),
        });
      }
      setSelectedIds(new Set());
      await onChanged();
      setToast(`Deleted ${selectedList.length} photo(s).`);
    } finally {
      setBatchBusy(null);
    }
  };

  const runBatchMove = async () => {
    if (selectedList.length === 0 || !moveTargetNodeId) return;
    const destName = rooms.find((r) => r.node_id === moveTargetNodeId)?.name || 'target room';
    setBatchBusy({ text: `Moving ${selectedList.length} photo(s) to ${destName}...`, pct: 10 });
    try {
      for (let i = 0; i < selectedList.length; i++) {
        await updateAdminPhoto(selectedList[i].id, { node_id: moveTargetNodeId });
        setBatchBusy({
          text: `Moving ${i + 1}/${selectedList.length} to ${destName}...`,
          pct: Math.round(((i + 1) / selectedList.length) * 100),
        });
      }
      setSelectedIds(new Set());
      await onChanged();
      setToast(`Moved ${selectedList.length} photo(s) to ${destName}!`);
    } finally {
      setBatchBusy(null);
    }
  };

  const runBatchRotate = async () => {
    if (selectedList.length === 0) return;
    setBatchBusy({ text: `Rotating ${selectedList.length} photo(s) 90°...`, pct: 10 });
    try {
      let rotated = 0;
      for (let i = 0; i < selectedList.length; i++) {
        const p = selectedList[i];
        if (
          p.id.startsWith('local-') ||
          p.id.startsWith('visitor-') ||
          p.url.startsWith('blob:') ||
          p.url.startsWith('data:')
        ) {
          await rotateAdminPhoto90(p.id);
          rotated++;
        } else {
          // Seeded photo: fetch, rotate on canvas, and replace cleanly via vaultReplacePhotoFile!
          const file = await fetchPhotoAsFile(p.url, p.id);
          if (file) {
            const bmp = await createImageBitmap(file).catch(() => null);
            if (bmp) {
              const c = document.createElement('canvas');
              c.width = bmp.height;
              c.height = bmp.width;
              const ctx = c.getContext('2d');
              if (ctx) {
                ctx.translate(c.width / 2, c.height / 2);
                ctx.rotate(Math.PI / 2);
                ctx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
                const blob = await new Promise<Blob | null>((r) =>
                  c.toBlob(r, 'image/webp', 0.9),
                );
                if (blob) {
                  await replaceAdminPhotoFile(
                    slug,
                    p.id,
                    p.nodeId,
                    new File([blob], `${p.id}-rot90.webp`, { type: 'image/webp' }),
                    p.ocr_text,
                  );
                  rotated++;
                }
              }
              bmp.close();
            }
          }
        }
        setBatchBusy({
          text: `Rotating ${i + 1}/${selectedList.length}...`,
          pct: Math.round(((i + 1) / selectedList.length) * 100),
        });
      }
      setSelectedIds(new Set());
      await onChanged();
      setToast(`Rotated ${rotated} photo(s) 90° clockwise!`);
    } finally {
      setBatchBusy(null);
    }
  };

  const runBatchAutoHdr = async () => {
    if (selectedList.length === 0) return;
    setBatchBusy({ text: `Applying Auto-HDR rescue to ${selectedList.length} photo(s)...`, pct: 8 });
    try {
      let enhanced = 0;
      for (let i = 0; i < selectedList.length; i++) {
        const p = selectedList[i];
        const raw = await fetchPhotoAsFile(p.url, p.id);
        if (raw) {
          const rescued = await applySmartHdrRescue(raw);
          await replaceAdminPhotoFile(slug, p.id, p.nodeId, rescued, p.ocr_text);
          enhanced++;
        }
        setBatchBusy({
          text: `Enhancing ${i + 1}/${selectedList.length}...`,
          pct: Math.round(((i + 1) / selectedList.length) * 100),
        });
      }
      setSelectedIds(new Set());
      await onChanged();
      setToast(`HDR-enhanced & re-indexed ${enhanced} photo(s)!`);
    } finally {
      setBatchBusy(null);
    }
  };

  const runBatchReOcr = async () => {
    if (selectedList.length === 0) return;
    setBatchBusy({ text: `Scanning door signs on ${selectedList.length} photo(s)...`, pct: 8 });
    try {
      let foundSigns = 0;
      for (let i = 0; i < selectedList.length; i++) {
        const p = selectedList[i];
        const raw = await fetchPhotoAsFile(p.url, p.id);
        if (raw) {
          const ocr = await extractSignboardTextFromImage(raw);
          if (ocr.tokens.length > 0) {
            await updateAdminPhoto(p.id, { ocr_text: ocr.tokens.join(' ') });
            foundSigns++;
          }
        }
        setBatchBusy({
          text: `Scanning OCR ${i + 1}/${selectedList.length}...`,
          pct: Math.round(((i + 1) / selectedList.length) * 100),
        });
      }
      setSelectedIds(new Set());
      await onChanged();
      setToast(`OCR scan complete — updated doorplate text on ${foundSigns} photo(s)!`);
    } finally {
      setBatchBusy(null);
    }
  };

  if (!open) return null;

  const duplicateCount = findings.filter((f) => f.reason === 'duplicate').length;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/85 backdrop-blur-md p-0 sm:p-4">
      <div className="relative w-full max-w-6xl max-h-[94dvh] flex flex-col rounded-t-3xl sm:rounded-3xl border border-amber-500/30 bg-slate-900 text-white shadow-2xl overflow-hidden safe-bottom-bar">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-6 py-3.5 border-b border-white/10 bg-gradient-to-r from-amber-500/15 via-indigo-500/10 to-transparent">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-500/20 border border-amber-400/30 flex items-center justify-center text-amber-300">
              <Grid className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display text-lg font-bold text-white">
                Bulk Gallery Manager &amp; 1-Click Duplicate Cleaner
              </h2>
              <p className="text-xs text-slate-300">
                Contact-sheet view of all {allPhotos.length} venue photos — Shift+Click multi-select,
                batch HDR/Rotate/Move, or clean burst duplicates!
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={Boolean(batchBusy)}
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Filter & Dedup Toolbar */}
        <div className="px-5 py-3 border-b border-white/10 bg-slate-950/50 flex flex-wrap items-center justify-between gap-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
            <div className="relative flex-1 max-w-xs">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by room or OCR sign..."
                className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-900 border border-white/10 text-white"
              />
            </div>

            <select
              value={String(levelFilter)}
              onChange={(e) =>
                setLevelFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))
              }
              className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-white/10 text-white"
            >
              <option value="all">All Floors</option>
              {levels.map((lvl) => (
                <option key={lvl} value={lvl}>
                  {formatLevel(lvl)}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setOnlyFlagged((v) => !v)}
              className={`px-3 py-1.5 rounded-xl font-semibold border transition ${
                onlyFlagged
                  ? 'bg-amber-500/25 border-amber-400 text-amber-200'
                  : 'bg-white/5 border-white/10 text-slate-300 hover:text-white'
              }`}
            >
              Flagged Issues ({findings.length})
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={selectAllDuplicates}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 font-semibold"
            >
              <Sparkles className="w-3.5 h-3.5" />
              1-Click Select Burst Duplicates ({duplicateCount})
            </button>

            <button
              type="button"
              onClick={() =>
                setSelectedIds(
                  selectedIds.size === visiblePhotos.length
                    ? new Set()
                    : new Set(visiblePhotos.map((p) => p.id)),
                )
              }
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200"
            >
              {selectedIds.size === visiblePhotos.length && visiblePhotos.length > 0 ? (
                <>
                  <Square className="w-3.5 h-3.5" />
                  Deselect All
                </>
              ) : (
                <>
                  <CheckSquare className="w-3.5 h-3.5" />
                  Select Visible ({visiblePhotos.length})
                </>
              )}
            </button>
          </div>
        </div>

        {/* Batch Progress or Toast */}
        {batchBusy && (
          <div className="mx-5 mt-3 p-3 rounded-2xl bg-indigo-500/15 border border-indigo-400/30 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-indigo-200">
              <span className="flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                {batchBusy.text}
              </span>
              <span>{batchBusy.pct}%</span>
            </div>
            <div className="h-1.5 rounded-full bg-slate-950 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-indigo-400 to-cyan-400"
                style={{ width: `${batchBusy.pct}%` }}
              />
            </div>
          </div>
        )}

        {toast && !batchBusy && (
          <div className="mx-5 mt-3 p-2.5 rounded-xl bg-emerald-500/15 border border-emerald-400/30 text-xs text-emerald-200 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />
            <span>{toast}</span>
          </div>
        )}

        {/* Contact-Sheet Grid */}
        <div className="flex-1 overflow-y-auto p-5">
          {visiblePhotos.length === 0 ? (
            <div className="py-16 text-center text-sm text-slate-400">
              No photos match the current filter.
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
              {visiblePhotos.map((p, idx) => {
                const isSelected = selectedIds.has(p.id);
                const finding = findingByPhotoId.get(p.id);
                return (
                  <div
                    key={p.id}
                    onClick={(e) => handleTileSelect(p.id, idx, e.shiftKey)}
                    className={`group relative rounded-2xl overflow-hidden border cursor-pointer transition select-none ${
                      isSelected
                        ? 'border-cyan-400 ring-2 ring-cyan-400/50 bg-cyan-500/10'
                        : finding
                          ? 'border-amber-400/50 bg-amber-500/[0.06]'
                          : 'border-white/10 bg-white/[0.02] hover:border-white/25'
                    }`}
                  >
                    <div className="relative aspect-[4/3] bg-slate-950">
                      <img
                        src={mediaUrl(p.thumbnail_url || p.url)}
                        alt={p.roomName}
                        loading="lazy"
                        className="w-full h-full object-cover"
                      />

                      {/* Checkbox Badge */}
                      <div
                        className={`absolute top-2 left-2 w-5 h-5 rounded-md flex items-center justify-center text-[11px] font-bold border ${
                          isSelected
                            ? 'bg-cyan-400 border-cyan-300 text-slate-950'
                            : 'bg-slate-950/70 border-white/30 text-transparent group-hover:text-white/50'
                        }`}
                      >
                        ✓
                      </div>

                      {/* Studio Edit Shortcut */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onEditPhotoInStudio({
                            photoId: p.id,
                            nodeId: p.nodeId,
                            roomName: p.roomName,
                            photoUrl: p.url,
                            ocrText: p.ocr_text,
                          });
                        }}
                        title="Open in Photo Studio Editor (Blur / Straighten / Sign OCR)"
                        className="absolute top-2 right-2 p-1.5 rounded-lg bg-slate-950/80 hover:bg-violet-500 text-white border border-white/15 transition"
                      >
                        <Sliders className="w-3.5 h-3.5" />
                      </button>

                      {p.heading_deg != null && (
                        <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-slate-950/80 text-[10px] text-cyan-200 flex items-center gap-0.5">
                          <Compass className="w-2.5 h-2.5" />
                          {p.heading_deg}°
                        </span>
                      )}
                    </div>

                    <div className="p-2.5 space-y-1">
                      <div className="text-xs font-bold text-white truncate">
                        [L{p.level}] {p.roomName}
                      </div>
                      {p.ocr_text ? (
                        <div className="text-[10px] text-cyan-300 truncate">
                          OCR: {p.ocr_text}
                        </div>
                      ) : (
                        <div className="text-[10px] text-slate-500">No sign text</div>
                      )}
                      {finding && (
                        <div className="text-[10px] font-semibold text-amber-300 flex items-center gap-1 truncate">
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          <span className="truncate">{finding.detail}</span>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Sticky Multi-Select Batch Action Bar */}
        <div className="px-4 sm:px-5 py-3 border-t border-white/10 bg-slate-950/90 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="text-xs font-semibold text-slate-200">
            {selectedIds.size > 0 ? (
              <span className="text-cyan-300">
                {selectedIds.size} photo{selectedIds.size === 1 ? '' : 's'} selected (Shift+Click
                for range)
              </span>
            ) : (
              <span className="text-slate-400">
                Click tiles to select, or tap Sliders icon on any photo to open Studio Editor.
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <div className="flex items-center gap-1 w-full sm:w-auto">
              <select
                value={moveTargetNodeId}
                onChange={(e) => setMoveTargetNodeId(e.target.value)}
                disabled={selectedIds.size === 0 || Boolean(batchBusy)}
                className="flex-1 sm:flex-none sm:max-w-[165px] min-h-[40px] px-2.5 py-1.5 rounded-xl bg-slate-900 border border-white/15 text-xs text-white disabled:opacity-40"
              >
                <option value="">Move to room...</option>
                {rooms.map((r) => (
                  <option key={r.node_id} value={r.node_id}>
                    [L{r.level}] {r.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={selectedIds.size === 0 || !moveTargetNodeId || Boolean(batchBusy)}
                onClick={() => void runBatchMove()}
                className="min-h-[40px] px-3 py-1.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 disabled:opacity-35 text-xs font-bold text-white"
              >
                Move
              </button>
            </div>

            <button
              type="button"
              disabled={selectedIds.size === 0 || Boolean(batchBusy)}
              onClick={() => void runBatchRotate()}
              className="min-h-[40px] inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-35 text-xs font-semibold text-white"
            >
              <RotateCw className="w-3.5 h-3.5" />
              Rotate 90°
            </button>

            <button
              type="button"
              disabled={selectedIds.size === 0 || Boolean(batchBusy)}
              onClick={() => void runBatchAutoHdr()}
              className="min-h-[40px] inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/30 disabled:opacity-35 text-xs font-semibold text-amber-200"
            >
              <SunMedium className="w-3.5 h-3.5" />
              Auto-HDR
            </button>

            <button
              type="button"
              disabled={selectedIds.size === 0 || Boolean(batchBusy)}
              onClick={() => void runBatchReOcr()}
              className="min-h-[40px] inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/30 disabled:opacity-35 text-xs font-semibold text-cyan-200"
            >
              <ScanText className="w-3.5 h-3.5" />
              Re-Scan OCR
            </button>

            <button
              type="button"
              disabled={selectedIds.size === 0 || Boolean(batchBusy)}
              onClick={() => void runBatchDelete()}
              className="min-h-[40px] inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl bg-rose-500 hover:bg-rose-400 disabled:opacity-35 text-xs font-bold text-white"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete ({selectedIds.size})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// TOOL #6: INSTANT "AI MATCH SANDBOX" INSIDE ADMIN PHOTOS
// ============================================================================

export interface AdminAiMatchSandboxModalProps {
  open: boolean;
  onClose: () => void;
  slug: string;
  venueName: string;
  rooms: DatasetNode[];
  onAddedTrainingPhoto: () => Promise<void>;
}

export function AdminAiMatchSandboxModal({
  open,
  onClose,
  slug,
  venueName,
  rooms,
  onAddedTrainingPhoto,
}: AdminAiMatchSandboxModalProps) {
  const [floorHint, setFloorHint] = useState<number | 'all'>('all');
  const [testFile, setTestFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<LocalizeResult | null>(null);
  const [quality, setQuality] = useState<ImageQualityReport | null>(null);
  const [addingToNodeId, setAddingToNodeId] = useState<string | null>(null);
  const [manualTrainNodeId, setManualTrainNodeId] = useState<string>('');
  const [toast, setToast] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  const levels = useMemo(
    () => Array.from(new Set(rooms.map((r) => r.level))).sort((a, b) => a - b),
    [rooms],
  );

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const runLocalizationTest = async (file: File, lvl: number | 'all' = floorHint) => {
    setTesting(true);
    setToast(null);
    try {
      const [loc, qRep] = await Promise.all([
        localizePhoto(slug, file, lvl === 'all' ? null : lvl),
        analyzeImageQualityGate(file),
      ]);
      setResult(loc);
      setQuality(qRep);
    } finally {
      setTesting(false);
    }
  };

  const handleSelectFile = (file: File | undefined) => {
    if (!file) return;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setTestFile(file);
    setPreviewUrl(URL.createObjectURL(file));
    void runLocalizationTest(file, floorHint);
  };

  const handleReinforceRoom = async (nodeId: string, roomLabel: string) => {
    if (!testFile) return;
    setAddingToNodeId(nodeId);
    try {
      await uploadAdminPhotos(slug, nodeId, [testFile], null, true);
      await onAddedTrainingPhoto();
      setToast(
        `Added test photo as a new training angle for "${roomLabel}" — re-scoring live AI confidence!`,
      );
      await runLocalizationTest(testFile, floorHint);
    } finally {
      setAddingToNodeId(null);
    }
  };

  if (!open) return null;

  const top1 = result?.candidates?.[0];
  const top2 = result?.candidates?.[1];
  const lookalikeCollision =
    top1 && top2 && top1.node_id !== top2.node_id && Math.abs(top1.score - top2.score) < 0.08;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/85 backdrop-blur-md p-0 sm:p-4">
      <div className="relative w-full max-w-5xl max-h-[94dvh] flex flex-col rounded-t-3xl sm:rounded-3xl border border-fuchsia-500/30 bg-slate-900 text-white shadow-2xl overflow-hidden safe-bottom-bar">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-6 py-3.5 border-b border-white/10 bg-gradient-to-r from-fuchsia-500/15 via-indigo-500/10 to-cyan-500/10">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-fuchsia-500/20 border border-fuchsia-400/30 flex items-center justify-center text-fuchsia-300">
              <FlaskConical className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display text-lg font-bold text-white">
                AI Snap-to-Locate Match Sandbox — {venueName}
              </h2>
              <p className="text-xs text-slate-300">
                Drop any test corridor photo to inspect Top-5 AI candidate scores, OCR sign boosts
                &amp; 1-tap reinforce weak rooms!
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              handleSelectFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              handleSelectFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />

          {/* Top Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-2xl bg-white/[0.03] border border-white/10 text-xs">
            <div className="flex items-center gap-2">
              <span className="text-slate-300 font-medium">Simulated Visitor Floor Filter:</span>
              <select
                value={String(floorHint)}
                onChange={(e) => {
                  const next = e.target.value === 'all' ? 'all' : Number(e.target.value);
                  setFloorHint(next);
                  if (testFile) void runLocalizationTest(testFile, next);
                }}
                className="px-3 py-1.5 rounded-xl bg-slate-950 border border-white/10 text-white"
              >
                <option value="all">Blind Multi-Floor Test (All Floors)</option>
                {levels.map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {formatLevel(lvl)} Only
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-fuchsia-500 hover:bg-fuchsia-400 text-slate-950 font-bold shadow-lg shadow-fuchsia-500/20"
              >
                <Upload className="w-4 h-4" />
                Upload Test Photo
              </button>
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white font-semibold"
              >
                <Camera className="w-4 h-4 text-cyan-300" />
                Snap Test Frame
              </button>
            </div>
          </div>

          {toast && (
            <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-400/30 text-xs text-emerald-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />
              <span>{toast}</span>
            </div>
          )}

          {!testFile && (
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                handleSelectFile(e.dataTransfer.files?.[0]);
              }}
              onClick={() => fileInputRef.current?.click()}
              className="cursor-pointer rounded-2xl border-2 border-dashed border-white/15 hover:border-fuchsia-400/50 bg-white/[0.02] p-10 text-center transition"
            >
              <FlaskConical className="w-9 h-9 text-fuchsia-300 mx-auto mb-2" />
              <div className="text-sm font-semibold text-white">
                Drop a test hallway or doorway photo here to simulate Visitor &ldquo;Where Am
                I?&rdquo; Vision
              </div>
              <p className="text-xs text-slate-400 mt-1 max-w-lg mx-auto">
                Instantly see which rooms match, whether doorplate OCR fired, and reinforce any
                low-confidence angle in 1 click without leaving Admin Studio.
              </p>
            </div>
          )}

          {testFile && (
            <div className="grid lg:grid-cols-[340px_1fr] gap-4">
              {/* Left: Query Photo + OCR Boxes + Quality Diagnostics */}
              <div className="space-y-3">
                <div className="relative rounded-2xl overflow-hidden bg-slate-950 border border-white/15">
                  {previewUrl && (
                    <img
                      src={previewUrl}
                      alt="Query test"
                      className="w-full max-h-64 object-contain mx-auto"
                    />
                  )}
                  {result?.ocr_boxes?.map((b, idx) => (
                    <div
                      key={idx}
                      style={{
                        left: `${b.x * 100}%`,
                        top: `${b.y * 100}%`,
                        width: `${b.w * 100}%`,
                        height: `${b.h * 100}%`,
                      }}
                      className="absolute border-2 border-cyan-400 bg-cyan-400/15 pointer-events-none"
                    >
                      <span className="absolute -top-5 left-0 px-1.5 py-0.5 rounded bg-cyan-400 text-slate-950 text-[10px] font-bold">
                        {b.text}
                      </span>
                    </div>
                  ))}
                </div>

                {quality && (
                  <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/10 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between font-semibold">
                      <span className="text-slate-300">Image Quality Gate</span>
                      <span className={quality.passed ? 'text-emerald-300' : 'text-amber-300'}>
                        {quality.score}/100 ({quality.passed ? 'Crisp' : 'Needs Rescue'})
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5 text-[11px] text-slate-400">
                      <div className="p-1.5 rounded-lg bg-slate-950">
                        Sharpness: <strong className="text-white">{quality.sharpness}</strong>
                      </div>
                      <div className="p-1.5 rounded-lg bg-slate-950">
                        Lum: <strong className="text-white">{quality.brightness}</strong>
                      </div>
                      <div className="p-1.5 rounded-lg bg-slate-950">
                        Glare: <strong className="text-white">{quality.glarePct}%</strong>
                      </div>
                    </div>
                    {quality.issue && (
                      <div className="text-[11px] text-amber-300">{quality.issue}</div>
                    )}
                  </div>
                )}

                {result && (
                  <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2 text-xs">
                    <div className="text-slate-400 font-semibold">Detected Signboard OCR</div>
                    {result.ocr_text.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {result.ocr_text.map((tok, i) => (
                          <span
                            key={i}
                            className="px-2 py-0.5 rounded-md bg-cyan-500/20 border border-cyan-400/30 text-cyan-200 font-mono text-[11px]"
                          >
                            {tok}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <div className="text-[11px] text-slate-500">
                        No door numbers read — matching purely on 48-dim visual architecture &amp;
                        color histogram.
                      </div>
                    )}

                    {/* Assign to Any Arbitrary Room */}
                    <div className="pt-2 border-t border-white/10 space-y-1.5">
                      <div className="text-[11px] text-slate-400">
                        True room not in Top 5? Add directly:
                      </div>
                      <div className="flex gap-1.5">
                        <select
                          value={manualTrainNodeId}
                          onChange={(e) => setManualTrainNodeId(e.target.value)}
                          className="flex-1 min-w-0 px-2 py-1.5 rounded-xl bg-slate-950 border border-white/15 text-xs text-white"
                        >
                          <option value="">Choose room...</option>
                          {rooms.map((r) => (
                            <option key={r.node_id} value={r.node_id}>
                              [L{r.level}] {r.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={!manualTrainNodeId || Boolean(addingToNodeId)}
                          onClick={() => {
                            const rm = rooms.find((r) => r.node_id === manualTrainNodeId);
                            if (rm) void handleReinforceRoom(rm.node_id, rm.name);
                          }}
                          className="px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-35 text-slate-950 font-bold"
                        >
                          + Train
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Right: Top-5 Candidates & Lookalike Diagnostics */}
              <div className="space-y-3">
                {testing ? (
                  <div className="h-64 rounded-2xl bg-white/[0.02] border border-white/10 flex flex-col items-center justify-center gap-2 text-fuchsia-300">
                    <Loader2 className="w-7 h-7 animate-spin" />
                    <span className="text-xs font-medium">
                      Running visual descriptor + OCR fusion across {rooms.length} rooms...
                    </span>
                  </div>
                ) : result ? (
                  <>
                    {/* Verdict Banner */}
                    <div
                      className={`p-3.5 rounded-2xl border flex flex-wrap items-center justify-between gap-2 ${
                        result.status === 'confident'
                          ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-200'
                          : result.status === 'uncertain'
                            ? 'bg-amber-500/15 border-amber-400/35 text-amber-200'
                            : 'bg-rose-500/15 border-rose-400/35 text-rose-200'
                      }`}
                    >
                      <div>
                        <div className="text-xs font-bold uppercase tracking-wider">
                          Verdict: {result.status.replace('_', ' ')} (
                          {Math.round(result.confidence * 100)}% Confidence)
                        </div>
                        <div className="text-xs opacity-90 mt-0.5">
                          {result.best
                            ? `Top prediction: ${result.best.name} (${formatLevel(result.best.level)})`
                            : 'No reference photos matched — upload photos to rooms first.'}
                        </div>
                      </div>
                      <span className="text-[11px] font-mono opacity-80">
                        Engine: {result.engine.embedder}
                      </span>
                    </div>

                    {lookalikeCollision && top1 && top2 && (
                      <div className="p-3 rounded-2xl bg-amber-500/15 border border-amber-400/35 text-xs text-amber-200 flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                        <span>
                          <strong>Lookalike Hallway Detected:</strong>{' '}
                          <span className="text-white font-semibold">{top1.name}</span> (
                          {Math.round(top1.score * 100)}%) and{' '}
                          <span className="text-white font-semibold">{top2.name}</span> (
                          {Math.round(top2.score * 100)}%) score within 8%. Tap{' '}
                          <strong>+ Add as Training Angle</strong> on the true room below to
                          disambiguate them!
                        </span>
                      </div>
                    )}

                    {/* Candidate List */}
                    <div className="space-y-2.5">
                      {result.candidates.slice(0, 5).map((cand, idx) => {
                        const pct = Math.max(1, Math.min(100, Math.round(cand.score * 100)));
                        const isAdding = addingToNodeId === cand.node_id;
                        return (
                          <div
                            key={cand.node_id}
                            className={`p-3 rounded-2xl border flex flex-wrap items-center gap-3 ${
                              idx === 0
                                ? 'bg-indigo-500/15 border-indigo-400/40'
                                : 'bg-white/[0.03] border-white/10'
                            }`}
                          >
                            <div className="w-7 h-7 rounded-xl bg-slate-950 border border-white/15 flex items-center justify-center font-mono text-xs font-bold text-cyan-300 shrink-0">
                              #{idx + 1}
                            </div>

                            {cand.matched_photo_url ? (
                              <img
                                src={mediaUrl(cand.matched_photo_url)}
                                alt={cand.name}
                                className="w-14 h-14 rounded-xl object-cover border border-white/15 shrink-0"
                              />
                            ) : (
                              <div className="w-14 h-14 rounded-xl bg-slate-800 shrink-0" />
                            )}

                            <div className="flex-1 min-w-[180px] space-y-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-sm font-bold text-white">
                                  {cand.name}{' '}
                                  <span className="text-xs font-normal text-slate-400">
                                    • {formatLevel(cand.level)}
                                  </span>
                                </span>
                                <span className="font-mono text-xs font-bold text-cyan-300">
                                  {pct}%
                                </span>
                              </div>
                              <div className="h-1.5 rounded-full bg-slate-950 overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${
                                    idx === 0
                                      ? 'bg-gradient-to-r from-emerald-400 to-cyan-400'
                                      : 'bg-indigo-400/70'
                                  }`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                                <span>Visual: {Math.round(cand.visual * 100)}%</span>
                                <span>•</span>
                                <span>Sign OCR: {Math.round(cand.text * 100)}%</span>
                                {cand.reason && (
                                  <>
                                    <span>•</span>
                                    <span className="text-slate-300 truncate">{cand.reason}</span>
                                  </>
                                )}
                              </div>
                            </div>

                            <button
                              type="button"
                              disabled={Boolean(addingToNodeId)}
                              onClick={() => void handleReinforceRoom(cand.node_id, cand.name)}
                              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-xs font-bold text-emerald-200 shrink-0"
                            >
                              {isAdding ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <PlusCircle className="w-3.5 h-3.5" />
                              )}
                              + Add as Training Angle
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </>
                ) : null}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
