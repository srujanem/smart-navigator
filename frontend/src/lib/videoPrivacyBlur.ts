/**
 * Real-Time Video Person & Face Privacy Blur Engine.
 *
 * Tier 1 (Primary): MediaPipe BlazeFace Short-Range (runs on-device in WebAssembly/GPU).
 * Tier 2 (Fallback): Native Browser FaceDetector API (Chrome / Edge / Android).
 * Tier 3 (Offline Fallback): Lightweight skin-tone cluster detector on a tiny 96x54 canvas.
 *
 * Rendering uses cross-browser pixelation via an offscreen 12x12 scratch canvas so it works
 * identically on Chrome, Safari, Edge, iOS, and Android (where ctx.filter = 'blur()' can fail).
 */

export interface BlurBox {
  x: number; // normalized 0..1 relative to video width
  y: number; // normalized 0..1 relative to video height
  w: number;
  h: number;
}

interface MediaPipeFaceDetectorLike {
  detectForVideo: (
    video: HTMLVideoElement,
    timestampMs: number,
  ) => {
    detections?: {
      boundingBox?: {
        originX: number;
        originY: number;
        width: number;
        height: number;
      };
    }[];
  };
}

let mpDetectorPromise: Promise<MediaPipeFaceDetectorLike | null> | null = null;
let mpFailedPermanently = false;
let lastVideoTs = 0;

let scratchPixelCanvas: HTMLCanvasElement | null = null;
let skinScanCanvas: HTMLCanvasElement | null = null;

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function expandFaceToPersonBox(
  originX: number,
  originY: number,
  width: number,
  height: number,
  vidW: number,
  vidH: number,
): BlurBox {
  const nw = width / Math.max(1, vidW);
  const nh = height / Math.max(1, vidH);
  const cx = (originX + width * 0.5) / Math.max(1, vidW);
  const cy = (originY + height * 0.5) / Math.max(1, vidH);

  // Expand face region generously to cover head, hair, and upper torso/shoulders
  const bw = Math.min(1, nw * 1.9);
  const bh = Math.min(1, nh * 3.0);
  const bx = clamp01(cx - nw * 0.95);
  const by = clamp01(cy - nh * 0.85);

  return {
    x: bx,
    y: by,
    w: Math.min(1 - bx, bw),
    h: Math.min(1 - by, bh),
  };
}

async function getMediaPipeDetector(): Promise<MediaPipeFaceDetectorLike | null> {
  if (typeof window === 'undefined' || mpFailedPermanently) return null;
  if (!mpDetectorPromise) {
    mpDetectorPromise = (async () => {
      try {
        const mod = await import('@mediapipe/tasks-vision');
        const vision = await mod.FilesetResolver.forVisionTasks(
          'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm',
        );
        const detector = await mod.FaceDetector.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath:
              'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite',
          },
          runningMode: 'VIDEO',
          minDetectionConfidence: 0.35,
        });
        return detector as unknown as MediaPipeFaceDetectorLike;
      } catch {
        mpFailedPermanently = true;
        return null;
      }
    })();
  }
  return mpDetectorPromise;
}

