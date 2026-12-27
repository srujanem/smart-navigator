import type { BundledPhotoSig } from './offlineRouter';
import { isImageFile, isVideoFile } from './panorama360';
import type { Building, DatasetNode, GNode, Graph } from './types';
import { extractSignboardTextFromImage } from './visionEngine';

// ============================================================================
// 1. PURE-BROWSER .ZIP ARCHIVE UNPACKER + OS NESTED FOLDER TREE PARSER
// ============================================================================

export interface ParsedTreePhotoItem {
  id: string;
  file: File;
  relativePath: string;
  buildingHint: string | null;
  floorLevelHint: number | null;
  floorNameHint: string | null;
  roomNameHint: string;
  fingerprint: string;
  isDuplicate: boolean;
}

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|avif|bmp|gif)$/i;

function guessMimeFromName(name: string): string {
  const low = name.toLowerCase();
  if (low.endsWith('.png')) return 'image/png';
  if (low.endsWith('.webp')) return 'image/webp';
  if (low.endsWith('.gif')) return 'image/gif';
  if (low.endsWith('.avif')) return 'image/avif';
  if (low.endsWith('.bmp')) return 'image/bmp';
  return 'image/jpeg';
}

async function inflateRawDeflate(compressed: Uint8Array): Promise<Uint8Array> {
  const DS = (
    globalThis as unknown as {
      DecompressionStream?: new (format: string) => ReadableWritablePair<Uint8Array, Uint8Array>;
    }
  ).DecompressionStream;
  if (!DS) {
    throw new Error('This browser does not support native ZIP deflate decompression.');
  }
  const stream = new Blob([compressed.slice().buffer]).stream().pipeThrough(new DS('deflate-raw'));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

/**
 * Unpacks image files + their nested folder paths from a standard .zip archive
 * 100% in the browser using Central Directory headers + DecompressionStream('deflate-raw').
 */
export async function unpackImagesFromZipArchive(
  zipFile: File,
): Promise<{ file: File; relativePath: string }[]> {
  const buf = await zipFile.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);

  // Locate End of Central Directory (EOCD: 0x06054b50) scanning backward from EOF
  let eocdOffset = -1;
  const minSearch = Math.max(0, bytes.length - 65558);
  for (let i = bytes.length - 22; i >= minSearch; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid or unsupported .zip file (central directory not found).');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder('utf-8');
  const results: { file: File; relativePath: string }[] = [];

  let ptr = cdOffset;
  for (let e = 0; e < totalEntries && ptr + 46 <= bytes.length; e++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) break;
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localHeaderOffset = view.getUint32(ptr + 42, true);

    const rawPath = decoder
      .decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen))
      .replace(/\\/g, '/')
      .replace(/^\/+/, '');
    ptr += 46 + nameLen + extraLen + commentLen;

    // Skip macOS resource forks, hidden dotfiles, directories, and non-images
    if (
      !rawPath ||
      rawPath.endsWith('/') ||
      rawPath.includes('__MACOSX/') ||
      rawPath.split('/').some((seg) => seg.startsWith('.')) ||
      !IMAGE_EXT_RE.test(rawPath)
    ) {
      continue;
    }

    if (localHeaderOffset + 30 > bytes.length) continue;
    if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) continue;
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > bytes.length) continue;

    const compSlice = bytes.subarray(dataStart, dataStart + compSize);
    let rawFileBytes: Uint8Array | null = null;
    if (method === 0) {
      rawFileBytes = compSlice;
    } else if (method === 8) {
      try {
        rawFileBytes = await inflateRawDeflate(compSlice);
      } catch {
        rawFileBytes = null;
      }
    }
    if (!rawFileBytes || rawFileBytes.byteLength < 64) continue;

    const baseName = rawPath.split('/').pop() || 'photo.jpg';
    const mime = guessMimeFromName(baseName);
    const file = new File([rawFileBytes.slice().buffer], baseName, { type: mime });
    results.push({ file, relativePath: rawPath });
  }

  return results;
}

// Traverse dropped OS directory trees via webkitGetAsEntry
interface FileSystemEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath?: string;
  file?: (ok: (f: File) => void, err?: (e: unknown) => void) => void;
  createReader?: () => {
    readEntries: (ok: (entries: FileSystemEntryLike[]) => void, err?: (e: unknown) => void) => void;
  };
}

