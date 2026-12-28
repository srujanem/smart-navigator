/**
 * Blueprint Wall-Aware Corridor Tracer & Perpendicular 90° T-Junction Doorway Snapper:
 *
 * Solves two fundamental indoor-navigation accuracy problems:
 *  1. Perpendicular T-Junction Splitting: When a long corridor segment A -> B exists (drawn by hand
 *     or traced automatically) and Room 102 sits beside the middle of A -> B, projects Room 102 at 90°
 *     onto A -> B, splits A -> B at junction J, and links Room 102 <-> J perpendicularly (eliminating
 *     diagonal wall-cutting edges and 100m backward zig-zag detours to far endpoints).
 *  2. Pixel-Aware Blueprint Wall Avoidance: Rasterizes the uploaded floor blueprint onto a fast
 *     occupancy grid, detects wall strokes (dark-on-light paper/CAD or light-on-dark CAD), carves
 *     doorway clearances around plotted pins, and runs Manhattan 4-way Grid A* through open white
 *     corridor space to synthesize clean 90° hallway waypoints & edges automatically.
 */

import type { BlueprintTransform, Building, GEdge, GNode } from './types';

export interface TracedCorridorPlan {
  junctions: { key: string; x: number; y: number }[];
  walkEdges: { fromKey: string; toKey: string }[];
}

