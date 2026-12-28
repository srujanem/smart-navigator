import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Crosshair, Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import type { CoverageLevel, GEdge, GNode, Graph, VenueDetail } from '../lib/types';
import { mediaUrl } from '../lib/api';
import { formatLevel } from '../lib/locationStore';

function nowMs(): number {
  return Date.now();
}

export interface FloorPlan2DProps {
  venue: VenueDetail;
  graph: Graph;
  selectedLevel: number;
  onChangeLevel?: (level: number) => void;
  selectedNodeId?: string | null;
  startNodeId?: string | null;
  endNodeId?: string | null;
  routePath?: string[];
  walkerNodeId?: string | null;
  walkerProgress?: number | null;
  isPlayingWalker?: boolean;
  headingDeg?: number | null;
  coverageByNode?: Record<string, CoverageLevel>;
  selectedEdgeId?: string | null;
  onSelectNode?: (node: GNode) => void;
  onSelectEdge?: (edge: GEdge) => void;
  dark?: boolean;
  // Interactive Map Builder extensions
  editorMode?: 'view' | 'select' | 'add_node' | 'connect' | 'draw_corridor';
  connectFromNodeId?: string | null;
  corridorChainNodeId?: string | null;
  pendingCoords?: { x: number; y: number } | null;
  snapToGrid?: boolean;
  gridStep?: number;
  showGridOverlay?: boolean;
  showEdgeDistances?: boolean;
  calibrationPair?: [string, string] | null;
  activeStampLabel?: string | null;
  onCanvasClick?: (x: number, y: number) => void;
  onDrawCorridorSegment?: (
    start: { x: number; y: number; snapNodeId?: string },
    end: { x: number; y: number; snapNodeId?: string },
  ) => void;
  onNodeDragEnd?: (node: GNode, x: number, y: number) => void;
  onBuildingDragEnd?: (
    buildingId: string,
    nextX: number,
    nextY: number,
    dx: number,
    dy: number,
  ) => void;
  onBuildingResizeEnd?: (
    buildingId: string,
    nextW: number,
    nextD: number,
  ) => void;
  onDropStampAt?: (kind: string, x: number, y: number) => void;
  onDropFilesOnNode?: (node: GNode, files: File[]) => void;
  onDropFilesOnCanvas?: (files: File[], x: number, y: number) => void;
}

function getRoomZoneTheme(
  n: GNode,
  dark: boolean,
): { fill: string; stroke: string; badge: string; glyph: string } {
  const k = `${n.kind} ${n.category}`.toLowerCase();
  if (k.includes('emergency') || k.includes('exit')) {
    return {
      fill: dark ? 'rgba(244, 63, 94, 0.14)' : 'rgba(255, 228, 230, 0.85)',
      stroke: dark ? '#fb7185' : '#f43f5e',
      badge: '#e11d48',
      glyph: '!',
    };
  }
  if (k.includes('entrance') || k.includes('reception') || k.includes('lobby')) {
    return {
      fill: dark ? 'rgba(16, 185, 129, 0.14)' : 'rgba(209, 250, 229, 0.82)',
      stroke: dark ? '#34d399' : '#10b981',
      badge: '#059669',
      glyph: 'E',
    };
  }
  if (k.includes('lift') || k.includes('elevator')) {
    return {
      fill: dark ? 'rgba(6, 182, 212, 0.16)' : 'rgba(207, 250, 254, 0.88)',
      stroke: dark ? '#22d3ee' : '#06b6d4',
      badge: '#0891b2',
      glyph: '↕',
    };
  }
  if (k.includes('stair')) {
    return {
      fill: dark ? 'rgba(245, 158, 11, 0.16)' : 'rgba(254, 243, 199, 0.88)',
      stroke: dark ? '#fbbf24' : '#f59e0b',
      badge: '#d97706',
      glyph: '≡',
    };
  }
  if (k.includes('washroom') || k.includes('toilet') || k.includes('restroom')) {
    return {
      fill: dark ? 'rgba(168, 85, 247, 0.15)' : 'rgba(243, 232, 255, 0.86)',
      stroke: dark ? '#c084fc' : '#a855f7',
      badge: '#9333ea',
      glyph: 'W',
    };
  }
  if (k.includes('cafe') || k.includes('mess') || k.includes('food')) {
    return {
      fill: dark ? 'rgba(249, 115, 22, 0.14)' : 'rgba(255, 237, 213, 0.86)',
      stroke: dark ? '#fb923c' : '#f97316',
      badge: '#ea580c',
      glyph: '☕',
    };
  }
  if (k.includes('pharmacy') || k.includes('lab') || k.includes('medical') || k.includes('ward')) {
    return {
      fill: dark ? 'rgba(20, 184, 166, 0.14)' : 'rgba(204, 251, 241, 0.82)',
      stroke: dark ? '#2dd4bf' : '#14b8a6',
      badge: '#0d9488',
      glyph: '+',
    };
  }
  return {
    fill: dark ? 'rgba(56, 189, 248, 0.11)' : 'rgba(238, 242, 255, 0.82)',
    stroke: dark ? '#38bdf8' : '#818cf8',
    badge: '#4f46e5',
    glyph: '',
  };
}

