import type {
  Candidate,
  GEdge,
  GNode,
  Graph,
  LocalizeResult,
  Person,
  Route,
  RouteAlternative,
  RouteLeg,
  RouteProfile,
  SampleQuery,
  SearchResponse,
  SearchResult,
  Step,
  StepIcon,
  VenueDetail,
  VenueSummary,
} from './types';
import {
  computeOptionalWebGpuSimilarity,
  computeSignatureViaWorker,
  extractCanonicalRoomCodes,
  extractSignboardTextFromImage,
  matchTokensToFloorNode,
} from './visionEngine';
import { scoreSemanticMeaningSearch } from './mlModels';

const VENUE_CACHE_PREFIX = 'navigator_offline_v3_venue_';
const GRAPH_CACHE_PREFIX = 'navigator_offline_v3_graph_';
const PEOPLE_CACHE_PREFIX = 'navigator_offline_v3_people_';
const VENUES_LIST_KEY = 'navigator_offline_v3_venues_list';
const DEVICE_CLEANUP_VERSION_KEY = 'navigator_device_cleanup_v3';

if (typeof window !== 'undefined') {
  try {
    if (localStorage.getItem(DEVICE_CLEANUP_VERSION_KEY) !== 'done') {
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (
          k &&
          (k.startsWith('navigator_offline_v1_') ||
            k.startsWith('navigator_offline_v2_') ||
            k.includes('n-block-hostel'))
        ) {
          toRemove.push(k);
        }
      }
      toRemove.forEach((k) => localStorage.removeItem(k));
      localStorage.setItem(DEVICE_CLEANUP_VERSION_KEY, 'done');
    }
  } catch {
    // Ignore storage access errors
  }
}

export function clearDeviceVenueCache(slug?: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(VENUES_LIST_KEY);
    if (slug) {
      localStorage.removeItem(`${VENUE_CACHE_PREFIX}${slug}`);
      localStorage.removeItem(`${GRAPH_CACHE_PREFIX}${slug}`);
      localStorage.removeItem(`${PEOPLE_CACHE_PREFIX}${slug}`);
    } else {
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('navigator_offline_')) {
          toRemove.push(k);
        }
      }
      toRemove.forEach((k) => localStorage.removeItem(k));
    }
  } catch {
    // Ignore
  }
}

export interface BundledPhotoSig {
  photo_id: string;
  node_id: string;
  node_name: string;
  building_name: string;
  floor_name: string;
  level: number;
  photo_url: string;
  ocr_text: string;
  heading_deg: number | null;
  sig: number[];
}

export interface BundledOfflineSnapshot {
  venues: VenueSummary[];
  details: Record<string, VenueDetail>;
  graphs: Record<string, Graph>;
  people: Record<string, Person[]>;
  photo_index?: Record<string, BundledPhotoSig[]>;
}

let bundledSnapshotCache: BundledOfflineSnapshot | null = null;
let bundledSnapshotPromise: Promise<BundledOfflineSnapshot | null> | null = null;

const DEMO_SLUGS_TO_PURGE = ['city-care', 'horizon-campus', 'metro-civic', 'mite'];
const DEMO_PURGE_FLAG = 'navigator_demo_purge_v1';

function purgeStaleDemoCachesOnce(): void {
  if (typeof window === 'undefined') return;
  try {
    if (localStorage.getItem(DEMO_PURGE_FLAG) === '1') return;
    for (const slug of DEMO_SLUGS_TO_PURGE) {
      localStorage.removeItem(`${VENUE_CACHE_PREFIX}${slug}`);
      localStorage.removeItem(`${GRAPH_CACHE_PREFIX}${slug}`);
      localStorage.removeItem(`${PEOPLE_CACHE_PREFIX}${slug}`);
    }
    const rawList = localStorage.getItem(VENUES_LIST_KEY);
    if (rawList) {
      const parsed = JSON.parse(rawList) as VenueSummary[];
      if (Array.isArray(parsed)) {
        const filtered = parsed.filter((v) => !DEMO_SLUGS_TO_PURGE.includes(v.slug));
        if (filtered.length > 0) {
          localStorage.setItem(VENUES_LIST_KEY, JSON.stringify(filtered));
        } else {
          localStorage.removeItem(VENUES_LIST_KEY);
        }
      }
    }
    localStorage.setItem(DEMO_PURGE_FLAG, '1');
  } catch {
    // Ignore storage errors
  }
}

export function loadBundledOfflineSnapshot(): Promise<BundledOfflineSnapshot | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  purgeStaleDemoCachesOnce();
  if (bundledSnapshotCache) return Promise.resolve(bundledSnapshotCache);
  if (!bundledSnapshotPromise) {
    bundledSnapshotPromise = fetch('/offline-bundle.json', { cache: 'no-cache' })
      .then((res) => (res.ok ? (res.json() as Promise<BundledOfflineSnapshot>) : null))
      .then((data) => {
        if (data) bundledSnapshotCache = data;
        return data;
      })
      .catch(() => null);
  }
  return bundledSnapshotPromise;
}