async function traverseFsEntry(
  entry: FileSystemEntryLike,
  prefix = '',
): Promise<{ file: File; relativePath: string }[]> {
  if (entry.isFile && entry.file) {
    const f = await new Promise<File | null>((resolve) => {
      entry.file!((file) => resolve(file), () => resolve(null));
    });
    if (!f) return [];
    const rel = prefix ? `${prefix}/${f.name}` : f.name;
    return [{ file: f, relativePath: rel }];
  }
  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    const children: FileSystemEntryLike[] = [];
    while (true) {
      const batch = await new Promise<FileSystemEntryLike[]>((resolve) => {
        reader.readEntries((list) => resolve(list || []), () => resolve([]));
      });
      if (batch.length === 0) break;
      children.push(...batch);
    }
    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    const out: { file: File; relativePath: string }[] = [];
    for (const child of children) {
      if (child.name.startsWith('.')) continue;
      const sub = await traverseFsEntry(child, nextPrefix);
      out.push(...sub);
    }
    return out;
  }
  return [];
}

export async function collectFilesFromDropOrInput(
  inputFiles: FileList | File[] | null,
  dataTransferItems?: DataTransferItemList | null,
): Promise<{ file: File; relativePath: string }[]> {
  const collected: { file: File; relativePath: string }[] = [];

  if (dataTransferItems && dataTransferItems.length > 0) {
    const entries: FileSystemEntryLike[] = [];
    for (let i = 0; i < dataTransferItems.length; i++) {
      const item = dataTransferItems[i] as DataTransferItem & {
        webkitGetAsEntry?: () => FileSystemEntryLike | null;
      };
      const entry = item.webkitGetAsEntry?.();
      if (entry) entries.push(entry);
    }
    for (const entry of entries) {
      const sub = await traverseFsEntry(entry, '');
      collected.push(...sub);
    }
  }

  if (collected.length === 0 && inputFiles) {
    const arr = Array.from(inputFiles);
    for (const f of arr) {
      const webkitRel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      collected.push({ file: f, relativePath: webkitRel.replace(/\\/g, '/') });
    }
  }

  // Expand any .zip files encountered!
  const expanded: { file: File; relativePath: string }[] = [];
  for (const item of collected) {
    if (/\.zip$/i.test(item.file.name)) {
      const unpacked = await unpackImagesFromZipArchive(item.file);
      expanded.push(...unpacked);
    } else if (isImageFile(item.file) || isVideoFile(item.file) || IMAGE_EXT_RE.test(item.file.name)) {
      expanded.push(item);
    }
  }

  return expanded;
}

function parseFloorSegment(seg: string): { level: number; name: string } | null {
  const clean = seg.replace(/[_-]+/g, ' ').trim();
  if (/^(?:ground(?:\s*floor)?|gf|g|level\s*0|floor\s*0|l0|f0)$/i.test(clean)) {
    return { level: 0, name: 'Ground Floor' };
  }
  const bMatch = clean.match(/^(?:basement|b|lower\s*ground|lg)\s*(\d+)?$/i);
  if (bMatch) {
    const num = parseInt(bMatch[1] || '1', 10);
    return { level: -num, name: `Basement ${num}` };
  }
  const fMatch = clean.match(/^(?:floor|level|flr|fl|f|l)\s*(-?\d+)$/i);
  if (fMatch) {
    const lvl = parseInt(fMatch[1], 10);
    const name =
      lvl === 0
        ? 'Ground Floor'
        : lvl === 1
          ? 'First Floor'
          : lvl === 2
            ? 'Second Floor'
            : lvl === 3
              ? 'Third Floor'
              : `Floor ${lvl}`;
    return { level: lvl, name };
  }
  const ordMatch = clean.match(/^(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th)(?:\s*floor)?$/i);
  if (ordMatch) {
    const word = ordMatch[1].toLowerCase();
    const lvl =
      word.startsWith('first') || word.startsWith('1')
        ? 1
        : word.startsWith('second') || word.startsWith('2')
          ? 2
          : word.startsWith('third') || word.startsWith('3')
            ? 3
            : word.startsWith('fourth') || word.startsWith('4')
              ? 4
              : 5;
    return { level: lvl, name: `Floor ${lvl}` };
  }
  return null;
}

function prettifySegment(raw: string): string {
  return raw
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .slice(0, 38);
}

