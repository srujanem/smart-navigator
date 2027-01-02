import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Camera,
  CheckCircle2,
  Copy,
  Crosshair,
  Info,
  KeyRound,
  Layers,
  Loader2,
  ScanText,
  ShieldCheck,
  Sparkles,
  Upload,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import {
  computeRenumberedRoomName,
  copyAdminFloor,
  detectBlueprintRoomLabels,
  mediaUrl,
  type BlueprintDetectedLabel,
  type CopyFloorResult,
  type FloorRenumberMode,
} from '../lib/api';
import {
  analyzeBlueprintWithGeminiAi,
  getStoredGeminiApiKey,
  saveStoredGeminiApiKey,
} from '../lib/geminiBlueprintReader';
import { formatLevel } from '../lib/locationStore';
import type { MapHealthIssue, MapHealthReport } from '../lib/mapHealthCheck';
import type { Building, Floor, GEdge, GNode } from '../lib/types';

const SCANNER_NODE_KINDS = [
  { value: 'room', label: 'Room / Lab' },
  { value: 'corridor', label: 'Corridor' },
  { value: 'lift', label: 'Lift' },
  { value: 'stairs', label: 'Stairs' },
  { value: 'washroom', label: 'Washroom' },
  { value: 'entrance', label: 'Entrance' },
  { value: 'exit', label: 'Exit' },
  { value: 'reception', label: 'Reception' },
  { value: 'pharmacy', label: 'Pharmacy' },
  { value: 'cafeteria', label: 'Cafeteria' },
  { value: 'emergency', label: 'Emergency' },
];

// ============================================================================
// 1. FLOORPLAN AUTO-ROOM OCR SCANNER MODAL
// ============================================================================

interface EditableDetectedLabel extends BlueprintDetectedLabel {
  selected: boolean;
  duplicateReason: string | null;
}

interface BlueprintOcrScannerModalProps {
  open: boolean;
  onClose: () => void;
  building: Building | null;
  floor: Floor | null;
  existingFloorNodes: GNode[];
  onUploadBlueprintFile: (file: File) => Promise<{ url: string; building?: Building } | null>;
  onCommitPins: (
    pins: {
      name: string;
      kind: string;
      category: string;
      is_place: boolean;
      x: number;
      y: number;
      raw_text: string;
    }[],
    autoConnect: boolean,
  ) => Promise<void>;
}

