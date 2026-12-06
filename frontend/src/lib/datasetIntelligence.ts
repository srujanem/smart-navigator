import type { DatasetNode } from './types';
import type { BundledPhotoSig } from './offlineRouter';
import {
  analyzeImageQualityGate,
  extractSignboardTextFromImage,
} from './visionEngine';

export interface LookalikePairWarning {
  nodeIdA: string;
  roomA: string;
  nodeIdB: string;
  roomB: string;
  similarityPct: number;
  hasDistinctOcr: boolean;
  advice: string;
}

export interface DatasetAccuracyAudit {
  readinessScore: number;
  coveredCount: number;
  totalCount: number;
  multiAngleCount: number;
  ocrTaggedCount: number;
  missingRooms: DatasetNode[];
  singleAngleRooms: DatasetNode[];
  lookalikePairs: LookalikePairWarning[];
}

function cosineSim(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na < 1e-8 || nb < 1e-8) return 0;
  return Math.max(0, Math.min(1, dot / Math.sqrt(na * nb)));
}

/**
 * Cross-checks every room in the venue dataset for photo coverage, multi-angle
 * resilience, OCR doorplate separation, and lookalike corridor collisions.
 */
export function auditVenueDatasetAccuracy(
  nodes: DatasetNode[],
  photoIndex: BundledPhotoSig[] = [],
): DatasetAccuracyAudit {
  const totalCount = nodes.length;
  const coveredRooms = nodes.filter((n) => n.photos.length > 0);
  const missingRooms = nodes.filter((n) => n.photos.length === 0);
  const multiAngleRooms = nodes.filter((n) => n.photos.length >= 2);
  const singleAngleRooms = nodes.filter((n) => n.photos.length === 1);
  const ocrTaggedRooms = nodes.filter((n) =>
    n.photos.some((p) => Boolean(p.ocr_text && p.ocr_text.trim() && p.ocr_text !== '360° Panorama')),
  );

  // Group signatures by node_id to detect visually ambiguous "lookalike" rooms
  const sigsByNode = new Map<string, BundledPhotoSig[]>();
  for (const s of photoIndex) {
    if (!sigsByNode.has(s.node_id)) sigsByNode.set(s.node_id, []);
    sigsByNode.get(s.node_id)!.push(s);
  }

  const lookalikePairs: LookalikePairWarning[] = [];
  for (let i = 0; i < coveredRooms.length; i++) {
    for (let j = i + 1; j < coveredRooms.length; j++) {
      const ra = coveredRooms[i];
      const rb = coveredRooms[j];
      const saList = sigsByNode.get(ra.node_id) ?? [];
      const sbList = sigsByNode.get(rb.node_id) ?? [];
      let maxSim = 0;
      for (const sa of saList) {
        for (const sb of sbList) {
          const sim = cosineSim(sa.sig, sb.sig);
          if (sim > maxSim) maxSim = sim;
        }
      }
      if (maxSim >= 0.89) {
        const ocrA = ra.photos.map((p) => (p.ocr_text || '').trim().toLowerCase()).filter(Boolean);
        const ocrB = rb.photos.map((p) => (p.ocr_text || '').trim().toLowerCase()).filter(Boolean);
        const hasDistinctOcr =
          ocrA.length > 0 &&
          ocrB.length > 0 &&
          ocrA.join('|') !== ocrB.join('|');
        if (!hasDistinctOcr) {
          lookalikePairs.push({
            nodeIdA: ra.node_id,
            roomA: ra.name,
            nodeIdB: rb.node_id,
            roomB: rb.name,
            similarityPct: Math.round(maxSim * 100),
            hasDistinctOcr,
            advice:
              'Include the room number plate clearly in the photo or stick a Printable Wall QR beside the door.',
          });
        }
      }
    }
  }
  lookalikePairs.sort((a, b) => b.similarityPct - a.similarityPct);

  const coverageRatio = totalCount > 0 ? coveredRooms.length / totalCount : 0;
  const multiAngleRatio = coveredRooms.length > 0 ? multiAngleRooms.length / coveredRooms.length : 0;
  const penalty = Math.min(22, lookalikePairs.length * 6);
  const rawScore = Math.round(coverageRatio * 78 + multiAngleRatio * 22 - penalty);

  return {
    readinessScore: totalCount === 0 ? 0 : Math.max(0, Math.min(100, rawScore)),
    coveredCount: coveredRooms.length,
    totalCount,
    multiAngleCount: multiAngleRooms.length,
    ocrTaggedCount: ocrTaggedRooms.length,
    missingRooms,
    singleAngleRooms,
    lookalikePairs: lookalikePairs.slice(0, 8),
  };
}