/**
 * Parses a list of `{ file, relativePath }` entries into structured Building / Floor / Room mappings
 * and flags exact byte-size + filename duplicates.
 */
export function buildStructuredTreeImportPlan(
  entries: { file: File; relativePath: string }[],
  existingBuildings: Building[],
): ParsedTreePhotoItem[] {
  const seenFingerprints = new Set<string>();
  const singleRootWrapper =
    entries.length > 1 &&
    entries.every((e) => e.relativePath.includes('/')) &&
    new Set(entries.map((e) => e.relativePath.split('/')[0])).size === 1;

  return entries.map((entry, idx) => {
    const parts = entry.relativePath.split('/').filter(Boolean);
    const dirSegments = parts.slice(0, -1);
    const fileName = parts[parts.length - 1] || entry.file.name;

    // Strip redundant outer wrapper folder if it isn't an existing building or floor name
    let dirs = [...dirSegments];
    if (
      singleRootWrapper &&
      dirs.length >= 2 &&
      !parseFloorSegment(dirs[0]) &&
      !existingBuildings.some((b) => b.name.toLowerCase() === prettifySegment(dirs[0]).toLowerCase())
    ) {
      dirs = dirs.slice(1);
    }

    let buildingHint: string | null = null;
    let floorLevelHint: number | null = null;
    let floorNameHint: string | null = null;
    let roomNameHint = '';

    // Inspect directory segments for Floor and Building/Room structure
    const remainingDirs: string[] = [];
    for (const seg of dirs) {
      const fl = parseFloorSegment(seg);
      if (fl && floorLevelHint === null) {
        floorLevelHint = fl.level;
        floorNameHint = fl.name;
      } else {
        remainingDirs.push(seg);
      }
    }

    if (remainingDirs.length >= 2) {
      buildingHint = prettifySegment(remainingDirs[0]);
      roomNameHint = prettifySegment(remainingDirs[remainingDirs.length - 1]);
    } else if (remainingDirs.length === 1) {
      roomNameHint = prettifySegment(remainingDirs[0]);
    }

    // Derive room name from filename if folder didn't give a room name
    if (!roomNameHint) {
      const stem = prettifySegment(fileName);
      const isGeneric = /^(img|dsc|pxl|photo|image|vid|whatsapp|snap|screenshot|capture)\b/i.test(
        stem,
      );
      roomNameHint = isGeneric ? `Room ${idx + 1}` : /^\d{2,4}$/.test(stem) ? `Room ${stem}` : stem;
    } else if (/^\d{2,4}[A-Za-z]?$/.test(roomNameHint)) {
      roomNameHint = `Room ${roomNameHint.toUpperCase()}`;
    }

    // Infer floor level from 3-digit room number if floor wasn't specified in folder path
    if (floorLevelHint === null) {
      const numM = roomNameHint.match(/\b([1-9])\d{2}\b/);
      if (numM) {
        // Leave null unless building already has that floor so we respect user's default floor
        const inferred = parseInt(numM[1], 10);
        if (existingBuildings.some((b) => b.floors.some((f) => f.level === inferred))) {
          floorLevelHint = inferred;
          floorNameHint = `Floor ${inferred}`;
        }
      }
    }

    const fingerprint = `${entry.file.name.toLowerCase()}::${entry.file.size}`;
    const isDuplicate = seenFingerprints.has(fingerprint);
    seenFingerprints.add(fingerprint);

    return {
      id: `tree-${idx}-${Date.now().toString(36)}`,
      file: entry.file,
      relativePath: entry.relativePath,
      buildingHint,
      floorLevelHint,
      floorNameHint,
      roomNameHint,
      fingerprint,
      isDuplicate,
    };
  });
}

// ============================================================================
// 2. EXIF TIMESTAMP READER + "TIME-WALK" CORRIDOR PHOTO INTERPOLATOR
// ============================================================================

function parseExifDateString(str: string): number | null {
  // Format: "YYYY:MM:DD HH:MM:SS"
  const m = str.trim().match(/^(\d{4}):(\d{2}):(\d{2})\s+(\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const dt = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6]),
  );
  return Number.isFinite(dt.getTime()) ? dt.getTime() : null;
}

/**
 * Pure binary JPEG EXIF DateTimeOriginal (0x9003) / DateTime (0x0132) parser.
 * Falls back cleanly to file.lastModified + sequential filename ordering.
 */
