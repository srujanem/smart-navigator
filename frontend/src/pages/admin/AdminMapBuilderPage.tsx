import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Building2,
  Camera,
  CheckCircle2,
  Compass,
  Copy,
  Crosshair,
  Film,
  Flame,
  GitCommit,
  Globe,
  Grid,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Loader2,
  Lock,
  MapPin,
  MousePointer,
  MousePointerClick,
  Navigation,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Ruler,
  Save,
  ScanText,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  Video,
  Wand2,
  X,
} from 'lucide-react';
import {
  analyzeImageQualityGate,
  applySmartHdrRescue,
  autoConnectAdminGraph,
  autoMapAdminDataset,
  autoPlotBlueprintRooms,
  calibrateAdminVenueScale,
  cleanAdminVenueData,
  computeRoute,
  createAdminBuilding,
  createAdminEdge,
  createAdminFloor,
  createAdminNode,
  deleteAdminEdge,
  deleteAdminNode,
  deleteAdminPhoto,
  deleteAdminVenue,
  getAdminDataset,
  getVenue,
  getVenueGraph,
  mapCorridorWalkVideo,
  mediaUrl,
  promoteAdminPhotoCover,
  removeFloorBlueprint,
  replaceAdminPhotoFile,
  rotateAdminPhoto90,
  updateAdminBuilding,
  updateAdminEdge,
  updateAdminEdgeDistance,
  updateAdminNode,
  updateAdminPhoto,
  updateAdminVenue,
  updateFloorBlueprintTransform,
  uploadAdminPhotos,
  uploadAdminVenueCover,
  uploadFloorBlueprint,
} from '../../lib/api';
import { isImageFile, isVideoFile, stitchMultiplePhotosTo360 } from '../../lib/panorama360';
import { extractSignboardTextFromImage } from '../../lib/visionEngine';
import { estimateWalkSteps, formatEta, formatLevel } from '../../lib/locationStore';
import { FloorPlan2D } from '../../components/FloorPlan2D';
import { Camera360CaptureModal } from '../../components/Camera360CaptureModal';
import { CorridorWalkVideoModal } from '../../components/CorridorWalkVideoModal';
import { HotspotEditorModal } from '../../components/AdminSmartToolsModals';
import { SmartBulkOcrSortModal } from '../../components/DatasetSmartModals';
import {
  BlueprintOcrScannerModal,
  CopyFloorModal,
  MapHealthCheckModal,
} from '../../components/MapStudioPowerModals';
import { PhotoStudioEditorModal } from '../../components/PhotoStudioEditorModal';
import { runVenueMapHealthCheck, type MapHealthIssue } from '../../lib/mapHealthCheck';
import { ErrorState } from '../../components/ErrorState';
import { useAdminVenue } from './adminVenueContext';
import type {
  BlueprintTransform,
  CoverageLevel,
  DatasetNode,
  DatasetResponse,
  EdgeKind,
  GEdge,
  GNode,
  Graph,
  Route,
  RouteProfile,
  VenueDetail,
} from '../../lib/types';

const NODE_KINDS = [
  { value: 'room', label: 'Room / Clinic / Lab' },
  { value: 'corridor', label: 'Corridor / Junction (Waypoint)' },
  { value: 'entrance', label: 'Main Entrance / Gate' },
  { value: 'exit', label: 'Emergency / Fire Exit' },
  { value: 'emergency', label: 'Emergency Ward / Trauma' },
  { value: 'lift', label: 'Elevator / Lift Shaft' },
  { value: 'stairs', label: 'Staircase' },
  { value: 'washroom', label: 'Washroom / Restroom' },
  { value: 'pharmacy', label: 'Pharmacy / Dispensary' },
  { value: 'reception', label: 'Reception / Help Desk' },
  { value: 'cafeteria', label: 'Cafeteria / Food Court' },
];

const QUICK_STAMP_PALETTE: {
  kind: string;
  emoji: string;
  label: string;
  prefix: string;
  category: string;
  isPlace: boolean;
}[] = [
  { kind: 'room', emoji: '🚪', label: 'Room', prefix: 'Room', category: 'rooms', isPlace: true },
  { kind: 'lift', emoji: '🛗', label: 'Lift', prefix: 'Lift', category: 'transit', isPlace: true },
  { kind: 'stairs', emoji: '🪜', label: 'Stairs', prefix: 'Stairs', category: 'transit', isPlace: true },
  { kind: 'washroom', emoji: '🚻', label: 'Washroom', prefix: 'Washroom', category: 'facilities', isPlace: true },
  { kind: 'entrance', emoji: '🏛️', label: 'Entrance', prefix: 'Entrance', category: 'entrance', isPlace: true },
  { kind: 'exit', emoji: '🚨', label: 'Exit', prefix: 'Emergency Exit', category: 'safety', isPlace: true },
];

const COMPASS_HEADINGS: { label: string; value: string }[] = [
  { label: 'Auto / Unspecified', value: '' },
  { label: '0° North (Up on Plan)', value: '0' },
  { label: '45° North-East', value: '45' },
  { label: '90° East (Right on Plan)', value: '90' },
  { label: '135° South-East', value: '135' },
  { label: '180° South (Down on Plan)', value: '180' },
  { label: '225° South-West', value: '225' },
  { label: '270° West (Left on Plan)', value: '270' },
  { label: '315° North-West', value: '315' },
];

interface QueuedPhotoStamp {
  id: string;
  file: File;
  previewUrl: string;
  suggestedName: string;
  kind: string;
  ocrHint: string;
}

type UndoAction =
  | { type: 'move_node'; nodeId: string; prevX: number; prevY: number; label: string }
  | { type: 'create_node'; nodeId: string; label: string }
  | { type: 'create_edge'; edgeId: string; label: string };

function deriveRoomNameFromFilename(filename: string, fallbackIndex: number): string {
  const stem = filename
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const isGeneric =
    /^(img|dsc|pxl|photo|image|vid|whatsapp|snap|screenshot|capture)\b/i.test(stem) ||
    stem.length < 2;
  if (isGeneric) {
    return `Room ${fallbackIndex}`;
  }
  return stem.replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 36);
}

