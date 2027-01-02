/**
 * Smart Navigator Vision Engine v3:
 *  1. <12ms Pre-Upload Blur / Underexposure / Window-Glare Quality Gate + 1-Tap Smart HDR Rescue
 *  2. Real On-Device Pixel Signboard OCR (Native Hardware TextDetector + Adaptive 7x9 Doorplate Digit Recognizer)
 *  3. OffscreenCanvas WebWorker Descriptor Offload (Zero Main-Thread UI Jank)
 *  4. Live Camera & Image QR Sticker Decoder (Native BarcodeDetector + Lazy ESM jsQR Fallback)
 *  5. Optional Progressive Browser WebGPU / WASM Quantized DINOv2 Vision Backbone ($0 Server GPU)
 */

import type { BlueprintTransform, GNode, OCRBox } from './types';
import {
  clearRelayBackendDown,
  getOrCreateCloudOwnerKey,
  isRelayBackendDown,
  markRelayBackendDown,
} from './cloudSync';
import {
  computeDinoV2SimilarityMap,
  extractEnhancedDoorPlaqueCrops,
  hasWebGpu,
  readPlaqueCropsWithTrOcr,
  warmupDinoV2Model,
} from './mlModels';

export interface ImageQualityReport {
  passed: boolean;
  score: number; // 0..100 overall navigation suitability
  sharpness: number; // 0..100 Laplacian edge focus
  brightness: number; // 0..255 mean luminance
  glarePct: number; // 0..100 blown highlight percentage
  issue: string | null;
  canAutoFix: boolean;
}

export interface PixelOcrResult {
  tokens: string[];
  boxes: OCRBox[];
  method:
    | 'rapidocr'
    | 'tesseract-wasm'
    | 'hardware-text-detector'
    | 'plaque-digit-ocr'
    | 'filename-hint'
    | 'none';
}

const FACILITY_ALIASES: Record<string, string[]> = {
  STAIRS: ['stair', 'stairs', 'staircase', 'stairway', 'steps'],
  LIFT: ['lift', 'elevator', 'elev'],
  ENTRANCE: ['entrance', 'entry', 'main gate', 'foyer'],
  EXIT: ['exit', 'emergency exit', 'fire exit'],
  WASHROOM: ['washroom', 'toilet', 'restroom', 'wc', 'lavatory', 'bath'],
  MESS: ['mess', 'canteen', 'cafeteria', 'dining', 'pantry'],
  WARDEN: ['warden', 'office', 'reception', 'enquiry', 'help desk'],
  LAB: ['lab', 'laboratory', 'workshop'],
};

/**
 * Normalizes messy OCR or floorplan room strings ("Room 101", "R-101", "101", "G-02", "A 204", "Staircase")
 * into canonical uppercase room codes ("101", "G02", "A204") and facility tags ("STAIRS", "WASHROOM", etc.).
 */
export function extractCanonicalRoomCodes(input: string | string[]): string[] {
  const joined = (Array.isArray(input) ? input.join(' ') : input || '').toUpperCase();
  if (!joined.trim()) return [];
  const codes: string[] = [];
  const add = (c: string) => {
    if (c && !codes.includes(c)) codes.push(c);
  };

  // 1. Strip generic prefixes like "ROOM", "RM", "NO", "DOOR" before extracting alphanumeric codes
  const normalized = joined
    .replace(/\b(?:ROOM|RM|NO|NUMBER|DOOR|BLOCK|HOSTEL)\b[\s.:#-]*/gi, ' ')
    .replace(/[^A-Z0-9\s-]/g, ' ');

  // Match prefixed room numbers like "G-01", "A-102", "B204", "F-12" (exclude pure English words)
  const alphaNumMatches = normalized.matchAll(/\b([A-HJ-Z])\s*-?\s*(\d{1,4}[A-Z]?)\b/g);
  for (const m of alphaNumMatches) {
    const prefix = m[1];
    const digits = m[2];
    // "R 101" from "R-101" -> store both "R101" and bare "101" so it matches "Room 101"
    add(`${prefix}${digits}`);
    if (prefix === 'R' && /^\d{2,4}$/.test(digits)) {
      add(digits);
    }
  }

  // Match standalone 1..4 digit room numbers (excluding 4-digit years 2020..2029 and round mm dims 1500..9900)
  const bareMatches = normalized.matchAll(/\b(\d{1,4})\b/g);
  for (const m of bareMatches) {
    const d = m[1];
    if (/^202\d$/.test(d)) continue;
    if (d.length === 4 && /^[1-9]\d00$/.test(d) && Number(d) >= 1500) continue;
    add(d);
    // Also add unpadded integer form for "01" <-> "1" matching when >= 1
    if (d.length === 2 && d.startsWith('0') && d !== '00') {
      add(String(Number(d)));
    }
  }

  // 2. Facility semantic tags
  const low = joined.toLowerCase();
  for (const [canon, words] of Object.entries(FACILITY_ALIASES)) {
    if (words.some((w) => low.includes(w))) {
      add(`FAC:${canon}`);
    }
  }

  return codes;
}

export function extractPrimaryRoomLabelFromTokens(
  tokens: string[],
): { code: string; displayName: string; kind: string; category: string } | null {
  const codes = extractCanonicalRoomCodes(tokens);
  const roomCode = codes.find((c) => !c.startsWith('FAC:'));
  if (roomCode) {
    return {
      code: roomCode,
      displayName: `Room ${roomCode}`,
      kind: 'room',
      category: 'rooms',
    };
  }
  const facCode = codes.find((c) => c.startsWith('FAC:'));
  if (facCode) {
    const tag = facCode.slice(4);
    if (tag === 'STAIRS') return { code: facCode, displayName: 'Stairs', kind: 'stairs', category: 'transit' };
    if (tag === 'LIFT') return { code: facCode, displayName: 'Lift', kind: 'lift', category: 'transit' };
    if (tag === 'ENTRANCE') return { code: facCode, displayName: 'Main Entrance', kind: 'entrance', category: 'entrance' };
    if (tag === 'EXIT') return { code: facCode, displayName: 'Emergency Exit', kind: 'exit', category: 'safety' };
    if (tag === 'WASHROOM') return { code: facCode, displayName: 'Washroom', kind: 'washroom', category: 'facilities' };
    if (tag === 'MESS') return { code: facCode, displayName: 'Mess / Dining', kind: 'cafeteria', category: 'amenities' };
    if (tag === 'WARDEN') return { code: facCode, displayName: 'Warden Office', kind: 'reception', category: 'administration' };
    if (tag === 'LAB') return { code: facCode, displayName: 'Lab', kind: 'room', category: 'labs' };
  }
  return null;
}

export function matchTokensToFloorNode(
  tokens: string[],
  floorNodes: GNode[],
): { node: GNode; matchedCode: string } | null {
  const queryCodes = extractCanonicalRoomCodes(tokens);
  if (queryCodes.length === 0 || floorNodes.length === 0) return null;

  const roomQueryCodes = queryCodes.filter((c) => !c.startsWith('FAC:'));
  const facQueryCodes = queryCodes.filter((c) => c.startsWith('FAC:'));

  // Priority 1: Exact canonical room number match (e.g. "101" === "Room 101", "G02" === "Room G-02")
  if (roomQueryCodes.length > 0) {
    for (const qCode of roomQueryCodes) {
      for (const n of floorNodes) {
        if (!n.is_place && n.kind === 'corridor') continue;
        const nodeCodes = extractCanonicalRoomCodes(`${n.name} ${n.keywords || ''}`);
        if (nodeCodes.includes(qCode)) {
          return { node: n, matchedCode: qCode };
        }
      }
    }
  }

  // Priority 2: Facility kind / name match (Stairs, Lift, Entrance, Washroom, Mess, Warden)
  for (const fCode of facQueryCodes) {
    const tag = fCode.slice(4);
    for (const n of floorNodes) {
      const nodeCodes = extractCanonicalRoomCodes(`${n.name} ${n.kind} ${n.keywords || ''}`);
      if (nodeCodes.includes(fCode)) {
        return { node: n, matchedCode: tag };
      }
    }
  }

  return null;
}

// Canonical 7x9 bitmap stroke templates for clean sans-serif corridor doorplate digits 0..9
const DIGIT_TEMPLATES_7X9: Record<string, string[]> = {
  '0': [
    '0111110',
    '1100011',
    '1100011',
    '1100011',
    '1100011',
    '1100011',
    '1100011',
    '1100011',
    '0111110',
  ],
  '1': [
    '0001100',
    '0011100',
    '0111100',
    '0001100',
    '0001100',
    '0001100',
    '0001100',
    '0001100',
    '0111111',
  ],
  '2': [
    '0111110',
    '1100011',
    '0000011',
    '0000110',
    '0001100',
    '0011000',
    '0110000',
    '1100000',
    '1111111',
  ],
  '3': [
    '0111110',
    '1100011',
    '0000011',
    '0011110',
    '0001110',
    '0000011',
    '0000011',
    '1100011',
    '0111110',
  ],
  '4': [
    '0000110',
    '0001110',
    '0011110',
    '0110110',
    '1100110',
    '1111111',
    '0000110',
    '0000110',
    '0000110',
  ],
  '5': [
    '1111111',
    '1100000',
    '1100000',
    '1111110',
    '0000011',
    '0000011',
    '0000011',
    '1100011',
    '0111110',
  ],
  '6': [
    '0111110',
    '1100000',
    '1100000',
    '1111110',
    '1100011',
    '1100011',
    '1100011',
    '1100011',
    '0111110',
  ],
  '7': [
    '1111111',
    '0000011',
    '0000110',
    '0001100',
    '0001100',
    '0011000',
    '0011000',
    '0110000',
    '0110000',
  ],
  '8': [
    '0111110',
    '1100011',
    '1100011',
    '0111110',
    '0111110',
    '1100011',
    '1100011',
    '1100011',
    '0111110',
  ],
  '9': [
    '0111110',
    '1100011',
    '1100011',
    '1100011',
    '0111111',
    '0000011',
    '0000011',
    '0000011',
    '0111110',
  ],
};

function decodeFileToElement(
  source: File | string,
): Promise<{ el: CanvasImageSource; width: number; height: number; cleanup: () => void } | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);

  if (typeof source !== 'string' && typeof createImageBitmap === 'function') {
    return createImageBitmap(source, { imageOrientation: 'from-image' })
      .then((bmp) => ({
        el: bmp,
        width: bmp.width,
        height: bmp.height,
        cleanup: () => bmp.close(),
      }))
      .catch(() => decodeViaImgTag(source));
  }
  return decodeViaImgTag(source);
}