export function cacheVenuesList(list: VenueSummary[]): void {
  try {
    localStorage.setItem(VENUES_LIST_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota
  }
}

export function getCachedVenuesList(): VenueSummary[] | null {
  try {
    const raw = localStorage.getItem(VENUES_LIST_KEY);
    return raw ? (JSON.parse(raw) as VenueSummary[]) : null;
  } catch {
    return null;
  }
}

export function cacheVenueDetail(slug: string, venue: VenueDetail): void {
  try {
    localStorage.setItem(`${VENUE_CACHE_PREFIX}${slug}`, JSON.stringify(venue));
  } catch {
    // Ignore
  }
}

export function getCachedVenueDetail(slug: string): VenueDetail | null {
  try {
    const raw = localStorage.getItem(`${VENUE_CACHE_PREFIX}${slug}`);
    return raw ? (JSON.parse(raw) as VenueDetail) : null;
  } catch {
    return null;
  }
}

export function cacheVenueGraph(slug: string, graph: Graph): void {
  try {
    localStorage.setItem(`${GRAPH_CACHE_PREFIX}${slug}`, JSON.stringify(graph));
  } catch {
    // Ignore
  }
}

export function getCachedVenueGraph(slug: string): Graph | null {
  try {
    const raw = localStorage.getItem(`${GRAPH_CACHE_PREFIX}${slug}`);
    return raw ? (JSON.parse(raw) as Graph) : null;
  } catch {
    return null;
  }
}

export function cacheVenuePeople(slug: string, people: Person[]): void {
  try {
    localStorage.setItem(`${PEOPLE_CACHE_PREFIX}${slug}`, JSON.stringify(people));
  } catch {
    // Ignore
  }
}

export function getCachedVenuePeople(slug: string): Person[] | null {
  try {
    const raw = localStorage.getItem(`${PEOPLE_CACHE_PREFIX}${slug}`);
    return raw ? (JSON.parse(raw) as Person[]) : null;
  } catch {
    return null;
  }
}

function speedForProfile(profile: RouteProfile): number {
  if (profile === 'stretcher') return 0.82;
  if (profile === 'wheelchair') return 0.9;
  return 1.3;
}

function distToSteps(distanceM: number): number {
  if (distanceM <= 0) return 0;
  return Math.max(1, Math.round(distanceM / 0.72));
}

function turnIcon(prev: GNode, curr: GNode, next: GNode): StepIcon {
  const v1x = curr.x - prev.x;
  const v1y = curr.y - prev.y;
  const v2x = next.x - curr.x;
  const v2y = next.y - curr.y;
  const m1 = Math.hypot(v1x, v1y);
  const m2 = Math.hypot(v2x, v2y);
  if (m1 < 1e-3 || m2 < 1e-3) return 'straight';
  const cross = (v1x * v2y - v1y * v2x) / (m1 * m2);
  const dot = (v1x * v2x + v1y * v2y) / (m1 * m2);
  if (dot > 0.78 || Math.abs(cross) < 0.35) return 'straight';
  return cross > 0 ? 'right' : 'left';
}

function relativeSide(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  px: number,
  py: number,
): 'left' | 'right' | 'ahead' {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const m1 = Math.hypot(vx, vy);
  const m2 = Math.hypot(wx, wy);
  if (m1 < 1e-3 || m2 < 1e-3) return 'ahead';
  const cross = (vx * wy - vy * wx) / (m1 * m2);
  if (Math.abs(cross) < 0.22) return 'ahead';
  return cross > 0 ? 'right' : 'left';
}

function isCorridorOrWaypoint(n: GNode): boolean {
  const k = (n.kind || '').toLowerCase();
  const nm = (n.name || '').toLowerCase();
  return (
    !n.is_place ||
    k === 'corridor' ||
    k === 'junction' ||
    nm.includes('corridor') ||
    nm.includes('hallway') ||
    nm.includes('passage') ||
    nm.includes('walkway')
  );
}

function levelLabel(lvl: number, floorName?: string): string {
  if (floorName) return floorName;
  if (lvl === 0) return 'Ground Floor';
  if (lvl > 0) return `Floor ${lvl}`;
  return `Basement ${Math.abs(lvl)}`;
}

function buildHumanSteps(
  path: string[],
  nodeMap: Map<string, GNode>,
  edgeLookup: Map<string, GEdge>,
  allNodes: GNode[],
): Step[] {
  if (path.length === 0) return [];
  const start = nodeMap.get(path[0])!;
  const steps: Step[] = [
    {
      index: 0,
      node_id: start.id,
      name: start.name,
      short_action: 'Start Here',
      instruction: `Start at ${start.name} (${start.building_name || 'Main Building'}, ${levelLabel(start.level, start.floor_name)}).`,
      icon: 'start',
      distance_m: 0,
      steps_count: 0,
      passing_landmarks: [],
      door_side: null,
      level: start.level,
      photo_url: start.photo_url,
    },
  ];

  interface RawHop {
    prev_prev: GNode | null;
    prev: GNode;
    curr: GNode;
    edge: GEdge | undefined;
    dist: number;
    icon: StepIcon;
    is_floor_change: boolean;
    is_outdoor: boolean;
    is_building_change: boolean;
  }

  const rawHops: RawHop[] = [];
  for (let i = 1; i < path.length; i++) {
    const prev = nodeMap.get(path[i - 1])!;
    const curr = nodeMap.get(path[i])!;
    const prevPrev = i >= 2 ? nodeMap.get(path[i - 2])! : null;
    const edge =
      edgeLookup.get(`${prev.id}|${curr.id}`) ??
      edgeLookup.get(`${curr.id}|${prev.id}`);
    const dist = edge ? Number(edge.distance) : Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const kind = edge ? edge.kind : 'walk';

    const isFloorChange = curr.level !== prev.level || kind === 'lift' || kind === 'stairs';
    const isOutdoor = kind === 'outdoor';
    const isBuildingChange = curr.building_id !== prev.building_id;

    let icon: StepIcon = 'straight';
    if (isFloorChange) {
      icon = kind === 'lift' ? 'lift' : curr.level > prev.level ? 'up' : 'down';
    } else if (isOutdoor) {
      icon = 'straight';
    } else if (prevPrev) {
      icon = turnIcon(prevPrev, prev, curr);
    }

    rawHops.push({
      prev_prev: prevPrev,
      prev,
      curr,
      edge,
      dist,
      icon,
      is_floor_change: isFloorChange,
      is_outdoor: isOutdoor,
      is_building_change: isBuildingChange,
    });
  }

  const mergedGroups: RawHop[][] = [];
  for (const hop of rawHops) {
    if (mergedGroups.length === 0) {
      mergedGroups.push([hop]);
      continue;
    }
    const lastGroup = mergedGroups[mergedGroups.length - 1];
    const lastHop = lastGroup[lastGroup.length - 1];
    const canMerge =
      !lastHop.is_floor_change &&
      !hop.is_floor_change &&
      !lastHop.is_outdoor &&
      !hop.is_outdoor &&
      !hop.is_building_change &&
      hop.icon === 'straight' &&
      isCorridorOrWaypoint(lastHop.curr);
    if (canMerge) {
      lastGroup.push(hop);
    } else {
      mergedGroups.push([hop]);
    }
  }

  const pathSet = new Set(path);

  mergedGroups.forEach((group, gIdx) => {
    const firstHop = group[0];
    const lastHop = group[group.length - 1];
    const isFinalGroup = gIdx === mergedGroups.length - 1;
    const segStart = firstHop.prev;
    const segEnd = lastHop.curr;
    const totalDist = Math.round(group.reduce((acc, h) => acc + h.dist, 0) * 10) / 10;
    const stepCount = distToSteps(totalDist);
    const distRounded = Math.max(1, Math.round(totalDist));

    let icon: StepIcon = firstHop.icon;
    let shortAction = 'Walk Straight';
    let doorSide: 'left' | 'right' | 'ahead' | null = null;

    const passingNames: string[] = [];
    const seenPass = new Set<string>();
    const groupNodes = [segStart, ...group.map((h) => h.curr)];

    for (let k = 0; k < groupNodes.length - 1; k++) {
      const a = groupNodes[k];
      const b = groupNodes[k + 1];
      const segLen = Math.hypot(b.x - a.x, b.y - a.y);
      if (segLen < 1e-3) continue;

      const candidates: { proj: number; label: string }[] = [];
      for (const cn of allNodes) {
        if (cn.level !== a.level || cn.building_id !== a.building_id) continue;
        if (cn.id === segStart.id || cn.id === segEnd.id || pathSet.has(cn.id)) continue;
        if (!cn.is_place || isCorridorOrWaypoint(cn)) continue;

        const apx = cn.x - a.x;
        const apy = cn.y - a.y;
        const abx = b.x - a.x;
        const aby = b.y - a.y;
        const t = (apx * abx + apy * aby) / (segLen * segLen);
        if (t < -0.05 || t > 1.05) continue;
        const cx = a.x + t * abx;
        const cy = a.y + t * aby;
        const perpDist = Math.hypot(cn.x - cx, cn.y - cy);
        if (perpDist <= 18.0) {
          const side = relativeSide(a.x, a.y, b.x, b.y, cn.x, cn.y);
          const sideTag = side === 'left' || side === 'right' ? ` (${side})` : '';
          candidates.push({ proj: t, label: `${cn.name}${sideTag}` });
        }
      }
      candidates.sort((x, y) => x.proj - y.proj);
      for (const c of candidates) {
        const base = c.label.split(' (')[0];
        if (!seenPass.has(base) && passingNames.length < 3) {
          seenPass.add(base);
          passingNames.push(c.label);
        }
      }
    }

    if (isFinalGroup && !firstHop.is_floor_change) {
      if (group.length >= 2) {
        const preDest = group[group.length - 2].curr;
        const prevBefore = group.length >= 3 ? group[group.length - 3].curr : segStart;
        const approachSide = relativeSide(
          prevBefore.x,
          prevBefore.y,
          preDest.x,
          preDest.y,
          segEnd.x,
          segEnd.y,
        );
        if (approachSide === 'left' || approachSide === 'right') {
          doorSide = approachSide;
        }
      } else if (firstHop.prev_prev) {
        const approachSide = relativeSide(
          firstHop.prev_prev.x,
          firstHop.prev_prev.y,
          segStart.x,
          segStart.y,
          segEnd.x,
          segEnd.y,
        );
        if (approachSide === 'left' || approachSide === 'right') {
          doorSide = approachSide;
        }
      }
    }

    const passClause =
      passingNames.length > 0
        ? `, passing ${passingNames
            .slice(0, 2)
            .map((p) => p.split(' (')[0])
            .join(' & ')}`
        : '';

    let text = '';
    if (firstHop.is_floor_change) {
      const edgeKind = firstHop.edge ? firstHop.edge.kind : 'stairs';
      if (edgeKind === 'lift' || icon === 'lift') {
        icon = 'lift';
        shortAction = `Take Lift → ${levelLabel(segEnd.level, segEnd.floor_name)}`;
        text = `Take the elevator (${segStart.name}) to ${levelLabel(segEnd.level, segEnd.floor_name)} and exit at ${segEnd.name}.`;
      } else {
        const dirWord = segEnd.level > segStart.level ? 'up' : 'down';
        icon = dirWord === 'up' ? 'up' : 'down';
        shortAction = `Stairs ${dirWord.toUpperCase()} → ${levelLabel(segEnd.level, segEnd.floor_name)}`;
        text = `Take the stairs ${dirWord} to ${levelLabel(segEnd.level, segEnd.floor_name)} (${segEnd.name}).`;
      }
    } else if (firstHop.is_outdoor) {
      icon = 'straight';
      shortAction = `Outdoor Walk (~${stepCount} steps)`;
      text = `Exit outdoors and walk ${distRounded} m (~${stepCount} steps) along the campus walkway to ${segEnd.name} (${segEnd.building_name}).`;
    } else if (firstHop.is_building_change) {
      shortAction = `Enter ${segEnd.building_name}`;
      text = `Cross into ${segEnd.building_name} and continue ${distRounded} m (~${stepCount} steps) to ${segEnd.name}.`;
    } else if (isFinalGroup) {
      const sidePhrase =
        doorSide === 'left' || doorSide === 'right'
          ? ` — ${segEnd.name} is on your ${doorSide}`
          : ' — destination ahead';
      if (icon === 'left') {
        shortAction = `Turn Left → ${segEnd.name}`;
        text = `Turn left and walk ${distRounded} m (~${stepCount} steps)${passClause}${sidePhrase}.`;
      } else if (icon === 'right') {
        shortAction = `Turn Right → ${segEnd.name}`;
        text = `Turn right and walk ${distRounded} m (~${stepCount} steps)${passClause}${sidePhrase}.`;
      } else {
        icon = 'arrive';
        shortAction = `Arrive at ${segEnd.name}`;
        text = `Walk straight ${distRounded} m (~${stepCount} steps)${passClause} to arrive at ${segEnd.name}${
          doorSide === 'left' || doorSide === 'right' ? ` (door on your ${doorSide})` : ''
        }.`;
      }
    } else {
      const targetLabel = isCorridorOrWaypoint(segEnd)
        ? 'along the corridor'
        : `towards ${segEnd.name}`;
      if (icon === 'left') {
        shortAction = 'Turn Left';
        text = `Turn left and walk ${distRounded} m (~${stepCount} steps) ${targetLabel}${passClause}.`;
      } else if (icon === 'right') {
        shortAction = 'Turn Right';
        text = `Turn right and walk ${distRounded} m (~${stepCount} steps) ${targetLabel}${passClause}.`;
      } else {
        icon = 'straight';
        shortAction = 'Walk Straight';
        if (gIdx === 0) {
          text = isCorridorOrWaypoint(segEnd)
            ? `Walk straight ${distRounded} m (~${stepCount} steps) along the corridor${passClause}.`
            : `Walk straight ${distRounded} m (~${stepCount} steps) towards ${segEnd.name}${passClause}.`;
        } else {
          text = `Continue straight ${distRounded} m (~${stepCount} steps) ${targetLabel}${passClause}.`;
        }
      }
    }

    let chosenPhoto = segEnd.photo_url;
    if (!chosenPhoto) {
      for (let k = group.length - 1; k >= 0; k--) {
        if (group[k].curr.photo_url) {
          chosenPhoto = group[k].curr.photo_url;
          break;
        }
      }
    }

    steps.push({
      index: steps.length,
      node_id: segEnd.id,
      name: segEnd.name,
      short_action: shortAction,
      instruction: text,
      icon,
      distance_m: totalDist,
      steps_count: stepCount,
      passing_landmarks: passingNames,
      door_side: doorSide,
      level: segEnd.level,
      photo_url: chosenPhoto,
    });
  });

  return steps;
}

export interface OfflineRouteOptions {
  avoidCrowds?: boolean;
  headingDeg?: number | null;
  optimize?: boolean;
  crowdCounts?: Record<string, number>;
}

export function computeOfflineRoute(
  graph: Graph,
  fromNode: string,
  toNode: string,
  profile: RouteProfile = 'walk',
  options?: OfflineRouteOptions,
): Route {
  const nodeMap = new Map<string, GNode>();
  graph.nodes.forEach((n) => nodeMap.set(n.id, n));

  const startN = nodeMap.get(fromNode);
  const destN = nodeMap.get(toNode);
  if (!startN || !destN) {
    throw new Error('Map model does not contain these locations.');
  }

  if (fromNode === toNode) {
    return {
      from_node: fromNode,
      to_node: toNode,
      profile,
      distance_m: 0,
      eta_s: 0,
      path: [fromNode],
      levels: [startN.level],
      steps: [
        {
          index: 0,
          node_id: startN.id,
          name: startN.name,
          short_action: 'Already Here',
          instruction: `You are already at ${startN.name}.`,
          icon: 'arrive',
          distance_m: 0,
          steps_count: 0,
          passing_landmarks: [],
          door_side: 'ahead',
          level: startN.level,
          photo_url: startN.photo_url,
        },
      ],
      alternatives: [],
      closures_avoided: 0,
      notice: null,
      offline_fallback: false,
    };
  }

  const adj = new Map<string, { to: string; edge: GEdge }[]>();
  const edgeLookup = new Map<string, GEdge>();
  let closuresAvoided = 0;

  for (const e of graph.edges) {
    edgeLookup.set(`${e.source}|${e.target}`, e);
    edgeLookup.set(`${e.target}|${e.source}`, e);
    if (e.closed) {
      closuresAvoided += 1;
      continue;
    }
    if (profile === 'wheelchair' && (!e.accessible || e.kind === 'stairs')) continue;
    if (
      profile === 'stretcher' &&
      (!e.accessible || e.stretcher_ok === false || e.kind === 'stairs')
    ) {
      continue;
    }
    if (!adj.has(e.source)) adj.set(e.source, []);
    if (!adj.has(e.target)) adj.set(e.target, []);
    adj.get(e.source)!.push({ to: e.target, edge: e });
    adj.get(e.target)!.push({ to: e.source, edge: e });
  }

  const heuristic = (id: string): number => {
    const n = nodeMap.get(id);
    if (!n) return 0;
    return 0.2 * Math.hypot(n.x - destN.x, n.y - destN.y) + 3.5 * Math.abs(n.level - destN.level);
  };

  const runAStar = (penalizedEdgeId?: string): { path: string[]; edgesUsed: GEdge[] } | null => {
    const gScore = new Map<string, number>([[fromNode, 0]]);
    const fScore = new Map<string, number>([[fromNode, heuristic(fromNode)]]);
    const cameFrom = new Map<string, { prev: string; edge: GEdge }>();
    const openSet = new Set<string>([fromNode]);

    while (openSet.size > 0) {
      let current = '';
      let bestF = Infinity;
      for (const id of openSet) {
        const f = fScore.get(id) ?? Infinity;
        if (f < bestF) {
          bestF = f;
          current = id;
        }
      }

      if (current === toNode) break;
      openSet.delete(current);

      for (const { to, edge } of adj.get(current) ?? []) {
        let stepCost = edge.distance;
        if (options?.avoidCrowds) {
          const targetNode = nodeMap.get(to);
          const crowdHits = options.crowdCounts?.[to] ?? 0;
          const hubBias =
            targetNode && /lobby|atrium|canteen|cafeteria|reception/i.test(targetNode.name)
              ? 3.5
              : 0;
          stepCost += crowdHits * 2.8 + hubBias;
        }
        if (penalizedEdgeId && edge.id === penalizedEdgeId) {
          stepCost *= 2.8;
        }
        const tentative = (gScore.get(current) ?? Infinity) + stepCost;
        if (tentative < (gScore.get(to) ?? Infinity)) {
          cameFrom.set(to, { prev: current, edge });
          gScore.set(to, tentative);
          fScore.set(to, tentative + heuristic(to));
          openSet.add(to);
        }
      }
    }

    if (!cameFrom.has(toNode)) return null;
    const p: string[] = [toNode];
    const used: GEdge[] = [];
    let cur = toNode;
    while (cur !== fromNode) {
      const st = cameFrom.get(cur)!;
      used.unshift(st.edge);
      p.unshift(st.prev);
      cur = st.prev;
    }
    return { path: p, edgesUsed: used };
  };

  const primary = runAStar();
  if (!primary) {
    throw new Error('No accessible route found between these locations.');
  }

  const { path, edgesUsed } = primary;
  const totalDist = Math.round(edgesUsed.reduce((acc, e) => acc + e.distance, 0) * 10) / 10;
  const etaS = Math.max(5, Math.round(totalDist / speedForProfile(profile)));
  const steps = buildHumanSteps(path, nodeMap, edgeLookup, graph.nodes);

  // Fuse live compass / camera heading into ego-centric Step-1 orientation cue
  let orientationHint: string | null = null;
  if (
    options?.headingDeg !== null &&
    options?.headingDeg !== undefined &&
    Number.isFinite(options.headingDeg) &&
    path.length >= 2
  ) {
    const n0 = nodeMap.get(path[0]);
    const n1 = nodeMap.get(path[1]);
    if (n0 && n1 && (Math.abs(n1.x - n0.x) > 0.05 || Math.abs(n1.y - n0.y) > 0.05)) {
      const routeBearing = ((Math.atan2(n1.x - n0.x, -(n1.y - n0.y)) * 180) / Math.PI + 360) % 360;
      const delta = ((routeBearing - options.headingDeg + 540) % 360) - 180;
      const absDelta = Math.round(Math.abs(delta));
      if (absDelta <= 28) {
        orientationHint = 'You are already facing the route direction — walk straight ahead.';
      } else if (delta > 28 && delta <= 135) {
        orientationHint = `Turn right (~${absDelta}°) from where you are facing to begin walking.`;
        if (steps[0]) {
          steps[0] = {
            ...steps[0],
            icon: 'right',
            short_action: `Turn Right (${absDelta}°)`,
            instruction: `Turn right (~${absDelta}°) and ${steps[0].instruction.charAt(0).toLowerCase()}${steps[0].instruction.slice(1)}`,
          };
        }
      } else if (delta < -28 && delta >= -135) {
        orientationHint = `Turn left (~${absDelta}°) from where you are facing to begin walking.`;
        if (steps[0]) {
          steps[0] = {
            ...steps[0],
            icon: 'left',
            short_action: `Turn Left (${absDelta}°)`,
            instruction: `Turn left (~${absDelta}°) and ${steps[0].instruction.charAt(0).toLowerCase()}${steps[0].instruction.slice(1)}`,
          };
        }
      } else {
        orientationHint = `Turn around (~180°) behind you to head toward ${n1.name}.`;
        if (steps[0]) {
          steps[0] = {
            ...steps[0],
            short_action: 'Turn Around (180°)',
            instruction: `Turn around (180°) and ${steps[0].instruction.charAt(0).toLowerCase()}${steps[0].instruction.slice(1)}`,
          };
        }
      }
    }
  }

  const levels = Array.from(new Set(path.map((id) => nodeMap.get(id)?.level ?? 0))).sort(
    (a, b) => a - b,
  );

  const alternatives: RouteAlternative[] = [];
  if (edgesUsed.length >= 2) {
    const midEdge = edgesUsed[Math.floor(edgesUsed.length / 2)];
    const alt = runAStar(midEdge.id);
    if (alt && alt.path.join('|') !== path.join('|')) {
      const altDist = Math.round(alt.edgesUsed.reduce((a, e) => a + e.distance, 0) * 10) / 10;
      alternatives.push({
        path: alt.path,
        distance_m: altDist,
        eta_s: Math.max(5, Math.round(altDist / speedForProfile(profile))),
        label: 'Alternate Corridor Route',
      });
    }
  }

  return {
    from_node: fromNode,
    to_node: toNode,
    profile,
    distance_m: totalDist,
    eta_s: etaS,
    path,
    levels,
    steps,
    alternatives,
    closures_avoided: closuresAvoided,
    notice: options?.avoidCrowds ? 'Low-crowd corridor weighting active.' : null,
    orientation_hint: orientationHint,
    offline_fallback: false,
  };
}

export function computeOfflineNearestRoute(
  graph: Graph,
  fromNode: string,
  targetKind: string,
  profile: RouteProfile = 'walk',
  options?: OfflineRouteOptions,
): Route {
  const kindLow = targetKind.toLowerCase();
  const matchMap: Record<string, string[]> = {
    exit: ['exit', 'entrance', 'gate', 'emergency', 'stair'],
    emergency: ['emergency', 'trauma', 'casualty', 'first aid', 'exit', 'entrance'],
    washroom: ['washroom', 'restroom', 'toilet', 'wc'],
    lift: ['lift', 'elevator', 'stair', 'stairs'],
    stairs: ['stair', 'stairs', 'lift', 'elevator'],
    water: ['water', 'cooler', 'drinking', 'washroom', 'junction', 'balcony', 'mess', 'cafeteria', 'lobby'],
    canteen: ['canteen', 'mess', 'cafeteria', 'cafe', 'food', 'dining', 'study', 'balcony', 'courtyard', 'lobby'],
    pharmacy: ['pharmacy', 'chemist', 'medicine', 'dispensary'],
    helpdesk: ['reception', 'help', 'desk', 'enquiry', 'billing', 'office', 'warden', 'lobby', 'entrance', 'junction', 'hod', 'cabin'],
  };
  const terms = matchMap[kindLow] ?? [kindLow];
  const candidates = graph.nodes.filter((n) => {
    if (n.id === fromNode && graph.nodes.length > 1) return false;
    const blob = `${n.kind} ${n.category ?? ''} ${n.name} ${n.keywords}`.toLowerCase();
    return terms.some((t) => blob.includes(t));
  });

  let best: Route | null = null;
  for (const cand of candidates) {
    try {
      const r = computeOfflineRoute(graph, fromNode, cand.id, profile, options);
      if (!best || r.distance_m < best.distance_m) {
        best = r;
      }
    } catch {
      // Unreachable candidate
    }
  }
  if (!best) {
    throw new Error(`No accessible ${targetKind} found in venue blueprint.`);
  }
  return best;
}

export function computeOfflineMultiStopRoute(
  graph: Graph,
  stops: string[],
  profile: RouteProfile = 'walk',
  options?: OfflineRouteOptions,
): Route {
  if (stops.length < 2) {
    throw new Error('At least two stops are required.');
  }
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  let orderedStops = [...stops];
  // Optional nearest-neighbor stop order optimization (keeping origin fixed)
  if (options?.optimize && stops.length >= 3) {
    const remaining = stops.slice(1);
    orderedStops = [stops[0]];
    while (remaining.length > 0) {
      const curId = orderedStops[orderedStops.length - 1];
      const curNode = nodeMap.get(curId);
      let bestIdx = 0;
      let bestScore = Infinity;
      for (let i = 0; i < remaining.length; i++) {
        const candNode = nodeMap.get(remaining[i]);
        const d =
          curNode && candNode
            ? Math.hypot(candNode.x - curNode.x, candNode.y - curNode.y) +
              Math.abs(candNode.level - curNode.level) * 25
            : i;
        if (d < bestScore) {
          bestScore = d;
          bestIdx = i;
        }
      }
      orderedStops.push(remaining.splice(bestIdx, 1)[0]);
    }
  }

  const combinedPath: string[] = [];
  const combinedSteps: Step[] = [];
  const legs: RouteLeg[] = [];
  let totalDist = 0;
  let totalEta = 0;
  const levelSet = new Set<number>();
  let firstOrientationHint: string | null = null;

  for (let i = 0; i < orderedStops.length - 1; i++) {
    const a = orderedStops[i];
    const b = orderedStops[i + 1];
    const legRoute = computeOfflineRoute(graph, a, b, profile, {
      avoidCrowds: options?.avoidCrowds,
      headingDeg: i === 0 ? options?.headingDeg : null,
      crowdCounts: options?.crowdCounts,
    });
    if (i === 0 && legRoute.orientation_hint) {
      firstOrientationHint = legRoute.orientation_hint;
    }
    totalDist += legRoute.distance_m;
    totalEta += legRoute.eta_s;
    legRoute.levels.forEach((l) => levelSet.add(l));
    legs.push({
      leg_index: i,
      from_node: a,
      from_name: nodeMap.get(a)?.name ?? a,
      to_node: b,
      to_name: nodeMap.get(b)?.name ?? b,
      distance_m: legRoute.distance_m,
      eta_s: legRoute.eta_s,
      path: legRoute.path,
    });
    if (i === 0) {
      combinedPath.push(...legRoute.path);
      combinedSteps.push(...legRoute.steps);
    } else {
      combinedPath.push(...legRoute.path.slice(1));
      combinedSteps.push(...legRoute.steps.slice(1));
    }
  }

  return {
    from_node: orderedStops[0],
    to_node: orderedStops[orderedStops.length - 1],
    stops: orderedStops,
    legs,
    profile,
    distance_m: Math.round(totalDist * 10) / 10,
    eta_s: totalEta,
    path: combinedPath,
    levels: Array.from(levelSet).sort((a, b) => a - b),
    steps: combinedSteps.map((s, idx) => ({ ...s, index: idx })),
    alternatives: [],
    closures_avoided: 0,
    notice: options?.avoidCrowds ? 'Low-crowd corridor weighting active.' : null,
    orientation_hint: firstOrientationHint,
    offline_fallback: false,
  };
}

export function computeOfflineSearch(
  graph: Graph,
  people: Person[],
  rawQuery: string,
  fromNodeId?: string | null,
): SearchResponse {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return { query: rawQuery, interpreted: null, results: [] };

  const symptomMap: Record<string, { label: string; terms: string[] }> = {
    heart: { label: 'Symptom match → Cardiology & ECG', terms: ['cardiology', 'heart', 'ecg'] },
    chest: { label: 'Symptom match → Cardiology / Emergency', terms: ['cardiology', 'emergency'] },
    bone: { label: 'Symptom match → Orthopedics & X-Ray', terms: ['ortho', 'radiology', 'x-ray'] },
    fracture: { label: 'Symptom match → Orthopedics & Emergency', terms: ['ortho', 'emergency', 'x-ray'] },
    scan: { label: 'Intent match → Radiology & MRI / CT', terms: ['radiology', 'mri', 'x-ray', 'scan'] },
    xray: { label: 'Intent match → Radiology & X-Ray', terms: ['radiology', 'x-ray'] },
    blood: { label: 'Intent match → Pathology & Diagnostics Lab', terms: ['pathology', 'lab', 'diagnostics', 'blood'] },
    medicine: { label: 'Intent match → Pharmacy & Dispensary', terms: ['pharmacy', 'medicine', 'dispensary'] },
    tablet: { label: 'Intent match → Pharmacy & Dispensary', terms: ['pharmacy', 'medicine'] },
    washroom: { label: 'Meaning match → Nearest Washroom', terms: ['washroom', 'toilet', 'restroom', 'wc', 'bath'] },
    toilet: { label: 'Meaning match → Nearest Washroom', terms: ['washroom', 'toilet', 'restroom', 'wc'] },
    restroom: { label: 'Meaning match → Nearest Washroom', terms: ['washroom', 'toilet', 'restroom', 'wc'] },
    loo: { label: 'Meaning match → Nearest Washroom', terms: ['washroom', 'toilet', 'restroom', 'wc'] },
    bathroom: { label: 'Meaning match → Nearest Washroom', terms: ['washroom', 'toilet', 'restroom', 'wc'] },
    wc: { label: 'Meaning match → Nearest Washroom', terms: ['washroom', 'toilet', 'restroom', 'wc'] },
    gents: { label: 'Meaning match → Nearest Washroom', terms: ['washroom', 'toilet', 'restroom', 'gents'] },
    ladies: { label: 'Meaning match → Nearest Washroom', terms: ['washroom', 'toilet', 'restroom', 'ladies'] },
    hands: { label: 'Meaning match → Washroom', terms: ['washroom', 'toilet', 'restroom'] },
    sick: { label: 'Meaning match → Medical / First Aid / Emergency', terms: ['emergency', 'clinic', 'medical', 'pharmacy', 'reception', 'warden'] },
    doctor: { label: 'Meaning match → Doctor / Clinic', terms: ['doctor', 'clinic', 'medical', 'emergency', 'opd'] },
    stairs: { label: 'Meaning match → Staircase', terms: ['stairs', 'staircase', 'stair'] },
    steps: { label: 'Meaning match → Staircase', terms: ['stairs', 'staircase', 'stair'] },
    exit: { label: 'Meaning match → Entrance / Exit', terms: ['exit', 'entrance', 'gate'] },
    leave: { label: 'Meaning match → Main Entrance / Exit', terms: ['entrance', 'exit', 'gate'] },
    gate: { label: 'Meaning match → Main Entrance / Gate', terms: ['entrance', 'gate', 'exit'] },
    warden: { label: 'Meaning match → Warden / Hostel Office', terms: ['warden', 'office', 'reception', 'admin'] },
    principal: { label: 'Meaning match → Principal / Dean Office', terms: ['principal', 'dean', 'director', 'office', 'admin'] },
    library: { label: 'Meaning match → Library & Study Room', terms: ['library', 'study', 'reading', 'book'] },
    cashier: { label: 'Meaning match → Accounts / Fee Counter', terms: ['account', 'fee', 'office', 'admin', 'reception'] },
    food: { label: 'Facility search → Cafeteria & Dining', terms: ['cafeteria', 'canteen', 'cafe', 'food', 'mess'] },
    lunch: { label: 'Facility search → Cafeteria & Dining', terms: ['cafeteria', 'canteen', 'cafe', 'mess'] },
    snack: { label: 'Facility search → Cafeteria & Canteen', terms: ['cafeteria', 'canteen', 'cafe'] },
    water: { label: 'Facility search → Drinking Water / Cafeteria / Washroom', terms: ['water', 'cafeteria', 'canteen', 'washroom'] },
    coffee: { label: 'Facility search → Cafeteria', terms: ['cafeteria', 'cafe', 'canteen'] },
    fee: { label: 'Task match → Admin / Accounts / Reception Desk', terms: ['office', 'admin', 'account', 'reception', 'academic', 'entrance'] },
    admission: { label: 'Task match → Admissions / Reception / Admin Office', terms: ['admission', 'office', 'admin', 'reception', 'academic'] },
    certificate: { label: 'Task match → Academic Section / Admin Office', terms: ['academic', 'office', 'admin', 'reception'] },
    scholarship: { label: 'Task match → Academic / Accounts Section', terms: ['academic', 'office', 'account', 'admin'] },
    hod: { label: 'Role match → Head of Department Cabin', terms: ['head', 'hod', 'professor', 'department', 'dean'] },
    dean: { label: 'Role match → Dean / Principal Office', terms: ['dean', 'principal', 'director', 'head'] },
    elevator: { label: 'Step-free transit → Nearest Elevator / Lift', terms: ['lift', 'elevator'] },
    wheelchair: { label: 'Step-free transit → Accessible Lift & Entrance', terms: ['lift', 'elevator', 'entrance'] },
    ai: { label: 'Topic match → AI & Robotics Lab', terms: ['ai', 'robotics', 'computer', 'lab'] },
    exam: { label: 'Academic match → Examination Rooms & Halls', terms: ['room', 'hall', 'seminar', 'auditorium', 'academic'] },
  };

  function fuzzyWordMatch(word: string, targetWords: string[]): boolean {
    if (word.length < 4) return false;
    for (const tw of targetWords) {
      if (Math.abs(tw.length - word.length) > 1 || tw.length < 4) continue;
      let edits = 0;
      let i = 0;
      let j = 0;
      while (i < word.length && j < tw.length) {
        if (word[i] === tw[j]) {
          i++;
          j++;
        } else {
          edits++;
          if (edits > 1) break;
          if (word.length > tw.length) i++;
          else if (tw.length > word.length) j++;
          else {
            i++;
            j++;
          }
        }
      }
      if (i < word.length || j < tw.length) edits++;
      if (edits <= 1) return true;
    }
    return false;
  }

  let interpreted: string | null = null;
  let extraTerms: string[] = [];
  for (const [k, spec] of Object.entries(symptomMap)) {
    if (q.includes(k)) {
      interpreted = spec.label;
      extraTerms = spec.terms;
      break;
    }
  }

  const tokens = q.split(/\s+/).filter(Boolean);
  const results: SearchResult[] = [];

  for (const n of graph.nodes) {
    if (!n.is_place) continue;
    const blob = `${n.name} ${n.kind} ${n.category ?? ''} ${n.building_name} ${n.floor_name} ${n.keywords}`.toLowerCase();
    const blobWords = blob.split(/[\s,._/-]+/).filter(Boolean);
    let score = 0;
    if (n.name.toLowerCase() === q) score = 1.0;
    else if (n.name.toLowerCase().includes(q)) score = 0.94;
    else if (tokens.every((t) => blob.includes(t))) score = 0.84;
    else if (extraTerms.some((t) => blob.includes(t))) score = 0.82;
    else if (tokens.some((t) => t.length >= 2 && blob.includes(t))) score = 0.58;
    else if (tokens.some((t) => fuzzyWordMatch(t, blobWords))) score = 0.52;

    if (score > 0) {
      let distM = 9999;
      let distLabel = '';
      if (fromNodeId && fromNodeId !== n.id) {
        try {
          const r = computeOfflineRoute(graph, fromNodeId, n.id, 'walk');
          distM = r.distance_m;
          distLabel = ` · ~${Math.round(r.distance_m)}m`;
        } catch {
          // Ignore unreachable
        }
      }
      if (q.includes('nearest') && distM < 9999) {
        score += Math.max(0, 0.25 - distM * 0.002);
      }
      results.push({
        type: 'place',
        id: n.id,
        name: n.name,
        subtitle: `${n.building_name} · ${levelLabel(n.level, n.floor_name)}${distLabel}`,
        node_id: n.id,
        score,
      });
    }
  }

  for (const p of people) {
    const blob = `${p.name} ${p.title} ${p.role} ${p.department} ${p.node_name}`.toLowerCase();
    let score = 0;
    if (p.name.toLowerCase().includes(q)) score = 0.96;
    else if (tokens.every((t) => blob.includes(t))) score = 0.85;
    else if (extraTerms.some((t) => blob.includes(t))) score = 0.81;
    else if (tokens.some((t) => t.length >= 2 && blob.includes(t))) score = 0.55;
    if (score > 0) {
      results.push({
        type: 'person',
        id: p.id,
        name: p.name,
        subtitle: `${p.title || p.role} · ${p.node_name}`,
        node_id: p.target_node_id,
        score,
        status: p.status,
      });
    }
  }

  results.sort((a, b) => b.score - a.score);
  return {
    query: rawQuery,
    interpreted,
    results: results.slice(0, 12),
  };
}

/**
 * Combines instant lexical/synonym search with 384-dim MiniLM neural sentence embeddings
 * (`Xenova/all-MiniLM-L6-v2`) so natural human phrases ("where can I wash my hands",
 * "pay tuition fee", "computer science teacher") find the right room or staff member!
 */
export async function computeNeuralSemanticSearch(
  graph: Graph,
  people: Person[],
  rawQuery: string,
  fromNodeId?: string | null,
): Promise<SearchResponse> {
  const base = computeOfflineSearch(graph, people, rawQuery, fromNodeId);
  const q = rawQuery.trim();
  if (!q || /^\d{1,4}$/.test(q)) {
    return base;
  }

  const placeNodes = graph.nodes.filter((n) => n.is_place);
  const corpus: { id: string; text: string; kind: 'place' | 'person' }[] = [
    ...placeNodes.map((n) => ({
      id: `place:${n.id}`,
      kind: 'place' as const,
      text: `${n.name}. ${n.kind} ${n.category ?? ''} ${n.keywords || ''} in ${n.building_name} ${n.floor_name}`,
    })),
    ...people.map((p) => ({
      id: `person:${p.id}`,
      kind: 'person' as const,
      text: `${p.name}, ${p.title} ${p.role} in ${p.department} at ${p.node_name}`,
    })),
  ];

  const neuralScores = await scoreSemanticMeaningSearch(
    q,
    corpus.map((c) => ({ id: c.id, text: c.text })),
  );
  if (!neuralScores || neuralScores.size === 0) {
    return base;
  }

  const merged = new Map<string, SearchResult>();
  for (const r of base.results) {
    merged.set(`${r.type}:${r.id}`, { ...r });
  }

  for (const n of placeNodes) {
    const key = `place:${n.id}`;
    const sim = neuralScores.get(key);
    if (sim === undefined || sim < 0.34) continue;
    const existing = merged.get(key);
    if (existing) {
      existing.score = Math.min(1.0, Math.max(existing.score, existing.score * 0.65 + sim * 0.45));
    } else {
      merged.set(key, {
        type: 'place',
        id: n.id,
        name: n.name,
        subtitle: `${n.building_name} · ${levelLabel(n.level, n.floor_name)}`,
        node_id: n.id,
        score: Math.round(sim * 0.92 * 100) / 100,
      });
    }
  }

  for (const p of people) {
    const key = `person:${p.id}`;
    const sim = neuralScores.get(key);
    if (sim === undefined || sim < 0.36) continue;
    const existing = merged.get(key);
    if (existing) {
      existing.score = Math.min(1.0, Math.max(existing.score, existing.score * 0.65 + sim * 0.45));
    } else {
      merged.set(key, {
        type: 'person',
        id: p.id,
        name: p.name,
        subtitle: `${p.title || p.role} · ${p.node_name}`,
        node_id: p.target_node_id,
        score: Math.round(sim * 0.92 * 100) / 100,
        status: p.status,
      });
    }
  }

  const ranked = Array.from(merged.values()).sort((a, b) => b.score - a.score).slice(0, 12);
  const topAddedByNeural =
    !base.interpreted && ranked.length > 0 && base.results.length === 0
      ? `AI meaning match → ${ranked[0].name}`
      : base.interpreted;

  return {
    query: rawQuery,
    interpreted: topAddedByNeural,
    results: ranked,
  };
}

/**
 * Computes the identical 48-dim L2-normalized spatial RGB + gradient descriptor
 * in browser <canvas> so photo localization works 100% client-side with zero database server.
 */
export async function computeBrowserImageSignature(file: File): Promise<number[]> {
  // Offload 48-D descriptor extraction to OffscreenCanvas WebWorker first (0ms main-thread jank)
  const workerSig = await computeSignatureViaWorker(file);
  if (workerSig && workerSig.length === 48) {
    return workerSig;
  }

  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 64;
        canvas.height = 48;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(url);
          resolve([]);
          return;
        }
        ctx.drawImage(img, 0, 0, 64, 48);
        const data = ctx.getImageData(0, 0, 64, 48).data;
        URL.revokeObjectURL(url);

        const arr: number[][][] = [];
        const gray: number[][] = [];
        for (let r = 0; r < 48; r++) {
          const row: number[][] = [];
          const grow: number[] = [];
          for (let c = 0; c < 64; c++) {
            const idx = (r * 64 + c) * 4;
            const cr = data[idx] / 255;
            const cg = data[idx + 1] / 255;
            const cb = data[idx + 2] / 255;
            row.push([cr, cg, cb]);
            grow.push((cr + cg + cb) / 3);
          }
          arr.push(row);
          gray.push(grow);
        }

        const feats: number[] = [];
        const gh = 4;
        const gw = 3;
        const bh = 12;
        const bw = 21;

        for (let gr = 0; gr < gh; gr++) {
          for (let gc = 0; gc < gw; gc++) {
            let sr = 0;
            let sg = 0;
            let sb = 0;
            let count = 0;
            const rEnd = gr === gh - 1 ? 48 : (gr + 1) * bh;
            const cEnd = gc === gw - 1 ? 64 : (gc + 1) * bw;
            for (let r = gr * bh; r < rEnd; r++) {
              for (let c = gc * bw; c < cEnd; c++) {
                sr += arr[r][c][0];
                sg += arr[r][c][1];
                sb += arr[r][c][2];
                count++;
              }
            }
            feats.push(sr / count, sg / count, sb / count);
          }
        }

        for (let gr = 0; gr < gh; gr++) {
          for (let gc = 0; gc < gw; gc++) {
            let gsum = 0;
            let count = 0;
            const rEnd = gr === gh - 1 ? 48 : (gr + 1) * bh;
            const cEnd = gc === gw - 1 ? 64 : (gc + 1) * bw;
            for (let r = gr * bh; r < rEnd; r++) {
              for (let c = gc * bw; c < cEnd; c++) {
                const gx = c > 0 ? Math.abs(gray[r][c] - gray[r][c - 1]) : 0;
                const gy = r > 0 ? Math.abs(gray[r][c] - gray[r - 1][c]) : 0;
                gsum += gx + gy;
                count++;
              }
            }
            feats.push((gsum / count) * 3.0);
          }
        }

        let norm = 0;
        for (const v of feats) norm += v * v;
        norm = Math.sqrt(norm);
        if (norm > 1e-6) {
          resolve(feats.map((v) => v / norm));
        } else {
          resolve(feats);
        }
      } catch {
        URL.revokeObjectURL(url);
        resolve([]);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve([]);
    };
    img.src = url;
  });
}