export interface SmartBulkSortedItem {
  id: string;
  file: File;
  previewUrl: string;
  qualityScore: number;
  qualityIssue: string | null;
  ocrTokens: string[];
  targetRoomId: string; // existing node_id, '__new__', or '__skip__'
  suggestedNewName: string;
  matchReason: string;
}

function cleanFilenameStem(name: string): string {
  return name
    .replace(/\.[^.]+$/, '')
    .replace(/^(img|dsc|pxl|whatsapp[\s_-]*image|photo|vid|screenshot)[\s_-]*\d*/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Developer Zero-Tedium Bulk Sorter: inspects up to 60 photos on-device using
 * Quality Gate + Pixel Signboard OCR + Filename matching and maps each photo
 * to its exact room (or proposes creating a new room automatically).
 */
export async function autoSortBulkPhotosToRooms(
  files: File[],
  rooms: DatasetNode[],
  onProgress?: (done: number, total: number, currentFile: string) => void,
): Promise<SmartBulkSortedItem[]> {
  const imageFiles = files.filter((f) => f.type.startsWith('image/'));
  const results: SmartBulkSortedItem[] = [];

  for (let i = 0; i < imageFiles.length; i++) {
    const file = imageFiles[i];
    onProgress?.(i + 1, imageFiles.length, file.name);

    const [quality, ocr] = await Promise.all([
      analyzeImageQualityGate(file),
      extractSignboardTextFromImage(file),
    ]);

    const stem = cleanFilenameStem(file.name);
    const stemTokens = stem
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 2);
    const allTokens = Array.from(
      new Set([...ocr.tokens.map((t) => t.toLowerCase()), ...stemTokens]),
    );

    let bestRoom: DatasetNode | null = null;
    let bestScore = 0;
    let bestReason = '';

    for (const rm of rooms) {
      const rmLow = rm.name.toLowerCase();
      const rmDigits: string[] = rmLow.match(/\d{2,4}/g) ?? [];
      let score = 0;
      let reason = '';

      // 1. Exact room number match from OCR signboard or filename (strongest lock!)
      for (const tok of allTokens) {
        const tokDigits: string[] = tok.match(/\d{2,4}/g) ?? [];
        const firstDigit = tokDigits[0];
        if (firstDigit && rmDigits.some((d) => tokDigits.includes(d))) {
          score = 0.96;
          reason = ocr.tokens.some((o) => o.includes(firstDigit))
            ? `Signboard OCR read "${firstDigit}"`
            : `Filename matched "${firstDigit}"`;
          break;
        }
        if (tok.length >= 3 && rmLow.includes(tok)) {
          if (0.78 > score) {
            score = 0.78;
            reason = `Matched keyword "${tok.toUpperCase()}"`;
          }
        }
      }

      if (stem.length >= 3 && rmLow === stem.toLowerCase()) {
        score = 0.98;
        reason = `Exact room name "${stem}"`;
      }

      if (score > bestScore) {
        bestScore = score;
        bestRoom = rm;
        bestReason = reason;
      }
    }

    const ocrNumber = ocr.tokens.find((t) => /\d{2,4}/.test(t));
    const suggestedNewName = ocrNumber
      ? /^room/i.test(ocrNumber)
        ? ocrNumber
        : `Room ${ocrNumber.toUpperCase()}`
      : stem.length >= 2
        ? stem.replace(/\b\w/g, (c) => c.toUpperCase())
        : `Room ${101 + rooms.length + i}`;

    const shouldSkipForBlur = quality.score < 28 && Boolean(quality.issue);

    results.push({
      id: `bulk-${i}-${Date.now()}`,
      file,
      previewUrl: URL.createObjectURL(file),
      qualityScore: quality.score,
      qualityIssue: quality.issue,
      ocrTokens: ocr.tokens,
      targetRoomId: shouldSkipForBlur
        ? '__skip__'
        : bestRoom && bestScore >= 0.72
          ? bestRoom.node_id
          : '__new__',
      suggestedNewName,
      matchReason: shouldSkipForBlur
        ? `Low quality (${quality.issue}) — skipped by default`
        : bestRoom && bestScore >= 0.72
          ? `${bestReason} → ${bestRoom.name}`
          : ocrNumber
            ? `OCR read "${ocrNumber}" → Will create ${suggestedNewName}`
            : `New room "${suggestedNewName}"`,
    });
  }

  return results;
}

export interface FacilityOperatingStatus {
  state: 'always_open' | 'open' | 'closing_soon' | 'closed';
  label: string;
  dotColor: string;
  pillClass: string;
}

/**
 * Computes real-world visitor-friendly open/closed hours status for rooms,
 * offices, labs, cafeterias, and 24x7 emergency/transit facilities.
 */
export function getFacilityOperatingStatus(
  node: { name: string; kind: string; category?: string | null },
  now: Date = new Date(),
): FacilityOperatingStatus {
  const blob = `${node.name} ${node.kind} ${node.category ?? ''}`.toLowerCase();

  // 24x7 Facilities: Entrances, Exits, Emergency, Lifts, Stairs, Washrooms, Wards
  if (
    blob.includes('entrance') ||
    blob.includes('exit') ||
    blob.includes('emergency') ||
    blob.includes('lift') ||
    blob.includes('elevator') ||
    blob.includes('stair') ||
    blob.includes('washroom') ||
    blob.includes('restroom') ||
    blob.includes('toilet') ||
    blob.includes('icu') ||
    blob.includes('ward') ||
    blob.includes('corridor')
  ) {
    return {
      state: 'always_open',
      label: 'Open 24×7',
      dotColor: 'bg-emerald-500',
      pillClass: 'bg-emerald-50 text-emerald-800 ring-emerald-200/80',
    };
  }

  const day = now.getDay(); // 0 = Sun
  const mins = now.getHours() * 60 + now.getMinutes();

  // Cafeteria / Food / Pharmacy: 7:30 AM (450) – 8:30 PM (1230), daily
  if (
    blob.includes('cafe') ||
    blob.includes('canteen') ||
    blob.includes('mess') ||
    blob.includes('food') ||
    blob.includes('pharmacy')
  ) {
    if (mins >= 450 && mins < 1200) {
      return {
        state: 'open',
        label: 'Open · Closes 8:30 PM',
        dotColor: 'bg-emerald-500',
        pillClass: 'bg-emerald-50 text-emerald-800 ring-emerald-200/80',
      };
    }
    if (mins >= 1200 && mins < 1230) {
      return {
        state: 'closing_soon',
        label: 'Closing soon · 8:30 PM',
        dotColor: 'bg-amber-500',
        pillClass: 'bg-amber-50 text-amber-800 ring-amber-200/80',
      };
    }
    return {
      state: 'closed',
      label: 'Closed · Opens 7:30 AM',
      dotColor: 'bg-rose-500',
      pillClass: 'bg-slate-100 text-slate-600 ring-slate-200',
    };
  }

  // Administrative Offices / Accounts / Reception: Mon–Sat 9:00 AM (540) – 5:00 PM (1020)
  if (
    blob.includes('office') ||
    blob.includes('admin') ||
    blob.includes('account') ||
    blob.includes('fee') ||
    blob.includes('admission') ||
    blob.includes('registrar')
  ) {
    if (day === 0) {
      return {
        state: 'closed',
        label: 'Closed Sun · Opens Mon 9 AM',
        dotColor: 'bg-rose-500',
        pillClass: 'bg-slate-100 text-slate-600 ring-slate-200',
      };
    }
    if (mins >= 540 && mins < 990) {
      return {
        state: 'open',
        label: 'Open · Closes 5:00 PM',
        dotColor: 'bg-emerald-500',
        pillClass: 'bg-emerald-50 text-emerald-800 ring-emerald-200/80',
      };
    }
    if (mins >= 990 && mins < 1020) {
      return {
        state: 'closing_soon',
        label: 'Closing soon · 5:00 PM',
        dotColor: 'bg-amber-500',
        pillClass: 'bg-amber-50 text-amber-800 ring-amber-200/80',
      };
    }
    return {
      state: 'closed',
      label: 'Closed · Opens 9:00 AM',
      dotColor: 'bg-rose-500',
      pillClass: 'bg-slate-100 text-slate-600 ring-slate-200',
    };
  }

  // Default Academic / Labs / Classrooms / Clinics: Mon–Sat 8:00 AM (480) – 6:00 PM (1080)
  if (day === 0) {
    return {
      state: 'closed',
      label: 'Weekend · Opens Mon 8 AM',
      dotColor: 'bg-slate-400',
      pillClass: 'bg-slate-100 text-slate-600 ring-slate-200',
    };
  }
  if (mins >= 480 && mins < 1050) {
    return {
      state: 'open',
      label: 'Open · Until 6:00 PM',
      dotColor: 'bg-emerald-500',
      pillClass: 'bg-emerald-50 text-emerald-800 ring-emerald-200/80',
    };
  }
  if (mins >= 1050 && mins < 1080) {
    return {
      state: 'closing_soon',
      label: 'Closing soon · 6:00 PM',
      dotColor: 'bg-amber-500',
      pillClass: 'bg-amber-50 text-amber-800 ring-amber-200/80',
    };
  }
  return {
    state: 'closed',
    label: 'After hours · Opens 8:00 AM',
    dotColor: 'bg-slate-400',
    pillClass: 'bg-slate-100 text-slate-600 ring-slate-200',
  };
}