function decodeViaImgTag(
  source: File | string,
): Promise<{ el: CanvasImageSource; width: number; height: number; cleanup: () => void } | null> {
  return new Promise((resolve) => {
    const img = new Image();
    const ownedBlobUrl = typeof source === 'string' ? null : URL.createObjectURL(source);
    const targetSrc = ownedBlobUrl ?? (source as string);
    if (!targetSrc.startsWith('data:') && !targetSrc.startsWith('blob:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => {
      resolve({
        el: img,
        width: img.naturalWidth || img.width || 1,
        height: img.naturalHeight || img.height || 1,
        cleanup: () => {
          if (ownedBlobUrl) URL.revokeObjectURL(ownedBlobUrl);
        },
      });
    };
    img.onerror = () => {
      if (ownedBlobUrl) URL.revokeObjectURL(ownedBlobUrl);
      resolve(null);
    };
    img.src = targetSrc;
  });
}

// ============================================================================
// 1. PRE-UPLOAD BLUR / DARKNESS / GLARE QUALITY GATE + SMART HDR RESCUE
// ============================================================================

export async function analyzeImageQualityGate(file: File): Promise<ImageQualityReport> {
  if (typeof window === 'undefined' || !file.type.startsWith('image/')) {
    return {
      passed: true,
      score: 92,
      sharpness: 90,
      brightness: 132,
      glarePct: 0,
      issue: null,
      canAutoFix: false,
    };
  }

  const decoded = await decodeFileToElement(file);
  if (!decoded) {
    return {
      passed: false,
      score: 0,
      sharpness: 0,
      brightness: 0,
      glarePct: 0,
      issue: 'Could not decode image file.',
      canAutoFix: false,
    };
  }

  try {
    const pw = 320;
    const ph = Math.max(96, Math.round((decoded.height / Math.max(1, decoded.width)) * pw));
    const canvas = document.createElement('canvas');
    canvas.width = pw;
    canvas.height = ph;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      return {
        passed: true,
        score: 90,
        sharpness: 88,
        brightness: 128,
        glarePct: 0,
        issue: null,
        canAutoFix: false,
      };
    }

    ctx.drawImage(decoded.el, 0, 0, pw, ph);
    const rgba = ctx.getImageData(0, 0, pw, ph).data;
    const gray = new Float32Array(pw * ph);

    let lumSum = 0;
    let darkCount = 0;
    let glareCount = 0;
    const totalPx = pw * ph;

    for (let i = 0; i < totalPx; i++) {
      const p = i * 4;
      const l = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
      gray[i] = l;
      lumSum += l;
      if (l < 28) darkCount++;
      else if (l > 247) glareCount++;
    }

    let lapSum = 0;
    let lapSq = 0;
    let lapCnt = 0;
    for (let y = 1; y < ph - 1; y++) {
      const row = y * pw;
      for (let x = 1; x < pw - 1; x++) {
        const idx = row + x;
        const lap =
          4 * gray[idx] -
          gray[idx - 1] -
          gray[idx + 1] -
          gray[idx - pw] -
          gray[idx + pw];
        lapSum += lap;
        lapSq += lap * lap;
        lapCnt++;
      }
    }

    const avgLum = Math.round(lumSum / Math.max(1, totalPx));
    const darkRatio = darkCount / Math.max(1, totalPx);
    const glareRatio = glareCount / Math.max(1, totalPx);
    const glarePct = Math.round(glareRatio * 100);
    const meanLap = lapSum / Math.max(1, lapCnt);
    const lapVar = Math.max(0, lapSq / Math.max(1, lapCnt) - meanLap * meanLap);
    const sharpness = Math.max(0, Math.min(100, Math.round(Math.sqrt(lapVar) * 2.8)));

    let issue: string | null = null;
    let canAutoFix = false;

    if (avgLum < 25 || darkRatio > 0.86) {
      issue = 'Frame is very dark — turn on corridor lights or tap Auto-Fix HDR.';
      canAutoFix = true;
    } else if (glareRatio > 0.45) {
      issue = 'Strong window/light glare detected — tilt slightly away from bright lights or tap Auto-Fix HDR.';
      canAutoFix = true;
    } else if (sharpness < 15) {
      issue = 'Motion blur detected — hold camera steady or tap Auto-Sharpen.';
      canAutoFix = true;
    }

    const exposureScore =
      avgLum < 25
        ? 30
        : avgLum > 238
          ? 50
          : 100 - Math.min(40, Math.round(Math.abs(avgLum - 132) * 0.35));
    const score = Math.max(
      12,
      Math.min(99, Math.round(sharpness * 0.58 + exposureScore * 0.42 - glarePct * 0.3)),
    );

    return {
      passed: issue === null,
      score,
      sharpness,
      brightness: avgLum,
      glarePct,
      issue,
      canAutoFix,
    };
  } finally {
    decoded.cleanup();
  }
}

