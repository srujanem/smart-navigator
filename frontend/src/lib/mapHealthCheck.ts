import type { DatasetResponse, GEdge, GNode, Graph, VenueDetail } from './types';

export type HealthSeverity = 'critical' | 'warning' | 'info';

export type HealthCategory =
  | 'connectivity'
  | 'accessibility'
  | 'geometry'
  | 'naming'
  | 'config'
  | 'photos';

export type HealthFixAction =
  | { type: 'auto_connect_node'; nodeId: string; targetNodeId?: string }
  | { type: 'auto_connect_all' }
  | { type: 'make_edge_accessible'; edgeId: string }
  | { type: 'rename_duplicate'; nodeId: string; suggestedName: string }
  | { type: 'separate_pins'; nodeId: string; targetX: number; targetY: number }
  | { type: 'clamp_pin_inside_building'; nodeId: string; targetX: number; targetY: number }
  | { type: 'set_entrance'; nodeId: string; nodeName: string }
  | { type: 'set_emergency'; nodeId: string; nodeName: string }
  | { type: 'jump_to_photo_upload'; nodeId: string }
  | { type: 'jump_to_level'; level: number };

export interface MapHealthIssue {
  id: string;
  severity: HealthSeverity;
  category: HealthCategory;
  title: string;
  detail: string;
  nodeId?: string;
  edgeId?: string;
  level?: number;
  autoFixable: boolean;
  fixLabel?: string;
  fixAction?: HealthFixAction;
}

export interface MapHealthReport {
  score: number; // 0..100
  grade: 'excellent' | 'good' | 'needs_fixes' | 'critical';
  issues: MapHealthIssue[];
  counts: {
    critical: number;
    warning: number;
    info: number;
    autoFixable: number;
  };
  metrics: {
    totalNodes: number;
    totalEdges: number;
    reachablePct: number;
    accessiblePct: number;
    photoCoveragePct: number;
    placesWithoutPhotos: number;
  };
}

function formatFloorShort(level: number): string {
  if (level === 0) return 'Ground';
  if (level < 0) return `B${Math.abs(level)}`;
  return `F${level}`;
}

