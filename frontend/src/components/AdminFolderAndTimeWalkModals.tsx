import {
  CheckCircle2,
  Clock,
  FolderArchive,
  FolderTree,
  Loader2,
  MapPin,
  Pause,
  Play,
  RefreshCw,
  Route as RouteIcon,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildStructuredTreeImportPlan,
  collectFilesFromDropOrInput,
  computeTimeWalkPhotoInterpolation,
  type ParsedTreePhotoItem,
  reinterpolateTimeWalkSlots,
  type TimeWalkPhotoSlot,
} from '../lib/adminPhotoPowerTools';
import {
  autoConnectAdminGraph,
  createAdminBuilding,
  createAdminFloor,
  createAdminNode,
  uploadAdminPhotos,
} from '../lib/api';
import type { Building, DatasetNode, Graph, VenueDetail } from '../lib/types';

// ============================================================================
// TOOL #1: WHOLE-FOLDER & .ZIP TREE IMPORTER (Building -> Floor -> Room)
// ============================================================================

export interface FolderAndZipTreeImportModalProps {
  open: boolean;
  onClose: () => void;
  slug: string;
  venue: VenueDetail;
  existingRooms: DatasetNode[];
  onImported: () => Promise<void>;
}

interface EditableRoomGroup {
  key: string;
  buildingName: string;
  floorLevel: number;
  floorName: string;
  roomName: string;
  items: (ParsedTreePhotoItem & { enabled: boolean })[];
}