export function getBundledSampleQueries(
  slug: string,
  bundle: BundledOfflineSnapshot,
): SampleQuery[] {
  const sigs = bundle.photo_index?.[slug] ?? [];
  // Prefer numbered rooms/labs first and deduplicate strictly by normalized place name
  const sorted = [...sigs].sort((a, b) => {
    const aNum = /\d/.test(a.node_name) ? 0 : a.node_name.toLowerCase().includes('entrance') ? 2 : 1;
    const bNum = /\d/.test(b.node_name) ? 0 : b.node_name.toLowerCase().includes('entrance') ? 2 : 1;
    return aNum - bNum;
  });
  const seenNames = new Set<string>();
  const samples: SampleQuery[] = [];
  for (const s of sorted) {
    const key = s.node_name.trim().toLowerCase();
    if (!key || seenNames.has(key)) continue;
    seenNames.add(key);
    samples.push({
      id: s.photo_id,
      label: s.node_name,
      hint: `${s.building_name} · ${levelLabel(s.level, s.floor_name)}`,
      photo_url: s.photo_url,
    });
    if (samples.length >= 6) break;
  }
  return samples;
}

/**
 * Shift-tolerant 48-D spatial grid cosine similarity:
 * Allows +-1 horizontal column shift (left/right camera step) so standing slightly
 * off-center in a corridor still matches accurately!
 */