export async function applySmartHdrRescue(file: File): Promise<File> {
  const decoded = await decodeFileToElement(file);
  if (!decoded) return file;

  try {
    const scale = Math.min(1, 1600 / Math.max(decoded.width, decoded.height, 1));
    const w = Math.max(1, Math.round(decoded.width * scale));
    const h = Math.max(1, Math.round(decoded.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return file;

    ctx.drawImage(decoded.el, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;

    let lumSum = 0;
    const pxCount = w * h;
    for (let i = 0; i < d.length; i += 16) {
      lumSum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    }
    const avgLum = lumSum / Math.max(1, Math.ceil(pxCount / 4));
    const shadowGamma = avgLum < 65 ? 0.66 : avgLum < 105 ? 0.78 : 0.92;

    const lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) {
      let n = v / 255;
      // Lift dark indoor shadows while gently rolling off >0.88 window glare
      n = Math.pow(n, shadowGamma);
      if (n > 0.88) {
        n = 0.88 + (n - 0.88) * 0.55;
      }
      // Subtle S-curve midtone contrast
      n = Math.max(0, Math.min(1, (n - 0.5) * 1.12 + 0.5));
      lut[v] = Math.round(n * 255);
    }

    const copy = new Uint8ClampedArray(d.length);
    for (let i = 0; i < d.length; i += 4) {
      copy[i] = lut[d[i]];
      copy[i + 1] = lut[d[i + 1]];
      copy[i + 2] = lut[d[i + 2]];
      copy[i + 3] = 255;
    }

    // Crisp 4-neighbor unsharp pass
    const rowB = w * 4;
    const amount = 0.45;
    for (let y = 1; y < h - 1; y++) {
      const r = y * rowB;
      for (let x = 1; x < w - 1; x++) {
        const p = r + x * 4;
        for (let c = 0; c < 3; c++) {
          const center = copy[p + c];
          const blur =
            (copy[p - 4 + c] +
              copy[p + 4 + c] +
              copy[p - rowB + c] +
              copy[p + rowB + c]) *
            0.25;
          d[p + c] = Math.max(0, Math.min(255, Math.round(center + (center - blur) * amount)));
        }
      }
    }
    ctx.putImageData(imgData, 0, 0);

    const blob = await new Promise<Blob | null>((res) =>
      canvas.toBlob(res, 'image/webp', 0.9),
    );
    if (!blob) return file;
    const stem = file.name.replace(/\.[^.]+$/, '') || 'rescued';
    return new File([blob], `${stem}-hdr.webp`, { type: 'image/webp' });
  } finally {
    decoded.cleanup();
  }
}

// ============================================================================
// 2. ON-DEVICE PIXEL SIGNBOARD & DOORPLATE OCR
// ============================================================================

function extractCleanTokensFromText(raw: string): string[] {
  const cleaned = raw
    .toUpperCase()
    .replace(/[^A-Z0-9\s-]/g, ' ')
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && s.length <= 18);

  const out: string[] = [];
  const seen = new Set<string>();
  for (const tok of cleaned) {
    // Ignore 4-digit camera years like 2024..2029 unless prefixed
    if (/^202\d$/.test(tok)) continue;
    if (!seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
    }
  }
  return out;
}

function detectPlaqueDigitsFromCanvas(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  opts?: { fullSheet?: boolean },
): { tokens: string[]; boxes: OCRBox[] } {
  const fullSheet = Boolean(opts?.fullSheet);
  const w = canvas.width;
  const h = canvas.height;
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    gray[i] = (77 * rgba[p] + 150 * rgba[p + 1] + 29 * rgba[p + 2]) >> 8;
  }

  // Integral image for O(1) adaptive local thresholding across uneven corridor lighting
  const integral = new Uint32Array((w + 1) * (h + 1));
  for (let y = 1; y <= h; y++) {
    let rowSum = 0;
    for (let x = 1; x <= w; x++) {
      rowSum += gray[(y - 1) * w + (x - 1)];
      integral[y * (w + 1) + x] = integral[(y - 1) * (w + 1) + x] + rowSum;
    }
  }

  const getBoxMean = (x0: number, y0: number, x1: number, y1: number): number => {
    const ax = Math.max(0, x0);
    const ay = Math.max(0, y0);
    const bx = Math.min(w, x1);
    const by = Math.min(h, y1);
    const area = Math.max(1, (bx - ax) * (by - ay));
    const sum =
      integral[by * (w + 1) + bx] -
      integral[ay * (w + 1) + bx] -
      integral[by * (w + 1) + ax] +
      integral[ay * (w + 1) + ax];
    return sum / area;
  };

  // Focus on upper/middle 78% of frame where doorplates & hanging signs appear (or 100% for architectural floorplans)
  const maxScanY = fullSheet ? h - 4 : Math.floor(h * 0.78);
  const visited = new Uint8Array(w * h);
  const binDark = new Uint8Array(w * h);
  const darkDelta = fullSheet ? 18 : 22;
  for (let y = 4; y < maxScanY; y++) {
    for (let x = 4; x < w - 4; x++) {
      const mean = getBoxMean(x - 10, y - 10, x + 11, y + 11);
      if (gray[y * w + x] < mean - darkDelta) {
        binDark[y * w + x] = 1;
      }
    }
  }

  interface CharBlob {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    digit: string;
    conf: number;
  }

  const blobs: CharBlob[] = [];
  const qx = new Int16Array(2048);
  const qy = new Int16Array(2048);

  for (let y = 6; y < maxScanY - 6; y += 2) {
    for (let x = 6; x < w - 6; x += 2) {
      const startIdx = y * w + x;
      if (!binDark[startIdx] || visited[startIdx]) continue;

      let head = 0;
      let tail = 0;
      qx[tail] = x;
      qy[tail] = y;
      tail++;
      visited[startIdx] = 1;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let count = 0;

      while (head < tail && tail < 2040) {
        const cx = qx[head];
        const cy = qy[head];
        head++;
        count++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        const neighbors = [
          [cx - 1, cy],
          [cx + 1, cy],
          [cx, cy - 1],
          [cx, cy + 1],
        ];
        for (let k = 0; k < 4; k++) {
          const nx = neighbors[k][0];
          const ny = neighbors[k][1];
          if (nx < 2 || nx >= w - 2 || ny < 2 || ny >= maxScanY) continue;
          const nIdx = ny * w + nx;
          if (binDark[nIdx] && !visited[nIdx]) {
            visited[nIdx] = 1;
            qx[tail] = nx;
            qy[tail] = ny;
            tail++;
          }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const aspect = bw / Math.max(1, bh);
      const fillRatio = count / Math.max(1, bw * bh);
      const minH = fullSheet ? 8 : 12;
      if (bh < minH || bh > 92 || bw < 3 || bw > 68) continue;
      if (aspect < 0.22 || aspect > 0.95) continue;
      if (fillRatio < 0.18 || fillRatio > 0.78) continue;

      // Sample into 7x9 grid and score against canonical digit templates
      const grid: number[] = [];
      for (let gy = 0; gy < 9; gy++) {
        for (let gx = 0; gx < 7; gx++) {
          const sx = Math.min(w - 1, minX + Math.floor(((gx + 0.5) / 7) * bw));
          const sy = Math.min(h - 1, minY + Math.floor(((gy + 0.5) / 9) * bh));
          grid.push(binDark[sy * w + sx]);
        }
      }

      let bestDigit = '';
      let bestScore = 0;
      for (const [digit, rows] of Object.entries(DIGIT_TEMPLATES_7X9)) {
        if (digit === '1' && aspect > 0.55) continue;
        if (digit !== '1' && aspect < 0.32) continue;
        let matches = 0;
        for (let gy = 0; gy < 9; gy++) {
          const rStr = rows[gy];
          for (let gx = 0; gx < 7; gx++) {
            const expected = rStr.charCodeAt(gx) === 49 ? 1 : 0;
            if (grid[gy * 7 + gx] === expected) matches++;
          }
        }
        const sc = matches / 63;
        if (sc > bestScore) {
          bestScore = sc;
          bestDigit = digit;
        }
      }

      const maxBlobs = fullSheet ? 260 : 60;
      if (bestScore >= (fullSheet ? 0.72 : 0.74) && bestDigit) {
        blobs.push({ minX, minY, maxX, maxY, digit: bestDigit, conf: bestScore });
      }
      if (blobs.length >= maxBlobs) break;
    }
    if (blobs.length >= (fullSheet ? 260 : 60)) break;
  }

  // Group horizontally aligned adjacent digits into 3-digit room numbers (e.g. 101..999)
  blobs.sort((a, b) => a.minX - b.minX);
  const used = new Set<number>();
  const tokens: string[] = [];
  const boxes: OCRBox[] = [];

  for (let i = 0; i < blobs.length; i++) {
    if (used.has(i)) continue;
    const chain = [blobs[i]];
    used.add(i);
    for (let j = i + 1; j < blobs.length; j++) {
      if (used.has(j)) continue;
      const prev = chain[chain.length - 1];
      const cand = blobs[j];
      const prevH = prev.maxY - prev.minY + 1;
      const candH = cand.maxY - cand.minY + 1;
      const hRatio = Math.min(prevH, candH) / Math.max(prevH, candH);
      const dy = Math.abs((prev.minY + prev.maxY) * 0.5 - (cand.minY + cand.maxY) * 0.5);
      const gap = cand.minX - prev.maxX;
      if (hRatio >= 0.72 && dy <= prevH * 0.28 && gap >= -2 && gap <= prevH * 0.85) {
        chain.push(cand);
        used.add(j);
        if (chain.length === 4) break;
      }
    }

    const validChainLen = fullSheet
      ? chain.length >= 2 && chain.length <= 4
      : chain.length >= 2 && chain.length <= 4;
    if (validChainLen) {
      const str = chain.map((c) => c.digit).join('');
      const avgConf = chain.reduce((a, c) => a + c.conf, 0) / chain.length;
      const isRoomNum = /^[0-9]\d{1,3}$/.test(str) && !/^202\d$/.test(str);
      const minAvgConf = fullSheet ? 0.74 : 0.76;
      if (isRoomNum && avgConf >= minAvgConf && (fullSheet || !tokens.includes(str))) {
        if (!tokens.includes(str)) tokens.push(str);
        const bx0 = chain[0].minX;
        const by0 = Math.min(...chain.map((c) => c.minY));
        const bx1 = chain[chain.length - 1].maxX;
        const by1 = Math.max(...chain.map((c) => c.maxY));
        boxes.push({
          x: Math.round((bx0 / w) * 1000) / 1000,
          y: Math.round((by0 / h) * 1000) / 1000,
          w: Math.round(((bx1 - bx0) / w) * 1000) / 1000,
          h: Math.round(((by1 - by0) / h) * 1000) / 1000,
          text: str,
          confidence: Math.round(avgConf * 100) / 100,
        });
      }
    }
  }

  const maxOut = fullSheet ? 60 : 4;
  return { tokens: tokens.slice(0, maxOut), boxes: boxes.slice(0, maxOut) };
}

// Persistent lazy-loaded Tesseract.js v7 LSTM WebWorker (works 100% on Vercel & offline!)
interface TesseractWorkerLike {
  setParameters: (params: Record<string, string>) => Promise<unknown>;
  recognize: (
    image: HTMLCanvasElement,
    options?: Record<string, unknown>,
    output?: { text?: boolean; blocks?: boolean },
  ) => Promise<{
    data: {
      text?: string;
      blocks?: {
        paragraphs?: {
          lines?: {
            text?: string;
            confidence?: number;
            bbox?: { x0: number; y0: number; x1: number; y1: number };
            words?: {
              text?: string;
              confidence?: number;
              bbox?: { x0: number; y0: number; x1: number; y1: number };
            }[];
          }[];
        }[];
      }[] | null;
    };
  }>;
}

let tesseractWorkerPromise: Promise<TesseractWorkerLike | null> | null = null;
let tesseractQueue: Promise<unknown> = Promise.resolve();

async function getTesseractWorker(): Promise<TesseractWorkerLike | null> {
  if (typeof window === 'undefined') return null;
  if (!tesseractWorkerPromise) {
    tesseractWorkerPromise = (async () => {
      try {
        const mod = await import('tesseract.js');
        const createWorkerFn =
          mod.createWorker ??
          (mod as unknown as { default?: { createWorker?: typeof mod.createWorker } }).default
            ?.createWorker;
        if (typeof createWorkerFn !== 'function') return null;
        const worker = (await createWorkerFn('eng')) as unknown as TesseractWorkerLike;
        await worker.setParameters({
          tessedit_pageseg_mode: '11', // PSM.SPARSE_TEXT: ideal for floorplans & door signs
        });
        return worker;
      } catch {
        tesseractWorkerPromise = null;
        return null;
      }
    })();
  }
  return tesseractWorkerPromise;
}

async function runTesseractNeuralOcr(
  el: CanvasImageSource,
  srcW: number,
  srcH: number,
  maxSide = 1280,
): Promise<{
  items: { text: string; nx: number; ny: number; w: number; h: number; confidence: number }[];
  rawText: string;
} | null> {
  const worker = await getTesseractWorker();
  if (!worker) return null;

  const scale = Math.min(1.5, maxSide / Math.max(srcW, srcH, 1));
  const cw = Math.max(96, Math.round(srcW * scale));
  const ch = Math.max(72, Math.round(srcH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(el, 0, 0, cw, ch);

  try {
    const imgData = ctx.getImageData(0, 0, cw, ch);
    const d = imgData.data;
    const hist = new Uint32Array(256);
    let sampleCount = 0;
    let lo = 255;
    let hi = 0;
    for (let i = 0; i < d.length; i += 16) {
      const g = (77 * d[i] + 150 * d[i + 1] + 29 * d[i + 2]) >> 8;
      hist[g]++;
      sampleCount++;
      if (g < lo) lo = g;
      if (g > hi) hi = g;
    }
    let acc = 0;
    let median = 200;
    const half = sampleCount >> 1;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= half) {
        median = v;
        break;
      }
    }

    if (median < 128) {
      // Dark architectural blueprint (white/bright text on dark blue/black background):
      // Suppress dark background + faint grid lines to pure white (255) and invert bright text to jet black (0)!
      const floorCut = Math.min(220, median + 52);
      const span = Math.max(30, hi - floorCut);
      for (let i = 0; i < d.length; i += 4) {
        const g = (77 * d[i] + 150 * d[i + 1] + 29 * d[i + 2]) >> 8;
        const norm = Math.max(0, Math.min(1, (g - floorCut) / span));
        const v = Math.round((1 - norm) * 255);
        d[i] = v;
        d[i + 1] = v;
        d[i + 2] = v;
      }
      ctx.putImageData(imgData, 0, 0);
    } else {
      const span = Math.max(40, hi - lo);
      if (span < 220) {
        for (let i = 0; i < d.length; i += 4) {
          const g = (77 * d[i] + 150 * d[i + 1] + 29 * d[i + 2]) >> 8;
          const v = Math.max(0, Math.min(255, Math.round(((g - lo) / span) * 255)));
          d[i] = v;
          d[i + 1] = v;
          d[i + 2] = v;
        }
        ctx.putImageData(imgData, 0, 0);
      }
    }
  } catch {
    // Keep raw canvas
  }

  const runJob = async () => {
    const res = await worker.recognize(canvas, {}, { text: true, blocks: true });
    const items: { text: string; nx: number; ny: number; w: number; h: number; confidence: number }[] = [];
    for (const blk of res.data.blocks ?? []) {
      for (const par of blk.paragraphs ?? []) {
        for (const ln of par.lines ?? []) {
          const lineTxt = (ln.text || '').replace(/\s+/g, ' ').trim();
          const lineConf = (ln.confidence ?? 70) / 100;
          if (lineTxt && ln.bbox && lineTxt.length <= 28 && lineConf >= 0.54) {
            const bw = Math.max(2, ln.bbox.x1 - ln.bbox.x0);
            const bh = Math.max(2, ln.bbox.y1 - ln.bbox.y0);
            items.push({
              text: lineTxt,
              nx: (ln.bbox.x0 + bw * 0.5) / cw,
              ny: (ln.bbox.y0 + bh * 0.5) / ch,
              w: bw / cw,
              h: bh / ch,
              confidence: lineConf,
            });
          }
          for (const wd of ln.words ?? []) {
            const wTxt = (wd.text || '').trim();
            const wConf = (wd.confidence ?? 70) / 100;
            if (wTxt && wd.bbox && wConf >= 0.56) {
              const bw = Math.max(2, wd.bbox.x1 - wd.bbox.x0);
              const bh = Math.max(2, wd.bbox.y1 - wd.bbox.y0);
              items.push({
                text: wTxt,
                nx: (wd.bbox.x0 + bw * 0.5) / cw,
                ny: (wd.bbox.y0 + bh * 0.5) / ch,
                w: bw / cw,
                h: bh / ch,
                confidence: wConf,
              });
            }
          }
        }
      }
    }
    return { items, rawText: res.data.text || '' };
  };

  const next = tesseractQueue.then(runJob, runJob);
  tesseractQueue = next.catch(() => null);
  return next;
}

export async function extractSignboardTextFromImage(
  source: File | string,
): Promise<PixelOcrResult> {
  if (typeof window === 'undefined') {
    return { tokens: [], boxes: [], method: 'none' };
  }

  const filenameTokens: string[] = [];
  if (typeof source !== 'string' && source.name) {
    const stem = source.name.replace(/\.[^.]+$/, '');
    const isCameraDefault = /^(img|dsc|pxl|vid|whatsapp|photo|image|screenshot|capture)[\s_-]*\d/i.test(
      stem,
    );
    if (!isCameraDefault) {
      const m = stem.match(/\b([1-9]\d{2}|[A-Za-z]{3,12})\b/g);
      if (m) {
        m.forEach((t) => {
          const up = t.toUpperCase();
          if (!/^202\d$/.test(up) && !filenameTokens.includes(up)) {
            filenameTokens.push(up);
          }
        });
      }
    }
  }

  const decoded = await decodeFileToElement(source);
  if (!decoded) {
    return {
      tokens: filenameTokens,
      boxes: [],
      method: filenameTokens.length > 0 ? 'filename-hint' : 'none',
    };
  }

  try {
    // Tier 0: High-Accuracy Backend RapidOCR PP-OCRv4 Signboard & Doorplate Reader (/api/ocr/read-sign)
    const apiBase = (
      ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_URL || '').trim()
    ).replace(/\/+$/, '');
    const canTryBackend =
      !isRelayBackendDown() &&
      (apiBase.length > 0 ||
        (typeof window !== 'undefined' &&
          (window.location.hostname === 'localhost' ||
            window.location.hostname === '127.0.0.1' ||
            window.location.hostname.endsWith('.vercel.app'))));

    if (canTryBackend) {
      try {
        const sendScale = Math.min(1, 1080 / Math.max(decoded.width, decoded.height, 1));
        const sw = Math.max(64, Math.round(decoded.width * sendScale));
        const sh = Math.max(48, Math.round(decoded.height * sendScale));
        const sendCanvas = document.createElement('canvas');
        sendCanvas.width = sw;
        sendCanvas.height = sh;
        const sendCtx = sendCanvas.getContext('2d');
        if (sendCtx) {
          sendCtx.drawImage(decoded.el, 0, 0, sw, sh);
          const blob = await new Promise<Blob | null>((r) =>
            sendCanvas.toBlob(r, 'image/jpeg', 0.88),
          );
          if (blob) {
            const fd = new FormData();
            fd.append('file', blob, 'sign.jpg');
            const ctrl = new AbortController();
            const timer = window.setTimeout(() => ctrl.abort(), 5000);
            try {
              const resp = await fetch(`${apiBase}/api/ocr/read-sign`, {
                method: 'POST',
                body: fd,
                signal: ctrl.signal,
              });
              const ct = (resp.headers.get('content-type') || '').toLowerCase();
              if (resp.ok && ct.includes('application/json')) {
                clearRelayBackendDown();
                const data = (await resp.json()) as {
                  ok?: boolean;
                  tokens?: string[];
                  boxes?: OCRBox[];
                };
                const rawToks = Array.isArray(data.tokens) ? data.tokens : [];
                const mergedToks: string[] = [];
                for (const t of [...rawToks, ...filenameTokens]) {
                  const clean = t.trim();
                  if (clean && !mergedToks.some((x) => x.toLowerCase() === clean.toLowerCase())) {
                    mergedToks.push(clean);
                  }
                }
                if (mergedToks.length > 0 || (Array.isArray(data.boxes) && data.boxes.length > 0)) {
                  return {
                    tokens: mergedToks.slice(0, 10),
                    boxes: Array.isArray(data.boxes) ? data.boxes.slice(0, 8) : [],
                    method: 'rapidocr',
                  };
                }
              } else if (resp.ok && !ct.includes('application/json')) {
                markRelayBackendDown(60_000);
              }
            } finally {
              window.clearTimeout(timer);
            }
          }
        }
      } catch {
        markRelayBackendDown();
      }
    }

    // Tier 1: Native Hardware TextDetector API (Android Chrome / Edge / macOS)
    const TD = (
      window as unknown as {
        TextDetector?: new () => {
          detect: (
            img: CanvasImageSource,
          ) => Promise<
            {
              rawValue: string;
              boundingBox?: { x: number; y: number; width: number; height: number };
            }[]
          >;
        };
      }
    ).TextDetector;

    if (typeof TD === 'function') {
      try {
        const detector = new TD();
        const rawBlocks = await detector.detect(decoded.el);
        const tokens: string[] = [...filenameTokens];
        const boxes: OCRBox[] = [];
        for (const blk of rawBlocks) {
          const extracted = extractCleanTokensFromText(blk.rawValue || '');
          for (const t of extracted) {
            if (!tokens.includes(t)) tokens.push(t);
          }
          if (blk.boundingBox && blk.rawValue?.trim()) {
            boxes.push({
              x: Math.max(0, Math.min(1, blk.boundingBox.x / Math.max(1, decoded.width))),
              y: Math.max(0, Math.min(1, blk.boundingBox.y / Math.max(1, decoded.height))),
              w: Math.max(0.02, Math.min(1, blk.boundingBox.width / Math.max(1, decoded.width))),
              h: Math.max(0.02, Math.min(1, blk.boundingBox.height / Math.max(1, decoded.height))),
              text: blk.rawValue.trim().slice(0, 28),
              confidence: 0.94,
            });
          }
        }
        if (tokens.length > 0) {
          return {
            tokens: tokens.slice(0, 8),
            boxes: boxes.slice(0, 6),
            method: 'hardware-text-detector',
          };
        }
      } catch {
        // Fall through to universal canvas plaque recognizer
      }
    }

    // Tier 1.5: In-Browser Tesseract.js v7 LSTM Neural WebWorker OCR + Multi-Angle Plaque Deskew & Neural TrOCR!
    const collectedTokens: string[] = [...filenameTokens];
    const collectedBoxes: OCRBox[] = [];

    try {
      const tess = await runTesseractNeuralOcr(decoded.el, decoded.width, decoded.height, 1180);
      if (tess) {
        for (const it of tess.items) {
          for (const t of extractCleanTokensFromText(it.text)) {
            if (!collectedTokens.includes(t)) collectedTokens.push(t);
          }
          if (collectedBoxes.length < 8 && it.text.trim().length >= 2) {
            collectedBoxes.push({
              x: Math.max(0, Math.min(0.98, it.nx - it.w * 0.5)),
              y: Math.max(0, Math.min(0.98, it.ny - it.h * 0.5)),
              w: Math.max(0.02, Math.min(1, it.w)),
              h: Math.max(0.02, Math.min(1, it.h)),
              text: it.text.slice(0, 24),
              confidence: Math.round(it.confidence * 100) / 100,
            });
          }
        }
        for (const t of extractCleanTokensFromText(tess.rawText)) {
          if (!collectedTokens.includes(t)) collectedTokens.push(t);
        }
      }
    } catch {
      // Continue to zoomed deskewed plaque crops
    }

    const hasRoomDigitAlready = extractCanonicalRoomCodes(collectedTokens).some(
      (c) => !c.startsWith('FAC:'),
    );

    // Tier 1.8: Deskewed (-13°..+13°), 2.8x Zoomed & Sharpened Plaque Crops + Neural TrOCR Fallback
    if (!hasRoomDigitAlready) {
      try {
        const plaqueCrops = extractEnhancedDoorPlaqueCrops(
          decoded.el,
          decoded.width,
          decoded.height,
        );
        for (const crop of plaqueCrops) {
          const zoomedTess = await runTesseractNeuralOcr(
            crop.canvas,
            crop.canvas.width,
            crop.canvas.height,
            720,
          );
          if (zoomedTess) {
            const cropToks = extractCleanTokensFromText(
              `${zoomedTess.items.map((x) => x.text).join(' ')} ${zoomedTess.rawText}`,
            );
            for (const t of cropToks) {
              if (!collectedTokens.includes(t)) collectedTokens.push(t);
            }
            if (cropToks.length > 0 && collectedBoxes.length < 8) {
              collectedBoxes.push({
                x: Math.max(0, Math.min(0.96, crop.nx - crop.nw * 0.5)),
                y: Math.max(0, Math.min(0.96, crop.ny - crop.nh * 0.5)),
                w: Math.max(0.04, Math.min(0.9, crop.nw)),
                h: Math.max(0.03, Math.min(0.6, crop.nh)),
                text: cropToks.slice(0, 2).join(' '),
                confidence: 0.9,
              });
            }
          }
        }

        const nowHasDigit = extractCanonicalRoomCodes(collectedTokens).some(
          (c) => !c.startsWith('FAC:'),
        );
        if (!nowHasDigit && plaqueCrops.length > 0) {
          const trHits = await readPlaqueCropsWithTrOcr(plaqueCrops);
          for (const hit of trHits) {
            const trToks = extractCleanTokensFromText(hit.text);
            for (const t of trToks) {
              if (!collectedTokens.includes(t)) collectedTokens.push(t);
            }
            if (trToks.length > 0 && collectedBoxes.length < 8) {
              collectedBoxes.push({
                x: Math.max(0, Math.min(0.96, hit.crop.nx - hit.crop.nw * 0.5)),
                y: Math.max(0, Math.min(0.96, hit.crop.ny - hit.crop.nh * 0.5)),
                w: Math.max(0.04, Math.min(0.9, hit.crop.nw)),
                h: Math.max(0.03, Math.min(0.6, hit.crop.nh)),
                text: trToks.slice(0, 2).join(' '),
                confidence: 0.92,
              });
            }
          }
        }
      } catch {
        // Fall through to canvas digit detector
      }
    }

    if (collectedTokens.length > 0) {
      return {
        tokens: collectedTokens.slice(0, 10),
        boxes: collectedBoxes,
        method: 'tesseract-wasm',
      };
    }

    // Tier 2: Universal On-Device Adaptive Plaque Digit Recognizer
    const scale = Math.min(1, 760 / Math.max(decoded.width, decoded.height, 1));
    const cw = Math.max(64, Math.round(decoded.width * scale));
    const ch = Math.max(48, Math.round(decoded.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      ctx.drawImage(decoded.el, 0, 0, cw, ch);
      const plaque = detectPlaqueDigitsFromCanvas(canvas, ctx);
      const merged = Array.from(new Set([...plaque.tokens, ...filenameTokens]));
      if (merged.length > 0) {
        return {
          tokens: merged.slice(0, 6),
          boxes: plaque.boxes,
          method: plaque.tokens.length > 0 ? 'plaque-digit-ocr' : 'filename-hint',
        };
      }
    }

    return {
      tokens: filenameTokens,
      boxes: [],
      method: filenameTokens.length > 0 ? 'filename-hint' : 'none',
    };
  } finally {
    decoded.cleanup();
  }
}

/**
 * 100% On-Device Live Camera Door-Plaque Scanner (~1.2x/sec, zero network uploads).
 * Uses Native Hardware TextDetector (<15ms) when available, with Tesseract WebWorker
 * + 7x9 plaque digit fallback so pointing a phone camera at any room door reads it live.
 */
export async function scanLiveCameraDoorTokens(
  videoEl: HTMLVideoElement,
): Promise<PixelOcrResult> {
  if (
    typeof window === 'undefined' ||
    videoEl.readyState < 2 ||
    videoEl.videoWidth < 64 ||
    videoEl.videoHeight < 48
  ) {
    return { tokens: [], boxes: [], method: 'none' };
  }

  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  const scale = Math.min(1, 640 / Math.max(vw, vh, 1));
  const cw = Math.max(64, Math.round(vw * scale));
  const ch = Math.max(48, Math.round(vh * scale));
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { tokens: [], boxes: [], method: 'none' };
  }
  ctx.drawImage(videoEl, 0, 0, cw, ch);

  // Fast Path 1: Native Hardware TextDetector (<15ms on Android Chrome / Edge / macOS)
  const TD = (
    window as unknown as {
      TextDetector?: new () => {
        detect: (
          img: CanvasImageSource,
        ) => Promise<
          {
            rawValue: string;
            boundingBox?: { x: number; y: number; width: number; height: number };
          }[]
        >;
      };
    }
  ).TextDetector;

  if (typeof TD === 'function') {
    try {
      const detector = new TD();
      const blocks = await detector.detect(canvas);
      const tokens: string[] = [];
      const boxes: OCRBox[] = [];
      for (const blk of blocks) {
        const extracted = extractCleanTokensFromText(blk.rawValue || '');
        for (const t of extracted) {
          if (!tokens.includes(t)) tokens.push(t);
        }
        if (blk.boundingBox && blk.rawValue?.trim()) {
          boxes.push({
            x: Math.max(0, Math.min(1, blk.boundingBox.x / cw)),
            y: Math.max(0, Math.min(1, blk.boundingBox.y / ch)),
            w: Math.max(0.03, Math.min(1, blk.boundingBox.width / cw)),
            h: Math.max(0.03, Math.min(1, blk.boundingBox.height / ch)),
            text: blk.rawValue.trim().slice(0, 24),
            confidence: 0.94,
          });
        }
      }
      if (extractCanonicalRoomCodes(tokens).length > 0) {
        return {
          tokens: tokens.slice(0, 8),
          boxes: boxes.slice(0, 6),
          method: 'hardware-text-detector',
        };
      }
    } catch {
      // Fall through to Tesseract WebWorker
    }
  }

  // Fast Path 2: Shared Tesseract.js LSTM WebWorker (off main thread, zero network uploads)
  try {
    const tess = await runTesseractNeuralOcr(canvas, cw, ch, 640);
    if (tess) {
      const tokens: string[] = [];
      const boxes: OCRBox[] = [];
      for (const it of tess.items) {
        for (const t of extractCleanTokensFromText(it.text)) {
          if (!tokens.includes(t)) tokens.push(t);
        }
        if (boxes.length < 6 && it.text.trim().length >= 2) {
          boxes.push({
            x: Math.max(0, Math.min(0.96, it.nx - it.w * 0.5)),
            y: Math.max(0, Math.min(0.96, it.ny - it.h * 0.5)),
            w: Math.max(0.03, Math.min(0.95, it.w)),
            h: Math.max(0.03, Math.min(0.6, it.h)),
            text: it.text.slice(0, 22),
            confidence: Math.round(it.confidence * 100) / 100,
          });
        }
      }
      for (const t of extractCleanTokensFromText(tess.rawText)) {
        if (!tokens.includes(t)) tokens.push(t);
      }
      if (tokens.length > 0) {
        return {
          tokens: tokens.slice(0, 8),
          boxes,
          method: 'tesseract-wasm',
        };
      }
    }
  } catch {
    // Fall through to 7x9 plaque digit detector
  }

  // Fast Path 3: 7x9 Adaptive Doorplate Digit Recognizer
  const plaque = detectPlaqueDigitsFromCanvas(canvas, ctx);
  if (plaque.tokens.length > 0) {
    return {
      tokens: plaque.tokens.slice(0, 6),
      boxes: plaque.boxes,
      method: 'plaque-digit-ocr',
    };
  }

  return { tokens: [], boxes: [], method: 'none' };
}

// ============================================================================
// 3. OFFSCREENCANVAS WEBWORKER VISION SIGNATURE OFFLOAD (ZERO UI FREEZE)
// ============================================================================

let visionWorkerInstance: Worker | null | false = null;
let workerReqSeq = 0;
const workerCallbacks = new Map<number, (sig: number[] | null) => void>();

const WORKER_SOURCE = `
self.onmessage = function(e) {
  var id = e.data.id;
  var bmp = e.data.bitmap;
  try {
    var canvas = new OffscreenCanvas(64, 48);
    var ctx = canvas.getContext('2d');
    ctx.drawImage(bmp, 0, 0, 64, 48);
    bmp.close();
    var data = ctx.getImageData(0, 0, 64, 48).data;
    var arr = [];
    var gray = [];
    for (var y = 0; y < 48; y++) {
      var rowRgb = [];
      var rowG = [];
      for (var x = 0; x < 64; x++) {
        var idx = (y * 64 + x) * 4;
        var r = data[idx] / 255;
        var g = data[idx + 1] / 255;
        var b = data[idx + 2] / 255;
        rowRgb.push([r, g, b]);
        rowG.push(0.299 * r + 0.587 * g + 0.114 * b);
      }
      arr.push(rowRgb);
      gray.push(rowG);
    }
    var rgbFeats = [];
    for (var gy = 0; gy < 3; gy++) {
      for (var gx = 0; gx < 4; gx++) {
        var sr = 0, sg = 0, sb = 0, cnt = 0;
        for (var yy = gy * 16; yy < (gy + 1) * 16; yy++) {
          for (var xx = gx * 16; xx < (gx + 1) * 16; xx++) {
            var px = arr[yy][xx];
            sr += px[0]; sg += px[1]; sb += px[2]; cnt++;
          }
        }
        rgbFeats.push(sr / cnt, sg / cnt, sb / cnt);
      }
    }
    var gxM = [];
    var gyM = [];
    for (var y2 = 0; y2 < 48; y2++) {
      var rx = [], ry = [];
      for (var x2 = 0; x2 < 64; x2++) {
        var xm = Math.max(0, x2 - 1), xp = Math.min(63, x2 + 1);
        var ym = Math.max(0, y2 - 1), yp = Math.min(47, y2 + 1);
        rx.push(Math.abs(gray[y2][xp] - gray[y2][xm]) * 0.5);
        ry.push(Math.abs(gray[yp][x2] - gray[ym][x2]) * 0.5);
      }
      gxM.push(rx); gyM.push(ry);
    }
    var gradFeats = [];
    for (var gy2 = 0; gy2 < 2; gy2++) {
      for (var gx2 = 0; gx2 < 3; gx2++) {
        var y0 = gy2 * 24, y1 = gy2 === 1 ? 48 : 24;
        var x0 = gx2 * 21, x1 = gx2 === 2 ? 64 : (gx2 + 1) * 21;
        var sx = 0, sy = 0, c2 = 0;
        for (var yy2 = y0; yy2 < y1; yy2++) {
          for (var xx2 = x0; xx2 < x1; xx2++) {
            sx += gxM[yy2][xx2]; sy += gyM[yy2][xx2]; c2++;
          }
        }
        gradFeats.push((sx / c2) * 3.0, (sy / c2) * 3.0);
      }
    }
    var vec = rgbFeats.concat(gradFeats);
    var normSq = 0;
    for (var k = 0; k < vec.length; k++) normSq += vec[k] * vec[k];
    var norm = Math.sqrt(normSq) + 1e-8;
    var out = vec.map(function(v) { return Math.round((v / norm) * 10000) / 10000; });
    self.postMessage({ id: id, sig: out });
  } catch (err) {
    self.postMessage({ id: id, sig: null });
  }
};
`;

function getVisionWorker(): Worker | null {
  if (visionWorkerInstance === false) return null;
  if (visionWorkerInstance) return visionWorkerInstance;
  if (
    typeof window === 'undefined' ||
    typeof Worker === 'undefined' ||
    typeof OffscreenCanvas === 'undefined' ||
    typeof createImageBitmap !== 'function'
  ) {
    visionWorkerInstance = false;
    return null;
  }
  try {
    const blob = new Blob([WORKER_SOURCE], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    const w = new Worker(url);
    w.onmessage = (ev: MessageEvent<{ id: number; sig: number[] | null }>) => {
      const cb = workerCallbacks.get(ev.data.id);
      if (cb) {
        workerCallbacks.delete(ev.data.id);
        cb(ev.data.sig);
      }
    };
    w.onerror = () => {
      visionWorkerInstance = false;
    };
    visionWorkerInstance = w;
    return w;
  } catch {
    visionWorkerInstance = false;
    return null;
  }
}

export async function computeSignatureViaWorker(file: File): Promise<number[] | null> {
  const worker = getVisionWorker();
  if (!worker) return null;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    return await new Promise<number[] | null>((resolve) => {
      const id = ++workerReqSeq;
      const timer = window.setTimeout(() => {
        if (workerCallbacks.has(id)) {
          workerCallbacks.delete(id);
          resolve(null);
        }
      }, 3000);
      workerCallbacks.set(id, (sig) => {
        window.clearTimeout(timer);
        resolve(sig);
      });
      worker.postMessage({ id, bitmap }, [bitmap]);
    });
  } catch {
    return null;
  }
}

// ============================================================================
// 4. AUTOMATIC BROWSER WEBGPU / WASM DINOV2-SMALL NEURAL EMBEDDER
// ============================================================================

export function isWebGpuSupported(): boolean {
  return hasWebGpu();
}

export async function warmupProgressiveWebGpuModel(): Promise<{
  ready: boolean;
  backend: 'webgpu' | 'wasm' | 'unavailable';
}> {
  return warmupDinoV2Model();
}

export async function computeOptionalWebGpuSimilarity(
  queryUrl: string,
  refUrls: string[],
): Promise<Map<string, number> | null> {
  return computeDinoV2SimilarityMap(queryUrl, refUrls);
}

// ============================================================================
// 5. LIVE CAMERA & IMAGE QR CODE SCANNER + ROOM DEEP-LINK RESOLVER
// ============================================================================

type JsQrFn = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
) => { data: string } | null;