export async function extractPhotoCaptureTimestamp(
  file: File,
  fallbackOrderIndex: number,
): Promise<{ timestampMs: number; source: 'exif' | 'file-mtime' | 'filename-seq' }> {
  try {
    const slice = await file.slice(0, 65536).arrayBuffer();
    const view = new DataView(slice);
    if (view.byteLength >= 12 && view.getUint16(0, false) === 0xffd8) {
      let offset = 2;
      while (offset + 4 < view.byteLength) {
        const marker = view.getUint16(offset, false);
        const segLen = view.getUint16(offset + 2, false);
        if (marker === 0xffe1 && offset + 10 < view.byteLength) {
          // Check "Exif\0\0"
          if (view.getUint32(offset + 4, false) === 0x45786966) {
            const tiffStart = offset + 10;
            const little = view.getUint16(tiffStart, false) === 0x4949;
            const firstIfd = tiffStart + view.getUint32(tiffStart + 4, little);
            const readAsciiTag = (ifdOff: number): { date: number | null; exifSubIfd: number | null } => {
              if (ifdOff + 2 > view.byteLength) return { date: null, exifSubIfd: null };
              const count = view.getUint16(ifdOff, little);
              let dateVal: number | null = null;
              let subIfd: number | null = null;
              for (let i = 0; i < count; i++) {
                const entryOff = ifdOff + 2 + i * 12;
                if (entryOff + 12 > view.byteLength) break;
                const tag = view.getUint16(entryOff, little);
                const valOffset = tiffStart + view.getUint32(entryOff + 8, little);
                if (tag === 0x8769) {
                  subIfd = valOffset;
                } else if ((tag === 0x9003 || tag === 0x0132) && valOffset + 19 <= view.byteLength) {
                  let s = '';
                  for (let c = 0; c < 19; c++) {
                    const ch = view.getUint8(valOffset + c);
                    if (ch === 0) break;
                    s += String.fromCharCode(ch);
                  }
                  const parsed = parseExifDateString(s);
                  if (parsed) dateVal = parsed;
                }
              }
              return { date: dateVal, exifSubIfd: subIfd };
            };

            const ifd0 = readAsciiTag(firstIfd);
            if (ifd0.exifSubIfd) {
              const sub = readAsciiTag(ifd0.exifSubIfd);
              if (sub.date) return { timestampMs: sub.date, source: 'exif' };
            }
            if (ifd0.date) return { timestampMs: ifd0.date, source: 'exif' };
          }
        }
        if ((marker & 0xff00) !== 0xff00 || segLen < 2) break;
        offset += 2 + segLen;
      }
    }
  } catch {
    // Fall back to mtime / sequence
  }

  const seqMatch = file.name.match(/(\d{2,6})(?=\.[^.]+$|$)/);
  if (file.lastModified && file.lastModified > 946684800000) {
    return {
      timestampMs: file.lastModified + fallbackOrderIndex,
      source: 'file-mtime',
    };
  }
  const seqNum = seqMatch ? parseInt(seqMatch[1], 10) : fallbackOrderIndex;
  return {
    timestampMs: 1700000000000 + seqNum * 1000,
    source: 'filename-seq',
  };
}

export interface TimeWalkPhotoSlot {
  id: string;
  file: File;
  previewUrl: string;
  timestampMs: number;
  timeSource: 'exif' | 'file-mtime' | 'filename-seq';
  ocrTokens: string[];
  assignedNodeId: string;
  matchKind: 'ocr-anchor' | 'time-interpolated' | 'nearest-anchor';
}