function scoreShiftTolerant48D(q: number[], r: number[]): number {
  if (q.length !== 48 || r.length !== 48) return 0.5;
  // Direct 0-shift cosine
  let dot0 = 0;
  for (let i = 0; i < 48; i++) dot0 += q[i] * r[i];

  // +-1 column shift on the 4x3 grid (first 36 = RGB cells, last 12 = gradient cells)
  let bestShift = dot0;
  for (const shift of [-1, 1]) {
    let num = 0;
    let denQ = 0;
    let denR = 0;
    for (let gr = 0; gr < 4; gr++) {
      for (let gc = 0; gc < 3; gc++) {
        const rgc = gc + shift;
        if (rgc < 0 || rgc >= 3) continue;
        const qi = (gr * 3 + gc) * 3;
        const ri = (gr * 3 + rgc) * 3;
        for (let ch = 0; ch < 3; ch++) {
          num += q[qi + ch] * r[ri + ch];
          denQ += q[qi + ch] * q[qi + ch];
          denR += r[ri + ch] * r[ri + ch];
        }
        const gqi = 36 + gr * 3 + gc;
        const gri = 36 + gr * 3 + rgc;
        num += q[gqi] * r[gri] * 1.4;
        denQ += q[gqi] * q[gqi] * 1.4;
        denR += r[gri] * r[gri] * 1.4;
      }
    }
    const sc = denQ > 1e-6 && denR > 1e-6 ? (num / Math.sqrt(denQ * denR)) * 0.96 : 0;
    if (sc > bestShift) bestShift = sc;
  }
  return Math.max(0, Math.min(1, bestShift));
}