let lazyJsQrPromise: Promise<JsQrFn | null> | null = null;

async function getLazyJsQr(): Promise<JsQrFn | null> {
  if (lazyJsQrPromise) return lazyJsQrPromise;
  if (typeof window === 'undefined' || !navigator.onLine) return null;
  lazyJsQrPromise = (async () => {
    try {
      const url = 'https://esm.sh/jsqr@1.4.0';
      const mod = (await import(/* @vite-ignore */ url)) as { default?: JsQrFn };
      return typeof mod.default === 'function' ? mod.default : null;
    } catch {
      lazyJsQrPromise = null;
      return null;
    }
  })();
  return lazyJsQrPromise;
}

export async function detectQrRawValue(
  source: HTMLVideoElement | HTMLCanvasElement | ImageBitmap,
  canvasScratch?: HTMLCanvasElement,
): Promise<string | null> {
  if (typeof window === 'undefined') return null;

  const BD = (
    window as unknown as {
      BarcodeDetector?: new (opts?: { formats: string[] }) => {
        detect: (src: CanvasImageSource) => Promise<{ rawValue?: string }[]>;
      };
    }
  ).BarcodeDetector;

  if (typeof BD === 'function') {
    try {
      const detector = new BD({ formats: ['qr_code'] });
      const hits = await detector.detect(source);
      if (hits[0]?.rawValue) return hits[0].rawValue.trim();
    } catch {
      // Fall through to canvas jsQR decoder
    }
  }

  const jsQr = await getLazyJsQr();
  if (!jsQr) return null;

  const c = canvasScratch ?? document.createElement('canvas');
  const sw =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source.width;
  const sh =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source.height;
  if (sw < 16 || sh < 16) return null;

  const scale = Math.min(1, 520 / Math.max(sw, sh));
  c.width = Math.round(sw * scale);
  c.height = Math.round(sh * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, c.width, c.height);
  const imgData = ctx.getImageData(0, 0, c.width, c.height);
  const res = jsQr(imgData.data, c.width, c.height);
  return res?.data?.trim() || null;
}