function shortestGraphNodePath(graph: Graph, startId: string, endId: string): string[] {
  if (startId === endId) return [startId];
  const adj = new Map<string, { to: string; w: number }[]>();
  for (const n of graph.nodes) adj.set(n.id, []);
  for (const e of graph.edges) {
    if (e.closed) continue;
    adj.get(e.source)?.push({ to: e.target, w: Math.max(1, e.distance || 5) });
    adj.get(e.target)?.push({ to: e.source, w: Math.max(1, e.distance || 5) });
  }

  const dist = new Map<string, number>();
  const prev = new Map<string, string>();
  const visited = new Set<string>();
  dist.set(startId, 0);

  while (true) {
    let cur: string | null = null;
    let bestD = Infinity;
    for (const [id, d] of dist.entries()) {
      if (!visited.has(id) && d < bestD) {
        bestD = d;
        cur = id;
      }
    }
    if (!cur || cur === endId) break;
    visited.add(cur);
    for (const nb of adj.get(cur) ?? []) {
      if (visited.has(nb.to)) continue;
      const nd = bestD + nb.w;
      if (nd < (dist.get(nb.to) ?? Infinity)) {
        dist.set(nb.to, nd);
        prev.set(nb.to, cur);
      }
    }
  }

  if (!prev.has(endId)) {
    // Spatial straight-line fallback across same-floor nodes when graph edges aren't drawn yet!
    const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
    const a = nodeMap.get(startId);
    const b = nodeMap.get(endId);
    if (!a || !b) return [startId, endId];
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const lenSq = Math.max(1, vx * vx + vy * vy);
    const between = graph.nodes
      .filter((n) => n.level === a.level && n.id !== startId && n.id !== endId)
      .map((n) => {
        const t = ((n.x - a.x) * vx + (n.y - a.y) * vy) / lenSq;
        const px = a.x + t * vx;
        const py = a.y + t * vy;
        const perp = Math.hypot(n.x - px, n.y - py);
        return { id: n.id, t, perp };
      })
      .filter((x) => x.t > 0.08 && x.t < 0.92 && x.perp <= 16)
      .sort((x, y) => x.t - y.t)
      .map((x) => x.id);
    return [startId, ...between, endId];
  }

  const chain: string[] = [];
  let cur: string | undefined = endId;
  while (cur) {
    chain.unshift(cur);
    cur = prev.get(cur);
  }
  return chain;
}