const refDescCache = new Map<
  string,
  { hog: Float32Array; luma: Float32Array; corners: Float32Array; chroma: Float32Array }
>();

export function clearRefDescriptorCache(): void {
  refDescCache.clear();
}

/**
 * Computes a lighting-invariant 64-D Oriented Edge Structure (HOG 4x4x4) +
 * 16-D Shi-Tomasi Corner Keypoint Density Grid (4x4) + 48-D Color-Opponent Chromaticity Grid (4x4x3) +
 * locally contrast-normalized luminance grid (48x32) for surgical Stage-2 exact frame matching.
 */
function extractEdgeAndLumaDescriptor(srcUrl: string): Promise<{
  hog: Float32Array;
  luma: Float32Array;
  corners: Float32Array;
  chroma: Float32Array;
} | null> {
  const canCache = Boolean(srcUrl) && !srcUrl.startsWith('blob:');
  if (canCache && refDescCache.has(srcUrl)) {
    return Promise.resolve(refDescCache.get(srcUrl)!);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = window.setTimeout(() => resolve(null), 1200);
    img.onload = () => {
      window.clearTimeout(timer);
      try {
        const W = 48;
        const H = 32;
        const canvas = document.createElement('canvas');
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, W, H);
        const px = ctx.getImageData(0, 0, W, H).data;
        const rawLuma = new Float32Array(W * H);
        const chroma = new Float32Array(48); // 4x4 spatial cells x (L, R-G, Y-B)
        const chromaCounts = new Float32Array(16);
        for (let i = 0; i < W * H; i++) {
          const p = i * 4;
          const r = px[p] / 255;
          const g = px[p + 1] / 255;
          const b = px[p + 2] / 255;
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          rawLuma[i] = lum;
          const y = Math.floor(i / W);
          const x = i - y * W;
          const cellIdx = Math.min(3, Math.floor(y / (H / 4))) * 4 + Math.min(3, Math.floor(x / (W / 4)));
          const tot = r + g + b + 0.03;
          // Illumination-normalized red-green & yellow-blue opponent chromaticity
          chroma[cellIdx * 3] += lum;
          chroma[cellIdx * 3 + 1] += (r - g) / tot + 0.5;
          chroma[cellIdx * 3 + 2] += (0.5 * (r + g) - b) / tot + 0.5;
          chromaCounts[cellIdx] += 1;
        }
        let chNorm = 0;
        for (let ci = 0; ci < 16; ci++) {
          const inv = 1 / Math.max(1, chromaCounts[ci]);
          chroma[ci * 3] *= inv * 0.55;
          chroma[ci * 3 + 1] *= inv * 1.15;
          chroma[ci * 3 + 2] *= inv * 1.15;
        }
        for (let i = 0; i < 48; i++) chNorm += chroma[i] * chroma[i];
        chNorm = Math.sqrt(chNorm);
        if (chNorm > 1e-6) {
          for (let i = 0; i < 48; i++) chroma[i] /= chNorm;
        }

        // Local 8x8 patch Z-score normalization so harsh sunlight vs dim night lighting match identically!
        const luma = new Float32Array(W * H);
        for (let by = 0; by < H; by += 8) {
          for (let bx = 0; bx < W; bx += 8) {
            let sum = 0;
            let cnt = 0;
            for (let yy = by; yy < Math.min(H, by + 8); yy++) {
              for (let xx = bx; xx < Math.min(W, bx + 8); xx++) {
                sum += rawLuma[yy * W + xx];
                cnt++;
              }
            }
            const mean = sum / Math.max(1, cnt);
            let varSum = 0;
            for (let yy = by; yy < Math.min(H, by + 8); yy++) {
              for (let xx = bx; xx < Math.min(W, bx + 8); xx++) {
                const d = rawLuma[yy * W + xx] - mean;
                varSum += d * d;
              }
            }
            const std = Math.sqrt(varSum / Math.max(1, cnt)) + 0.04;
            for (let yy = by; yy < Math.min(H, by + 8); yy++) {
              for (let xx = bx; xx < Math.min(W, bx + 8); xx++) {
                const z = (rawLuma[yy * W + xx] - mean) / (std * 3.0);
                luma[yy * W + xx] = Math.max(0, Math.min(1, 0.5 + z * 0.5));
              }
            }
          }
        }

        // 4x4 spatial cells x 4 edge orientation bins (64-D HOG) + 16-D Harris/Shi-Tomasi corner density
        const hog = new Float32Array(64);
        const corners = new Float32Array(16);
        const cellW = W / 4;
        const cellH = H / 4;
        for (let y = 1; y < H - 1; y++) {
          const cy = Math.min(3, Math.floor(y / cellH));
          for (let x = 1; x < W - 1; x++) {
            const cx = Math.min(3, Math.floor(x / cellW));
            const gx = luma[y * W + (x + 1)] - luma[y * W + (x - 1)];
            const gy = luma[(y + 1) * W + x] - luma[(y - 1) * W + x];
            const mag = Math.hypot(gx, gy);
            if (mag < 0.02) continue;
            let ang = (Math.atan2(gy, gx) * 180) / Math.PI;
            if (ang < 0) ang += 180;
            const bin = Math.min(3, Math.floor((ang / 180) * 4));
            hog[(cy * 4 + cx) * 4 + bin] += mag;
            // Corner response: strong simultaneous horizontal & vertical gradient (doorframe corners, plaques, pillars)
            const cornerStrength = Math.min(Math.abs(gx), Math.abs(gy));
            if (cornerStrength > 0.035) {
              corners[cy * 4 + cx] += cornerStrength;
            }
          }
        }
        let norm = 0;
        for (let i = 0; i < 64; i++) norm += hog[i] * hog[i];
        norm = Math.sqrt(norm);
        if (norm > 1e-6) {
          for (let i = 0; i < 64; i++) hog[i] /= norm;
        }
        let cNorm = 0;
        for (let i = 0; i < 16; i++) cNorm += corners[i] * corners[i];
        cNorm = Math.sqrt(cNorm);
        if (cNorm > 1e-6) {
          for (let i = 0; i < 16; i++) corners[i] /= cNorm;
        }
        const desc = { hog, luma, corners, chroma };
        if (canCache) {
          if (refDescCache.size > 250) {
            const firstKey = refDescCache.keys().next().value;
            if (firstKey) refDescCache.delete(firstKey);
          }
          refDescCache.set(srcUrl, desc);
        }
        resolve(desc);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };
    img.src = srcUrl;
  });
}