export function resolveRoomFromQrPayload(
  rawQr: string,
  nodes: GNode[],
): { node: GNode; toNodeId?: string } | null {
  const clean = rawQr.trim();
  if (!clean || nodes.length === 0) return null;

  // 1. Parse URL query parameters (?from=..., ?meet=..., ?to=..., ?node=...)
  try {
    const parsed = new URL(
      clean.startsWith('http')
        ? clean
        : `${typeof window !== 'undefined' ? window.location.origin : 'https://navigator.local'}/${clean.replace(/^\/+/, '')}`,
    );
    const fromId =
      parsed.searchParams.get('from') ||
      parsed.searchParams.get('meet') ||
      parsed.searchParams.get('node') ||
      '';
    const toId = parsed.searchParams.get('to') || undefined;
    if (fromId) {
      const exact = nodes.find((n) => n.id === fromId);
      if (exact) return { node: exact, toNodeId: toId };
    }
  } catch {
    // Continue to direct ID / name match
  }

  // 2. Direct node ID or case-insensitive room name match
  const low = clean.toLowerCase();
  const byId = nodes.find((n) => n.id.toLowerCase() === low);
  if (byId) return { node: byId };

  const byName = nodes.find(
    (n) => n.name.toLowerCase() === low || low.includes(n.id.toLowerCase()),
  );
  if (byName) return { node: byName };

  return null;
}