export interface CorridorSplitInstruction {
  removeEdgeIds: string[];
  newJunctions: { tempId: string; x: number; y: number }[];
  replacementWalkEdges: {
    sourceIdOrTemp: string;
    targetIdOrTemp: string;
    accessible: boolean;
    stretcherOk: boolean;
  }[];
  doorEdges: {
    roomId: string;
    hubIdOrTemp: string;
  }[];
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/**
 * Splits long `walk` corridor edges at perpendicular 90° doorway projections from rooms/entrances/stairs
 * so every room exits straight out its door into the hallway instead of cutting diagonally to a far corner.
 */
export function computePerpendicularCorridorSplits(
  placesToLink: GNode[],
  existingHubs: GNode[],
  floorWalkEdges: GEdge[],
  nodeById: Map<string, GNode>,
): CorridorSplitInstruction {
  const removeEdgeIds = new Set<string>();
  const newJunctions: { tempId: string; x: number; y: number }[] = [];
  const replacementWalkEdges: CorridorSplitInstruction['replacementWalkEdges'] = [];
  const doorEdges: CorridorSplitInstruction['doorEdges'] = [];

  if (placesToLink.length === 0) {
    return { removeEdgeIds: [], newJunctions, replacementWalkEdges, doorEdges };
  }

  // Track splits along each walk edge: edgeId -> list of { t, tempId, x, y }
  const splitsByEdge = new Map<string, { t: number; idOrTemp: string; x: number; y: number }[]>();

  for (const place of placesToLink) {
    let bestHubId: string | null = null;
    let bestDist = Infinity;

    for (const h of existingHubs) {
      if (h.id === place.id) continue;
      const d = Math.hypot(place.x - h.x, place.y - h.y);
      if (d < bestDist) {
        bestDist = d;
        bestHubId = h.id;
      }
    }

    for (const nj of newJunctions) {
      const d = Math.hypot(place.x - nj.x, place.y - nj.y);
      if (d < bestDist) {
        bestDist = d;
        bestHubId = nj.tempId;
      }
    }

    let bestEdgeSplit: {
      edge: GEdge;
      t: number;
      px: number;
      py: number;
      dist: number;
    } | null = null;

    for (const e of floorWalkEdges) {
      const a = nodeById.get(e.source);
      const b = nodeById.get(e.target);
      if (!a || !b) continue;
      const abx = b.x - a.x;
      const aby = b.y - a.y;
      const lenSq = abx * abx + aby * aby;
      if (lenSq < 9) continue; // < 3m segment doesn't need interior split
      const len = Math.sqrt(lenSq);
      const t = ((place.x - a.x) * abx + (place.y - a.y) * aby) / lenSq;
      const px = round1(a.x + Math.max(0, Math.min(1, t)) * abx);
      const py = round1(a.y + Math.max(0, Math.min(1, t)) * aby);
      const distFromA = t * len;
      const distFromB = (1 - t) * len;
      if (distFromA < 1.6 || distFromB < 1.6) continue;
      const perpDist = Math.hypot(place.x - px, place.y - py);
      // Prefer perpendicular hallway doorway whenever significantly closer than nearest endpoint
      if (perpDist + 1.1 < bestDist && (!bestEdgeSplit || perpDist < bestEdgeSplit.dist)) {
        bestEdgeSplit = { edge: e, t, px, py, dist: perpDist };
      }
    }

    if (bestEdgeSplit) {
      const list = splitsByEdge.get(bestEdgeSplit.edge.id) ?? [];
      // Reuse an already-planned split junction on the same edge if within 1.8m (e.g. Room 101 across from Room 102!)
      let chosen = list.find(
        (sp) => Math.hypot(sp.x - bestEdgeSplit!.px, sp.y - bestEdgeSplit!.py) <= 1.8,
      );
      if (!chosen) {
        const tempId = `__split_${newJunctions.length + 1}`;
        const nj = { tempId, x: bestEdgeSplit.px, y: bestEdgeSplit.py };
        newJunctions.push(nj);
        chosen = {
          t: bestEdgeSplit.t,
          idOrTemp: tempId,
          x: bestEdgeSplit.px,
          y: bestEdgeSplit.py,
        };
        list.push(chosen);
        splitsByEdge.set(bestEdgeSplit.edge.id, list);
      }
      doorEdges.push({ roomId: place.id, hubIdOrTemp: chosen.idOrTemp });
    } else if (bestHubId) {
      doorEdges.push({ roomId: place.id, hubIdOrTemp: bestHubId });
    }
  }

  for (const [edgeId, splits] of splitsByEdge.entries()) {
    const orig = floorWalkEdges.find((e) => e.id === edgeId);
    if (!orig || splits.length === 0) continue;
    removeEdgeIds.add(edgeId);
    const ordered = [...splits].sort((a, b) => a.t - b.t);
    const chain = [orig.source, ...ordered.map((s) => s.idOrTemp), orig.target];
    for (let i = 0; i < chain.length - 1; i++) {
      if (chain[i] !== chain[i + 1]) {
        replacementWalkEdges.push({
          sourceIdOrTemp: chain[i],
          targetIdOrTemp: chain[i + 1],
          accessible: orig.accessible,
          stretcherOk: orig.stretcher_ok ?? orig.accessible,
        });
      }
    }
  }

  return {
    removeEdgeIds: Array.from(removeEdgeIds),
    newJunctions,
    replacementWalkEdges,
    doorEdges,
  };
}

/**
 * Synthesizes a clean orthogonal 90° central hallway spine when no blueprint image is uploaded.
 */
export function synthesizeOrthogonalHallwaySpine(
  building: Building,
  floorNodes: GNode[],
): TracedCorridorPlan {
  const places = floorNodes.filter((n) => n.is_place && n.kind.toLowerCase() !== 'corridor');
  if (places.length < 2) return { junctions: [], walkEdges: [] };

  const xs = places.map((p) => p.x);
  const ys = places.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = maxX - minX;
  const spanY = maxY - minY;

  const horizontal = spanX >= spanY;
  const junctions: { key: string; x: number; y: number }[] = [];
  const walkEdges: { fromKey: string; toKey: string }[] = [];

  if (horizontal) {
    const midY = round1(
      places.reduce((acc, p) => acc + p.y, 0) / Math.max(1, places.length),
    );
    const spineY = Math.max(building.y + 3, Math.min(building.y + building.d - 3, midY));
    const uniqueXs = Array.from(
      new Set(places.map((p) => Math.round(p.x / 2) * 2)),
    ).sort((a, b) => a - b);
    if (uniqueXs.length === 1) {
      uniqueXs.unshift(Math.max(building.x + 4, uniqueXs[0] - 6));
      uniqueXs.push(Math.min(building.x + building.w - 4, uniqueXs[0] + 12));
    }
    uniqueXs.forEach((xVal, idx) => {
      const key = `sp_${idx}`;
      junctions.push({ key, x: round1(xVal), y: round1(spineY) });
      if (idx > 0) {
        walkEdges.push({ fromKey: `sp_${idx - 1}`, toKey: key });
      }
    });
  } else {
    const midX = round1(
      places.reduce((acc, p) => acc + p.x, 0) / Math.max(1, places.length),
    );
    const spineX = Math.max(building.x + 3, Math.min(building.x + building.w - 3, midX));
    const uniqueYs = Array.from(
      new Set(places.map((p) => Math.round(p.y / 2) * 2)),
    ).sort((a, b) => a - b);
    if (uniqueYs.length === 1) {
      uniqueYs.unshift(Math.max(building.y + 4, uniqueYs[0] - 6));
      uniqueYs.push(Math.min(building.y + building.d - 4, uniqueYs[0] + 12));
    }
    uniqueYs.forEach((yVal, idx) => {
      const key = `sp_${idx}`;
      junctions.push({ key, x: round1(spineX), y: round1(yVal) });
      if (idx > 0) {
        walkEdges.push({ fromKey: `sp_${idx - 1}`, toKey: key });
      }
    });
  }

  return { junctions, walkEdges };
}

function loadBlueprintImage(url: string): Promise<HTMLImageElement | null> {
  if (typeof window === 'undefined' || !url) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    if (!url.startsWith('data:') && !url.startsWith('blob:')) {
      img.crossOrigin = 'anonymous';
    }
    const timer = window.setTimeout(() => resolve(null), 4000);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };
    img.src = url;
  });
}