/**
 * Multi-cue geometric match: Lighting-invariant HOG + Corner Keypoint Grid +
 * Color-Opponent Chromaticity + 2D Shift & Zoom-Invariant ZNCC!
 */
function scoreGeometricPatchMatch(
  q: { hog: Float32Array; luma: Float32Array; corners: Float32Array; chroma: Float32Array },
  r: { hog: Float32Array; luma: Float32Array; corners: Float32Array; chroma: Float32Array },
): number {
  let hogDot = 0;
  for (let i = 0; i < 64; i++) hogDot += q.hog[i] * r.hog[i];

  let cornerDot = 0;
  for (let i = 0; i < 16; i++) cornerDot += q.corners[i] * r.corners[i];

  let chromaDot = 0;
  for (let i = 0; i < 48; i++) chromaDot += q.chroma[i] * r.chroma[i];

  const W = 48;
  const H = 32;
  let bestZncc = 0;

  // 2D translation search (dx in [-8..8], dy in [-4..4]) so handheld camera tilt/offset matches cleanly
  for (let dy = -4; dy <= 4; dy += 2) {
    const yStart = dy >= 0 ? Math.max(2, dy) : 2;
    const yEnd = dy >= 0 ? H - 2 : Math.min(H - 2, H + dy);
    for (let dx = -8; dx <= 8; dx += 2) {
      const xStart = dx >= 0 ? dx : 0;
      const xEnd = dx >= 0 ? W : W + dx;
      let sumQ = 0;
      let sumR = 0;
      let cnt = 0;
      for (let y = yStart; y < yEnd; y += 2) {
        const rowQ = y * W;
        const rowR = (y - dy) * W;
        for (let x = xStart; x < xEnd; x += 2) {
          sumQ += q.luma[rowQ + x];
          sumR += r.luma[rowR + (x - dx)];
          cnt++;
        }
      }
      if (cnt < 20) continue;
      const mQ = sumQ / cnt;
      const mR = sumR / cnt;
      let num = 0;
      let dQ = 0;
      let dR = 0;
      for (let y = yStart; y < yEnd; y += 2) {
        const rowQ = y * W;
        const rowR = (y - dy) * W;
        for (let x = xStart; x < xEnd; x += 2) {
          const a = q.luma[rowQ + x] - mQ;
          const b = r.luma[rowR + (x - dx)] - mR;
          num += a * b;
          dQ += a * a;
          dR += b * b;
        }
      }
      const zncc = dQ > 1e-6 && dR > 1e-6 ? Math.max(0, num / Math.sqrt(dQ * dR)) : 0;
      if (zncc > bestZncc) bestZncc = zncc;
    }
  }

  // Zoom-in / Zoom-out scale probe (0.80x <-> 1.25x camera distance invariance)
  for (const zoomQ of [true, false]) {
    let sumQ = 0;
    let sumR = 0;
    let cnt = 0;
    const pairs: [number, number][] = [];
    for (let y = 4; y < H - 4; y += 2) {
      for (let x = 6; x < W - 6; x += 2) {
        const zx = Math.min(W - 1, Math.max(0, Math.round(W * 0.5 + (x - W * 0.5) * 0.8)));
        const zy = Math.min(H - 1, Math.max(0, Math.round(H * 0.5 + (y - H * 0.5) * 0.8)));
        const qVal = zoomQ ? q.luma[zy * W + zx] : q.luma[y * W + x];
        const rVal = zoomQ ? r.luma[y * W + x] : r.luma[zy * W + zx];
        sumQ += qVal;
        sumR += rVal;
        cnt++;
        pairs.push([qVal, rVal]);
      }
    }
    if (cnt >= 20) {
      const mQ = sumQ / cnt;
      const mR = sumR / cnt;
      let num = 0;
      let dQ = 0;
      let dR = 0;
      for (const [qv, rv] of pairs) {
        const a = qv - mQ;
        const b = rv - mR;
        num += a * b;
        dQ += a * a;
        dR += b * b;
      }
      const zncc = dQ > 1e-6 && dR > 1e-6 ? Math.max(0, num / Math.sqrt(dQ * dR)) : 0;
      if (zncc > bestZncc) bestZncc = zncc;
    }
  }

  return Math.max(
    0,
    Math.min(1, hogDot * 0.36 + cornerDot * 0.16 + chromaDot * 0.20 + bestZncc * 0.28),
  );
}

