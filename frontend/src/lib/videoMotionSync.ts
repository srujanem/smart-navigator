/**
 * Optical-Motion Walking Speed Video Sync Engine.
 *
 * Solves uneven walking speed in recorded hallway videos:
 * - Samples low-res frames across the video to measure actual visual forward motion
 *   along corridor walls in every segment.
 * - When the cameraman paused at a door, cumulative walked distance stays nearly flat;
 *   when they walked briskly, distance advances faster.
 * - Builds a strictly monotonic, normalized cumulative distance curve C[0..N] in [0..1]
 *   so blueprint room positions and "Walk With Me" footsteps map to the exact video second!
 */

const motionCurveMemoryCache = new Map<string, number[]>();

export async function computeVideoMotionCurve(
  source: File | string,
  sampleCount = 28,
): Promise<number[] | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  const cacheKey = typeof source === 'string' ? source : `${source.name}:${source.size}`;
  if (motionCurveMemoryCache.has(cacheKey)) {
    return motionCurveMemoryCache.get(cacheKey)!;
  }

  const isTempBlob = typeof source !== 'string';
  const videoUrl = isTempBlob ? URL.createObjectURL(source) : source;
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  if (!isTempBlob && /^https?:/i.test(videoUrl)) {
    video.crossOrigin = 'anonymous';
  }
  video.src = videoUrl;

  try {
    const metaOk = await new Promise<boolean>((resolve) => {
      const timer = window.setTimeout(() => resolve(false), 6000);
      video.onloadedmetadata = () => {
        window.clearTimeout(timer);
        resolve(true);
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        resolve(false);
      };
    });

    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    if (!metaOk || duration < 1.0) {
      return null;
    }

    // Brief warmup play/pause so mobile hardware decoders seek cleanly
    try {
      const p = video.play();
      if (p && typeof p.then === 'function') {
        await Promise.race([p.catch(() => {}), new Promise((r) => window.setTimeout(r, 250))]);
      }
      video.pause();
    } catch {
      // Ignore autoplay restriction on muted element
    }

    const W = 64;
    const H = 36;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    const N = Math.max(8, Math.min(48, Math.round(sampleCount)));
    const frames: Float32Array[] = [];

    for (let i = 0; i <= N; i++) {
      const ts = Math.min(Math.max(0.02, (i / N) * duration), Math.max(0.02, duration - 0.04));
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          video.removeEventListener('seeked', finish);
          resolve();
        };
        const timer = window.setTimeout(finish, 900);
        video.addEventListener('seeked', () => {
          window.clearTimeout(timer);
          finish();
        });
        try {
          video.currentTime = ts;
        } catch {
          window.clearTimeout(timer);
          finish();
        }
      });

      try {
        ctx.drawImage(video, 0, 0, W, H);
        const raw = ctx.getImageData(0, 0, W, H).data;
        const luma = new Float32Array(W * H);
        let mean = 0;
        for (let p = 0, k = 0; k < luma.length; k++, p += 4) {
          const v = (0.299 * raw[p] + 0.587 * raw[p + 1] + 0.114 * raw[p + 2]) / 255;
          luma[k] = v;
          mean += v;
        }
        mean /= luma.length;
        // Zero-mean normalize each frame so auto-exposure brightness shifts don't look like walking motion!
        for (let k = 0; k < luma.length; k++) {
          luma[k] -= mean;
        }
        frames.push(luma);
      } catch {
        // Cross-origin without CORS headers — abort motion curve cleanly
        return null;
      }
    }

    if (frames.length < 3) return null;

    const speeds: number[] = [];
    for (let i = 1; i < frames.length; i++) {
      const prev = frames[i - 1];
      const curr = frames[i];
      let wallDiff = 0;
      let wallCount = 0;

      // Measure motion primarily on left & right corridor walls (where doors pass by fastest!)
      for (let y = 3; y < H - 3; y++) {
        const row = y * W;
        for (let x = 0; x < W; x++) {
          const isSideWall = x < 22 || x >= W - 22;
          const weight = isSideWall ? 1.35 : 0.55;
          const diff = Math.abs(curr[row + x] - prev[row + x]);
          // Suppress sensor grain < 0.022
          const cleanDiff = diff > 0.022 ? diff - 0.022 : 0;
          wallDiff += cleanDiff * weight;
          wallCount += weight;
        }
      }
      speeds.push(wallCount > 0 ? wallDiff / wallCount : 0);
    }

    // Clamp extreme camera-turn spikes to 2.2x median non-zero speed
    const sorted = [...speeds].sort((a, b) => a - b);
    const medianSpeed = Math.max(0.008, sorted[Math.floor(sorted.length * 0.6)] || 0.02);
    const maxCap = medianSpeed * 2.2;
    const minCreep = medianSpeed * 0.06; // Tiny positive floor keeps curve strictly monotonic & invertible

    const cumulative: number[] = [0];
    let total = 0;
    for (const s of speeds) {
      const clamped = Math.max(minCreep, Math.min(maxCap, s));
      total += clamped;
      cumulative.push(total);
    }

    if (total <= 1e-6) return null;
    const normalized = cumulative.map((v) => Math.round((v / total) * 10000) / 10000);
    normalized[0] = 0;
    normalized[normalized.length - 1] = 1;

    if (motionCurveMemoryCache.size > 40) {
      const first = motionCurveMemoryCache.keys().next().value;
      if (first) motionCurveMemoryCache.delete(first);
    }
    motionCurveMemoryCache.set(cacheKey, normalized);
    return normalized;
  } finally {
    if (isTempBlob) {
      URL.revokeObjectURL(videoUrl);
    }
    video.removeAttribute('src');
    video.load();
  }
}

/**
 * Converts a normalized physical hallway distance fraction [0..1] into the exact
 * video timestamp [0..durationSec] using the inverse cumulative motion curve C^-1(d).
 */
export function distanceFractionToVideoTime(
  distFrac: number,
  durationSec: number,
  motionCurve?: number[] | null,
): number {
  const dur = Math.max(0.1, durationSec);
  const f = Math.max(0, Math.min(1, distFrac));
  if (!motionCurve || motionCurve.length < 3) {
    return f * dur;
  }
  const N = motionCurve.length - 1;
  for (let i = 0; i < N; i++) {
    const c0 = motionCurve[i];
    const c1 = motionCurve[i + 1];
    if (f <= c1 || i === N - 1) {
      const span = Math.max(1e-6, c1 - c0);
      const localT = Math.max(0, Math.min(1, (f - c0) / span));
      return ((i + localT) / N) * dur;
    }
  }
  return f * dur;
}

/**
 * Converts a video timestamp [0..durationSec] into normalized physical walked distance [0..1]
 * using the forward cumulative motion curve C(t / dur).
 */
export function videoTimeToDistanceFraction(
  timeSec: number,
  durationSec: number,
  motionCurve?: number[] | null,
): number {
  const dur = Math.max(0.1, durationSec);
  const tNorm = Math.max(0, Math.min(1, timeSec / dur));
  if (!motionCurve || motionCurve.length < 3) {
    return tNorm;
  }
  const N = motionCurve.length - 1;
  const pos = tNorm * N;
  const idx = Math.min(N - 1, Math.floor(pos));
  const frac = pos - idx;
  return motionCurve[idx] + (motionCurve[idx + 1] - motionCurve[idx]) * frac;
}