function detectSkinClustersFallback(video: HTMLVideoElement): BlurBox[] {
  const SW = 96;
  const SH = 54;
  if (!skinScanCanvas) {
    skinScanCanvas = document.createElement('canvas');
    skinScanCanvas.width = SW;
    skinScanCanvas.height = SH;
  }
  const ctx = skinScanCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];

  try {
    ctx.drawImage(video, 0, 0, SW, SH);
    const data = ctx.getImageData(0, 0, SW, SH).data;
    const maxY = Math.floor(SH * 0.75);
    const mask = new Uint8Array(SW * SH);

    for (let y = 0; y < maxY; y++) {
      for (let x = 0; x < SW; x++) {
        const p = (y * SW + x) * 4;
        const r = data[p];
        const g = data[p + 1];
        const b = data[p + 2];
        // Broad RGB + YCbCr-inspired skin-tone gate tolerant to hallway lighting
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        if (
          r > 78 &&
          g > 40 &&
          b > 22 &&
          r > g &&
          r > b &&
          maxC - minC > 18 &&
          Math.abs(r - g) > 12
        ) {
          const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
          const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
          if (cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173) {
            mask[y * SW + x] = 1;
          }
        }
      }
    }

    const visited = new Uint8Array(SW * SH);
    const boxes: BlurBox[] = [];
    const totalArea = SW * SH;

    for (let y = 0; y < maxY; y++) {
      for (let x = 0; x < SW; x++) {
        const start = y * SW + x;
        if (!mask[start] || visited[start]) continue;

        let minX = x;
        let maxX = x;
        let minY = y;
        let maxY2 = y;
        let count = 0;
        const stack: number[] = [start];
        visited[start] = 1;

        while (stack.length > 0) {
          const idx = stack.pop()!;
          const cx = idx % SW;
          const cy = (idx / SW) | 0;
          count++;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY2) maxY2 = cy;

          if (cx > 0 && mask[idx - 1] && !visited[idx - 1]) {
            visited[idx - 1] = 1;
            stack.push(idx - 1);
          }
          if (cx + 1 < SW && mask[idx + 1] && !visited[idx + 1]) {
            visited[idx + 1] = 1;
            stack.push(idx + 1);
          }
          if (cy > 0 && mask[idx - SW] && !visited[idx - SW]) {
            visited[idx - SW] = 1;
            stack.push(idx - SW);
          }
          if (cy + 1 < maxY && mask[idx + SW] && !visited[idx + SW]) {
            visited[idx + SW] = 1;
            stack.push(idx + SW);
          }
        }

        const bw = maxX - minX + 1;
        const bh = maxY2 - minY + 1;
        const boxArea = bw * bh;
        const areaFrac = boxArea / totalArea;
        const aspect = bw / Math.max(1, bh);

        if (
          count >= 12 &&
          areaFrac >= 0.006 &&
          areaFrac <= 0.25 &&
          aspect >= 0.5 &&
          aspect <= 1.8
        ) {
          boxes.push(expandFaceToPersonBox(minX, minY, bw, bh, SW, SH));
        }
      }
    }
    return boxes.slice(0, 8);
  } catch {
    return [];
  }
}

export async function detectPersonBlurRegions(
  video: HTMLVideoElement,
  timestampMs: number,
): Promise<BlurBox[]> {
  if (
    typeof window === 'undefined' ||
    !video ||
    video.readyState < 2 ||
    video.videoWidth <= 0 ||
    video.videoHeight <= 0
  ) {
    return [];
  }

  const vidW = video.videoWidth;
  const vidH = video.videoHeight;

  // Tier 1: MediaPipe BlazeFace Short-Range (VIDEO mode requires strictly increasing timestamp)
  try {
    const detector = await getMediaPipeDetector();
    if (detector) {
      const safeTs = Math.max(lastVideoTs + 1, Math.round(timestampMs) || 1);
      lastVideoTs = safeTs;
      const result = detector.detectForVideo(video, safeTs);
      const dets = result?.detections ?? [];
      const boxes: BlurBox[] = [];
      for (const d of dets) {
        const bb = d.boundingBox;
        if (!bb || bb.width <= 0 || bb.height <= 0) continue;
        boxes.push(
          expandFaceToPersonBox(bb.originX, bb.originY, bb.width, bb.height, vidW, vidH),
        );
      }
      return boxes;
    }
  } catch {
    // Fall through to native / offline fallback
  }

  // Tier 2: Native browser FaceDetector API on an offscreen snapshot canvas
  try {
    const NativeFD = (
      window as unknown as {
        FaceDetector?: new (opts?: { maxDetectedFaces?: number; fastMode?: boolean }) => {
          detect: (
            img: CanvasImageSource,
          ) => Promise<{ boundingBox?: { x: number; y: number; width: number; height: number } }[]>;
        };
      }
    ).FaceDetector;
    if (typeof NativeFD === 'function') {
      const snapW = Math.min(640, vidW);
      const snapH = Math.max(64, Math.round((vidH / Math.max(1, vidW)) * snapW));
      const snap = document.createElement('canvas');
      snap.width = snapW;
      snap.height = snapH;
      const sctx = snap.getContext('2d');
      if (sctx) {
        sctx.drawImage(video, 0, 0, snapW, snapH);
        const fd = new NativeFD({ maxDetectedFaces: 10, fastMode: true });
        const faces = await fd.detect(snap);
        const boxes: BlurBox[] = [];
        for (const f of faces) {
          const bb = f.boundingBox;
          if (!bb || bb.width <= 0 || bb.height <= 0) continue;
          boxes.push(expandFaceToPersonBox(bb.x, bb.y, bb.width, bb.height, snapW, snapH));
        }
        return boxes;
      }
    }
  } catch {
    // Fall through to offline skin cluster fallback
  }

  // Tier 3: Offline skin-tone cluster detector
  return detectSkinClustersFallback(video);
}