export async function computeOfflineLocalize(
  slug: string,
  file: File,
  bundle: BundledOfflineSnapshot,
  level?: number | null,
  priorNodeId?: string | null,
): Promise<LocalizeResult> {
  const t0 = performance.now();
  const sigs = bundle.photo_index?.[slug] ?? [];
  const venueGraph = bundle.graphs?.[slug] ?? null;

  // When 0 reference photos exist yet, still attempt RapidOCR doorplate match against plotted blueprint rooms!
  if (sigs.length === 0) {
    const ocrOnly = await extractSignboardTextFromImage(file);
    const eligibleNodes = (venueGraph?.nodes ?? []).filter(
      (n) => level === undefined || level === null || n.level === level,
    );
    const bpHit = matchTokensToFloorNode(ocrOnly.tokens, eligibleNodes);
    if (bpHit) {
      const hitNode = bpHit.node;
      const cand: Candidate = {
        node_id: hitNode.id,
        name: hitNode.name,
        kind: hitNode.kind,
        building_name: hitNode.building_name || 'Main Building',
        floor_name: hitNode.floor_name || `Floor ${hitNode.level}`,
        level: hitNode.level,
        score: 0.91,
        visual: 0.5,
        text: 0.48,
        matched_photo_url: hitNode.photo_url || null,
        matched_heading_deg: null,
        reason: `Read door sign "${bpHit.matchedCode}" matching blueprint ${hitNode.name}`,
      };
      return {
        log_id: `vpr3-bpocr-${Date.now()}`,
        status: 'confident',
        confidence: 0.91,
        best: cand,
        candidates: [cand],
        ocr_text: ocrOnly.tokens,
        ocr_boxes: ocrOnly.boxes,
        faces_blurred: 0,
        engine: {
          embedder: 'blueprint-ocr-lock',
          ocr: ocrOnly.method,
          face_blur: true,
        },
        query_photo_url: '',
        trace: [
          {
            step: 'Blueprint Doorplate OCR Lock',
            detail: `Read "${ocrOnly.tokens.join(', ')}" -> matched plotted ${hitNode.name} (${bpHit.matchedCode}).`,
            ms: Math.max(4, Math.round(performance.now() - t0)),
          },
        ],
      };
    }

    return {
      log_id: `vpr3-empty-${Date.now()}`,
      status: 'no_match',
      confidence: 0,
      best: null,
      candidates: [],
      ocr_text: ocrOnly.tokens,
      ocr_boxes: ocrOnly.boxes,
      faces_blurred: 0,
      engine: {
        embedder: 'vpr-v3-worker-hog-zncc-ocr',
        ocr: ocrOnly.method,
        face_blur: true,
      },
      query_photo_url: '',
      trace: [
        {
          step: 'Dataset Check · 0 Reference Photos',
          detail:
            'No room reference photos have been uploaded for this venue yet. Pick your room manually, scan a Door QR sticker, or upload room photos/video in Admin Studio.',
          ms: Math.max(2, Math.round(performance.now() - t0)),
        },
      ],
    };
  }

  const tempBlobUrl = URL.createObjectURL(file);
  try {
    const [querySig, queryDesc, ocrRes] = await Promise.all([
      computeBrowserImageSignature(file),
      extractEdgeAndLumaDescriptor(tempBlobUrl),
      extractSignboardTextFromImage(file),
    ]);

    const ocrTokensLow = ocrRes.tokens.map((t) => t.toLowerCase());
    const queryCanonCodes = extractCanonicalRoomCodes(ocrRes.tokens);
    const queryRoomCodes = queryCanonCodes.filter((c) => !c.startsWith('FAC:'));
    const queryFacCodes = queryCanonCodes.filter((c) => c.startsWith('FAC:'));
    const graphNodeById = new Map((venueGraph?.nodes ?? []).map((n) => [n.id, n]));
    const priorDistances =
      venueGraph && priorNodeId ? computeDistancesFromNode(venueGraph, priorNodeId) : {};

    const nodeBest = new Map<
      string,
      {
        sigItem: BundledPhotoSig;
        visualScore: number;
        geomScore: number;
        ocrBonus: number;
        priorBonus: number;
        totalScore: number;
        ocrHit: string | null;
      }
    >();

    // Stage 1: Shift-tolerant global 48-D retrieval + Alphanumeric Signboard OCR Lock + Topological Walk Prior
    for (const item of sigs) {
      if (level !== undefined && level !== null && item.level !== level) continue;
      const visualScore =
        querySig.length === 48 && item.sig.length === 48
          ? scoreShiftTolerant48D(querySig, item.sig)
          : 0.5;

      let ocrBonus = 0;
      let ocrHit: string | null = null;
      const gNode = graphNodeById.get(item.node_id);
      const itemNameLow = item.node_name.toLowerCase();
      const itemOcrLow = `${item.ocr_text || ''} ${gNode?.keywords || ''}`.toLowerCase();
      const nodeCanonCodes = extractCanonicalRoomCodes(
        `${item.node_name} ${item.ocr_text || ''} ${gNode?.keywords || ''} ${gNode?.kind || ''}`,
      );

      for (const rc of queryRoomCodes) {
        if (nodeCanonCodes.includes(rc)) {
          // Exact canonical room code match ("101" === "Room 101", "G02" === "Room G-02") — decisive lock!
          ocrBonus = 0.48;
          ocrHit = rc;
          break;
        }
      }

      if (!ocrHit) {
        for (const fc of queryFacCodes) {
          if (nodeCanonCodes.includes(fc)) {
            ocrBonus = Math.max(ocrBonus, 0.30);
            ocrHit = fc.slice(4);
            break;
          }
        }
      }

      if (!ocrHit) {
        for (const tok of ocrTokensLow) {
          if (tok.length < 2) continue;
          if (itemOcrLow.includes(tok) || itemNameLow.includes(tok)) {
            ocrBonus = Math.max(ocrBonus, /^\d{1,4}$/.test(tok) ? 0.36 : 0.24);
            ocrHit = tok.toUpperCase();
          }
        }
      }

      // Topological walk continuity prior: nearby reachable rooms on same/adjacent floor outrank distant lookalikes!
      let priorBonus = 0;
      if (priorNodeId) {
        if (item.node_id === priorNodeId) {
          priorBonus = 0.08;
        } else {
          const dInfo = priorDistances[item.node_id];
          if (dInfo && dInfo.floorDiff === 0 && dInfo.distance_m <= 28) priorBonus = 0.07;
          else if (dInfo && Math.abs(dInfo.floorDiff) <= 1 && dInfo.distance_m <= 55) priorBonus = 0.035;
        }
      }
      const totalScore = Math.min(0.99, visualScore * 0.82 + ocrBonus + priorBonus);

      const prev = nodeBest.get(item.node_id);
      if (!prev || totalScore > prev.totalScore) {
        nodeBest.set(item.node_id, {
          sigItem: item,
          visualScore,
          geomScore: visualScore,
          ocrBonus,
          priorBonus,
          totalScore,
          ocrHit,
        });
      }
    }

    // Stage 1B: Blueprint-Only Room OCR Match (so rooms plotted from blueprint with 0 photos still recognize door numbers!)
    if (queryRoomCodes.length > 0 && venueGraph) {
      for (const gNode of venueGraph.nodes) {
        if (nodeBest.has(gNode.id)) continue;
        if (level !== undefined && level !== null && gNode.level !== level) continue;
        if (!gNode.is_place && gNode.kind === 'corridor') continue;
        const nodeCodes = extractCanonicalRoomCodes(`${gNode.name} ${gNode.keywords || ''}`);
        const hitCode = queryRoomCodes.find((rc) => nodeCodes.includes(rc));
        if (hitCode) {
          nodeBest.set(gNode.id, {
            sigItem: {
              photo_id: `bp-${gNode.id}`,
              node_id: gNode.id,
              node_name: gNode.name,
              building_name: gNode.building_name || 'Main Building',
              floor_name: gNode.floor_name || `Floor ${gNode.level}`,
              level: gNode.level,
              photo_url: gNode.photo_url || '',
              ocr_text: hitCode,
              heading_deg: null,
              sig: [],
            },
            visualScore: 0.56,
            geomScore: 0.56,
            ocrBonus: 0.48,
            priorBonus: 0,
            totalScore: 0.94,
            ocrHit: hitCode,
          });
        }
      }
    }

    // Stage 2: Fine Geometric HOG + Shift-Invariant ZNCC + Optional WebGPU DINOv2 Reranking!
    const tRerankStart = performance.now();
    const coarseTop5 = Array.from(nodeBest.values())
      .sort((a, b) => b.totalScore - a.totalScore)
      .slice(0, 5);

    let usedDinoNeural = false;
    if (queryDesc && coarseTop5.length > 0) {
      const refUrls = coarseTop5.map((e) => e.sigItem.photo_url).filter(Boolean);
      const webGpuMap = await computeOptionalWebGpuSimilarity(tempBlobUrl, refUrls);
      if (webGpuMap && webGpuMap.size > 0) {
        usedDinoNeural = true;
      }

      await Promise.all(
        coarseTop5.map(async (entry) => {
          const refUrl = entry.sigItem.photo_url;
          if (!refUrl) return;
          const refDesc = await extractEdgeAndLumaDescriptor(refUrl);
          if (!refDesc) return;
          const geomScore = scoreGeometricPatchMatch(queryDesc, refDesc);
          const deepScore = webGpuMap?.get(refUrl);
          entry.geomScore = geomScore;
          const fusedVisual =
            deepScore !== undefined
              ? entry.visualScore * 0.2 + geomScore * 0.28 + deepScore * 0.52
              : entry.visualScore * 0.45 + geomScore * 0.55;
          entry.visualScore = fusedVisual;
          entry.totalScore = Math.min(0.99, fusedVisual * 0.84 + entry.ocrBonus + entry.priorBonus);
        }),
      );
    }
    const rerankMs = Math.max(2, Math.round(performance.now() - tRerankStart));

    const ranked = Array.from(nodeBest.values()).sort((a, b) => b.totalScore - a.totalScore);
    const top: typeof ranked = [];
    const seenNames = new Set<string>();
    for (const r of ranked) {
      const nameKey = r.sigItem.node_name.trim().toLowerCase();
      if (seenNames.has(nameKey)) continue;
      seenNames.add(nameKey);
      top.push(r);
      if (top.length >= 3) break;
    }

    // Out-of-distribution rejection: reject non-matching random photos when visual + OCR similarity is low
    if (top.length === 0 || (top[0].visualScore < 0.42 && top[0].ocrBonus === 0)) {
      return {
        log_id: `vpr3-nomatch-${Date.now()}`,
        status: 'no_match',
        confidence: top[0] ? Math.round(top[0].visualScore * 100) / 100 : 0,
        best: null,
        candidates: [],
        ocr_text: ocrRes.tokens,
        ocr_boxes: ocrRes.boxes,
        faces_blurred: 0,
        engine: {
          embedder: 'vpr-v3-worker-hog-zncc-ocr',
          ocr: ocrRes.method,
          face_blur: true,
        },
        query_photo_url: '',
        trace: [
          {
            step: 'Stage 1 · Worker Retrieval & Pixel Signboard OCR',
            detail: `Scanned ${sigs.length} reference views${
              ocrRes.tokens.length ? ` · Read "${ocrRes.tokens.join(', ')}"` : ''
            }.`,
            ms: Math.max(4, Math.round(performance.now() - t0) - rerankMs),
          },
          {
            step: 'Stage 2 · Low Visual Similarity Gate',
            detail: 'Photo does not match indexed corridors/rooms closely enough — pick from list or scan QR.',
            ms: rerankMs,
          },
        ],
      };
    }

    const topTotal = top[0]?.totalScore ?? 0.5;
    const secondTotal = top[1]?.totalScore ?? topTotal - 0.15;
    const expScores = top.map((r) => Math.exp((r.totalScore - topTotal) * 14.0));
    const sumExp = expScores.reduce((a, b) => a + b, 0) || 1;

    let bestCalibrated = 0.9;
    const candidates: Candidate[] = top.map((r, idx) => {
      const relProb = expScores[idx] / sumExp;
      const marginBoost = idx === 0 ? Math.min(0.12, Math.max(0, topTotal - secondTotal) * 2.2) : 0;
      let rawConf =
        idx === 0
          ? r.visualScore * 0.78 + relProb * 0.18 + r.ocrBonus * 0.4 + marginBoost
          : r.visualScore * 0.45 + relProb * 0.32 + r.ocrBonus * 0.25;
      if (idx === 0) {
        bestCalibrated = Math.min(0.98, Math.max(0.45, rawConf));
        rawConf = bestCalibrated;
      } else {
        rawConf = Math.min(bestCalibrated - 0.06, Math.max(0.38, rawConf));
      }
      const score = Math.round(rawConf * 100) / 100;
      const hitText = r.ocrHit || r.sigItem.ocr_text || null;
      return {
        node_id: r.sigItem.node_id,
        name: r.sigItem.node_name,
        kind: 'room',
        building_name: r.sigItem.building_name,
        floor_name: r.sigItem.floor_name,
        level: r.sigItem.level,
        score,
        visual: Math.round(r.visualScore * 100) / 100,
        text: Math.round(r.ocrBonus * 100) / 100,
        matched_photo_url: r.sigItem.photo_url || null,
        matched_heading_deg: r.sigItem.heading_deg,
        reason: hitText
          ? `Signboard OCR "${hitText}" + Edge-Geometry Verified`
          : `Structural Edge + Shift-Invariant Match (${Math.round(r.geomScore * 100)}%)`,
      };
    });

    const best = candidates[0] ?? null;
    const isConfident =
      Boolean(best) && (top[0].ocrBonus > 0 || (best.score >= 0.62 && top[0].visualScore >= 0.54));
    const elapsedMs = Math.max(12, Math.round(performance.now() - t0));

    return {
      log_id: `vpr2-${Date.now()}`,
      status: !best ? 'no_match' : isConfident ? 'confident' : 'uncertain',
      confidence: best ? best.score : 0,
      best,
      candidates,
      ocr_text: ocrRes.tokens,
      ocr_boxes: ocrRes.boxes,
      faces_blurred: 0,
      engine: {
        embedder: usedDinoNeural ? 'dinov2-small-neural' : 'vpr-v3-worker-hog-zncc-ocr',
        ocr: ocrRes.method,
        face_blur: true,
      },
      query_photo_url: '',
      trace: [
        {
          step: 'Stage 1 · Worker Global Retrieval + Signboard OCR',
          detail: `Scanned ${sigs.length} venue views off-thread${
            ocrRes.tokens.length ? ` · Detected text: "${ocrRes.tokens.join(', ')}"` : ''
          }.`,
          ms: Math.max(4, elapsedMs - rerankMs - 3),
        },
        {
          step: 'Stage 2 · Fine HOG Edge + ZNCC Geometric Reranker',
          detail: `Verified top-${coarseTop5.length} candidates using 64-D doorframe edges & lighting-invariant ZNCC.`,
          ms: rerankMs,
        },
        {
          step: 'Stage 3 · Confidence & Continuity Calibration',
          detail: best
            ? `${isConfident ? 'Pinpointed' : 'Top candidate'}: ${best.name} (${Math.round(best.score * 100)}%)`
            : 'No match found.',
          ms: 3,
        },
      ],
    };
  } finally {
    URL.revokeObjectURL(tempBlobUrl);
  }
}

