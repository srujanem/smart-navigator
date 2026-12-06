import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  Camera,
  CheckCircle2,
  Compass,
  Crosshair,
  GitCommit,
  Globe,
  Image as ImageIcon,
  Layers,
  Loader2,
  MapPin,
  MousePointer,
  Pencil,
  Plus,
  RotateCcw,
  Ruler,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  autoConnectAdminGraph,
  autoMapAdminDataset,
  calibrateAdminVenueScale,
  cleanAdminVenueData,
  createAdminBuilding,
  createAdminEdge,
  createAdminFloor,
  createAdminNode,
  deleteAdminEdge,
  deleteAdminNode,
  deleteAdminVenue,
  getVenue,
  getVenueGraph,
  mediaUrl,
  updateAdminBuilding,
  updateAdminEdgeDistance,
  updateAdminNode,
  updateAdminVenue,
  uploadAdminPhotos,
  uploadAdminVenueCover,
  uploadFloorBlueprint,
} from '../../lib/api';
import { estimateWalkSteps, formatEta, formatLevel } from '../../lib/locationStore';
import { FloorPlan2D } from '../../components/FloorPlan2D';
import { Camera360CaptureModal } from '../../components/Camera360CaptureModal';
import { ErrorState } from '../../components/ErrorState';
import { useAdminVenue } from './adminVenueContext';
import type {
  EdgeKind,
  GEdge,
  GNode,
  Graph,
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
  { kind: 'corridor', emoji: '🚶', label: 'Corridor', prefix: 'Corridor', category: 'transit', isPlace: false },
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

export const AdminMapBuilderPage: React.FC = () => {
  const { selectedSlug, refreshVenues } = useAdminVenue();

  const coverInputRef = useRef<HTMLInputElement>(null);
  const blueprintInputRef = useRef<HTMLInputElement>(null);
  const newNodeGalleryRef = useRef<HTMLInputElement>(null);
  const newNodeCameraRef = useRef<HTMLInputElement>(null);
  const inspectorPhotoRef = useRef<HTMLInputElement>(null);
  const inspectorCameraRef = useRef<HTMLInputElement>(null);

  const [venue, setVenue] = useState<VenueDetail | null>(null);
  const [graph, setGraph] = useState<Graph | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Active Building / Floor
  const [selectedBuildingId, setSelectedBuildingId] = useState<string>('');
  const [selectedLevel, setSelectedLevel] = useState<number>(0);

  // Editor Canvas Mode
  const [editorMode, setEditorMode] = useState<'select' | 'add_node' | 'connect'>('select');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [connectFromNodeId, setConnectFromNodeId] = useState<string | null>(null);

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
  const [newNodeFiles, setNewNodeFiles] = useState<File[]>([]);
  const [newNodeHeading, setNewNodeHeading] = useState('');
  const [creatingNode, setCreatingNode] = useState(false);

  // Selected Node Edit Form
  const [editName, setEditName] = useState('');
  const [editKind, setEditKind] = useState('room');
  const [editCategory, setEditCategory] = useState('');
  const [editKeywords, setEditKeywords] = useState('');
  const [editIsPlace, setEditIsPlace] = useState(true);
  const [savingNode, setSavingNode] = useState(false);
  const [inspectorHeading, setInspectorHeading] = useState('');
  const [uploadingPhotos, setUploadingPhotos] = useState(false);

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

  // 2-Point Map Scale Calibration & Direct Edge Distance Edit
  const [showScaleCalibrator, setShowScaleCalibrator] = useState(false);
  const [calNodeA, setCalNodeA] = useState<string>('');
  const [calNodeB, setCalNodeB] = useState<string>('');
  const [calValue, setCalValue] = useState<string>('20');
  const [calUnit, setCalUnit] = useState<'meters' | 'steps'>('meters');
  const [calScope, setCalScope] = useState<'floor' | 'all'>('all');
  const [edgeDistDraft, setEdgeDistDraft] = useState<string>('');
  const [edgeDistUnit, setEdgeDistUnit] = useState<'meters' | 'steps'>('meters');

  // Touch-First Drag & Drop Studio State (Palette, Grid Snap, Auto-Link, Quick Rename)
  const [snapToGrid, setSnapToGrid] = useState(true);
  const [autoLinkDropped, setAutoLinkDropped] = useState(true);
  const [activeStampKind, setActiveStampKind] = useState<string | null>(null);
  const [touchDraggingStamp, setTouchDraggingStamp] = useState<{
    kind: string;
    label: string;
    emoji: string;
    clientX: number;
    clientY: number;
    moved: boolean;
  } | null>(null);
  const [quickRenameOpen, setQuickRenameOpen] = useState(false);
  const [quickRenameValue, setQuickRenameValue] = useState('');

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  };

  const loadMapBundle = useCallback(
    async (silent = false) => {
      if (!selectedSlug) {
        setLoading(false);
        return;
      }
      if (!silent) setLoading(true);
      setError(null);
      try {
        const [v, g] = await Promise.all([
          getVenue(selectedSlug),
          getVenueGraph(selectedSlug),
        ]);
        setVenue(v);
        setGraph(g);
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
      venue?.buildings.flatMap((b) => b.floors).find((f) => f.level === selectedLevel) ??
      activeBuilding.floors[0] ??
      null
    );
  }, [activeBuilding, venue, selectedLevel]);

  const selectedNode = useMemo(
    () => (selectedNodeId ? graph?.nodes.find((n) => n.id === selectedNodeId) ?? null : null),
    [graph, selectedNodeId],
  );

  const selectedEdge = useMemo(
    () => (selectedEdgeId ? graph?.edges.find((e) => e.id === selectedEdgeId) ?? null : null),
    [graph, selectedEdgeId],
  );

  // Sync edit form whenever selectedNode changes
  useEffect(() => {
    if (!selectedNode) return;
    setEditName(selectedNode.name);
    setEditKind(selectedNode.kind);
    setEditCategory(selectedNode.category || '');
    setEditKeywords(selectedNode.keywords || '');
    setEditIsPlace(selectedNode.is_place);
  }, [selectedNode]);

  // Sync edge distance draft whenever selectedEdge changes
  useEffect(() => {
    if (!selectedEdge) return;
    setEdgeDistUnit('meters');
    setEdgeDistDraft(String(Math.round(selectedEdge.distance * 10) / 10));
  }, [selectedEdge]);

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
      const g = await getVenueGraph(venue.slug);
      setGraph(g);
      showToast(
        `Calibrated ${res.updatedEdges} path${res.updatedEdges === 1 ? '' : 's'} (${multiplier.toFixed(2)}× scale → ${Math.round(targetMeters * 10) / 10}m)!`,
      );
      setShowScaleCalibrator(false);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Scale calibration failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleSaveSelectedEdgeDistance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!venue || !selectedEdge) return;
    const raw = Number(edgeDistDraft);
    if (!Number.isFinite(raw) || raw <= 0) return;
    const meters = edgeDistUnit === 'steps' ? raw * 0.72 : raw;
    setBusyAction(true);
    try {
      const res = await updateAdminEdgeDistance(selectedEdge.id, meters);
      const g = await getVenueGraph(venue.slug);
      setGraph(g);
      showToast(
        `Updated path distance to ${res.distance} m (~${estimateWalkSteps(res.distance)} steps)`,
      );
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to update path distance.');
    } finally {
      setBusyAction(false);
    }
  };

  // Instant 1-Tap or Drag-and-Drop Room / Facility Stamp Creator
  const handleInstantDropStamp = async (kind: string, targetX?: number, targetY?: number) => {
    if (!selectedSlug || !activeBuilding || !activeFloor || !graph) return;
    const preset = QUICK_STAMP_PALETTE.find((s) => s.kind === kind) ?? QUICK_STAMP_PALETTE[0];
    const sameKindCount =
      graph.nodes.filter((n) => n.kind === preset.kind && n.level === activeFloor.level).length + 1;
    const autoName =
      preset.kind === 'room'
        ? `${preset.prefix} ${Math.max(1, activeFloor.level + 1)}0${sameKindCount}`
        : `${preset.prefix} ${sameKindCount}`;

    // If tapped (no drop coordinates), place neatly in an unoccupied grid slot inside the active building
    let dropX = targetX;
    let dropY = targetY;
    if (dropX === undefined || dropY === undefined) {
      const floorCount = graph.nodes.filter((n) => n.level === activeFloor.level).length;
      const cols = Math.max(2, Math.floor((activeBuilding.w - 10) / 10));
      const col = floorCount % cols;
      const row = Math.floor(floorCount / cols);
      dropX = Math.round((activeBuilding.x + 8 + col * 10) / 2) * 2;
      dropY = Math.round((activeBuilding.y + 8 + (row % 4) * 8) / 2) * 2;
    }

    setBusyAction(true);
    try {
      const created = await createAdminNode(selectedSlug, {
        building_id: activeBuilding.id,
        floor_id: activeFloor.id,
        name: autoName,
        kind: preset.kind,
        category: preset.category,
        x: dropX,
        y: dropY,
        is_place: preset.isPlace,
      });

      // Auto-link to nearest existing pin on the same floor so routes work immediately!
      if (autoLinkDropped) {
        const sameFloorOthers = graph.nodes.filter(
          (n) => n.level === activeFloor.level && n.id !== created.id,
        );
        if (sameFloorOthers.length > 0) {
          let nearest = sameFloorOthers[0];
          let bestD = Math.hypot(nearest.x - created.x, nearest.y - created.y);
          for (const cand of sameFloorOthers.slice(1)) {
            const d = Math.hypot(cand.x - created.x, cand.y - created.y);
            if (d < bestD) {
              bestD = d;
              nearest = cand;
            }
          }
          await createAdminEdge(selectedSlug, {
            source: created.id,
            target: nearest.id,
            kind: preset.kind === 'corridor' ? 'walk' : 'door',
            accessible: true,
            stretcher_ok: true,
          });
        }
      }

      const [v, g] = await Promise.all([
        getVenue(selectedSlug),
        getVenueGraph(selectedSlug),
      ]);
      setVenue(v);
      setGraph(g);
      setSelectedNodeId(created.id);
      setQuickRenameValue(created.name);
      setQuickRenameOpen(false);
      showToast(
        `Dropped ${preset.emoji} ${created.name}${autoLinkDropped ? ' & auto-linked path' : ''}! Drag to reposition.`,
      );
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Could not drop room pin.');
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
      const [v, g] = await Promise.all([
        getVenue(selectedSlug),
        getVenueGraph(selectedSlug),
      ]);
      setVenue(v);
      setGraph(g);
      setSelectedBuildingId(created.id);
      showToast(`Added ${created.name}! Grab its title bar to drag or corner knob ↘ to resize.`);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Could not add building block.');
    } finally {
      setBusyAction(false);
    }
  };

  // Move entire building + all rooms inside it together when dragged on canvas!
  const handleBuildingDragEnd = async (
    buildingId: string,
    nextX: number,
    nextY: number,
    dx: number,
    dy: number,
  ) => {
    if (!selectedSlug || !graph) return;
    setBusyAction(true);
    try {
      await updateAdminBuilding(buildingId, { x: nextX, y: nextY });
      const affectedNodes = graph.nodes.filter(
        (n) => !n.building_id || n.building_id === buildingId,
      );
      await Promise.all(
        affectedNodes.map((nd) =>
          updateAdminNode(nd.id, {
            x: Math.round((nd.x + dx) * 10) / 10,
            y: Math.round((nd.y + dy) * 10) / 10,
          }),
        ),
      );
      const [v, g] = await Promise.all([
        getVenue(selectedSlug),
        getVenueGraph(selectedSlug),
      ]);
      setVenue(v);
      setGraph(g);
      showToast(`Moved building & ${affectedNodes.length} room pin${affectedNodes.length === 1 ? '' : 's'}!`);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Could not move building.');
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
      const [v, g] = await Promise.all([
        getVenue(selectedSlug),
        getVenueGraph(selectedSlug),
      ]);
      setVenue(v);
      setGraph(g);
      showToast(`Resized building to ${Math.round(nextW)}m × ${Math.round(nextD)}m!`);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Could not resize building.');
    } finally {
      setBusyAction(false);
    }
  };

  // 1-Tap Clone selected room right beside it
  const handleDuplicateSelectedNode = async () => {
    if (!selectedSlug || !selectedNode || !activeBuilding || !activeFloor) return;
    setBusyAction(true);
    try {
      const cloned = await createAdminNode(selectedSlug, {
        building_id: selectedNode.building_id || activeBuilding.id,
        floor_id: selectedNode.floor_id || activeFloor.id,
        name: `${selectedNode.name} Copy`,
        kind: selectedNode.kind,
        category: selectedNode.category || 'general',
        x: Math.round((selectedNode.x + 8) / 2) * 2,
        y: selectedNode.y,
        is_place: selectedNode.is_place,
      });
      if (autoLinkDropped) {
        await createAdminEdge(selectedSlug, {
          source: selectedNode.id,
          target: cloned.id,
          kind: 'walk',
          accessible: true,
          stretcher_ok: true,
        });
      }
      const [v, g] = await Promise.all([
        getVenue(selectedSlug),
        getVenueGraph(selectedSlug),
      ]);
      setVenue(v);
      setGraph(g);
      setSelectedNodeId(cloned.id);
      showToast(`Duplicated ${selectedNode.name}! Drag to place.`);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Could not duplicate pin.');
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
      const g = await getVenueGraph(selectedSlug);
      setGraph(g);
      setQuickRenameOpen(false);
      showToast(`Renamed to "${quickRenameValue.trim()}"!`);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Rename failed.');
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
        await createAdminEdge(selectedSlug, {
          source: connectFromNodeId,
          target: node.id,
          kind: edgeKind,
          accessible: edgeAccessible,
          stretcher_ok: edgeStretcherOk,
        });
        setConnectFromNodeId(node.id);
        const freshGraph = await getVenueGraph(selectedSlug);
        setGraph(freshGraph);
        showToast(`Connected walkable path to ${node.name}! Click next pin to chain.`);
      } catch (err) {
        alert(err instanceof Error ? err.message : 'Could not create connection.');
        setConnectFromNodeId(null);
      }
      return;
    }

    setSelectedNodeId(node.id);
    setPendingCoords(null);
  };

  const handleCanvasClick = (x: number, y: number) => {
    if (activeStampKind) {
      void handleInstantDropStamp(activeStampKind, x, y);
      return;
    }
    if (editorMode === 'add_node') {
      setPendingCoords({ x, y });
      setSelectedNodeId(null);
      setSelectedEdgeId(null);
    } else if (editorMode === 'connect') {
      setConnectFromNodeId(null);
    }
  };

  const handleNodeDragEnd = async (node: GNode, x: number, y: number) => {
    if (!selectedSlug) return;
    try {
      await updateAdminNode(node.id, { x, y });
      const freshGraph = await getVenueGraph(selectedSlug);
      setGraph(freshGraph);
      showToast(`Moved ${node.name} to (${x.toFixed(1)}m, ${y.toFixed(1)}m)`);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to move node.');
    }
  };

  const handleCreateNodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSlug || !activeBuilding || !pendingCoords || !newNodeName.trim()) {
      return;
    }
    setCreatingNode(true);
    try {
      // Guarantee target floor matches the currently viewed selectedLevel!
      let targetBuilding =
        activeBuilding.floors.some((f) => f.level === selectedLevel)
          ? activeBuilding
          : venue?.buildings.find((b) => b.floors.some((f) => f.level === selectedLevel)) ??
            activeBuilding;
      let targetFloor =
        targetBuilding.floors.find((f) => f.level === selectedLevel) ?? null;
      if (!targetFloor) {
        targetFloor = await createAdminFloor(selectedSlug, {
          building_id: targetBuilding.id,
          level: selectedLevel,
        });
      }

      const created = await createAdminNode(selectedSlug, {
        building_id: targetBuilding.id,
        floor_id: targetFloor.id,
        name: newNodeName.trim(),
        kind: newNodeKind,
        category: newNodeCategory.trim() || null,
        x: pendingCoords.x,
        y: pendingCoords.y,
        keywords: newNodeKeywords.trim(),
        is_place: newNodeKind === 'corridor' ? false : newNodeIsPlace,
      });

      if (newNodeFiles.length > 0) {
        const parsedHeading = newNodeHeading !== '' ? Number(newNodeHeading) : null;
        await uploadAdminPhotos(selectedSlug, created.id, newNodeFiles, parsedHeading);
      }

      const [v, g] = await Promise.all([
        getVenue(selectedSlug),
        getVenueGraph(selectedSlug),
      ]);
      setVenue(v);
      setGraph(g);
      await refreshVenues();

      setNewNodeName('');
      setNewNodeKeywords('');
      setNewNodeFiles([]);
      setPendingCoords(null);
      setSelectedNodeId(created.id);
      setEditorMode('select');
      showToast(
        newNodeFiles.length > 0
          ? `Created "${created.name}" & indexed ${newNodeFiles.length} real photo(s)!`
          : `Created "${created.name}"! Connect it to corridors next.`,
      );
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Could not create node.');
    } finally {
      setCreatingNode(false);
    }
  };

  const handleSaveSelectedNode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedNode || !selectedSlug) return;
    setSavingNode(true);
    try {
      await updateAdminNode(selectedNode.id, {
        name: editName.trim(),
        kind: editKind,
        category: editCategory.trim() || null,
        keywords: editKeywords.trim(),
        is_place: editIsPlace,
      });
      const [v, g] = await Promise.all([
        getVenue(selectedSlug),
        getVenueGraph(selectedSlug),
      ]);
      setVenue(v);
      setGraph(g);
      showToast(`Saved changes to ${editName.trim()}`);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to update spot.');
    } finally {
      setSavingNode(false);
    }
  };

  const handleUploadPhotosForSelectedNode = async (fileList: FileList | null) => {
    if (!fileList || !selectedNode || !selectedSlug) return;
    const files = Array.from(fileList).filter(
      (f) =>
        f.type.startsWith('image/') ||
        f.type.startsWith('video/') ||
        /\.(jpg|jpeg|png|webp|heic|heif|avif|mp4|webm|mov|mkv|m4v|3gp)$/i.test(f.name),
    );
    if (files.length === 0) return;

    setUploadingPhotos(true);
    try {
      const parsedHeading = inspectorHeading !== '' ? Number(inspectorHeading) : null;
      const res = await uploadAdminPhotos(
        selectedSlug,
        selectedNode.id,
        files,
        parsedHeading,
      );
      const [v, g] = await Promise.all([
        getVenue(selectedSlug),
        getVenueGraph(selectedSlug),
      ]);
      setVenue(v);
      setGraph(g);
      await refreshVenues();
      showToast(
        `Indexed ${res.accepted.length} photo(s) on ${selectedNode.name}${
          res.rejected.length > 0 ? ` (${res.rejected.length} rejected)` : ''
        }`,
      );
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Photo upload failed.');
    } finally {
      setUploadingPhotos(false);
    }
  };

  const handleDeleteSelectedNode = async () => {
    if (!selectedNode || !selectedSlug) return;
    if (!window.confirm(`Delete "${selectedNode.name}" and its connected edges?`)) return;
    setBusyAction(true);
    try {
      await deleteAdminNode(selectedNode.id);
      setSelectedNodeId(null);
      const [v, g] = await Promise.all([
        getVenue(selectedSlug),
        getVenueGraph(selectedSlug),
      ]);
      setVenue(v);
      setGraph(g);
      await refreshVenues();
      showToast(`Deleted ${selectedNode.name}`);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to delete node.');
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
      const g = await getVenueGraph(selectedSlug);
      setGraph(g);
      showToast('Removed corridor edge.');
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to delete edge.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleCrossFloorConnect = async () => {
    if (!selectedSlug || !connectFromNodeId || !crossFloorTargetId) return;
    setBusyAction(true);
    try {
      await createAdminEdge(selectedSlug, {
        source: connectFromNodeId,
        target: crossFloorTargetId,
        kind: edgeKind === 'walk' ? 'lift' : edgeKind,
        accessible: edgeAccessible,
        stretcher_ok: edgeStretcherOk,
      });
      setCrossFloorTargetId('');
      const g = await getVenueGraph(selectedSlug);
      setGraph(g);
      showToast('Connected cross-floor vertical shaft (Lift / Stairs)!');
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to connect floors.');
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
      alert(err instanceof Error ? err.message : 'Failed to create building.');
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
      alert(err instanceof Error ? err.message : 'Failed to update building.');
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
      await loadMapBundle(true);
      await refreshVenues();
      showToast(
        `Cleaned workspace: ${res.nodes_deleted} pins, ${res.edges_deleted} paths, and ${res.photos_deleted} photos cleared.`,
      );
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Could not clean venue data.');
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
      alert(err instanceof Error ? err.message : 'Failed to add floor.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleUploadBlueprint = async (file: File | undefined) => {
    if (!file || !activeFloor || !selectedSlug) return;
    setBusyAction(true);
    try {
      await uploadFloorBlueprint(activeFloor.id, file);
      const v = await getVenue(selectedSlug);
      setVenue(v);
      showToast(`Blueprint uploaded underneath ${activeFloor.name}!`);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Blueprint upload failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleUploadCover = async (file: File | undefined) => {
    if (!file || !selectedSlug) return;
    setBusyAction(true);
    try {
      await uploadAdminVenueCover(selectedSlug, file);
      await loadMapBundle();
      await refreshVenues();
      showToast('Venue cover photo updated!');
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Cover upload failed.');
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
      const v = await getVenue(selectedSlug);
      setVenue(v);
      showToast(
        field === 'entrance_node_id'
          ? 'Updated Main Entrance pin!'
          : 'Updated Emergency Destination pin!',
      );
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Could not update venue setting.');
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
      alert(err instanceof Error ? err.message : 'Could not delete venue.');
    } finally {
      setBusyAction(false);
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
          Click <strong>"+ New Venue Map"</strong> in the left sidebar to initialize a clean venue workspace with zero fake demo images, then upload your floorplan and drop pins!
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

  return (
    <div className="max-w-7xl mx-auto space-y-3 sm:space-y-5">
      {/* Compact Studio Bar (Keeps 2D Interactive Map immediately above the fold on 360px phones!) */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5">
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <h1 className="font-display text-base sm:text-2xl font-extrabold text-slate-950 truncate">
                Map · {venue.name}
              </h1>
              <span className="chip bg-cyan-50 text-cyan-800 ring-1 ring-cyan-200 text-[11px]">
                {graph.nodes.length} Pins · {graph.edges.length} Paths
              </span>
            </div>
            <p className="hidden sm:block text-xs text-slate-500 mt-0.5">
              Upload floorplan blueprints, drag pins, and connect walkable/lift paths.
            </p>
          </div>

          {/* Mobile Compact Quick Controls (360° Camera + Collapsible Building/Venue Controls) */}
          <div className="flex lg:hidden items-center gap-1.5 shrink-0">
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
              <span>{mobileMapToolsOpen ? 'Hide' : 'Setup'}</span>
            </button>
          </div>
        </div>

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

        <div
          className={`${
            mobileMapToolsOpen ? 'grid grid-cols-2' : 'hidden'
          } lg:flex lg:flex-wrap items-center gap-1.5`}
        >
          <button
            type="button"
            disabled={busyAction}
            onClick={() => setCamera360Open(true)}
            className="hidden lg:inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-600 px-3 py-2 text-xs font-extrabold text-white shadow-sm hover:from-cyan-400 hover:to-indigo-500 transition"
          >
            <Globe className="h-3.5 w-3.5" />
            <span>360° Camera</span>
          </button>

          <button
            type="button"
            onClick={() => coverInputRef.current?.click()}
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-white px-3 py-2 text-xs font-bold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50 transition"
          >
            <ImageIcon className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
            <span>Cover Photo</span>
          </button>

          <button
            type="button"
            disabled={busyAction}
            onClick={async () => {
              setBusyAction(true);
              try {
                const res = await autoConnectAdminGraph(venue.slug);
                const [v, g] = await Promise.all([
                  getVenue(venue.slug),
                  getVenueGraph(venue.slug),
                ]);
                setVenue(v);
                setGraph(g);
                await refreshVenues();
                showToast(
                  `Connected ${res.total_nodes} rooms & ${res.total_edges} walk paths (+${res.edges_created} new)`,
                );
              } catch (err) {
                alert(err instanceof Error ? err.message : 'Auto-plot graph failed.');
              } finally {
                setBusyAction(false);
              }
            }}
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white shadow-sm hover:bg-emerald-500 transition"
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
                : 'bg-cyan-50 text-cyan-900 ring-cyan-200 hover:bg-cyan-100'
            }`}
            title="Calibrate real-world meters or walking steps between any 2 pins"
          >
            <Ruler className="h-3.5 w-3.5 shrink-0" />
            <span>Scale Ruler</span>
          </button>

          <button
            type="button"
            disabled={busyAction}
            onClick={() => void handleCleanVenueMapData()}
            className="inline-flex min-h-[40px] items-center justify-center gap-1 rounded-xl bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800 ring-1 ring-amber-200 hover:bg-amber-500 hover:text-white transition"
            title="Reset added pins, paths & uploaded photos"
          >
            <RotateCcw className="h-3.5 w-3.5 shrink-0" />
            <span>Reset Data</span>
          </button>

          <button
            type="button"
            disabled={busyAction}
            onClick={() => void handleDeleteCurrentVenue()}
            className="inline-flex min-h-[40px] items-center justify-center gap-1 rounded-xl bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700 ring-1 ring-rose-200 hover:bg-rose-600 hover:text-white transition"
            title="Delete venue"
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" />
            <span>Delete Venue</span>
          </button>
        </div>
      </div>

      {toast && (
        <div className="flex items-center gap-2 rounded-2xl bg-emerald-950 px-4 py-2.5 text-xs font-bold text-emerald-200 shadow-lg ring-1 ring-emerald-400/40">
          <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {/* 2-Point Map Scale Calibration Bar (Real Meters or Walking Steps -> Auto-Calibrates All Paths!) */}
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
                Pick any 2 spots on this floor and enter the real distance in <strong>meters</strong> or <strong>walking steps</strong>. Every room-to-room path rescales automatically!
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

      {/* Building, Floor & Blueprint Management Bar (Collapsible on Phones so Map stays above the fold!) */}
      <div
        className={`${
          mobileMapToolsOpen || showEditBuilding || showAddBuilding || showAddFloor
            ? 'flex'
            : 'hidden'
        } lg:flex card p-3.5 sm:p-4 flex-wrap items-center justify-between gap-3`}
      >
        <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto">
          {/* Building Selector (Full-width single-line select on phones, buttons neatly paired beneath) */}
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
            </div>
          )}

          {/* Blueprint Uploader */}
          {activeFloor && (
            <>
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
                className="w-full sm:w-auto min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-slate-800"
              >
                <Upload className="h-3.5 w-3.5 text-cyan-400" />
                {activeFloor.blueprint_url
                  ? 'Replace Floor Blueprint'
                  : 'Upload Floorplan Blueprint'}
              </button>
            </>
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

      {/* Optional Edit Building / Add Building / Add Floor Inline Forms */}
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

      {/* Main Split: Left 2D Interactive Map Canvas + Right Inspector / Creator Drawer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT: Interactive 2D Map Canvas */}
        <div className="lg:col-span-8 card p-3 sm:p-4 space-y-3">
          {/* 3-Mode Editor Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
            <div className="grid grid-cols-3 sm:flex w-full sm:w-auto items-center gap-1 rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => {
                  setEditorMode('select');
                  setActiveStampKind(null);
                  setConnectFromNodeId(null);
                  setPendingCoords(null);
                }}
                className={`min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-lg px-2 sm:px-3 py-1.5 text-xs font-bold transition ${
                  editorMode === 'select' && !activeStampKind
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <MousePointer className="h-3.5 w-3.5 shrink-0" />
                <span className="sm:hidden">Drag</span>
                <span className="hidden sm:inline">1. Drag Buildings &amp; Rooms</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditorMode('add_node');
                  setActiveStampKind(null);
                  setConnectFromNodeId(null);
                }}
                className={`min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-lg px-2 sm:px-3 py-1.5 text-xs font-bold transition ${
                  editorMode === 'add_node'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Crosshair className="h-3.5 w-3.5 shrink-0" />
                <span className="sm:hidden">Custom</span>
                <span className="hidden sm:inline">2. Custom Pin + Photo</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditorMode('connect');
                  setActiveStampKind(null);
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
                <span className="hidden sm:inline">3. Connect Walk / Lift Paths</span>
              </button>
            </div>

            {/* Smart Touch Toggles: Grid Snap + Auto-Link */}
            <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => setSnapToGrid((v) => !v)}
                className={`min-h-[40px] flex-1 sm:flex-none inline-flex items-center justify-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-extrabold ring-1 transition ${
                  snapToGrid
                    ? 'bg-cyan-50 text-cyan-900 ring-cyan-300'
                    : 'bg-white text-slate-500 ring-slate-200'
                }`}
                title="Magnetically snap rooms and buildings to a clean 2m grid"
              >
                <span>🧲 {snapToGrid ? 'Snap ON' : 'Snap OFF'}</span>
              </button>
              <button
                type="button"
                onClick={() => setAutoLinkDropped((v) => !v)}
                className={`min-h-[40px] flex-1 sm:flex-none inline-flex items-center justify-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-extrabold ring-1 transition ${
                  autoLinkDropped
                    ? 'bg-emerald-50 text-emerald-900 ring-emerald-300'
                    : 'bg-white text-slate-500 ring-slate-200'
                }`}
                title="Auto-connect newly dropped rooms to the nearest walkable path"
              >
                <span>🔗 {autoLinkDropped ? 'Auto-Link ON' : 'Manual Link'}</span>
              </button>
            </div>

            {editorMode === 'connect' && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={edgeKind}
                  onChange={(e) => setEdgeKind(e.target.value as EdgeKind)}
                  className="min-h-[40px] rounded-lg bg-indigo-50 px-2.5 py-1.5 font-bold text-indigo-800 ring-1 ring-indigo-200"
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

          {/* Touch-Friendly Drag & Drop Room & Building Stamp Palette */}
          <div className="rounded-2xl bg-slate-50 p-2.5 ring-1 ring-slate-200/90 space-y-2">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
                ✋ Drag onto Map or Tap to Place
              </span>
              {activeStampKind && (
                <button
                  type="button"
                  onClick={() => setActiveStampKind(null)}
                  className="rounded-lg bg-slate-900 px-2 py-0.5 text-[10px] font-bold text-cyan-300"
                >
                  Done Placing ✕
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
              {QUICK_STAMP_PALETTE.map((st) => {
                const isSelected = activeStampKind === st.kind;
                return (
                  <button
                    key={st.kind}
                    type="button"
                    draggable
                    disabled={busyAction}
                    onDragStart={(e) => {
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
                        clientX: t.clientX,
                        clientY: t.clientY,
                        moved: false,
                      });
                    }}
                    onTouchMove={(e) => {
                      if (!touchDraggingStamp || e.touches.length !== 1) return;
                      const t = e.touches[0];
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
                    }}
                    onTouchEnd={(e) => {
                      if (!touchDraggingStamp) return;
                      const drag = touchDraggingStamp;
                      setTouchDraggingStamp(null);
                      if (drag.moved && e.changedTouches[0]) {
                        const t = e.changedTouches[0];
                        const canvasEl = document.querySelector('[data-floorplan-canvas="true"]');
                        const svgEl = canvasEl?.querySelector('svg') as SVGSVGElement | null;
                        if (canvasEl && svgEl) {
                          const rect = canvasEl.getBoundingClientRect();
                          if (
                            t.clientX >= rect.left &&
                            t.clientX <= rect.right &&
                            t.clientY >= rect.top &&
                            t.clientY <= rect.bottom
                          ) {
                            const pt = svgEl.createSVGPoint();
                            pt.x = t.clientX;
                            pt.y = t.clientY;
                            const ctm = svgEl.getScreenCTM();
                            if (ctm) {
                              const world = pt.matrixTransform(ctm.inverse());
                              const sx = snapToGrid ? Math.round(world.x / 2) * 2 : Math.round(world.x * 10) / 10;
                              const sy = snapToGrid ? Math.round(world.y / 2) * 2 : Math.round(world.y * 10) / 10;
                              void handleInstantDropStamp(drag.kind, sx, sy);
                              return;
                            }
                          }
                        }
                      }
                    }}
                    onClick={() => {
                      if (activeStampKind === st.kind) {
                        void handleInstantDropStamp(st.kind);
                      } else {
                        setEditorMode('select');
                        setActiveStampKind(st.kind);
                        showToast(`Tap anywhere on the map to place ${st.emoji} ${st.label} (or tap ${st.label} again to quick-drop)!`);
                      }
                    }}
                    className={`min-h-[42px] shrink-0 inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-extrabold ring-1 active:scale-95 transition select-none cursor-grab active:cursor-grabbing ${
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
                className="min-h-[42px] shrink-0 inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-extrabold text-cyan-300 ring-1 ring-slate-700 hover:bg-slate-800 active:scale-95 transition"
                title="Add a new draggable and resizable building block"
              >
                <span className="text-sm">🏢</span>
                <span>+ Building</span>
              </button>
            </div>
          </div>

          {/* Floating Finger-Following Ghost Badge during Phone Touch-Drag */}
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
          <div className="h-[410px] sm:h-[510px] w-full">
            <FloorPlan2D
              venue={venue}
              graph={graph}
              selectedLevel={selectedLevel}
              onChangeLevel={(lvl) => setSelectedLevel(lvl)}
              selectedNodeId={selectedNodeId}
              selectedEdgeId={selectedEdgeId}
              editorMode={editorMode}
              connectFromNodeId={connectFromNodeId}
              snapToGrid={snapToGrid}
              activeStampLabel={
                activeStampKind
                  ? QUICK_STAMP_PALETTE.find((s) => s.kind === activeStampKind)?.label ?? activeStampKind
                  : null
              }
              onSelectNode={(n) => void handleNodeClickOnCanvas(n)}
              onSelectEdge={(edge: GEdge) => {
                setSelectedEdgeId(edge.id);
                setSelectedNodeId(null);
              }}
              onCanvasClick={handleCanvasClick}
              onNodeDragEnd={(node, x, y) => void handleNodeDragEnd(node, x, y)}
              onBuildingDragEnd={(bId, nx, ny, dx, dy) =>
                void handleBuildingDragEnd(bId, nx, ny, dx, dy)
              }
              onBuildingResizeEnd={(bId, nw, nd) =>
                void handleBuildingResizeEnd(bId, nw, nd)
              }
              onDropStampAt={(kind, x, y) => void handleInstantDropStamp(kind, x, y)}
            />
          </div>

          {/* Instant Phone-Friendly Quick-Action Bar right under canvas when a room is selected */}
          {selectedNode && editorMode === 'select' && (
            <div className="rounded-2xl bg-[#070B18] p-3 text-white shadow-lg ring-1 ring-white/10 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-cyan-300 truncate">
                    Selected Room · Drag box to move
                  </div>
                  <div className="font-display text-sm font-extrabold truncate">
                    {selectedNode.name}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedNodeId(null);
                    setQuickRenameOpen(false);
                  }}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/10 text-slate-200 hover:bg-white/20"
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
                    className="flex-1 min-h-[42px] rounded-xl bg-white px-3 py-2 text-xs font-bold text-slate-950"
                  />
                  <button
                    type="submit"
                    disabled={busyAction}
                    className="min-h-[42px] rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-extrabold text-slate-950 shrink-0"
                  >
                    Save
                  </button>
                </form>
              )}

              <div className="grid grid-cols-5 gap-1.5">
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
                  onClick={() => inspectorCameraRef.current?.click()}
                  className="min-h-[42px] flex flex-col items-center justify-center rounded-xl bg-emerald-500/25 px-1 py-1.5 text-[10px] font-bold text-emerald-200 ring-1 ring-emerald-400/40 hover:bg-emerald-500/40 transition"
                >
                  <span>📷</span>
                  <span>Photo</span>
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

        {/* RIGHT: Contextual Inspector / Pin Creator / Shaft Connector */}
        <div className="lg:col-span-4 space-y-4">
          {/* 1. ADD NODE QUICK DRAWER */}
          {editorMode === 'add_node' && (
            <div className="card p-5 space-y-4 ring-2 ring-emerald-500/50">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-600">
                    Drop New Spatial Pin
                  </span>
                  <h2 className="font-display text-base font-extrabold text-slate-950">
                    {pendingCoords
                      ? `Coordinates: (${pendingCoords.x}m, ${pendingCoords.y}m)`
                      : 'Click anywhere on the 2D floorplan'}
                  </h2>
                </div>
              </div>

              {!pendingCoords ? (
                <p className="text-xs text-slate-500 leading-relaxed">
                  Tap on any room, doorway, corridor junction, lift, or staircase on the floorplan canvas above to drop a pin at that exact spot.
                </p>
              ) : (
                <form onSubmit={(e) => void handleCreateNodeSubmit(e)} className="space-y-3">
                  <div>
                    <label className="label">Spot / Signboard Name *</label>
                    <input
                      type="text"
                      required
                      value={newNodeName}
                      onChange={(e) => setNewNodeName(e.target.value)}
                      placeholder="e.g., Room 104 - Radiology / Lift Lobby A"
                      className="input py-2 text-xs"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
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
                        placeholder="diagnostics, labs..."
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
                      placeholder="X-Ray, Scan, Block A, 104..."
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

                  {/* Immediate Real Photo Attachment + Camera Compass Heading */}
                  <div className="rounded-2xl bg-slate-50 p-3 ring-1 ring-slate-200 space-y-2.5">
                    <div className="text-xs font-bold text-slate-800 flex items-center justify-between gap-1.5">
                      <span className="flex items-center gap-1.5">
                        <Camera className="h-3.5 w-3.5 text-cyan-600" />
                        Attach Reference Photos (Optional)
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
                      accept="image/*"
                      multiple
                      onChange={(e) => {
                        const incoming = e.target.files ? Array.from(e.target.files) : [];
                        if (incoming.length > 0) setNewNodeFiles((prev) => [...prev, ...incoming]);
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
                        if (incoming.length > 0) setNewNodeFiles((prev) => [...prev, ...incoming]);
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
                        <span>Gallery Photos</span>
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
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Camera Facing Direction (for Step-1 Turn Hint)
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
                      Create Pin{newNodeFiles.length > 0 ? ` & Index ${newNodeFiles.length} Photo(s)` : ''}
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
                  Path & Vertical Shaft Connector
                </span>
                <h2 className="font-display text-base font-extrabold text-slate-950 mt-0.5">
                  {connectFromNode
                    ? `Connecting from: ${connectFromNode.name}`
                    : 'Click first pin on the floorplan (or pick below)'}
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  Click Pin A then Pin B on the same floor to draw a walkable path — or use the Cross-Floor connector below to link lifts and stairs across floors!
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

          {/* 3. SELECTED EDGE INSPECTOR */}
          {selectedEdge && (
            <div className="card p-5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-cyan-700">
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
              <div className="text-sm font-bold text-slate-900">
                {graph.nodes.find((n) => n.id === selectedEdge.source)?.name || selectedEdge.source}{' '}
                ↔{' '}
                {graph.nodes.find((n) => n.id === selectedEdge.target)?.name || selectedEdge.target}
              </div>
              <div className="text-xs text-slate-600 flex flex-wrap gap-2">
                <span className="chip bg-slate-100 text-slate-700">
                  Kind: {selectedEdge.kind}
                </span>
                <span className="chip bg-cyan-50 text-cyan-900 font-bold">
                  {Math.round(selectedEdge.distance * 10) / 10} m · ~{estimateWalkSteps(selectedEdge.distance)} steps · {formatEta(selectedEdge.distance / 1.3)}
                </span>
                <span className="chip bg-emerald-50 text-emerald-800">
                  {selectedEdge.accessible ? '♿ Accessible' : 'Stairs Only'}
                </span>
              </div>

              {/* Direct Real-World Path Distance Override */}
              <form
                onSubmit={(e) => void handleSaveSelectedEdgeDistance(e)}
                className="rounded-2xl bg-slate-50 p-3 ring-1 ring-slate-200 space-y-2"
              >
                <label className="block text-[11px] font-extrabold uppercase tracking-wider text-slate-600">
                  Edit Real-World Corridor Distance
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    step="0.5"
                    min="0.5"
                    required
                    value={edgeDistDraft}
                    onChange={(e) => setEdgeDistDraft(e.target.value)}
                    className="input min-h-[40px] py-1.5 text-xs font-bold flex-1"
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
                    className="min-h-[40px] rounded-xl bg-white px-2.5 text-xs font-bold text-slate-800 ring-1 ring-slate-200"
                    aria-label="Corridor distance unit"
                  >
                    <option value="meters">m</option>
                    <option value="steps">steps</option>
                  </select>
                  <button
                    type="submit"
                    disabled={busyAction}
                    className="min-h-[40px] rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-indigo-500 transition shrink-0"
                  >
                    Save
                  </button>
                </div>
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

          {/* 4. SELECTED NODE INSPECTOR & REAL PHOTO UPLOADER */}
          {selectedNode && editorMode === 'select' && (
            <div className="card p-5 space-y-4">
              <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-3">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">
                    Selected Pin · {selectedNode.building_name} ·{' '}
                    {formatLevel(selectedNode.level)}
                  </span>
                  <h2 className="font-display text-lg font-extrabold text-slate-950">
                    {selectedNode.name}
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    Position: ({selectedNode.x}m, {selectedNode.y}m) · Drag pin on map to reposition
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

              {selectedNode.photo_url && (
                <div className="relative h-32 w-full overflow-hidden rounded-2xl bg-slate-900">
                  <img
                    src={mediaUrl(selectedNode.photo_url)}
                    alt={selectedNode.name}
                    className="h-full w-full object-cover"
                  />
                  <span className="absolute right-2 top-2 rounded-md bg-slate-950/80 px-2 py-0.5 text-[10px] font-bold text-cyan-300">
                    {selectedNode.photo_count} Real Photo{selectedNode.photo_count === 1 ? '' : 's'}
                  </span>
                </div>
              )}

              {/* Quick Photo Upload with Compass Heading */}
              <div className="rounded-2xl bg-cyan-50/60 p-3.5 ring-1 ring-cyan-200/80 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                    <Camera className="h-3.5 w-3.5 text-cyan-600" />
                    Upload Real Photos for This Spot
                  </span>
                  <span className="text-[11px] font-semibold text-cyan-800">
                    {selectedNode.photo_count} indexed
                  </span>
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
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    void handleUploadPhotosForSelectedNode(e.target.files);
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
                    void handleUploadPhotosForSelectedNode(e.target.files);
                    e.target.value = '';
                  }}
                />
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={uploadingPhotos}
                    onClick={() => inspectorPhotoRef.current?.click()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 py-2 text-xs font-bold text-white hover:bg-indigo-600 disabled:opacity-50 transition"
                  >
                    {uploadingPhotos ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Upload className="h-3.5 w-3.5 text-cyan-400" />
                    )}
                    {uploadingPhotos ? 'Indexing...' : 'Gallery Photos'}
                  </button>
                  <button
                    type="button"
                    disabled={uploadingPhotos}
                    onClick={() => inspectorCameraRef.current?.click()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-white py-2 text-xs font-bold text-slate-800 ring-1 ring-slate-200 hover:bg-slate-100 disabled:opacity-50 transition"
                  >
                    <Camera className="h-3.5 w-3.5 text-indigo-600" />
                    <span>Snap Camera</span>
                  </button>
                </div>
              </div>

              {/* Edit Pin Metadata Form */}
              <form onSubmit={(e) => void handleSaveSelectedNode(e)} className="space-y-3">
                <div>
                  <label className="label">Name</label>
                  <input
                    type="text"
                    required
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="input py-2 text-xs"
                  />
                </div>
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

          {/* Default Quick-Guide Card when nothing is selected */}
          {editorMode === 'select' && !selectedNode && !selectedEdge && (
            <div className="card p-5 space-y-3 bg-slate-50/70">
              <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-indigo-600">
                <MapPin className="h-4 w-4" />
                3-Step Creator Workflow
              </div>
              <ol className="space-y-2 text-xs text-slate-600 list-decimal list-inside leading-relaxed">
                <li>
                  <strong>Upload Floor Blueprint:</strong> Optional PNG/JPG architectural drawing rendered underneath your pins.
                </li>
                <li>
                  <strong>Drop Pins &amp; Upload Real Photos:</strong> Use the <em>Drag &amp; Drop Stamp Palette</em> above or switch to{' '}
                  <em>&ldquo;2. Custom Pin + Photo&rdquo;</em> to place rooms, corridors, lifts, exits, and attach real camera photos.
                </li>
                <li>
                  <strong>Connect Walkable & Lift Paths:</strong> Switch to{' '}
                  <em>"3. Connect Walk / Lift Paths"</em> to link corridors and multi-floor shafts — live AI visual signatures &amp; A* routes update automatically!
                </li>
              </ol>
            </div>
          )}
        </div>
      </div>

      <Camera360CaptureModal
        open={camera360Open}
        onClose={() => setCamera360Open(false)}
        venueName={venue.name}
        targetLabel={
          selectedNode
            ? `${selectedNode.name} (${formatLevel(selectedNode.level)})`
            : `${activeFloor?.name || formatLevel(selectedLevel)} · Auto-3D Floor Model`
        }
        submitting={busyAction}
        onSubmitFrames={async (files) => {
          setBusyAction(true);
          try {
            const res = await autoMapAdminDataset(venue.slug, {
              mode: 'ocr',
              levelFilter: selectedLevel,
              fallbackNodeId: selectedNode?.id ?? graph.nodes[0]?.id ?? null,
              files,
            });
            setCamera360Open(false);
            await loadMapBundle();
            await refreshVenues();
            showToast(
              `360° Auto-Model built: ${res.accepted.length} frames indexed, ${res.nodes_updated} spots mapped, +${res.edges_created} 3D paths connected!`,
            );
          } catch (err) {
            alert(err instanceof Error ? err.message : '360° Auto-Mapping failed.');
          } finally {
            setBusyAction(false);
          }
        }}
      />
    </div>
  );
};