function matchAnchorNodeByOcrOrFilename(
  file: File,
  ocrTokens: string[],
  candidateNodes: GNode[],
): GNode | null {
  const stem = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').toLowerCase();
  const isGenericFile = /^(img|dsc|pxl|photo|image|vid|whatsapp|snap|screenshot|capture)\b/i.test(
    stem,
  );
  const allTokens = [
    ...ocrTokens.map((t) => t.toLowerCase()),
    ...(!isGenericFile ? stem.split(/\s+/).filter((w) => w.length >= 2) : []),
  ];
  if (allTokens.length === 0) return null;

  let best: GNode | null = null;
  let bestScore = 0;
  for (const n of candidateNodes) {
    const nLow = n.name.toLowerCase();
    const roomNums = nLow.match(/\b\d{2,4}[a-z]?\b/g) ?? [];
    let score = 0;
    for (const num of roomNums) {
      if (allTokens.some((t) => t === num || t.includes(num))) {
        score += 90;
      }
    }
    for (const tok of allTokens) {
      if (tok.length >= 3 && !/^\d+$/.test(tok) && nLow.includes(tok)) {
        score += 35;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = n;
    }
  }
  return bestScore >= 35 ? best : null;
}

export async function computeTimeWalkPhotoInterpolation(
  files: File[],
  graph: Graph,
  levelFilter: number | 'all' = 'all',
  onProgress?: (pct: number, text: string) => void,
): Promise<TimeWalkPhotoSlot[]> {
  const candidateNodes =
    levelFilter === 'all'
      ? graph.nodes
      : graph.nodes.filter((n) => n.level === levelFilter);
  const pool = candidateNodes.length > 0 ? candidateNodes : graph.nodes;
  if (pool.length === 0) return [];

  const rawItems: {
    file: File;
    previewUrl: string;
    timestampMs: number;
    timeSource: 'exif' | 'file-mtime' | 'filename-seq';
    ocrTokens: string[];
    anchorNode: GNode | null;
  }[] = [];

  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    onProgress?.(
      Math.round(((i + 0.5) / Math.max(1, files.length)) * 85),
      `Reading EXIF timestamp & door signs (${i + 1}/${files.length}): ${f.name}`,
    );
    const [tsInfo, ocr] = await Promise.all([
      extractPhotoCaptureTimestamp(f, i),
      isImageFile(f)
        ? extractSignboardTextFromImage(f)
        : Promise.resolve({ tokens: [] as string[], boxes: [], method: 'none' as const }),
    ]);
    const anchor = matchAnchorNodeByOcrOrFilename(f, ocr.tokens, pool);
    rawItems.push({
      file: f,
      previewUrl: isImageFile(f) ? URL.createObjectURL(f) : '',
      timestampMs: tsInfo.timestampMs,
      timeSource: tsInfo.source,
      ocrTokens: ocr.tokens,
      anchorNode: anchor,
    });
  }

  // Sort chronologically by capture timestamp
  rawItems.sort((a, b) => a.timestampMs - b.timestampMs);

  // Locate indices of all OCR-anchored frames
  const anchorIndices: number[] = [];
  rawItems.forEach((it, idx) => {
    if (it.anchorNode) anchorIndices.push(idx);
  });

  const slots: TimeWalkPhotoSlot[] = rawItems.map((it, idx) => ({
    id: `tw-${idx}-${Date.now().toString(36)}`,
    file: it.file,
    previewUrl: it.previewUrl,
    timestampMs: it.timestampMs,
    timeSource: it.timeSource,
    ocrTokens: it.ocrTokens,
    assignedNodeId: it.anchorNode?.id ?? pool[0].id,
    matchKind: it.anchorNode ? 'ocr-anchor' : 'nearest-anchor',
  }));

  if (anchorIndices.length === 0) {
    // Spread sequentially along floor rooms when zero signboards exist
    for (let i = 0; i < slots.length; i++) {
      const frac = slots.length > 1 ? i / (slots.length - 1) : 0;
      const pickIdx = Math.min(pool.length - 1, Math.round(frac * (pool.length - 1)));
      slots[i].assignedNodeId = pool[pickIdx].id;
      slots[i].matchKind = 'time-interpolated';
    }
    return slots;
  }

  // Before first anchor -> assign to first anchor
  const firstAncIdx = anchorIndices[0];
  for (let i = 0; i < firstAncIdx; i++) {
    slots[i].assignedNodeId = rawItems[firstAncIdx].anchorNode!.id;
    slots[i].matchKind = 'nearest-anchor';
  }

  // Between consecutive OCR anchors -> interpolate along shortest floorplan graph path by timestamp!
  for (let a = 0; a < anchorIndices.length - 1; a++) {
    const i0 = anchorIndices[a];
    const i1 = anchorIndices[a + 1];
    if (i1 - i0 <= 1) continue;
    const nodeA = rawItems[i0].anchorNode!;
    const nodeB = rawItems[i1].anchorNode!;
    const walkChain = shortestGraphNodePath(graph, nodeA.id, nodeB.id);
    const t0 = rawItems[i0].timestampMs;
    const t1 = rawItems[i1].timestampMs;
    const dtTotal = Math.max(1, t1 - t0);

    for (let k = i0 + 1; k < i1; k++) {
      const timeFrac =
        t1 > t0
          ? Math.max(0, Math.min(1, (rawItems[k].timestampMs - t0) / dtTotal))
          : (k - i0) / (i1 - i0);
      const chainIdx = Math.min(
        walkChain.length - 1,
        Math.max(0, Math.round(timeFrac * (walkChain.length - 1))),
      );
      slots[k].assignedNodeId = walkChain[chainIdx];
      slots[k].matchKind = 'time-interpolated';
    }
  }

  // After last anchor -> assign to last anchor
  const lastAncIdx = anchorIndices[anchorIndices.length - 1];
  for (let i = lastAncIdx + 1; i < slots.length; i++) {
    slots[i].assignedNodeId = rawItems[lastAncIdx].anchorNode!.id;
    slots[i].matchKind = 'nearest-anchor';
  }

  onProgress?.(100, 'Time-Walk interpolation ready!');
  return slots;
}

/**
 * Re-interpolates non-anchor slots along the shortest floorplan path between anchor slots
 * when an admin manually pins or changes an anchor room in the Time-Walk UI.
 */