export const BlueprintOcrScannerModal: React.FC<BlueprintOcrScannerModalProps> = ({
  open,
  onClose,
  building,
  floor,
  existingFloorNodes,
  onUploadBlueprintFile,
  onCommitPins,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const lastScannedUrlRef = useRef<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [engineUsed, setEngineUsed] = useState('');
  const [scanError, setScanError] = useState<string | null>(null);
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const [items, setItems] = useState<EditableDetectedLabel[]>([]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [autoConnect, setAutoConnect] = useState(true);
  const [rawSourceRef, setRawSourceRef] = useState<File | string | null>(null);
  const [geminiKey, setGeminiKey] = useState<string>(() => getStoredGeminiApiKey());
  const [showKeyBox, setShowKeyBox] = useState<boolean>(false);

  const annotateDuplicates = (labels: BlueprintDetectedLabel[]): EditableDetectedLabel[] => {
    const existingNames = new Set(existingFloorNodes.map((n) => n.name.trim().toLowerCase()));
    return labels.map((lbl) => {
      let duplicateReason: string | null = null;
      if (existingNames.has(lbl.name.trim().toLowerCase())) {
        duplicateReason = 'Same name already exists';
      } else {
        const nearby = existingFloorNodes.find(
          (n) => Math.hypot(n.x - lbl.x, n.y - lbl.y) < 3.2,
        );
        if (nearby) {
          duplicateReason = `Near existing "${nearby.name}"`;
        }
      }
      return {
        ...lbl,
        selected: !duplicateReason,
        duplicateReason,
      };
    });
  };

  const runScanOnSource = async (
    src: File | string,
    displayUrl: string,
    buildingOverride?: Building,
  ) => {
    const targetBldg = buildingOverride ?? building;
    if (!targetBldg) return;
    lastScannedUrlRef.current = displayUrl;
    setRawSourceRef(src);
    setScanning(true);
    setScanError(null);
    setPreviewSrc(displayUrl);
    try {
      const savedKey = getStoredGeminiApiKey();
      const result = savedKey
        ? await analyzeBlueprintWithGeminiAi(src, targetBldg, floor?.blueprint_transform, savedKey).catch(
            () => detectBlueprintRoomLabels(src, targetBldg, floor?.blueprint_transform),
          )
        : await detectBlueprintRoomLabels(src, targetBldg, floor?.blueprint_transform);
      setEngineUsed(result.engine);
      setItems(annotateDuplicates(result.labels));
      if (result.labels.length === 0) {
        setScanError(
          'No clear room labels were detected on this image. Make sure the blueprint text is crisp and high-contrast, or try uploading a sharper PNG/JPG.',
        );
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : 'Floorplan OCR scan failed.');
      setItems([]);
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    if (!open) {
      lastScannedUrlRef.current = null;
      return;
    }
    const bpUrl = floor?.blueprint_url ? mediaUrl(floor.blueprint_url) : null;
    if (bpUrl && bpUrl === lastScannedUrlRef.current) return;
    setItems([]);
    setScanError(null);
    setEngineUsed('');
    setPreviewSrc(bpUrl);
    if (bpUrl && building) {
      void runScanOnSource(bpUrl, bpUrl);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, floor?.id, floor?.blueprint_url]);

  if (!open || !building) return null;

  const selectedItems = items.filter((i) => i.selected && i.name.trim().length > 0);
  const newOnlyCount = items.filter((i) => !i.duplicateReason).length;

  const handlePickFile = async (file: File | undefined) => {
    if (!file) return;
    setScanning(true);
    setScanError(null);
    try {
      const uploaded = await onUploadBlueprintFile(file);
      const localUrl = uploaded?.url ? mediaUrl(uploaded.url) : URL.createObjectURL(file);
      await runScanOnSource(file, localUrl || '', uploaded?.building);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : 'Could not upload floorplan.');
      setScanning(false);
    }
  };

  const handleCommit = async () => {
    if (selectedItems.length === 0) return;
    setCommitting(true);
    try {
      await onCommitPins(
        selectedItems.map((i) => ({
          name: i.name.trim(),
          kind: i.kind,
          category: i.category,
          is_place: i.kind === 'corridor' ? false : i.is_place,
          x: i.x,
          y: i.y,
          raw_text: i.raw_text,
        })),
        autoConnect,
      );
      onClose();
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-2 sm:p-4 backdrop-blur-sm">
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl ring-1 ring-slate-200">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-gradient-to-r from-slate-950 via-indigo-950 to-slate-900 px-4 py-3.5 text-white">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-cyan-500/20 text-cyan-300 ring-1 ring-cyan-400/40">
              <ScanText className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-extrabold truncate">
                Read Rooms Off Floorplan (AI OCR Scanner)
              </h2>
              <p className="text-[11px] text-slate-300 truncate">
                {building.name} · {floor ? formatLevel(floor.level, floor.name) : 'Active Floor'}
                {engineUsed ? ` · Engine: ${engineUsed}` : ''}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                void handlePickFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={scanning || committing}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3 py-1.5 text-xs font-bold text-white ring-1 ring-white/20 hover:bg-white/20"
            >
              <Upload className="h-3.5 w-3.5 text-cyan-300" />
              <span className="hidden sm:inline">
                {previewSrc ? 'Upload Another Plan' : 'Upload Floorplan'}
              </span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl bg-white/10 p-2 text-slate-300 hover:bg-white/20 hover:text-white"
              aria-label="Close floorplan scanner"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="grid flex-1 grid-cols-1 lg:grid-cols-12 gap-0 overflow-hidden">
          {/* Left: Floorplan Preview with Numbered Detection Pins */}
          <div className="lg:col-span-7 flex flex-col bg-slate-100 border-b lg:border-b-0 lg:border-r border-slate-200 overflow-hidden min-h-[240px]">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-slate-200/70 text-[11px] font-bold text-slate-700">
              <span>Click any marker on the floor plan to toggle it on/off</span>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowKeyBox((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-extrabold ring-1 transition ${
                    geminiKey.trim()
                      ? 'bg-emerald-50 text-emerald-800 ring-emerald-300'
                      : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50'
                  }`}
                  title="Configure optional Gemini AI key for reading complex blueprints & hand sketches"
                >
                  <KeyRound className="h-3 w-3" />
                  <span>{geminiKey.trim() ? 'Gemini AI Key ✓' : 'Set Gemini AI Key'}</span>
                </button>
                {previewSrc && (
                  <button
                    type="button"
                    disabled={scanning}
                    onClick={async () => {
                      const src = rawSourceRef ?? previewSrc;
                      if (!geminiKey.trim()) {
                        setShowKeyBox(true);
                        return;
                      }
                      setScanning(true);
                      setScanError(null);
                      try {
                        saveStoredGeminiApiKey(geminiKey);
                        const res = await analyzeBlueprintWithGeminiAi(
                          src,
                          building,
                          floor?.blueprint_transform,
                          geminiKey,
                        );
                        setEngineUsed(res.engine);
                        setItems(annotateDuplicates(res.labels));
                        if (res.labels.length === 0) {
                          setScanError('Gemini AI did not detect room names on this image.');
                        }
                      } catch (err) {
                        setScanError(
                          err instanceof Error ? err.message : 'Gemini AI floor plan read failed.',
                        );
                      } finally {
                        setScanning(false);
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-gradient-to-r from-indigo-600 to-cyan-600 px-2.5 py-1 text-[11px] font-extrabold text-white shadow-sm hover:brightness-105 disabled:opacity-50"
                  >
                    <Sparkles className="h-3 w-3" /> AI Read Plan
                  </button>
                )}
                {previewSrc && (
                  <button
                    type="button"
                    disabled={scanning}
                    onClick={() => void runScanOnSource(rawSourceRef ?? previewSrc, previewSrc)}
                    className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11px] font-extrabold text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-50"
                  >
                    Re-Scan
                  </button>
                )}
              </div>
            </div>
            {showKeyBox && (
              <div className="bg-indigo-950 px-3.5 py-2.5 text-white text-xs flex flex-wrap items-center justify-between gap-2">
                <div className="flex-1 min-w-[200px]">
                  <div className="font-extrabold text-cyan-300">
                    Optional Gemini AI Floor-Plan Reader (Reads Blueprints &amp; Hand Sketches)
                  </div>
                  <div className="text-[11px] text-slate-300">
                    Paste a free key from{' '}
                    <a
                      href="https://aistudio.google.com/app/apikey"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline text-cyan-200"
                    >
                      Google AI Studio
                    </a>{' '}
                    (saved only on your browser).
                  </div>
                </div>
                <div className="flex items-center gap-1.5 w-full sm:w-auto">
                  <input
                    type="password"
                    value={geminiKey}
                    onChange={(e) => setGeminiKey(e.target.value)}
                    placeholder="AIza..."
                    className="min-h-[34px] flex-1 sm:w-52 rounded-lg bg-white/10 px-2.5 py-1 text-xs font-mono text-white ring-1 ring-white/25 focus:outline-none focus:ring-cyan-400"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      saveStoredGeminiApiKey(geminiKey);
                      setShowKeyBox(false);
                      if (previewSrc) {
                        void runScanOnSource(rawSourceRef ?? previewSrc, previewSrc);
                      }
                    }}
                    className="min-h-[34px] rounded-lg bg-emerald-400 px-3 py-1 text-xs font-black text-slate-950 hover:bg-emerald-300"
                  >
                    Save &amp; Scan
                  </button>
                </div>
              </div>
            )}
            <div className="relative flex-1 flex items-center justify-center p-3 overflow-auto">
              {!previewSrc ? (
                <div className="text-center max-w-sm space-y-3 p-6">
                  <ScanText className="h-10 w-10 text-indigo-500 mx-auto" />
                  <div className="text-sm font-extrabold text-slate-900">
                    Upload a Floorplan Image to Auto-Detect Rooms
                  </div>
                  <p className="text-xs text-slate-500">
                    Upload a PNG or JPG architectural blueprint or campus map. AI OCR will locate
                    every room number, lab, lift, staircase, and washroom automatically.
                  </p>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="btn-primary text-xs px-4 py-2.5"
                  >
                    <Upload className="h-4 w-4" /> Choose Floorplan Image
                  </button>
                </div>
              ) : (
                <div className="relative inline-block max-w-full">
                  <img
                    src={previewSrc}
                    alt="Floorplan OCR preview"
                    className="max-h-[52vh] w-auto rounded-xl shadow-md ring-1 ring-slate-300 select-none block"
                  />
                  {scanning && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center rounded-xl bg-slate-950/65 text-white backdrop-blur-[2px]">
                      <Loader2 className="h-8 w-8 animate-spin text-cyan-400" />
                      <div className="mt-2 text-xs font-extrabold">
                        Scanning blueprint labels (4-tile high-res OCR)...
                      </div>
                    </div>
                  )}
                  {!scanning &&
                    items.map((item, idx) => {
                      const isHover = hoveredId === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onMouseEnter={() => setHoveredId(item.id)}
                          onMouseLeave={() => setHoveredId(null)}
                          onClick={() =>
                            setItems((prev) =>
                              prev.map((p) =>
                                p.id === item.id ? { ...p, selected: !p.selected } : p,
                              ),
                            )
                          }
                          style={{
                            left: `${item.nx * 100}%`,
                            top: `${item.ny * 100}%`,
                          }}
                          className={`absolute -translate-x-1/2 -translate-y-1/2 flex items-center justify-center rounded-full text-[10px] font-black shadow-md transition-transform ${
                            isHover ? 'scale-125 z-20' : 'z-10'
                          } ${
                            item.selected
                              ? 'h-6 min-w-[24px] px-1.5 bg-indigo-600 text-white ring-2 ring-white'
                              : 'h-5 min-w-[20px] px-1 bg-slate-400/80 text-white ring-1 ring-white/80 line-through'
                          }`}
                          title={`${item.name} (${Math.round(item.confidence * 100)}% conf) → (${item.x}m, ${item.y}m)`}
                        >
                          {idx + 1}
                        </button>
                      );
                    })}
                </div>
              )}
            </div>
          </div>

          {/* Right: Editable Detected Room List */}
          <div className="lg:col-span-5 flex flex-col overflow-hidden bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3.5 py-2.5 bg-slate-50">
              <div className="text-xs font-extrabold text-slate-900">
                Detected Labels ({items.length})
              </div>
              {items.length > 0 && (
                <div className="flex items-center gap-1.5 text-[11px] font-bold">
                  <button
                    type="button"
                    onClick={() =>
                      setItems((prev) => prev.map((p) => ({ ...p, selected: !p.duplicateReason })))
                    }
                    className="rounded-lg bg-indigo-50 px-2 py-1 text-indigo-700 hover:bg-indigo-100"
                  >
                    New Only ({newOnlyCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setItems((prev) => prev.map((p) => ({ ...p, selected: true })))}
                    className="rounded-lg bg-slate-200/70 px-2 py-1 text-slate-700 hover:bg-slate-200"
                  >
                    All
                  </button>
                  <button
                    type="button"
                    onClick={() => setItems((prev) => prev.map((p) => ({ ...p, selected: false })))}
                    className="rounded-lg bg-slate-200/70 px-2 py-1 text-slate-700 hover:bg-slate-200"
                  >
                    None
                  </button>
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2 max-h-[42vh] lg:max-h-[54vh]">
              {scanError && !scanning && (
                <div className="rounded-2xl bg-amber-50 p-3 text-xs font-semibold text-amber-900 ring-1 ring-amber-200">
                  {scanError}
                </div>
              )}
              {items.map((item, idx) => (
                <div
                  key={item.id}
                  onMouseEnter={() => setHoveredId(item.id)}
                  onMouseLeave={() => setHoveredId(null)}
                  className={`rounded-2xl p-2.5 ring-1 transition ${
                    hoveredId === item.id
                      ? 'bg-indigo-50/70 ring-indigo-400'
                      : item.selected
                        ? 'bg-white ring-slate-200'
                        : 'bg-slate-50/80 ring-slate-200/70 opacity-70'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={item.selected}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setItems((prev) =>
                          prev.map((p) => (p.id === item.id ? { ...p, selected: checked } : p)),
                        );
                      }}
                      className="h-4 w-4 rounded accent-indigo-600 shrink-0"
                    />
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-[10px] font-black text-white">
                      {idx + 1}
                    </span>
                    <input
                      type="text"
                      value={item.name}
                      onChange={(e) => {
                        const val = e.target.value;
                        setItems((prev) =>
                          prev.map((p) => (p.id === item.id ? { ...p, name: val } : p)),
                        );
                      }}
                      className="min-w-0 flex-1 rounded-lg bg-slate-50 px-2 py-1 text-xs font-bold text-slate-900 ring-1 ring-slate-200 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                    <select
                      value={item.kind}
                      onChange={(e) => {
                        const val = e.target.value;
                        setItems((prev) =>
                          prev.map((p) =>
                            p.id === item.id
                              ? { ...p, kind: val, is_place: val !== 'corridor' }
                              : p,
                          ),
                        );
                      }}
                      className="rounded-lg bg-slate-100 px-1.5 py-1 text-[11px] font-bold text-slate-700 ring-1 ring-slate-200"
                    >
                      {SCANNER_NODE_KINDS.map((k) => (
                        <option key={k.value} value={k.value}>
                          {k.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 pl-7 text-[10px] text-slate-500">
                    <span>
                      OCR &ldquo;{item.raw_text}&rdquo; ({Math.round(item.confidence * 100)}%) · ({item.x}m, {item.y}m)
                    </span>
                    {item.duplicateReason && (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 font-extrabold text-amber-800">
                        ⚠ {item.duplicateReason}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {/* Footer Commit Bar */}
            <div className="border-t border-slate-200 bg-slate-50 px-3.5 py-3 space-y-2.5">
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoConnect}
                  onChange={(e) => setAutoConnect(e.target.checked)}
                  className="h-4 w-4 rounded accent-emerald-600"
                />
                <span>Auto-Connect dropped rooms into walkable floor graph (MST)</span>
              </label>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-xl bg-white px-3.5 py-2 text-xs font-bold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={committing || scanning || selectedItems.length === 0}
                  onClick={() => void handleCommit()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 px-4 py-2 text-xs font-extrabold text-white shadow-sm hover:from-indigo-500 hover:to-cyan-500 disabled:opacity-50"
                >
                  {committing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  Drop {selectedItems.length} Pin{selectedItems.length === 1 ? '' : 's'} on Floorplan
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 2. COPY A FLOOR MODAL (SMART RENUMBERING + VERTICAL SHAFT LINKS)
// ============================================================================

interface CopyFloorModalProps {
  open: boolean;
  onClose: () => void;
  slug: string;
  buildings: Building[];
  nodes: GNode[];
  edges: GEdge[];
  defaultSourceBuildingId: string;
  defaultSourceFloorId: string;
  onCopied: (res: CopyFloorResult, targetBuildingId: string) => Promise<void>;
}

export const CopyFloorModal: React.FC<CopyFloorModalProps> = ({
  open,
  onClose,
  slug,
  buildings,
  nodes,
  edges,
  defaultSourceBuildingId,
  defaultSourceFloorId,
  onCopied,
}) => {
  const allFloors = useMemo(() => {
    const out: {
      buildingId: string;
      buildingName: string;
      floor: Floor;
    }[] = [];
    for (const b of buildings) {
      for (const f of [...b.floors].sort((a, c) => a.level - c.level)) {
        out.push({ buildingId: b.id, buildingName: b.name, floor: f });
      }
    }
    return out;
  }, [buildings]);

  const [sourceFloorId, setSourceFloorId] = useState(defaultSourceFloorId);
  const [targetMode, setTargetMode] = useState<'new' | 'existing'>('new');
  const [targetBuildingId, setTargetBuildingId] = useState(defaultSourceBuildingId);
  const [targetFloorId, setTargetFloorId] = useState('');
  const [targetLevel, setTargetLevel] = useState('1');
  const [targetFloorName, setTargetFloorName] = useState('');
  const [renumberMode, setRenumberMode] = useState<FloorRenumberMode>('auto_shift');
  const [numberOffset, setNumberOffset] = useState('100');
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [includeCorridors, setIncludeCorridors] = useState(true);
  const [copyEdges, setCopyEdges] = useState(true);
  const [linkVerticalShafts, setLinkVerticalShafts] = useState(true);
  const [copyBlueprint, setCopyBlueprint] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrMsg(null);
    const src =
      allFloors.find((f) => f.floor.id === defaultSourceFloorId) ?? allFloors[0] ?? null;
    if (!src) return;
    setSourceFloorId(src.floor.id);
    setTargetBuildingId(src.buildingId);
    const bldg = buildings.find((b) => b.id === src.buildingId) ?? buildings[0];
    const maxLvl = bldg ? Math.max(...bldg.floors.map((f) => f.level)) : 0;
    const nextLvl = maxLvl + 1;
    setTargetLevel(String(nextLvl));
    setTargetFloorName(
      nextLvl === 1
        ? 'First Floor'
        : nextLvl === 2
          ? 'Second Floor'
          : nextLvl === 3
            ? 'Third Floor'
            : `Floor ${nextLvl}`,
    );
    setTargetMode('new');
    const otherFloor = allFloors.find((f) => f.floor.id !== src.floor.id);
    setTargetFloorId(otherFloor?.floor.id ?? '');
    setCopyBlueprint(Boolean(src.floor.blueprint_url));
    setRenumberMode('auto_shift');
    setNumberOffset(String((nextLvl - src.floor.level) * 100));
  }, [open, defaultSourceFloorId, allFloors, buildings]);

  const sourceEntry = allFloors.find((f) => f.floor.id === sourceFloorId) ?? allFloors[0] ?? null;
  const resolvedTargetFloorEntry =
    targetMode === 'existing' ? allFloors.find((f) => f.floor.id === targetFloorId) ?? null : null;
  const effectiveTargetLevel =
    targetMode === 'existing'
      ? (resolvedTargetFloorEntry?.floor.level ?? 0)
      : Number(targetLevel) || 0;
  const effectiveTargetBuildingId =
    targetMode === 'existing'
      ? (resolvedTargetFloorEntry?.buildingId ?? targetBuildingId)
      : targetBuildingId;

  const sourceNodes = useMemo(() => {
    if (!sourceEntry) return [];
    return nodes.filter((n) => {
      const onFloor =
        n.floor_id === sourceEntry.floor.id ||
        (n.building_id === sourceEntry.buildingId && n.level === sourceEntry.floor.level);
      if (!onFloor) return false;
      if (!includeCorridors && !n.is_place && n.kind.toLowerCase() === 'corridor') return false;
      return true;
    });
  }, [nodes, sourceEntry, includeCorridors]);

  const sourceEdgeCount = useMemo(() => {
    const idSet = new Set(sourceNodes.map((n) => n.id));
    return edges.filter((e) => idSet.has(e.source) && idSet.has(e.target)).length;
  }, [edges, sourceNodes]);

  const shaftCount = useMemo(() => {
    return sourceNodes.filter((n) => {
      const k = n.kind.toLowerCase();
      return k.includes('lift') || k.includes('elev') || k.includes('stair');
    }).length;
  }, [sourceNodes]);

  const previewRows = useMemo(() => {
    if (!sourceEntry) return [];
    return sourceNodes.map((n) => ({
      id: n.id,
      kind: n.kind,
      before: n.name,
      after: computeRenumberedRoomName(n.name, {
        mode: renumberMode,
        sourceLevel: sourceEntry.floor.level,
        targetLevel: effectiveTargetLevel,
        numberOffset: Number(numberOffset) || 0,
        findText,
        replaceText,
      }),
    }));
  }, [
    sourceNodes,
    sourceEntry,
    renumberMode,
    effectiveTargetLevel,
    numberOffset,
    findText,
    replaceText,
  ]);

  if (!open || !sourceEntry) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sourceNodes.length === 0) {
      setErrMsg('The selected source floor has 0 pins to copy.');
      return;
    }
    if (targetMode === 'existing' && !resolvedTargetFloorEntry) {
      setErrMsg('Pick an existing target floor.');
      return;
    }
    setSubmitting(true);
    setErrMsg(null);
    try {
      const res = await copyAdminFloor(slug, {
        sourceBuildingId: sourceEntry.buildingId,
        sourceFloorId: sourceEntry.floor.id,
        targetBuildingId: effectiveTargetBuildingId,
        targetFloorId: targetMode === 'existing' ? resolvedTargetFloorEntry?.floor.id : undefined,
        targetLevel: effectiveTargetLevel,
        targetFloorName: targetMode === 'new' ? targetFloorName.trim() || undefined : undefined,
        renumberMode,
        numberOffset: Number(numberOffset) || 0,
        findText,
        replaceText,
        includeCorridors,
        copyEdges,
        linkVerticalShafts,
        copyBlueprint,
      });
      await onCopied(res, effectiveTargetBuildingId);
      onClose();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to copy floor.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-2 sm:p-4 backdrop-blur-sm">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl ring-1 ring-slate-200"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-gradient-to-r from-indigo-950 via-slate-900 to-cyan-950 px-4 py-3.5 text-white">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-indigo-500/25 text-cyan-300 ring-1 ring-cyan-400/40">
              <Copy className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-extrabold truncate">
                Copy Floor &amp; Auto-Renumber Rooms
              </h2>
              <p className="text-[11px] text-slate-300 truncate">
                Clone an entire floor layout, walking paths, and automatically link vertical lift &amp; stair shafts!
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-white/10 p-2 text-slate-300 hover:bg-white/20 hover:text-white"
            aria-label="Close copy floor dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="grid flex-1 grid-cols-1 lg:grid-cols-12 gap-0 overflow-y-auto">
          {/* Left Settings */}
          <div className="lg:col-span-7 p-4 space-y-3.5 border-b lg:border-b-0 lg:border-r border-slate-200">
            {errMsg && (
              <div className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-bold text-rose-800 ring-1 ring-rose-200">
                {errMsg}
              </div>
            )}

            {/* Source Floor */}
            <div>
              <label className="label">1. Copy From (Source Floor)</label>
              <select
                value={sourceFloorId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setSourceFloorId(nextId);
                  const found = allFloors.find((f) => f.floor.id === nextId);
                  if (found) setCopyBlueprint(Boolean(found.floor.blueprint_url));
                }}
                className="input py-2 text-xs font-bold"
              >
                {allFloors.map((f) => {
                  const cnt = nodes.filter(
                    (n) =>
                      n.floor_id === f.floor.id ||
                      (n.building_id === f.buildingId && n.level === f.floor.level),
                  ).length;
                  return (
                    <option key={f.floor.id} value={f.floor.id}>
                      {f.buildingName} · {formatLevel(f.floor.level, f.floor.name)} ({cnt} pins)
                    </option>
                  );
                })}
              </select>
            </div>

            {/* Destination Floor */}
            <div className="space-y-2">
              <label className="label">2. Copy To (Destination Floor)</label>
              <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setTargetMode('new')}
                  className={`rounded-lg py-1.5 text-xs font-extrabold transition ${
                    targetMode === 'new'
                      ? 'bg-white text-indigo-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  + Create New Floor
                </button>
                <button
                  type="button"
                  disabled={allFloors.length < 2}
                  onClick={() => setTargetMode('existing')}
                  className={`rounded-lg py-1.5 text-xs font-extrabold transition disabled:opacity-40 ${
                    targetMode === 'existing'
                      ? 'bg-white text-indigo-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Into Existing Floor
                </button>
              </div>

              {targetMode === 'new' ? (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div>
                    <span className="block text-[10px] font-bold text-slate-500 mb-1">Building</span>
                    <select
                      value={targetBuildingId}
                      onChange={(e) => setTargetBuildingId(e.target.value)}
                      className="input py-1.5 text-xs font-bold"
                    >
                      {buildings.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <span className="block text-[10px] font-bold text-slate-500 mb-1">
                      Floor Level #
                    </span>
                    <input
                      type="number"
                      value={targetLevel}
                      onChange={(e) => {
                        const v = e.target.value;
                        setTargetLevel(v);
                        const num = Number(v);
                        if (Number.isFinite(num)) {
                          setTargetFloorName(
                            num === 0
                              ? 'Ground Floor'
                              : num === 1
                                ? 'First Floor'
                                : num === 2
                                  ? 'Second Floor'
                                  : num === 3
                                    ? 'Third Floor'
                                    : num < 0
                                      ? `Basement ${Math.abs(num)}`
                                      : `Floor ${num}`,
                          );
                          if (sourceEntry) {
                            setNumberOffset(String((num - sourceEntry.floor.level) * 100));
                          }
                        }
                      }}
                      className="input py-1.5 text-xs font-bold"
                    />
                  </div>
                  <div>
                    <span className="block text-[10px] font-bold text-slate-500 mb-1">
                      Floor Label
                    </span>
                    <input
                      type="text"
                      value={targetFloorName}
                      onChange={(e) => setTargetFloorName(e.target.value)}
                      placeholder="e.g. Second Floor"
                      className="input py-1.5 text-xs font-bold"
                    />
                  </div>
                </div>
              ) : (
                <select
                  value={targetFloorId}
                  onChange={(e) => setTargetFloorId(e.target.value)}
                  className="input py-2 text-xs font-bold"
                >
                  {allFloors
                    .filter((f) => f.floor.id !== sourceEntry.floor.id)
                    .map((f) => (
                      <option key={f.floor.id} value={f.floor.id}>
                        {f.buildingName} · {formatLevel(f.floor.level, f.floor.name)}
                      </option>
                    ))}
                </select>
              )}
            </div>

            {/* Smart Renumbering */}
            <div className="space-y-2">
              <label className="label">3. Smart Room Renumbering</label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {(
                  [
                    ['auto_shift', 'Auto-Shift (101→201)'],
                    ['offset', '+/- Offset'],
                    ['replace', 'Find & Replace'],
                    ['keep', 'Keep Names'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setRenumberMode(key)}
                    className={`rounded-xl px-2 py-2 text-[11px] font-extrabold ring-1 transition ${
                      renumberMode === key
                        ? 'bg-indigo-600 text-white ring-indigo-600 shadow-sm'
                        : 'bg-slate-50 text-slate-700 ring-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {renumberMode === 'offset' && (
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-slate-600">Add to room numbers:</span>
                  <input
                    type="number"
                    step="10"
                    value={numberOffset}
                    onChange={(e) => setNumberOffset(e.target.value)}
                    className="input w-28 py-1.5 text-xs font-bold"
                  />
                </div>
              )}

              {renumberMode === 'replace' && (
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={findText}
                    onChange={(e) => setFindText(e.target.value)}
                    placeholder="Find (e.g. F1 or 10)"
                    className="input py-1.5 text-xs font-bold"
                  />
                  <input
                    type="text"
                    value={replaceText}
                    onChange={(e) => setReplaceText(e.target.value)}
                    placeholder="Replace with (e.g. F2 or 20)"
                    className="input py-1.5 text-xs font-bold"
                  />
                </div>
              )}
            </div>

            {/* What to Copy Toggles */}
            <div className="rounded-2xl bg-slate-50 p-3 ring-1 ring-slate-200 space-y-2 text-xs">
              <label className="flex items-center gap-2 font-semibold text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeCorridors}
                  onChange={(e) => setIncludeCorridors(e.target.checked)}
                  className="h-4 w-4 rounded accent-indigo-600"
                />
                <span>Include corridor waypoints &amp; junctions</span>
              </label>
              <label className="flex items-center gap-2 font-semibold text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={copyEdges}
                  onChange={(e) => setCopyEdges(e.target.checked)}
                  className="h-4 w-4 rounded accent-indigo-600"
                />
                <span>
                  Copy all {sourceEdgeCount} same-floor walking path{sourceEdgeCount === 1 ? '' : 's'} &amp; calibrated distances
                </span>
              </label>
              <label className="flex items-center gap-2 font-semibold text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={linkVerticalShafts}
                  onChange={(e) => setLinkVerticalShafts(e.target.checked)}
                  className="h-4 w-4 rounded accent-emerald-600"
                />
                <span>
                  Auto-link {shaftCount} vertical Lift/Stairs shaft{shaftCount === 1 ? '' : 's'} between source &amp; new floor
                </span>
              </label>
              {sourceEntry.floor.blueprint_url && (
                <label className="flex items-center gap-2 font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={copyBlueprint}
                    onChange={(e) => setCopyBlueprint(e.target.checked)}
                    className="h-4 w-4 rounded accent-cyan-600"
                  />
                  <span>Also copy floorplan blueprint image &amp; alignment</span>
                </label>
              )}
            </div>
          </div>

          {/* Right: Live Before -> After Preview */}
          <div className="lg:col-span-5 flex flex-col bg-slate-50/70 p-4">
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-xs font-extrabold uppercase tracking-wider text-indigo-700 flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5" />
                Live Room Preview ({previewRows.length})
              </span>
              <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-extrabold text-indigo-800">
                {formatLevel(sourceEntry.floor.level)} → {formatLevel(effectiveTargetLevel)}
              </span>
            </div>

            <div className="flex-1 overflow-y-auto space-y-1.5 max-h-[340px] pr-0.5">
              {previewRows.length === 0 ? (
                <div className="rounded-2xl bg-white p-4 text-center text-xs text-slate-500 ring-1 ring-slate-200">
                  No pins on this floor yet.
                </div>
              ) : (
                previewRows.map((row) => (
                  <div
                    key={row.id}
                    className="flex items-center justify-between gap-2 rounded-xl bg-white px-2.5 py-1.5 text-xs ring-1 ring-slate-200/80"
                  >
                    <span className="truncate text-slate-500 font-medium">{row.before}</span>
                    <ArrowRight className="h-3 w-3 text-slate-400 shrink-0" />
                    <span
                      className={`truncate font-extrabold ${
                        row.after !== row.before ? 'text-indigo-700' : 'text-slate-800'
                      }`}
                    >
                      {row.after}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3">
          <div className="text-[11px] font-semibold text-slate-600">
            Will create <strong>{sourceNodes.length} pins</strong>
            {copyEdges ? `, ${sourceEdgeCount} floor paths` : ''}
            {linkVerticalShafts && shaftCount > 0 ? `, & ${shaftCount} lift/stair links` : ''}.
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl bg-white px-3.5 py-2 text-xs font-bold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || sourceNodes.length === 0}
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 px-4 py-2 text-xs font-extrabold text-white shadow-sm hover:from-indigo-500 hover:to-cyan-500 disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              Copy Floor Now
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};

// ============================================================================
// 3. MAP HEALTH CHECK MODAL WITH 1-CLICK FIXES
// ============================================================================

interface MapHealthCheckModalProps {
  open: boolean;
  onClose: () => void;
  venueName: string;
  report: MapHealthReport;
  fixingId: string | null;
  onJumpToIssue: (issue: MapHealthIssue) => void;
  onApplyFix: (issue: MapHealthIssue) => Promise<void>;
  onFixAll: () => Promise<void>;
}

export const MapHealthCheckModal: React.FC<MapHealthCheckModalProps> = ({
  open,
  onClose,
  venueName,
  report,
  fixingId,
  onJumpToIssue,
  onApplyFix,
  onFixAll,
}) => {
  const [filter, setFilter] = useState<'all' | 'critical' | 'warning' | 'photos'>('all');

  const visibleIssues = useMemo(() => {
    if (filter === 'all') return report.issues;
    if (filter === 'photos') return report.issues.filter((i) => i.category === 'photos');
    return report.issues.filter((i) => i.severity === filter);
  }, [report.issues, filter]);

  if (!open) return null;

  const scoreTone =
    report.grade === 'excellent'
      ? 'text-emerald-400 ring-emerald-400/50 bg-emerald-500/15'
      : report.grade === 'good'
        ? 'text-cyan-300 ring-cyan-400/50 bg-cyan-500/15'
        : report.grade === 'needs_fixes'
          ? 'text-amber-300 ring-amber-400/50 bg-amber-500/15'
          : 'text-rose-300 ring-rose-400/50 bg-rose-500/15';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-2 sm:p-4 backdrop-blur-sm">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl ring-1 ring-slate-200">
        {/* Header + Score Gauge */}
        <div className="border-b border-slate-200 bg-gradient-to-r from-slate-950 via-slate-900 to-indigo-950 p-4 text-white space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div
                className={`flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-2xl ring-2 ${scoreTone}`}
              >
                <span className="text-lg font-black leading-none">{report.score}%</span>
                <span className="text-[9px] font-bold uppercase tracking-wider mt-0.5">
                  Health
                </span>
              </div>
              <div className="min-w-0">
                <h2 className="text-sm sm:text-base font-extrabold truncate flex items-center gap-1.5">
                  <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" />
                  Map Health Check · {venueName}
                </h2>
                <p className="text-[11px] text-slate-300 mt-0.5">
                  Audits disconnected rooms, missing lift shafts, wheelchair dead ends, overlapping pins, and photo coverage.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl bg-white/10 p-2 text-slate-300 hover:bg-white/20 hover:text-white shrink-0"
              aria-label="Close health check"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Metrics Bar + Fix All CTA */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
              <span className="rounded-xl bg-white/10 px-2.5 py-1 text-slate-100">
                Reachable: <strong className="text-emerald-300">{report.metrics.reachablePct}%</strong>
              </span>
              <span className="rounded-xl bg-white/10 px-2.5 py-1 text-slate-100">
                Wheelchair: <strong className="text-cyan-300">{report.metrics.accessiblePct}%</strong>
              </span>
              <span className="rounded-xl bg-white/10 px-2.5 py-1 text-slate-100">
                Photo Coverage:{' '}
                <strong className="text-amber-300">{report.metrics.photoCoveragePct}%</strong>
              </span>
            </div>

            {report.counts.autoFixable > 0 && (
              <button
                type="button"
                disabled={fixingId !== null}
                onClick={() => void onFixAll()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-1.5 text-xs font-extrabold text-slate-950 shadow-sm hover:bg-emerald-400 disabled:opacity-60"
              >
                {fixingId === '__all__' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Wrench className="h-3.5 w-3.5" />
                )}
                Fix All {report.counts.autoFixable} Auto-Fixable Issues
              </button>
            )}
          </div>
        </div>

        {/* Filter Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 bg-slate-50 px-4 py-2.5">
          {(
            [
              ['all', `All (${report.issues.length})`],
              ['critical', `Critical (${report.counts.critical})`],
              ['warning', `Warnings (${report.counts.warning})`],
              ['photos', `Missing Photos (${report.metrics.placesWithoutPhotos})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`rounded-xl px-3 py-1.5 text-xs font-extrabold transition ${
                filter === key
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Issue List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {visibleIssues.length === 0 ? (
            <div className="rounded-3xl bg-emerald-50 p-8 text-center ring-1 ring-emerald-200 space-y-2">
              <CheckCircle2 className="h-10 w-10 text-emerald-600 mx-auto" />
              <div className="text-base font-extrabold text-emerald-950">
                {filter === 'all'
                  ? 'Your Map Passed Every Health Check!'
                  : 'Zero issues in this category!'}
              </div>
              <p className="text-xs text-emerald-800 max-w-md mx-auto">
                Every room is cleanly connected, properly placed, uniquely named, and ready for
                visitor turn-by-turn navigation.
              </p>
            </div>
          ) : (
            visibleIssues.map((issue) => {
              const busy = fixingId === issue.id || fixingId === '__all__';
              const cardStyle =
                issue.severity === 'critical'
                  ? 'bg-rose-50/70 ring-rose-200'
                  : issue.severity === 'warning'
                    ? 'bg-amber-50/70 ring-amber-200'
                    : 'bg-slate-50 ring-slate-200';
              return (
                <div
                  key={issue.id}
                  className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-2xl p-3 ring-1 ${cardStyle}`}
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    {issue.severity === 'critical' ? (
                      <XCircle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
                    ) : issue.severity === 'warning' ? (
                      <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                    ) : (
                      <Info className="h-4 w-4 text-indigo-500 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-extrabold text-slate-900">{issue.title}</div>
                      <p className="text-[11px] text-slate-600 mt-0.5">{issue.detail}</p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
                    {(issue.nodeId || issue.level !== undefined) && (
                      <button
                        type="button"
                        onClick={() => {
                          onJumpToIssue(issue);
                          onClose();
                        }}
                        className="inline-flex items-center gap-1 rounded-xl bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100"
                      >
                        <Crosshair className="h-3 w-3 text-indigo-600" />
                        <span>Jump</span>
                      </button>
                    )}

                    {issue.fixAction && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void onApplyFix(issue)}
                        className={`inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-[11px] font-extrabold transition disabled:opacity-50 ${
                          issue.fixAction.type === 'jump_to_photo_upload'
                            ? 'bg-indigo-600 text-white hover:bg-indigo-500'
                            : issue.autoFixable
                              ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                              : 'bg-slate-900 text-white hover:bg-slate-800'
                        }`}
                      >
                        {busy ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : issue.fixAction.type === 'jump_to_photo_upload' ? (
                          <Camera className="h-3 w-3" />
                        ) : (
                          <Wrench className="h-3 w-3" />
                        )}
                        <span>{issue.fixLabel || '1-Click Fix'}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
