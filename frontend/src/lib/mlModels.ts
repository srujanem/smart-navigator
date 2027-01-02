/**
 * Browser Neural ML Models Hub (100% On-Device WebGPU / SIMD WASM via @huggingface/transformers).
 *
 * Models included (all lazy-loaded on demand and cached in browser CacheStorage + IndexedDB):
 *  1. Xenova/dinov2-small (384-D Vision Transformer) -> Deep "Where am I?" scene recognition
 *  2. Deskewed CLAHE Plaque Detector + Xenova/trocr-small-printed -> Tilted / small / dim door numbers
 *  3. Xenova/all-MiniLM-L6-v2 (384-D Sentence Transformer) -> Meaning-aware indoor search
 */

const ML_IDB_NAME = 'navigator_ml_vectors_v1';
const ML_IDB_STORE = 'vecs';

let mlDbPromise: Promise<IDBDatabase | null> | null = null;
const memoryVecCache = new Map<string, number[]>();

function openMlVectorDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  if (!mlDbPromise) {
    mlDbPromise = new Promise((resolve) => {
      try {
        const req = window.indexedDB.open(ML_IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(ML_IDB_STORE)) {
            db.createObjectStore(ML_IDB_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return mlDbPromise;
}

async function getCachedVector(key: string): Promise<number[] | null> {
  if (memoryVecCache.has(key)) return memoryVecCache.get(key)!;
  const db = await openMlVectorDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(ML_IDB_STORE, 'readonly');
      const req = tx.objectStore(ML_IDB_STORE).get(key);
      req.onsuccess = () => {
        const val = req.result as Float32Array | number[] | undefined;
        if (val && val.length > 0) {
          const arr = Array.from(val);
          if (memoryVecCache.size > 400) {
            const first = memoryVecCache.keys().next().value;
            if (first) memoryVecCache.delete(first);
          }
          memoryVecCache.set(key, arr);
          resolve(arr);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function putCachedVector(key: string, vec: number[]): Promise<void> {
  if (memoryVecCache.size > 400) {
    const first = memoryVecCache.keys().next().value;
    if (first) memoryVecCache.delete(first);
  }
  memoryVecCache.set(key, vec);
  const db = await openMlVectorDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(ML_IDB_STORE, 'readwrite');
      tx.objectStore(ML_IDB_STORE).put(new Float32Array(vec), key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function fastTextHash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function hasWebGpu(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator;
}

type TransformersModule = typeof import('@huggingface/transformers');
let transformersModPromise: Promise<TransformersModule | null> | null = null;

async function loadTransformers(): Promise<TransformersModule | null> {
  if (typeof window === 'undefined') return null;
  if (!transformersModPromise) {
    transformersModPromise = import('@huggingface/transformers')
      .then((mod) => {
        try {
          if (mod.env) {
            mod.env.allowLocalModels = false;
            mod.env.useBrowserCache = true;
          }
        } catch {
          // Ignore env config warnings
        }
        return mod;
      })
      .catch(() => {
        transformersModPromise = null;
        return null;
      });
  }
  return transformersModPromise;
}

// ============================================================================
// 1. DINOV2-SMALL NEURAL VISUAL PLACE RECOGNITION ("WHERE AM I?")
// ============================================================================

type ImageFeatureFn = (
  input: string,
  options?: Record<string, unknown>,
) => Promise<{ data: Float32Array | number[] }>;

let dinoPipePromise: Promise<ImageFeatureFn | null> | null = null;

async function getDinoV2Pipeline(): Promise<ImageFeatureFn | null> {
  if (dinoPipePromise) return dinoPipePromise;
  dinoPipePromise = (async () => {
    const mod = await loadTransformers();
    if (!mod) return null;
    try {
      if (hasWebGpu()) {
        try {
          const gpuPipe = await mod.pipeline('image-feature-extraction', 'Xenova/dinov2-small', {
            dtype: 'q8',
            device: 'webgpu',
          });
          return gpuPipe as unknown as ImageFeatureFn;
        } catch {
          // Fall back cleanly to SIMD WASM
        }
      }
      const wasmPipe = await mod.pipeline('image-feature-extraction', 'Xenova/dinov2-small', {
        dtype: 'q8',
        device: 'wasm',
      });
      return wasmPipe as unknown as ImageFeatureFn;
    } catch {
      dinoPipePromise = null;
      return null;
    }
  })();
  return dinoPipePromise;
}

export async function warmupDinoV2Model(): Promise<{
  ready: boolean;
  backend: 'webgpu' | 'wasm' | 'unavailable';
}> {
  const backend: 'webgpu' | 'wasm' = hasWebGpu() ? 'webgpu' : 'wasm';
  const pipe = await getDinoV2Pipeline();
  return { ready: Boolean(pipe), backend: pipe ? backend : 'unavailable' };
}

export async function embedImageWithDinoV2(imgUrl: string): Promise<number[] | null> {
  if (!imgUrl) return null;
  const isPermanent = !imgUrl.startsWith('blob:');
  const cacheKey = isPermanent
    ? `dinov2:${imgUrl.length > 180 ? fastTextHash(imgUrl) : imgUrl}`
    : '';
  if (isPermanent) {
    const hit = await getCachedVector(cacheKey);
    if (hit) return hit;
  }

  const pipe = await getDinoV2Pipeline();
  if (!pipe) return null;

  try {
    const out = await pipe(imgUrl, { pooling: 'mean', normalize: true });
    const raw = Array.from(out.data);
    if (raw.length === 0) return null;
    let norm = 0;
    for (let i = 0; i < raw.length; i++) norm += raw[i] * raw[i];
    norm = Math.sqrt(norm) || 1;
    const vec = raw.map((v) => v / norm);
    if (isPermanent) {
      void putCachedVector(cacheKey, vec);
    }
    return vec;
  } catch {
    return null;
  }
}

export async function computeDinoV2SimilarityMap(
  queryUrl: string,
  refUrls: string[],
  timeoutMs = 7500,
): Promise<Map<string, number> | null> {
  if (!queryUrl || refUrls.length === 0) return null;

  const work = (async (): Promise<Map<string, number> | null> => {
    const qVec = await embedImageWithDinoV2(queryUrl);
    if (!qVec) return null;

    const scores = new Map<string, number>();
    await Promise.all(
      refUrls.map(async (rUrl) => {
        const rVec = await embedImageWithDinoV2(rUrl);
        if (rVec && rVec.length === qVec.length) {
          let dot = 0;
          for (let i = 0; i < qVec.length; i++) dot += qVec[i] * rVec[i];
          // Calibrate cosine similarity [-1..1] -> [0..1]
          scores.set(rUrl, Math.max(0, Math.min(1, (dot + 0.15) / 1.15)));
        }
      }),
    );
    return scores.size > 0 ? scores : null;
  })();

  return Promise.race([
    work,
    new Promise<null>((resolve) => window.setTimeout(() => resolve(null), timeoutMs)),
  ]);
}

// ============================================================================
// 2. TILT-DESKEWED + CLAHE SIGNBOARD PLAQUE DETECTOR & NEURAL TrOCR READER
// ============================================================================

export interface DetectedPlaqueCrop {
  canvas: HTMLCanvasElement;
  dataUrl: string;
  nx: number;
  ny: number;
  nw: number;
  nh: number;
}

/**
 * Finds small, dim, or angled door-number plaques inside a hallway photo,
 * estimates tilt angle (-14°..+14°) to deskew them straight, upscales 2.8x,
 * and applies tile-adaptive local contrast + unsharp sharpening.
 */
export function extractEnhancedDoorPlaqueCrops(
  el: CanvasImageSource,
  srcW: number,
  srcH: number,
): DetectedPlaqueCrop[] {
  if (typeof document === 'undefined' || srcW < 48 || srcH < 48) return [];

  const scanScale = Math.min(1, 360 / Math.max(srcW, srcH));
  const sw = Math.max(48, Math.round(srcW * scanScale));
  const sh = Math.max(36, Math.round(srcH * scanScale));
  const scanCanvas = document.createElement('canvas');
  scanCanvas.width = sw;
  scanCanvas.height = sh;
  const sctx = scanCanvas.getContext('2d', { willReadFrequently: true });
  if (!sctx) return [];
  sctx.drawImage(el, 0, 0, sw, sh);

  let gray: Float32Array;
  try {
    const d = sctx.getImageData(0, 0, sw, sh).data;
    gray = new Float32Array(sw * sh);
    for (let i = 0, p = 0; p < gray.length; p++, i += 4) {
      gray[p] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    }
  } catch {
    return [];
  }

  // Compute text-stroke horizontal gradient density over 12x9 grid (upper 82% of frame where door signs live)
  const GX = 12;
  const GY = 9;
  const cellEnergy = new Float32Array(GX * GY);
  const maxScanY = Math.floor(sh * 0.85);

  for (let y = 1; y < maxScanY - 1; y++) {
    const gy = Math.min(GY - 1, Math.floor((y / maxScanY) * GY));
    for (let x = 1; x < sw - 1; x++) {
      const gx = Math.min(GX - 1, Math.floor((x / sw) * GX));
      const idx = y * sw + x;
      const dx = Math.abs(gray[idx + 1] - gray[idx - 1]);
      const dy = Math.abs(gray[idx + sw] - gray[idx - sw]);
      // Text characters have strong vertical strokes (high dx) mixed with horizontal bars
      if (dx > 14) {
        cellEnergy[gy * GX + gx] += dx + dy * 0.45;
      }
    }
  }

  // Score 3x2 sliding plaque windows across the 12x9 grid
  const proposals: { nx: number; ny: number; nw: number; nh: number; score: number }[] = [];
  for (let gy = 0; gy <= GY - 2; gy++) {
    for (let gx = 0; gx <= GX - 3; gx++) {
      let sum = 0;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 3; dx++) {
          sum += cellEnergy[(gy + dy) * GX + (gx + dx)];
        }
      }
      if (sum > 220) {
        const x0 = gx / GX;
        const y0 = (gy / GY) * 0.85;
        const nw = 3 / GX;
        const nh = (2 / GY) * 0.85;
        proposals.push({
          nx: x0 + nw * 0.5,
          ny: y0 + nh * 0.5,
          nw: Math.min(0.55, nw * 1.35),
          nh: Math.min(0.38, nh * 1.45),
          score: sum,
        });
      }
    }
  }

  proposals.sort((a, b) => b.score - a.score);
  const picked: typeof proposals = [];
  for (const cand of proposals) {
    if (picked.some((p) => Math.hypot(p.nx - cand.nx, p.ny - cand.ny) < 0.22)) continue;
    picked.push(cand);
    if (picked.length >= 3) break;
  }

  const crops: DetectedPlaqueCrop[] = [];
  const candidateAngles = [-13, -8, -4, 0, 4, 8, 13];

  for (const reg of picked) {
    const x0 = Math.max(0, Math.round((reg.nx - reg.nw * 0.5) * srcW));
    const y0 = Math.max(0, Math.round((reg.ny - reg.nh * 0.5) * srcH));
    const rw = Math.min(srcW - x0, Math.max(32, Math.round(reg.nw * srcW)));
    const rh = Math.min(srcH - y0, Math.max(24, Math.round(reg.nh * srcH)));
    if (rw < 24 || rh < 16) continue;

    // Estimate tilt skew angle by maximizing horizontal row-variance on a small probe canvas
    const probeW = 96;
    const probeH = Math.max(36, Math.round((rh / rw) * probeW));
    const probe = document.createElement('canvas');
    probe.width = probeW;
    probe.height = probeH;
    const pctx = probe.getContext('2d', { willReadFrequently: true });
    let bestAngleDeg = 0;
    let bestRowVar = -1;

    if (pctx) {
      for (const deg of candidateAngles) {
        pctx.save();
        pctx.fillStyle = '#808080';
        pctx.fillRect(0, 0, probeW, probeH);
        pctx.translate(probeW * 0.5, probeH * 0.5);
        pctx.rotate((-deg * Math.PI) / 180);
        pctx.drawImage(el, x0, y0, rw, rh, -probeW * 0.5, -probeH * 0.5, probeW, probeH);
        pctx.restore();
        const pd = pctx.getImageData(0, 0, probeW, probeH).data;
        let rowEdgeEnergy = 0;
        let prevRowMean = 128;
        for (let py = 3; py < probeH - 3; py++) {
          let rSum = 0;
          for (let px = 6; px < probeW - 6; px++) {
            const o = (py * probeW + px) * 4;
            rSum += (pd[o] + pd[o + 1] + pd[o + 2]) * 0.3333;
          }
          const rMean = rSum / Math.max(1, probeW - 12);
          const diff = rMean - prevRowMean;
          rowEdgeEnergy += diff * diff;
          prevRowMean = rMean;
        }
        if (rowEdgeEnergy > bestRowVar) {
          bestRowVar = rowEdgeEnergy;
          bestAngleDeg = deg;
        }
      }
    }

    // Render 2.6x upscaled, deskewed plaque crop
    const upScale = Math.min(3.2, Math.max(1.8, 360 / Math.max(rw, 1)));
    const outW = Math.min(720, Math.max(180, Math.round(rw * upScale)));
    const outH = Math.min(420, Math.max(72, Math.round(rh * upScale)));
    const outCanvas = document.createElement('canvas');
    outCanvas.width = outW;
    outCanvas.height = outH;
    const octx = outCanvas.getContext('2d', { willReadFrequently: true });
    if (!octx) continue;

    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';
    octx.fillStyle = '#ffffff';
    octx.fillRect(0, 0, outW, outH);
    octx.save();
    octx.translate(outW * 0.5, outH * 0.5);
    if (bestAngleDeg !== 0) {
      octx.rotate((-bestAngleDeg * Math.PI) / 180);
    }
    octx.drawImage(el, x0, y0, rw, rh, -outW * 0.5, -outH * 0.5, outW, outH);
    octx.restore();

    // Local contrast stretch + unsharp sharpening so dim/blurry door numbers become crisp
    try {
      const imgD = octx.getImageData(0, 0, outW, outH);
      const px = imgD.data;
      const lum = new Float32Array(outW * outH);
      let lo = 255;
      let hi = 0;
      const hist = new Uint32Array(256);
      for (let i = 0, k = 0; k < lum.length; k++, i += 4) {
        const g = (77 * px[i] + 150 * px[i + 1] + 29 * px[i + 2]) >> 8;
        lum[k] = g;
        hist[g]++;
      }
      const totalPx = lum.length;
      let acc = 0;
      for (let v = 0; v < 256; v++) {
        acc += hist[v];
        if (acc >= totalPx * 0.03) {
          lo = v;
          break;
        }
      }
      acc = 0;
      for (let v = 255; v >= 0; v--) {
        acc += hist[v];
        if (acc >= totalPx * 0.03) {
          hi = v;
          break;
        }
      }
      const span = Math.max(28, hi - lo);
      const invertDarkSign = (lo + hi) * 0.5 < 108;

      for (let y = 0; y < outH; y++) {
        for (let x = 0; x < outW; x++) {
          const k = y * outW + x;
          let g = ((lum[k] - lo) / span) * 255;
          if (x > 0 && x < outW - 1 && y > 0 && y < outH - 1) {
            const blurNeighbor =
              (lum[k - 1] + lum[k + 1] + lum[k - outW] + lum[k + outW]) * 0.25;
            const sharpDelta = ((lum[k] - blurNeighbor) / span) * 255;
            g += sharpDelta * 0.65;
          }
          let v = Math.max(0, Math.min(255, Math.round(g)));
          if (invertDarkSign) v = 255 - v;
          const o = k * 4;
          px[o] = v;
          px[o + 1] = v;
          px[o + 2] = v;
        }
      }
      octx.putImageData(imgD, 0, 0);
    } catch {
      // Keep deskewed RGB crop
    }

    crops.push({
      canvas: outCanvas,
      dataUrl: outCanvas.toDataURL('image/jpeg', 0.9),
      nx: reg.nx,
      ny: reg.ny,
      nw: reg.nw,
      nh: reg.nh,
    });
  }

  return crops;
}

type TrOcrFn = (input: string) => Promise<{ generated_text?: string }[]>;
let trocrPipePromise: Promise<TrOcrFn | null> | null = null;

async function getTrOcrPipeline(): Promise<TrOcrFn | null> {
  if (trocrPipePromise) return trocrPipePromise;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
  trocrPipePromise = (async () => {
    const mod = await loadTransformers();
    if (!mod) return null;
    try {
      const pipe = await mod.pipeline('image-to-text', 'Xenova/trocr-small-printed', {
        dtype: 'q8',
        device: 'wasm',
      });
      return pipe as unknown as TrOcrFn;
    } catch {
      trocrPipePromise = null;
      return null;
    }
  })();
  return trocrPipePromise;
}

export async function readPlaqueCropsWithTrOcr(
  crops: DetectedPlaqueCrop[],
  timeoutMs = 6500,
): Promise<{ text: string; crop: DetectedPlaqueCrop }[]> {
  if (crops.length === 0) return [];
  const work = (async () => {
    const pipe = await getTrOcrPipeline();
    if (!pipe) return [];
    const hits: { text: string; crop: DetectedPlaqueCrop }[] = [];
    for (const crop of crops.slice(0, 2)) {
      try {
        const res = await pipe(crop.dataUrl);
        const txt = (res?.[0]?.generated_text || '').replace(/\s+/g, ' ').trim();
        if (txt && /[A-Za-z0-9]/.test(txt)) {
          hits.push({ text: txt, crop });
        }
      } catch {
        // Ignore single crop error
      }
    }
    return hits;
  })();

  return Promise.race([
    work,
    new Promise<{ text: string; crop: DetectedPlaqueCrop }[]>((resolve) =>
      window.setTimeout(() => resolve([]), timeoutMs),
    ),
  ]);
}

// ============================================================================
// 3. MINILM NEURAL SEMANTIC MEANING SEARCH (Xenova/all-MiniLM-L6-v2)
// ============================================================================

type TextFeatureFn = (
  input: string,
  options?: Record<string, unknown>,
) => Promise<{ data: Float32Array | number[] }>;

let miniLmPipePromise: Promise<TextFeatureFn | null> | null = null;

async function getMiniLmPipeline(): Promise<TextFeatureFn | null> {
  if (miniLmPipePromise) return miniLmPipePromise;
  miniLmPipePromise = (async () => {
    const mod = await loadTransformers();
    if (!mod) return null;
    try {
      const pipe = await mod.pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', {
        dtype: 'q8',
        device: 'wasm',
      });
      return pipe as unknown as TextFeatureFn;
    } catch {
      miniLmPipePromise = null;
      return null;
    }
  })();
  return miniLmPipePromise;
}

export function warmupSemanticSearchModel(): void {
  void getMiniLmPipeline();
}

async function embedTextMiniLm(text: string, cacheable: boolean): Promise<number[] | null> {
  const clean = text.trim().toLowerCase();
  if (!clean) return null;
  const key = `minilm:${fastTextHash(clean)}`;
  if (cacheable) {
    const cached = await getCachedVector(key);
    if (cached) return cached;
  }
  const pipe = await getMiniLmPipeline();
  if (!pipe) return null;
  try {
    const out = await pipe(clean, { pooling: 'mean', normalize: true });
    const vec = Array.from(out.data);
    if (vec.length === 0) return null;
    if (cacheable) {
      void putCachedVector(key, vec);
    }
    return vec;
  } catch {
    return null;
  }
}

export async function scoreSemanticMeaningSearch(
  query: string,
  items: { id: string; text: string }[],
  timeoutMs = 3500,
): Promise<Map<string, number> | null> {
  const q = query.trim();
  if (q.length < 2 || items.length === 0) return null;

  const work = (async (): Promise<Map<string, number> | null> => {
    const qVec = await embedTextMiniLm(q, false);
    if (!qVec) return null;
    const scores = new Map<string, number>();
    for (const item of items) {
      const iVec = await embedTextMiniLm(item.text, true);
      if (iVec && iVec.length === qVec.length) {
        let dot = 0;
        for (let i = 0; i < qVec.length; i++) dot += qVec[i] * iVec[i];
        if (dot > 0.28) {
          scores.set(item.id, dot);
        }
      }
    }
    return scores.size > 0 ? scores : null;
  })();

  return Promise.race([
    work,
    new Promise<null>((resolve) => window.setTimeout(() => resolve(null), timeoutMs)),
  ]);
}