export function renderPrivacyBlurredVideoFrame(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  boxes: BlurBox[],
  zoom = 1,
): void {
  if (!video || !canvas || video.readyState < 2) return;
  const vidW = video.videoWidth;
  const vidH = video.videoHeight;
  if (vidW <= 0 || vidH <= 0) return;

  const rect = canvas.getBoundingClientRect();
  const cssW = Math.max(160, Math.round(rect.width || canvas.clientWidth || 640));
  const cssH = Math.max(120, Math.round(rect.height || canvas.clientHeight || 360));
  const scaleOut = Math.min(1, 1280 / cssW);
  const targetW = Math.max(160, Math.round(cssW * scaleOut));
  const targetH = Math.max(120, Math.round(cssH * scaleOut));

  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // Compute object-cover crop rectangle in source video coordinates + zoom
  const effZoom = Math.max(1, zoom);
  const vidAspect = vidW / vidH;
  const dstAspect = targetW / targetH;
  let baseSW = vidW;
  let baseSH = vidH;
  if (vidAspect > dstAspect) {
    baseSW = vidH * dstAspect;
  } else {
    baseSH = vidW / dstAspect;
  }
  const sw = baseSW / effZoom;
  const sh = baseSH / effZoom;
  const sx = (vidW - sw) * 0.5;
  const sy = (vidH - sh) * 0.5;

  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, targetW, targetH);

  if (!boxes || boxes.length === 0) return;

  if (!scratchPixelCanvas) {
    scratchPixelCanvas = document.createElement('canvas');
    scratchPixelCanvas.width = 12;
    scratchPixelCanvas.height = 12;
  }
  const sCtx = scratchPixelCanvas.getContext('2d');
  if (!sCtx) return;

  for (const b of boxes) {
    // Convert normalized video coordinates -> source px -> destination canvas px
    const bx0 = b.x * vidW;
    const by0 = b.y * vidH;
    const bx1 = (b.x + b.w) * vidW;
    const by1 = (b.y + b.h) * vidH;

    // Clip to visible source crop
    const vx0 = Math.max(sx, bx0);
    const vy0 = Math.max(sy, by0);
    const vx1 = Math.min(sx + sw, bx1);
    const vy1 = Math.min(sy + sh, by1);
    if (vx1 <= vx0 || vy1 <= vy0) continue;

    const dx = ((vx0 - sx) / sw) * targetW;
    const dy = ((vy0 - sy) / sh) * targetH;
    const dw = ((vx1 - vx0) / sw) * targetW;
    const dh = ((vy1 - vy0) / sh) * targetH;
    if (dw < 6 || dh < 6) continue;

    // Downscale onto 12x12 scratch canvas, then upscale without smoothing for universal strong pixel blur
    sCtx.clearRect(0, 0, 12, 12);
    sCtx.drawImage(video, vx0, vy0, vx1 - vx0, vy1 - vy0, 0, 0, 12, 12);

    const radius = Math.min(18, dw * 0.22, dh * 0.14);
    ctx.save();
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(dx, dy, dw, dh, radius);
    } else {
      ctx.rect(dx, dy, dw, dh);
    }
    ctx.clip();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(scratchPixelCanvas, 0, 0, 12, 12, dx, dy, dw, dh);
    // Soft translucent privacy tint so blurred areas feel intentional and clean
    ctx.fillStyle = 'rgba(15, 23, 42, 0.12)';
    ctx.fillRect(dx, dy, dw, dh);
    ctx.restore();
    ctx.imageSmoothingEnabled = true;
  }
}