/**
 * Rasterizes the uploaded floor blueprint into a 2D wall-cost grid and runs Manhattan 4-way A*
 * through open corridor space between plotted rooms/entrances/stairs so paths follow real hallways!
 */
export async function traceBlueprintWallAwareCorridors(
  blueprintUrl: string,
  building: Building,
  transform: BlueprintTransform | null | undefined,
  floorNodes: GNode[],
): Promise<TracedCorridorPlan> {
  const places = floorNodes.filter((n) => n.is_place && n.kind.toLowerCase() !== 'corridor');
  if (places.length < 2) return { junctions: [], walkEdges: [] };

  const img = await loadBlueprintImage(blueprintUrl);
  if (!img) {
    return synthesizeOrthogonalHallwaySpine(building, floorNodes);
  }

  const GW = 104;
  const GH = Math.max(56, Math.min(128, Math.round((building.d / Math.max(1, building.w)) * GW)));
  const canvas = document.createElement('canvas');
  canvas.width = GW;
  canvas.height = GH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return synthesizeOrthogonalHallwaySpine(building, floorNodes);
  }

  // Fill neutral white background and render blueprint using exact building-space transform
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, GW, GH);

  const tf = transform ?? {
    opacity: 0.8,
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    rotationDeg: 0,
    fitMode: 'contain' as const,
  };
  const scaleX = GW / Math.max(1, building.w);
  const scaleY = GH / Math.max(1, building.d);
  const drawW = GW * (tf.scale || 1);
  const drawH = GH * (tf.scale || 1);
  const cx = GW * 0.5 + (tf.offsetX || 0) * scaleX;
  const cy = GH * 0.5 + (tf.offsetY || 0) * scaleY;

  ctx.save();
  ctx.translate(cx, cy);
  if (tf.rotationDeg) {
    ctx.rotate((tf.rotationDeg * Math.PI) / 180);
  }
  const natW = Math.max(1, img.naturalWidth || img.width);
  const natH = Math.max(1, img.naturalHeight || img.height);
  let rw = drawW;
  let rh = drawH;
  if (tf.fitMode === 'contain') {
    const s = Math.min(drawW / natW, drawH / natH);
    rw = natW * s;
    rh = natH * s;
  } else if (tf.fitMode === 'cover') {
    const s = Math.max(drawW / natW, drawH / natH);
    rw = natW * s;
    rh = natH * s;
  }
  ctx.drawImage(img, -rw * 0.5, -rh * 0.5, rw, rh);
  ctx.restore();

  const rgba = ctx.getImageData(0, 0, GW, GH).data;
  const gray = new Uint8Array(GW * GH);
  const hist = new Uint32Array(256);
  for (let i = 0; i < GW * GH; i++) {
    const p = i * 4;
    const g = (77 * rgba[p] + 150 * rgba[p + 1] + 29 * rgba[p + 2]) >> 8;
    gray[i] = g;
    hist[g]++;
  }

  // Find median background brightness (supports both white paper blueprints & dark CAD blueprints)
  let acc = 0;
  let median = 240;
  const half = (GW * GH) >> 1;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= half) {
      median = v;
      break;
    }
  }
  const darkBackground = median < 115;
  const rawWall = new Uint8Array(GW * GH);
  for (let i = 0; i < GW * GH; i++) {
    if (darkBackground) {
      if (gray[i] > median + 42) rawWall[i] = 1;
    } else {
      if (gray[i] < median - 34) rawWall[i] = 1;
    }
  }

  // Light 4-neighbor dilation to seal 1px wall anti-aliasing gaps
  const wallCost = new Float32Array(GW * GH);
  for (let y = 0; y < GH; y++) {
    for (let x = 0; x < GW; x++) {
      const idx = y * GW + x;
      if (rawWall[idx]) {
        wallCost[idx] = 42;
      } else if (
        (x > 0 && rawWall[idx - 1]) ||
        (x + 1 < GW && rawWall[idx + 1]) ||
        (y > 0 && rawWall[idx - GW]) ||
        (y + 1 < GH && rawWall[idx + GW])
      ) {
        wallCost[idx] = 14;
      } else {
        wallCost[idx] = 1;
      }
    }
  }

  const worldToCell = (wx: number, wy: number) => ({
    gx: Math.max(1, Math.min(GW - 2, Math.round(((wx - building.x) / Math.max(1, building.w)) * (GW - 1)))),
    gy: Math.max(1, Math.min(GH - 2, Math.round(((wy - building.y) / Math.max(1, building.d)) * (GH - 1)))),
  });
  const cellToWorld = (gx: number, gy: number) => ({
    x: round1(building.x + (gx / Math.max(1, GW - 1)) * building.w),
    y: round1(building.y + (gy / Math.max(1, GH - 1)) * building.d),
  });

  // Carve local doorway/text clearance around each room label center so room text & door thresholds don't trap A*
  for (const pl of places) {
    const c = worldToCell(pl.x, pl.y);
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const nx = c.gx + dx;
        const ny = c.gy + dy;
        if (nx >= 0 && nx < GW && ny >= 0 && ny < GH) {
          wallCost[ny * GW + nx] = 1.2;
        }
      }
    }
  }

  // Track shared corridor cells: cells already traversed by an earlier route get discounted cost (0.45)
  // so paths naturally bundle into ONE clean shared central corridor trunk instead of parallel spaghetti lines!
  const trunkDiscount = new Uint8Array(GW * GH);

  const runGridAStar = (
    sx: number,
    sy: number,
    tx: number,
    ty: number,
  ): { gx: number; gy: number }[] => {
    const total = GW * GH;
    const gScore = new Float32Array(total);
    gScore.fill(1e9);
    const parent = new Int32Array(total);
    parent.fill(-1);
    const parentDir = new Int8Array(total);
    parentDir.fill(-1);
    const closed = new Uint8Array(total);

    const startIdx = sy * GW + sx;
    const goalIdx = ty * GW + tx;
    gScore[startIdx] = 0;

    // Simple binary min-heap on [fScore, cellIdx]
    const heapIdx: number[] = [startIdx];
    const heapF: number[] = [Math.abs(tx - sx) + Math.abs(ty - sy)];

    const pushHeap = (idx: number, f: number) => {
      heapIdx.push(idx);
      heapF.push(f);
      let i = heapIdx.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heapF[p] <= heapF[i]) break;
        [heapIdx[p], heapIdx[i]] = [heapIdx[i], heapIdx[p]];
        [heapF[p], heapF[i]] = [heapF[i], heapF[p]];
        i = p;
      }
    };

    const popHeap = (): number => {
      const top = heapIdx[0];
      const lastIdx = heapIdx.pop()!;
      const lastF = heapF.pop()!;
      if (heapIdx.length > 0) {
        heapIdx[0] = lastIdx;
        heapF[0] = lastF;
        let i = 0;
        const n = heapIdx.length;
        while (true) {
          let smallest = i;
          const l = i * 2 + 1;
          const r = l + 1;
          if (l < n && heapF[l] < heapF[smallest]) smallest = l;
          if (r < n && heapF[r] < heapF[smallest]) smallest = r;
          if (smallest === i) break;
          [heapIdx[smallest], heapIdx[i]] = [heapIdx[i], heapIdx[smallest]];
          [heapF[smallest], heapF[i]] = [heapF[i], heapF[smallest]];
          i = smallest;
        }
      }
      return top;
    };

    const dirs = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];

    while (heapIdx.length > 0) {
      const cur = popHeap();
      if (closed[cur]) continue;
      if (cur === goalIdx) break;
      closed[cur] = 1;

      const cxCell = cur % GW;
      const cyCell = (cur - cxCell) / GW;
      const prevD = parentDir[cur];

      for (let d = 0; d < 4; d++) {
        const nx = cxCell + dirs[d][0];
        const ny = cyCell + dirs[d][1];
        if (nx < 1 || nx >= GW - 1 || ny < 1 || ny >= GH - 1) continue;
        const nIdx = ny * GW + nx;
        if (closed[nIdx]) continue;
        const baseStep = trunkDiscount[nIdx] ? 0.42 : wallCost[nIdx];
        const turnPen = prevD !== -1 && prevD !== d ? 0.35 : 0;
        const tentative = gScore[cur] + baseStep + turnPen;
        if (tentative < gScore[nIdx]) {
          gScore[nIdx] = tentative;
          parent[nIdx] = cur;
          parentDir[nIdx] = d;
          const h = (Math.abs(tx - nx) + Math.abs(ty - ny)) * 0.45;
          pushHeap(nIdx, tentative + h);
        }
      }
    }

    const cells: { gx: number; gy: number }[] = [];
    let cur = goalIdx;
    if (parent[cur] === -1 && cur !== startIdx) {
      return [
        { gx: sx, gy: sy },
        { gx: tx, gy: sy },
        { gx: tx, gy: ty },
      ];
    }
    while (cur !== -1) {
      const gx = cur % GW;
      const gy = (cur - gx) / GW;
      cells.push({ gx, gy });
      trunkDiscount[cur] = 1;
      if (cur === startIdx) break;
      cur = parent[cur];
    }
    cells.reverse();
    return cells;
  };

  // Build Prim's MST ordering over places starting from Entrance (or first place)
  const startIdx = Math.max(
    0,
    places.findIndex((p) => p.kind.toLowerCase().includes('entrance')),
  );
  const connected = new Set<number>([startIdx]);
  const treePairs: [number, number][] = [];
  while (connected.size < places.length) {
    let bestFrom = -1;
    let bestTo = -1;
    let bestD = Infinity;
    for (const ci of connected) {
      for (let j = 0; j < places.length; j++) {
        if (connected.has(j)) continue;
        const d = Math.abs(places[ci].x - places[j].x) + Math.abs(places[ci].y - places[j].y);
        if (d < bestD) {
          bestD = d;
          bestFrom = ci;
          bestTo = j;
        }
      }
    }
    if (bestFrom === -1 || bestTo === -1) break;
    connected.add(bestTo);
    treePairs.push([bestFrom, bestTo]);
  }

  const junctions: { key: string; x: number; y: number }[] = [];
  const walkEdges: { fromKey: string; toKey: string }[] = [];
  const walkPairSet = new Set<string>();

  const getOrCreateJunction = (wx: number, wy: number): string => {
    const existing = junctions.find((j) => Math.hypot(j.x - wx, j.y - wy) <= 2.3);
    if (existing) return existing.key;
    const key = `bp_j_${junctions.length + 1}`;
    junctions.push({ key, x: wx, y: wy });
    return key;
  };

  for (const [iA, iB] of treePairs) {
    const cA = worldToCell(places[iA].x, places[iA].y);
    const cB = worldToCell(places[iB].x, places[iB].y);
    const rawCells = runGridAStar(cA.gx, cA.gy, cB.gx, cB.gy);
    if (rawCells.length < 3) continue;

    // Extract direction-change corners along the interior hallway portion (trimming 2 cells at each room door)
    const trimStart = Math.min(2, Math.floor((rawCells.length - 1) / 3));
    const trimEnd = Math.max(trimStart + 1, rawCells.length - 1 - trimStart);
    const interior = rawCells.slice(trimStart, trimEnd + 1);
    if (interior.length === 0) continue;

    const corners: { gx: number; gy: number }[] = [interior[0]];
    for (let k = 1; k < interior.length - 1; k++) {
      const prev = corners[corners.length - 1];
      const curr = interior[k];
      const next = interior[k + 1];
      const dx1 = Math.sign(curr.gx - prev.gx);
      const dy1 = Math.sign(curr.gy - prev.gy);
      const dx2 = Math.sign(next.gx - curr.gx);
      const dy2 = Math.sign(next.gy - curr.gy);
      if (dx1 !== dx2 || dy1 !== dy2) {
        corners.push(curr);
      }
    }
    if (interior.length > 1) {
      corners.push(interior[interior.length - 1]);
    }

    let prevKey: string | null = null;
    for (const cn of corners) {
      const w = cellToWorld(cn.gx, cn.gy);
      // Avoid dropping a hallway junction right on top of a room label center
      if (places.some((pl) => Math.hypot(pl.x - w.x, pl.y - w.y) < 1.6)) {
        continue;
      }
      const jKey = getOrCreateJunction(w.x, w.y);
      if (prevKey && prevKey !== jKey) {
        const pairKey = prevKey < jKey ? `${prevKey}::${jKey}` : `${jKey}::${prevKey}`;
        if (!walkPairSet.has(pairKey)) {
          walkPairSet.add(pairKey);
          walkEdges.push({ fromKey: prevKey, toKey: jKey });
        }
      }
      prevKey = jKey;
    }
  }

  if (junctions.length === 0) {
    return synthesizeOrthogonalHallwaySpine(building, floorNodes);
  }
  return { junctions, walkEdges };
}