export const FloorPlan2D: React.FC<FloorPlan2DProps> = ({
  venue,
  graph,
  selectedLevel,
  onChangeLevel,
  selectedNodeId,
  startNodeId,
  endNodeId,
  routePath = [],
  walkerNodeId,
  walkerProgress = null,
  isPlayingWalker = true,
  headingDeg = null,
  coverageByNode,
  selectedEdgeId,
  onSelectNode,
  onSelectEdge,
  dark = false,
  editorMode = 'view',
  connectFromNodeId = null,
  corridorChainNodeId = null,
  pendingCoords = null,
  snapToGrid = true,
  gridStep = 2,
  showGridOverlay = false,
  showEdgeDistances = false,
  calibrationPair = null,
  activeStampLabel = null,
  onCanvasClick,
  onDrawCorridorSegment,
  onNodeDragEnd,
  onBuildingDragEnd,
  onBuildingResizeEnd,
  onDropStampAt,
  onDropFilesOnNode,
  onDropFilesOnCanvas,
}) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const canvasWrapRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);

  // Native non-passive wheel listener prevents Chrome/Safari passive-listener preventDefault console errors
  useEffect(() => {
    const el = canvasWrapRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.16 : -0.16;
      setZoom((z) => Math.max(0.65, Math.min(3.8, +(z + delta).toFixed(2))));
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [mobilePanUnlocked, setMobilePanUnlocked] = useState(false);
  const [draggingPan, setDraggingPan] = useState<{
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const [draggingNode, setDraggingNode] = useState<{
    node: GNode;
    x: number;
    y: number;
    offsetX: number;
    offsetY: number;
    startClientX: number;
    startClientY: number;
    moved: boolean;
  } | null>(null);
  const [draggingBuilding, setDraggingBuilding] = useState<{
    buildingId: string;
    originX: number;
    originY: number;
    startWorldX: number;
    startWorldY: number;
    dx: number;
    dy: number;
    moved: boolean;
  } | null>(null);
  const [resizingBuilding, setResizingBuilding] = useState<{
    buildingId: string;
    originX: number;
    originY: number;
    w: number;
    d: number;
    moved: boolean;
  } | null>(null);
  const [drawingCorridor, setDrawingCorridor] = useState<{
    startX: number;
    startY: number;
    startSnapNodeId?: string;
    endX: number;
    endY: number;
    endSnapNodeId?: string;
    startClientX: number;
    startClientY: number;
    moved: boolean;
  } | null>(null);
  const [cursorWorld, setCursorWorld] = useState<{ x: number; y: number } | null>(
    null,
  );
  const [dropHover, setDropHover] = useState(false);
  const [dropHoverNodeId, setDropHoverNodeId] = useState<string | null>(null);
  const [dropPreviewWorld, setDropPreviewWorld] = useState<{ x: number; y: number } | null>(null);
  const suppressClickUntilRef = useRef<number>(0);
  const dragDepthRef = useRef<number>(0);
  const touchRef = useRef<{
    startX: number;
    startY: number;
    initPan: { x: number; y: number };
    moved: boolean;
    initDist?: number;
    initZoom?: number;
  } | null>(null);

  const isEditing = editorMode !== 'view';
  const [autoFocusEnabled, setAutoFocusEnabled] = useState<boolean>(() => !isEditing);
  const allowSingleTouchPan = isEditing || mobilePanUnlocked || zoom > 1.05;
  const effStep = Math.max(0.5, gridStep || 2);

  const snapCoord = (v: number) =>
    snapToGrid ? Math.round(v / effStep) * effStep : Math.round(v * 10) / 10;

  const clientToSvgPoint = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return null;
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const ctm = svg.getScreenCTM();
    if (!ctm) return null;
    const res = pt.matrixTransform(ctm.inverse());
    return {
      x: Math.round(res.x * 10) / 10,
      y: Math.round(res.y * 10) / 10,
    };
  };

  const beginNodeDrag = (node: GNode, clientX: number, clientY: number) => {
    const wpt = clientToSvgPoint(clientX, clientY);
    const offsetX = wpt ? node.x - wpt.x : 0;
    const offsetY = wpt ? node.y - wpt.y : 0;
    setDraggingNode({
      node,
      x: node.x,
      y: node.y,
      offsetX,
      offsetY,
      startClientX: clientX,
      startClientY: clientY,
      moved: false,
    });
  };

  const getNodeDrawPos = (n: GNode) => {
    if (draggingNode && draggingNode.node.id === n.id) {
      return { x: draggingNode.x, y: draggingNode.y };
    }
    if (
      draggingBuilding &&
      (!n.building_id || n.building_id === draggingBuilding.buildingId)
    ) {
      return {
        x: n.x + draggingBuilding.dx,
        y: n.y + draggingBuilding.dy,
      };
    }
    return { x: n.x, y: n.y };
  };

  const levels = useMemo(() => {
    const s = new Set<number>();
    venue.buildings.forEach((b) => b.floors.forEach((f) => s.add(f.level)));
    graph.nodes.forEach((n) => s.add(n.level));
    const arr = Array.from(s).sort((a, b) => a - b);
    return arr.length > 0 ? arr : [0];
  }, [venue.buildings, graph.nodes]);

  const bounds = useMemo(() => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const b of venue.buildings) {
      minX = Math.min(minX, b.x);
      maxX = Math.max(maxX, b.x + b.w);
      minY = Math.min(minY, b.y);
      maxY = Math.max(maxY, b.y + b.d);
    }
    for (const n of graph.nodes) {
      minX = Math.min(minX, n.x);
      maxX = Math.max(maxX, n.x);
      minY = Math.min(minY, n.y);
      maxY = Math.max(maxY, n.y);
    }

    if (!Number.isFinite(minX)) {
      minX = 0;
      maxX = 100;
      minY = 0;
      maxY = 100;
    }

    const padX = Math.max((maxX - minX) * 0.1, 8);
    const padY = Math.max((maxY - minY) * 0.1, 8);
    return {
      x: minX - padX,
      y: minY - padY,
      w: Math.max(maxX - minX + padX * 2, 20),
      h: Math.max(maxY - minY + padY * 2, 20),
    };
  }, [venue.buildings, graph.nodes]);

  const unit = useMemo(() => Math.max(bounds.w, bounds.h) / 100, [bounds]);
  const svgUid = useId().replace(/[^a-zA-Z0-9_-]/g, '');

  const nodeMap = useMemo(() => {
    const m = new Map<string, GNode>();
    graph.nodes.forEach((n) => m.set(n.id, n));
    return m;
  }, [graph.nodes]);

  const floorBuildings = useMemo(
    () =>
      venue.buildings.filter((b) =>
        b.floors.some((f) => f.level === selectedLevel),
      ),
    [venue.buildings, selectedLevel],
  );

  const hasFloorBlueprint = useMemo(
    () =>
      floorBuildings.some((b) =>
        Boolean(b.floors.find((f) => f.level === selectedLevel)?.blueprint_url),
      ),
    [floorBuildings, selectedLevel],
  );

  const floorNodes = useMemo(
    () => graph.nodes.filter((n) => n.level === selectedLevel),
    [graph.nodes, selectedLevel],
  );

  const beginCorridorDraw = (clientX: number, clientY: number) => {
    const wpt = clientToSvgPoint(clientX, clientY);
    if (!wpt) return;
    let snapStart: GNode | null = null;
    let bestD = Math.max(2.6, unit * 3.0);
    for (const fn of floorNodes) {
      const d = Math.hypot(fn.x - wpt.x, fn.y - wpt.y);
      if (d <= bestD) {
        bestD = d;
        snapStart = fn;
      }
    }
    const sx = snapStart ? snapStart.x : snapCoord(wpt.x);
    const sy = snapStart ? snapStart.y : snapCoord(wpt.y);
    setDrawingCorridor({
      startX: sx,
      startY: sy,
      startSnapNodeId: snapStart?.id,
      endX: sx,
      endY: sy,
      endSnapNodeId: undefined,
      startClientX: clientX,
      startClientY: clientY,
      moved: false,
    });
  };

  const floorEdges = useMemo(
    () =>
      graph.edges.filter((e) => {
        const s = nodeMap.get(e.source);
        const t = nodeMap.get(e.target);
        return s && t && s.level === selectedLevel && t.level === selectedLevel;
      }),
    [graph.edges, nodeMap, selectedLevel],
  );

  const floorRouteSegments = useMemo(() => {
    const segs: { x1: number; y1: number; x2: number; y2: number }[] = [];
    for (let i = 0; i < routePath.length - 1; i++) {
      const a = nodeMap.get(routePath[i]);
      const b = nodeMap.get(routePath[i + 1]);
      if (a && b && a.level === selectedLevel && b.level === selectedLevel) {
        segs.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
      }
    }
    return segs;
  }, [routePath, nodeMap, selectedLevel]);

  const routeNodeSet = useMemo(() => new Set(routePath), [routePath]);

  const fillForNode = (n: GNode): string => {
    if (n.id === connectFromNodeId) return '#f59e0b';
    if (coverageByNode) {
      const cov = coverageByNode[n.id] ?? 'none';
      if (cov === 'good') return '#10b981';
      if (cov === 'low') return '#f59e0b';
      return '#f43f5e';
    }
    if (n.id === startNodeId) return '#0284c7';
    if (n.id === endNodeId) return '#e11d48';
    if (n.id === selectedNodeId) return '#7c3aed';
    const k = n.kind.toLowerCase();
    if (k.includes('emergency')) return '#ef4444';
    if (k.includes('lift')) return '#06b6d4';
    if (k.includes('stair')) return '#f59e0b';
    if (k.includes('entrance') || k.includes('exit')) return '#10b981';
    if (!n.is_place) return dark ? '#64748b' : '#94a3b8';
    return dark ? '#38bdf8' : '#4f46e5';
  };

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  // Smooth Apple-Maps-style camera auto-focus glide onto a target world point (tx, ty)
  const focusCameraOnWorldPoint = useCallback(
    (tx: number, ty: number, desiredZoom = 1.48) => {
      const wrap = canvasWrapRef.current;
      if (!wrap) return;
      const rect = wrap.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 40) return;
      const pxPerUnit = Math.min(rect.width / Math.max(1, bounds.w), rect.height / Math.max(1, bounds.h));
      const dx0 = (tx - (bounds.x + bounds.w * 0.5)) * pxPerUnit;
      const dy0 = (ty - (bounds.y + bounds.h * 0.5)) * pxPerUnit;
      const clampedZ = Math.max(1.15, Math.min(2.6, desiredZoom));
      setZoom(clampedZ);
      setPan({
        x: Math.round(-dx0 * clampedZ),
        y: Math.round(-dy0 * clampedZ),
      });
    },
    [bounds.x, bounds.y, bounds.w, bounds.h],
  );

  // Auto-glide onto selected room or active route walker when autoFocusEnabled is active
  const focusTargetId = selectedNodeId || walkerNodeId || null;
  useEffect(() => {
    if (!autoFocusEnabled || isEditing || !focusTargetId) return;
    const targetNode = nodeMap.get(focusTargetId);
    if (!targetNode || targetNode.level !== selectedLevel) return;
    focusCameraOnWorldPoint(targetNode.x, targetNode.y, selectedNodeId ? 1.55 : 1.38);
  }, [
    autoFocusEnabled,
    isEditing,
    focusTargetId,
    selectedNodeId,
    selectedLevel,
    nodeMap,
    focusCameraOnWorldPoint,
  ]);

  // Keep node / building / corridor pathway drags smooth even if cursor or finger leaves the SVG bounds
  useEffect(() => {
    if (!draggingNode && !draggingBuilding && !resizingBuilding && !drawingCorridor) return;

    const findNearestFloorSnapNode = (wx: number, wy: number, excludeId?: string) => {
      let best: GNode | null = null;
      let bestD = Math.max(2.6, unit * 3.0);
      for (const fn of floorNodes) {
        if (fn.id === excludeId) continue;
        const d = Math.hypot(fn.x - wx, fn.y - wy);
        if (d <= bestD) {
          bestD = d;
          best = fn;
        }
      }
      return best;
    };

    const handleWindowMouseMove = (ev: MouseEvent) => {
      const wpt = clientToSvgPoint(ev.clientX, ev.clientY);
      if (!wpt) return;
      if (drawingCorridor) {
        const distPx = Math.hypot(
          ev.clientX - drawingCorridor.startClientX,
          ev.clientY - drawingCorridor.startClientY,
        );
        const snapEnd = findNearestFloorSnapNode(wpt.x, wpt.y, drawingCorridor.startSnapNodeId);
        const ex = snapEnd ? snapEnd.x : snapCoord(wpt.x);
        const ey = snapEnd ? snapEnd.y : snapCoord(wpt.y);
        setDrawingCorridor((prev) =>
          prev
            ? {
                ...prev,
                endX: ex,
                endY: ey,
                endSnapNodeId: snapEnd?.id,
                moved: prev.moved || distPx >= 8,
              }
            : null,
        );
        return;
      }
      if (draggingNode) {
        const distPx = Math.hypot(
          ev.clientX - draggingNode.startClientX,
          ev.clientY - draggingNode.startClientY,
        );
        const hasMoved = draggingNode.moved || distPx >= 3;
        if (!hasMoved) return;
        setDraggingNode((prev) =>
          prev
            ? {
                ...prev,
                x: snapCoord(wpt.x + prev.offsetX),
                y: snapCoord(wpt.y + prev.offsetY),
                moved: true,
              }
            : null,
        );
      } else if (draggingBuilding) {
        const rawDx = wpt.x - draggingBuilding.startWorldX;
        const rawDy = wpt.y - draggingBuilding.startWorldY;
        const dx = snapToGrid
          ? Math.round(rawDx / effStep) * effStep
          : Math.round(rawDx * 10) / 10;
        const dy = snapToGrid
          ? Math.round(rawDy / effStep) * effStep
          : Math.round(rawDy * 10) / 10;
        setDraggingBuilding((prev) => (prev ? { ...prev, dx, dy, moved: true } : null));
      } else if (resizingBuilding) {
        const nextW = Math.max(20, snapCoord(wpt.x - resizingBuilding.originX));
        const nextD = Math.max(16, snapCoord(wpt.y - resizingBuilding.originY));
        setResizingBuilding((prev) => (prev ? { ...prev, w: nextW, d: nextD, moved: true } : null));
      }
    };

    const handleWindowMouseUp = () => {
      if (drawingCorridor) {
        const dc = drawingCorridor;
        setDrawingCorridor(null);
        const segLen = Math.hypot(dc.endX - dc.startX, dc.endY - dc.startY);
        if (dc.moved && segLen >= 1.0 && onDrawCorridorSegment) {
          suppressClickUntilRef.current = nowMs() + 300;
          onDrawCorridorSegment(
            { x: dc.startX, y: dc.startY, snapNodeId: dc.startSnapNodeId },
            { x: dc.endX, y: dc.endY, snapNodeId: dc.endSnapNodeId },
          );
        } else if (!dc.moved && onCanvasClick) {
          suppressClickUntilRef.current = nowMs() + 260;
          onCanvasClick(dc.startX, dc.startY);
        }
        return;
      }
      if (draggingNode) {
        const dn = draggingNode;
        setDraggingNode(null);
        if (dn.moved && onNodeDragEnd) {
          suppressClickUntilRef.current = nowMs() + 260;
          onNodeDragEnd(dn.node, dn.x, dn.y);
        }
        return;
      }
      if (draggingBuilding) {
        const db = draggingBuilding;
        setDraggingBuilding(null);
        if (db.moved && onBuildingDragEnd && (db.dx !== 0 || db.dy !== 0)) {
          suppressClickUntilRef.current = nowMs() + 260;
          onBuildingDragEnd(
            db.buildingId,
            Math.round((db.originX + db.dx) * 10) / 10,
            Math.round((db.originY + db.dy) * 10) / 10,
            db.dx,
            db.dy,
          );
        }
        return;
      }
      if (resizingBuilding) {
        const rb = resizingBuilding;
        setResizingBuilding(null);
        if (rb.moved && onBuildingResizeEnd) {
          suppressClickUntilRef.current = nowMs() + 260;
          onBuildingResizeEnd(rb.buildingId, rb.w, rb.d);
        }
      }
    };

    const handleWindowTouchMove = (ev: TouchEvent) => {
      if (ev.touches.length !== 1) return;
      ev.preventDefault();
      const t = ev.touches[0];
      const wpt = clientToSvgPoint(t.clientX, t.clientY);
      if (!wpt) return;
      if (drawingCorridor) {
        const distPx = Math.hypot(
          t.clientX - drawingCorridor.startClientX,
          t.clientY - drawingCorridor.startClientY,
        );
        const snapEnd = findNearestFloorSnapNode(wpt.x, wpt.y, drawingCorridor.startSnapNodeId);
        const ex = snapEnd ? snapEnd.x : snapCoord(wpt.x);
        const ey = snapEnd ? snapEnd.y : snapCoord(wpt.y);
        setDrawingCorridor((prev) =>
          prev
            ? {
                ...prev,
                endX: ex,
                endY: ey,
                endSnapNodeId: snapEnd?.id,
                moved: prev.moved || distPx >= 10,
              }
            : null,
        );
        return;
      }
      if (draggingNode) {
        const distPx = Math.hypot(
          t.clientX - draggingNode.startClientX,
          t.clientY - draggingNode.startClientY,
        );
        const hasMoved = draggingNode.moved || distPx >= 4;
        if (!hasMoved) return;
        setDraggingNode((prev) =>
          prev
            ? {
                ...prev,
                x: snapCoord(wpt.x + prev.offsetX),
                y: snapCoord(wpt.y + prev.offsetY),
                moved: true,
              }
            : null,
        );
      } else if (draggingBuilding) {
        const rawDx = wpt.x - draggingBuilding.startWorldX;
        const rawDy = wpt.y - draggingBuilding.startWorldY;
        const dx = snapToGrid
          ? Math.round(rawDx / effStep) * effStep
          : Math.round(rawDx * 10) / 10;
        const dy = snapToGrid
          ? Math.round(rawDy / effStep) * effStep
          : Math.round(rawDy * 10) / 10;
        setDraggingBuilding((prev) => (prev ? { ...prev, dx, dy, moved: true } : null));
      } else if (resizingBuilding) {
        const nextW = Math.max(20, snapCoord(wpt.x - resizingBuilding.originX));
        const nextD = Math.max(16, snapCoord(wpt.y - resizingBuilding.originY));
        setResizingBuilding((prev) => (prev ? { ...prev, w: nextW, d: nextD, moved: true } : null));
      }
    };

    window.addEventListener('mousemove', handleWindowMouseMove);
    window.addEventListener('mouseup', handleWindowMouseUp);
    window.addEventListener('touchmove', handleWindowTouchMove, { passive: false });
    window.addEventListener('touchend', handleWindowMouseUp);
    window.addEventListener('touchcancel', handleWindowMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleWindowMouseMove);
      window.removeEventListener('mouseup', handleWindowMouseUp);
      window.removeEventListener('touchmove', handleWindowTouchMove);
      window.removeEventListener('touchend', handleWindowMouseUp);
      window.removeEventListener('touchcancel', handleWindowMouseUp);
    };
  });

  const connectSourceNode = connectFromNodeId
    ? nodeMap.get(connectFromNodeId) ?? null
    : null;
  const corridorChainNode = corridorChainNodeId
    ? nodeMap.get(corridorChainNodeId) ?? null
    : null;

  // Compute facing view-cone angle (degrees where 0° = North / -Y) for the Google-Maps-style "You Are Here" cone
  const activeRadarNodeId = walkerNodeId || startNodeId || null;
  const facingAngleDeg = useMemo(() => {
    if (typeof headingDeg === 'number' && Number.isFinite(headingDeg)) {
      return headingDeg;
    }
    if (activeRadarNodeId && routePath.length >= 2) {
      const idx = routePath.indexOf(activeRadarNodeId);
      const nextId =
        idx >= 0 && idx < routePath.length - 1
          ? routePath[idx + 1]
          : idx > 0
            ? routePath[idx - 1]
            : null;
      const curN = nodeMap.get(activeRadarNodeId);
      const nxtN = nextId ? nodeMap.get(nextId) : null;
      if (curN && nxtN && curN.level === nxtN.level) {
        const dx = nxtN.x - curN.x;
        const dy = nxtN.y - curN.y;
        if (Math.hypot(dx, dy) > 0.05) {
          return (Math.atan2(dx, -dy) * 180) / Math.PI;
        }
      }
    }
    return 0;
  }, [headingDeg, activeRadarNodeId, routePath, nodeMap]);

  return (
    <div
      className={`relative flex h-full w-full flex-col overflow-hidden rounded-2xl select-none ${
        dark
          ? 'bg-[#080E1F] text-white ring-1 ring-white/10 spatial-grid-dark'
          : 'bg-slate-50 text-slate-900 ring-1 ring-slate-200/90 spatial-grid-light'
      }`}
    >
      {/* Top Floor & Zoom Toolbar */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 z-10 ${
          dark
            ? 'border-white/10 bg-[#0B1228]/90'
            : 'border-slate-200/80 bg-white/90 backdrop-blur-md'
        }`}
      >
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {levels.map((lvl) => {
            const active = lvl === selectedLevel;
            return (
              <button
                key={lvl}
                type="button"
                onClick={() => onChangeLevel?.(lvl)}
                className={`min-h-[40px] sm:min-h-[32px] rounded-xl px-3 py-1.5 text-xs font-bold whitespace-nowrap transition ${
                  active
                    ? 'bg-gradient-to-r from-cyan-500 to-indigo-600 text-white shadow-sm'
                    : dark
                      ? 'text-slate-300 hover:bg-white/10'
                      : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {formatLevel(lvl)}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          {!isEditing && (
            <button
              type="button"
              onClick={() => setMobilePanUnlocked((v) => !v)}
              className={`sm:hidden min-h-[40px] rounded-xl px-3 py-1.5 text-xs font-bold whitespace-nowrap transition ${
                allowSingleTouchPan
                  ? 'bg-cyan-500 text-slate-950'
                  : dark
                    ? 'bg-white/10 text-slate-200'
                    : 'bg-slate-200/80 text-slate-700'
              }`}
              title="Toggle Map Pan vs Page Scroll on Mobile"
            >
              {allowSingleTouchPan ? '✋ Pan' : '📜 Scroll'}
            </button>
          )}
          {isEditing && cursorWorld && (
            <span className="hidden sm:inline mr-2 rounded-md bg-slate-900/80 px-2 py-0.5 font-mono text-[10px] text-cyan-300">
              x:{cursorWorld.x.toFixed(1)}, y:{cursorWorld.y.toFixed(1)}
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              const next = !autoFocusEnabled;
              setAutoFocusEnabled(next);
              const focusId = selectedNodeId || walkerNodeId || startNodeId || null;
              const fn = focusId ? nodeMap.get(focusId) : null;
              if (next && fn && fn.level === selectedLevel) {
                focusCameraOnWorldPoint(fn.x, fn.y, 1.5);
              }
            }}
            className={`flex h-10 sm:h-8 items-center justify-center gap-1 rounded-xl px-2 text-[11px] font-extrabold transition ${
              autoFocusEnabled
                ? 'bg-cyan-500 text-slate-950 shadow-sm'
                : dark
                  ? 'bg-white/[0.06] hover:bg-white/10 text-slate-300'
                  : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
            }`}
            title="Toggle Smooth Auto-Focus Camera Glide"
            aria-label="Toggle Auto-Focus Camera"
          >
            <Crosshair className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Focus</span>
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(3.4, +(z + 0.25).toFixed(2)))}
            className={`flex h-10 w-10 sm:h-8 sm:w-8 items-center justify-center rounded-xl transition ${
              dark ? 'bg-white/[0.06] hover:bg-white/10 text-slate-200' : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
            }`}
            title="Zoom in"
            aria-label="Zoom in"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.65, +(z - 0.25).toFixed(2)))}
            className={`flex h-10 w-10 sm:h-8 sm:w-8 items-center justify-center rounded-xl transition ${
              dark ? 'bg-white/[0.06] hover:bg-white/10 text-slate-200' : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
            }`}
            title="Zoom out"
            aria-label="Zoom out"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={resetView}
            className={`flex h-10 w-10 sm:h-8 sm:w-8 items-center justify-center rounded-xl transition ${
              dark ? 'bg-white/[0.06] hover:bg-white/10 text-slate-200' : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
            }`}
            title="Reset view"
            aria-label="Reset view"
          >
            <Maximize2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Interactive SVG Blueprint */}
      <div
        ref={canvasWrapRef}
        data-floorplan-canvas="true"
        style={{ touchAction: allowSingleTouchPan ? 'none' : 'pan-y' }}
        className={`relative flex-1 overflow-hidden select-none transition-shadow ${
          dropHover ? 'ring-4 ring-inset ring-cyan-400 bg-cyan-50/30' : ''
        } ${
          editorMode === 'add_node' || editorMode === 'draw_corridor' || activeStampLabel
            ? 'cursor-crosshair'
            : editorMode === 'connect'
              ? 'cursor-pointer'
              : 'cursor-grab active:cursor-grabbing'
        }`}
        onDragEnter={(e) => {
          const types = Array.from(e.dataTransfer?.types ?? []);
          const hasFiles = types.includes('Files');
          const hasStamp =
            Boolean(onDropStampAt) &&
            (types.includes('application/x-campus-stamp') || types.includes('text/plain') || types.length === 0);
          if (!hasStamp && !hasFiles) return;
          e.preventDefault();
          dragDepthRef.current += 1;
          setDropHover(true);
        }}
        onDragOver={(e) => {
          const types = Array.from(e.dataTransfer?.types ?? []);
          const hasFiles = types.includes('Files');
          if (!onDropStampAt && !hasFiles) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          if (!dropHover) setDropHover(true);
          const pt = clientToSvgPoint(e.clientX, e.clientY);
          if (pt) {
            if (!hasFiles && onDropStampAt) {
              setDropPreviewWorld({ x: snapCoord(pt.x), y: snapCoord(pt.y) });
            } else {
              setDropPreviewWorld(null);
            }
            if (hasFiles && onDropFilesOnNode) {
              let best: GNode | null = null;
              let bestD = unit * 4.5;
              for (const fn of floorNodes) {
                const d = Math.hypot(fn.x - pt.x, fn.y - pt.y);
                if (d <= bestD) {
                  bestD = d;
                  best = fn;
                }
              }
              const nextHoverId = best?.id ?? null;
              if (nextHoverId !== dropHoverNodeId) setDropHoverNodeId(nextHoverId);
            }
          }
        }}
        onDragLeave={() => {
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) {
            setDropHover(false);
            setDropHoverNodeId(null);
            setDropPreviewWorld(null);
          }
        }}
        onDrop={(e) => {
          dragDepthRef.current = 0;
          setDropHover(false);
          setDropPreviewWorld(null);
          const hoveredId = dropHoverNodeId;
          setDropHoverNodeId(null);
          const droppedFiles = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
          if (droppedFiles.length > 0 && (onDropFilesOnNode || onDropFilesOnCanvas)) {
            e.preventDefault();
            const pt = clientToSvgPoint(e.clientX, e.clientY);
            let targetNode = hoveredId ? floorNodes.find((n) => n.id === hoveredId) ?? null : null;
            if (!targetNode && pt && onDropFilesOnNode) {
              let bestD = unit * 4.5;
              for (const fn of floorNodes) {
                const d = Math.hypot(fn.x - pt.x, fn.y - pt.y);
                if (d <= bestD) {
                  bestD = d;
                  targetNode = fn;
                }
              }
            }
            if (targetNode && onDropFilesOnNode) {
              onDropFilesOnNode(targetNode, droppedFiles);
              return;
            }
            if (pt && onDropFilesOnCanvas) {
              onDropFilesOnCanvas(droppedFiles, snapCoord(pt.x), snapCoord(pt.y));
              return;
            }
          }
          if (!onDropStampAt) return;
          e.preventDefault();
          const kind =
            e.dataTransfer.getData('application/x-campus-stamp') ||
            e.dataTransfer.getData('text/plain');
          const pt = clientToSvgPoint(e.clientX, e.clientY);
          if (kind && pt) {
            onDropStampAt(kind, snapCoord(pt.x), snapCoord(pt.y));
          }
        }}
        onTouchStart={(e) => {
          if (draggingNode || draggingBuilding || resizingBuilding || drawingCorridor) return;
          if (e.touches.length === 1 && editorMode === 'draw_corridor') {
            const t = e.touches[0];
            beginCorridorDraw(t.clientX, t.clientY);
            return;
          }
          if (e.touches.length === 1) {
            const t = e.touches[0];
            touchRef.current = {
              startX: t.clientX,
              startY: t.clientY,
              initPan: { ...pan },
              moved: false,
            };
          } else if (e.touches.length === 2) {
            const t1 = e.touches[0];
            const t2 = e.touches[1];
            const dist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
            touchRef.current = {
              startX: (t1.clientX + t2.clientX) / 2,
              startY: (t1.clientY + t2.clientY) / 2,
              initPan: { ...pan },
              moved: true,
              initDist: dist,
              initZoom: zoom,
            };
          }
        }}
        onTouchMove={(e) => {
          if (draggingNode || draggingBuilding || resizingBuilding || drawingCorridor) return;
          if (!touchRef.current) return;
          if (e.touches.length === 1 && touchRef.current.initDist === undefined) {
            const t = e.touches[0];
            const dx = t.clientX - touchRef.current.startX;
            const dy = t.clientY - touchRef.current.startY;
            if (Math.hypot(dx, dy) > 6) {
              touchRef.current.moved = true;
            }
            if (!allowSingleTouchPan) return;
            setPan({
              x: touchRef.current.initPan.x + dx,
              y: touchRef.current.initPan.y + dy,
            });
          } else if (e.touches.length === 2 && touchRef.current.initDist && touchRef.current.initZoom) {
            const t1 = e.touches[0];
            const t2 = e.touches[1];
            const dist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
            const scale = dist / touchRef.current.initDist;
            const nextZoom = Math.max(0.6, Math.min(4.0, touchRef.current.initZoom * scale));
            setZoom(nextZoom);
          }
        }}
        onTouchEnd={(e) => {
          if (drawingCorridor) return;
          if (draggingNode) {
            const dn = draggingNode;
            setDraggingNode(null);
            if (dn.moved && onNodeDragEnd) {
              suppressClickUntilRef.current = nowMs() + 260;
              onNodeDragEnd(dn.node, dn.x, dn.y);
            }
            touchRef.current = null;
            return;
          }
          if (draggingBuilding) {
            const db = draggingBuilding;
            setDraggingBuilding(null);
            if (db.moved && onBuildingDragEnd && (db.dx !== 0 || db.dy !== 0)) {
              suppressClickUntilRef.current = nowMs() + 260;
              onBuildingDragEnd(
                db.buildingId,
                Math.round((db.originX + db.dx) * 10) / 10,
                Math.round((db.originY + db.dy) * 10) / 10,
                db.dx,
                db.dy,
              );
            }
            touchRef.current = null;
            return;
          }
          if (resizingBuilding) {
            const rb = resizingBuilding;
            setResizingBuilding(null);
            if (rb.moved && onBuildingResizeEnd) {
              suppressClickUntilRef.current = nowMs() + 260;
              onBuildingResizeEnd(rb.buildingId, rb.w, rb.d);
            }
            touchRef.current = null;
            return;
          }
          const wasMoved = touchRef.current?.moved ?? true;
          touchRef.current = null;
          if (!wasMoved && (editorMode === 'add_node' || activeStampLabel) && onCanvasClick) {
            const t = e.changedTouches[0];
            if (t) {
              const pt = clientToSvgPoint(t.clientX, t.clientY);
              if (pt) onCanvasClick(snapCoord(pt.x), snapCoord(pt.y));
            }
          }
        }}
        onMouseDown={(e) => {
          if (draggingNode || draggingBuilding || resizingBuilding || drawingCorridor) return;
          if (editorMode === 'draw_corridor') {
            e.preventDefault();
            beginCorridorDraw(e.clientX, e.clientY);
            return;
          }
          setDraggingPan({
            startX: e.clientX - pan.x,
            startY: e.clientY - pan.y,
            moved: false,
          });
        }}
        onMouseMove={(e) => {
          if (isEditing) {
            const wpt = clientToSvgPoint(e.clientX, e.clientY);
            if (wpt) setCursorWorld(wpt);
          }

          if (draggingNode || draggingBuilding || resizingBuilding || drawingCorridor) return;

          if (draggingPan) {
            const nx = e.clientX - draggingPan.startX;
            const ny = e.clientY - draggingPan.startY;
            const dist = Math.hypot(nx - pan.x, ny - pan.y);
            if (dist > 3) {
              setPan({ x: nx, y: ny });
              if (!draggingPan.moved) {
                setDraggingPan({ ...draggingPan, moved: true });
              }
            }
          }
        }}
        onMouseUp={(e) => {
          if (drawingCorridor) return;
          if (draggingNode) {
            const dn = draggingNode;
            setDraggingNode(null);
            if (dn.moved && onNodeDragEnd) {
              suppressClickUntilRef.current = nowMs() + 260;
              onNodeDragEnd(dn.node, dn.x, dn.y);
            }
            return;
          }
          if (draggingBuilding) {
            const db = draggingBuilding;
            setDraggingBuilding(null);
            if (db.moved && onBuildingDragEnd && (db.dx !== 0 || db.dy !== 0)) {
              suppressClickUntilRef.current = nowMs() + 260;
              onBuildingDragEnd(
                db.buildingId,
                Math.round((db.originX + db.dx) * 10) / 10,
                Math.round((db.originY + db.dy) * 10) / 10,
                db.dx,
                db.dy,
              );
            }
            return;
          }
          if (resizingBuilding) {
            const rb = resizingBuilding;
            setResizingBuilding(null);
            if (rb.moved && onBuildingResizeEnd) {
              suppressClickUntilRef.current = nowMs() + 260;
              onBuildingResizeEnd(rb.buildingId, rb.w, rb.d);
            }
            return;
          }
          const wasMoved = draggingPan?.moved ?? false;
          setDraggingPan(null);
          if (wasMoved) {
            suppressClickUntilRef.current = nowMs() + 180;
          }
          if (!wasMoved && (editorMode === 'add_node' || activeStampLabel) && onCanvasClick) {
            const pt = clientToSvgPoint(e.clientX, e.clientY);
            if (pt) onCanvasClick(snapCoord(pt.x), snapCoord(pt.y));
          }
        }}
        onMouseLeave={() => {
          if (draggingNode || draggingBuilding || resizingBuilding || drawingCorridor) return;
          setDraggingPan(null);
        }}
      >
        {/* Live Floating Status Pill for Active Touch Drag / Resize / Pathway / Stamp Mode */}
        {(draggingNode ||
          draggingBuilding ||
          resizingBuilding ||
          drawingCorridor ||
          editorMode === 'draw_corridor' ||
          activeStampLabel) && (
          <div className="pointer-events-none absolute top-2.5 left-1/2 -translate-x-1/2 z-20 rounded-full bg-slate-950/90 px-3.5 py-1.5 text-[11px] font-extrabold text-cyan-300 ring-1 ring-cyan-400/45 shadow-xl whitespace-nowrap">
            {drawingCorridor
              ? `🛤️ Corridor Pathway: ${Math.hypot(drawingCorridor.endX - drawingCorridor.startX, drawingCorridor.endY - drawingCorridor.startY).toFixed(1)}m — release to place`
              : draggingNode
                ? `✋ Moving ${draggingNode.node.name} → (${draggingNode.x}m, ${draggingNode.y}m)`
                : draggingBuilding
                  ? `🏢 Moving Building (${draggingBuilding.dx >= 0 ? '+' : ''}${draggingBuilding.dx}m, ${draggingBuilding.dy >= 0 ? '+' : ''}${draggingBuilding.dy}m)`
                  : resizingBuilding
                    ? `↘ Resizing Building: ${Math.round(resizingBuilding.w)}m × ${Math.round(resizingBuilding.d)}m`
                    : editorMode === 'draw_corridor'
                      ? corridorChainNode
                        ? `🛤️ Continuing Pathway from ${corridorChainNode.name} — tap next corner or drag`
                        : '🛤️ Corridor Pathway: Drag across map to draw a hallway (or tap points)'
                      : `👆 Tap anywhere on map to place: ${activeStampLabel}`}
          </div>
        )}
        <svg
          ref={svgRef}
          viewBox={`${bounds.x} ${bounds.y} ${bounds.w} ${bounds.h}`}
          onDragStart={(e) => e.preventDefault()}
          className="h-full w-full will-change-transform select-none"
          style={{
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
            transformOrigin: 'center center',
            transition:
              draggingPan || draggingNode || draggingBuilding || resizingBuilding || dropHover
                ? 'none'
                : 'transform 420ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        >
          <defs>
            {/* Google-Maps-Style Facing View Cone Gradient */}
            <radialGradient id="viewConeGrad" cx="50%" cy="100%" r="100%">
              <stop offset="0%" stopColor="#0ea5e9" stopOpacity="0.52" />
              <stop offset="65%" stopColor="#38bdf8" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
            </radialGradient>
            {/* Electric Neon Photon Route Gradient */}
            <linearGradient id="photonRouteGrad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#06b6d4" />
              <stop offset="50%" stopColor="#3b82f6" />
              <stop offset="100%" stopColor="#10b981" />
            </linearGradient>
            {/* Admin Studio Coverage Heatmap Radial Glows */}
            <radialGradient id="covGoodGrad" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#10b981" stopOpacity="0.34" />
              <stop offset="100%" stopColor="#10b981" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="covLowGrad" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.34" />
              <stop offset="100%" stopColor="#f59e0b" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="covNoneGrad" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#f43f5e" stopOpacity="0.34" />
              <stop offset="100%" stopColor="#f43f5e" stopOpacity="0" />
            </radialGradient>
          </defs>

          {/* Precision Architectural Meter Grid Overlay (Editor Tool) */}
          {showGridOverlay &&
            (() => {
              const majorStep = 10;
              const startX = Math.floor(bounds.x / majorStep) * majorStep;
              const endX = Math.ceil((bounds.x + bounds.w) / majorStep) * majorStep;
              const startY = Math.floor(bounds.y / majorStep) * majorStep;
              const endY = Math.ceil((bounds.y + bounds.h) / majorStep) * majorStep;
              const vLines: number[] = [];
              const hLines: number[] = [];
              for (let gx = startX; gx <= endX; gx += majorStep) vLines.push(gx);
              for (let gy = startY; gy <= endY; gy += majorStep) hLines.push(gy);
              return (
                <g pointerEvents="none">
                  {vLines.map((gx) => (
                    <g key={`gx-${gx}`}>
                      <line
                        x1={gx}
                        y1={bounds.y}
                        x2={gx}
                        y2={bounds.y + bounds.h}
                        stroke={dark ? '#38bdf8' : '#6366f1'}
                        strokeOpacity={gx % 20 === 0 ? 0.22 : 0.11}
                        strokeWidth={unit * 0.15}
                        strokeDasharray={gx % 20 === 0 ? undefined : `${unit * 0.6} ${unit * 0.6}`}
                      />
                      <text
                        x={gx + unit * 0.35}
                        y={bounds.y + unit * 1.6}
                        fill={dark ? '#7dd3fc' : '#64748b'}
                        fillOpacity={0.75}
                        fontSize={unit * 1.05}
                        fontWeight={700}
                      >
                        {gx}m
                      </text>
                    </g>
                  ))}
                  {hLines.map((gy) => (
                    <g key={`gy-${gy}`}>
                      <line
                        x1={bounds.x}
                        y1={gy}
                        x2={bounds.x + bounds.w}
                        y2={gy}
                        stroke={dark ? '#38bdf8' : '#6366f1'}
                        strokeOpacity={gy % 20 === 0 ? 0.22 : 0.11}
                        strokeWidth={unit * 0.15}
                        strokeDasharray={gy % 20 === 0 ? undefined : `${unit * 0.6} ${unit * 0.6}`}
                      />
                      <text
                        x={bounds.x + unit * 0.45}
                        y={gy - unit * 0.35}
                        fill={dark ? '#7dd3fc' : '#64748b'}
                        fillOpacity={0.75}
                        fontSize={unit * 1.05}
                        fontWeight={700}
                      >
                        {gy}m
                      </text>
                    </g>
                  ))}
                </g>
              );
            })()}

          {/* Building Footprints (Draggable & Resizable in Edit Mode + Calibrated Floorplan Blueprint Image) */}
          {floorBuildings.map((b) => {
            const fl = b.floors.find((f) => f.level === selectedLevel);
            const bpTransform = fl?.blueprint_transform ?? null;
            const bpLocked = Boolean(bpTransform?.locked);
            const isDraggingThisBldg = draggingBuilding?.buildingId === b.id;
            const isResizingThisBldg = resizingBuilding?.buildingId === b.id;
            const bNodes = floorNodes.filter(
              (n) => !n.building_id || n.building_id === b.id || floorBuildings.length === 1,
            );
            let bx0 = b.x + (isDraggingThisBldg ? draggingBuilding.dx : 0);
            let by0 = b.y + (isDraggingThisBldg ? draggingBuilding.dy : 0);
            let bx1 = bx0 + (isResizingThisBldg ? resizingBuilding.w : b.w);
            let by1 = by0 + (isResizingThisBldg ? resizingBuilding.d : b.d);
            // CRITICAL FIX: Never auto-inflate building bounds from node coordinates when editing or when a floorplan blueprint is uploaded,
            // otherwise placing/moving pins shifts and stretches the blueprint underneath already-mapped rooms!
            if (!isEditing && !fl?.blueprint_url && !isResizingThisBldg && !isDraggingThisBldg) {
              for (const nd of bNodes) {
                bx0 = Math.min(bx0, nd.x - unit * 6.5);
                by0 = Math.min(by0, nd.y - unit * 5.5);
                bx1 = Math.max(bx1, nd.x + unit * 6.5);
                by1 = Math.max(by1, nd.y + unit * 5.5);
              }
            }
            const bw = Math.max(20, bx1 - bx0);
            const bd = Math.max(16, by1 - by0);
            const canEditBuilding =
              editorMode === 'select' &&
              !bpLocked &&
              (Boolean(onBuildingDragEnd) || Boolean(onBuildingResizeEnd));
            const bpScale = bpTransform?.scale ?? 1;
            const bpOffX = bpTransform?.offsetX ?? 0;
            const bpOffY = bpTransform?.offsetY ?? 0;
            const bpRot = bpTransform?.rotationDeg ?? 0;
            const bpOpacity = bpTransform?.opacity ?? (dark ? 0.58 : 0.82);
            const bpFit =
              bpTransform?.fitMode === 'stretch'
                ? 'none'
                : bpTransform?.fitMode === 'cover'
                  ? 'xMidYMid slice'
                  : 'xMidYMid meet';
            const imgW = bw * bpScale;
            const imgH = bd * bpScale;
            const imgX = bx0 + (bw - imgW) / 2 + bpOffX;
            const imgY = by0 + (bd - imgH) / 2 + bpOffY;
            const imgCx = imgX + imgW / 2;
            const imgCy = imgY + imgH / 2;
            return (
              <g key={b.id}>
                {/* Subtle Architectural Floorplate Drop-Shadow */}
                <rect
                  x={bx0 + unit * 0.45}
                  y={by0 + unit * 0.55}
                  width={bw}
                  height={bd}
                  rx={unit * 1.35}
                  fill={dark ? '#020617' : '#cbd5e1'}
                  opacity={dark ? 0.55 : 0.4}
                />
                <rect
                  x={bx0}
                  y={by0}
                  width={bw}
                  height={bd}
                  rx={unit * 1.25}
                  fill={dark ? '#0f172a' : '#ffffff'}
                  stroke={
                    isDraggingThisBldg || isResizingThisBldg
                      ? '#06b6d4'
                      : dark
                        ? '#38bdf8'
                        : '#94a3b8'
                  }
                  strokeOpacity={isDraggingThisBldg || isResizingThisBldg ? 1 : dark ? 0.48 : 0.72}
                  strokeWidth={isDraggingThisBldg || isResizingThisBldg ? unit * 0.65 : unit * 0.4}
                />
                {/* Inner Architectural Wall Frame */}
                <rect
                  x={bx0 + unit * 0.6}
                  y={by0 + unit * 0.6}
                  width={Math.max(0, bw - unit * 1.2)}
                  height={Math.max(0, bd - unit * 1.2)}
                  rx={unit * 0.9}
                  fill="none"
                  stroke={dark ? '#1e293b' : '#e2e8f0'}
                  strokeWidth={unit * 0.18}
                />
                {fl?.blueprint_url && (
                  <image
                    href={mediaUrl(fl.blueprint_url)}
                    x={imgX}
                    y={imgY}
                    width={imgW}
                    height={imgH}
                    transform={bpRot ? `rotate(${bpRot} ${imgCx} ${imgCy})` : undefined}
                    preserveAspectRatio={bpFit}
                    opacity={bpOpacity}
                    pointerEvents="none"
                  />
                )}
                {/* Building Title Bar (Grab to Drag Entire Building on Touch or Mouse!) */}
                {canEditBuilding && onBuildingDragEnd ? (
                  <g
                    style={{ cursor: 'move' }}
                    onMouseDown={(ev) => {
                      ev.stopPropagation();
                      const wpt = clientToSvgPoint(ev.clientX, ev.clientY);
                      if (!wpt) return;
                      setDraggingBuilding({
                        buildingId: b.id,
                        originX: b.x,
                        originY: b.y,
                        startWorldX: wpt.x,
                        startWorldY: wpt.y,
                        dx: 0,
                        dy: 0,
                        moved: false,
                      });
                    }}
                    onTouchStart={(ev) => {
                      if (ev.touches.length !== 1) return;
                      ev.stopPropagation();
                      const wpt = clientToSvgPoint(ev.touches[0].clientX, ev.touches[0].clientY);
                      if (!wpt) return;
                      setDraggingBuilding({
                        buildingId: b.id,
                        originX: b.x,
                        originY: b.y,
                        startWorldX: wpt.x,
                        startWorldY: wpt.y,
                        dx: 0,
                        dy: 0,
                        moved: false,
                      });
                    }}
                  >
                    <rect
                      x={bx0}
                      y={by0 - unit * 3.3}
                      width={Math.max(
                        unit * 22,
                        (`✋ ${b.name}${fl ? ` · ${fl.name}` : ''} (${Math.round(bw)}×${Math.round(bd)}m)`.length *
                          unit *
                          0.82) +
                          unit * 2.4,
                      )}
                      height={unit * 2.9}
                      rx={unit * 0.85}
                      fill={isDraggingThisBldg ? '#0891b2' : '#0f172a'}
                      fillOpacity={0.9}
                    />
                    <text
                      x={bx0 + unit * 1.0}
                      y={by0 - unit * 1.4}
                      fill="#e0f2fe"
                      fontSize={unit * 1.45}
                      fontWeight={800}
                      pointerEvents="none"
                    >
                      ✋ {b.name} {fl ? `· ${fl.name}` : ''} ({Math.round(bw)}×{Math.round(bd)}m)
                    </text>
                  </g>
                ) : (
                  <text
                    x={bx0 + unit * 0.6}
                    y={by0 - unit * 0.9}
                    fill={dark ? '#93c5fd' : '#475569'}
                    fontSize={unit * 1.55}
                    fontWeight={800}
                  >
                    {b.name} {fl ? `· ${fl.name}` : ''}
                  </text>
                )}

                {/* Bottom-Right Touch Resize Knob (Stretch/Shrink Building Width & Depth with 1 Finger!) */}
                {canEditBuilding && onBuildingResizeEnd && (
                  <g
                    transform={`translate(${bx0 + bw}, ${by0 + bd})`}
                    style={{ cursor: 'nwse-resize' }}
                    onMouseDown={(ev) => {
                      ev.stopPropagation();
                      setResizingBuilding({
                        buildingId: b.id,
                        originX: b.x,
                        originY: b.y,
                        w: bw,
                        d: bd,
                        moved: false,
                      });
                    }}
                    onTouchStart={(ev) => {
                      if (ev.touches.length !== 1) return;
                      ev.stopPropagation();
                      setResizingBuilding({
                        buildingId: b.id,
                        originX: b.x,
                        originY: b.y,
                        w: bw,
                        d: bd,
                        moved: false,
                      });
                    }}
                  >
                    {/* Generous invisible touch target for phones */}
                    <circle r={unit * 3.8} fill="transparent" />
                    <circle
                      r={unit * 1.75}
                      fill={isResizingThisBldg ? '#06b6d4' : '#4f46e5'}
                      stroke="#ffffff"
                      strokeWidth={unit * 0.35}
                    />
                    <text
                      textAnchor="middle"
                      dy={unit * 0.55}
                      fill="#ffffff"
                      fontSize={unit * 1.7}
                      fontWeight={900}
                      pointerEvents="none"
                    >
                      ↘
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Architectural Wide Hallway Corridor Strips (hidden when a real blueprint image is uploaded so the drawing stays 100% legible!) */}
          {!hasFloorBlueprint &&
            floorEdges.map((e) => {
            if (e.closed) return null;
            const sRaw = nodeMap.get(e.source);
            const tRaw = nodeMap.get(e.target);
            if (!sRaw || !tRaw) return null;
            const sp = getNodeDrawPos(sRaw);
            const tp = getNodeDrawPos(tRaw);
            const isWalkPath = e.kind === 'walk' || e.kind === 'outdoor' || !sRaw.is_place || !tRaw.is_place;
            return (
              <g key={`cor-${e.id}`} pointerEvents="none">
                {/* Outer Corridor Wall Border */}
                <line
                  x1={sp.x}
                  y1={sp.y}
                  x2={tp.x}
                  y2={tp.y}
                  stroke={dark ? '#334155' : '#cbd5e1'}
                  strokeWidth={isWalkPath ? unit * 3.7 : unit * 2.9}
                  strokeLinecap="round"
                />
                {/* Inner Walkable Pathway Floor */}
                <line
                  x1={sp.x}
                  y1={sp.y}
                  x2={tp.x}
                  y2={tp.y}
                  stroke={
                    e.kind === 'outdoor'
                      ? dark
                        ? '#134e4a'
                        : '#dcfce7'
                      : dark
                        ? '#1e293b'
                        : '#f1f5f9'
                  }
                  strokeWidth={isWalkPath ? unit * 2.95 : unit * 2.3}
                  strokeLinecap="round"
                />
                {/* Crisp Dashed Pathway Centerline */}
                {isWalkPath && (
                  <line
                    x1={sp.x}
                    y1={sp.y}
                    x2={tp.x}
                    y2={tp.y}
                    stroke={dark ? '#475569' : '#94a3b8'}
                    strokeOpacity={dark ? 0.55 : 0.45}
                    strokeWidth={unit * 0.22}
                    strokeDasharray={`${unit * 0.9} ${unit * 0.9}`}
                    strokeLinecap="round"
                  />
                )}
              </g>
            );
          })}

          {/* Color-Coded Architectural Room Zone Blocks & Walls (only drawn when no real blueprint image is present!) */}
          {!hasFloorBlueprint &&
            floorNodes.map((n) => {
            if (!n.is_place) return null;
            const { x: drawX, y: drawY } = getNodeDrawPos(n);
            const zone = getRoomZoneTheme(n, dark);
            const kLow = n.kind.toLowerCase();
            const isLarge =
              kLow.includes('lobby') ||
              kLow.includes('entrance') ||
              kLow.includes('ward') ||
              kLow.includes('cafe') ||
              kLow.includes('mess');
            const rw = isLarge ? unit * 6.8 : unit * 5.2;
            const rh = isLarge ? unit * 4.6 : unit * 3.8;
            const isHighlighted =
              n.id === startNodeId ||
              n.id === endNodeId ||
              n.id === selectedNodeId ||
              routeNodeSet.has(n.id);
            const canDragZone = editorMode === 'select' && Boolean(onNodeDragEnd);

            return (
              <g
                key={`zone-${n.id}`}
                transform={`translate(${drawX}, ${drawY})`}
                pointerEvents={canDragZone ? 'auto' : 'none'}
                style={canDragZone ? { cursor: 'move' } : undefined}
                onMouseDown={
                  canDragZone
                    ? (ev) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        beginNodeDrag(n, ev.clientX, ev.clientY);
                      }
                    : undefined
                }
                onTouchStart={
                  canDragZone
                    ? (ev) => {
                        if (ev.touches.length !== 1) return;
                        ev.stopPropagation();
                        beginNodeDrag(n, ev.touches[0].clientX, ev.touches[0].clientY);
                      }
                    : undefined
                }
                onClick={
                  canDragZone
                    ? (ev) => {
                        ev.stopPropagation();
                        if (nowMs() < suppressClickUntilRef.current) return;
                        onSelectNode?.(n);
                      }
                    : undefined
                }
              >
                {/* 2.5D Extruded Room Wall Base Shadow */}
                <rect
                  x={-rw / 2 + unit * 0.28}
                  y={-rh / 2 + unit * 0.38}
                  width={rw}
                  height={rh}
                  rx={unit * 0.72}
                  fill={dark ? '#020617' : '#cbd5e1'}
                  opacity={dark ? 0.65 : 0.45}
                />
                <rect
                  x={-rw / 2}
                  y={-rh / 2}
                  width={rw}
                  height={rh}
                  rx={unit * 0.72}
                  fill={zone.fill}
                  stroke={zone.stroke}
                  strokeOpacity={isHighlighted ? 0.96 : 0.52}
                  strokeWidth={isHighlighted ? unit * 0.34 : unit * 0.22}
                />
                {/* Inner Frosted Architectural Bevel Rim */}
                <rect
                  x={-rw / 2 + unit * 0.2}
                  y={-rh / 2 + unit * 0.2}
                  width={rw - unit * 0.4}
                  height={rh - unit * 0.4}
                  rx={unit * 0.54}
                  fill="none"
                  stroke={dark ? '#ffffff' : '#ffffff'}
                  strokeOpacity={dark ? 0.08 : 0.55}
                  strokeWidth={unit * 0.12}
                />
                {/* Top Zone Accent Bar */}
                <rect
                  x={-rw / 2 + unit * 0.6}
                  y={-rh / 2}
                  width={rw - unit * 1.2}
                  height={unit * 0.32}
                  rx={unit * 0.16}
                  fill={zone.stroke}
                  opacity={0.78}
                />
                {/* Architectural CAD Doorway Swing Arc on Bottom Threshold */}
                <path
                  d={`M ${-unit * 0.75} ${rh / 2} L ${-unit * 0.75} ${rh / 2 - unit * 0.95} A ${unit * 0.95} ${unit * 0.95} 0 0 1 ${unit * 0.2} ${rh / 2}`}
                  fill="none"
                  stroke={zone.stroke}
                  strokeOpacity={0.55}
                  strokeWidth={unit * 0.14}
                  strokeDasharray={`${unit * 0.22} ${unit * 0.16}`}
                />
              </g>
            );
          })}

          {/* Admin Coverage Heatmap Glow Overlay (Only when coverageByNode is active) */}
          {coverageByNode &&
            floorNodes.map((n) => {
              const cov = coverageByNode[n.id] ?? 'none';
              const drawX = draggingNode && draggingNode.node.id === n.id ? draggingNode.x : n.x;
              const drawY = draggingNode && draggingNode.node.id === n.id ? draggingNode.y : n.y;
              const gradId =
                cov === 'good'
                  ? 'url(#covGoodGrad)'
                  : cov === 'low'
                    ? 'url(#covLowGrad)'
                    : 'url(#covNoneGrad)';
              return (
                <circle
                  key={`heat-${n.id}`}
                  cx={drawX}
                  cy={drawY}
                  r={unit * 4.8}
                  fill={gradId}
                  pointerEvents="none"
                />
              );
            })}

          {/* Corridor & Transition Edges */}
          {floorEdges.map((e) => {
            const sRaw = nodeMap.get(e.source);
            const tRaw = nodeMap.get(e.target);
            if (!sRaw || !tRaw) return null;
            const sp = getNodeDrawPos(sRaw);
            const tp = getNodeDrawPos(tRaw);
            const sx = sp.x;
            const sy = sp.y;
            const tx = tp.x;
            const ty = tp.y;
            const isSelectedEdge = selectedEdgeId === e.id;
            const mx = (sx + tx) / 2;
            const my = (sy + ty) / 2;

            return (
              <g
                key={e.id}
                onClick={(ev) => {
                  if (onSelectEdge) {
                    ev.stopPropagation();
                    if (nowMs() < suppressClickUntilRef.current) return;
                    onSelectEdge(e);
                  }
                }}
                style={{ cursor: onSelectEdge ? 'pointer' : 'default' }}
              >
                {onSelectEdge && (
                  <line
                    x1={sx}
                    y1={sy}
                    x2={tx}
                    y2={ty}
                    stroke="transparent"
                    strokeWidth={unit * 2.5}
                  />
                )}
                <line
                  x1={sx}
                  y1={sy}
                  x2={tx}
                  y2={ty}
                  stroke={
                    e.closed
                      ? '#ef4444'
                      : isSelectedEdge
                        ? '#f59e0b'
                        : dark
                          ? '#475569'
                          : '#94a3b8'
                  }
                  strokeWidth={e.closed || isSelectedEdge ? unit * 0.75 : unit * 0.45}
                  strokeDasharray={
                    e.closed
                      ? `${unit * 1.1} ${unit * 0.8}`
                      : e.kind === 'outdoor'
                        ? `${unit * 0.9} ${unit * 0.6}`
                        : undefined
                  }
                  strokeLinecap="round"
                />
                {(showEdgeDistances || isSelectedEdge) && !e.closed && (
                  <g transform={`translate(${mx}, ${my})`} pointerEvents="none">
                    <rect
                      x={-unit * 2.4}
                      y={-unit * 0.85}
                      width={unit * 4.8}
                      height={unit * 1.65}
                      rx={unit * 0.5}
                      fill={isSelectedEdge ? '#f59e0b' : dark ? 'rgba(15,23,42,0.88)' : 'rgba(255,255,255,0.92)'}
                      stroke={isSelectedEdge ? '#ffffff' : '#cbd5e1'}
                      strokeWidth={unit * 0.14}
                    />
                    <text
                      textAnchor="middle"
                      dy={unit * 0.35}
                      fill={isSelectedEdge ? '#0f172a' : dark ? '#e2e8f0' : '#334155'}
                      fontSize={unit * 0.96}
                      fontWeight={800}
                    >
                      {Math.round(e.distance * 10) / 10}m
                    </text>
                  </g>
                )}
                {e.closed && (
                  <g transform={`translate(${mx}, ${my})`}>
                    <circle r={unit * 1.15} fill="#ef4444" />
                    <text
                      textAnchor="middle"
                      dy={unit * 0.42}
                      fill="#ffffff"
                      fontSize={unit * 1.2}
                      fontWeight={800}
                    >
                      ×
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* 2-Point Scale Calibration Ruler Line */}
          {calibrationPair &&
            (() => {
              const ca = nodeMap.get(calibrationPair[0]);
              const cb = nodeMap.get(calibrationPair[1]);
              if (!ca || !cb || ca.level !== selectedLevel || cb.level !== selectedLevel) {
                return null;
              }
              return (
                <g pointerEvents="none">
                  <line
                    x1={ca.x}
                    y1={ca.y}
                    x2={cb.x}
                    y2={cb.y}
                    stroke="#06b6d4"
                    strokeWidth={unit * 0.72}
                    strokeDasharray={`${unit * 1.2} ${unit * 0.7}`}
                  />
                  <circle cx={ca.x} cy={ca.y} r={unit * 1.9} fill="none" stroke="#06b6d4" strokeWidth={unit * 0.35} />
                  <circle cx={cb.x} cy={cb.y} r={unit * 1.9} fill="none" stroke="#06b6d4" strokeWidth={unit * 0.35} />
                </g>
              );
            })()}

          {/* Live Rubber-Band Corridor Pathway Preview (Drag-to-Draw OR Tap-to-Chain!) */}
          {(drawingCorridor && drawingCorridor.moved) ||
          (editorMode === 'draw_corridor' &&
            corridorChainNode &&
            corridorChainNode.level === selectedLevel &&
            cursorWorld)
            ? (() => {
                const x1 = drawingCorridor ? drawingCorridor.startX : corridorChainNode!.x;
                const y1 = drawingCorridor ? drawingCorridor.startY : corridorChainNode!.y;
                const x2 = drawingCorridor
                  ? drawingCorridor.endX
                  : snapCoord(cursorWorld!.x);
                const y2 = drawingCorridor
                  ? drawingCorridor.endY
                  : snapCoord(cursorWorld!.y);
                const distM = Math.hypot(x2 - x1, y2 - y1);
                const mx = (x1 + x2) / 2;
                const my = (y1 + y2) / 2;
                return (
                  <g pointerEvents="none">
                    {/* Hallway Outer Wall Glow */}
                    <line
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke="#06b6d4"
                      strokeOpacity={0.35}
                      strokeWidth={unit * 3.8}
                      strokeLinecap="round"
                    />
                    {/* Hallway Inner Pathway Fill */}
                    <line
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke={dark ? '#083344' : '#cffafe'}
                      strokeOpacity={0.92}
                      strokeWidth={unit * 2.8}
                      strokeLinecap="round"
                    />
                    {/* Dashed Centerline */}
                    <line
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke="#0891b2"
                      strokeWidth={unit * 0.45}
                      strokeDasharray={`${unit * 1.1} ${unit * 0.8}`}
                      strokeLinecap="round"
                    />
                    {/* Start & End Pathway Joint Handles */}
                    <circle cx={x1} cy={y1} r={unit * 0.9} fill="#06b6d4" stroke="#ffffff" strokeWidth={unit * 0.25} />
                    <circle
                      cx={x2}
                      cy={y2}
                      r={drawingCorridor?.endSnapNodeId ? unit * 1.55 : unit * 0.9}
                      fill={drawingCorridor?.endSnapNodeId ? '#10b981' : '#06b6d4'}
                      stroke="#ffffff"
                      strokeWidth={unit * 0.28}
                    />
                    {distM >= 0.5 && (
                      <g transform={`translate(${mx}, ${my - unit * 2.3})`}>
                        <rect
                          x={-unit * 4.4}
                          y={-unit * 1.0}
                          width={unit * 8.8}
                          height={unit * 1.9}
                          rx={unit * 0.65}
                          fill="#0f172a"
                          stroke="#22d3ee"
                          strokeWidth={unit * 0.16}
                        />
                        <text
                          y={unit * 0.34}
                          textAnchor="middle"
                          fill="#67e8f9"
                          fontSize={unit * 1.04}
                          fontWeight={800}
                        >
                          {distM.toFixed(1)}m path
                        </text>
                      </g>
                    )}
                  </g>
                );
              })()
            : null}

          {/* Live Rubber-Band Line in Connect Mode */}
          {editorMode === 'connect' &&
            connectSourceNode &&
            connectSourceNode.level === selectedLevel &&
            cursorWorld && (
              <line
                x1={connectSourceNode.x}
                y1={connectSourceNode.y}
                x2={cursorWorld.x}
                y2={cursorWorld.y}
                stroke="#f59e0b"
                strokeWidth={unit * 0.65}
                strokeDasharray={`${unit * 1.1} ${unit * 0.7}`}
                pointerEvents="none"
              />
            )}

          {/* Active Route Segments + Multi-Layer Photon Tube + Animated Directional Flow Chevrons */}
          {floorRouteSegments.map((seg, idx) => {
            const dx = seg.x2 - seg.x1;
            const dy = seg.y2 - seg.y1;
            const len = Math.hypot(dx, dy);
            const angDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
            const chevronFracs =
              len > unit * 14 ? [0.28, 0.55, 0.82] : len > unit * 3.5 ? [0.5] : [];
            return (
              <g key={idx} pointerEvents="none">
                {/* Wide Outer Ambient Glow */}
                <line
                  x1={seg.x1}
                  y1={seg.y1}
                  x2={seg.x2}
                  y2={seg.y2}
                  stroke="#22d3ee"
                  strokeOpacity={dark ? 0.24 : 0.2}
                  strokeWidth={unit * 2.85}
                  strokeLinecap="round"
                />
                {/* Solid Electric Gradient Core Tube */}
                <line
                  x1={seg.x1}
                  y1={seg.y1}
                  x2={seg.x2}
                  y2={seg.y2}
                  stroke="url(#photonRouteGrad)"
                  strokeWidth={unit * 1.05}
                  strokeLinecap="round"
                />
                {/* Flowing White-Cyan Photon Stream Overlay */}
                <line
                  x1={seg.x1}
                  y1={seg.y1}
                  x2={seg.x2}
                  y2={seg.y2}
                  stroke="#e0f2fe"
                  strokeOpacity={0.92}
                  strokeWidth={unit * 0.44}
                  strokeDasharray={`${unit * 1.5} ${unit * 2.3}`}
                  strokeLinecap="round"
                  className="photon-route-stream"
                />
                {/* Crisp Directional Chevron Indicators Along Segment */}
                {chevronFracs.map((fr) => (
                  <g
                    key={fr}
                    transform={`translate(${seg.x1 + dx * fr}, ${seg.y1 + dy * fr}) rotate(${angDeg})`}
                  >
                    <path
                      d={`M ${-unit * 0.65} ${-unit * 0.65} L ${unit * 0.55} 0 L ${-unit * 0.65} ${unit * 0.65}`}
                      fill="none"
                      stroke="#ffffff"
                      strokeWidth={unit * 0.44}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <path
                      d={`M ${-unit * 0.65} ${-unit * 0.65} L ${unit * 0.55} 0 L ${-unit * 0.65} ${unit * 0.65}`}
                      fill="none"
                      stroke="#0284c7"
                      strokeWidth={unit * 0.22}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </g>
                ))}
              </g>
            );
          })}

          {/* Google-Maps-Style Animated Blue Navigation Puck & Directional Arrow Gliding Along Active Route */}
          {floorRouteSegments.length > 0 && (() => {
            const segLens = floorRouteSegments.map((s) =>
              Math.hypot(s.x2 - s.x1, s.y2 - s.y1),
            );
            const totalLen = segLens.reduce((acc, l) => acc + l, 0);

            // When walkerProgress (0..1) is provided (e.g. synced to Split-Screen Walkthrough Video),
            // render the exact real-time Pegman position & directional view cone locked to the video frame!
            if (typeof walkerProgress === 'number' && Number.isFinite(walkerProgress) && totalLen > 0) {
              const clamped = Math.max(0, Math.min(1, walkerProgress));
              let targetDist = clamped * totalLen;
              let px = floorRouteSegments[0].x1;
              let py = floorRouteSegments[0].y1;
              let angDeg = 0;
              for (let i = 0; i < floorRouteSegments.length; i++) {
                const seg = floorRouteSegments[i];
                const len = Math.max(0.001, segLens[i]);
                if (targetDist <= len || i === floorRouteSegments.length - 1) {
                  const t = Math.max(0, Math.min(1, targetDist / len));
                  px = seg.x1 + (seg.x2 - seg.x1) * t;
                  py = seg.y1 + (seg.y2 - seg.y1) * t;
                  angDeg = (Math.atan2(seg.y2 - seg.y1, seg.x2 - seg.x1) * 180) / Math.PI;
                  break;
                }
                targetDist -= len;
              }
              return (
                <g transform={`translate(${px}, ${py}) rotate(${angDeg})`} pointerEvents="none">
                  {/* Google Maps Translucent Forward View Cone */}
                  <path
                    d={`M 0 0 L ${unit * 7.2} ${-unit * 3.4} A ${unit * 8.0} ${unit * 8.0} 0 0 1 ${unit * 7.2} ${unit * 3.4} Z`}
                    fill="#38bdf8"
                    opacity="0.28"
                  />
                  <circle r={unit * 2.25} fill="#2563eb" opacity="0.24" />
                  <circle
                    r={unit * 1.32}
                    fill="#ffffff"
                    stroke="#2563eb"
                    strokeWidth={unit * 0.3}
                  />
                  <path
                    d={`M ${-unit * 0.5} ${-unit * 0.58} L ${unit * 0.72} 0 L ${-unit * 0.5} ${unit * 0.58} L ${-unit * 0.22} 0 Z`}
                    fill="#2563eb"
                  />
                </g>
              );
            }

            const pathD = floorRouteSegments
              .map((seg, i) => (i === 0 ? `M ${seg.x1} ${seg.y1} L ${seg.x2} ${seg.y2}` : `L ${seg.x2} ${seg.y2}`))
              .join(' ');
            const durSec = Math.max(3.2, Math.min(9.0, totalLen / 11));
            const halfDur = +(durSec / 2).toFixed(2);
            return (
              <g pointerEvents="none">
                {isPlayingWalker && (
                  <>
                    {/* Primary Google Maps Navigation Puck with Auto-Rotating Forward Arrow */}
                    <g>
                      <animateMotion
                        dur={`${durSec}s`}
                        repeatCount="indefinite"
                        rotate="auto"
                        path={pathD}
                      />
                      <circle r={unit * 2.15} fill="#2563eb" opacity="0.22" />
                      <circle
                        r={unit * 1.25}
                        fill="#ffffff"
                        stroke="#2563eb"
                        strokeWidth={unit * 0.28}
                      />
                      <path
                        d={`M ${-unit * 0.48} ${-unit * 0.56} L ${unit * 0.68} 0 L ${-unit * 0.48} ${unit * 0.56} L ${-unit * 0.22} 0 Z`}
                        fill="#2563eb"
                      />
                    </g>
                    {/* Subtle secondary trailing beacon */}
                    <circle r={unit * 0.52} fill="#38bdf8" stroke="#ffffff" strokeWidth={unit * 0.16} opacity="0.85">
                      <animateMotion dur={`${durSec}s`} begin={`${halfDur}s`} repeatCount="indefinite" path={pathD} />
                    </circle>
                  </>
                )}
              </g>
            );
          })()}

          {/* Floor Nodes + Google-Maps Radar Pulse & Facing View Cone */}
          {floorNodes.map((n, idx) => {
            const isStart = n.id === startNodeId;
            const isEnd = n.id === endNodeId;
            const isSelected =
              n.id === selectedNodeId ||
              n.id === connectFromNodeId ||
              n.id === corridorChainNodeId;
            const isWalker = n.id === walkerNodeId;
            const isRadarAnchor = n.id === activeRadarNodeId && !coverageByNode;
            const isCorridorWaypoint = !n.is_place || n.kind.toLowerCase() === 'corridor';

            const { x: drawX, y: drawY } = getNodeDrawPos(n);

            // Corridor waypoints blend seamlessly into the hallway pathway (NO dot clutter for visitors!)
            if (isCorridorWaypoint && !isStart && !isEnd && !isSelected && !isWalker && !coverageByNode) {
              if (!isEditing) {
                return null;
              }
              const jointSize = unit * 0.92;
              return (
                <g
                  key={n.id}
                  transform={`translate(${drawX}, ${drawY})`}
                  onMouseDown={(ev) => {
                    if (editorMode === 'select' && onNodeDragEnd) {
                      ev.preventDefault();
                      ev.stopPropagation();
                      beginNodeDrag(n, ev.clientX, ev.clientY);
                    }
                  }}
                  onTouchStart={(ev) => {
                    if (editorMode === 'select' && onNodeDragEnd && ev.touches.length === 1) {
                      ev.stopPropagation();
                      beginNodeDrag(n, ev.touches[0].clientX, ev.touches[0].clientY);
                    }
                  }}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    if (nowMs() < suppressClickUntilRef.current) return;
                    onSelectNode?.(n);
                  }}
                  style={{
                    cursor: editorMode === 'select' && onNodeDragEnd ? 'move' : 'pointer',
                  }}
                >
                  {/* Generous invisible hit area to drag/bend the hallway or link a doorway */}
                  <circle r={unit * 2.2} fill="transparent" />
                  {dropHoverNodeId === n.id && (
                    <circle
                      r={unit * 2.2}
                      fill="#10b981"
                      opacity={0.35}
                      stroke="#10b981"
                      strokeWidth={unit * 0.32}
                    />
                  )}
                  <rect
                    x={-jointSize / 2}
                    y={-jointSize / 2}
                    width={jointSize}
                    height={jointSize}
                    rx={unit * 0.18}
                    transform="rotate(45)"
                    fill={dark ? '#0f172a' : '#ffffff'}
                    stroke={dark ? '#38bdf8' : '#0284c7'}
                    strokeWidth={unit * 0.24}
                  />
                  {n.photo_count > 0 && (
                    <circle
                      cx={jointSize * 0.75}
                      cy={-jointSize * 0.75}
                      r={unit * 0.55}
                      fill="#10b981"
                      stroke="#ffffff"
                      strokeWidth={unit * 0.14}
                      pointerEvents="none"
                    />
                  )}
                </g>
              );
            }

            const fill = fillForNode(n);
            const zone = getRoomZoneTheme(n, dark);
            const hasPhotoThumb = Boolean(n.photo_url);
            const r =
              isStart || isEnd || isSelected || isWalker
                ? unit * (hasPhotoThumb ? 1.82 : 1.48)
                : n.is_place
                  ? unit * (hasPhotoThumb ? 1.44 : 1.08)
                  : unit * 0.78;
            const showText =
              (!isCorridorWaypoint && (n.is_place || isEditing)) ||
              isStart ||
              isEnd ||
              isSelected;
            const labelW = Math.max(unit * 4.5, n.name.length * unit * 0.74 + unit * 1.4);
            const pinGlyph = isEnd
              ? '★'
              : isStart || isWalker
                ? '●'
                : zone.glyph;
            const clipId = `pin-img-${svgUid}-${idx}`;

            return (
              <g
                key={n.id}
                transform={`translate(${drawX}, ${drawY})`}
                onMouseDown={(ev) => {
                  if (editorMode === 'select' && onNodeDragEnd) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    beginNodeDrag(n, ev.clientX, ev.clientY);
                  }
                }}
                onTouchStart={(ev) => {
                  if (editorMode === 'select' && onNodeDragEnd && ev.touches.length === 1) {
                    ev.stopPropagation();
                    beginNodeDrag(n, ev.touches[0].clientX, ev.touches[0].clientY);
                  }
                }}
                onClick={(ev) => {
                  ev.stopPropagation();
                  if (nowMs() < suppressClickUntilRef.current) return;
                  onSelectNode?.(n);
                }}
                style={{
                  cursor: editorMode === 'select' && onNodeDragEnd ? 'move' : 'pointer',
                }}
              >
                {/* Wider invisible touch hit area so tapping/dragging room pins on phones is effortless */}
                <circle r={isEditing ? r * 2.8 : r * 1.95} fill="transparent" />
                {dropHoverNodeId === n.id && (
                  <circle
                    r={r * 2.5}
                    fill="#10b981"
                    opacity={0.35}
                    stroke="#10b981"
                    strokeWidth={unit * 0.35}
                  />
                )}
                {/* Google-Maps-Style Directional Facing View Cone + Dual Concentric Sonar Ripples */}
                {isRadarAnchor && (
                  <>
                    <g transform={`rotate(${facingAngleDeg})`} pointerEvents="none">
                      <path
                        d={`M 0 0 L ${-unit * 3.4} ${-unit * 7.2} A ${unit * 8.0} ${unit * 8.0} 0 0 1 ${unit * 3.4} ${-unit * 7.2} Z`}
                        fill="url(#viewConeGrad)"
                      />
                    </g>
                    <circle
                      r={r * 1.45}
                      fill="#0ea5e9"
                      className="radar-ping-svg"
                      pointerEvents="none"
                    />
                    <circle
                      r={r * 1.1}
                      fill="none"
                      stroke="#22d3ee"
                      strokeWidth={unit * 0.24}
                      style={{ animationDelay: '0.95s' }}
                      className="radar-ping-svg"
                      pointerEvents="none"
                    />
                  </>
                )}

                {(isStart || isEnd || isSelected || isWalker) && (
                  <circle
                    r={r * 1.75}
                    fill={isWalker ? '#22d3ee' : fill}
                    opacity={0.22}
                  />
                )}
                {hasPhotoThumb && n.photo_url ? (
                  <>
                    <defs>
                      <clipPath id={clipId}>
                        <circle cx={0} cy={0} r={r * 0.84} />
                      </clipPath>
                    </defs>
                    <circle
                      r={r}
                      fill={dark ? '#0f172a' : '#ffffff'}
                      stroke={isStart || isEnd || isSelected ? fill : '#10b981'}
                      strokeWidth={unit * 0.36}
                    />
                    <image
                      href={mediaUrl(n.photo_url)}
                      x={-r * 0.84}
                      y={-r * 0.84}
                      width={r * 1.68}
                      height={r * 1.68}
                      preserveAspectRatio="xMidYMid slice"
                      clipPath={`url(#${clipId})`}
                      pointerEvents="none"
                    />
                    <circle
                      r={r * 0.84}
                      fill="none"
                      stroke="#ffffff"
                      strokeWidth={unit * 0.14}
                      pointerEvents="none"
                    />
                    {(isStart || isEnd || isWalker) && pinGlyph && (
                      <g transform={`translate(${-r * 0.82}, ${-r * 0.82})`} pointerEvents="none">
                        <circle
                          r={unit * 0.82}
                          fill={fill}
                          stroke="#ffffff"
                          strokeWidth={unit * 0.18}
                        />
                        <text
                          textAnchor="middle"
                          dy={unit * 0.3}
                          fill="#ffffff"
                          fontSize={unit * 0.85}
                          fontWeight={900}
                        >
                          {pinGlyph}
                        </text>
                      </g>
                    )}
                  </>
                ) : (
                  <>
                    <circle
                      r={r}
                      fill={fill}
                      stroke={dark ? '#0f172a' : '#ffffff'}
                      strokeWidth={unit * 0.34}
                    />
                    {pinGlyph && (
                      <text
                        textAnchor="middle"
                        dy={unit * 0.38}
                        fill="#ffffff"
                        fontSize={r * 0.92}
                        fontWeight={800}
                        pointerEvents="none"
                      >
                        {pinGlyph}
                      </text>
                    )}
                  </>
                )}
                {isEditing && n.photo_count > 0 && (
                  <g transform={`translate(${r * 0.9}, ${-r * 0.9})`} pointerEvents="none">
                    <circle
                      r={unit * 0.92}
                      fill="#10b981"
                      stroke="#ffffff"
                      strokeWidth={unit * 0.2}
                    />
                    <text
                      textAnchor="middle"
                      dy={unit * 0.34}
                      fill="#ffffff"
                      fontSize={unit * 0.92}
                      fontWeight={900}
                    >
                      {n.photo_count}
                    </text>
                  </g>
                )}
                {isEditing && n.photo_count === 0 && n.is_place && (
                  <g transform={`translate(${r * 0.92}, ${-r * 0.92})`} pointerEvents="none">
                    <circle
                      r={unit * 0.88}
                      fill="#f59e0b"
                      stroke="#ffffff"
                      strokeWidth={unit * 0.18}
                    />
                    <text
                      textAnchor="middle"
                      dy={unit * 0.33}
                      fill="#ffffff"
                      fontSize={unit * 0.95}
                      fontWeight={900}
                    >
                      +
                    </text>
                  </g>
                )}
                {showText && (
                  <g transform={`translate(0, ${r + unit * 1.35})`} pointerEvents="none">
                    <rect
                      x={-labelW / 2}
                      y={-unit * 1.05}
                      width={labelW}
                      height={unit * 1.95}
                      rx={unit * 0.65}
                      fill={dark ? 'rgba(15, 23, 42, 0.86)' : 'rgba(255, 255, 255, 0.92)'}
                      stroke={
                        isStart || isEnd || isSelected
                          ? fill
                          : dark
                            ? 'rgba(148, 163, 184, 0.25)'
                            : 'rgba(148, 163, 184, 0.35)'
                      }
                      strokeWidth={unit * 0.16}
                    />
                    <text
                      y={unit * 0.36}
                      textAnchor="middle"
                      fill={dark ? '#f1f5f9' : '#0f172a'}
                      fontSize={unit * 1.24}
                      fontWeight={isStart || isEnd || isSelected ? 800 : 700}
                    >
                      {n.name}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Live Stamp Drop Target Preview while dragging Room / Entrance / Stairs onto map */}
          {dropHover && dropPreviewWorld && (
            <g
              transform={`translate(${dropPreviewWorld.x}, ${dropPreviewWorld.y})`}
              pointerEvents="none"
            >
              <circle
                r={unit * 2.8}
                fill="#06b6d4"
                opacity={0.22}
                stroke="#06b6d4"
                strokeWidth={unit * 0.28}
                strokeDasharray={`${unit * 0.7} ${unit * 0.5}`}
              />
              <circle r={unit * 0.9} fill="#06b6d4" stroke="#ffffff" strokeWidth={unit * 0.25} />
              <g transform={`translate(0, ${-unit * 2.6})`}>
                <rect
                  x={-unit * 6.5}
                  y={-unit * 1.1}
                  width={unit * 13}
                  height={unit * 2}
                  rx={unit * 0.65}
                  fill="#0f172a"
                  stroke="#22d3ee"
                  strokeWidth={unit * 0.16}
                />
                <text
                  y={unit * 0.34}
                  textAnchor="middle"
                  fill="#67e8f9"
                  fontSize={unit * 1.02}
                  fontWeight={800}
                >
                  Drop ({dropPreviewWorld.x}m, {dropPreviewWorld.y}m)
                </text>
              </g>
            </g>
          )}

          {/* Live Pending New-Pin Target Marker (Visual Feedback When Clicking Map in Add-Node Mode!) */}
          {pendingCoords && (
            <g
              transform={`translate(${pendingCoords.x}, ${pendingCoords.y})`}
              pointerEvents="none"
            >
              <circle
                r={unit * 2.7}
                fill="#10b981"
                opacity={0.24}
                className="radar-ping-svg"
              />
              <circle
                r={unit * 1.6}
                fill="#10b981"
                stroke="#ffffff"
                strokeWidth={unit * 0.36}
              />
              <text
                textAnchor="middle"
                dy={unit * 0.46}
                fill="#ffffff"
                fontSize={unit * 1.45}
                fontWeight={900}
              >
                +
              </text>
              <g transform={`translate(0, ${-unit * 2.55})`}>
                <rect
                  x={-unit * 7.2}
                  y={-unit * 1.1}
                  width={unit * 14.4}
                  height={unit * 2.05}
                  rx={unit * 0.7}
                  fill="#064e3b"
                  stroke="#34d399"
                  strokeWidth={unit * 0.18}
                />
                <text
                  y={unit * 0.34}
                  textAnchor="middle"
                  fill="#ecfdf5"
                  fontSize={unit * 1.05}
                  fontWeight={800}
                >
                  New Pin ({pendingCoords.x}m, {pendingCoords.y}m)
                </text>
              </g>
            </g>
          )}
        </svg>

        {/* Architectural Compass Rose & Dynamic Scale Bar HUD */}
        <div
          className={`pointer-events-none absolute top-2.5 right-2.5 flex items-center gap-2.5 rounded-xl px-2.5 py-1.5 ring-1 backdrop-blur-md ${
            dark
              ? 'bg-slate-950/75 text-slate-200 ring-white/10'
              : 'bg-white/90 text-slate-700 ring-slate-200/80 shadow-sm'
          }`}
        >
          <div className="flex flex-col items-end gap-0.5">
            <span className="text-[9px] font-mono font-bold tracking-wider opacity-75">
              {Math.max(2, Math.round(12 / zoom))}m
            </span>
            <div className="flex items-center">
              <span className="h-1.5 w-[1.5px] bg-current opacity-60" />
              <span className="h-[1.5px] w-7 bg-current opacity-60" />
              <span className="h-1.5 w-[1.5px] bg-current opacity-60" />
            </div>
          </div>
          <svg viewBox="0 0 28 28" className="h-6 w-6 shrink-0" aria-hidden="true">
            <circle
              cx="14"
              cy="14"
              r="12"
              fill="none"
              stroke="currentColor"
              strokeOpacity="0.22"
              strokeWidth="1.2"
            />
            <polygon points="14,3 17,14 14,12 11,14" fill="#0ea5e9" />
            <polygon points="14,25 17,14 14,16 11,14" fill="currentColor" opacity="0.35" />
            <text
              x="14"
              y="10"
              textAnchor="middle"
              fontSize="5.5"
              fontWeight="800"
              fill={dark ? '#38bdf8' : '#0284c7'}
            >
              N
            </text>
          </svg>
        </div>

        {/* Interactive Stacked Isometric Floor Plate Selector (Multi-Floor Buildings) */}
        {levels.length > 1 && onChangeLevel && (
          <div
            className={`hidden sm:flex absolute right-2.5 top-1/2 -translate-y-1/2 flex-col-reverse gap-1 rounded-2xl p-1.5 ring-1 backdrop-blur-md z-10 ${
              dark
                ? 'bg-slate-950/80 ring-white/10'
                : 'bg-white/90 ring-slate-200/80 shadow-md'
            }`}
            title="Switch floor layer"
          >
            {levels.map((lvl) => {
              const active = lvl === selectedLevel;
              const hasRouteOnFloor = routePath.some((nid) => nodeMap.get(nid)?.level === lvl);
              return (
                <button
                  key={`stack-${lvl}`}
                  type="button"
                  onClick={() => onChangeLevel(lvl)}
                  className={`group relative flex min-h-[40px] sm:min-h-[30px] items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[11px] font-extrabold transition ${
                    active
                      ? 'bg-gradient-to-r from-cyan-500 to-indigo-600 text-white shadow-sm'
                      : dark
                        ? 'text-slate-300 hover:bg-white/10'
                        : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <svg viewBox="0 0 20 12" className="h-3 w-4 shrink-0" aria-hidden="true">
                    <polygon
                      points="10,1 19,6 10,11 1,6"
                      fill={active ? '#ffffff' : 'currentColor'}
                      fillOpacity={active ? 0.9 : 0.3}
                      stroke="currentColor"
                      strokeWidth="1"
                    />
                  </svg>
                  <span>{lvl === 0 ? 'G' : `F${lvl}`}</span>
                  {hasRouteOnFloor && (
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* Floating Mini Door-Photo Preview Bubble for Selected / Active Room on 2D Floor Map */}
        {!isEditing &&
          (() => {
            const activePhotoNodeId = selectedNodeId || walkerNodeId || endNodeId || null;
            const photoNode = activePhotoNodeId ? nodeMap.get(activePhotoNodeId) : null;
            if (!photoNode || !photoNode.photo_url) return null;
            return (
              <button
                type="button"
                onClick={() => onSelectNode?.(photoNode)}
                className={`absolute top-12 left-2.5 z-10 flex items-center gap-2 rounded-2xl p-1.5 pr-3 text-left ring-1 shadow-xl transition hover:scale-[1.02] active:scale-95 max-w-[205px] ${
                  dark
                    ? 'bg-slate-950/90 text-white ring-cyan-400/40'
                    : 'bg-white/95 text-slate-900 ring-slate-300'
                }`}
              >
                <div className="relative h-11 w-11 shrink-0 overflow-hidden rounded-xl bg-slate-900 flex items-center justify-center">
                  <img
                    src={mediaUrl(photoNode.photo_url)}
                    alt={photoNode.name}
                    loading="lazy"
                    className="h-full w-full object-contain"
                  />
                </div>
                <div className="min-w-0">
                  <div className="truncate text-[11px] font-extrabold leading-tight">
                    {photoNode.name}
                  </div>
                  <div className="truncate text-[9px] font-bold text-cyan-500">
                    📷 Real Door View · {formatLevel(photoNode.level, photoNode.floor_name)}
                  </div>
                </div>
              </button>
            );
          })()}

        {/* Legend Footer */}
        <div
          className={`pointer-events-none absolute bottom-2.5 left-2.5 flex flex-wrap items-center gap-2.5 rounded-xl px-3 py-1.5 text-[11px] ring-1 backdrop-blur-md ${
            dark
              ? 'bg-slate-950/75 text-slate-300 ring-white/10'
              : 'bg-white/90 text-slate-600 ring-slate-200/80'
          }`}
        >
          {coverageByNode ? (
            <>
              <span className="inline-flex items-center gap-1 font-medium">
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" /> Good (3+ photos)
              </span>
              <span className="inline-flex items-center gap-1 font-medium">
                <span className="h-2.5 w-2.5 rounded-full bg-amber-500" /> Low (1–2 photos)
              </span>
              <span className="inline-flex items-center gap-1 font-medium">
                <span className="h-2.5 w-2.5 rounded-full bg-rose-500" /> Missing (0)
              </span>
            </>
          ) : (
            <>
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-full bg-sky-600" /> Start
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-full bg-rose-600" /> Destination
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-full bg-cyan-500" /> Lift
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-full bg-red-500" /> Closed Path
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