export function FolderAndZipTreeImportModal({
  open,
  onClose,
  slug,
  venue,
  existingRooms,
  onImported,
}: FolderAndZipTreeImportModalProps) {
  const defaultBuildingName = venue.buildings[0]?.name || 'Main Building';
  const defaultFloorLevel = venue.buildings[0]?.floors[0]?.level ?? 0;

  const [fallbackBuilding, setFallbackBuilding] = useState(defaultBuildingName);
  const [fallbackLevel, setFallbackLevel] = useState<number>(defaultFloorLevel);
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [parsing, setParsing] = useState(false);
  const [groups, setGroups] = useState<EditableRoomGroup[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Import execution state with Pause / Resume / Cancel
  const [importing, setImporting] = useState(false);
  const [paused, setPaused] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [progressText, setProgressText] = useState('');
  const [doneSummary, setDoneSummary] = useState<string | null>(null);

  const pausedRef = useRef(false);
  const cancelledRef = useRef(false);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);
  const multiPhotoInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setFallbackBuilding(venue.buildings[0]?.name || 'Main Building');
      setFallbackLevel(venue.buildings[0]?.floors[0]?.level ?? 0);
      setErrorMsg(null);
      setDoneSummary(null);
    }
  }, [open, venue]);

  const ingestDroppedOrPicked = async (
    files: FileList | File[] | null,
    items?: DataTransferItemList | null,
  ) => {
    setParsing(true);
    setErrorMsg(null);
    setDoneSummary(null);
    try {
      const collected = await collectFilesFromDropOrInput(files, items);
      if (collected.length === 0) {
        setErrorMsg('No supported photos or .zip image archives were found in that selection.');
        setParsing(false);
        return;
      }
      const plan = buildStructuredTreeImportPlan(collected, venue.buildings);
      const map = new Map<string, EditableRoomGroup>();

      for (const item of plan) {
        const bName = item.buildingHint || fallbackBuilding;
        const fLevel = item.floorLevelHint ?? fallbackLevel;
        const fName =
          item.floorNameHint ||
          (fLevel === 0 ? 'Ground Floor' : fLevel < 0 ? `Basement ${Math.abs(fLevel)}` : `Floor ${fLevel}`);
        const rName = item.roomNameHint || 'Room';
        const key = `${bName.toLowerCase()}::${fLevel}::${rName.toLowerCase()}`;

        let grp = map.get(key);
        if (!grp) {
          grp = {
            key,
            buildingName: bName,
            floorLevel: fLevel,
            floorName: fName,
            roomName: rName,
            items: [],
          };
          map.set(key, grp);
        }
        grp.items.push({
          ...item,
          enabled: skipDuplicates ? !item.isDuplicate : true,
        });
      }

      setGroups(Array.from(map.values()));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to unpack folder or .zip archive.');
    } finally {
      setParsing(false);
    }
  };

  const stats = useMemo(() => {
    let totalFiles = 0;
    let enabledFiles = 0;
    let duplicates = 0;
    const buildings = new Set<string>();
    const floors = new Set<string>();
    for (const g of groups) {
      const activeInGroup = g.items.filter((i) => i.enabled).length;
      if (activeInGroup > 0) {
        buildings.add(g.buildingName.toLowerCase());
        floors.add(`${g.buildingName.toLowerCase()}::${g.floorLevel}`);
      }
      for (const it of g.items) {
        totalFiles++;
        if (it.isDuplicate) duplicates++;
        if (it.enabled) enabledFiles++;
      }
    }
    return {
      totalFiles,
      enabledFiles,
      duplicates,
      buildingsCount: buildings.size,
      floorsCount: floors.size,
      roomsCount: groups.filter((g) => g.items.some((i) => i.enabled)).length,
    };
  }, [groups]);

  const toggleSkipDuplicates = (nextSkip: boolean) => {
    setSkipDuplicates(nextSkip);
    setGroups((prev) =>
      prev.map((g) => ({
        ...g,
        items: g.items.map((it) => ({
          ...it,
          enabled: nextSkip && it.isDuplicate ? false : true,
        })),
      })),
    );
  };

  const runBatchImport = async () => {
    const activeGroups = groups.filter((g) => g.items.some((i) => i.enabled));
    if (activeGroups.length === 0) return;

    setImporting(true);
    setPaused(false);
    pausedRef.current = false;
    cancelledRef.current = false;
    setErrorMsg(null);
    setDoneSummary(null);

    try {
      // Cache of known buildings -> floors -> rooms so we create missing ones seamlessly
      const liveBuildings: Building[] = venue.buildings.map((b) => ({
        ...b,
        floors: [...b.floors],
      }));
      const roomNodeLookup = new Map<string, string>();
      for (const r of existingRooms) {
        roomNodeLookup.set(
          `${r.building_name.toLowerCase()}::${r.level}::${r.name.toLowerCase()}`,
          r.node_id,
        );
      }

      let uploadedCount = 0;
      let createdBuildings = 0;
      let createdFloors = 0;
      let createdRooms = 0;
      const totalPhotosToUpload = activeGroups.reduce(
        (acc, g) => acc + g.items.filter((i) => i.enabled).length,
        0,
      );

      for (let gIdx = 0; gIdx < activeGroups.length; gIdx++) {
        // Respect Pause / Cancel
        while (pausedRef.current && !cancelledRef.current) {
          await new Promise((r) => setTimeout(r, 200));
        }
        if (cancelledRef.current) break;

        const grp = activeGroups[gIdx];
        const files = grp.items.filter((i) => i.enabled).map((i) => i.file);
        if (files.length === 0) continue;

        setProgressText(
          `[${gIdx + 1}/${activeGroups.length}] Mapping ${grp.buildingName} → ${grp.floorName} → ${grp.roomName}...`,
        );

        // 1. Ensure Building exists
        let bldg = liveBuildings.find(
          (b) => b.name.trim().toLowerCase() === grp.buildingName.trim().toLowerCase(),
        );
        if (!bldg) {
          const created = await createAdminBuilding(slug, {
            name: grp.buildingName.trim(),
            initial_level: grp.floorLevel,
            initial_floor_name: grp.floorName,
          });
          bldg = {
            ...created,
            floors: [...(created.floors || [])],
          };
          liveBuildings.push(bldg);
          createdBuildings++;
        }

        // 2. Ensure Floor exists on Building
        let flr = bldg.floors.find((f) => f.level === grp.floorLevel);
        if (!flr) {
          const createdFlr = await createAdminFloor(slug, {
            building_id: bldg.id,
            level: grp.floorLevel,
            name: grp.floorName,
          });
          flr = {
            id: createdFlr.id,
            level: createdFlr.level,
            name: createdFlr.name,
          };
          bldg.floors.push(flr);
          createdFloors++;
        }

        // 3. Ensure Room Pin exists on Floor
        const lookupKey = `${bldg.name.toLowerCase()}::${flr.level}::${grp.roomName.trim().toLowerCase()}`;
        let nodeId = roomNodeLookup.get(lookupKey);
        if (!nodeId) {
          // Place new rooms on a tidy non-overlapping grid across the floorplan
          const slotIdx = createdRooms + existingRooms.filter((r) => r.level === flr!.level).length;
          const col = slotIdx % 6;
          const row = Math.floor(slotIdx / 6) % 6;
          const x = Math.round(18 + col * 12.5);
          const y = Math.round(20 + row * 12);
          const lower = grp.roomName.toLowerCase();
          const kind = /lift|elevator/.test(lower)
            ? 'elevator'
            : /stair/.test(lower)
              ? 'stairs'
              : /entrance|lobby|gate|reception/.test(lower)
                ? 'entrance'
                : /corridor|hallway|junction/.test(lower)
                  ? 'junction'
                  : 'room';

          const createdNode = await createAdminNode(slug, {
            building_id: bldg.id,
            floor_id: flr.id,
            name: grp.roomName.trim(),
            kind,
            category: kind === 'room' ? 'Room' : null,
            x,
            y,
            is_place: kind !== 'junction',
            auto_connect: true,
          });
          nodeId = createdNode.id;
          roomNodeLookup.set(lookupKey, nodeId);
          createdRooms++;
        }

        // 4. Upload all photos for this room (WebP compression + 48-dim signature + OCR)
        const res = await uploadAdminPhotos(slug, nodeId, files, null, true, (subPct, label) => {
          const overall = Math.round(
            ((uploadedCount + (subPct / 100) * files.length) / Math.max(1, totalPhotosToUpload)) *
              96,
          );
          setProgressPct(overall);
          setProgressText(`[${gIdx + 1}/${activeGroups.length}] ${grp.roomName}: ${label}`);
        });
        uploadedCount += res.accepted.length;
        setProgressPct(Math.round((uploadedCount / Math.max(1, totalPhotosToUpload)) * 96));
      }

      if (!cancelledRef.current && createdRooms > 0) {
        setProgressText('Auto-connecting newly created floorplan rooms into walkable corridors...');
        await autoConnectAdminGraph(slug).catch(() => null);
      }

      setProgressPct(100);
      await onImported();
      setDoneSummary(
        cancelledRef.current
          ? `Stopped early after importing ${uploadedCount} photos.`
          : `Imported ${uploadedCount} photos across ${activeGroups.length} rooms` +
              (createdRooms > 0
                ? ` (auto-created ${createdBuildings} building(s), ${createdFloors} floor(s), ${createdRooms} room pin(s)).`
                : '.'),
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Batch tree import failed.');
    } finally {
      setImporting(false);
      setPaused(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/80 backdrop-blur-sm p-0 sm:p-4">
      <div className="relative w-full max-w-4xl max-h-[92dvh] flex flex-col rounded-t-3xl sm:rounded-3xl border border-indigo-500/30 bg-slate-900 text-white shadow-2xl overflow-hidden safe-bottom-bar">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-white/10 bg-gradient-to-r from-indigo-500/15 via-violet-500/10 to-transparent">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center text-indigo-300">
              <FolderTree className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display text-lg font-bold text-white">
                Whole-Folder &amp; .ZIP Tree Importer
              </h2>
              <p className="text-xs text-slate-300">
                Drop a nested folder or <code className="text-indigo-300">.zip</code> archive (
                <span className="text-indigo-200">Building / Floor 1 / Room 102 / *.jpg</span>) —
                auto-creates missing floors &amp; rooms!
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={importing}
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Hidden file inputs */}
          <input
            ref={folderInputRef}
            type="file"
            multiple
            className="hidden"
            {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
            onChange={(e) => {
              void ingestDroppedOrPicked(e.target.files);
              e.target.value = '';
            }}
          />
          <input
            ref={zipInputRef}
            type="file"
            accept=".zip,application/zip,image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              void ingestDroppedOrPicked(e.target.files);
              e.target.value = '';
            }}
          />
          <input
            ref={multiPhotoInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              void ingestDroppedOrPicked(e.target.files);
              e.target.value = '';
            }}
          />

          {/* Default Fallback Selectors + Dedup Toggle */}
          <div className="grid sm:grid-cols-3 gap-3 p-3.5 rounded-2xl bg-white/[0.03] border border-white/10">
            <div>
              <label className="block text-[11px] uppercase tracking-wider text-slate-400 mb-1">
                Default Building (if flat path)
              </label>
              <input
                value={fallbackBuilding}
                onChange={(e) => setFallbackBuilding(e.target.value)}
                placeholder="Main Building"
                className="w-full px-3 py-2 rounded-xl bg-slate-950/70 border border-white/10 text-xs text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] uppercase tracking-wider text-slate-400 mb-1">
                Default Floor Level (if flat path)
              </label>
              <input
                type="number"
                value={fallbackLevel}
                onChange={(e) => setFallbackLevel(Number(e.target.value) || 0)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950/70 border border-white/10 text-xs text-white"
              />
            </div>
            <div className="flex items-end">
              <label className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl bg-slate-950/70 border border-white/10 cursor-pointer text-xs text-slate-200">
                <input
                  type="checkbox"
                  checked={skipDuplicates}
                  onChange={(e) => toggleSkipDuplicates(e.target.checked)}
                  className="rounded accent-indigo-500"
                />
                Skip duplicate files automatically
              </label>
            </div>
          </div>

          {/* Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragActive(false);
              void ingestDroppedOrPicked(e.dataTransfer.files, e.dataTransfer.items);
            }}
            className={`rounded-2xl border-2 border-dashed p-6 text-center transition ${
              dragActive
                ? 'border-indigo-400 bg-indigo-500/15'
                : 'border-white/15 bg-white/[0.02] hover:border-indigo-400/50'
            }`}
          >
            {parsing ? (
              <div className="py-4 flex flex-col items-center gap-2 text-indigo-300">
                <Loader2 className="w-7 h-7 animate-spin" />
                <span className="text-sm font-medium">
                  Unpacking directory tree &amp; building import blueprint...
                </span>
              </div>
            ) : (
              <>
                <FolderArchive className="w-9 h-9 text-indigo-300 mx-auto mb-2" />
                <div className="text-sm font-semibold text-white">
                  Drag &amp; drop an entire OS Folder or <code className="text-indigo-300">.zip</code>{' '}
                  archive here
                </div>
                <p className="text-xs text-slate-400 mt-1 mb-4">
                  Understands <span className="text-slate-300">Block A / Floor 2 / Lab 204 / *.jpg</span>
                  , <span className="text-slate-300">Ground Floor / Reception.png</span>, or room-named
                  photos
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => folderInputRef.current?.click()}
                    className="inline-flex min-h-[42px] items-center gap-2 px-4 py-2 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-semibold shadow-lg shadow-indigo-500/20"
                  >
                    <FolderTree className="w-4 h-4" />
                    Choose Nested Folder
                  </button>
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => zipInputRef.current?.click()}
                    className="inline-flex min-h-[42px] items-center gap-2 px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white text-xs font-semibold"
                  >
                    <FolderArchive className="w-4 h-4 text-amber-300" />
                    Choose .ZIP Archive
                  </button>
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => multiPhotoInputRef.current?.click()}
                    className="inline-flex min-h-[42px] items-center gap-2 px-4 py-2 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/35 text-cyan-200 text-xs font-semibold"
                    title="Pick multiple photos from your phone gallery"
                  >
                    <Upload className="w-4 h-4 text-cyan-300" />
                    Choose Multiple Photos
                  </button>
                </div>
              </>
            )}
          </div>

          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-400/30 text-xs text-rose-200">
              {errorMsg}
            </div>
          )}

          {doneSummary && (
            <div className="p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-400/30 text-xs text-emerald-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />
              <span>{doneSummary}</span>
            </div>
          )}

          {/* Live Import Progress + Pause / Resume */}
          {importing && (
            <div className="p-4 rounded-2xl bg-indigo-500/10 border border-indigo-400/30 space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-indigo-200 font-medium truncate">
                  {paused ? 'Paused — click Resume to continue' : progressText}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      pausedRef.current = !pausedRef.current;
                      setPaused(pausedRef.current);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white font-semibold"
                  >
                    {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                    {paused ? 'Resume' : 'Pause'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      cancelledRef.current = true;
                      pausedRef.current = false;
                    }}
                    className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 font-semibold"
                  >
                    Stop
                  </button>
                </div>
              </div>
              <div className="h-2 rounded-full bg-slate-950 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-indigo-400 to-cyan-400 transition-all"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          )}

          {/* Structured Tree Preview */}
          {groups.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="px-2.5 py-1 rounded-full bg-indigo-500/20 border border-indigo-400/30 text-indigo-200 font-semibold">
                    {stats.enabledFiles} / {stats.totalFiles} Photos Selected
                  </span>
                  <span className="px-2.5 py-1 rounded-full bg-cyan-500/15 border border-cyan-400/25 text-cyan-200">
                    {stats.buildingsCount} Building(s) • {stats.floorsCount} Floor(s) •{' '}
                    {stats.roomsCount} Room(s)
                  </span>
                  {stats.duplicates > 0 && (
                    <span className="px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-400/30 text-amber-200">
                      {stats.duplicates} Duplicate(s) Detected
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={importing}
                  onClick={() => setGroups([])}
                  className="text-xs text-slate-400 hover:text-rose-300"
                >
                  Clear list
                </button>
              </div>

              <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
                {groups.map((grp, gIdx) => {
                  const activeCount = grp.items.filter((i) => i.enabled).length;
                  const existsAlready = existingRooms.some(
                    (r) =>
                      r.name.toLowerCase() === grp.roomName.trim().toLowerCase() &&
                      r.level === grp.floorLevel,
                  );
                  return (
                    <div
                      key={grp.key}
                      className="p-3 rounded-2xl bg-white/[0.03] border border-white/10 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
                        <input
                          type="checkbox"
                          checked={activeCount > 0}
                          onChange={(e) => {
                            const on = e.target.checked;
                            setGroups((prev) =>
                              prev.map((g, idx) =>
                                idx === gIdx
                                  ? {
                                      ...g,
                                      items: g.items.map((it) => ({ ...it, enabled: on })),
                                    }
                                  : g,
                              ),
                            );
                          }}
                          className="rounded accent-indigo-500"
                        />
                        <input
                          value={grp.buildingName}
                          onChange={(e) => {
                            const val = e.target.value;
                            setGroups((prev) =>
                              prev.map((g, idx) => (idx === gIdx ? { ...g, buildingName: val } : g)),
                            );
                          }}
                          className="w-32 px-2 py-1 rounded-lg bg-slate-950/80 border border-white/10 text-xs text-slate-200"
                          title="Building Name"
                        />
                        <span className="text-slate-600">→</span>
                        <div className="flex items-center gap-1">
                          <span className="text-[11px] text-slate-400">Lvl</span>
                          <input
                            type="number"
                            value={grp.floorLevel}
                            onChange={(e) => {
                              const lvl = Number(e.target.value) || 0;
                              setGroups((prev) =>
                                prev.map((g, idx) =>
                                  idx === gIdx
                                    ? {
                                        ...g,
                                        floorLevel: lvl,
                                        floorName: lvl === 0 ? 'Ground Floor' : `Floor ${lvl}`,
                                      }
                                    : g,
                                ),
                              );
                            }}
                            className="w-14 px-2 py-1 rounded-lg bg-slate-950/80 border border-white/10 text-xs text-cyan-200"
                          />
                        </div>
                        <span className="text-slate-600">→</span>
                        <input
                          value={grp.roomName}
                          onChange={(e) => {
                            const val = e.target.value;
                            setGroups((prev) =>
                              prev.map((g, idx) => (idx === gIdx ? { ...g, roomName: val } : g)),
                            );
                          }}
                          className="flex-1 min-w-[130px] px-2.5 py-1 rounded-lg bg-slate-950/80 border border-indigo-400/30 text-xs font-semibold text-white"
                          title="Room Name"
                        />
                      </div>

                      <div className="flex items-center gap-2 text-[11px]">
                        <span
                          className={`px-2 py-0.5 rounded-full border ${
                            existsAlready
                              ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-200'
                              : 'bg-violet-500/15 border-violet-400/30 text-violet-200'
                          }`}
                        >
                          {existsAlready ? 'Matches Existing Pin' : '+ Will Auto-Create Pin'}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-white/10 text-slate-200 font-medium">
                          {activeCount} photo{activeCount === 1 ? '' : 's'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-6 py-3.5 border-t border-white/10 bg-slate-950/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="text-xs text-slate-400">
            Converts all images to crisp WebP, indexes 48-dim AI vision vectors &amp; connects new
            rooms automatically.
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={importing}
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-300"
            >
              Close
            </button>
            <button
              type="button"
              disabled={importing || stats.enabledFiles === 0}
              onClick={() => void runBatchImport()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-500 to-cyan-500 hover:from-indigo-400 hover:to-cyan-400 disabled:opacity-40 text-xs font-bold text-slate-950 shadow-lg"
            >
              {importing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Upload className="w-4 h-4" />
              )}
              Import {stats.enabledFiles} Photo{stats.enabledFiles === 1 ? '' : 's'} Into Venue
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// TOOL #4: EXIF TIMESTAMP "TIME-WALK" PHOTO INTERPOLATOR
// ============================================================================

export interface ExifTimeWalkInterpolatorModalProps {
  open: boolean;
  onClose: () => void;
  slug: string;
  graph: Graph;
  onUploaded: () => Promise<void>;
}

function formatClock(tsMs: number): string {
  const d = new Date(tsMs);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function ExifTimeWalkInterpolatorModal({
  open,
  onClose,
  slug,
  graph,
  onUploaded,
}: ExifTimeWalkInterpolatorModalProps) {
  const [levelFilter, setLevelFilter] = useState<number | 'all'>('all');
  const [slots, setSlots] = useState<TimeWalkPhotoSlot[]>([]);
  const [analyzing, setAnalyzing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [progressText, setProgressText] = useState('');
  const [doneMsg, setDoneMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const levels = useMemo(
    () => Array.from(new Set(graph.nodes.map((n) => n.level))).sort((a, b) => a - b),
    [graph.nodes],
  );

  const selectableNodes = useMemo(() => {
    const list =
      levelFilter === 'all'
        ? graph.nodes
        : graph.nodes.filter((n) => n.level === levelFilter);
    return [...(list.length > 0 ? list : graph.nodes)].sort(
      (a, b) => a.level - b.level || a.name.localeCompare(b.name),
    );
  }, [graph.nodes, levelFilter]);

  useEffect(() => {
    return () => {
      for (const s of slots) {
        if (s.previewUrl) URL.revokeObjectURL(s.previewUrl);
      }
    };
  }, [slots]);

  const handleFilesSelected = async (fileList: FileList | File[] | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    setAnalyzing(true);
    setDoneMsg(null);
    setProgressPct(5);
    setProgressText('Extracting EXIF timestamps & scanning door signs...');
    try {
      const computed = await computeTimeWalkPhotoInterpolation(
        files,
        graph,
        levelFilter,
        (pct, text) => {
          setProgressPct(pct);
          setProgressText(text);
        },
      );
      setSlots(computed);
    } finally {
      setAnalyzing(false);
    }
  };

  const handleAssignNode = (slotId: string, newNodeId: string, pinAsAnchor: boolean) => {
    setSlots((prev) => {
      const updated = prev.map((s) =>
        s.id === slotId
          ? {
              ...s,
              assignedNodeId: newNodeId,
              matchKind: pinAsAnchor ? ('ocr-anchor' as const) : s.matchKind,
            }
          : s,
      );
      return pinAsAnchor ? reinterpolateTimeWalkSlots(updated, graph) : updated;
    });
  };

  const handleUploadAll = async () => {
    if (slots.length === 0) return;
    setUploading(true);
    setDoneMsg(null);
    try {
      const byNode = new Map<string, File[]>();
      for (const s of slots) {
        const list = byNode.get(s.assignedNodeId) ?? [];
        list.push(s.file);
        byNode.set(s.assignedNodeId, list);
      }

      let done = 0;
      const entries = Array.from(byNode.entries());
      for (let i = 0; i < entries.length; i++) {
        const [nodeId, files] = entries[i];
        const nodeName = graph.nodes.find((n) => n.id === nodeId)?.name || nodeId;
        setProgressText(`Uploading ${files.length} photo(s) to ${nodeName}...`);
        await uploadAdminPhotos(slug, nodeId, files, null, true);
        done += files.length;
        setProgressPct(Math.round((done / slots.length) * 100));
      }

      await onUploaded();
      setDoneMsg(
        `Uploaded ${done} chronological walk photos across ${entries.length} corridor/room locations!`,
      );
    } finally {
      setUploading(false);
    }
  };

  if (!open) return null;

  const anchorCount = slots.filter((s) => s.matchKind === 'ocr-anchor').length;
  const interpCount = slots.filter((s) => s.matchKind === 'time-interpolated').length;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/80 backdrop-blur-sm p-0 sm:p-4">
      <div className="relative w-full max-w-4xl max-h-[92dvh] flex flex-col rounded-t-3xl sm:rounded-3xl border border-cyan-500/30 bg-slate-900 text-white shadow-2xl overflow-hidden safe-bottom-bar">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-white/10 bg-gradient-to-r from-cyan-500/15 via-teal-500/10 to-transparent">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-cyan-500/20 border border-cyan-400/30 flex items-center justify-center text-cyan-300">
              <Clock className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display text-lg font-bold text-white">
                EXIF Timestamp &ldquo;Time-Walk&rdquo; Photo Interpolator
              </h2>
              <p className="text-xs text-slate-300">
                Walk a corridor snapping photos continuously — OCR anchors labeled doors and
                auto-interpolates blank hallway shots by capture timestamp!
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={analyzing || uploading}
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
            multiple
            className="hidden"
            onChange={(e) => {
              void handleFilesSelected(e.target.files);
              e.target.value = '';
            }}
          />

          <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-2xl bg-white/[0.03] border border-white/10">
            <div className="flex items-center gap-2.5">
              <span className="text-xs text-slate-300 font-medium">Walk Floor Filter:</span>
              <select
                value={String(levelFilter)}
                onChange={(e) =>
                  setLevelFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))
                }
                className="px-3 py-1.5 rounded-xl bg-slate-950 border border-white/10 text-xs text-white"
              >
                <option value="all">All Floors ({graph.nodes.length} pins)</option>
                {levels.map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {lvl === 0 ? 'Ground Floor (0)' : `Floor ${lvl}`}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              disabled={analyzing || uploading}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-bold shadow-lg shadow-cyan-500/20"
            >
              <RouteIcon className="w-4 h-4" />
              Select Sequential Walk Photos
            </button>
          </div>

          {(analyzing || uploading) && (
            <div className="p-4 rounded-2xl bg-cyan-500/10 border border-cyan-400/30 space-y-2">
              <div className="flex items-center justify-between text-xs text-cyan-200">
                <span className="flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {progressText}
                </span>
                <span className="font-mono">{progressPct}%</span>
              </div>
              <div className="h-2 rounded-full bg-slate-950 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-cyan-400 to-emerald-400 transition-all"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          )}

          {doneMsg && (
            <div className="p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-400/30 text-xs text-emerald-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />
              <span>{doneMsg}</span>
            </div>
          )}

          {slots.length === 0 && !analyzing && (
            <div
              onClick={() => fileInputRef.current?.click()}
              className="cursor-pointer rounded-2xl border-2 border-dashed border-white/15 hover:border-cyan-400/50 bg-white/[0.02] p-8 text-center transition"
            >
              <Sparkles className="w-8 h-8 text-cyan-300 mx-auto mb-2" />
              <div className="text-sm font-semibold text-white">
                Pick 3–100 sequential hallway photos from your phone or camera
              </div>
              <p className="text-xs text-slate-400 mt-1 max-w-xl mx-auto">
                Example: Photo #1 shows &ldquo;Room 101&rdquo; at 10:02:10, Photos #2–#4 are plain
                corridors at 10:02:25–10:02:50, and Photo #5 shows &ldquo;Room 108&rdquo; at
                10:03:05. Time-Walk automatically places #2–#4 onto intermediate rooms along the
                shortest path!
              </p>
            </div>
          )}

          {slots.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-emerald-200 font-semibold">
                    {anchorCount} Door-Sign Anchor{anchorCount === 1 ? '' : 's'}
                  </span>
                  <span className="px-2.5 py-1 rounded-full bg-cyan-500/15 border border-cyan-400/30 text-cyan-200 font-semibold">
                    {interpCount} Shortest-Path Interpolated
                  </span>
                  <span className="text-slate-400">
                    Tip: Change any room &amp; click &ldquo;Pin Anchor&rdquo; to re-interpolate
                    neighbors!
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSlots((prev) => reinterpolateTimeWalkSlots(prev, graph))}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-cyan-300"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Re-Interpolate Path
                </button>
              </div>

              <div className="max-h-80 overflow-y-auto space-y-2 pr-1">
                {slots.map((slot, idx) => (
                  <div
                    key={slot.id}
                    className="p-2.5 rounded-2xl bg-white/[0.03] border border-white/10 flex flex-wrap items-center gap-3"
                  >
                    <div className="w-7 text-center font-mono text-xs text-slate-400">
                      #{idx + 1}
                    </div>
                    {slot.previewUrl ? (
                      <img
                        src={slot.previewUrl}
                        alt={slot.file.name}
                        className="w-14 h-14 rounded-xl object-cover border border-white/10 shrink-0"
                      />
                    ) : (
                      <div className="w-14 h-14 rounded-xl bg-slate-800 shrink-0" />
                    )}

                    <div className="flex-1 min-w-[170px]">
                      <div className="text-xs font-semibold text-white truncate">
                        {slot.file.name}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[11px]">
                        <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">
                          {formatClock(slot.timestampMs)} ({slot.timeSource})
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full border font-medium ${
                            slot.matchKind === 'ocr-anchor'
                              ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-200'
                              : slot.matchKind === 'time-interpolated'
                                ? 'bg-cyan-500/15 border-cyan-400/30 text-cyan-200'
                                : 'bg-indigo-500/15 border-indigo-400/30 text-indigo-200'
                          }`}
                        >
                          {slot.matchKind === 'ocr-anchor'
                            ? 'Anchor'
                            : slot.matchKind === 'time-interpolated'
                              ? 'Time-Interpolated'
                              : 'Nearest Anchor'}
                        </span>
                        {slot.ocrTokens.length > 0 && (
                          <span className="text-amber-300 truncate max-w-[160px]">
                            OCR: {slot.ocrTokens.slice(0, 3).join(' ')}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <MapPin className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
                      <select
                        value={slot.assignedNodeId}
                        onChange={(e) => handleAssignNode(slot.id, e.target.value, false)}
                        className="max-w-[200px] px-2.5 py-1.5 rounded-xl bg-slate-950 border border-white/15 text-xs text-white"
                      >
                        {selectableNodes.map((n) => (
                          <option key={n.id} value={n.id}>
                            [L{n.level}] {n.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => handleAssignNode(slot.id, slot.assignedNodeId, true)}
                        title="Pin this frame as a fixed anchor and re-interpolate middle hallway frames"
                        className={`px-2 py-1 rounded-lg text-[11px] font-semibold border ${
                          slot.matchKind === 'ocr-anchor'
                            ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-200'
                            : 'bg-white/5 hover:bg-white/10 border-white/10 text-slate-300'
                        }`}
                      >
                        Pin Anchor
                      </button>
                      <button
                        type="button"
                        onClick={() => setSlots((prev) => prev.filter((s) => s.id !== slot.id))}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/10"
                        title="Remove photo"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-white/10 bg-slate-950/60 flex items-center justify-between gap-3">
          <div className="text-xs text-slate-400">
            Interpolates along walkable graph edges (with spatial straight-line fallback).
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={uploading}
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-300"
            >
              Close
            </button>
            <button
              type="button"
              disabled={uploading || analyzing || slots.length === 0}
              onClick={() => void handleUploadAll()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-cyan-400 to-emerald-400 hover:from-cyan-300 hover:to-emerald-300 disabled:opacity-40 text-xs font-bold text-slate-950 shadow-lg"
            >
              {uploading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Upload className="w-4 h-4" />
              )}
              Upload {slots.length} Photo{slots.length === 1 ? '' : 's'} Along Walk Path
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