export const AdminMapBuilderPage: React.FC = () => {
  const { selectedSlug, refreshVenues } = useAdminVenue();
  const [searchParams, setSearchParams] = useSearchParams();

  const coverInputRef = useRef<HTMLInputElement>(null);
  const blueprintInputRef = useRef<HTMLInputElement>(null);
  const newNodeGalleryRef = useRef<HTMLInputElement>(null);
  const newNodeCameraRef = useRef<HTMLInputElement>(null);
  const inspectorPhotoRef = useRef<HTMLInputElement>(null);
  const inspectorCameraRef = useRef<HTMLInputElement>(null);
  const inspectorStitchRef = useRef<HTMLInputElement>(null);
  const quickReplacePhotoRef = useRef<HTMLInputElement>(null);
  const photoStampInputRef = useRef<HTMLInputElement>(null);
  const newPinFormRef = useRef<HTMLDivElement>(null);
  const [replaceTargetPhotoId, setReplaceTargetPhotoId] = useState<string | null>(null);

  const [venue, setVenue] = useState<VenueDetail | null>(null);
  const [graph, setGraph] = useState<Graph | null>(null);
  const [dataset, setDataset] = useState<DatasetResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Active Building / Floor
  const [selectedBuildingId, setSelectedBuildingId] = useState<string>('');
  const [selectedLevel, setSelectedLevel] = useState<number>(0);

  // Editor Canvas Mode
  const [editorMode, setEditorMode] = useState<'select' | 'add_node' | 'draw_corridor' | 'connect'>('select');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [connectFromNodeId, setConnectFromNodeId] = useState<string | null>(null);
  const [corridorChainNodeId, setCorridorChainNodeId] = useState<string | null>(null);

  // Undo History Stack (Ctrl+Z)
  const [undoStack, setUndoStack] = useState<UndoAction[]>([]);

  // Visual Map Overlays & Precision Aids
  const [showCoverageHeatmap, setShowCoverageHeatmap] = useState(false);
  const [showGridOverlay, setShowGridOverlay] = useState(false);
  const [showEdgeDistances, setShowEdgeDistances] = useState(true);
  const [gridStep, setGridStep] = useState<number>(2);
  const [autoHdrRescue, setAutoHdrRescue] = useState(true);
  const [pinSearchQuery, setPinSearchQuery] = useState('');

  // Live Route Simulator inside Map Builder
  const [showRouteTester, setShowRouteTester] = useState(false);
  const [testRouteFrom, setTestRouteFrom] = useState('');
  const [testRouteTo, setTestRouteTo] = useState('');
  const [testRouteProfile, setTestRouteProfile] = useState<RouteProfile>('walk');
  const [testedRoute, setTestedRoute] = useState<Route | null>(null);
  const [testingRoute, setTestingRoute] = useState(false);

  // Blueprint Alignment & Calibration Studio
  const [showBlueprintCalibrator, setShowBlueprintCalibrator] = useState(false);

  // Batch Wing / Corridor & Room Row Generator
  const [showBatchGenerator, setShowBatchGenerator] = useState(false);
  const [batchPrefix, setBatchPrefix] = useState('Room');
  const [batchStartNum, setBatchStartNum] = useState('101');
  const [batchCount, setBatchCount] = useState('5');
  const [batchStepNum, setBatchStepNum] = useState('1');
  const [batchSpacingM, setBatchSpacingM] = useState('10');
  const [batchLayout, setBatchLayout] = useState<'horizontal' | 'vertical' | 'double_corridor'>(
    'double_corridor',
  );
  const [batchIncludeCorridor, setBatchIncludeCorridor] = useState(true);

  // Sequential Photo-Pin Stamper ("Click on Floorplan to Stamp Queued Room Photos!")
  const [photoStampQueue, setPhotoStampQueue] = useState<QueuedPhotoStamp[]>([]);
  const [preparingPhotoStamps, setPreparingPhotoStamps] = useState(false);

  // Smart Modals accessible directly in Map Builder
  const [smartSortModalOpen, setSmartSortModalOpen] = useState(false);
  const [walkVideoModalOpen, setWalkVideoModalOpen] = useState(false);
  const [hotspotRoom, setHotspotRoom] = useState<DatasetNode | null>(null);
  const [blueprintOcrModalOpen, setBlueprintOcrModalOpen] = useState(false);
  const [copyFloorModalOpen, setCopyFloorModalOpen] = useState(false);
  const [studioPhotoTarget, setStudioPhotoTarget] = useState<{
    photoId: string;
    nodeId: string;
    roomName: string;
    photoUrl: string;
    ocrText?: string;
  } | null>(null);
  const [healthModalOpen, setHealthModalOpen] = useState(false);
  const [fixingHealthId, setFixingHealthId] = useState<string | null>(null);

  // Edge Connector Settings
  const [edgeKind, setEdgeKind] = useState<EdgeKind>('walk');
  const [edgeAccessible, setEdgeAccessible] = useState<boolean>(true);
  const [edgeStretcherOk, setEdgeStretcherOk] = useState<boolean>(true);
  const [crossFloorTargetId, setCrossFloorTargetId] = useState<string>('');

  // Quick Add-Node Drawer (when clicking on canvas in add_node mode)
  const [pendingCoords, setPendingCoords] = useState<{ x: number; y: number } | null>(null);
  const [newNodeName, setNewNodeName] = useState('');
  const [newNodeKind, setNewNodeKind] = useState('room');
  const [newNodeCategory, setNewNodeCategory] = useState('general');
  const [newNodeKeywords, setNewNodeKeywords] = useState('');
  const [newNodeIsPlace, setNewNodeIsPlace] = useState(true);
  const [newNodeFiles, setNewNodeFiles] = useState<{ file: File; preview: string; isVid: boolean }[]>([]);
  const [stitchNewNode360, setStitchNewNode360] = useState(false);
  const [newNodeHeading, setNewNodeHeading] = useState('');
  const [creatingNode, setCreatingNode] = useState(false);

  // Selected Node Edit Form (including exact X/Y & Floor reassignment + Photo Gallery!)
  const [editName, setEditName] = useState('');
  const [editKind, setEditKind] = useState('room');
  const [editCategory, setEditCategory] = useState('');
  const [editKeywords, setEditKeywords] = useState('');
  const [editIsPlace, setEditIsPlace] = useState(true);
  const [editX, setEditX] = useState('0');
  const [editY, setEditY] = useState('0');
  const [editFloorId, setEditFloorId] = useState('');
  const [savingNode, setSavingNode] = useState(false);
  const [inspectorHeading, setInspectorHeading] = useState('');
  const [uploadingPhotos, setUploadingPhotos] = useState(false);
  const [uploadProgressText, setUploadProgressText] = useState<string | null>(null);
  const [inspectorPanoYaw, setInspectorPanoYaw] = useState(50);
  const inspectorDragRef = useRef<{ startX: number; initYaw: number } | null>(null);

  // Selected Edge Edit Form
  const [edgeDistDraft, setEdgeDistDraft] = useState<string>('');
  const [edgeDistUnit, setEdgeDistUnit] = useState<'meters' | 'steps'>('meters');
  const [editEdgeKind, setEditEdgeKind] = useState<EdgeKind>('walk');
  const [editEdgeAccessible, setEditEdgeAccessible] = useState<boolean>(true);
  const [editEdgeStretcher, setEditEdgeStretcher] = useState<boolean>(true);

  // Add / Edit Building & Add Floor Modals
  const [showAddBuilding, setShowAddBuilding] = useState(false);
  const [showEditBuilding, setShowEditBuilding] = useState(false);
  const [bldgName, setBldgName] = useState('');
  const [bldgW, setBldgW] = useState('60');
  const [bldgD, setBldgD] = useState('42');
  const [bldgX, setBldgX] = useState('0');
  const [bldgY, setBldgY] = useState('0');
  const [editBldgName, setEditBldgName] = useState('');
  const [editBldgW, setEditBldgW] = useState('60');
  const [editBldgD, setEditBldgD] = useState('42');
  const [editBldgX, setEditBldgX] = useState('0');
  const [editBldgY, setEditBldgY] = useState('0');

  const [showAddFloor, setShowAddFloor] = useState(false);
  const [floorLevel, setFloorLevel] = useState('1');
  const [floorName, setFloorName] = useState('');

  const [busyAction, setBusyAction] = useState(false);
  const [camera360Open, setCamera360Open] = useState(false);
  const [mobileMapToolsOpen, setMobileMapToolsOpen] = useState(false);

  // 2-Point Map Scale Calibration
  const [showScaleCalibrator, setShowScaleCalibrator] = useState(false);
  const [calNodeA, setCalNodeA] = useState<string>('');
  const [calNodeB, setCalNodeB] = useState<string>('');
  const [calValue, setCalValue] = useState<string>('20');
  const [calUnit, setCalUnit] = useState<'meters' | 'steps'>('meters');
  const [calScope, setCalScope] = useState<'floor' | 'all'>('all');

  // Touch-First Drag & Drop Studio State
  const [snapToGrid, setSnapToGrid] = useState(true);
  const [autoLinkDropped, setAutoLinkDropped] = useState(true);
  const [activeStampKind, setActiveStampKind] = useState<string | null>(null);
  const [touchDraggingStamp, setTouchDraggingStamp] = useState<{
    kind: string;
    label: string;
    emoji: string;
    startX: number;
    startY: number;
    clientX: number;
    clientY: number;
    moved: boolean;
  } | null>(null);
  const touchDragSuppressClickRef = useRef<number>(0);
  const [quickRenameOpen, setQuickRenameOpen] = useState(false);
  const [quickRenameValue, setQuickRenameValue] = useState('');

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3800);
  }, []);

  const pushUndo = useCallback((action: UndoAction) => {
    setUndoStack((prev) => [action, ...prev].slice(0, 20));
  }, []);

  const loadMapBundle = useCallback(
    async (silent = false) => {
      if (!selectedSlug) {
        setLoading(false);
        return;
      }
      if (!silent) setLoading(true);
      setError(null);
      try {
        const [v, g, ds] = await Promise.all([
          getVenue(selectedSlug),
          getVenueGraph(selectedSlug),
          getAdminDataset(selectedSlug),
        ]);
        setVenue(v);
        setGraph(g);
        setDataset(ds);
        if (v.buildings.length > 0) {
          setSelectedBuildingId((prev) =>
            prev && v.buildings.some((b) => b.id === prev) ? prev : v.buildings[0].id,
          );
          const allLvls = v.buildings.flatMap((b) => b.floors.map((f) => f.level));
          if (allLvls.length > 0) {
            setSelectedLevel((prev) => (allLvls.includes(prev) ? prev : allLvls[0]));
          }
        }
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Unable to load venue map builder.',
        );
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [selectedSlug],
  );

  useEffect(() => {
    void loadMapBundle();
  }, [loadMapBundle]);

  // Honor deep-link `?node=<id>` from Dataset Studio Room Cards!
  useEffect(() => {
    const deepNodeId = searchParams.get('node');
    if (!deepNodeId || !graph || !venue) return;
    const found = graph.nodes.find((n) => n.id === deepNodeId);
    if (found) {
      setSelectedNodeId(found.id);
      setSelectedLevel(found.level);
      if (found.building_id && venue.buildings.some((b) => b.id === found.building_id)) {
        setSelectedBuildingId(found.building_id);
      }
      setEditorMode('select');
      const next = new URLSearchParams(searchParams);
      next.delete('node');
      setSearchParams(next, { replace: true });
    }
  }, [graph, venue, searchParams, setSearchParams]);

  // Clean up object URLs on unmount
  useEffect(() => {
    return () => {
      newNodeFiles.forEach((f) => {
        if (f.preview) URL.revokeObjectURL(f.preview);
      });
      photoStampQueue.forEach((q) => {
        if (q.previewUrl) URL.revokeObjectURL(q.previewUrl);
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeBuilding = useMemo(
    () =>
      venue?.buildings.find((b) => b.id === selectedBuildingId) ??
      venue?.buildings[0] ??
      null,
    [venue, selectedBuildingId],
  );

  useEffect(() => {
    if (!activeBuilding) return;
    setEditBldgName(activeBuilding.name);
    setEditBldgW(String(activeBuilding.w));
    setEditBldgD(String(activeBuilding.d));
    setEditBldgX(String(activeBuilding.x));
    setEditBldgY(String(activeBuilding.y));
  }, [activeBuilding]);

  const activeFloor = useMemo(() => {
    if (!activeBuilding) return null;
    return (
      activeBuilding.floors.find((f) => f.level === selectedLevel) ??
      activeBuilding.floors[0] ??
      null
    );
  }, [activeBuilding, selectedLevel]);

  const allVenueFloors = useMemo(() => {
    if (!venue) return [];
    const list: {
      buildingId: string;
      buildingName: string;
      floorId: string;
      level: number;
      label: string;
      hasBlueprint: boolean;
    }[] = [];
    for (const b of venue.buildings) {
      for (const f of b.floors.slice().sort((a, c) => a.level - c.level)) {
        list.push({
          buildingId: b.id,
          buildingName: b.name,
          floorId: f.id,
          level: f.level,
          hasBlueprint: Boolean(f.blueprint_url),
          label:
            venue.buildings.length > 1
              ? `${b.name} · ${formatLevel(f.level, f.name)}`
              : formatLevel(f.level, f.name),
        });
      }
    }
    return list;
  }, [venue]);

  // Ensure a floor exists on `activeBuilding` for `selectedLevel` before placing pins!
  const ensureTargetFloorOnActiveBuilding = useCallback(async () => {
    if (!selectedSlug || !activeBuilding) return null;
    const match = activeBuilding.floors.find((f) => f.level === selectedLevel);
    if (match) return { building: activeBuilding, floor: match };
    const createdFloor = await createAdminFloor(selectedSlug, {
      building_id: activeBuilding.id,
      level: selectedLevel,
      name: formatLevel(selectedLevel),
    });
    return { building: activeBuilding, floor: createdFloor };
  }, [selectedSlug, activeBuilding, selectedLevel]);

  const selectedNode = useMemo(
    () => (selectedNodeId ? graph?.nodes.find((n) => n.id === selectedNodeId) ?? null : null),
    [graph, selectedNodeId],
  );

  const selectedDatasetNode = useMemo(
    () =>
      selectedNodeId
        ? dataset?.nodes.find((dn) => dn.node_id === selectedNodeId) ?? null
        : null,
    [dataset, selectedNodeId],
  );

  const selectedEdge = useMemo(
    () => (selectedEdgeId ? graph?.edges.find((e) => e.id === selectedEdgeId) ?? null : null),
    [graph, selectedEdgeId],
  );

  const coverageByNode = useMemo<Record<string, CoverageLevel> | undefined>(() => {
    if (!showCoverageHeatmap || !dataset) return undefined;
    const map: Record<string, CoverageLevel> = {};
    for (const dn of dataset.nodes) {
      map[dn.node_id] = dn.coverage;
    }
    return map;
  }, [showCoverageHeatmap, dataset]);

  // Sync edit form whenever selectedNode changes
  useEffect(() => {
    if (!selectedNode) return;
    setEditName(selectedNode.name);
    setEditKind(selectedNode.kind);
    setEditCategory(selectedNode.category || '');
    setEditKeywords(selectedNode.keywords || '');
    setEditIsPlace(selectedNode.is_place);
    setEditX(String(Math.round(selectedNode.x * 10) / 10));
    setEditY(String(Math.round(selectedNode.y * 10) / 10));
    setEditFloorId(selectedNode.floor_id || '');
  }, [selectedNode]);

  // Sync edge edit form whenever selectedEdge changes
  useEffect(() => {
    if (!selectedEdge) return;
    setEdgeDistUnit('meters');
    setEdgeDistDraft(String(Math.round(selectedEdge.distance * 10) / 10));
    setEditEdgeKind(selectedEdge.kind);
    setEditEdgeAccessible(selectedEdge.accessible);
    setEditEdgeStretcher(selectedEdge.stretcher_ok ?? selectedEdge.accessible);
  }, [selectedEdge]);

  // Undo last action handler + Ctrl+Z keyboard shortcut
  const handleUndoLastAction = useCallback(async () => {
    if (!selectedSlug || undoStack.length === 0 || busyAction) return;
    const [top, ...rest] = undoStack;
    setUndoStack(rest);
    setBusyAction(true);
    try {
      if (top.type === 'move_node') {
        await updateAdminNode(top.nodeId, { x: top.prevX, y: top.prevY });
      } else if (top.type === 'create_node') {
        await deleteAdminNode(top.nodeId);
        if (selectedNodeId === top.nodeId) setSelectedNodeId(null);
      } else if (top.type === 'create_edge') {
        await deleteAdminEdge(top.edgeId);
        if (selectedEdgeId === top.edgeId) setSelectedEdgeId(null);
      }
      await loadMapBundle(true);
      await refreshVenues();
      showToast(`Undid: ${top.label}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not undo action.');
    } finally {
      setBusyAction(false);
    }
  }, [selectedSlug, undoStack, busyAction, selectedNodeId, selectedEdgeId, loadMapBundle, refreshVenues, showToast]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey && !isInput) {
        if (undoStack.length > 0) {
          e.preventDefault();
          void handleUndoLastAction();
        }
      }
      if (e.key === 'Escape' && !isInput) {
        setActiveStampKind(null);
        setConnectFromNodeId(null);
        setCorridorChainNodeId(null);
        setPendingCoords(null);
        setEditorMode((cur) => (cur === 'draw_corridor' ? 'select' : cur));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [undoStack.length, handleUndoLastAction]);

  // Helper: Pre-process files through optional Smart HDR Rescue & multi-photo 360° stitch
  const prepareFilesForUpload = useCallback(
    async (
      rawFiles: File[],
      roomLabel: string,
      stitch360 = false,
      onStage?: (txt: string) => void,
    ): Promise<{ files: File[]; rescuedCount: number }> => {
      let rescuedCount = 0;
      const checked: File[] = [];
      for (const f of rawFiles) {
        if (autoHdrRescue && isImageFile(f) && !stitch360) {
          onStage?.(`Checking exposure & clarity (${f.name})...`);
          const q = await analyzeImageQualityGate(f);
          if (!q.passed && q.canAutoFix) {
            onStage?.(`Auto-fixing dark/glare lighting (${f.name})...`);
            checked.push(await applySmartHdrRescue(f));
            rescuedCount++;
            continue;
          }
        }
        checked.push(f);
      }
      if (stitch360 && checked.filter(isImageFile).length >= 2) {
        const cleanStem = roomLabel.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24) || 'room';
        const pano = await stitchMultiplePhotosTo360(checked, cleanStem, (_pct, st) =>
          onStage?.(st),
        );
        return { files: [pano.file], rescuedCount };
      }
      return { files: checked, rescuedCount };
    },
    [autoHdrRescue],
  );

  // Upload files directly to any node (used by Selected Pin Inspector, Drag-Drop onto Pin, Ctrl+V Paste, and 360° Camera!)
  const uploadFilesToTargetNode = useCallback(
    async (targetNode: GNode, incomingFiles: File[], stitch360 = false) => {
      if (!selectedSlug || incomingFiles.length === 0) return;
      const valid = incomingFiles.filter((f) => isImageFile(f) || isVideoFile(f));
      if (valid.length === 0) {
        showToast('Please select valid image or video files.');
        return;
      }

      setUploadingPhotos(true);
      setUploadProgressText(stitch360 ? 'Stitching 360° panorama...' : 'Optimizing & indexing...');
      try {
        const { files: readyFiles, rescuedCount } = await prepareFilesForUpload(
          valid,
          targetNode.name,
          stitch360,
          (st) => setUploadProgressText(st),
        );
        const parsedHeading = inspectorHeading !== '' ? Number(inspectorHeading) : null;
        const res = await uploadAdminPhotos(
          selectedSlug,
          targetNode.id,
          readyFiles,
          parsedHeading,
          true,
          (_pct, stage) => setUploadProgressText(stage),
        );
        await loadMapBundle(true);
        await refreshVenues();
        setSelectedNodeId(targetNode.id);
        if (res.accepted.length > 0) {
          showToast(
            `Saved ${res.accepted.length} ${
              stitch360 || res.accepted[0]?.media_type === 'video' ? '360° panorama' : 'photo'
            }${res.accepted.length > 1 ? 's' : ''} to ${targetNode.name}${
              rescuedCount > 0 ? ` (✨ HDR-rescued ${rescuedCount})` : '!'
            }`,
          );
        } else if (res.rejected.length > 0) {
          showToast(`Upload rejected: ${res.rejected[0].reason}`);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Photo upload failed.');
      } finally {
        setUploadingPhotos(false);
        setUploadProgressText(null);
      }
    },
    [selectedSlug, inspectorHeading, prepareFilesForUpload, loadMapBundle, refreshVenues, showToast],
  );

  // Replace a specific room photo in-place (instantly updates blueprint thumbnail, OCR & visual descriptor!)
  const replacePhotoWithFile = useCallback(
    async (photoId: string, targetNode: GNode, rawFile: File) => {
      if (!selectedSlug) return;
      if (!isImageFile(rawFile) && !isVideoFile(rawFile)) {
        showToast('Please choose a valid image file to replace this room photo.');
        return;
      }
      setUploadingPhotos(true);
      setUploadProgressText(`Replacing image for ${targetNode.name}...`);
      try {
        let readyFile = rawFile;
        if (isImageFile(rawFile)) {
          const { files } = await prepareFilesForUpload(
            [rawFile],
            targetNode.name,
            false,
            (st) => setUploadProgressText(st),
          );
          if (files[0]) readyFile = files[0];
        }
        await replaceAdminPhotoFile(selectedSlug, photoId, targetNode.id, readyFile);
        await loadMapBundle(true);
        await refreshVenues();
        setSelectedNodeId(targetNode.id);
        showToast(`Replaced image & re-indexed visual AI for "${targetNode.name}"!`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not replace photo.');
      } finally {
        setUploadingPhotos(false);
        setUploadProgressText(null);
        setReplaceTargetPhotoId(null);
      }
    },
    [selectedSlug, prepareFilesForUpload, loadMapBundle, refreshVenues, showToast],
  );

  // Global Clipboard Image Paste (`Ctrl+V` / `Cmd+V`) right inside Map Builder!
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      const items = e.clipboardData?.items;
      if (!items) return;
      const pastedFiles: File[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) {
            const ext = f.type.includes('png') ? 'png' : f.type.includes('webp') ? 'webp' : 'jpg';
            pastedFiles.push(
              new File([f], `pasted_${Date.now().toString().slice(-5)}.${ext}`, { type: f.type }),
            );
          }
        }
      }
      if (pastedFiles.length === 0) return;
      e.preventDefault();
      if (editorMode === 'add_node' && pendingCoords) {
        const mapped = pastedFiles.map((f) => ({
          file: f,
          preview: URL.createObjectURL(f),
          isVid: false,
        }));
        setNewNodeFiles((prev) => [...prev, ...mapped]);
        showToast(`Pasted ${pastedFiles.length} image(s) into New Pin drawer!`);
      } else if (selectedNode) {
        void uploadFilesToTargetNode(selectedNode, pastedFiles, false);
      } else {
        showToast('Select a room pin (or click a spot in Custom Pin mode) first to paste an image.');
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [editorMode, pendingCoords, selectedNode, uploadFilesToTargetNode, showToast]);

  // Helper: Connect a newly dropped pin via 90° perpendicular corridor T-junctions (or nearest hub fallback)
  const autoConnectPinToNearestOnFloor = useCallback(
    async (created: GNode, currentNodes: GNode[]): Promise<GEdge | null> => {
      if (!selectedSlug) return null;
      const sameFloorOthers = currentNodes.filter(
        (n) =>
          n.level === created.level &&
          n.id !== created.id &&
          (!n.building_id || n.building_id === created.building_id),
      );
      if (sameFloorOthers.length === 0) return null;
      try {
        const res = await autoConnectAdminGraph(selectedSlug);
        if (res.edges_created > 0) {
          return null;
        }
      } catch {
        // Fall back to direct nearest hub edge below
      }
      const hubs = sameFloorOthers.filter(
        (n) => !n.is_place || ['corridor', 'entrance', 'lift', 'stairs'].includes(n.kind.toLowerCase()),
      );
      const pool = hubs.length > 0 && created.is_place ? hubs : sameFloorOthers;
      let nearest = pool[0];
      let bestD = Math.hypot(nearest.x - created.x, nearest.y - created.y);
      for (const cand of pool.slice(1)) {
        const d = Math.hypot(cand.x - created.x, cand.y - created.y);
        if (d < bestD) {
          bestD = d;
          nearest = cand;
        }
      }
      return createAdminEdge(selectedSlug, {
        source: created.id,
        target: nearest.id,
        kind: created.kind === 'corridor' ? 'walk' : 'door',
        accessible: true,
        stretcher_ok: true,
      });
    },
    [selectedSlug],
  );

  // 1-Click Clean Unwanted Ghost Rooms + Rebuild Straight 90° Corridor Spine (No Spider-Web!)
  const handleAutoTraceBlueprintCorridors = async () => {
    if (!selectedSlug) return;
    setBusyAction(true);
    try {
      const res = await autoConnectAdminGraph(selectedSlug, {
        retraceFromBlueprint: true,
        cleanGhostRooms: true,
      });
      await loadMapBundle(true);
      await refreshVenues();
      const ghostMsg =
        res.ghosts_removed && res.ghosts_removed > 0
          ? `Removed ${res.ghosts_removed} unwanted ghost pin(s) & `
          : '';
      showToast(
        `🪄 ${ghostMsg}rebuilt clean straight corridor + 90° room doorways (${res.edges_created} links)!`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not clean & trace corridors.');
    } finally {
      setBusyAction(false);
    }
  };

  // Default calibration anchor pins for current floor
  const floorNodesForCalibration = useMemo(
    () => (graph ? graph.nodes.filter((n) => n.level === selectedLevel) : []),
    [graph, selectedLevel],
  );

  useEffect(() => {
    if (floorNodesForCalibration.length < 2) return;
    if (!calNodeA || !floorNodesForCalibration.some((n) => n.id === calNodeA)) {
      setCalNodeA(floorNodesForCalibration[0].id);
    }
    if (!calNodeB || !floorNodesForCalibration.some((n) => n.id === calNodeB) || calNodeB === calNodeA) {
      const other = floorNodesForCalibration.find((n) => n.id !== (calNodeA || floorNodesForCalibration[0].id));
      if (other) setCalNodeB(other.id);
    }
  }, [floorNodesForCalibration, calNodeA, calNodeB]);

  // Default route tester endpoints
  useEffect(() => {
    if (!graph || graph.nodes.length < 2) return;
    if (!testRouteFrom || !graph.nodes.some((n) => n.id === testRouteFrom)) {
      const ent =
        graph.nodes.find((n) => n.id === venue?.entrance_node_id) ?? graph.nodes[0];
      setTestRouteFrom(ent.id);
    }
    if (
      !testRouteTo ||
      !graph.nodes.some((n) => n.id === testRouteTo) ||
      testRouteTo === testRouteFrom
    ) {
      const dest =
        graph.nodes.find((n) => n.id !== testRouteFrom && n.is_place) ??
        graph.nodes.find((n) => n.id !== testRouteFrom);
      if (dest) setTestRouteTo(dest.id);
    }
  }, [graph, venue?.entrance_node_id, testRouteFrom, testRouteTo]);

  const handleRunRouteTest = async () => {
    if (!selectedSlug || !testRouteFrom || !testRouteTo || testRouteFrom === testRouteTo) return;
    setTestingRoute(true);
    try {
      const r = await computeRoute(selectedSlug, testRouteFrom, testRouteTo, testRouteProfile);
      setTestedRoute(r);
      showToast(
        `Route verified: ${Math.round(r.distance_m)}m · ${formatEta(r.eta_s)} (${r.path.length} hops)`,
      );
    } catch (err) {
      setTestedRoute(null);
      showToast(
        err instanceof Error
          ? `Route gap detected: ${err.message} (Tip: click Auto-Connect)`
          : 'No connected path between those 2 spots yet.',
      );
    } finally {
      setTestingRoute(false);
    }
  };

  const currentCalibrationPairMeters = useMemo(() => {
    if (!graph || !calNodeA || !calNodeB || calNodeA === calNodeB) return 0;
    const direct = graph.edges.find(
      (e) =>
        (e.source === calNodeA && e.target === calNodeB) ||
        (e.source === calNodeB && e.target === calNodeA),
    );
    if (direct && direct.distance > 0) return Math.round(direct.distance * 10) / 10;
    const a = graph.nodes.find((n) => n.id === calNodeA);
    const b = graph.nodes.find((n) => n.id === calNodeB);
    if (!a || !b) return 0;
    return Math.max(1, Math.round(Math.hypot(a.x - b.x, a.y - b.y) * 10) / 10);
  }, [graph, calNodeA, calNodeB]);

  const handleApplyScaleCalibration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!venue || !currentCalibrationPairMeters) return;
    const rawNum = Number(calValue);
    if (!Number.isFinite(rawNum) || rawNum <= 0) {
      showToast('Enter a valid positive distance or step count.');
      return;
    }
    const targetMeters = calUnit === 'steps' ? rawNum * 0.72 : rawNum;
    const multiplier = targetMeters / currentCalibrationPairMeters;
    setBusyAction(true);
    try {
      const res = await calibrateAdminVenueScale(
        venue.slug,
        multiplier,
        calScope === 'floor' ? selectedLevel : 'all',
      );
      await loadMapBundle(true);
      showToast(
        `Calibrated ${res.updatedEdges} path${res.updatedEdges === 1 ? '' : 's'} (${multiplier.toFixed(2)}× scale → ${Math.round(targetMeters * 10) / 10}m)!`,
      );
      setShowScaleCalibrator(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Scale calibration failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleSaveSelectedEdge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!venue || !selectedEdge) return;
    const raw = Number(edgeDistDraft);
    if (!Number.isFinite(raw) || raw <= 0) return;
    const meters = Math.round((edgeDistUnit === 'steps' ? raw * 0.72 : raw) * 10) / 10;
    setBusyAction(true);
    try {
      await updateAdminEdge(selectedEdge.id, {
        kind: editEdgeKind,
        distance: meters,
        accessible: editEdgeKind === 'stairs' ? false : editEdgeAccessible,
        stretcher_ok:
          editEdgeKind === 'stairs' || !editEdgeAccessible ? false : editEdgeStretcher,
      });
      await updateAdminEdgeDistance(selectedEdge.id, meters);
      await loadMapBundle(true);
      showToast(
        `Updated path (${editEdgeKind}, ${meters}m · ~${estimateWalkSteps(meters)} steps)!`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update path.');
    } finally {
      setBusyAction(false);
    }
  };

  // Instant 1-Tap or Drag-and-Drop Room / Facility Stamp Creator
  const handleInstantDropStamp = async (kind: string, targetX?: number, targetY?: number) => {
    if (!selectedSlug || !activeBuilding || !graph) return;
    const preset = QUICK_STAMP_PALETTE.find((s) => s.kind === kind) ?? QUICK_STAMP_PALETTE[0];
    const sameKindCount =
      graph.nodes.filter((n) => n.kind === preset.kind && n.level === selectedLevel).length + 1;
    const autoName =
      preset.kind === 'room'
        ? `${preset.prefix} ${Math.max(1, selectedLevel + 1)}0${sameKindCount}`
        : `${preset.prefix} ${sameKindCount}`;

    let dropX = targetX;
    let dropY = targetY;
    if (dropX === undefined || dropY === undefined) {
      const floorCount = graph.nodes.filter((n) => n.level === selectedLevel).length;
      const cols = Math.max(2, Math.floor((activeBuilding.w - 10) / 10));
      const col = floorCount % cols;
      const row = Math.floor(floorCount / cols);
      dropX = Math.round((activeBuilding.x + 8 + col * 10) / gridStep) * gridStep;
      dropY = Math.round((activeBuilding.y + 8 + (row % 4) * 8) / gridStep) * gridStep;
    }

    setBusyAction(true);
    try {
      const ensured = await ensureTargetFloorOnActiveBuilding();
      if (!ensured) return;
      const created = await createAdminNode(selectedSlug, {
        building_id: ensured.building.id,
        floor_id: ensured.floor.id,
        name: autoName,
        kind: preset.kind,
        category: preset.category,
        x: dropX,
        y: dropY,
        is_place: preset.isPlace,
        auto_connect: false,
      });
      pushUndo({ type: 'create_node', nodeId: created.id, label: `Drop ${created.name}` });

      if (autoLinkDropped) {
        await autoConnectPinToNearestOnFloor(created, graph.nodes);
      }

      await loadMapBundle(true);
      await refreshVenues();
      setEditorMode('select');
      setSelectedNodeId(created.id);
      setQuickRenameValue(created.name);
      setQuickRenameOpen(false);
      showToast(
        `Placed ${preset.emoji} ${created.name}${autoLinkDropped ? ' & linked path' : ''}! Drag to fine-tune.`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not drop room pin.');
    } finally {
      setBusyAction(false);
    }
  };

  // Window-level touch-drag tracker for QUICK_STAMP_PALETTE (lets horizontal swipes scroll the bar, vertical drags drop cleanly onto the map!)
  useEffect(() => {
    if (!touchDraggingStamp) return;

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - touchDraggingStamp.startX;
      const dy = t.clientY - touchDraggingStamp.startY;
      if (!touchDraggingStamp.moved) {
        if (Math.hypot(dx, dy) < 7) return;
        // Pure horizontal swipe inside palette bar -> let native scroll run
        if (Math.abs(dx) > Math.abs(dy) * 1.25 && Math.abs(dy) < 14) {
          setTouchDraggingStamp(null);
          return;
        }
      }
      e.preventDefault();
      setTouchDraggingStamp((prev) =>
        prev
          ? {
              ...prev,
              clientX: t.clientX,
              clientY: t.clientY,
              moved: true,
            }
          : null,
      );
    };

    const handleTouchEnd = (e: TouchEvent) => {
      const drag = touchDraggingStamp;
      setTouchDraggingStamp(null);
      if (!drag.moved || !e.changedTouches[0]) return;
      touchDragSuppressClickRef.current = Date.now() + 400;
      const t = e.changedTouches[0];
      const canvasEl = document.querySelector('[data-floorplan-canvas="true"]');
      const svgEl = canvasEl?.querySelector('svg') as SVGSVGElement | null;
      if (!canvasEl || !svgEl) return;
      const rect = canvasEl.getBoundingClientRect();
      if (
        t.clientX < rect.left ||
        t.clientX > rect.right ||
        t.clientY < rect.top ||
        t.clientY > rect.bottom
      ) {
        return;
      }
      const pt = svgEl.createSVGPoint();
      pt.x = t.clientX;
      pt.y = t.clientY;
      const ctm = svgEl.getScreenCTM();
      if (!ctm) return;
      const world = pt.matrixTransform(ctm.inverse());
      const step = Math.max(0.5, gridStep || 2);
      const sx = snapToGrid
        ? Math.round(world.x / step) * step
        : Math.round(world.x * 10) / 10;
      const sy = snapToGrid
        ? Math.round(world.y / step) * step
        : Math.round(world.y * 10) / 10;
      void handleInstantDropStamp(drag.kind, sx, sy);
    };

    const handleTouchCancel = () => {
      setTouchDraggingStamp(null);
    };

    window.addEventListener('touchmove', handleTouchMove, { passive: false });
    window.addEventListener('touchend', handleTouchEnd);
    window.addEventListener('touchcancel', handleTouchCancel);
    return () => {
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
      window.removeEventListener('touchcancel', handleTouchCancel);
    };
  });

  // Drag-and-Drop Image Files directly onto Empty Floorplan Canvas -> Creates Pin(s) + Indexes Photo(s)!
  const handleDropFilesOnCanvas = async (rawFiles: File[], x: number, y: number) => {
    if (!selectedSlug || !activeBuilding || !graph) return;
    const valid = rawFiles.filter((f) => isImageFile(f) || isVideoFile(f));
    if (valid.length === 0) return;

    setBusyAction(true);
    try {
      const ensured = await ensureTargetFloorOnActiveBuilding();
      if (!ensured) return;
      let createdCount = 0;
      let lastCreatedId: string | null = null;
      const liveNodes = [...graph.nodes];

      for (let i = 0; i < valid.length; i++) {
        const f = valid[i];
        let spotName = deriveRoomNameFromFilename(f.name, liveNodes.length + 1);
        let ocrTokens: string[] = [];
        if (isImageFile(f)) {
          try {
            const ocr = await extractSignboardTextFromImage(f);
            ocrTokens = ocr.tokens;
            const numTok = ocr.tokens.find((t) => /^\d{2,4}$/.test(t));
            if (numTok && /^Room \d+$/i.test(spotName)) {
              spotName = `Room ${numTok}`;
            } else if (ocr.tokens[0] && /^Room \d+$/i.test(spotName)) {
              spotName = `Room ${ocr.tokens[0]}`;
            }
          } catch {
            // Keep filename-derived name
          }
        }

        const px = Math.round((x + (i % 4) * 8) * 10) / 10;
        const py = Math.round((y + Math.floor(i / 4) * 8) * 10) / 10;
        const created = await createAdminNode(selectedSlug, {
          building_id: ensured.building.id,
          floor_id: ensured.floor.id,
          name: spotName,
          kind: 'room',
          category: 'rooms',
          x: px,
          y: py,
          keywords: ocrTokens.join(' '),
          is_place: true,
          auto_connect: false,
        });
        pushUndo({ type: 'create_node', nodeId: created.id, label: `Photo Pin ${created.name}` });
        if (autoLinkDropped) {
          await autoConnectPinToNearestOnFloor(created, liveNodes);
        }
        liveNodes.push(created);

        const { files: readyFiles } = await prepareFilesForUpload([f], created.name, false);
        await uploadAdminPhotos(selectedSlug, created.id, readyFiles, null, true);
        createdCount++;
        lastCreatedId = created.id;
      }

      await loadMapBundle(true);
      await refreshVenues();
      if (lastCreatedId) setSelectedNodeId(lastCreatedId);
      showToast(
        `Dropped & indexed ${createdCount} photo pin${createdCount === 1 ? '' : 's'} at (${x}m, ${y}m)!`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to drop photo pin.');
    } finally {
      setBusyAction(false);
    }
  };

  // Sequential Photo-Pin Stamper Queue: Pick 1..30 photos -> Click exact spots on blueprint to place each!
  const handleEnqueuePhotoStamps = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const valid = Array.from(fileList)
      .filter((f) => isImageFile(f) || isVideoFile(f))
      .slice(0, 30);
    if (valid.length === 0) return;

    setPreparingPhotoStamps(true);
    try {
      const nextQueue: QueuedPhotoStamp[] = [];
      const startIdx = (graph?.nodes.length ?? 0) + photoStampQueue.length + 1;
      for (let i = 0; i < valid.length; i++) {
        const f = valid[i];
        let suggested = deriveRoomNameFromFilename(f.name, startIdx + i);
        let ocrHint = '';
        if (isImageFile(f)) {
          try {
            const ocr = await extractSignboardTextFromImage(f);
            ocrHint = ocr.tokens.slice(0, 4).join(' ');
            const numTok = ocr.tokens.find((t) => /^\d{2,4}$/.test(t));
            if (numTok && /^Room \d+$/i.test(suggested)) {
              suggested = `Room ${numTok}`;
            } else if (ocr.tokens[0] && /^Room \d+$/i.test(suggested)) {
              suggested = `Room ${ocr.tokens[0]}`;
            }
          } catch {
            // Ignore OCR fallback error
          }
        }
        nextQueue.push({
          id: `pstamp-${Date.now()}-${i}`,
          file: f,
          previewUrl: isVideoFile(f) ? '' : URL.createObjectURL(f),
          suggestedName: suggested,
          kind: 'room',
          ocrHint,
        });
      }
      setPhotoStampQueue((prev) => [...prev, ...nextQueue]);
      setActiveStampKind(null);
      setEditorMode('select');
      showToast(
        `Queued ${nextQueue.length} photo(s)! Click each room's exact location on the floorplan to place.`,
      );
    } finally {
      setPreparingPhotoStamps(false);
    }
  };

  const handlePlaceNextQueuedPhotoStamp = async (x: number, y: number) => {
    if (!selectedSlug || !activeBuilding || !graph || photoStampQueue.length === 0) return;
    const current = photoStampQueue[0];
    setBusyAction(true);
    try {
      const ensured = await ensureTargetFloorOnActiveBuilding();
      if (!ensured) return;
      const created = await createAdminNode(selectedSlug, {
        building_id: ensured.building.id,
        floor_id: ensured.floor.id,
        name: current.suggestedName.trim() || 'Room',
        kind: current.kind,
        category: current.kind === 'corridor' ? 'transit' : 'rooms',
        x,
        y,
        keywords: current.ocrHint,
        is_place: current.kind !== 'corridor',
        auto_connect: false,
      });
      pushUndo({ type: 'create_node', nodeId: created.id, label: `Stamp ${created.name}` });
      if (autoLinkDropped) {
        await autoConnectPinToNearestOnFloor(created, graph.nodes);
      }
      const { files: readyFiles } = await prepareFilesForUpload(
        [current.file],
        created.name,
        false,
      );
      await uploadAdminPhotos(selectedSlug, created.id, readyFiles, null, true);

      if (current.previewUrl) URL.revokeObjectURL(current.previewUrl);
      const remaining = photoStampQueue.slice(1);
      setPhotoStampQueue(remaining);
      await loadMapBundle(true);
      await refreshVenues();
      setSelectedNodeId(created.id);
      showToast(
        remaining.length > 0
          ? `Mapped "${created.name}" + photo! Click next spot for "${remaining[0].suggestedName}" (${remaining.length} left).`
          : `All queued photo pins placed & indexed!`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not place photo pin.');
    } finally {
      setBusyAction(false);
    }
  };

  // Advanced Batch Corridor & Room Row Generator
  const handleGenerateBatchWing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSlug || !activeBuilding || !graph) return;
    const count = Math.max(2, Math.min(24, Number(batchCount) || 4));
    const startN = Number(batchStartNum) || 101;
    const stepN = Math.max(1, Number(batchStepNum) || 1);
    const spacing = Math.max(4, Math.min(40, Number(batchSpacingM) || 10));
    const originX = pendingCoords ? pendingCoords.x : activeBuilding.x + 12;
    const originY = pendingCoords ? pendingCoords.y : activeBuilding.y + 16;

    setBusyAction(true);
    try {
      const ensured = await ensureTargetFloorOnActiveBuilding();
      if (!ensured) return;

      let roomsMade = 0;
      const corridorIds: string[] = [];

      if (batchLayout === 'double_corridor') {
        const pairs = Math.ceil(count / 2);
        for (let col = 0; col < pairs; col++) {
          const cx = Math.round((originX + col * spacing) * 10) / 10;
          const cy = Math.round((originY + 8) * 10) / 10;
          let hubId: string | null = null;
          if (batchIncludeCorridor) {
            const hub = await createAdminNode(selectedSlug, {
              building_id: ensured.building.id,
              floor_id: ensured.floor.id,
              name: `Corridor ${startN + col * 2}`,
              kind: 'corridor',
              category: 'transit',
              x: cx,
              y: cy,
              is_place: false,
              auto_connect: false,
            });
            hubId = hub.id;
            if (corridorIds.length > 0) {
              await createAdminEdge(selectedSlug, {
                source: corridorIds[corridorIds.length - 1],
                target: hub.id,
                kind: 'walk',
                accessible: true,
                stretcher_ok: true,
              });
            } else if (autoLinkDropped && graph.nodes.length > 0) {
              await autoConnectPinToNearestOnFloor(hub, graph.nodes);
            }
            corridorIds.push(hub.id);
          }

          // Top side room
          if (roomsMade < count) {
            const rNum = startN + roomsMade * stepN;
            const topRoom = await createAdminNode(selectedSlug, {
              building_id: ensured.building.id,
              floor_id: ensured.floor.id,
              name: `${batchPrefix.trim() || 'Room'} ${rNum}`,
              kind: 'room',
              category: 'rooms',
              x: cx,
              y: Math.round(originY * 10) / 10,
              keywords: String(rNum),
              is_place: true,
              auto_connect: false,
            });
            roomsMade++;
            if (hubId) {
              await createAdminEdge(selectedSlug, {
                source: hubId,
                target: topRoom.id,
                kind: 'door',
                accessible: true,
                stretcher_ok: true,
              });
            }
          }

          // Bottom side room
          if (roomsMade < count) {
            const rNum = startN + roomsMade * stepN;
            const botRoom = await createAdminNode(selectedSlug, {
              building_id: ensured.building.id,
              floor_id: ensured.floor.id,
              name: `${batchPrefix.trim() || 'Room'} ${rNum}`,
              kind: 'room',
              category: 'rooms',
              x: cx,
              y: Math.round((originY + 16) * 10) / 10,
              keywords: String(rNum),
              is_place: true,
              auto_connect: false,
            });
            roomsMade++;
            if (hubId) {
              await createAdminEdge(selectedSlug, {
                source: hubId,
                target: botRoom.id,
                kind: 'door',
                accessible: true,
                stretcher_ok: true,
              });
            }
          }
        }
      } else {
        const isHoriz = batchLayout === 'horizontal';
        let prevRoomId: string | null = null;
        for (let i = 0; i < count; i++) {
          const rNum = startN + i * stepN;
          const rx = Math.round((isHoriz ? originX + i * spacing : originX) * 10) / 10;
          const ry = Math.round((isHoriz ? originY : originY + i * spacing) * 10) / 10;
          const rm = await createAdminNode(selectedSlug, {
            building_id: ensured.building.id,
            floor_id: ensured.floor.id,
            name: `${batchPrefix.trim() || 'Room'} ${rNum}`,
            kind: 'room',
            category: 'rooms',
            x: rx,
            y: ry,
            keywords: String(rNum),
            is_place: true,
            auto_connect: false,
          });
          roomsMade++;

          if (batchIncludeCorridor) {
            const hx = isHoriz ? rx : Math.round((rx + 8) * 10) / 10;
            const hy = isHoriz ? Math.round((ry + 8) * 10) / 10 : ry;
            const hub = await createAdminNode(selectedSlug, {
              building_id: ensured.building.id,
              floor_id: ensured.floor.id,
              name: `Corridor ${rNum}`,
              kind: 'corridor',
              category: 'transit',
              x: hx,
              y: hy,
              is_place: false,
              auto_connect: false,
            });
            await createAdminEdge(selectedSlug, {
              source: hub.id,
              target: rm.id,
              kind: 'door',
              accessible: true,
              stretcher_ok: true,
            });
            if (corridorIds.length > 0) {
              await createAdminEdge(selectedSlug, {
                source: corridorIds[corridorIds.length - 1],
                target: hub.id,
                kind: 'walk',
                accessible: true,
                stretcher_ok: true,
              });
            } else if (autoLinkDropped && graph.nodes.length > 0) {
              await autoConnectPinToNearestOnFloor(hub, graph.nodes);
            }
            corridorIds.push(hub.id);
          } else if (prevRoomId) {
            await createAdminEdge(selectedSlug, {
              source: prevRoomId,
              target: rm.id,
              kind: 'walk',
              accessible: true,
              stretcher_ok: true,
            });
          } else if (autoLinkDropped && graph.nodes.length > 0) {
            await autoConnectPinToNearestOnFloor(rm, graph.nodes);
          }
          prevRoomId = rm.id;
        }
      }

      // Auto-expand building footprint if generated wing extends beyond right/bottom wall
      const neededW =
        batchLayout === 'vertical'
          ? activeBuilding.w
          : Math.max(
              activeBuilding.w,
              originX -
                activeBuilding.x +
                (batchLayout === 'double_corridor' ? Math.ceil(count / 2) : count) * spacing +
                10,
            );
      const neededD =
        batchLayout === 'vertical'
          ? Math.max(activeBuilding.d, originY - activeBuilding.y + count * spacing + 10)
          : Math.max(activeBuilding.d, originY - activeBuilding.y + 26);
      if (neededW > activeBuilding.w || neededD > activeBuilding.d) {
        await updateAdminBuilding(activeBuilding.id, {
          w: Math.round(neededW),
          d: Math.round(neededD),
        });
      }

      await loadMapBundle(true);
      await refreshVenues();
      setShowBatchGenerator(false);
      showToast(
        `Generated ${roomsMade} aligned rooms${
          batchIncludeCorridor ? ' + connected corridor spine' : ''
        }!`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Batch wing generation failed.');
    } finally {
      setBusyAction(false);
    }
  };

  // 1-Tap Add Draggable & Resizable Building Block right beside existing buildings
  const handleQuickAddBuildingBlock = async () => {
    if (!selectedSlug || !venue) return;
    setBusyAction(true);
    try {
      const maxRight = venue.buildings.reduce(
        (acc, b) => Math.max(acc, b.x + b.w),
        0,
      );
      const nextNum = venue.buildings.length + 1;
      const created = await createAdminBuilding(selectedSlug, {
        name: `Block ${String.fromCharCode(64 + nextNum)}`,
        x: Math.round((maxRight + 10) / 2) * 2,
        y: venue.buildings[0]?.y ?? 0,
        w: 44,
        d: 32,
        initial_level: selectedLevel,
        initial_floor_name: formatLevel(selectedLevel),
      });
      await loadMapBundle(true);
      setSelectedBuildingId(created.id);
      showToast(`Added ${created.name}! Grab its title bar to drag or corner knob ↘ to resize.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not add building block.');
    } finally {
      setBusyAction(false);
    }
  };

  // Move entire building + all rooms belonging to it together when dragged on canvas!
  const handleBuildingDragEnd = async (
    buildingId: string,
    nextX: number,
    nextY: number,
    dx: number,
    dy: number,
  ) => {
    if (!selectedSlug || !graph || !venue) return;
    setBusyAction(true);
    try {
      await updateAdminBuilding(buildingId, { x: nextX, y: nextY });
      const singleBuilding = venue.buildings.length <= 1;
      const affectedNodes = graph.nodes.filter(
        (n) => n.building_id === buildingId || (singleBuilding && !n.building_id),
      );
      await Promise.all(
        affectedNodes.map((nd) =>
          updateAdminNode(nd.id, {
            x: Math.round((nd.x + dx) * 10) / 10,
            y: Math.round((nd.y + dy) * 10) / 10,
          }),
        ),
      );
      await loadMapBundle(true);
      showToast(
        `Moved building & ${affectedNodes.length} room pin${affectedNodes.length === 1 ? '' : 's'}!`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not move building.');
    } finally {
      setBusyAction(false);
    }
  };

  // Resize building width & depth directly via corner handle ↘!
  const handleBuildingResizeEnd = async (
    buildingId: string,
    nextW: number,
    nextD: number,
  ) => {
    if (!selectedSlug) return;
    setBusyAction(true);
    try {
      await updateAdminBuilding(buildingId, { w: nextW, d: nextD });
      await loadMapBundle(true);
      showToast(`Resized building to ${Math.round(nextW)}m × ${Math.round(nextD)}m!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not resize building.');
    } finally {
      setBusyAction(false);
    }
  };

  // 1-Tap Clone selected room right beside it
  const handleDuplicateSelectedNode = async () => {
    if (!selectedSlug || !selectedNode || !activeBuilding) return;
    setBusyAction(true);
    try {
      const ensured = await ensureTargetFloorOnActiveBuilding();
      const cloned = await createAdminNode(selectedSlug, {
        building_id: selectedNode.building_id || activeBuilding.id,
        floor_id: selectedNode.floor_id || ensured?.floor.id || '',
        name: `${selectedNode.name} Copy`,
        kind: selectedNode.kind,
        category: selectedNode.category || 'general',
        x: Math.round((selectedNode.x + 8) / gridStep) * gridStep,
        y: selectedNode.y,
        keywords: selectedNode.keywords || '',
        is_place: selectedNode.is_place,
        auto_connect: false,
      });
      pushUndo({ type: 'create_node', nodeId: cloned.id, label: `Clone ${cloned.name}` });
      if (autoLinkDropped) {
        await createAdminEdge(selectedSlug, {
          source: selectedNode.id,
          target: cloned.id,
          kind: 'walk',
          accessible: true,
          stretcher_ok: true,
        });
      }
      await loadMapBundle(true);
      setSelectedNodeId(cloned.id);
      showToast(`Duplicated ${selectedNode.name}! Drag to place.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not duplicate pin.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleQuickRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSlug || !selectedNode || !quickRenameValue.trim()) return;
    setBusyAction(true);
    try {
      await updateAdminNode(selectedNode.id, { name: quickRenameValue.trim() });
      await loadMapBundle(true);
      setQuickRenameOpen(false);
      showToast(`Renamed to "${quickRenameValue.trim()}"!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Rename failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleNodeClickOnCanvas = async (node: GNode) => {
    setSelectedEdgeId(null);

    if (editorMode === 'connect') {
      if (!connectFromNodeId) {
        setConnectFromNodeId(node.id);
        showToast(`Start pin locked: ${node.name}. Now click destination pin to connect.`);
        return;
      }
      if (connectFromNodeId === node.id) {
        setConnectFromNodeId(null);
        return;
      }
      if (!selectedSlug) return;
      try {
        const createdEdge = await createAdminEdge(selectedSlug, {
          source: connectFromNodeId,
          target: node.id,
          kind: edgeKind,
          accessible: edgeAccessible,
          stretcher_ok: edgeStretcherOk,
        });
        pushUndo({
          type: 'create_edge',
          edgeId: createdEdge.id,
          label: `Path to ${node.name}`,
        });
        setConnectFromNodeId(node.id);
        await loadMapBundle(true);
        showToast(`Connected walkable path to ${node.name}! Click next pin to chain.`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not create connection.');
        setConnectFromNodeId(null);
      }
      return;
    }

    setSelectedNodeId(node.id);
    setPendingCoords(null);
  };

  // Draw a real walkable Corridor Pathway segment (drag from A -> B, or tap-to-chain corners!)
  const handleDrawCorridorSegment = async (
    start: { x: number; y: number; snapNodeId?: string },
    end: { x: number; y: number; snapNodeId?: string },
  ) => {
    if (!selectedSlug || !activeBuilding || !graph) return;
    if (Math.hypot(end.x - start.x, end.y - start.y) < 0.8 && start.snapNodeId === end.snapNodeId) {
      return;
    }

    setBusyAction(true);
    try {
      const ensured = await ensureTargetFloorOnActiveBuilding();
      if (!ensured) return;

      const floorNodesList = graph.nodes.filter((n) => n.level === selectedLevel);
      const baseCorridorIdx =
        floorNodesList.filter((n) => !n.is_place || n.kind === 'corridor').length + 1;

      const resolveEndpoint = async (
        pt: { x: number; y: number; snapNodeId?: string },
        labelIdx: number,
        excludeId?: string,
      ): Promise<GNode> => {
        if (pt.snapNodeId && pt.snapNodeId !== excludeId) {
          const snapped = graph.nodes.find((n) => n.id === pt.snapNodeId);
          if (snapped) return snapped;
        }
        const nearby = floorNodesList.find(
          (n) => n.id !== excludeId && Math.hypot(n.x - pt.x, n.y - pt.y) <= 2.4,
        );
        if (nearby) return nearby;

        return createAdminNode(selectedSlug, {
          building_id: ensured.building.id,
          floor_id: ensured.floor.id,
          name: `Corridor ${labelIdx}`,
          kind: 'corridor',
          category: 'transit',
          x: pt.x,
          y: pt.y,
          is_place: false,
          auto_connect: false,
        });
      };

      const startNode = await resolveEndpoint(start, baseCorridorIdx);
      const endNode = await resolveEndpoint(end, baseCorridorIdx + 1, startNode.id);

      if (startNode.id !== endNode.id) {
        const alreadyLinked = graph.edges.some(
          (e) =>
            (e.source === startNode.id && e.target === endNode.id) ||
            (e.source === endNode.id && e.target === startNode.id),
        );
        if (!alreadyLinked) {
          const createdEdge = await createAdminEdge(selectedSlug, {
            source: startNode.id,
            target: endNode.id,
            kind: 'walk',
            accessible: true,
            stretcher_ok: true,
          });
          pushUndo({
            type: 'create_edge',
            edgeId: createdEdge.id,
            label: 'Corridor Pathway',
          });
        }
      }

      await loadMapBundle(true);
      await refreshVenues();
      setCorridorChainNodeId(endNode.id);
      const segLen = Math.hypot(endNode.x - startNode.x, endNode.y - startNode.y);
      showToast(
        `🛤️ Drew ${segLen.toFixed(1)}m corridor pathway! Drag another hallway or tap next corner to continue.`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not draw corridor pathway.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleCorridorCanvasTap = async (x: number, y: number) => {
    if (!selectedSlug || !activeBuilding || !graph) return;
    const floorNodesList = graph.nodes.filter((n) => n.level === selectedLevel);
    const snapTarget = floorNodesList.find((n) => Math.hypot(n.x - x, n.y - y) <= 2.8);

    if (corridorChainNodeId) {
      const prevNode = graph.nodes.find((n) => n.id === corridorChainNodeId);
      if (prevNode && prevNode.level === selectedLevel) {
        if (snapTarget?.id === prevNode.id) {
          setCorridorChainNodeId(null);
          showToast('Finished corridor pathway chain.');
          return;
        }
        await handleDrawCorridorSegment(
          { x: prevNode.x, y: prevNode.y, snapNodeId: prevNode.id },
          {
            x: snapTarget ? snapTarget.x : x,
            y: snapTarget ? snapTarget.y : y,
            snapNodeId: snapTarget?.id,
          },
        );
        return;
      }
    }

    if (snapTarget) {
      setCorridorChainNodeId(snapTarget.id);
      showToast(`🛤️ Pathway anchored at ${snapTarget.name} — tap next corner or drag to draw corridor!`);
      return;
    }

    setBusyAction(true);
    try {
      const ensured = await ensureTargetFloorOnActiveBuilding();
      if (!ensured) return;
      const idx = floorNodesList.filter((n) => !n.is_place || n.kind === 'corridor').length + 1;
      const startJoint = await createAdminNode(selectedSlug, {
        building_id: ensured.building.id,
        floor_id: ensured.floor.id,
        name: `Corridor ${idx}`,
        kind: 'corridor',
        category: 'transit',
        x,
        y,
        is_place: false,
        auto_connect: false,
      });
      pushUndo({ type: 'create_node', nodeId: startJoint.id, label: 'Pathway Start' });
      await loadMapBundle(true);
      setCorridorChainNodeId(startJoint.id);
      showToast('🛤️ Pathway start placed — tap next corner (or drag) to draw the hallway!');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not start corridor pathway.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleCanvasClick = (x: number, y: number) => {
    if (photoStampQueue.length > 0) {
      void handlePlaceNextQueuedPhotoStamp(x, y);
      return;
    }
    if (activeStampKind) {
      void handleInstantDropStamp(activeStampKind, x, y);
      return;
    }
    if (editorMode === 'draw_corridor') {
      void handleCorridorCanvasTap(x, y);
      return;
    }
    if (editorMode === 'add_node') {
      setPendingCoords({ x, y });
      setSelectedNodeId(null);
      setSelectedEdgeId(null);
      showToast(`Pin target locked at (${x}m, ${y}m) — enter spot name & optional photo!`);
      window.setTimeout(() => {
        newPinFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 80);
    } else if (editorMode === 'connect') {
      setConnectFromNodeId(null);
    }
  };

  const handleNodeDragEnd = async (node: GNode, x: number, y: number) => {
    if (!selectedSlug) return;
    if (Math.abs(node.x - x) < 0.05 && Math.abs(node.y - y) < 0.05) return;
    pushUndo({
      type: 'move_node',
      nodeId: node.id,
      prevX: node.x,
      prevY: node.y,
      label: `Move ${node.name}`,
    });
    try {
      await updateAdminNode(node.id, { x, y });
      await loadMapBundle(true);
      showToast(`Moved ${node.name} to (${x.toFixed(1)}m, ${y.toFixed(1)}m)`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to move node.');
    }
  };

  const handleCreateNodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSlug || !activeBuilding || !pendingCoords || !newNodeName.trim()) {
      return;
    }
    setCreatingNode(true);
    try {
      const ensured = await ensureTargetFloorOnActiveBuilding();
      if (!ensured) return;

      const created = await createAdminNode(selectedSlug, {
        building_id: ensured.building.id,
        floor_id: ensured.floor.id,
        name: newNodeName.trim(),
        kind: newNodeKind,
        category: newNodeCategory.trim() || null,
        x: pendingCoords.x,
        y: pendingCoords.y,
        keywords: newNodeKeywords.trim(),
        is_place: newNodeKind === 'corridor' ? false : newNodeIsPlace,
        auto_connect: false,
      });
      pushUndo({ type: 'create_node', nodeId: created.id, label: `Create ${created.name}` });

      if (autoLinkDropped && graph) {
        await autoConnectPinToNearestOnFloor(created, graph.nodes);
      }

      const rawAttached = newNodeFiles.map((item) => item.file);
      let indexedCount = 0;
      if (rawAttached.length > 0) {
        const shouldStitch = stitchNewNode360 && rawAttached.filter(isImageFile).length >= 2;
        const { files: readyFiles } = await prepareFilesForUpload(
          rawAttached,
          created.name,
          shouldStitch,
        );
        const parsedHeading = newNodeHeading !== '' ? Number(newNodeHeading) : null;
        const upRes = await uploadAdminPhotos(
          selectedSlug,
          created.id,
          readyFiles,
          parsedHeading,
          true,
        );
        indexedCount = upRes.accepted.length;
      }

      newNodeFiles.forEach((it) => {
        if (it.preview) URL.revokeObjectURL(it.preview);
      });
      setNewNodeFiles([]);
      setStitchNewNode360(false);
      setNewNodeName('');
      setNewNodeKeywords('');
      setPendingCoords(null);

      await loadMapBundle(true);
      await refreshVenues();
      setSelectedNodeId(created.id);
      setEditorMode('select');
      showToast(
        indexedCount > 0
          ? `Created "${created.name}" & indexed ${indexedCount} photo/360°!`
          : `Created "${created.name}"${autoLinkDropped ? ' & linked path' : ''}!`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not create node.');
    } finally {
      setCreatingNode(false);
    }
  };

  const handleSaveSelectedNode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedNode || !selectedSlug) return;
    setSavingNode(true);
    try {
      const nextX = Number(editX);
      const nextY = Number(editY);
      const targetFloorInfo = allVenueFloors.find((fl) => fl.floorId === editFloorId);
      await updateAdminNode(selectedNode.id, {
        name: editName.trim(),
        kind: editKind,
        category: editCategory.trim() || null,
        keywords: editKeywords.trim(),
        is_place: editIsPlace,
        x: Number.isFinite(nextX) ? nextX : selectedNode.x,
        y: Number.isFinite(nextY) ? nextY : selectedNode.y,
        building_id: targetFloorInfo?.buildingId,
        floor_id: targetFloorInfo?.floorId,
      });
      if (targetFloorInfo && targetFloorInfo.level !== selectedLevel) {
        setSelectedBuildingId(targetFloorInfo.buildingId);
        setSelectedLevel(targetFloorInfo.level);
      }
      await loadMapBundle(true);
      await refreshVenues();
      showToast(`Saved changes to ${editName.trim()}!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update spot.');
    } finally {
      setSavingNode(false);
    }
  };

  // Snap selected pin vertically or horizontally to align cleanly with nearest corridor waypoint
  const handleAlignSelectedPinToCorridor = async (axis: 'x' | 'y') => {
    if (!selectedNode || !graph || !selectedSlug) return;
    const peers = graph.nodes.filter(
      (n) => n.level === selectedNode.level && n.id !== selectedNode.id,
    );
    if (peers.length === 0) return;
    const corridors = peers.filter(
      (n) => !n.is_place || n.kind.toLowerCase() === 'corridor',
    );
    const pool = corridors.length > 0 ? corridors : peers;
    let nearest = pool[0];
    let bestD = Math.hypot(nearest.x - selectedNode.x, nearest.y - selectedNode.y);
    for (const c of pool.slice(1)) {
      const d = Math.hypot(c.x - selectedNode.x, c.y - selectedNode.y);
      if (d < bestD) {
        bestD = d;
        nearest = c;
      }
    }
    pushUndo({
      type: 'move_node',
      nodeId: selectedNode.id,
      prevX: selectedNode.x,
      prevY: selectedNode.y,
      label: `Align ${selectedNode.name}`,
    });
    const patch = axis === 'x' ? { x: nearest.x } : { y: nearest.y };
    await updateAdminNode(selectedNode.id, patch);
    await loadMapBundle(true);
    showToast(
      `Aligned ${selectedNode.name} ${axis.toUpperCase()} to ${nearest.name} (${
        axis === 'x' ? nearest.x : nearest.y
      }m)!`,
    );
  };

  const handleDeleteSelectedNode = async () => {
    if (!selectedNode || !selectedSlug) return;
    if (!window.confirm(`Delete "${selectedNode.name}" and its connected edges?`)) return;
    setBusyAction(true);
    try {
      await deleteAdminNode(selectedNode.id);
      setSelectedNodeId(null);
      await loadMapBundle(true);
      await refreshVenues();
      showToast(`Deleted ${selectedNode.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete node.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleDeleteSelectedEdge = async () => {
    if (!selectedEdge || !selectedSlug) return;
    setBusyAction(true);
    try {
      await deleteAdminEdge(selectedEdge.id);
      setSelectedEdgeId(null);
      await loadMapBundle(true);
      showToast('Removed corridor edge.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete edge.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleCrossFloorConnect = async () => {
    if (!selectedSlug || !connectFromNodeId || !crossFloorTargetId) return;
    setBusyAction(true);
    try {
      const created = await createAdminEdge(selectedSlug, {
        source: connectFromNodeId,
        target: crossFloorTargetId,
        kind: edgeKind === 'walk' ? 'lift' : edgeKind,
        accessible: edgeAccessible,
        stretcher_ok: edgeStretcherOk,
      });
      pushUndo({ type: 'create_edge', edgeId: created.id, label: 'Cross-floor shaft' });
      setCrossFloorTargetId('');
      await loadMapBundle(true);
      showToast('Connected cross-floor vertical shaft (Lift / Stairs)!');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to connect floors.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleCreateBuilding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSlug || !bldgName.trim()) return;
    setBusyAction(true);
    try {
      const created = await createAdminBuilding(selectedSlug, {
        name: bldgName.trim(),
        w: Number(bldgW) || 60,
        d: Number(bldgD) || 42,
        x: Number(bldgX) || 0,
        y: Number(bldgY) || 0,
      });
      setBldgName('');
      setShowAddBuilding(false);
      await loadMapBundle(true);
      setSelectedBuildingId(created.id);
      await refreshVenues();
      showToast(`Added building "${created.name}"!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to create building.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleUpdateBuilding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSlug || !activeBuilding || !editBldgName.trim()) return;
    setBusyAction(true);
    try {
      await updateAdminBuilding(activeBuilding.id, {
        name: editBldgName.trim(),
        w: Number(editBldgW) || activeBuilding.w,
        d: Number(editBldgD) || activeBuilding.d,
        x: Number(editBldgX) || 0,
        y: Number(editBldgY) || 0,
      });
      setShowEditBuilding(false);
      await loadMapBundle(true);
      await refreshVenues();
      showToast(`Updated building "${editBldgName.trim()}"!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update building.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleCleanVenueMapData = async () => {
    if (!venue) return;
    if (
      !window.confirm(
        `Reset custom added pins, walking edges, and uploaded photos for "${venue.name}" back to a clean starting state?`,
      )
    ) {
      return;
    }
    setBusyAction(true);
    try {
      const res = await cleanAdminVenueData(venue.slug, true);
      setSelectedNodeId(null);
      setSelectedEdgeId(null);
      setTestedRoute(null);
      setUndoStack([]);
      await loadMapBundle(true);
      await refreshVenues();
      showToast(
        `Cleaned workspace: ${res.nodes_deleted} pins, ${res.edges_deleted} paths, and ${res.photos_deleted} photos cleared.`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not clean venue data.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleCreateFloor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSlug || !activeBuilding) return;
    const lvl = Number(floorLevel);
    setBusyAction(true);
    try {
      await createAdminFloor(selectedSlug, {
        building_id: activeBuilding.id,
        level: lvl,
        name: floorName.trim() || undefined,
      });
      setFloorName('');
      setShowAddFloor(false);
      setSelectedLevel(lvl);
      await loadMapBundle(true);
      await refreshVenues();
      showToast(`Added ${formatLevel(lvl)} to ${activeBuilding.name}!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to add floor.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleUploadBlueprint = async (file: File | undefined) => {
    if (!file || !activeBuilding || !selectedSlug) return;
    setBusyAction(true);
    try {
      const ensured = await ensureTargetFloorOnActiveBuilding();
      if (!ensured) return;
      const up = await uploadFloorBlueprint(ensured.floor.id, file);
      // Automatically match building depth to the uploaded architectural drawing's aspect ratio!
      if (up.width > 0 && up.height > 0) {
        const aspect = up.width / up.height;
        const nextD = Math.max(20, Math.round(ensured.building.w / Math.max(0.35, aspect)));
        await updateAdminBuilding(ensured.building.id, { d: nextD });
      }
      showToast('Scanning blueprint with RapidOCR to auto-plot room numbers...');
      const autoRes = await autoPlotBlueprintRooms(
        selectedSlug,
        ensured.building.id,
        ensured.floor.id,
        file,
        true,
      );
      await loadMapBundle(true);
      await refreshVenues();
      setShowBlueprintCalibrator(true);
      if (autoRes.plotted > 0) {
        showToast(
          `✅ Blueprint uploaded & auto-plotted ${autoRes.plotted} room(s) (${autoRes.roomNames.slice(0, 5).join(', ')}${autoRes.roomNames.length > 5 ? '...' : ''})! Now upload your walkthrough video to attach room views.`,
        );
      } else {
        showToast(
          `Floorplan uploaded to ${ensured.floor.name}! Click "Blueprint + Video Auto-Map" or "Scan Rooms (OCR)" to map rooms.`,
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Blueprint upload failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handlePatchBlueprintTransform = async (patch: Partial<BlueprintTransform>) => {
    if (!activeFloor || !selectedSlug) return;
    await updateFloorBlueprintTransform(activeFloor.id, patch);
    await loadMapBundle(true);
  };

  const handleFitBuildingToBlueprintAspect = async () => {
    if (!activeFloor?.blueprint_url || !activeBuilding) return;
    const bpUrl = mediaUrl(activeFloor.blueprint_url);
    const dims = await new Promise<{ w: number; h: number } | null>((resolve) => {
      const im = new Image();
      im.onload = () => resolve({ w: im.naturalWidth || 1, h: im.naturalHeight || 1 });
      im.onerror = () => resolve(null);
      im.src = bpUrl;
    });
    if (!dims) return;
    const rot = activeFloor.blueprint_transform?.rotationDeg ?? 0;
    const effW = rot === 90 || rot === 270 ? dims.h : dims.w;
    const effH = rot === 90 || rot === 270 ? dims.w : dims.h;
    const nextD = Math.max(18, Math.round(activeBuilding.w * (effH / Math.max(1, effW))));
    await updateAdminBuilding(activeBuilding.id, { d: nextD });
    await updateFloorBlueprintTransform(activeFloor.id, {
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      fitMode: 'contain',
    });
    await loadMapBundle(true);
    showToast(`Matched ${activeBuilding.name} aspect ratio (${activeBuilding.w}m × ${nextD}m) 1:1 to floorplan!`);
  };

  const handleRemoveFloorBlueprint = async () => {
    if (!activeFloor) return;
    await removeFloorBlueprint(activeFloor.id);
    setShowBlueprintCalibrator(false);
    await loadMapBundle(true);
    showToast(`Removed floorplan blueprint from ${activeFloor.name}.`);
  };

  const handleUploadCover = async (file: File | undefined) => {
    if (!file || !selectedSlug) return;
    setBusyAction(true);
    try {
      await uploadAdminVenueCover(selectedSlug, file);
      await loadMapBundle(true);
      await refreshVenues();
      showToast('Venue cover photo updated!');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cover upload failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleSetSpecialVenueNode = async (
    field: 'entrance_node_id' | 'emergency_node_id',
    nodeId: string,
  ) => {
    if (!selectedSlug) return;
    try {
      await updateAdminVenue(selectedSlug, { [field]: nodeId || null });
      await loadMapBundle(true);
      showToast(
        field === 'entrance_node_id'
          ? 'Updated Main Entrance pin!'
          : 'Updated Emergency Destination pin!',
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not update venue setting.');
    }
  };

  const handleDeleteCurrentVenue = async () => {
    if (!venue) return;
    if (
      !window.confirm(
        `Permanently delete venue "${venue.name}" and all its mapped nodes and uploaded photos?`,
      )
    ) {
      return;
    }
    setBusyAction(true);
    try {
      await deleteAdminVenue(venue.slug);
      await refreshVenues();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not delete venue.');
    } finally {
      setBusyAction(false);
    }
  };

  // Per-photo actions inside Selected Pin Inspector
  const handleInspectorRotatePhoto = async (photoId: string) => {
    try {
      await rotateAdminPhoto90(photoId);
      await loadMapBundle(true);
      showToast('Rotated photo 90°!');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not rotate photo.');
    }
  };

  const handleInspectorPromotePhoto = async (photoId: string) => {
    if (!selectedSlug) return;
    await promoteAdminPhotoCover(selectedSlug, photoId, false);
    await loadMapBundle(true);
    showToast('Set as primary photo for this spot!');
  };

  const handleInspectorDeletePhoto = async (photoId: string) => {
    await deleteAdminPhoto(photoId);
    await loadMapBundle(true);
    await refreshVenues();
    showToast('Removed photo.');
  };

  const handleInspectorUpdatePhotoMeta = async (
    photoId: string,
    patch: { heading_deg?: number | null; ocr_text?: string; node_id?: string },
  ) => {
    await updateAdminPhoto(photoId, patch);
    await loadMapBundle(true);
    showToast(patch.node_id ? 'Moved photo to selected room!' : 'Updated photo metadata!');
  };

  const matchingQuickJumpPins = useMemo(() => {
    if (!graph) return [];
    const q = pinSearchQuery.trim().toLowerCase();
    const list = graph.nodes.filter((n) => {
      if (!q) return n.level === selectedLevel;
      return (
        n.name.toLowerCase().includes(q) ||
        (n.keywords || '').toLowerCase().includes(q) ||
        n.kind.toLowerCase().includes(q)
      );
    });
    return list.slice(0, 30);
  }, [graph, pinSearchQuery, selectedLevel]);

  // Live Map Health Check Report (updates reactively on every edit in <1ms)
  const healthReport = useMemo(
    () => runVenueMapHealthCheck(venue, graph, dataset),
    [venue, graph, dataset],
  );

  // Blueprint OCR Scanner: upload a blueprint directly from inside the scanner modal & match aspect ratio
  const handleUploadBlueprintForScanner = async (file: File) => {
    if (!activeBuilding || !selectedSlug) return null;
    const ensured = await ensureTargetFloorOnActiveBuilding();
    if (!ensured) return null;
    const up = await uploadFloorBlueprint(ensured.floor.id, file);
    let nextD = ensured.building.d;
    if (up.width > 0 && up.height > 0) {
      const aspect = up.width / up.height;
      nextD = Math.max(20, Math.round(ensured.building.w / Math.max(0.35, aspect)));
      await updateAdminBuilding(ensured.building.id, { d: nextD });
    }
    await loadMapBundle(true);
    return {
      url: up.blueprint_url,
      building: { ...ensured.building, d: nextD },
    };
  };

  // Blueprint OCR Scanner: drop all admin-approved detected room labels onto the floorplan
  const handleCommitBlueprintOcrPins = async (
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
  ) => {
    if (!selectedSlug || !activeBuilding || pins.length === 0) return;
    setBusyAction(true);
    try {
      const ensured = await ensureTargetFloorOnActiveBuilding();
      if (!ensured) return;
      let firstCreatedId: string | null = null;
      for (const p of pins) {
        const created = await createAdminNode(selectedSlug, {
          building_id: ensured.building.id,
          floor_id: ensured.floor.id,
          name: p.name,
          kind: p.kind,
          category: p.category,
          x: p.x,
          y: p.y,
          keywords: p.raw_text,
          is_place: p.is_place,
          auto_connect: false,
        });
        if (!firstCreatedId) firstCreatedId = created.id;
        pushUndo({ type: 'create_node', nodeId: created.id, label: `OCR Pin ${created.name}` });
      }
      if (autoConnect) {
        await autoConnectAdminGraph(selectedSlug);
      }
      await loadMapBundle(true);
      await refreshVenues();
      if (firstCreatedId) setSelectedNodeId(firstCreatedId);
      setEditorMode('select');
      showToast(
        `Dropped ${pins.length} scanned room pin${pins.length === 1 ? '' : 's'} onto ${ensured.floor.name}${autoConnect ? ' & auto-connected paths' : ''}!`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to create scanned room pins.');
    } finally {
      setBusyAction(false);
    }
  };

  // Map Health Check: Jump straight to the pin or floor mentioned in an issue
  const handleJumpToHealthIssue = (issue: MapHealthIssue) => {
    if (issue.nodeId && graph) {
      const target = graph.nodes.find((n) => n.id === issue.nodeId);
      if (target) {
        if (target.building_id) setSelectedBuildingId(target.building_id);
        setSelectedLevel(target.level);
        setSelectedNodeId(target.id);
        setSelectedEdgeId(null);
        setEditorMode('select');
        return;
      }
    }
    if (issue.level !== undefined) {
      setSelectedLevel(issue.level);
    }
  };

  // Map Health Check: 1-Click Fix for an individual issue
  const handleApplyHealthFix = async (issue: MapHealthIssue) => {
    if (!selectedSlug || !issue.fixAction) return;
    const action = issue.fixAction;
    if (action.type === 'jump_to_photo_upload') {
      handleJumpToHealthIssue(issue);
      setHealthModalOpen(false);
      window.setTimeout(() => {
        inspectorPhotoRef.current?.click();
      }, 150);
      return;
    }
    if (action.type === 'jump_to_level') {
      setSelectedLevel(action.level);
      setHealthModalOpen(false);
      return;
    }

    setFixingHealthId(issue.id);
    try {
      if (action.type === 'auto_connect_node') {
        if (action.targetNodeId) {
          await createAdminEdge(selectedSlug, {
            source: action.nodeId,
            target: action.targetNodeId,
            kind: 'walk',
            accessible: true,
            stretcher_ok: true,
          });
        } else {
          await autoConnectAdminGraph(selectedSlug);
        }
      } else if (action.type === 'auto_connect_all') {
        await autoConnectAdminGraph(selectedSlug);
      } else if (action.type === 'make_edge_accessible') {
        await updateAdminEdge(action.edgeId, { accessible: true, stretcher_ok: true });
      } else if (action.type === 'rename_duplicate') {
        await updateAdminNode(action.nodeId, { name: action.suggestedName });
      } else if (
        action.type === 'separate_pins' ||
        action.type === 'clamp_pin_inside_building'
      ) {
        await updateAdminNode(action.nodeId, { x: action.targetX, y: action.targetY });
      } else if (action.type === 'set_entrance') {
        await updateAdminVenue(selectedSlug, { entrance_node_id: action.nodeId });
      } else if (action.type === 'set_emergency') {
        await updateAdminVenue(selectedSlug, { emergency_node_id: action.nodeId });
      }

      await loadMapBundle(true);
      await refreshVenues();
      showToast(`Fixed: ${issue.title}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Auto-fix failed.');
    } finally {
      setFixingHealthId(null);
    }
  };

  // Map Health Check: 1-Click Fix ALL auto-fixable issues in a single pass
  const handleFixAllHealthIssues = async () => {
    if (!selectedSlug) return;
    const fixables = healthReport.issues.filter((i) => i.autoFixable && i.fixAction);
    if (fixables.length === 0) return;

    setFixingHealthId('__all__');
    let fixedCount = 0;
    let needsAutoConnect = false;
    try {
      for (const issue of fixables) {
        const action = issue.fixAction!;
        if (action.type === 'auto_connect_all' || action.type === 'auto_connect_node') {
          needsAutoConnect = true;
          fixedCount++;
          continue;
        }
        if (action.type === 'make_edge_accessible') {
          await updateAdminEdge(action.edgeId, { accessible: true, stretcher_ok: true });
          fixedCount++;
        } else if (action.type === 'rename_duplicate') {
          await updateAdminNode(action.nodeId, { name: action.suggestedName });
          fixedCount++;
        } else if (
          action.type === 'separate_pins' ||
          action.type === 'clamp_pin_inside_building'
        ) {
          await updateAdminNode(action.nodeId, { x: action.targetX, y: action.targetY });
          fixedCount++;
        } else if (action.type === 'set_entrance') {
          await updateAdminVenue(selectedSlug, { entrance_node_id: action.nodeId });
          fixedCount++;
        } else if (action.type === 'set_emergency') {
          await updateAdminVenue(selectedSlug, { emergency_node_id: action.nodeId });
          fixedCount++;
        }
      }
      if (needsAutoConnect) {
        await autoConnectAdminGraph(selectedSlug);
      }
      await loadMapBundle(true);
      await refreshVenues();
      showToast(`Auto-fixed ${fixedCount} map health issue${fixedCount === 1 ? '' : 's'}!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Bulk auto-fix encountered an error.');
    } finally {
      setFixingHealthId(null);
    }
  };

  if (!selectedSlug) {
    return (
      <div className="card p-10 text-center space-y-3 max-w-2xl mx-auto mt-8">
        <Sparkles className="h-8 w-8 text-indigo-600 mx-auto" />
        <h2 className="font-display text-xl font-extrabold text-slate-950">
          Create Your First Venue Map
        </h2>
        <p className="text-xs sm:text-sm text-slate-500">
          Click <strong>&ldquo;+ New Place&rdquo;</strong> in the top bar to initialize a clean venue workspace, then upload your floorplan and drop pins!
        </p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-20">
        <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
        <p className="mt-3 text-sm text-slate-500">
          Opening Visual Map Builder...
        </p>
      </div>
    );
  }

  if (error || !venue || !graph) {
    return (
      <ErrorState
        message={error || 'Unable to load map editor.'}
        onRetry={() => void loadMapBundle()}
      />
    );
  }

  const connectFromNode = connectFromNodeId
    ? graph.nodes.find((n) => n.id === connectFromNodeId) ?? null
    : null;
  const bpTransform: BlueprintTransform = activeFloor?.blueprint_transform ?? {
    opacity: 0.8,
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    rotationDeg: 0,
    fitMode: 'contain',
    locked: false,
  };
  const selectedNodePhotos = selectedDatasetNode?.photos ?? [];

  return (
    <div className="max-w-7xl mx-auto space-y-3 sm:space-y-4 pb-8">
      {/* Floating Non-Blocking Toast */}
      {toast && (
        <div className="fixed bottom-20 sm:bottom-4 left-1/2 -translate-x-1/2 z-40 max-w-md w-[calc(100%-1.5rem)] flex items-center justify-between gap-2 rounded-2xl bg-slate-950 px-4 py-3 text-xs font-extrabold text-emerald-300 shadow-2xl ring-1 ring-emerald-400/50">
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
            <span className="truncate">{toast}</span>
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-slate-400 hover:text-white shrink-0"
            aria-label="Dismiss notification"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Hidden Shared Inputs */}
      <input
        ref={coverInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          void handleUploadCover(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <input
        ref={photoStampInputRef}
        type="file"
        accept="image/*,video/*"
        multiple
        className="hidden"
        onChange={(e) => {
          void handleEnqueuePhotoStamps(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={quickReplacePhotoRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f || !selectedNode) return;
          const pid = replaceTargetPhotoId || selectedNodePhotos[0]?.id;
          if (pid) {
            void replacePhotoWithFile(pid, selectedNode, f);
          } else {
            void uploadFilesToTargetNode(selectedNode, [f], false);
          }
        }}
      />

      {/* TOP STUDIO HEADER + POWER ACTION BAR */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5">
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <h1 className="font-display text-base sm:text-2xl font-extrabold text-slate-950 truncate">
                Map Studio · {venue.name}
              </h1>
              <span className="chip bg-cyan-50 text-cyan-800 ring-1 ring-cyan-200 text-[11px]">
                {graph.nodes.length} Pins · {graph.edges.length} Paths ·{' '}
                {dataset?.totals.photos ?? 0} Photos
              </span>
              <button
                type="button"
                onClick={() => setHealthModalOpen(true)}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-extrabold ring-1 transition hover:brightness-95 ${
                  healthReport.counts.critical > 0 || healthReport.score < 60
                    ? 'bg-rose-50 text-rose-800 ring-rose-300'
                    : healthReport.counts.warning > 0 || healthReport.score < 85
                      ? 'bg-amber-50 text-amber-800 ring-amber-300'
                      : 'bg-emerald-50 text-emerald-800 ring-emerald-300'
                }`}
                title="Run Map Health Check (detect unreachable rooms, shaft gaps, duplicates & 1-click fixes)"
              >
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                <span>Health {healthReport.score}%</span>
                {healthReport.counts.critical + healthReport.counts.warning > 0 && (
                  <span className="rounded-full bg-white/80 px-1.5 py-0.2 text-[10px]">
                    {healthReport.counts.critical > 0
                      ? `${healthReport.counts.critical} err`
                      : `${healthReport.counts.warning} warn`}
                  </span>
                )}
              </button>
            </div>
            <p className="hidden sm:block text-xs text-slate-500 mt-0.5">
              Drop pins, drag images directly onto rooms or floorplans, press <kbd className="rounded bg-slate-200 px-1 py-0.5 font-mono text-[10px] text-slate-700">Ctrl+V</kbd> to paste photos, or generate entire corridor wings.
            </p>
          </div>

          {/* Mobile Compact Quick Controls */}
          <div className="flex lg:hidden items-center gap-1.5 shrink-0">
            {undoStack.length > 0 && (
              <button
                type="button"
                disabled={busyAction}
                onClick={() => void handleUndoLastAction()}
                className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-white text-slate-800 ring-1 ring-slate-300"
                title="Undo last map action"
              >
                <Undo2 className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              disabled={busyAction}
              onClick={() => setCamera360Open(true)}
              className="inline-flex h-10 items-center justify-center gap-1 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-600 px-3 text-xs font-extrabold text-white shadow-sm"
            >
              <Globe className="h-3.5 w-3.5 shrink-0" />
              <span>360°</span>
            </button>
            <button
              type="button"
              onClick={() => setMobileMapToolsOpen((v) => !v)}
              className={`inline-flex h-10 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-extrabold ring-1 transition ${
                mobileMapToolsOpen
                  ? 'bg-slate-900 text-white ring-slate-900'
                  : 'bg-white text-slate-800 ring-slate-300'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
              <span>{mobileMapToolsOpen ? 'Hide' : 'Tools'}</span>
            </button>
          </div>
        </div>

        <div
          className={`${
            mobileMapToolsOpen ? 'grid grid-cols-2' : 'hidden'
          } lg:flex lg:flex-wrap items-center gap-1.5`}
        >
          {undoStack.length > 0 && (
            <button
              type="button"
              disabled={busyAction}
              onClick={() => void handleUndoLastAction()}
              className="hidden lg:inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-white px-3 py-2 text-xs font-bold text-slate-800 ring-1 ring-slate-300 hover:bg-slate-50 transition"
              title={`Undo: ${undoStack[0].label} (Ctrl+Z)`}
            >
              <Undo2 className="h-3.5 w-3.5 text-indigo-600" />
              <span>Undo</span>
            </button>
          )}

          <button
            type="button"
            disabled={busyAction}
            onClick={() => setCamera360Open(true)}
            className="hidden lg:inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-600 px-3 py-2 text-xs font-extrabold text-white shadow-sm hover:from-cyan-400 hover:to-indigo-500 transition"
            title={
              selectedNode
                ? `Capture HD Photo or 360° Panorama for ${selectedNode.name}`
                : 'Capture HD Photo or 360° Panorama'
            }
          >
            <Globe className="h-3.5 w-3.5" />
            <span>{selectedNode ? `360° → ${selectedNode.name}` : '360° Camera'}</span>
          </button>

          <button
            type="button"
            disabled={preparingPhotoStamps || busyAction}
            onClick={() => photoStampInputRef.current?.click()}
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-indigo-50 px-3 py-2 text-xs font-extrabold text-indigo-800 ring-1 ring-indigo-200 hover:bg-indigo-100 transition"
            title="Pick multiple room photos and click each room's exact location on the floorplan!"
          >
            {preparingPhotoStamps ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
            ) : (
              <Wand2 className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
            )}
            <span>Photo-Pin Stamper</span>
          </button>

          <button
            type="button"
            onClick={() => setSmartSortModalOpen(true)}
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-cyan-50 px-3 py-2 text-xs font-extrabold text-cyan-900 ring-1 ring-cyan-200 hover:bg-cyan-100 transition"
            title="Bulk upload up to 60 door photos — Signboard OCR auto-matches each photo to its room!"
          >
            <Sparkles className="h-3.5 w-3.5 text-cyan-600 shrink-0" />
            <span>OCR Bulk Upload</span>
          </button>

          <button
            type="button"
            onClick={() => setWalkVideoModalOpen(true)}
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-white px-3 py-2 text-xs font-bold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50 transition"
            title="Auto-map corridor rooms & door numbers from a single walkthrough video!"
          >
            <Film className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
            <span>Walk Video</span>
          </button>

          <button
            type="button"
            onClick={() => setShowBatchGenerator((v) => !v)}
            className={`inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold ring-1 transition ${
              showBatchGenerator
                ? 'bg-indigo-600 text-white ring-indigo-600 shadow-sm'
                : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50'
            }`}
            title="Generate an aligned row or double-sided corridor of rooms (e.g. 101–110) in 1 click!"
          >
            <LayoutGrid className="h-3.5 w-3.5 shrink-0" />
            <span>Batch Wing</span>
          </button>

          <button
            type="button"
            disabled={busyAction}
            onClick={async () => {
              setBusyAction(true);
              try {
                const res = await autoConnectAdminGraph(venue.slug);
                await loadMapBundle(true);
                await refreshVenues();
                showToast(
                  `Smart MST connected ${res.total_nodes} spots & ${res.total_edges} paths (+${res.edges_created} new)!`,
                );
              } catch (err) {
                showToast(err instanceof Error ? err.message : 'Auto-connect failed.');
              } finally {
                setBusyAction(false);
              }
            }}
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white shadow-sm hover:bg-emerald-500 transition"
            title="Connect all disconnected rooms, corridors, and vertical lift/stair shafts intelligently"
          >
            <GitCommit className="h-3.5 w-3.5 shrink-0" />
            <span>Auto-Connect</span>
          </button>

          <button
            type="button"
            onClick={() => setShowScaleCalibrator((v) => !v)}
            className={`inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold ring-1 transition ${
              showScaleCalibrator
                ? 'bg-cyan-600 text-white ring-cyan-600 shadow-sm'
                : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50'
            }`}
            title="Calibrate real-world meters or walking steps between any 2 pins"
          >
            <Ruler className="h-3.5 w-3.5 shrink-0" />
            <span>Scale Ruler</span>
          </button>

          <button
            type="button"
            onClick={() => coverInputRef.current?.click()}
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-white px-3 py-2 text-xs font-bold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50 transition"
          >
            <ImageIcon className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
            <span>Cover</span>
          </button>

          <button
            type="button"
            disabled={busyAction}
            onClick={() => void handleCleanVenueMapData()}
            className="inline-flex min-h-[40px] items-center justify-center gap-1 rounded-xl bg-amber-50 px-2.5 py-2 text-xs font-bold text-amber-800 ring-1 ring-amber-200 hover:bg-amber-500 hover:text-white transition"
            title="Reset added pins, paths & uploaded photos"
          >
            <RotateCcw className="h-3.5 w-3.5 shrink-0" />
            <span>Reset</span>
          </button>

          <button
            type="button"
            disabled={busyAction}
            onClick={() => void handleDeleteCurrentVenue()}
            className="inline-flex min-h-[40px] items-center justify-center gap-1 rounded-xl bg-rose-50 px-2.5 py-2 text-xs font-bold text-rose-700 ring-1 ring-rose-200 hover:bg-rose-600 hover:text-white transition"
            title="Delete venue"
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" />
          </button>
        </div>
      </div>

      {/* SEQUENTIAL PHOTO-PIN STAMPER ACTIVE BANNER */}
      {photoStampQueue.length > 0 && (
        <div className="rounded-3xl bg-slate-950 p-3.5 text-white ring-2 ring-cyan-400 shadow-xl space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              {photoStampQueue[0].previewUrl ? (
                <img
                  src={photoStampQueue[0].previewUrl}
                  alt=""
                  className="h-12 w-16 rounded-xl object-cover ring-2 ring-cyan-400 shrink-0"
                />
              ) : (
                <div className="flex h-12 w-16 items-center justify-center rounded-xl bg-slate-800 text-cyan-300 shrink-0">
                  <Video className="h-5 w-5" />
                </div>
              )}
              <div className="min-w-0">
                <div className="text-[10px] font-black uppercase tracking-wider text-cyan-300">
                  👆 Click Exact Room Location on Floorplan ({photoStampQueue.length} Queued)
                </div>
                <div className="flex flex-wrap items-center gap-1.5 mt-1">
                  <input
                    type="text"
                    value={photoStampQueue[0].suggestedName}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPhotoStampQueue((prev) =>
                        prev.map((q, idx) => (idx === 0 ? { ...q, suggestedName: val } : q)),
                      );
                    }}
                    className="rounded-lg bg-white/15 px-2.5 py-1 text-xs font-extrabold text-white ring-1 ring-white/25 focus:outline-none focus:ring-2 focus:ring-cyan-400"
                    placeholder="Spot Name..."
                  />
                  <select
                    value={photoStampQueue[0].kind}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPhotoStampQueue((prev) =>
                        prev.map((q, idx) => (idx === 0 ? { ...q, kind: val } : q)),
                      );
                    }}
                    className="rounded-lg bg-slate-900 px-2 py-1 text-xs font-bold text-cyan-200 ring-1 ring-white/20"
                  >
                    {NODE_KINDS.map((nk) => (
                      <option key={nk.value} value={nk.value}>
                        {nk.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  const skipped = photoStampQueue[0];
                  if (skipped?.previewUrl) URL.revokeObjectURL(skipped.previewUrl);
                  setPhotoStampQueue((prev) => prev.slice(1));
                }}
                className="rounded-xl bg-white/10 px-3 py-1.5 text-xs font-bold text-slate-200 hover:bg-white/20"
              >
                Skip This Photo
              </button>
              <button
                type="button"
                onClick={() => {
                  photoStampQueue.forEach((q) => {
                    if (q.previewUrl) URL.revokeObjectURL(q.previewUrl);
                  });
                  setPhotoStampQueue([]);
                }}
                className="rounded-xl bg-rose-500/25 px-3 py-1.5 text-xs font-bold text-rose-200 ring-1 ring-rose-400/40 hover:bg-rose-600"
              >
                Clear Queue
              </button>
            </div>
          </div>
        </div>
      )}

      {/* BATCH CORRIDOR & ROOM ROW GENERATOR PANEL */}
      {showBatchGenerator && (
        <form
          onSubmit={(e) => void handleGenerateBatchWing(e)}
          className="card p-4 bg-gradient-to-br from-indigo-50 via-white to-cyan-50 ring-2 ring-indigo-400/60 space-y-3"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="inline-flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-indigo-800">
                <LayoutGrid className="h-4 w-4 text-indigo-600" />
                Batch Corridor &amp; Room Wing Generator
              </div>
              <p className="text-xs text-slate-600 mt-0.5">
                Generate an entire aligned hallway of rooms (e.g. Room 101 – Room 108) with automatic central corridor waypoints and doorway paths in 1 click!
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowBatchGenerator(false)}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-slate-500 ring-1 ring-slate-200 hover:text-slate-900"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-2.5 items-end">
            <div>
              <label className="label">Name Prefix</label>
              <input
                type="text"
                value={batchPrefix}
                onChange={(e) => setBatchPrefix(e.target.value)}
                placeholder="Room / Lab"
                className="input min-h-[40px] py-1.5 text-xs font-bold"
              />
            </div>
            <div>
              <label className="label">Start Number</label>
              <input
                type="number"
                value={batchStartNum}
                onChange={(e) => setBatchStartNum(e.target.value)}
                className="input min-h-[40px] py-1.5 text-xs font-bold"
              />
            </div>
            <div>
              <label className="label">Room Count</label>
              <input
                type="number"
                min="2"
                max="24"
                value={batchCount}
                onChange={(e) => setBatchCount(e.target.value)}
                className="input min-h-[40px] py-1.5 text-xs font-bold"
              />
            </div>
            <div>
              <label className="label">Number Step</label>
              <input
                type="number"
                min="1"
                max="10"
                value={batchStepNum}
                onChange={(e) => setBatchStepNum(e.target.value)}
                className="input min-h-[40px] py-1.5 text-xs font-bold"
              />
            </div>
            <div>
              <label className="label">Spacing (m)</label>
              <input
                type="number"
                min="4"
                max="40"
                value={batchSpacingM}
                onChange={(e) => setBatchSpacingM(e.target.value)}
                className="input min-h-[40px] py-1.5 text-xs font-bold"
              />
            </div>
            <div>
              <label className="label">Wing Layout</label>
              <select
                value={batchLayout}
                onChange={(e) =>
                  setBatchLayout(
                    e.target.value as 'horizontal' | 'vertical' | 'double_corridor',
                  )
                }
                className="input min-h-[40px] py-1.5 text-xs font-bold"
              >
                <option value="double_corridor">Double-Sided Hallway</option>
                <option value="horizontal">Horizontal Row</option>
                <option value="vertical">Vertical Wing</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={busyAction}
              className="col-span-2 sm:col-span-1 min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-extrabold text-white shadow hover:bg-indigo-500 disabled:opacity-50"
            >
              <Plus className="h-4 w-4" />
              <span>Generate</span>
            </button>
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={batchIncludeCorridor}
              onChange={(e) => setBatchIncludeCorridor(e.target.checked)}
              className="rounded text-indigo-600"
            />
            <span>Auto-create central corridor spine &amp; connect all room doorways</span>
          </label>
        </form>
      )}

      {/* 2-POINT MAP SCALE CALIBRATION BAR */}
      {showScaleCalibrator && (
        <form
          onSubmit={(e) => void handleApplyScaleCalibration(e)}
          className="card p-4 bg-gradient-to-br from-cyan-50 via-white to-indigo-50 ring-2 ring-cyan-400/60 space-y-3"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="inline-flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-cyan-800">
                <Ruler className="h-4 w-4 text-cyan-600" />
                2-Point Real-World Distance Calibration
              </div>
              <p className="text-xs text-slate-600 mt-0.5">
                Pick any 2 pins on this floor (highlighted by the cyan dashed ruler on the map) and enter the real distance in <strong>meters</strong> or <strong>walking steps</strong>.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowScaleCalibrator(false)}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-slate-500 ring-1 ring-slate-200 hover:text-slate-900"
              aria-label="Close scale calibrator"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {floorNodesForCalibration.length < 2 ? (
            <p className="text-xs font-semibold text-amber-800 bg-amber-50 rounded-xl px-3 py-2 ring-1 ring-amber-200">
              Add at least 2 pins on this floor first to calibrate real-world scale.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 items-end">
              <div>
                <label className="label">Point A (Start)</label>
                <select
                  value={calNodeA}
                  onChange={(e) => setCalNodeA(e.target.value)}
                  className="input min-h-[42px] py-2 text-xs font-bold"
                >
                  {floorNodesForCalibration.map((n) => (
                    <option key={n.id} value={n.id}>
                      📍 {n.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label">Point B (End)</label>
                <select
                  value={calNodeB}
                  onChange={(e) => setCalNodeB(e.target.value)}
                  className="input min-h-[42px] py-2 text-xs font-bold"
                >
                  {floorNodesForCalibration
                    .filter((n) => n.id !== calNodeA)
                    .map((n) => (
                      <option key={n.id} value={n.id}>
                        🏁 {n.name}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="label">
                  Real Distance (Now: {currentCalibrationPairMeters} m)
                </label>
                <div className="flex gap-1">
                  <input
                    type="number"
                    step="0.5"
                    min="0.5"
                    required
                    value={calValue}
                    onChange={(e) => setCalValue(e.target.value)}
                    className="input min-h-[42px] py-2 text-xs font-bold flex-1"
                  />
                  <select
                    value={calUnit}
                    onChange={(e) => setCalUnit(e.target.value as 'meters' | 'steps')}
                    className="min-h-[42px] rounded-xl bg-white px-2.5 text-xs font-bold text-slate-800 ring-1 ring-slate-200"
                    aria-label="Distance unit"
                  >
                    <option value="meters">Meters</option>
                    <option value="steps">Steps</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="label">Apply Scale To</label>
                <select
                  value={calScope}
                  onChange={(e) => setCalScope(e.target.value as 'floor' | 'all')}
                  className="input min-h-[42px] py-2 text-xs font-bold"
                >
                  <option value="all">All Floors in Venue</option>
                  <option value="floor">This Floor Only</option>
                </select>
              </div>
              <button
                type="submit"
                disabled={busyAction || !currentCalibrationPairMeters}
                className="min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-cyan-600 px-4 py-2 text-xs font-extrabold text-white shadow hover:bg-cyan-500 disabled:opacity-50"
              >
                <Ruler className="h-4 w-4" />
                <span>Apply Scale</span>
              </button>
            </div>
          )}
        </form>
      )}

      {/* BUILDING, FLOOR & BLUEPRINT MANAGEMENT BAR */}
      <div
        className={`${
          mobileMapToolsOpen ||
          showEditBuilding ||
          showAddBuilding ||
          showAddFloor ||
          showBlueprintCalibrator
            ? 'flex'
            : 'hidden'
        } lg:flex card p-3.5 sm:p-4 flex-wrap items-center justify-between gap-3`}
      >
        <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
          {/* Building Selector */}
          <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
            <Building2 className="h-4 w-4 text-indigo-600 shrink-0 hidden sm:block" />
            <select
              value={activeBuilding?.id || ''}
              onChange={(e) => {
                const b = venue.buildings.find((x) => x.id === e.target.value);
                setSelectedBuildingId(e.target.value);
                if (b && b.floors[0]) setSelectedLevel(b.floors[0].level);
              }}
              className="w-full sm:w-auto min-w-0 min-h-[40px] rounded-xl bg-slate-100 px-3 py-2 text-xs font-bold text-slate-900 ring-1 ring-slate-200"
            >
              {venue.buildings.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.w}m × {b.d}m)
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                setShowEditBuilding((v) => !v);
                setShowAddBuilding(false);
              }}
              className="flex-1 sm:flex-none inline-flex min-h-[40px] items-center justify-center gap-1 rounded-xl bg-slate-100 px-3 py-2 text-xs font-bold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-200"
              title="Edit building name & dimensions"
            >
              <Pencil className="h-3.5 w-3.5" />
              <span>Edit</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setShowAddBuilding((v) => !v);
                setShowEditBuilding(false);
              }}
              className="flex-1 sm:flex-none min-h-[40px] inline-flex items-center justify-center rounded-xl bg-indigo-50 px-3 py-2 text-xs font-bold text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-100"
            >
              + Building
            </button>
          </div>

          {/* Floor Selector */}
          {activeBuilding && (
            <div className="flex items-center gap-1.5 w-full sm:w-auto">
              <Layers className="h-4 w-4 text-cyan-600 shrink-0 hidden sm:block" />
              <select
                value={String(selectedLevel)}
                onChange={(e) => setSelectedLevel(Number(e.target.value))}
                className="flex-1 sm:flex-none min-h-[40px] rounded-xl bg-slate-100 px-3 py-2 text-xs font-bold text-slate-900 ring-1 ring-slate-200"
              >
                {activeBuilding.floors
                  .slice()
                  .sort((a, b) => a.level - b.level)
                  .map((f) => (
                    <option key={f.id} value={String(f.level)}>
                      {formatLevel(f.level, f.name)}
                      {f.blueprint_url ? ' (Blueprint ✓)' : ''}
                    </option>
                  ))}
              </select>
              <button
                type="button"
                onClick={() => setShowAddFloor((v) => !v)}
                className="min-h-[40px] shrink-0 rounded-xl bg-cyan-50 px-3 py-2 text-xs font-bold text-cyan-800 ring-1 ring-cyan-200 hover:bg-cyan-100"
              >
                + Floor
              </button>
              <button
                type="button"
                onClick={() => setCopyFloorModalOpen(true)}
                className="min-h-[40px] shrink-0 inline-flex items-center gap-1 rounded-xl bg-indigo-50 px-3 py-2 text-xs font-extrabold text-indigo-800 ring-1 ring-indigo-200 hover:bg-indigo-100"
                title="Copy this floor's rooms, corridors, and paths to another floor with auto-renumbering & lift/stair links!"
              >
                <Copy className="h-3.5 w-3.5" />
                <span>Copy Floor</span>
              </button>
            </div>
          )}

          {/* Blueprint Uploader + Calibrator Toggle */}
          {activeBuilding && (
            <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
              <input
                ref={blueprintInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  void handleUploadBlueprint(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => blueprintInputRef.current?.click()}
                className="flex-1 sm:flex-none min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-slate-800"
              >
                <Upload className="h-3.5 w-3.5 text-cyan-400" />
                {activeFloor?.blueprint_url ? 'Replace Blueprint' : 'Upload Blueprint'}
              </button>
              <button
                type="button"
                onClick={() => setWalkVideoModalOpen(true)}
                className="min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-600 to-cyan-600 px-3.5 py-2 text-xs font-extrabold text-white shadow-sm hover:from-emerald-500 hover:to-cyan-500 transition"
                title="Upload your floor blueprint + corridor walkthrough video to auto-recognize room numbers, plot rooms, and connect walkable routes!"
              >
                <Film className="h-3.5 w-3.5" />
                <span>Blueprint + Video Auto-Map</span>
              </button>
              <button
                type="button"
                onClick={() => setBlueprintOcrModalOpen(true)}
                className="min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 px-3 py-2 text-xs font-extrabold text-white shadow-sm hover:from-indigo-500 hover:to-cyan-500 transition"
                title="Auto-read room numbers, labs, lifts, stairs & washrooms directly off the floorplan blueprint using AI OCR!"
              >
                <ScanText className="h-3.5 w-3.5" />
                <span>Scan Rooms (OCR)</span>
              </button>
              <button
                type="button"
                disabled={busyAction || graph.nodes.length < 2}
                onClick={() => void handleAutoTraceBlueprintCorridors()}
                className="min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-extrabold text-slate-950 shadow-sm hover:bg-amber-400 disabled:opacity-50 transition"
                title="Auto-trace wall-avoiding hallway corridors from the blueprint and snap every room doorway at clean 90° T-junctions!"
              >
                <Wand2 className="h-3.5 w-3.5" />
                <span>Trace Corridors</span>
              </button>
              {activeFloor?.blueprint_url && (
                <button
                  type="button"
                  onClick={() => setShowBlueprintCalibrator((v) => !v)}
                  className={`min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-extrabold ring-1 transition ${
                    showBlueprintCalibrator
                      ? 'bg-cyan-600 text-white ring-cyan-600'
                      : 'bg-cyan-50 text-cyan-900 ring-cyan-200 hover:bg-cyan-100'
                  }`}
                  title="Align, rotate, scale, fade, or lock the floorplan drawing underneath your pins"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>Align Blueprint</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Entrance / Emergency Default Selectors */}
        <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-2 text-xs w-full lg:w-auto">
          <select
            value={venue.entrance_node_id || ''}
            onChange={(e) =>
              void handleSetSpecialVenueNode('entrance_node_id', e.target.value)
            }
            className="min-h-[40px] rounded-xl bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 ring-1 ring-slate-200"
            title="Default Main Entrance"
          >
            <option value="">Main Entrance: Auto</option>
            {graph.nodes.map((n) => (
              <option key={n.id} value={n.id}>
                Entrance: {n.name}
              </option>
            ))}
          </select>

          <select
            value={venue.emergency_node_id || ''}
            onChange={(e) =>
              void handleSetSpecialVenueNode('emergency_node_id', e.target.value)
            }
            className="min-h-[40px] rounded-xl bg-rose-50/70 px-3 py-2 text-xs font-semibold text-rose-800 ring-1 ring-rose-200"
            title="Emergency SOS Destination"
          >
            <option value="">SOS Target: None</option>
            {graph.nodes.map((n) => (
              <option key={n.id} value={n.id}>
                SOS: {n.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* ADVANCED BLUEPRINT ALIGNMENT & CALIBRATION BAR */}
      {showBlueprintCalibrator && activeFloor?.blueprint_url && (
        <div className="card p-4 bg-slate-950 text-white ring-1 ring-cyan-400/40 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-extrabold uppercase tracking-wider text-cyan-300">
                📐 Floorplan Blueprint Alignment Studio · {activeFloor.name}
              </div>
              <p className="text-[11px] text-slate-400">
                Adjust opacity, rotation, scale, and X/Y offset without moving your already-placed pins! Lock when aligned.
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setBlueprintOcrModalOpen(true)}
                className="inline-flex items-center gap-1 rounded-xl bg-indigo-500 px-3 py-1.5 text-[11px] font-extrabold text-white hover:bg-indigo-400"
              >
                <ScanText className="h-3 w-3" /> Scan Rooms (OCR)
              </button>
              <button
                type="button"
                onClick={() => void handleFitBuildingToBlueprintAspect()}
                className="rounded-xl bg-cyan-500/20 px-3 py-1.5 text-[11px] font-extrabold text-cyan-200 ring-1 ring-cyan-400/40 hover:bg-cyan-500/30"
              >
                1:1 Fit Aspect Ratio
              </button>
              <button
                type="button"
                onClick={() =>
                  void handlePatchBlueprintTransform({ locked: !bpTransform.locked })
                }
                className={`inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-[11px] font-extrabold ring-1 ${
                  bpTransform.locked
                    ? 'bg-amber-400 text-slate-950 ring-amber-300'
                    : 'bg-white/10 text-slate-200 ring-white/20 hover:bg-white/15'
                }`}
              >
                {bpTransform.locked ? (
                  <>
                    <Lock className="h-3 w-3" /> Locked
                  </>
                ) : (
                  <>
                    <Unlock className="h-3 w-3" /> Lock Building
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => void handleRemoveFloorBlueprint()}
                className="rounded-xl bg-rose-500/20 px-2.5 py-1.5 text-[11px] font-bold text-rose-300 ring-1 ring-rose-400/30 hover:bg-rose-600 hover:text-white"
              >
                Remove
              </button>
              <button
                type="button"
                onClick={() => setShowBlueprintCalibrator(false)}
                className="rounded-xl bg-white/10 p-1.5 text-slate-300 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 items-end text-xs">
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                Opacity ({Math.round(bpTransform.opacity * 100)}%)
              </label>
              <input
                type="range"
                min="0.15"
                max="1"
                step="0.05"
                value={bpTransform.opacity}
                onChange={(e) =>
                  void handlePatchBlueprintTransform({ opacity: Number(e.target.value) })
                }
                className="w-full accent-cyan-400"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                Zoom Scale ({Math.round(bpTransform.scale * 100)}%)
              </label>
              <input
                type="range"
                min="0.4"
                max="2.5"
                step="0.05"
                value={bpTransform.scale}
                onChange={(e) =>
                  void handlePatchBlueprintTransform({ scale: Number(e.target.value) })
                }
                className="w-full accent-cyan-400"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                Offset X (m)
              </label>
              <input
                type="number"
                step="0.5"
                value={bpTransform.offsetX}
                onChange={(e) =>
                  void handlePatchBlueprintTransform({ offsetX: Number(e.target.value) || 0 })
                }
                className="w-full rounded-xl bg-white/10 px-2.5 py-1.5 text-xs font-bold text-white ring-1 ring-white/20"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                Offset Y (m)
              </label>
              <input
                type="number"
                step="0.5"
                value={bpTransform.offsetY}
                onChange={(e) =>
                  void handlePatchBlueprintTransform({ offsetY: Number(e.target.value) || 0 })
                }
                className="w-full rounded-xl bg-white/10 px-2.5 py-1.5 text-xs font-bold text-white ring-1 ring-white/20"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                Fit Mode
              </label>
              <select
                value={bpTransform.fitMode}
                onChange={(e) =>
                  void handlePatchBlueprintTransform({
                    fitMode: e.target.value as 'contain' | 'stretch' | 'cover',
                  })
                }
                className="w-full rounded-xl bg-slate-900 px-2.5 py-1.5 text-xs font-bold text-white ring-1 ring-white/20"
              >
                <option value="contain">Uncropped Fit (Recommended)</option>
                <option value="stretch">Stretch to Building Frame</option>
                <option value="cover">Fill &amp; Crop Edges</option>
              </select>
            </div>

            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => {
                  const nextRot = (((bpTransform.rotationDeg + 90) % 360) as 0 | 90 | 180 | 270);
                  void handlePatchBlueprintTransform({ rotationDeg: nextRot });
                }}
                className="flex-1 inline-flex items-center justify-center gap-1 rounded-xl bg-white/15 px-2.5 py-2 text-xs font-bold text-white hover:bg-white/25"
              >
                <RotateCw className="h-3.5 w-3.5 text-cyan-300" />
                <span>{bpTransform.rotationDeg}°</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  void handlePatchBlueprintTransform({
                    opacity: 0.8,
                    scale: 1,
                    offsetX: 0,
                    offsetY: 0,
                    rotationDeg: 0,
                    fitMode: 'contain',
                  })
                }
                className="rounded-xl bg-white/10 px-2.5 py-2 text-xs font-bold text-slate-300 hover:text-white"
                title="Reset blueprint transform"
              >
                Reset
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Building / Add Building / Add Floor Inline Forms */}
      {showEditBuilding && activeBuilding && (
        <form
          onSubmit={(e) => void handleUpdateBuilding(e)}
          className="card p-4 grid grid-cols-2 sm:grid-cols-6 gap-3 items-end bg-amber-50/40"
        >
          <div className="col-span-2">
            <label className="label">Building Name *</label>
            <input
              type="text"
              required
              value={editBldgName}
              onChange={(e) => setEditBldgName(e.target.value)}
              className="input py-2 text-xs"
            />
          </div>
          <div>
            <label className="label">Width (m)</label>
            <input
              type="number"
              value={editBldgW}
              onChange={(e) => setEditBldgW(e.target.value)}
              className="input py-2 text-xs"
            />
          </div>
          <div>
            <label className="label">Depth (m)</label>
            <input
              type="number"
              value={editBldgD}
              onChange={(e) => setEditBldgD(e.target.value)}
              className="input py-2 text-xs"
            />
          </div>
          <div>
            <label className="label">Offset X / Y (m)</label>
            <div className="flex gap-1">
              <input
                type="number"
                value={editBldgX}
                onChange={(e) => setEditBldgX(e.target.value)}
                placeholder="X"
                className="input py-2 text-xs"
              />
              <input
                type="number"
                value={editBldgY}
                onChange={(e) => setEditBldgY(e.target.value)}
                placeholder="Y"
                className="input py-2 text-xs"
              />
            </div>
          </div>
          <div className="flex gap-1.5">
            <button type="submit" disabled={busyAction} className="btn-indigo py-2 px-3 text-xs flex-1">
              Save
            </button>
            <button
              type="button"
              onClick={() => setShowEditBuilding(false)}
              className="btn-ghost py-2 px-2.5 text-xs"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </form>
      )}

      {showAddBuilding && (
        <form
          onSubmit={(e) => void handleCreateBuilding(e)}
          className="card p-4 grid grid-cols-2 sm:grid-cols-6 gap-3 items-end bg-indigo-50/40"
        >
          <div className="col-span-2">
            <label className="label">Building Name *</label>
            <input
              type="text"
              required
              value={bldgName}
              onChange={(e) => setBldgName(e.target.value)}
              placeholder="e.g., Block B / Science Wing"
              className="input py-2 text-xs"
            />
          </div>
          <div>
            <label className="label">Width (m)</label>
            <input
              type="number"
              value={bldgW}
              onChange={(e) => setBldgW(e.target.value)}
              className="input py-2 text-xs"
            />
          </div>
          <div>
            <label className="label">Depth (m)</label>
            <input
              type="number"
              value={bldgD}
              onChange={(e) => setBldgD(e.target.value)}
              className="input py-2 text-xs"
            />
          </div>
          <div>
            <label className="label">Offset X / Y (m)</label>
            <div className="flex gap-1">
              <input
                type="number"
                value={bldgX}
                onChange={(e) => setBldgX(e.target.value)}
                placeholder="X"
                className="input py-2 text-xs"
              />
              <input
                type="number"
                value={bldgY}
                onChange={(e) => setBldgY(e.target.value)}
                placeholder="Y"
                className="input py-2 text-xs"
              />
            </div>
          </div>
          <div className="flex gap-1.5">
            <button type="submit" className="btn-indigo py-2 px-3 text-xs flex-1">
              Add
            </button>
            <button
              type="button"
              onClick={() => setShowAddBuilding(false)}
              className="btn-ghost py-2 px-2.5 text-xs"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </form>
      )}

      {showAddFloor && activeBuilding && (
        <form
          onSubmit={(e) => void handleCreateFloor(e)}
          className="card p-4 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end bg-cyan-50/40"
        >
          <div>
            <label className="label">Numeric Level (-1 = Basement, 0 = Ground)</label>
            <input
              type="number"
              required
              value={floorLevel}
              onChange={(e) => setFloorLevel(e.target.value)}
              className="input py-2 text-xs"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="label">Floor Display Name</label>
            <input
              type="text"
              value={floorName}
              onChange={(e) => setFloorName(e.target.value)}
              placeholder="e.g., First Floor - Diagnostics"
              className="input py-2 text-xs"
            />
          </div>
          <div className="flex gap-1.5">
            <button type="submit" className="btn-primary py-2 px-4 text-xs flex-1">
              Create Floor
            </button>
            <button
              type="button"
              onClick={() => setShowAddFloor(false)}
              className="btn-ghost py-2 px-2.5 text-xs"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </form>
      )}

      {/* MAIN SPLIT: LEFT 2D INTERACTIVE MAP CANVAS + RIGHT INSPECTOR / PHOTO STUDIO */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* LEFT: Interactive 2D Map Canvas */}
        <div className="lg:col-span-8 card p-3 sm:p-4 space-y-2.5">
          {/* 4-Mode Editor Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
            <div className="grid grid-cols-2 sm:flex w-full sm:w-auto items-center gap-1 rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => {
                  setEditorMode('select');
                  setActiveStampKind(null);
                  setConnectFromNodeId(null);
                  setCorridorChainNodeId(null);
                  setPendingCoords(null);
                }}
                className={`min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-lg px-2 sm:px-3 py-1.5 text-xs font-bold transition ${
                  editorMode === 'select' && !activeStampKind && photoStampQueue.length === 0
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <MousePointer className="h-3.5 w-3.5 shrink-0" />
                <span className="sm:hidden">Select/Drag</span>
                <span className="hidden sm:inline">1. Select &amp; Drag</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditorMode('add_node');
                  setActiveStampKind(null);
                  setConnectFromNodeId(null);
                  setCorridorChainNodeId(null);
                }}
                className={`min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-lg px-2 sm:px-3 py-1.5 text-xs font-bold transition ${
                  editorMode === 'add_node'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Crosshair className="h-3.5 w-3.5 shrink-0" />
                <span className="sm:hidden">Custom Pin</span>
                <span className="hidden sm:inline">2. Custom Pin</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditorMode('draw_corridor');
                  setActiveStampKind(null);
                  setConnectFromNodeId(null);
                  setPendingCoords(null);
                  showToast('🛤️ Drag across the map to draw a corridor pathway (or tap corners to chain)!');
                }}
                className={`min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-lg px-2 sm:px-3 py-1.5 text-xs font-bold transition ${
                  editorMode === 'draw_corridor'
                    ? 'bg-cyan-600 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span>🛤️</span>
                <span className="sm:hidden">Corridor Path</span>
                <span className="hidden sm:inline">3. Corridor Path</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditorMode('connect');
                  setActiveStampKind(null);
                  setCorridorChainNodeId(null);
                  setPendingCoords(null);
                }}
                className={`min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-lg px-2 sm:px-3 py-1.5 text-xs font-bold transition ${
                  editorMode === 'connect'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <GitCommit className="h-3.5 w-3.5 shrink-0" />
                <span className="sm:hidden">Connect</span>
                <span className="hidden sm:inline">4. Connect</span>
              </button>
            </div>

            {/* Precision Overlay & Snap Bar */}
            <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
              <div className="inline-flex items-center rounded-xl bg-slate-100 p-0.5 ring-1 ring-slate-200">
                <button
                  type="button"
                  onClick={() => setSnapToGrid((v) => !v)}
                  className={`min-h-[34px] rounded-lg px-2 py-1 text-[11px] font-extrabold transition ${
                    snapToGrid ? 'bg-cyan-600 text-white' : 'text-slate-500'
                  }`}
                  title="Magnetically snap pins to grid"
                >
                  🧲 {snapToGrid ? 'Snap' : 'Free'}
                </button>
                {snapToGrid && (
                  <select
                    value={String(gridStep)}
                    onChange={(e) => setGridStep(Number(e.target.value))}
                    aria-label="Grid snap step meters"
                    className="bg-transparent px-1.5 py-1 text-[11px] font-extrabold text-slate-700 focus:outline-none"
                  >
                    <option value="0.5">0.5m</option>
                    <option value="1">1m</option>
                    <option value="2">2m</option>
                  </select>
                )}
              </div>

              <button
                type="button"
                onClick={() => setAutoLinkDropped((v) => !v)}
                className={`min-h-[36px] inline-flex items-center justify-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-extrabold ring-1 transition ${
                  autoLinkDropped
                    ? 'bg-emerald-50 text-emerald-900 ring-emerald-300'
                    : 'bg-white text-slate-500 ring-slate-200'
                }`}
                title="Auto-connect newly dropped pins to the nearest corridor/pin on the same floor"
              >
                <span>🔗 {autoLinkDropped ? 'Auto-Link' : 'Manual'}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowCoverageHeatmap((v) => !v)}
                className={`min-h-[36px] inline-flex items-center justify-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-extrabold ring-1 transition ${
                  showCoverageHeatmap
                    ? 'bg-amber-500 text-slate-950 ring-amber-400'
                    : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50'
                }`}
                title="Highlight pins by photo coverage (Green = 2+ photos, Amber = 1, Red = Missing)"
              >
                <Flame className="h-3.5 w-3.5" />
                <span>Heatmap</span>
              </button>

              <button
                type="button"
                onClick={() => setShowGridOverlay((v) => !v)}
                className={`min-h-[36px] inline-flex items-center justify-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-extrabold ring-1 transition ${
                  showGridOverlay
                    ? 'bg-indigo-600 text-white ring-indigo-600'
                    : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50'
                }`}
                title="Show 10m architectural coordinate grid lines"
              >
                <Grid className="h-3.5 w-3.5" />
                <span>Grid</span>
              </button>

              <button
                type="button"
                onClick={() => setShowEdgeDistances((v) => !v)}
                className={`min-h-[36px] inline-flex items-center justify-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-extrabold ring-1 transition ${
                  showEdgeDistances
                    ? 'bg-slate-900 text-cyan-300 ring-slate-800'
                    : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50'
                }`}
                title="Toggle distance labels (meters) on corridor edges"
              >
                <span>m</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowRouteTester((v) => {
                    if (v) setTestedRoute(null);
                    return !v;
                  });
                }}
                className={`min-h-[36px] inline-flex items-center justify-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-extrabold ring-1 transition ${
                  showRouteTester
                    ? 'bg-cyan-600 text-white ring-cyan-600'
                    : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50'
                }`}
                title="Simulate A* navigation between any two rooms directly on this map"
              >
                <Navigation className="h-3.5 w-3.5" />
                <span>Test Route</span>
              </button>
            </div>

            {editorMode === 'connect' && (
              <div className="flex flex-wrap items-center gap-2 text-xs w-full pt-1">
                <select
                  value={edgeKind}
                  onChange={(e) => setEdgeKind(e.target.value as EdgeKind)}
                  className="min-h-[38px] rounded-lg bg-indigo-50 px-2.5 py-1.5 font-bold text-indigo-800 ring-1 ring-indigo-200"
                >
                  <option value="walk">Corridor Walk</option>
                  <option value="door">Room Doorway</option>
                  <option value="lift">Elevator / Lift</option>
                  <option value="stairs">Staircase</option>
                  <option value="outdoor">Outdoor Walkway</option>
                </select>

                <label className="inline-flex min-h-[36px] items-center gap-1 font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={edgeAccessible}
                    onChange={(e) => setEdgeAccessible(e.target.checked)}
                    className="rounded text-indigo-600"
                  />
                  ♿ Accessible
                </label>

                <label className="inline-flex min-h-[36px] items-center gap-1 font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={edgeStretcherOk}
                    onChange={(e) => setEdgeStretcherOk(e.target.checked)}
                    className="rounded text-amber-600"
                  />
                  🛏️ Stretcher
                </label>
              </div>
            )}
          </div>

          {/* LIVE ROUTE TESTER BAR INSIDE MAP BUILDER */}
          {showRouteTester && (
            <div className="rounded-2xl bg-cyan-50/80 p-2.5 ring-1 ring-cyan-200 flex flex-wrap items-center gap-2 text-xs">
              <span className="font-extrabold text-cyan-950 flex items-center gap-1">
                <Navigation className="h-3.5 w-3.5 text-cyan-600" /> Route Sim:
              </span>
              <select
                value={testRouteFrom}
                onChange={(e) => setTestRouteFrom(e.target.value)}
                className="min-h-[36px] flex-1 min-w-[120px] rounded-xl bg-white px-2.5 py-1 font-bold text-slate-800 ring-1 ring-cyan-200"
              >
                {graph.nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    From: {n.name} ({formatLevel(n.level)})
                  </option>
                ))}
              </select>
              <select
                value={testRouteTo}
                onChange={(e) => setTestRouteTo(e.target.value)}
                className="min-h-[36px] flex-1 min-w-[120px] rounded-xl bg-white px-2.5 py-1 font-bold text-slate-800 ring-1 ring-cyan-200"
              >
                {graph.nodes
                  .filter((n) => n.id !== testRouteFrom)
                  .map((n) => (
                    <option key={n.id} value={n.id}>
                      To: {n.name} ({formatLevel(n.level)})
                    </option>
                  ))}
              </select>
              <select
                value={testRouteProfile}
                onChange={(e) => setTestRouteProfile(e.target.value as RouteProfile)}
                className="min-h-[36px] rounded-xl bg-white px-2.5 py-1 font-bold text-slate-800 ring-1 ring-cyan-200"
              >
                <option value="walk">🚶 Walk</option>
                <option value="wheelchair">♿ Wheelchair</option>
                <option value="stretcher">🛏️ Stretcher</option>
              </select>
              <button
                type="button"
                disabled={testingRoute || graph.nodes.length < 2}
                onClick={() => void handleRunRouteTest()}
                className="min-h-[36px] rounded-xl bg-cyan-600 px-3 py-1.5 font-extrabold text-white hover:bg-cyan-500"
              >
                {testingRoute ? 'Testing...' : 'Simulate'}
              </button>
              {testedRoute && (
                <button
                  type="button"
                  onClick={() => setTestedRoute(null)}
                  className="min-h-[36px] rounded-xl bg-white px-2.5 py-1 font-bold text-slate-600 ring-1 ring-slate-200"
                >
                  Clear ({Math.round(testedRoute.distance_m)}m)
                </button>
              )}
            </div>
          )}

          {/* Touch-Friendly Drag & Drop Room Stamps + Draw Corridor Pathway Bar */}
          <div className="rounded-2xl bg-slate-50 p-2.5 ring-1 ring-slate-200/90 space-y-2">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
                ✋ Drag Room Stamps or Draw Corridor Pathway onto Map
              </span>
              {(activeStampKind || editorMode === 'draw_corridor') && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveStampKind(null);
                    setCorridorChainNodeId(null);
                    if (editorMode === 'draw_corridor') setEditorMode('select');
                  }}
                  className="rounded-lg bg-slate-900 px-2 py-0.5 text-[10px] font-bold text-cyan-300"
                >
                  {editorMode === 'draw_corridor' ? 'Finish Pathway ✕' : 'Done Placing ✕'}
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
              {/* Dedicated Corridor Pathway Drawer (draws wide hallway strip, not a dot!) */}
              <button
                type="button"
                disabled={busyAction}
                onClick={() => {
                  if (editorMode === 'draw_corridor') {
                    setCorridorChainNodeId(null);
                    setEditorMode('select');
                  } else {
                    setActiveStampKind(null);
                    setConnectFromNodeId(null);
                    setCorridorChainNodeId(null);
                    setPendingCoords(null);
                    setEditorMode('draw_corridor');
                    showToast('🛤️ Corridor Pathway active: drag on the map to draw a hallway strip (or tap corners)!');
                  }
                }}
                className={`min-h-[40px] shrink-0 inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-extrabold ring-1 active:scale-95 transition select-none ${
                  editorMode === 'draw_corridor'
                    ? 'bg-cyan-600 text-white ring-cyan-500 shadow-md'
                    : 'bg-cyan-50 text-cyan-950 ring-cyan-300 hover:bg-cyan-100'
                }`}
                title="Draw a walkable hallway corridor pathway instead of a single dot"
              >
                <span className="text-sm">🛤️</span>
                <span>{editorMode === 'draw_corridor' ? 'Drawing Corridor...' : 'Draw Corridor'}</span>
              </button>

              <button
                type="button"
                disabled={busyAction || graph.nodes.length < 2}
                onClick={() => void handleAutoTraceBlueprintCorridors()}
                className="min-h-[40px] shrink-0 inline-flex items-center gap-1.5 rounded-xl bg-amber-50 px-3.5 py-1.5 text-xs font-extrabold text-amber-950 ring-1 ring-amber-300 hover:bg-amber-100 active:scale-95 transition select-none"
                title="Auto-trace orthogonal hallways around blueprint walls and split corridors at 90° room doorways"
              >
                <span className="text-sm">🪄</span>
                <span>Auto-Trace Routes</span>
              </button>

              {QUICK_STAMP_PALETTE.map((st) => {
                const isSelected = activeStampKind === st.kind;
                return (
                  <button
                    key={st.kind}
                    type="button"
                    draggable
                    disabled={busyAction}
                    onDragStart={(e) => {
                      setActiveStampKind(null);
                      e.dataTransfer.setData('application/x-campus-stamp', st.kind);
                      e.dataTransfer.setData('text/plain', st.kind);
                      e.dataTransfer.effectAllowed = 'copy';
                    }}
                    onTouchStart={(e) => {
                      if (e.touches.length !== 1) return;
                      const t = e.touches[0];
                      setTouchDraggingStamp({
                        kind: st.kind,
                        label: st.label,
                        emoji: st.emoji,
                        startX: t.clientX,
                        startY: t.clientY,
                        clientX: t.clientX,
                        clientY: t.clientY,
                        moved: false,
                      });
                    }}
                    onClick={() => {
                      if (Date.now() < touchDragSuppressClickRef.current) return;
                      if (activeStampKind === st.kind) {
                        void handleInstantDropStamp(st.kind);
                      } else {
                        setEditorMode('select');
                        setActiveStampKind(st.kind);
                        showToast(
                          `Tap anywhere on the map to place ${st.emoji} ${st.label} (or tap ${st.label} again to auto-drop)!`,
                        );
                      }
                    }}
                    className={`min-h-[40px] shrink-0 inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-extrabold ring-1 active:scale-95 transition select-none cursor-grab active:cursor-grabbing ${
                      isSelected
                        ? 'bg-indigo-600 text-white ring-indigo-600 shadow-md'
                        : 'bg-white text-slate-800 ring-slate-200 hover:ring-indigo-400 hover:bg-indigo-50/40'
                    }`}
                  >
                    <span className="text-sm">{st.emoji}</span>
                    <span>{st.label}</span>
                  </button>
                );
              })}

              <button
                type="button"
                disabled={busyAction}
                onClick={() => void handleQuickAddBuildingBlock()}
                className="min-h-[40px] shrink-0 inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-1.5 text-xs font-extrabold text-cyan-300 ring-1 ring-slate-700 hover:bg-slate-800 active:scale-95 transition"
                title="Add a new draggable and resizable building block"
              >
                <span className="text-sm">🏢</span>
                <span>+ Building</span>
              </button>
            </div>
          </div>

          {/* Floating Ghost Badge during Phone Touch-Drag */}
          {touchDraggingStamp && touchDraggingStamp.moved && (
            <div
              style={{
                left: `${touchDraggingStamp.clientX}px`,
                top: `${touchDraggingStamp.clientY - 36}px`,
              }}
              className="pointer-events-none fixed z-50 -translate-x-1/2 -translate-y-1/2 rounded-full bg-indigo-600 px-3.5 py-2 text-xs font-extrabold text-white shadow-2xl ring-2 ring-white"
            >
              {touchDraggingStamp.emoji} Drop {touchDraggingStamp.label}
            </div>
          )}

          {/* Interactive SVG Canvas */}
          <div className="h-[430px] sm:h-[540px] w-full">
            <FloorPlan2D
              venue={venue}
              graph={graph}
              selectedLevel={selectedLevel}
              onChangeLevel={(lvl) => {
                setSelectedLevel(lvl);
                setCorridorChainNodeId(null);
              }}
              selectedNodeId={selectedNodeId}
              selectedEdgeId={selectedEdgeId}
              startNodeId={testedRoute ? testedRoute.from_node : null}
              endNodeId={testedRoute ? testedRoute.to_node : null}
              routePath={testedRoute ? testedRoute.path : []}
              coverageByNode={coverageByNode}
              editorMode={editorMode}
              connectFromNodeId={connectFromNodeId}
              corridorChainNodeId={corridorChainNodeId}
              pendingCoords={pendingCoords}
              snapToGrid={snapToGrid}
              gridStep={gridStep}
              showGridOverlay={showGridOverlay}
              showEdgeDistances={showEdgeDistances}
              calibrationPair={
                showScaleCalibrator && calNodeA && calNodeB ? [calNodeA, calNodeB] : null
              }
              activeStampLabel={
                photoStampQueue.length > 0
                  ? `📷 ${photoStampQueue[0].suggestedName} (${photoStampQueue.length} left)`
                  : activeStampKind
                    ? QUICK_STAMP_PALETTE.find((s) => s.kind === activeStampKind)?.label ??
                      activeStampKind
                    : null
              }
              onSelectNode={(n) => void handleNodeClickOnCanvas(n)}
              onSelectEdge={(edge: GEdge) => {
                setSelectedEdgeId(edge.id);
                setSelectedNodeId(null);
              }}
              onCanvasClick={handleCanvasClick}
              onDrawCorridorSegment={(start, end) => void handleDrawCorridorSegment(start, end)}
              onNodeDragEnd={(node, x, y) => void handleNodeDragEnd(node, x, y)}
              onBuildingDragEnd={(bId, nx, ny, dx, dy) =>
                void handleBuildingDragEnd(bId, nx, ny, dx, dy)
              }
              onBuildingResizeEnd={(bId, nw, nd) =>
                void handleBuildingResizeEnd(bId, nw, nd)
              }
              onDropStampAt={(kind, x, y) => void handleInstantDropStamp(kind, x, y)}
              onDropFilesOnNode={(node, files) => void uploadFilesToTargetNode(node, files, false)}
              onDropFilesOnCanvas={(files, x, y) => void handleDropFilesOnCanvas(files, x, y)}
            />
          </div>

          {/* Instant Phone-Friendly Quick-Action Bar right under canvas when a room is selected */}
          {selectedNode && editorMode === 'select' && (
            <div className="rounded-2xl bg-[#070B18] p-3 text-white shadow-lg ring-1 ring-white/10 space-y-2.5">
              <div className="flex items-center justify-between gap-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  {selectedNodePhotos[0] ? (
                    <img
                      src={mediaUrl(selectedNodePhotos[0].thumbnail_url || selectedNodePhotos[0].url)}
                      alt={selectedNode.name}
                      className="h-11 w-12 shrink-0 rounded-xl object-cover ring-2 ring-emerald-400"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => inspectorPhotoRef.current?.click()}
                      className="flex h-11 w-12 shrink-0 flex-col items-center justify-center rounded-xl bg-amber-500/20 text-[9px] font-extrabold text-amber-300 ring-1 ring-amber-400/50 hover:bg-amber-500/30"
                      title="No photo linked to this blueprint pin yet — click to upload"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      <span>+Img</span>
                    </button>
                  )}
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-cyan-300 truncate">
                      Blueprint Pin ({selectedNode.x}m, {selectedNode.y}m) ·{' '}
                      {selectedNodePhotos.length > 0
                        ? `${selectedNodePhotos.length} linked photo(s)`
                        : 'No photo linked yet'}
                    </div>
                    <div className="font-display text-sm font-extrabold truncate">
                      {selectedNode.name}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedNodeId(null);
                    setQuickRenameOpen(false);
                  }}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 text-slate-200 hover:bg-white/20"
                  aria-label="Deselect room"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {quickRenameOpen && (
                <form
                  onSubmit={(e) => void handleQuickRenameSubmit(e)}
                  className="flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    required
                    value={quickRenameValue}
                    onChange={(e) => setQuickRenameValue(e.target.value)}
                    placeholder="New room name..."
                    className="flex-1 min-h-[40px] rounded-xl bg-white px-3 py-2 text-xs font-bold text-slate-950"
                  />
                  <button
                    type="submit"
                    disabled={busyAction}
                    className="min-h-[40px] rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-extrabold text-slate-950 shrink-0"
                  >
                    Save
                  </button>
                </form>
              )}

              <div className={`grid grid-cols-3 ${selectedNodePhotos.length > 0 ? 'sm:grid-cols-7' : 'sm:grid-cols-6'} gap-1.5`}>
                <button
                  type="button"
                  onClick={() => {
                    setQuickRenameValue(selectedNode.name);
                    setQuickRenameOpen((v) => !v);
                  }}
                  className="min-h-[42px] flex flex-col items-center justify-center rounded-xl bg-white/10 px-1 py-1.5 text-[10px] font-bold text-white hover:bg-white/20 transition"
                >
                  <span>✏️</span>
                  <span>Rename</span>
                </button>
                {selectedNodePhotos.length > 0 && (
                  <button
                    type="button"
                    disabled={uploadingPhotos}
                    onClick={() => {
                      setReplaceTargetPhotoId(selectedNodePhotos[0].id);
                      quickReplacePhotoRef.current?.click();
                    }}
                    className="min-h-[42px] flex flex-col items-center justify-center rounded-xl bg-amber-500/30 px-1 py-1.5 text-[10px] font-extrabold text-amber-200 ring-1 ring-amber-400/50 hover:bg-amber-500/45 transition"
                    title="Replace the primary photo linked to this blueprint pin"
                  >
                    <span>🔄</span>
                    <span>Replace Img</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={uploadingPhotos}
                  onClick={() => inspectorPhotoRef.current?.click()}
                  className="min-h-[42px] flex flex-col items-center justify-center rounded-xl bg-emerald-500/25 px-1 py-1.5 text-[10px] font-bold text-emerald-200 ring-1 ring-emerald-400/40 hover:bg-emerald-500/40 transition"
                >
                  <span>🖼️</span>
                  <span>{selectedNodePhotos.length > 0 ? '+ Angle' : 'Add Image'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditorMode('connect');
                    setConnectFromNodeId(selectedNode.id);
                    showToast(`Tap another room to connect a path from ${selectedNode.name}!`);
                  }}
                  className="min-h-[42px] flex flex-col items-center justify-center rounded-xl bg-indigo-500/30 px-1 py-1.5 text-[10px] font-bold text-indigo-200 ring-1 ring-indigo-400/40 hover:bg-indigo-500/50 transition"
                >
                  <span>🔗</span>
                  <span>Link</span>
                </button>
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => void handleDuplicateSelectedNode()}
                  className="min-h-[42px] flex flex-col items-center justify-center rounded-xl bg-white/10 px-1 py-1.5 text-[10px] font-bold text-cyan-200 hover:bg-white/20 transition"
                >
                  <span>📋</span>
                  <span>Clone</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCamera360Open(true)}
                  className="min-h-[42px] flex flex-col items-center justify-center rounded-xl bg-cyan-500/25 px-1 py-1.5 text-[10px] font-bold text-cyan-200 ring-1 ring-cyan-400/40 hover:bg-cyan-500/40 transition"
                >
                  <span>🌐</span>
                  <span>360°</span>
                </button>
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => void handleDeleteSelectedNode()}
                  className="min-h-[42px] flex flex-col items-center justify-center rounded-xl bg-rose-500/25 px-1 py-1.5 text-[10px] font-bold text-rose-200 ring-1 ring-rose-400/40 hover:bg-rose-600 transition"
                >
                  <span>🗑️</span>
                  <span>Delete</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* RIGHT: CONTEXTUAL INSPECTOR / PIN CREATOR / COMPLETE PHOTO STUDIO */}
        <div className="lg:col-span-4 space-y-4">
          {/* 1. ADD NODE QUICK DRAWER */}
          {editorMode === 'add_node' && (
            <div
              ref={newPinFormRef}
              onDragOver={(e) => {
                if (e.dataTransfer?.types?.includes('Files')) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'copy';
                }
              }}
              onDrop={(e) => {
                const incoming = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
                const valid = incoming.filter((f) => isImageFile(f) || isVideoFile(f));
                if (valid.length > 0) {
                  e.preventDefault();
                  const mapped = valid.map((f) => ({
                    file: f,
                    preview: isVideoFile(f) ? '' : URL.createObjectURL(f),
                    isVid: isVideoFile(f),
                  }));
                  setNewNodeFiles((prev) => [...prev, ...mapped]);
                }
              }}
              className="card p-4 sm:p-5 space-y-3.5 ring-2 ring-emerald-500/60"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-600">
                    Drop New Spatial Pin + Photo
                  </span>
                  <h2 className="font-display text-base font-extrabold text-slate-950">
                    {pendingCoords
                      ? `Target Locked: (${pendingCoords.x}m, ${pendingCoords.y}m)`
                      : 'Click anywhere on the 2D floorplan'}
                  </h2>
                </div>
              </div>

              {!pendingCoords ? (
                <div className="rounded-2xl bg-emerald-50/70 p-3.5 ring-1 ring-emerald-200 space-y-1.5 text-xs text-emerald-950">
                  <p className="font-bold">👆 Tap any spot on the map canvas to lock coordinates.</p>
                  <p className="text-emerald-800 text-[11px]">
                    A green pulsing <strong>+ New Pin</strong> marker will appear at your exact tap location so you can verify placement before saving.
                  </p>
                </div>
              ) : (
                <form onSubmit={(e) => void handleCreateNodeSubmit(e)} className="space-y-3">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="label">X (meters)</label>
                      <input
                        type="number"
                        step="0.5"
                        value={pendingCoords.x}
                        onChange={(e) =>
                          setPendingCoords((prev) =>
                            prev ? { ...prev, x: Number(e.target.value) || 0 } : null,
                          )
                        }
                        className="input py-1.5 text-xs font-mono font-bold"
                      />
                    </div>
                    <div>
                      <label className="label">Y (meters)</label>
                      <input
                        type="number"
                        step="0.5"
                        value={pendingCoords.y}
                        onChange={(e) =>
                          setPendingCoords((prev) =>
                            prev ? { ...prev, y: Number(e.target.value) || 0 } : null,
                          )
                        }
                        className="input py-1.5 text-xs font-mono font-bold"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="label">Spot / Signboard Name *</label>
                    <input
                      type="text"
                      required
                      autoFocus
                      value={newNodeName}
                      onChange={(e) => setNewNodeName(e.target.value)}
                      placeholder="e.g., Room 104 - AI Lab / Lift Lobby"
                      className="input py-2 text-xs"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="label">Node Kind</label>
                      <select
                        value={newNodeKind}
                        onChange={(e) => {
                          setNewNodeKind(e.target.value);
                          if (e.target.value === 'corridor') setNewNodeIsPlace(false);
                          else setNewNodeIsPlace(true);
                        }}
                        className="input py-2 text-xs"
                      >
                        {NODE_KINDS.map((k) => (
                          <option key={k.value} value={k.value}>
                            {k.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="label">Category</label>
                      <input
                        type="text"
                        value={newNodeCategory}
                        onChange={(e) => setNewNodeCategory(e.target.value)}
                        placeholder="labs, rooms..."
                        className="input py-2 text-xs"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="label">Signboard / Search Keywords</label>
                    <input
                      type="text"
                      value={newNodeKeywords}
                      onChange={(e) => setNewNodeKeywords(e.target.value)}
                      placeholder="104, AI, Robotics, Block A..."
                      className="input py-2 text-xs"
                    />
                  </div>

                  <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newNodeIsPlace}
                      onChange={(e) => setNewNodeIsPlace(e.target.checked)}
                      className="rounded text-emerald-600"
                    />
                    Show in public Places Directory
                  </label>

                  {/* Immediate Real Photo / 360° Video Attachment + Preview Strip */}
                  <div className="rounded-2xl bg-slate-50 p-3 ring-1 ring-slate-200 space-y-2.5">
                    <div className="text-xs font-bold text-slate-800 flex items-center justify-between gap-1.5">
                      <span className="flex items-center gap-1.5">
                        <Camera className="h-3.5 w-3.5 text-cyan-600" />
                        Attach Photos / 360° (Drop or Paste!)
                      </span>
                      {newNodeFiles.length > 0 && (
                        <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-[10px] font-extrabold text-emerald-800">
                          {newNodeFiles.length} queued
                        </span>
                      )}
                    </div>
                    <input
                      ref={newNodeGalleryRef}
                      type="file"
                      accept="image/*,video/*"
                      multiple
                      onChange={(e) => {
                        const incoming = e.target.files ? Array.from(e.target.files) : [];
                        if (incoming.length > 0) {
                          const mapped = incoming.map((f) => ({
                            file: f,
                            preview: isVideoFile(f) ? '' : URL.createObjectURL(f),
                            isVid: isVideoFile(f),
                          }));
                          setNewNodeFiles((prev) => [...prev, ...mapped]);
                        }
                        e.target.value = '';
                      }}
                      className="hidden"
                    />
                    <input
                      ref={newNodeCameraRef}
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={(e) => {
                        const incoming = e.target.files ? Array.from(e.target.files) : [];
                        if (incoming.length > 0) {
                          const mapped = incoming.map((f) => ({
                            file: f,
                            preview: URL.createObjectURL(f),
                            isVid: false,
                          }));
                          setNewNodeFiles((prev) => [...prev, ...mapped]);
                        }
                        e.target.value = '';
                      }}
                      className="hidden"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => newNodeGalleryRef.current?.click()}
                        className="flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-bold text-white hover:bg-indigo-600 transition"
                      >
                        <ImageIcon className="h-3.5 w-3.5 text-cyan-400" />
                        <span>Gallery / 360°</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => newNodeCameraRef.current?.click()}
                        className="flex items-center justify-center gap-1.5 rounded-xl bg-white px-3 py-2 text-xs font-bold text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100 transition"
                      >
                        <Camera className="h-3.5 w-3.5 text-indigo-600" />
                        <span>Take Photo</span>
                      </button>
                    </div>

                    {newNodeFiles.length >= 2 && (
                      <label className="flex items-center gap-1.5 rounded-xl bg-cyan-50 px-2.5 py-1.5 text-[11px] font-extrabold text-cyan-900 ring-1 ring-cyan-200 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={stitchNewNode360}
                          onChange={(e) => setStitchNewNode360(e.target.checked)}
                          className="rounded text-cyan-600"
                        />
                        <span>🌐 Stitch {newNodeFiles.length} photos into 1 seamless 360°</span>
                      </label>
                    )}

                    {newNodeFiles.length > 0 && (
                      <div className="flex items-center gap-2 overflow-x-auto pt-0.5">
                        {newNodeFiles.map((item, idx) => (
                          <div
                            key={idx}
                            className="relative h-14 w-16 shrink-0 overflow-hidden rounded-xl bg-slate-900 ring-1 ring-slate-300"
                          >
                            {item.isVid ? (
                              <div className="flex h-full items-center justify-center text-cyan-300">
                                <Video className="h-5 w-5" />
                              </div>
                            ) : (
                              <img
                                src={item.preview}
                                alt=""
                                className="h-full w-full object-cover"
                              />
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                if (item.preview) URL.revokeObjectURL(item.preview);
                                setNewNodeFiles((prev) => prev.filter((_, i) => i !== idx));
                              }}
                              className="absolute top-0.5 right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-rose-600 text-white"
                            >
                              <X className="h-2.5 w-2.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Camera Facing Direction
                      </label>
                      <select
                        value={newNodeHeading}
                        onChange={(e) => setNewNodeHeading(e.target.value)}
                        className="input py-1.5 text-xs"
                      >
                        {COMPASS_HEADINGS.map((ch) => (
                          <option key={ch.label} value={ch.value}>
                            {ch.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="flex gap-2 pt-1">
                    <button
                      type="submit"
                      disabled={creatingNode}
                      className="btn-primary flex-1 py-2.5 text-xs font-extrabold"
                    >
                      {creatingNode ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Plus className="h-4 w-4" />
                      )}
                      Save Pin{newNodeFiles.length > 0 ? ` + ${newNodeFiles.length} Photo(s)` : ''}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingCoords(null)}
                      className="btn-ghost py-2.5 px-3 text-xs"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* 2. CONNECT MODE HELPER + CROSS-FLOOR LIFT/STAIRS CONNECTOR */}
          {editorMode === 'connect' && (
            <div className="card p-5 space-y-4 ring-2 ring-indigo-500/50">
              <div>
                <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">
                  Path &amp; Vertical Shaft Connector
                </span>
                <h2 className="font-display text-base font-extrabold text-slate-950 mt-0.5">
                  {connectFromNode
                    ? `Connecting from: ${connectFromNode.name}`
                    : 'Click first pin on the floorplan (or pick below)'}
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  Click Pin A then Pin B on the same floor to chain walkable paths — or use Cross-Floor Shaft below to link lifts and stairs across floors!
                </p>
              </div>

              <div className="rounded-2xl bg-indigo-50/70 p-3.5 ring-1 ring-indigo-200 space-y-2.5">
                <div className="text-xs font-bold text-indigo-950">
                  Cross-Floor Shaft Connector (Lift / Stairs):
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-indigo-800 mb-1">
                    Source Pin (Floor A)
                  </label>
                  <select
                    value={connectFromNodeId || ''}
                    onChange={(e) => {
                      setConnectFromNodeId(e.target.value || null);
                      setCrossFloorTargetId('');
                    }}
                    className="input py-2 text-xs bg-white"
                  >
                    <option value="">Select starting lift / stair / room...</option>
                    {graph.nodes.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.name} ({n.building_name} · {formatLevel(n.level)})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-indigo-800 mb-1">
                    Target Pin on Another Floor (Floor B)
                  </label>
                  <select
                    value={crossFloorTargetId}
                    onChange={(e) => setCrossFloorTargetId(e.target.value)}
                    disabled={!connectFromNode}
                    className="input py-2 text-xs bg-white disabled:opacity-60"
                  >
                    <option value="">
                      {connectFromNode
                        ? 'Select pin on another floor...'
                        : 'Pick a Source Pin first...'}
                    </option>
                    {connectFromNode &&
                      graph.nodes
                        .filter(
                          (n) => n.id !== connectFromNode.id && n.level !== connectFromNode.level,
                        )
                        .map((n) => (
                          <option key={n.id} value={n.id}>
                            {n.name} ({n.building_name} · {formatLevel(n.level)})
                          </option>
                        ))}
                  </select>
                </div>

                <button
                  type="button"
                  disabled={!connectFromNodeId || !crossFloorTargetId || busyAction}
                  onClick={() => void handleCrossFloorConnect()}
                  className="btn-indigo w-full py-2 text-xs font-bold"
                >
                  Link Cross-Floor Shaft
                </button>
              </div>
            </div>
          )}

          {/* 3. FULL SELECTED EDGE INSPECTOR (Kind, Accessibility, Stretcher, Distance) */}
          {selectedEdge && (
            <div className="card p-5 space-y-3 ring-2 ring-amber-400/60">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-amber-700">
                  Selected Path Segment
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedEdgeId(null)}
                  className="text-slate-400 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="text-sm font-extrabold text-slate-900">
                {graph.nodes.find((n) => n.id === selectedEdge.source)?.name || selectedEdge.source}{' '}
                ↔{' '}
                {graph.nodes.find((n) => n.id === selectedEdge.target)?.name || selectedEdge.target}
              </div>

              <form
                onSubmit={(e) => void handleSaveSelectedEdge(e)}
                className="rounded-2xl bg-slate-50 p-3.5 ring-1 ring-slate-200 space-y-2.5"
              >
                <div>
                  <label className="label">Path Type</label>
                  <select
                    value={editEdgeKind}
                    onChange={(e) => {
                      const nextKind = e.target.value as EdgeKind;
                      setEditEdgeKind(nextKind);
                      if (nextKind === 'stairs') {
                        setEditEdgeAccessible(false);
                        setEditEdgeStretcher(false);
                      }
                    }}
                    className="input py-1.5 text-xs font-bold bg-white"
                  >
                    <option value="walk">Corridor Walk</option>
                    <option value="door">Room Doorway</option>
                    <option value="lift">Elevator / Lift</option>
                    <option value="stairs">Staircase</option>
                    <option value="outdoor">Outdoor Walkway</option>
                  </select>
                </div>

                <div>
                  <label className="label">Real Distance</label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      step="0.5"
                      min="0.5"
                      required
                      value={edgeDistDraft}
                      onChange={(e) => setEdgeDistDraft(e.target.value)}
                      className="input min-h-[38px] py-1.5 text-xs font-bold flex-1 bg-white"
                    />
                    <select
                      value={edgeDistUnit}
                      onChange={(e) => {
                        const next = e.target.value as 'meters' | 'steps';
                        const cur = Number(edgeDistDraft);
                        if (Number.isFinite(cur) && cur > 0) {
                          if (edgeDistUnit === 'meters' && next === 'steps') {
                            setEdgeDistDraft(String(estimateWalkSteps(cur)));
                          } else if (edgeDistUnit === 'steps' && next === 'meters') {
                            setEdgeDistDraft(String(Math.round(cur * 0.72 * 10) / 10));
                          }
                        }
                        setEdgeDistUnit(next);
                      }}
                      className="min-h-[38px] rounded-xl bg-white px-2.5 text-xs font-bold text-slate-800 ring-1 ring-slate-200"
                    >
                      <option value="meters">m</option>
                      <option value="steps">steps</option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs pt-0.5">
                  <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editEdgeAccessible}
                      disabled={editEdgeKind === 'stairs'}
                      onChange={(e) => setEditEdgeAccessible(e.target.checked)}
                      className="rounded text-indigo-600"
                    />
                    ♿ Wheelchair
                  </label>
                  <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editEdgeStretcher}
                      disabled={editEdgeKind === 'stairs' || !editEdgeAccessible}
                      onChange={(e) => setEditEdgeStretcher(e.target.checked)}
                      className="rounded text-amber-600"
                    />
                    🛏️ Stretcher
                  </label>
                </div>

                <button
                  type="submit"
                  disabled={busyAction}
                  className="w-full min-h-[40px] rounded-xl bg-indigo-600 py-2 text-xs font-extrabold text-white hover:bg-indigo-500 transition"
                >
                  Save Path Settings
                </button>
              </form>

              <button
                type="button"
                disabled={busyAction}
                onClick={() => void handleDeleteSelectedEdge()}
                className="w-full min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-rose-50 py-2 text-xs font-bold text-rose-700 ring-1 ring-rose-200 hover:bg-rose-600 hover:text-white transition"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete Path Connection
              </button>
            </div>
          )}

          {/* 4. COMPLETE SELECTED NODE INSPECTOR + MULTI-PHOTO / 360° STUDIO */}
          {selectedNode && editorMode === 'select' && (
            <div
              onDragOver={(e) => {
                if (e.dataTransfer?.types?.includes('Files')) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'copy';
                }
              }}
              onDrop={(e) => {
                if (e.dataTransfer?.files?.length) {
                  e.preventDefault();
                  void uploadFilesToTargetNode(
                    selectedNode,
                    Array.from(e.dataTransfer.files),
                    false,
                  );
                }
              }}
              className="card p-4 sm:p-5 space-y-4 ring-1 ring-indigo-200"
            >
              <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-3">
                <div className="min-w-0">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">
                    Selected Pin · {selectedNode.building_name} · {formatLevel(selectedNode.level)}
                  </span>
                  <h2 className="font-display text-lg font-extrabold text-slate-950 truncate">
                    {selectedNode.name}
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    ({selectedNode.x}m, {selectedNode.y}m) · Drag pin on map or drop photos here
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedNodeId(null)}
                  className="text-slate-400 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* LIVE PRIMARY PHOTO / DRAGGABLE 360° PREVIEW */}
              {selectedNodePhotos.length > 0 && (() => {
                const primary = selectedNodePhotos[0];
                const isPano =
                  primary.ocr_text === '360° Panorama' || primary.media_type === 'video';
                return (
                  <div className="space-y-2">
                    <div className="relative h-40 w-full overflow-hidden rounded-2xl bg-slate-900 ring-1 ring-slate-200">
                      {isPano ? (
                        <div
                          onMouseDown={(e) => {
                            inspectorDragRef.current = {
                              startX: e.clientX,
                              initYaw: inspectorPanoYaw,
                            };
                          }}
                          onMouseMove={(e) => {
                            if (!inspectorDragRef.current) return;
                            const dx = e.clientX - inspectorDragRef.current.startX;
                            setInspectorPanoYaw(inspectorDragRef.current.initYaw - dx * 0.25);
                          }}
                          onMouseUp={() => {
                            inspectorDragRef.current = null;
                          }}
                          onTouchStart={(e) => {
                            if (e.touches[0]) {
                              inspectorDragRef.current = {
                                startX: e.touches[0].clientX,
                                initYaw: inspectorPanoYaw,
                              };
                            }
                          }}
                          onTouchMove={(e) => {
                            if (!inspectorDragRef.current || !e.touches[0]) return;
                            const dx = e.touches[0].clientX - inspectorDragRef.current.startX;
                            setInspectorPanoYaw(inspectorDragRef.current.initYaw - dx * 0.3);
                          }}
                          onTouchEnd={() => {
                            inspectorDragRef.current = null;
                          }}
                          style={{
                            backgroundImage: `url("${mediaUrl(primary.url)}")`,
                            backgroundRepeat: 'repeat-x',
                            backgroundSize: 'auto 100%',
                            backgroundPosition: `${inspectorPanoYaw}% 50%`,
                          }}
                          className="h-full w-full cursor-grab active:cursor-grabbing"
                        >
                          <span className="pointer-events-none absolute top-2 left-2 rounded-lg bg-cyan-400 px-2 py-0.5 text-[10px] font-black text-slate-950 shadow">
                            🌐 360° · DRAG TO SPIN
                          </span>
                        </div>
                      ) : (
                        <img
                          src={mediaUrl(primary.thumbnail_url || primary.url)}
                          alt={selectedNode.name}
                          className="h-full w-full object-cover"
                        />
                      )}
                      <span className="pointer-events-none absolute right-2 top-2 rounded-md bg-slate-950/80 px-2 py-0.5 text-[10px] font-bold text-cyan-300">
                        {selectedNodePhotos.length} Saved ✓
                      </span>
                    </div>

                    {selectedDatasetNode && (
                      <button
                        type="button"
                        onClick={() => setHotspotRoom(selectedDatasetNode)}
                        className="w-full min-h-[38px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-50 px-3 py-1.5 text-xs font-extrabold text-emerald-800 ring-1 ring-emerald-200 hover:bg-emerald-100 transition"
                      >
                        <MousePointerClick className="h-3.5 w-3.5 text-emerald-600" />
                        <span>Place Clickable Door Hotspots Inside Photo</span>
                      </button>
                    )}
                  </div>
                );
              })()}

              {/* PHOTO / 360° / STITCH UPLOAD BOX */}
              <div className="rounded-2xl bg-cyan-50/70 p-3.5 ring-1 ring-cyan-200/90 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
                    <Camera className="h-3.5 w-3.5 text-cyan-600" />
                    Add Photos or 360° Panorama
                  </span>
                  <label className="inline-flex items-center gap-1 text-[10px] font-bold text-cyan-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoHdrRescue}
                      onChange={(e) => setAutoHdrRescue(e.target.checked)}
                      className="rounded text-cyan-600"
                    />
                    <span>✨ HDR Rescue</span>
                  </label>
                </div>

                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                    Camera Compass Heading
                  </label>
                  <div className="relative">
                    <Compass className="absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                    <select
                      value={inspectorHeading}
                      onChange={(e) => setInspectorHeading(e.target.value)}
                      className="input pl-8 py-1.5 text-xs bg-white"
                    >
                      {COMPASS_HEADINGS.map((ch) => (
                        <option key={ch.label} value={ch.value}>
                          {ch.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <input
                  ref={inspectorPhotoRef}
                  type="file"
                  accept="image/*,video/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      void uploadFilesToTargetNode(
                        selectedNode,
                        Array.from(e.target.files),
                        false,
                      );
                    }
                    e.target.value = '';
                  }}
                />
                <input
                  ref={inspectorCameraRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      void uploadFilesToTargetNode(
                        selectedNode,
                        Array.from(e.target.files),
                        false,
                      );
                    }
                    e.target.value = '';
                  }}
                />
                <input
                  ref={inspectorStitchRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      const arr = Array.from(e.target.files);
                      void uploadFilesToTargetNode(selectedNode, arr, arr.length >= 2);
                    }
                    e.target.value = '';
                  }}
                />

                {uploadingPhotos && (
                  <div className="flex items-center gap-2 rounded-xl bg-slate-950 px-3 py-2 text-[11px] font-bold text-cyan-300">
                    <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                    <span className="truncate">{uploadProgressText || 'Indexing photos...'}</span>
                  </div>
                )}

                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    disabled={uploadingPhotos}
                    onClick={() => inspectorPhotoRef.current?.click()}
                    className="min-h-[40px] inline-flex items-center justify-center gap-1 rounded-xl bg-slate-900 px-2 py-2 text-[11px] font-extrabold text-white hover:bg-indigo-600 disabled:opacity-50 transition"
                  >
                    <Upload className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                    <span>+ Photo</span>
                  </button>
                  <button
                    type="button"
                    disabled={uploadingPhotos}
                    onClick={() => setCamera360Open(true)}
                    className="min-h-[40px] inline-flex items-center justify-center gap-1 rounded-xl bg-emerald-600 px-2 py-2 text-[11px] font-extrabold text-white hover:bg-emerald-500 disabled:opacity-50 transition"
                  >
                    <Camera className="h-3.5 w-3.5 shrink-0" />
                    <span>360° Cam</span>
                  </button>
                  <button
                    type="button"
                    disabled={uploadingPhotos}
                    onClick={() => inspectorStitchRef.current?.click()}
                    className="min-h-[40px] inline-flex items-center justify-center gap-1 rounded-xl bg-white px-2 py-2 text-[11px] font-extrabold text-cyan-900 ring-1 ring-cyan-300 hover:bg-cyan-100 disabled:opacity-50 transition"
                    title="Select 2–8 wall photos to stitch into one 360° panorama"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-cyan-600 shrink-0" />
                    <span>Stitch 360°</span>
                  </button>
                </div>

                {/* Full Multi-Photo Gallery Manager for Selected Pin */}
                {selectedNodePhotos.length > 0 && (
                  <div className="space-y-1.5 pt-1 max-h-52 overflow-y-auto pr-0.5">
                    {selectedNodePhotos.map((ph, idx) => (
                      <div
                        key={ph.id}
                        className="flex items-center gap-2 rounded-xl bg-white p-2 ring-1 ring-slate-200"
                      >
                        <img
                          src={mediaUrl(ph.thumbnail_url || ph.url)}
                          alt=""
                          className="h-11 w-12 shrink-0 rounded-lg bg-slate-200 object-cover"
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                          <input
                            key={`${ph.id}-${ph.ocr_text || ''}`}
                            type="text"
                            defaultValue={ph.ocr_text || ''}
                            placeholder="Signboard OCR / Label..."
                            onBlur={(e) => {
                              const val = e.target.value.trim();
                              if (val !== (ph.ocr_text || '')) {
                                void handleInspectorUpdatePhotoMeta(ph.id, { ocr_text: val });
                              }
                            }}
                            className="w-full rounded bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-800 ring-1 ring-slate-200"
                          />
                          <div className="flex flex-wrap items-center gap-1">
                            {idx > 0 && (
                              <button
                                type="button"
                                onClick={() => void handleInspectorPromotePhoto(ph.id)}
                                className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900"
                              >
                                <Star className="h-2.5 w-2.5" /> Primary
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={uploadingPhotos}
                              onClick={() => {
                                setReplaceTargetPhotoId(ph.id);
                                quickReplacePhotoRef.current?.click();
                              }}
                              className="inline-flex items-center gap-0.5 rounded bg-cyan-100 px-1.5 py-0.5 text-[10px] font-bold text-cyan-950 hover:bg-cyan-200"
                              title="Replace this image file in-place & update its visual AI descriptor"
                            >
                              <RefreshCw className="h-2.5 w-2.5" /> Replace
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setStudioPhotoTarget({
                                  photoId: ph.id,
                                  nodeId: selectedNode.id,
                                  roomName: selectedNode.name,
                                  photoUrl: ph.url,
                                  ocrText: ph.ocr_text,
                                })
                              }
                              className="inline-flex items-center gap-0.5 rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-bold text-violet-900 hover:bg-violet-200"
                              title="Open Photo Studio: Straighten, HDR, Privacy Blur Brush & Door Sign OCR"
                            >
                              <SlidersHorizontal className="h-2.5 w-2.5" /> Studio
                            </button>
                            {(ph.id.startsWith('local-') ||
                              ph.id.startsWith('visitor-') ||
                              ph.url.startsWith('blob:') ||
                              ph.url.startsWith('data:')) && (
                              <button
                                type="button"
                                onClick={() => void handleInspectorRotatePhoto(ph.id)}
                                className="inline-flex items-center gap-0.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700 hover:bg-slate-200"
                              >
                                <RotateCw className="h-2.5 w-2.5" /> 90°
                              </button>
                            )}
                            <select
                              value={selectedNode.id}
                              onChange={(e) =>
                                void handleInspectorUpdatePhotoMeta(ph.id, {
                                  node_id: e.target.value,
                                })
                              }
                              aria-label="Reassign photo to another room"
                              className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700 max-w-[110px]"
                            >
                              {graph.nodes.map((nd) => (
                                <option key={nd.id} value={nd.id}>
                                  → {nd.name}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleInspectorDeletePhoto(ph.id)}
                          className="rounded-lg bg-rose-50 p-1.5 text-rose-600 hover:bg-rose-600 hover:text-white transition shrink-0"
                          title="Delete photo"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* PRECISION PIN COORDINATES, FLOOR REASSIGNMENT & METADATA FORM */}
              <form onSubmit={(e) => void handleSaveSelectedNode(e)} className="space-y-2.5">
                <div>
                  <label className="label">Name</label>
                  <input
                    type="text"
                    required
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="input py-2 text-xs font-bold"
                  />
                </div>

                {/* Exact X / Y Coordinates + 1-Tap Corridor Axis Alignment */}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] font-bold text-slate-600">X (m)</label>
                      <button
                        type="button"
                        onClick={() => void handleAlignSelectedPinToCorridor('x')}
                        className="text-[10px] font-bold text-indigo-600 hover:underline"
                        title="Snap X coordinate to align vertically with nearest corridor"
                      >
                        Align X
                      </button>
                    </div>
                    <input
                      type="number"
                      step="0.1"
                      value={editX}
                      onChange={(e) => setEditX(e.target.value)}
                      className="input py-1.5 text-xs font-mono font-bold"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] font-bold text-slate-600">Y (m)</label>
                      <button
                        type="button"
                        onClick={() => void handleAlignSelectedPinToCorridor('y')}
                        className="text-[10px] font-bold text-indigo-600 hover:underline"
                        title="Snap Y coordinate to align horizontally with nearest corridor"
                      >
                        Align Y
                      </button>
                    </div>
                    <input
                      type="number"
                      step="0.1"
                      value={editY}
                      onChange={(e) => setEditY(e.target.value)}
                      className="input py-1.5 text-xs font-mono font-bold"
                    />
                  </div>
                </div>

                {allVenueFloors.length > 1 && (
                  <div>
                    <label className="label">Building &amp; Floor Assignment</label>
                    <select
                      value={editFloorId}
                      onChange={(e) => setEditFloorId(e.target.value)}
                      className="input py-2 text-xs font-bold"
                    >
                      {allVenueFloors.map((fl) => (
                        <option key={fl.floorId} value={fl.floorId}>
                          {fl.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="label">Kind</label>
                    <select
                      value={editKind}
                      onChange={(e) => setEditKind(e.target.value)}
                      className="input py-2 text-xs"
                    >
                      {NODE_KINDS.map((k) => (
                        <option key={k.value} value={k.value}>
                          {k.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="label">Category</label>
                    <input
                      type="text"
                      value={editCategory}
                      onChange={(e) => setEditCategory(e.target.value)}
                      className="input py-2 text-xs"
                    />
                  </div>
                </div>

                <div>
                  <label className="label">OCR / Search Keywords</label>
                  <input
                    type="text"
                    value={editKeywords}
                    onChange={(e) => setEditKeywords(e.target.value)}
                    className="input py-2 text-xs"
                  />
                </div>

                <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editIsPlace}
                    onChange={(e) => setEditIsPlace(e.target.checked)}
                    className="rounded text-indigo-600"
                  />
                  Listed as destination in public directory
                </label>

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={savingNode}
                    className="btn-indigo flex-1 py-2 text-xs font-bold"
                  >
                    {savingNode ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Save className="h-3.5 w-3.5" />
                    )}
                    Save Pin
                  </button>
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() => void handleDeleteSelectedNode()}
                    className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700 ring-1 ring-rose-200 hover:bg-rose-600 hover:text-white transition"
                    title="Delete pin"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* 5. QUICK PIN DIRECTORY & JUMP LIST (When nothing is selected in Select mode) */}
          {editorMode === 'select' && !selectedNode && !selectedEdge && (
            <div className="card p-4 sm:p-5 space-y-3 bg-white">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-indigo-600">
                  <MapPin className="h-4 w-4" />
                  Floor Pins ({matchingQuickJumpPins.length})
                </div>
                <button
                  type="button"
                  onClick={() => photoStampInputRef.current?.click()}
                  className="text-[11px] font-extrabold text-cyan-700 hover:underline"
                >
                  + Photo-Pin Stamper
                </button>
              </div>

              <div className="relative">
                <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
                <input
                  type="text"
                  value={pinSearchQuery}
                  onChange={(e) => setPinSearchQuery(e.target.value)}
                  placeholder="Jump to any room or pin..."
                  className="input pl-8 py-1.5 text-xs"
                />
              </div>

              <div className="max-h-60 overflow-y-auto space-y-1.5 pr-0.5">
                {matchingQuickJumpPins.map((nd) => (
                  <button
                    key={nd.id}
                    type="button"
                    onClick={() => {
                      setSelectedLevel(nd.level);
                      if (nd.building_id) setSelectedBuildingId(nd.building_id);
                      setSelectedNodeId(nd.id);
                    }}
                    className="w-full flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-left text-xs hover:bg-indigo-50 ring-1 ring-slate-200/80 transition"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 truncate">{nd.name}</div>
                      <div className="text-[10px] text-slate-500 truncate">
                        {formatLevel(nd.level)} · ({nd.x}m, {nd.y}m)
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                        nd.photo_count > 0
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {nd.photo_count > 0 ? `📷 ${nd.photo_count}` : '0 img'}
                    </span>
                  </button>
                ))}
              </div>

              <div className="rounded-2xl bg-slate-50 p-3 text-[11px] text-slate-600 space-y-1 ring-1 ring-slate-200/70">
                <div className="font-extrabold text-slate-800">Pro Mapping Shortcuts:</div>
                <div>• <strong>Drag &amp; drop photos</strong> from your folder directly onto any pin or empty map spot.</div>
                <div>• Press <strong>Ctrl+V</strong> to paste a clipboard photo straight onto the selected room.</div>
                <div>• Use <strong>Batch Wing</strong> above to generate 10+ aligned rooms &amp; corridors at once.</div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 360° & HD CAMERA STUDIO MODAL (Uploads directly to selectedNode when selected!) */}
      <Camera360CaptureModal
        open={camera360Open}
        onClose={() => setCamera360Open(false)}
        venueName={venue.name}
        targetLabel={
          selectedNode
            ? `${selectedNode.name} (${formatLevel(selectedNode.level)})`
            : `${activeFloor?.name || formatLevel(selectedLevel)} · Smart Auto-Map`
        }
        submitting={busyAction || uploadingPhotos}
        onSubmitFrames={async (files) => {
          setCamera360Open(false);
          if (files.length === 0) return;
          if (selectedNode) {
            await uploadFilesToTargetNode(selectedNode, files, false);
            return;
          }
          setBusyAction(true);
          try {
            const res = await autoMapAdminDataset(venue.slug, {
              mode: 'ocr',
              levelFilter: selectedLevel,
              fallbackNodeId: graph.nodes.find((n) => n.level === selectedLevel)?.id ?? graph.nodes[0]?.id ?? null,
              files,
            });
            await loadMapBundle(true);
            await refreshVenues();
            showToast(
              `Indexed ${res.accepted.length} frame(s) across ${res.nodes_updated} room(s) on ${formatLevel(selectedLevel)}!`,
            );
          } catch (err) {
            showToast(err instanceof Error ? err.message : '360° Auto-Mapping failed.');
          } finally {
            setBusyAction(false);
          }
        }}
      />

      {/* CLICK-ON-DOOR 360° HOTSPOT EDITOR MODAL */}
      <HotspotEditorModal
        open={hotspotRoom !== null}
        onClose={() => setHotspotRoom(null)}
        slug={selectedSlug}
        room={hotspotRoom}
        allNodes={graph.nodes}
      />

      {/* BLUEPRINT + VIDEO SMART CORRIDOR AUTO-MAPPER MODAL */}
      <CorridorWalkVideoModal
        open={walkVideoModalOpen}
        onClose={() => setWalkVideoModalOpen(false)}
        venueName={venue.name}
        venueSlug={selectedSlug}
        floors={allVenueFloors}
        defaultFloorId={activeFloor?.id || allVenueFloors[0]?.floorId || ''}
        onRunWalkVideo={async (videoFile, bldgId, flrId, maxStops, onProg, opts) => {
          const rep = await mapCorridorWalkVideo(
            selectedSlug,
            videoFile,
            bldgId,
            flrId,
            maxStops,
            onProg,
            opts,
          );
          await loadMapBundle(true);
          await refreshVenues();
          showToast(
            `Mapped ${rep.keyframesSaved} keyframes (${(rep.blueprintRoomsPlotted ?? 0) + rep.roomsCreated + rep.roomsMatched} rooms mapped, ${rep.ocrNumbersRead} door signs read)!`,
          );
          return rep;
        }}
      />

      {/* SMART OCR BULK PHOTO SORTER MODAL */}
      {dataset && (
        <SmartBulkOcrSortModal
          open={smartSortModalOpen}
          onClose={() => setSmartSortModalOpen(false)}
          slug={selectedSlug}
          venueName={venue.name}
          rooms={dataset.nodes}
          defaultBuildingId={activeBuilding?.id || venue.buildings[0]?.id || ''}
          defaultFloorId={activeFloor?.id || venue.buildings[0]?.floors[0]?.id || ''}
          onSaved={async (summaryMsg) => {
            await loadMapBundle(true);
            await refreshVenues();
            showToast(summaryMsg);
          }}
        />
      )}

      {/* 1. FLOORPLAN AUTO-ROOM OCR SCANNER MODAL */}
      <BlueprintOcrScannerModal
        open={blueprintOcrModalOpen}
        onClose={() => setBlueprintOcrModalOpen(false)}
        building={activeBuilding}
        floor={activeFloor}
        existingFloorNodes={graph.nodes.filter(
          (n) =>
            n.level === selectedLevel &&
            (!activeBuilding || !n.building_id || n.building_id === activeBuilding.id),
        )}
        onUploadBlueprintFile={handleUploadBlueprintForScanner}
        onCommitPins={handleCommitBlueprintOcrPins}
      />

      {/* 2. COPY A FLOOR MODAL (WITH AUTO-RENUMBERING & VERTICAL SHAFT LINKS) */}
      <CopyFloorModal
        open={copyFloorModalOpen}
        onClose={() => setCopyFloorModalOpen(false)}
        slug={selectedSlug}
        buildings={venue.buildings}
        nodes={graph.nodes}
        edges={graph.edges}
        defaultSourceBuildingId={activeBuilding?.id || venue.buildings[0]?.id || ''}
        defaultSourceFloorId={activeFloor?.id || venue.buildings[0]?.floors[0]?.id || ''}
        onCopied={async (res, targetBldgId) => {
          await loadMapBundle(true);
          await refreshVenues();
          setSelectedBuildingId(targetBldgId);
          setSelectedLevel(res.targetFloor.level);
          setSelectedNodeId(null);
          showToast(
            `Copied ${res.nodesCreated} pins, ${res.edgesCreated} paths${
              res.shaftLinksCreated > 0 ? `, & ${res.shaftLinksCreated} lift/stair links` : ''
            } to ${formatLevel(res.targetFloor.level, res.targetFloor.name)}!`,
          );
        }}
      />

      {/* 3. MAP HEALTH CHECK MODAL WITH 1-CLICK FIXES */}
      <MapHealthCheckModal
        open={healthModalOpen}
        onClose={() => setHealthModalOpen(false)}
        venueName={venue.name}
        report={healthReport}
        fixingId={fixingHealthId}
        onJumpToIssue={handleJumpToHealthIssue}
        onApplyFix={handleApplyHealthFix}
        onFixAll={handleFixAllHealthIssues}
      />

      {/* 4. IN-BROWSER PHOTO STUDIO EDITOR (STRAIGHTEN, HDR, PRIVACY BLUR, SIGN OCR) */}
      <PhotoStudioEditorModal
        open={studioPhotoTarget !== null}
        onClose={() => setStudioPhotoTarget(null)}
        slug={selectedSlug}
        photoId={studioPhotoTarget?.photoId || ''}
        nodeId={studioPhotoTarget?.nodeId || ''}
        roomName={studioPhotoTarget?.roomName || ''}
        photoUrl={studioPhotoTarget?.photoUrl || ''}
        initialOcrText={studioPhotoTarget?.ocrText}
        allRooms={graph.nodes.map((n) => ({
          node_id: n.id,
          name: n.name,
          level: n.level,
        }))}
        onSaved={async () => {
          await loadMapBundle(true);
          await refreshVenues();
          showToast('Saved edited photo & updated 48-dim AI signature!');
        }}
      />
    </div>
  );
};