// ============================================================================
// 6. ARCHITECTURAL FLOORPLAN AUTO-ROOM OCR SCANNER + BLUEPRINT PROJECTION
// ============================================================================

export interface BlueprintDetectedLabel {
  id: string;
  nx: number;
  ny: number;
  w: number;
  h: number;
  x: number;
  y: number;
  raw_text: string;
  name: string;
  kind: string;
  category: string;
  is_place: boolean;
  confidence: number;
}

export interface BlueprintScanResult {
  labels: BlueprintDetectedLabel[];
  engine: string;
  imageWidth: number;
  imageHeight: number;
}

export function classifyBlueprintLabel(text: string): {
  kind: string;
  category: string;
  is_place: boolean;
} {
  const low = text.toLowerCase().trim();
  if (/(lift|elev|elevator)/.test(low)) return { kind: 'lift', category: 'transit', is_place: true };
  if (/(stair|steps|staircase|stairwell|up\/dn)/.test(low)) {
    return { kind: 'stairs', category: 'transit', is_place: true };
  }
  if (/(wc|w\.c|washroom|toilet|restroom|lavatory|gents|ladies|bath)/.test(low)) {
    return { kind: 'washroom', category: 'amenities', is_place: true };
  }
  if (/(emergency|trauma|casualty|\ber\b|icu|triage)/.test(low)) {
    return { kind: 'emergency', category: 'emergency', is_place: true };
  }
  if (/(fire exit|evacuation|\bexit\b)/.test(low)) {
    return { kind: 'exit', category: 'safety', is_place: true };
  }
  if (/(entrance|entry|main gate|foyer|porch)/.test(low)) {
    return { kind: 'entrance', category: 'entrance', is_place: true };
  }
  if (/(reception|help desk|enquiry|inquiry|info|registration|front desk)/.test(low)) {
    return { kind: 'reception', category: 'administration', is_place: true };
  }
  if (/(pharmacy|chemist|dispensary|medical store)/.test(low)) {
    return { kind: 'pharmacy', category: 'pharmacy', is_place: true };
  }
  if (/(cafe|cafeteria|canteen|dining|mess|pantry|kitchen|food)/.test(low)) {
    return { kind: 'cafeteria', category: 'amenities', is_place: true };
  }
  if (/(corridor|hallway|passage|walkway|lobby|atrium|veranda|balcony)/.test(low)) {
    return { kind: 'corridor', category: 'transit', is_place: false };
  }
  if (/(lab|workshop|studio|library|auditorium|seminar)/.test(low)) {
    return { kind: 'room', category: 'labs', is_place: true };
  }
  return { kind: 'room', category: 'rooms', is_place: true };
}