export function reinterpolateTimeWalkSlots(
  slots: TimeWalkPhotoSlot[],
  graph: Graph,
): TimeWalkPhotoSlot[] {
  if (slots.length === 0) return slots;
  const next = slots.map((s) => ({ ...s }));
  const anchorIndices: number[] = [];
  next.forEach((s, idx) => {
    if (s.matchKind === 'ocr-anchor') anchorIndices.push(idx);
  });
  if (anchorIndices.length === 0) return next;

  const first = anchorIndices[0];
  for (let i = 0; i < first; i++) {
    next[i].assignedNodeId = next[first].assignedNodeId;
    next[i].matchKind = 'nearest-anchor';
  }
  for (let a = 0; a < anchorIndices.length - 1; a++) {
    const i0 = anchorIndices[a];
    const i1 = anchorIndices[a + 1];
    if (i1 - i0 <= 1) continue;
    const chain = shortestGraphNodePath(graph, next[i0].assignedNodeId, next[i1].assignedNodeId);
    const t0 = next[i0].timestampMs;
    const t1 = next[i1].timestampMs;
    const dt = Math.max(1, t1 - t0);
    for (let k = i0 + 1; k < i1; k++) {
      const frac =
        t1 > t0 ? Math.max(0, Math.min(1, (next[k].timestampMs - t0) / dt)) : (k - i0) / (i1 - i0);
      const cIdx = Math.min(chain.length - 1, Math.max(0, Math.round(frac * (chain.length - 1))));
      next[k].assignedNodeId = chain[cIdx];
      next[k].matchKind = 'time-interpolated';
    }
  }
  const last = anchorIndices[anchorIndices.length - 1];
  for (let i = last + 1; i < next.length; i++) {
    next[i].assignedNodeId = next[last].assignedNodeId;
    next[i].matchKind = 'nearest-anchor';
  }
  return next;
}

/**
 * Orders rooms along a smooth nearest-neighbor walking tour on a floor so an admin
 * walking down a corridor visits adjacent rooms sequentially without zig-zagging.
 */
export function orderRoomsAlongWalkTour(rooms: DatasetNode[]): DatasetNode[] {
  if (rooms.length <= 2) return [...rooms];
  const remaining = [...rooms];
  // Start near the entrance / lowest-(x+y) corner of the floorplan
  remaining.sort((a, b) => a.level - b.level || a.x + a.y - (b.x + b.y));
  const ordered: DatasetNode[] = [remaining.shift()!];

  while (remaining.length > 0) {
    const cur = ordered[ordered.length - 1];
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i];
      const levelPenalty = cand.level === cur.level ? 0 : 5000;
      const d = Math.hypot(cand.x - cur.x, cand.y - cur.y) + levelPenalty;
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    ordered.push(remaining.splice(bestIdx, 1)[0]);
  }
  return ordered;
}

// ============================================================================
// 3. BULK GALLERY DUPLICATE & LOW-SHARPNESS DETECTOR
// ============================================================================

export interface PhotoCleanupFinding {
  photoId: string;
  nodeId: string;
  roomName: string;
  reason: 'duplicate' | 'low_quality';
  detail: string;
  duplicateOfId?: string;
}

function cosineSim48(a: number[], b: number[]): number {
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
  return dot / Math.sqrt(na * nb);
}

export function detectDuplicateAndLowQualityPhotos(
  rooms: DatasetNode[],
  photoIndex: BundledPhotoSig[],
): PhotoCleanupFinding[] {
  const sigByPhotoId = new Map<string, number[]>();
  for (const s of photoIndex) {
    if (s.sig && s.sig.length > 0) sigByPhotoId.set(s.photo_id, s.sig);
  }

  const findings: PhotoCleanupFinding[] = [];
  const flaggedIds = new Set<string>();

  for (const rm of rooms) {
    // 1. Near-duplicate burst shots within the same room (>94.5% cosine similarity)
    for (let i = 0; i < rm.photos.length; i++) {
      const pA = rm.photos[i];
      const sigA = sigByPhotoId.get(pA.id);
      if (pA.quality > 0 && pA.quality < 0.56 && !flaggedIds.has(pA.id)) {
        flaggedIds.add(pA.id);
        findings.push({
          photoId: pA.id,
          nodeId: rm.node_id,
          roomName: rm.name,
          reason: 'low_quality',
          detail: `Low clarity / dark frame (${Math.round(pA.quality * 100)}% quality)`,
        });
      }
      if (!sigA) continue;
      for (let j = i + 1; j < rm.photos.length; j++) {
        const pB = rm.photos[j];
        if (flaggedIds.has(pB.id)) continue;
        const sigB = sigByPhotoId.get(pB.id);
        if (!sigB) continue;
        const sim = cosineSim48(sigA, sigB);
        if (sim >= 0.945) {
          flaggedIds.add(pB.id);
          findings.push({
            photoId: pB.id,
            nodeId: rm.node_id,
            roomName: rm.name,
            reason: 'duplicate',
            detail: `${Math.round(sim * 100)}% identical burst duplicate in ${rm.name}`,
            duplicateOfId: pA.id,
          });
        }
      }
    }
  }

  return findings;
}