export function runVenueMapHealthCheck(
  venue: VenueDetail | null,
  graph: Graph | null,
  dataset: DatasetResponse | null,
): MapHealthReport {
  if (!venue || !graph || graph.nodes.length === 0) {
    return {
      score: 100,
      grade: 'excellent',
      issues: [],
      counts: { critical: 0, warning: 0, info: 0, autoFixable: 0 },
      metrics: {
        totalNodes: 0,
        totalEdges: 0,
        reachablePct: 100,
        accessiblePct: 100,
        photoCoveragePct: 100,
        placesWithoutPhotos: 0,
      },
    };
  }

  const issues: MapHealthIssue[] = [];
  const nodes = graph.nodes;
  const edges = graph.edges;
  const nodeMap = new Map<string, GNode>(nodes.map((n) => [n.id, n]));
  const bldgMap = new Map(venue.buildings.map((b) => [b.id, b]));

  // Live photo counts from dataset if available
  const photoCountByNode = new Map<string, number>();
  for (const n of nodes) photoCountByNode.set(n.id, n.photo_count ?? 0);
  if (dataset) {
    for (const dn of dataset.nodes) {
      photoCountByNode.set(dn.node_id, dn.photos?.length ?? dn.photo_count ?? 0);
    }
  }

  // Adjacency lists (all open edges vs wheelchair-accessible open edges)
  const adjAll = new Map<string, GEdge[]>();
  const adjAcc = new Map<string, GEdge[]>();
  for (const n of nodes) {
    adjAll.set(n.id, []);
    adjAcc.set(n.id, []);
  }
  for (const e of edges) {
    if (!nodeMap.has(e.source) || !nodeMap.has(e.target)) continue;
    if (e.closed) continue;
    adjAll.get(e.source)!.push(e);
    adjAll.get(e.target)!.push(e);
    if (e.accessible && e.kind !== 'stairs') {
      adjAcc.get(e.source)!.push(e);
      adjAcc.get(e.target)!.push(e);
    }
  }

  // Pick anchor node for reachability BFS
  const validEntrance =
    venue.entrance_node_id && nodeMap.has(venue.entrance_node_id)
      ? nodeMap.get(venue.entrance_node_id)!
      : null;
  const anchorNode =
    validEntrance ??
    nodes.find((n) => n.kind.toLowerCase() === 'entrance') ??
    nodes.find((n) => n.kind.toLowerCase() === 'reception') ??
    [...nodes].sort((a, b) => (adjAll.get(b.id)?.length ?? 0) - (adjAll.get(a.id)?.length ?? 0))[0];

  const bfs = (startId: string, adj: Map<string, GEdge[]>): Set<string> => {
    const visited = new Set<string>();
    const queue = [startId];
    visited.add(startId);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const e of adj.get(cur) ?? []) {
        const nxt = e.source === cur ? e.target : e.source;
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    return visited;
  };

  const reachableAll = bfs(anchorNode.id, adjAll);
  const reachableAcc = bfs(anchorNode.id, adjAcc);

  // 1. Check Entrance & Emergency SOS Configuration
  if (!validEntrance) {
    const bestEnt =
      nodes.find((n) => n.kind.toLowerCase() === 'entrance') ??
      nodes.find((n) => n.kind.toLowerCase() === 'reception') ??
      [...nodes].sort((a, b) => a.level - b.level)[0];
    issues.push({
      id: 'cfg-missing-entrance',
      severity: 'warning',
      category: 'config',
      title: 'Main Entrance not set',
      detail: `Visitors have no default starting point. Recommend setting "${bestEnt.name}" as Main Entrance.`,
      nodeId: bestEnt.id,
      level: bestEnt.level,
      autoFixable: true,
      fixLabel: `Set "${bestEnt.name}"`,
      fixAction: { type: 'set_entrance', nodeId: bestEnt.id, nodeName: bestEnt.name },
    });
  }

  const validEmergency =
    venue.emergency_node_id && nodeMap.has(venue.emergency_node_id)
      ? nodeMap.get(venue.emergency_node_id)!
      : null;
  if (!validEmergency) {
    const bestSos =
      nodes.find((n) => n.kind.toLowerCase() === 'emergency') ??
      nodes.find((n) => n.kind.toLowerCase() === 'exit') ??
      validEntrance ??
      nodes[0];
    issues.push({
      id: 'cfg-missing-sos',
      severity: 'warning',
      category: 'config',
      title: 'Emergency SOS target not set',
      detail: `The red SOS Evacuation button needs a target room or exit. Recommend "${bestSos.name}".`,
      nodeId: bestSos.id,
      level: bestSos.level,
      autoFixable: true,
      fixLabel: `Set "${bestSos.name}"`,
      fixAction: { type: 'set_emergency', nodeId: bestSos.id, nodeName: bestSos.name },
    });
  }

  // 2. Check Unreachable / Isolated Nodes
  const unreachableNodes = nodes.filter((n) => !reachableAll.has(n.id));
  for (const n of unreachableNodes) {
    const deg = adjAll.get(n.id)?.length ?? 0;
    // Find nearest reachable node on same floor if available
    const sameFloorReachable = nodes.filter(
      (cand) =>
        cand.id !== n.id &&
        reachableAll.has(cand.id) &&
        cand.level === n.level &&
        (!cand.building_id || cand.building_id === n.building_id),
    );
    let nearestTarget: GNode | undefined;
    let bestD = Infinity;
    for (const cand of sameFloorReachable) {
      const d = Math.hypot(cand.x - n.x, cand.y - n.y);
      if (d < bestD) {
        bestD = d;
        nearestTarget = cand;
      }
    }
    issues.push({
      id: `conn-unreach-${n.id}`,
      severity: 'critical',
      category: 'connectivity',
      title: deg === 0 ? `Isolated pin: ${n.name}` : `Disconnected island: ${n.name}`,
      detail:
        deg === 0
          ? `${n.name} (${formatFloorShort(n.level)}) has 0 walking paths — routes cannot start or end here.`
          : `${n.name} (${formatFloorShort(n.level)}) is not reachable from "${anchorNode.name}".`,
      nodeId: n.id,
      level: n.level,
      autoFixable: true,
      fixLabel: nearestTarget ? `Connect to ${nearestTarget.name}` : 'Auto-Connect Graph',
      fixAction: nearestTarget
        ? { type: 'auto_connect_node', nodeId: n.id, targetNodeId: nearestTarget.id }
        : { type: 'auto_connect_all' },
    });
  }

  // 3. Check Multi-Floor Vertical Shaft Gaps (per building)
  const levelsByBuilding = new Map<string, Set<number>>();
  for (const n of nodes) {
    const bKey = n.building_id || 'main';
    if (!levelsByBuilding.has(bKey)) levelsByBuilding.set(bKey, new Set());
    levelsByBuilding.get(bKey)!.add(n.level);
  }
  for (const [bId, lvlSet] of levelsByBuilding.entries()) {
    if (lvlSet.size < 2) continue;
    const bName = bldgMap.get(bId)?.name || 'Building';
    for (const lvl of Array.from(lvlSet).sort((a, b) => a - b)) {
      const hasVerticalEdge = edges.some((e) => {
        if (e.closed) return false;
        const s = nodeMap.get(e.source);
        const t = nodeMap.get(e.target);
        if (!s || !t) return false;
        const sameB = (s.building_id || 'main') === bId && (t.building_id || 'main') === bId;
        if (!sameB) return false;
        return (s.level === lvl && t.level !== lvl) || (t.level === lvl && s.level !== lvl);
      });
      if (!hasVerticalEdge) {
        issues.push({
          id: `shaft-gap-${bId}-${lvl}`,
          severity: 'critical',
          category: 'connectivity',
          title: `No lift/stairs link on ${formatFloorShort(lvl)} (${bName})`,
          detail: `Pins exist on ${formatFloorShort(lvl)}, but no vertical stairs or lift edge connects this floor to other floors.`,
          level: lvl,
          autoFixable: true,
          fixLabel: 'Auto-Link Floors',
          fixAction: { type: 'auto_connect_all' },
        });
      }
    }
  }

  // 4. Accessibility Checks:
  // 4a. Flat same-floor walk/door paths marked non-accessible
  for (const e of edges) {
    if (e.closed) continue;
    const s = nodeMap.get(e.source);
    const t = nodeMap.get(e.target);
    if (!s || !t) continue;
    if (
      s.level === t.level &&
      ['walk', 'door', 'outdoor'].includes(e.kind) &&
      !e.accessible
    ) {
      issues.push({
        id: `acc-flat-edge-${e.id}`,
        severity: 'warning',
        category: 'accessibility',
        title: `Flat path blocks wheelchairs: ${s.name} ↔ ${t.name}`,
        detail: `This same-floor ${e.kind} path on ${formatFloorShort(s.level)} is marked step-blocked.`,
        nodeId: s.id,
        edgeId: e.id,
        level: s.level,
        autoFixable: true,
        fixLabel: 'Mark Accessible',
        fixAction: { type: 'make_edge_accessible', edgeId: e.id },
      });
    }
  }

  // 4b. Floors reachable on foot but NOT reachable by wheelchair/stretcher
  const walkOnlyByLevel = new Map<number, GNode[]>();
  for (const n of nodes) {
    if (reachableAll.has(n.id) && !reachableAcc.has(n.id) && n.is_place) {
      if (!walkOnlyByLevel.has(n.level)) walkOnlyByLevel.set(n.level, []);
      walkOnlyByLevel.get(n.level)!.push(n);
    }
  }
  for (const [lvl, list] of walkOnlyByLevel.entries()) {
    const hasLiftHere = nodes.some(
      (n) => n.level === lvl && n.kind.toLowerCase().includes('lift'),
    );
    const hasLiftElsewhere = nodes.some(
      (n) => n.level !== lvl && n.kind.toLowerCase().includes('lift'),
    );
    issues.push({
      id: `acc-level-${lvl}`,
      severity: 'warning',
      category: 'accessibility',
      title: `${formatFloorShort(lvl)}: ${list.length} room${list.length > 1 ? 's' : ''} have no wheelchair/lift path`,
      detail:
        hasLiftHere && hasLiftElsewhere
          ? `Lift pins exist across floors, but they aren't connected with a Lift edge yet.`
          : `Reachable only via stairs from "${anchorNode.name}". Add & connect a Lift pin to enable wheelchair and stretcher routing.`,
      nodeId: list[0]?.id,
      level: lvl,
      autoFixable: hasLiftHere && hasLiftElsewhere,
      fixLabel: hasLiftHere && hasLiftElsewhere ? 'Link Lift Shafts' : `Go to ${formatFloorShort(lvl)}`,
      fixAction:
        hasLiftHere && hasLiftElsewhere
          ? { type: 'auto_connect_all' }
          : { type: 'jump_to_level', level: lvl },
    });
  }

  // 5. Duplicate Room Names (same floor ALWAYS flagged; cross-floor flagged for numbered rooms)
  const genericFacilityKinds = new Set(['lift', 'stairs', 'washroom', 'corridor', 'exit', 'entrance']);
  const seenSameFloor = new Map<string, GNode[]>();
  const seenVenueRoom = new Map<string, GNode[]>();
  for (const n of nodes) {
    const norm = n.name.trim().toLowerCase();
    if (!norm) continue;
    const sfKey = `${n.building_id || 'main'}::${n.level}::${norm}`;
    if (!seenSameFloor.has(sfKey)) seenSameFloor.set(sfKey, []);
    seenSameFloor.get(sfKey)!.push(n);

    if (!genericFacilityKinds.has(n.kind.toLowerCase()) && /\d/.test(norm)) {
      if (!seenVenueRoom.has(norm)) seenVenueRoom.set(norm, []);
      seenVenueRoom.get(norm)!.push(n);
    }
  }
  const flaggedDupIds = new Set<string>();
  for (const group of seenSameFloor.values()) {
    if (group.length < 2) continue;
    for (let i = 1; i < group.length; i++) {
      const dup = group[i];
      flaggedDupIds.add(dup.id);
      const suggestedName = `${dup.name} (${i + 1})`;
      issues.push({
        id: `dup-sf-${dup.id}`,
        severity: 'warning',
        category: 'naming',
        title: `Duplicate pin name on ${formatFloorShort(dup.level)}: "${dup.name}"`,
        detail: `Two pins on the same floor share the exact name "${dup.name}", making search & routing ambiguous.`,
        nodeId: dup.id,
        level: dup.level,
        autoFixable: true,
        fixLabel: `Rename → "${suggestedName}"`,
        fixAction: { type: 'rename_duplicate', nodeId: dup.id, suggestedName },
      });
    }
  }
  for (const group of seenVenueRoom.values()) {
    if (group.length < 2) continue;
    const distinctLevels = new Set(group.map((g) => g.level));
    if (distinctLevels.size < 2) continue;
    for (let i = 1; i < group.length; i++) {
      const dup = group[i];
      if (flaggedDupIds.has(dup.id)) continue;
      const suggestedName = `${dup.name} (${formatFloorShort(dup.level)})`;
      issues.push({
        id: `dup-xf-${dup.id}`,
        severity: 'warning',
        category: 'naming',
        title: `Same room number on multiple floors: "${dup.name}"`,
        detail: `"${dup.name}" appears on ${formatFloorShort(group[0].level)} and ${formatFloorShort(dup.level)}.`,
        nodeId: dup.id,
        level: dup.level,
        autoFixable: true,
        fixLabel: `Rename → "${suggestedName}"`,
        fixAction: { type: 'rename_duplicate', nodeId: dup.id, suggestedName },
      });
    }
  }

  // 6. Overlapping / Stacked Pins (< 2.2m apart on same floor)
  const nodesByFloor = new Map<string, GNode[]>();
  for (const n of nodes) {
    const fk = `${n.building_id || 'main'}::${n.level}`;
    if (!nodesByFloor.has(fk)) nodesByFloor.set(fk, []);
    nodesByFloor.get(fk)!.push(n);
  }
  const separatedIds = new Set<string>();
  for (const fList of nodesByFloor.values()) {
    for (let i = 0; i < fList.length; i++) {
      for (let j = i + 1; j < fList.length; j++) {
        const a = fList[i];
        const b = fList[j];
        if (separatedIds.has(b.id)) continue;
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (dist < 2.2) {
          separatedIds.add(b.id);
          const angle = dist > 0.05 ? Math.atan2(b.y - a.y, b.x - a.x) : (j * 1.1) % (Math.PI * 2);
          const bldg = bldgMap.get(b.building_id);
          let tx = Math.round((a.x + Math.cos(angle) * 4.0) * 10) / 10;
          let ty = Math.round((a.y + Math.sin(angle) * 4.0) * 10) / 10;
          if (bldg) {
            tx = Math.max(bldg.x + 2, Math.min(bldg.x + bldg.w - 2, tx));
            ty = Math.max(bldg.y + 2, Math.min(bldg.y + bldg.d - 2, ty));
          }
          issues.push({
            id: `geo-overlap-${a.id}-${b.id}`,
            severity: 'warning',
            category: 'geometry',
            title: `Overlapping pins: "${a.name}" & "${b.name}"`,
            detail: `Only ${dist.toFixed(1)}m apart on ${formatFloorShort(b.level)} — labels will collide on the map.`,
            nodeId: b.id,
            level: b.level,
            autoFixable: true,
            fixLabel: 'Nudge Apart (4m)',
            fixAction: { type: 'separate_pins', nodeId: b.id, targetX: tx, targetY: ty },
          });
        }
      }
    }
  }

  // 7. Pins Outside Their Building Footprint
  for (const n of nodes) {
    const bldg = bldgMap.get(n.building_id);
    if (!bldg) continue;
    if (n.kind.toLowerCase() === 'outdoor') continue;
    const outside =
      n.x < bldg.x - 1.5 ||
      n.x > bldg.x + bldg.w + 1.5 ||
      n.y < bldg.y - 1.5 ||
      n.y > bldg.y + bldg.d + 1.5;
    if (outside) {
      const targetX = Math.round(Math.max(bldg.x + 2, Math.min(bldg.x + bldg.w - 2, n.x)) * 10) / 10;
      const targetY = Math.round(Math.max(bldg.y + 2, Math.min(bldg.y + bldg.d - 2, n.y)) * 10) / 10;
      issues.push({
        id: `geo-outside-${n.id}`,
        severity: 'warning',
        category: 'geometry',
        title: `Pin outside "${bldg.name}": ${n.name}`,
        detail: `Placed at (${n.x}m, ${n.y}m), outside building footprint (${bldg.x}..${bldg.x + bldg.w}m, ${bldg.y}..${bldg.y + bldg.d}m).`,
        nodeId: n.id,
        level: n.level,
        autoFixable: true,
        fixLabel: 'Snap Inside Building',
        fixAction: { type: 'clamp_pin_inside_building', nodeId: n.id, targetX, targetY },
      });
    }
  }

  // 8. Destination Places Missing Reference Photos (Camera Positioning coverage)
  const places = nodes.filter((n) => n.is_place);
  let placesWithoutPhotos = 0;
  for (const n of places) {
    const cnt = photoCountByNode.get(n.id) ?? 0;
    if (cnt === 0) {
      placesWithoutPhotos++;
      issues.push({
        id: `photo-miss-${n.id}`,
        severity: 'info',
        category: 'photos',
        title: `No photo yet: ${n.name}`,
        detail: `Add 1–2 doorway/hallway photos on ${formatFloorShort(n.level)} so visitor "Find Me" camera scan recognizes this spot.`,
        nodeId: n.id,
        level: n.level,
        autoFixable: false,
        fixLabel: 'Add Photo',
        fixAction: { type: 'jump_to_photo_upload', nodeId: n.id },
      });
    }
  }

  // Sort issues: critical -> warning -> info
  const sevRank: Record<HealthSeverity, number> = { critical: 0, warning: 1, info: 2 };
  issues.sort((a, b) => sevRank[a.severity] - sevRank[b.severity]);

  const criticalCount = issues.filter((i) => i.severity === 'critical').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;
  const infoCount = issues.filter((i) => i.severity === 'info').length;
  const autoFixableCount = issues.filter((i) => i.autoFixable).length;

  const reachablePct = Math.round((reachableAll.size / Math.max(1, nodes.length)) * 100);
  const accessiblePct = Math.round((reachableAcc.size / Math.max(1, nodes.length)) * 100);
  const photoCoveragePct =
    places.length > 0
      ? Math.round(((places.length - placesWithoutPhotos) / places.length) * 100)
      : 100;

  // Weighted Health Score (0..100)
  let score = 100;
  // Connectivity impact (up to -45)
  score -= Math.round(((100 - reachablePct) / 100) * 35);
  const shaftGaps = issues.filter((i) => i.id.startsWith('shaft-gap-')).length;
  score -= Math.min(15, shaftGaps * 10);
  // Warnings impact (up to -30)
  score -= Math.min(30, warningCount * 4);
  // Photo coverage impact (up to -20)
  if (places.length > 0) {
    score -= Math.round(((100 - photoCoveragePct) / 100) * 20);
  }
  score = Math.max(0, Math.min(100, score));

  const grade: MapHealthReport['grade'] =
    criticalCount > 0 || score < 55
      ? 'critical'
      : score < 80
        ? 'needs_fixes'
        : score < 95
          ? 'good'
          : 'excellent';

  return {
    score,
    grade,
    issues,
    counts: {
      critical: criticalCount,
      warning: warningCount,
      info: infoCount,
      autoFixable: autoFixableCount,
    },
    metrics: {
      totalNodes: nodes.length,
      totalEdges: edges.length,
      reachablePct,
      accessiblePct,
      photoCoveragePct,
      placesWithoutPhotos,
    },
  };
}