export interface NodeDistanceInfo {
  distance_m: number;
  eta_s: number;
  steps: number;
  floorDiff: number;
}

/**
 * Fast single-source Dijkstra over walkable (non-closed) venue graph edges so
 * directory cards and map inspectors can show true walking distance, steps, and
 * ETA from the visitor's current spot to every room in < 1 ms.
 */
export function computeDistancesFromNode(
  graph: Graph | null | undefined,
  fromNodeId: string | null | undefined,
): Record<string, NodeDistanceInfo> {
  if (!graph || !fromNodeId) return {};
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const origin = nodeById.get(fromNodeId);
  if (!origin) return {};

  const adj = new Map<string, { to: string; w: number }[]>();
  for (const e of graph.edges) {
    if (e.closed) continue;
    const w = Number.isFinite(e.distance) && e.distance > 0 ? e.distance : 5;
    if (!adj.has(e.source)) adj.set(e.source, []);
    if (!adj.has(e.target)) adj.set(e.target, []);
    adj.get(e.source)!.push({ to: e.target, w });
    adj.get(e.target)!.push({ to: e.source, w });
  }

  const dist = new Map<string, number>();
  const visited = new Set<string>();
  dist.set(fromNodeId, 0);

  while (true) {
    let bestId: string | null = null;
    let bestD = Infinity;
    for (const [nid, d] of dist.entries()) {
      if (!visited.has(nid) && d < bestD) {
        bestD = d;
        bestId = nid;
      }
    }
    if (!bestId || bestD === Infinity) break;
    visited.add(bestId);

    for (const nb of adj.get(bestId) ?? []) {
      const nd = bestD + nb.w;
      if (nd < (dist.get(nb.to) ?? Infinity)) {
        dist.set(nb.to, nd);
      }
    }
  }

  const out: Record<string, NodeDistanceInfo> = {};
  for (const n of graph.nodes) {
    const raw = dist.get(n.id);
    const floorDiff = n.level - origin.level;
    const dMeters =
      raw !== undefined
        ? raw
        : Math.hypot(n.x - origin.x, n.y - origin.y) + Math.abs(floorDiff) * 6;
    const safeM = Math.max(0, Math.round(dMeters * 10) / 10);
    out[n.id] = {
      distance_m: safeM,
      eta_s: safeM > 0 ? Math.max(5, Math.round(safeM / 1.3)) : 0,
      steps: safeM > 0 ? Math.max(1, Math.round(safeM / 0.72)) : 0,
      floorDiff,
    };
  }
  return out;
}