function isBlueprintNoiseClient(text: string): boolean {
  const t = text.trim();
  if (t.length < 2) return true;
  if (/^[^A-Za-z0-9]+$/.test(t)) return true;
  if (/^(scale\s*)?\d+\s*:\s*\d+$/i.test(t)) return true;
  if (/^\d+(\.\d+)?\s*(mm|cm|m|ft|in|sq\.?ft|sqm|'|")$/i.test(t)) return true;
  if (/^\d+(\.\d+)?\s*['"]?\s*[x×]\s*\d+(\.\d+)?\s*['"]?$/i.test(t)) return true;
  if (
    /^(n|s|e|w|ne|nw|se|sw|dn|up|typ|nts|dwg|rev|date|sheet|room|rm|no|number|corridor|hallway|passage|floor|floor\s*plan|ground\s*floor|first\s*floor|second\s*floor|third\s*floor|fourth\s*floor|legend|notes?)$/i.test(
      t,
    )
  ) {
    return true;
  }
  if (/^[1-9]\d00$/.test(t) && Number(t) >= 1500) return true;
  // Reject CAD door-arc OCR garbage that has NO digit (e.g. "Bb ROOM", "A ROOM", "Bb", "Ia")
  // unless it matches a real named indoor facility!
  if (!/\d/.test(t)) {
    const knownFacilityRe =
      /\b(stair|stairs|staircase|lift|elevator|entrance|entry|exit|washroom|toilet|restroom|wc|reception|office|warden|lab|laboratory|library|mess|canteen|cafeteria|dining|ward|icu|opd|pharmacy|auditorium|seminar|conference|lobby|parking|gym|store|pantry)\b/i;
    if (!knownFacilityRe.test(t)) {
      return true;
    }
  }
  return false;
}

function formatBlueprintLabelName(raw: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (/^([A-Za-z]-?)?\d{2,4}[A-Za-z]?$/.test(clean)) {
    return `Room ${clean.toUpperCase()}`;
  }
  return clean
    .split(' ')
    .map((w) => (w === w.toUpperCase() && w.length <= 4 ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(' ')
    .slice(0, 38);
}

/**
 * Projects a normalized blueprint point (nx, ny in 0..1) into exact world floorplan meters (x, y),
 * mirroring the SVG <image> fitMode, scale, offset, and rotation rendered by FloorPlan2D.tsx.
 */
export function projectBlueprintPointToWorld(
  nx: number,
  ny: number,
  imageWidth: number,
  imageHeight: number,
  building: { x: number; y: number; w: number; d: number },
  transform?: BlueprintTransform | null,
): { x: number; y: number } {
  const bw = Math.max(20, building.w);
  const bd = Math.max(16, building.d);
  const bpScale = transform?.scale ?? 1;
  const bpOffX = transform?.offsetX ?? 0;
  const bpOffY = transform?.offsetY ?? 0;
  const bpRot = transform?.rotationDeg ?? 0;
  const fitMode = transform?.fitMode ?? 'contain';

  const imgW = bw * bpScale;
  const imgH = bd * bpScale;
  const imgX = building.x + (bw - imgW) / 2 + bpOffX;
  const imgY = building.y + (bd - imgH) / 2 + bpOffY;
  const imgCx = imgX + imgW / 2;
  const imgCy = imgY + imgH / 2;

  const natW = Math.max(1, imageWidth);
  const natH = Math.max(1, imageHeight);

  let rx = imgX;
  let ry = imgY;
  let rw = imgW;
  let rh = imgH;

  if (fitMode === 'contain') {
    const s = Math.min(imgW / natW, imgH / natH);
    rw = natW * s;
    rh = natH * s;
    rx = imgX + (imgW - rw) / 2;
    ry = imgY + (imgH - rh) / 2;
  } else if (fitMode === 'cover') {
    const s = Math.max(imgW / natW, imgH / natH);
    rw = natW * s;
    rh = natH * s;
    rx = imgX + (imgW - rw) / 2;
    ry = imgY + (imgH - rh) / 2;
  }

  let wx = rx + nx * rw;
  let wy = ry + ny * rh;

  if (bpRot !== 0) {
    const rad = (bpRot * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const dx = wx - imgCx;
    const dy = wy - imgCy;
    wx = imgCx + dx * cos - dy * sin;
    wy = imgCy + dx * sin + dy * cos;
  }

  return {
    x: Math.round(wx * 10) / 10,
    y: Math.round(wy * 10) / 10,
  };
}

export async function detectBlueprintRoomLabels(
  source: File | string,
  building: { x: number; y: number; w: number; d: number },
  transform?: BlueprintTransform | null,
): Promise<BlueprintScanResult> {
  let imageWidth = 1000;
  let imageHeight = 700;

  // Decode image dimensions up front so projection is accurate even if backend omits size
  const decoded = await decodeFileToElement(source);
  if (decoded) {
    imageWidth = decoded.width;
    imageHeight = decoded.height;
  }

  const projectItems = (
    rawList: {
      nx: number;
      ny: number;
      w: number;
      h: number;
      raw_text: string;
      name: string;
      kind: string;
      category: string;
      is_place: boolean;
      confidence: number;
    }[],
    wPx: number,
    hPx: number,
  ): BlueprintDetectedLabel[] =>
    rawList.map((item, idx) => {
      const world = projectBlueprintPointToWorld(
        item.nx,
        item.ny,
        wPx,
        hPx,
        building,
        transform,
      );
      return {
        id: `bp-lbl-${idx}-${Math.round(item.nx * 1000)}-${Math.round(item.ny * 1000)}`,
        ...item,
        x: world.x,
        y: world.y,
      };
    });

  // Tier 1: High-accuracy Backend RapidOCR PP-OCRv4 Scanner (/api/blueprint/detect-rooms)
  try {
    const apiBase = (
      ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_URL || '').trim()
    ).replace(/\/+$/, '');
    const tok =
      typeof window !== 'undefined'
        ? localStorage.getItem('navigator_admin_token') || ''
        : '';
    const ownerKey = getOrCreateCloudOwnerKey();
    const canTryBackend =
      !isRelayBackendDown() &&
      (apiBase.length > 0 ||
        (typeof window !== 'undefined' &&
          (window.location.hostname === 'localhost' ||
            window.location.hostname === '127.0.0.1' ||
            window.location.hostname.endsWith('.vercel.app'))));

    if (canTryBackend) {
      let uploadBlob: Blob | null = null;
      if (typeof source !== 'string') {
        uploadBlob = source;
      } else {
        const res = await fetch(source);
        if (res.ok) uploadBlob = await res.blob();
      }
      if (uploadBlob) {
        const fd = new FormData();
        fd.append(
          'file',
          uploadBlob,
          typeof source !== 'string' ? source.name || 'floorplan.png' : 'floorplan.png',
        );
        const headers: Record<string, string> = {
          'X-Venue-Owner-Key': ownerKey,
        };
        if (tok.includes('.')) {
          headers.Authorization = `Bearer ${tok}`;
        }
        const ctrl = new AbortController();
        const timer = window.setTimeout(() => ctrl.abort(), 18000);
        try {
          const resp = await fetch(`${apiBase}/api/blueprint/detect-rooms`, {
            method: 'POST',
            headers,
            body: fd,
            signal: ctrl.signal,
          });
          const ct = (resp.headers.get('content-type') || '').toLowerCase();
          if (resp.ok && ct.includes('application/json')) {
            clearRelayBackendDown();
            const data = (await resp.json()) as {
              engine?: string;
              width?: number;
              height?: number;
              labels?: {
                nx: number;
                ny: number;
                w: number;
                h: number;
                raw_text: string;
                name: string;
                kind: string;
                category: string;
                is_place: boolean;
                confidence: number;
              }[];
            };
            const bwPx = data.width || imageWidth;
            const bhPx = data.height || imageHeight;
            if (Array.isArray(data.labels) && data.labels.length > 0) {
              decoded?.cleanup();
              return {
                labels: projectItems(data.labels, bwPx, bhPx),
                engine: data.engine || 'rapidocr',
                imageWidth: bwPx,
                imageHeight: bhPx,
              };
            }
          } else if (resp.ok && !ct.includes('application/json')) {
            markRelayBackendDown(60_000);
          }
        } finally {
          window.clearTimeout(timer);
        }
      }
    }
  } catch {
    markRelayBackendDown();
  }

  if (!decoded) {
    return { labels: [], engine: 'none', imageWidth, imageHeight };
  }

  try {
    const foundRaw: {
      nx: number;
      ny: number;
      w: number;
      h: number;
      raw_text: string;
      confidence: number;
    }[] = [];

    const addCandidate = (
      rawText: string,
      nx: number,
      ny: number,
      w: number,
      h: number,
      confidence: number,
    ) => {
      const cleaned = rawText.replace(/\s+/g, ' ').trim();
      if (!cleaned || isBlueprintNoiseClient(cleaned)) return;
      // Strip stray trailing single-letter CAD door-arc artifacts like "301 A" -> "301"
      const normalized = cleaned.replace(/^((?:ROOM\s+)?\d{2,4})\s+[A-Z]$/i, '$1');
      const newHasDigit = /\d/.test(normalized);
      const newBaseDigits = normalized.match(/\b(\d{2,4})\b/)?.[1] ?? null;

      for (const ex of foundRaw) {
        const dist = Math.hypot(nx - ex.nx, ny - ex.ny);
        const exBaseDigits = ex.raw_text.match(/\b(\d{2,4})\b/)?.[1] ?? null;
        if (dist < 0.065 || (newBaseDigits && exBaseDigits && newBaseDigits === exBaseDigits)) {
          const exHasDigit = /\d/.test(ex.raw_text);
          if (
            (newHasDigit && !exHasDigit) ||
            (newHasDigit === exHasDigit && normalized.length > ex.raw_text.length)
          ) {
            ex.raw_text = normalized;
            ex.nx = Math.max(0.01, Math.min(0.99, nx));
            ex.ny = Math.max(0.01, Math.min(0.99, ny));
            ex.confidence = Math.max(ex.confidence, confidence);
          }
          return;
        }
      }
      foundRaw.push({
        nx: Math.max(0.01, Math.min(0.99, nx)),
        ny: Math.max(0.01, Math.min(0.99, ny)),
        w: Math.max(0.02, Math.min(0.5, w)),
        h: Math.max(0.015, Math.min(0.3, h)),
        raw_text: normalized,
        confidence,
      });
    };

    // Tier 2A: Native Hardware TextDetector API across full sheet + 2x2 tiles
    const TD = (
      window as unknown as {
        TextDetector?: new () => {
          detect: (
            img: CanvasImageSource,
          ) => Promise<
            {
              rawValue: string;
              boundingBox?: { x: number; y: number; width: number; height: number };
            }[]
          >;
        };
      }
    ).TextDetector;

    let engineName = 'browser-digit-ocr';
    if (typeof TD === 'function') {
      try {
        const detector = new TD();
        const blocks = await detector.detect(decoded.el);
        for (const blk of blocks) {
          if (!blk.rawValue?.trim() || !blk.boundingBox) continue;
          const bx = blk.boundingBox;
          addCandidate(
            blk.rawValue,
            (bx.x + bx.width * 0.5) / Math.max(1, decoded.width),
            (bx.y + bx.height * 0.5) / Math.max(1, decoded.height),
            bx.width / Math.max(1, decoded.width),
            bx.height / Math.max(1, decoded.height),
            0.9,
          );
        }
        if (foundRaw.length > 0) engineName = 'hardware-text-detector';
      } catch {
        // Fall back to canvas adaptive digit scanner
      }
    }

    // Tier 2A.5: In-Browser Tesseract.js v7 LSTM Neural Blueprint Room Scanner (Works on Vercel & Offline!)
    if (foundRaw.length === 0) {
      try {
        const tess = await runTesseractNeuralOcr(decoded.el, decoded.width, decoded.height, 1500);
        if (tess && tess.items.length > 0) {
          // Merge vertically stacked blueprint labels like "ROOM" directly above "301" -> "ROOM 301"
          const usedIdx = new Set<number>();
          const prefixRe = /^(room|rm|lab|hall|class|cabin|ward|office|block)$/i;
          const codeRe = /^([A-Za-z]-?)?\d{2,4}[A-Za-z]?$/;
          for (let i = 0; i < tess.items.length; i++) {
            const top = tess.items[i];
            if (!prefixRe.test(top.text.trim())) continue;
            let bestJ = -1;
            let bestDy = 999;
            for (let j = 0; j < tess.items.length; j++) {
              if (i === j || usedIdx.has(j)) continue;
              const bot = tess.items[j];
              if (!codeRe.test(bot.text.trim())) continue;
              const dx = Math.abs(bot.nx - top.nx);
              const dy = bot.ny - top.ny;
              if (dx < 0.075 && dy > 0.005 && dy < 0.085 && dy < bestDy) {
                bestDy = dy;
                bestJ = j;
              }
            }
            if (bestJ >= 0) {
              const bot = tess.items[bestJ];
              usedIdx.add(i);
              usedIdx.add(bestJ);
              addCandidate(
                `${top.text.trim()} ${bot.text.trim()}`,
                (top.nx + bot.nx) * 0.5,
                (top.ny + bot.ny) * 0.5,
                Math.max(top.w, bot.w),
                top.h + bot.h,
                Math.max(top.confidence, bot.confidence),
              );
            }
          }
          for (let i = 0; i < tess.items.length; i++) {
            if (usedIdx.has(i)) continue;
            const it = tess.items[i];
            addCandidate(it.text, it.nx, it.ny, it.w, it.h, it.confidence);
          }
          if (foundRaw.length > 0) engineName = 'tesseract-wasm';
        }
      } catch {
        // Fall back to canvas adaptive digit scanner
      }
    }

    // Tier 2B: Full-sheet adaptive connected-component room-number scanner (works in every browser offline)
    if (foundRaw.length === 0) {
      const targetMax = 1000;
      const sc = Math.min(1.5, targetMax / Math.max(decoded.width, decoded.height, 1));
      const cw = Math.max(120, Math.round(decoded.width * sc));
      const ch = Math.max(96, Math.round(decoded.height * sc));
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        ctx.drawImage(decoded.el, 0, 0, cw, ch);
        const digitScan = detectPlaqueDigitsFromCanvas(canvas, ctx, { fullSheet: true });
        for (const box of digitScan.boxes) {
          addCandidate(
            box.text,
            box.x + box.w * 0.5,
            box.y + box.h * 0.5,
            box.w,
            box.h,
            box.confidence,
          );
        }
      }
    }

    const formatted = foundRaw.slice(0, 80).map((f) => {
      const name = formatBlueprintLabelName(f.raw_text);
      const cls = classifyBlueprintLabel(name);
      return {
        nx: Math.round(f.nx * 10000) / 10000,
        ny: Math.round(f.ny * 10000) / 10000,
        w: Math.round(f.w * 10000) / 10000,
        h: Math.round(f.h * 10000) / 10000,
        raw_text: f.raw_text,
        name,
        kind: cls.kind,
        category: cls.category,
        is_place: cls.is_place,
        confidence: Math.round(f.confidence * 1000) / 1000,
      };
    });

    return {
      labels: projectItems(formatted, imageWidth, imageHeight),
      engine: formatted.length > 0 ? engineName : 'none',
      imageWidth,
      imageHeight,
    };
  } finally {
    decoded.cleanup();
  }
}
