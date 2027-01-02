import type {
  AdminOverview,
  AdminUser,
  AuthResponse,
  AutoMapDatasetResponse,
  BlueprintTransform,
  Building,
  Closure,
  CreateEdgePayload,
  CreateNodePayload,
  CreatePersonPayload,
  CreateVenuePayload,
  DatasetResponse,
  Floor,
  GEdge,
  GNode,
  Graph,
  HealthStatus,
  IndexReport,
  LocalizeResult,
  Person,
  Route,
  RouteProfile,
  SampleQuery,
  SearchResponse,
  UpdateEdgePayload,
  UpdateNodePayload,
  UpdatePersonPayload,
  UploaderProfileResponse,
  UploadPhotosResponse,
  VenueDetail,
  VenueSummary,
} from './types';
import {
  cacheVenueDetail,
  cacheVenueGraph,
  cacheVenuePeople,
  cacheVenuesList,
  clearDeviceVenueCache,
  computeOfflineLocalize,
  computeOfflineMultiStopRoute,
  computeOfflineNearestRoute,
  computeOfflineRoute,
  computeNeuralSemanticSearch,
  getBundledSampleQueries,
  getCachedVenueDetail,
  getCachedVenueGraph,
  getCachedVenuePeople,
  getCachedVenuesList,
  loadBundledOfflineSnapshot,
} from './offlineRouter';
import {
  clearRelayBackendDown,
  getSupabaseConfig,
  isRelayBackendDown,
  markRelayBackendDown,
  supabaseSignIn,
  supabaseSignOut,
  supabaseSignUp,
} from './cloudSync';
import {
  computeRenumberedRoomName,
  downloadUpdatedStaticBundle,
  exportPortableVenuePackage,
  hydrateCloudVenueDirectory,
  hydrateCloudVenueIfMissing,
  importPortableVenuePackage,
  syncVaultIntoBundle,
  syncVenueToCloudNow,
  vaultAutoConnectGraph,
  vaultAutoMapPhotos,
  vaultAutoPlotBlueprintRooms,
  vaultBulkCreateRoomsFromPhotos,
  vaultCalibrateVenueScale,
  vaultChangePassword,
  vaultCleanVenueData,
  vaultConfirmLocalization,
  vaultCopyFloor,
  vaultCreateBuilding,
  vaultCreateClosure,
  vaultCreateEdge,
  vaultCreateFloor,
  vaultCreateNode,
  vaultCreatePerson,
  vaultCreateVenue,
  vaultDeleteClosure,
  vaultDeleteEdge,
  vaultDeleteNode,
  vaultDeletePhoto,
  vaultDeleteVenue,
  vaultGetAdminDataset,
  vaultGetFloorWalkVideo,
  vaultGetAdminOverview,
  vaultSaveFloorWalkVideo,
  vaultUpdateFloorWalkVideoStops,
  vaultGetAdminVenues,
  vaultGetClosures,
  vaultGetIndexReport,
  vaultGetPublishStatus,
  vaultGetUserProfile,
  vaultLoginUser,
  vaultMapCorridorWalkVideo,
  vaultPromotePhotoCover,
  vaultPublishVenue,
  vaultRecordLocalizeTelemetry,
  vaultRecordRouteTelemetry,
  vaultRecordSearchTelemetry,
  vaultRegisterUser,
  vaultRemoveBlueprint,
  vaultReplacePhotoFile,
  vaultRevokeSessions,
  vaultRotatePhoto90,
  vaultSaveBuildingOfflineWithVideos,
  vaultUpdateBlueprintTransform,
  vaultUpdateBuilding,
  vaultUpdateEdge,
  vaultUpdateEdgeDistance,
  vaultUpdateNode,
  vaultUpdatePerson,
  vaultUpdatePhoto,
  vaultUpdateUserProfile,
  vaultUpdateVenue,
  vaultUploadBlueprint,
  vaultUploadPhotosToNode,
  vaultUploadVenueCover,
  type CopyFloorOptions,
  type CopyFloorResult,
  type CorridorWalkReport,
  type FloorRenumberMode,
  type VenuePublishStatus,
} from './adminVault';
import {
  analyzeImageQualityGate,
  applySmartHdrRescue,
  detectBlueprintRoomLabels,
  isWebGpuSupported,
  warmupProgressiveWebGpuModel,
  type BlueprintDetectedLabel,
  type BlueprintScanResult,
  type ImageQualityReport,
} from './visionEngine';

export {
  analyzeImageQualityGate,
  applySmartHdrRescue,
  computeRenumberedRoomName,
  detectBlueprintRoomLabels,
  downloadUpdatedStaticBundle,
  isWebGpuSupported,
  syncVenueToCloudNow,
  vaultAutoPlotBlueprintRooms as autoPlotBlueprintRooms,
  vaultCopyFloor as copyAdminFloor,
  vaultGetPublishStatus as getVenuePublishStatus,
  vaultMapCorridorWalkVideo as mapCorridorWalkVideo,
  vaultPublishVenue as publishAdminVenue,
  vaultReplacePhotoFile as replaceAdminPhotoFile,
  warmupProgressiveWebGpuModel,
  type BlueprintDetectedLabel,
  type BlueprintScanResult,
  type CopyFloorOptions,
  type CopyFloorResult,
  type CorridorWalkReport,
  type FloorRenumberMode,
  type ImageQualityReport,
  type VenuePublishStatus,
};

const ADMIN_TOKEN_KEY = 'navigator_admin_token';
const ADMIN_USER_KEY = 'navigator_admin_user';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export function getAdminToken(): string | null {
  try {
    return localStorage.getItem(ADMIN_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getAdminUser(): AdminUser | null {
  try {
    const raw = localStorage.getItem(ADMIN_USER_KEY);
    return raw ? (JSON.parse(raw) as AdminUser) : null;
  } catch {
    return null;
  }
}

export function setAdminSession(token: string, user: AdminUser): void {
  try {
    localStorage.setItem(ADMIN_TOKEN_KEY, token);
    localStorage.setItem(ADMIN_USER_KEY, JSON.stringify(user));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearAdminSession(): void {
  try {
    localStorage.removeItem(ADMIN_TOKEN_KEY);
    localStorage.removeItem(ADMIN_USER_KEY);
  } catch {
    // Ignore
  }
  void supabaseSignOut();
}

export const API_BASE = (
  ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_URL || '').trim()
).replace(/\/+$/, '');

function hasConfiguredBackendServer(): boolean {
  if (API_BASE.length > 0) return true;
  if (
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
  ) {
    return true;
  }
  return false;
}

function isOfflineFallbackError(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 0 || err.status === 404 || err.status === 405 || err.status >= 502);
}

async function resolveOfflineGraph(slug: string): Promise<Graph | null> {
  const bundle = await syncVaultIntoBundle();
  if (bundle?.graphs?.[slug]) return bundle.graphs[slug];
  const cached = getCachedVenueGraph(slug);
  if (cached) return cached;
  return null;
}

export function mediaUrl(url: string | null | undefined): string {
  if (!url) return '';
  if (
    url.startsWith('http://') ||
    url.startsWith('https://') ||
    url.startsWith('blob:') ||
    url.startsWith('data:')
  ) {
    return url;
  }
  const normalized = `${url.startsWith('/') ? '' : '/'}${url}`;
  if (!API_BASE || isRelayBackendDown()) {
    return normalized;
  }
  return `${API_BASE}${normalized}`;
}

async function request<T>(
  path: string,
  options: RequestInit = {},
  auth = false,
  timeoutMs = 0,
): Promise<T> {
  if (!path.startsWith('http') && !hasConfiguredBackendServer()) {
    throw new ApiError(
      'Static deployment active — operating via on-device spatial vault.',
      0,
    );
  }

  const canFastFallback =
    !auth &&
    (!options.method ||
      options.method === 'GET' ||
      path.endsWith('/route') ||
      path.includes('/route/'));
  if (canFastFallback && isRelayBackendDown()) {
    throw new ApiError(
      'Unable to reach Navigator API server. Check connection or use cached offline mode.',
      0,
    );
  }

  const headers = new Headers(options.headers || {});
  if (!(options.body instanceof FormData) && !headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (auth) {
    const token = getAdminToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }

  const url = path.startsWith('http') ? path : `${API_BASE}${path}`;
  let res: Response;
  const controller = timeoutMs > 0 && typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timerId = controller ? window.setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    res = await fetch(url, {
      ...options,
      headers,
      signal: options.signal ?? controller?.signal,
    });
  } catch {
    markRelayBackendDown();
    throw new ApiError(
      'Unable to reach Navigator API server. Check connection or use cached offline mode.',
      0,
    );
  } finally {
    if (timerId !== null) window.clearTimeout(timerId);
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  // Detect static SPA hosts returning index.html for /api/* routes
  if (res.ok && res.status !== 204 && !contentType.includes('application/json')) {
    markRelayBackendDown(60_000);
    throw new ApiError('Static host HTML fallback detected.', 0);
  }

  if (res.status >= 502) {
    markRelayBackendDown();
  } else {
    clearRelayBackendDown();
  }

  if (res.status === 401 && auth) {
    clearAdminSession();
    throw new ApiError('Your session expired or was revoked. Please sign in again.', 401);
  }

  if (!res.ok) {
    let detail = `Request failed (${res.status})`;
    try {
      const data = (await res.json()) as { detail?: string | { msg?: string }[] };
      if (typeof data?.detail === 'string') {
        detail = data.detail;
      } else if (Array.isArray(data?.detail) && data.detail[0]?.msg) {
        detail = data.detail[0].msg;
      }
    } catch {
      // Non-JSON error body
    }
    throw new ApiError(detail, res.status);
  }

  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

// ---------------------------------------------------------------------------
// Public API (Zero-Database Static Bundle Primary — Instant, 24/7, Server-Free)
// ---------------------------------------------------------------------------

export async function getHealth(): Promise<HealthStatus> {
  const bundle = await loadBundledOfflineSnapshot();
  if (bundle) {
    return {
      status: 'ok',
      embedder: 'dinov2-vits14',
      ocr: 'rapidocr-ppocrv4',
      face_blur: true,
      venues: bundle.venues.length,
    };
  }
  return request<HealthStatus>('/api/health', {}, false, 4500);
}

export async function getVenues(q?: string): Promise<VenueSummary[]> {
  const bundle = await hydrateCloudVenueDirectory();
  const cached = bundle?.venues ?? getCachedVenuesList() ?? null;
  if (cached && cached.length > 0) {
    const ql = q?.trim().toLowerCase();
    return ql
      ? cached.filter((v) =>
          `${v.name} ${v.city} ${v.type} ${v.tagline}`.toLowerCase().includes(ql),
        )
      : cached;
  }
  const qs = q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
  const list = await request<VenueSummary[]>(`/api/venues${qs}`, {}, false, 6500);
  if (!q?.trim()) {
    cacheVenuesList(list);
  }
  return list;
}

export async function getVenue(slug: string): Promise<VenueDetail> {
  const bundle = await hydrateCloudVenueIfMissing(slug);
  const bundledDetail = bundle?.details?.[slug] ?? getCachedVenueDetail(slug);
  if (bundledDetail) {
    return bundledDetail;
  }
  const detail = await request<VenueDetail>(`/api/venues/${encodeURIComponent(slug)}`, {}, false, 6500);
  cacheVenueDetail(slug, detail);
  return detail;
}

export async function getVenueGraph(slug: string): Promise<Graph> {
  const bundle = await hydrateCloudVenueIfMissing(slug);
  const bundledGraph = bundle?.graphs?.[slug] ?? getCachedVenueGraph(slug);
  if (bundledGraph) {
    return bundledGraph;
  }
  const g = await request<Graph>(`/api/venues/${encodeURIComponent(slug)}/graph`, {}, false, 6500);
  cacheVenueGraph(slug, g);
  return g;
}

export async function getVenuePeople(slug: string, q?: string): Promise<Person[]> {
  const bundle = await syncVaultIntoBundle();
  const bundledPeople = bundle?.people?.[slug] ?? getCachedVenuePeople(slug);
  if (bundledPeople) {
    const ql = q?.trim().toLowerCase();
    return ql
      ? bundledPeople.filter((p) =>
          `${p.name} ${p.title} ${p.role} ${p.department} ${p.node_name}`.toLowerCase().includes(ql),
        )
      : bundledPeople;
  }
  const qs = q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
  const list = await request<Person[]>(`/api/venues/${encodeURIComponent(slug)}/people${qs}`, {}, false, 6500);
  if (!q?.trim()) {
    cacheVenuePeople(slug, list);
  }
  return list;
}

export async function getSampleQueries(slug: string): Promise<SampleQuery[]> {
  const bundle = await syncVaultIntoBundle();
  if (bundle?.photo_index?.[slug]) {
    return getBundledSampleQueries(slug, bundle);
  }
  return request<SampleQuery[]>(`/api/venues/${encodeURIComponent(slug)}/sample-queries`, {}, false, 6500);
}

export async function searchVenue(
  slug: string,
  q: string,
  fromNodeId?: string | null,
): Promise<SearchResponse> {
  const graph = await resolveOfflineGraph(slug);
  if (graph) {
    const bundle = await syncVaultIntoBundle();
    const people = bundle?.people?.[slug] ?? getCachedVenuePeople(slug) ?? [];
    const res = await computeNeuralSemanticSearch(graph, people, q, fromNodeId);
    void vaultRecordSearchTelemetry(slug, q, res.results.length);
    return res;
  }
  const params = new URLSearchParams();
  params.set('q', q);
  if (fromNodeId) {
    params.set('from', fromNodeId);
  }
  const res = await request<SearchResponse>(
    `/api/venues/${encodeURIComponent(slug)}/search?${params.toString()}`,
    {},
    false,
    5500,
  );
  void vaultRecordSearchTelemetry(slug, q, res.results.length);
  return res;
}

function isLikelyImageFile(file: File): boolean {
  return (
    file.type.startsWith('image/') ||
    /\.(jpe?g|png|webp|heic|heif|avif|bmp|gif)$/i.test(file.name)
  );
}

export async function decodeImageWithExifOrientation(file: File): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
} | null> {
  if (typeof window === 'undefined') return null;

  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return {
        source: bmp,
        width: bmp.width,
        height: bmp.height,
        cleanup: () => bmp.close(),
      };
    } catch {
      // Fall through to Image() fallback (handles older iOS/Android browsers or unsupported options)
    }
  }

  return new Promise((resolve) => {
    const img = new Image();
    const objUrl = URL.createObjectURL(file);
    img.onload = () => {
      resolve({
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        cleanup: () => URL.revokeObjectURL(objUrl),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      resolve(null);
    };
    img.src = objUrl;
  });
}

export async function compressImageForUpload(
  file: File,
  maxSide = 1600,
  quality = 0.88,
): Promise<File> {
  if (typeof window === 'undefined' || !isLikelyImageFile(file)) {
    return file;
  }
  if (file.size <= 350_000 && (file.type === 'image/webp' || file.type === 'image/jpeg')) {
    return file;
  }
  const decoded = await decodeImageWithExifOrientation(file);
  if (!decoded) return file;

  try {
    const scale = Math.min(1, maxSide / Math.max(decoded.width, decoded.height, 1));
    const w = Math.max(1, Math.round(decoded.width * scale));
    const h = Math.max(1, Math.round(decoded.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return file;
    }
    ctx.drawImage(decoded.source, 0, 0, w, h);

    let blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/webp', quality),
    );
    let mime = 'image/webp';
    let ext = 'webp';
    if (!blob || (blob.type && blob.type !== 'image/webp')) {
      blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', quality),
      );
      mime = 'image/jpeg';
      ext = 'jpg';
    }
    if (!blob) return file;
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'capture';
    return new File([blob], `${baseName}.${ext}`, { type: mime });
  } catch {
    return file;
  } finally {
    decoded.cleanup();
  }
}

export async function extractVideoKeyframesInBrowser(
  videoFile: File,
  maxFrames = 24,
  maxSide = 1600,
): Promise<File[]> {
  if (typeof window === 'undefined') return [videoFile];
  return new Promise<File[]>((resolve) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    const objUrl = URL.createObjectURL(videoFile);
    video.src = objUrl;

    const cleanup = () => {
      URL.revokeObjectURL(objUrl);
      video.removeAttribute('src');
      video.load();
    };

    const timeout = window.setTimeout(() => {
      cleanup();
      resolve([videoFile]);
    }, 25000);

    video.onerror = () => {
      window.clearTimeout(timeout);
      cleanup();
      resolve([videoFile]);
    };

    video.onloadedmetadata = async () => {
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      if (duration <= 0.2 || video.videoWidth <= 0) {
        window.clearTimeout(timeout);
        cleanup();
        resolve([videoFile]);
        return;
      }

      const stepSec = Math.max(1.0, duration / maxFrames);
      const timestamps: number[] = [];
      for (let t = 0.2; t < duration && timestamps.length < maxFrames; t += stepSec) {
        timestamps.push(Number(t.toFixed(2)));
      }
      if (timestamps.length === 0) timestamps.push(0.1);

      const scale = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight, 1));
      const w = Math.max(1, Math.round(video.videoWidth * scale));
      const h = Math.max(1, Math.round(video.videoHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        window.clearTimeout(timeout);
        cleanup();
        resolve([videoFile]);
        return;
      }

      const extracted: File[] = [];
      const baseName = videoFile.name.replace(/\.[^.]+$/, '');

      for (let i = 0; i < timestamps.length; i++) {
        const t = timestamps[i];
        const okSeek = await new Promise<boolean>((resSeek) => {
          const onSeeked = () => {
            video.removeEventListener('seeked', onSeeked);
            resSeek(true);
          };
          video.addEventListener('seeked', onSeeked);
          video.currentTime = t;
        });
        if (!okSeek) continue;
        ctx.drawImage(video, 0, 0, w, h);
        const blob = await new Promise<Blob | null>((r) =>
          canvas.toBlob(r, 'image/webp', 0.86),
        );
        if (blob) {
          extracted.push(
            new File([blob], `${baseName}_f${String(i + 1).padStart(2, '0')}_${t}s.webp`, {
              type: 'image/webp',
            }),
          );
        }
      }

      window.clearTimeout(timeout);
      cleanup();
      resolve(extracted.length > 0 ? extracted : [videoFile]);
    };
  });
}

export async function localizePhoto(
  slug: string,
  file: File,
  level?: number | null,
  priorNodeId?: string | null,
): Promise<LocalizeResult> {
  const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
  const optimizedFile = await compressImageForUpload(
    file,
    isMobile ? 1280 : 1600,
    isMobile ? 0.85 : 0.88,
  );
  const bundle = await syncVaultIntoBundle();
  if (bundle?.graphs?.[slug]) {
    const res = await computeOfflineLocalize(slug, optimizedFile, bundle, level, priorNodeId);
    void vaultRecordLocalizeTelemetry(
      slug,
      res.log_id,
      res.best?.node_id || '',
      res.best?.name || 'Unmatched',
      res.confidence,
      optimizedFile,
    );
    return res;
  }
  const fd = new FormData();
  fd.append('file', optimizedFile);
  if (level !== undefined && level !== null) {
    fd.append('level', String(level));
  }
  if (priorNodeId) {
    fd.append('prior_node_id', priorNodeId);
  }
  const res = await request<LocalizeResult>(
    `/api/venues/${encodeURIComponent(slug)}/localize`,
    {
      method: 'POST',
      body: fd,
    },
    false,
    25000,
  );
  void vaultRecordLocalizeTelemetry(
    slug,
    res.log_id,
    res.best?.node_id || '',
    res.best?.name || 'Unmatched',
    res.confidence,
    optimizedFile,
  );
  return res;
}

export async function fetchSamplePhotoAsFile(
  photoUrl: string,
  label: string,
): Promise<File> {
  let res: Response;
  try {
    const targetUrl = mediaUrl(photoUrl);
    res = await fetch(targetUrl);
  } catch {
    throw new ApiError('Could not load sample visitor photo.', 0);
  }
  if (!res.ok) {
    throw new ApiError(`Sample photo unavailable (${res.status})`, res.status);
  }
  const blob = await res.blob();
  const ext = blob.type.includes('png') ? 'png' : blob.type.includes('webp') ? 'webp' : 'jpg';
  const safeName = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
  return new File([blob], `${safeName || 'visitor-sample'}.${ext}`, {
    type: blob.type || 'image/jpeg',
  });
}

export async function confirmLocalization(
  slug: string,
  logId: string,
  nodeId: string,
  contribute: boolean,
): Promise<{
  ok: boolean;
  added_photo: boolean;
  reason?: string;
  quality?: number;
  node_photo_count?: number;
}> {
  if (
    logId.startsWith('vpr2-') ||
    logId.startsWith('static-') ||
    !hasConfiguredBackendServer()
  ) {
    return vaultConfirmLocalization(slug, logId, nodeId, contribute);
  }
  try {
    return await request<{
      ok: boolean;
      added_photo: boolean;
      reason?: string;
      quality?: number;
      node_photo_count?: number;
    }>(
      `/api/venues/${encodeURIComponent(slug)}/localize/${encodeURIComponent(logId)}/confirm`,
      {
        method: 'POST',
        body: JSON.stringify({ node_id: nodeId, contribute }),
      },
    );
  } catch {
    return vaultConfirmLocalization(slug, logId, nodeId, contribute);
  }
}

export async function computeRoute(
  slug: string,
  fromNode: string,
  toNode: string,
  profile: RouteProfile = 'walk',
  options?: { avoidCrowds?: boolean; headingDeg?: number | null },
): Promise<Route> {
  const cachedGraph = await resolveOfflineGraph(slug);
  if (cachedGraph) {
    const route = computeOfflineRoute(cachedGraph, fromNode, toNode, profile, {
      avoidCrowds: options?.avoidCrowds,
      headingDeg: options?.headingDeg,
    });
    void vaultRecordRouteTelemetry(slug, route.to_node);
    return route;
  }
  const route = await request<Route>(
    `/api/venues/${encodeURIComponent(slug)}/route`,
    {
      method: 'POST',
      body: JSON.stringify({
        from_node: fromNode,
        to_node: toNode,
        profile,
        avoid_crowds: Boolean(options?.avoidCrowds),
        heading_deg: options?.headingDeg ?? null,
      }),
    },
    false,
    7000,
  );
  void vaultRecordRouteTelemetry(slug, route.to_node);
  return route;
}

export async function computeNearestRoute(
  slug: string,
  fromNode: string,
  targetKind: string,
  profile: RouteProfile = 'walk',
  options?: { avoidCrowds?: boolean; headingDeg?: number | null },
): Promise<Route> {
  const cachedGraph = await resolveOfflineGraph(slug);
  if (cachedGraph) {
    const route = computeOfflineNearestRoute(cachedGraph, fromNode, targetKind, profile, {
      avoidCrowds: options?.avoidCrowds,
      headingDeg: options?.headingDeg,
    });
    void vaultRecordRouteTelemetry(slug, route.to_node);
    return route;
  }
  const route = await request<Route>(
    `/api/venues/${encodeURIComponent(slug)}/route/nearest`,
    {
      method: 'POST',
      body: JSON.stringify({
        from_node: fromNode,
        target_kind: targetKind,
        profile,
        avoid_crowds: Boolean(options?.avoidCrowds),
        heading_deg: options?.headingDeg ?? null,
      }),
    },
    false,
    7000,
  );
  void vaultRecordRouteTelemetry(slug, route.to_node);
  return route;
}

export async function computeMultiStopRoute(
  slug: string,
  stops: string[],
  profile: RouteProfile = 'walk',
  options?: { optimize?: boolean; avoidCrowds?: boolean; headingDeg?: number | null },
): Promise<Route> {
  const cachedGraph = await resolveOfflineGraph(slug);
  if (cachedGraph) {
    const route = computeOfflineMultiStopRoute(cachedGraph, stops, profile, {
      optimize: options?.optimize,
      avoidCrowds: options?.avoidCrowds,
      headingDeg: options?.headingDeg,
    });
    void vaultRecordRouteTelemetry(slug, route.to_node);
    return route;
  }
  const route = await request<Route>(
    `/api/venues/${encodeURIComponent(slug)}/route/multi`,
    {
      method: 'POST',
      body: JSON.stringify({
        stops,
        profile,
        optimize: Boolean(options?.optimize),
        avoid_crowds: Boolean(options?.avoidCrowds),
        heading_deg: options?.headingDeg ?? null,
      }),
    },
    false,
    7000,
  );
  void vaultRecordRouteTelemetry(slug, route.to_node);
  return route;
}

// ---------------------------------------------------------------------------
// Secure Uploader Auth & User Profile Vault API (PBKDF2-SHA256 + Backend Sync)
// ---------------------------------------------------------------------------

export async function adminLogin(
  email: string,
  password: string,
): Promise<AuthResponse> {
  const cleanEmail = email.trim().toLowerCase();
  // 1. Primary: Real Supabase Auth (global JWT enforced by Postgres RLS)
  if (getSupabaseConfig()) {
    try {
      const sbRes = await supabaseSignIn(cleanEmail, password);
      if (sbRes.session) {
        const user: AdminUser = {
          email: sbRes.session.user.email,
          name: sbRes.session.user.name || cleanEmail.split('@')[0],
          role: 'admin',
        };
        setAdminSession(sbRes.session.access_token, user);
        return { token: sbRes.session.access_token, user };
      }
    } catch {
      // Fall through to backend/local vault if offline
    }
  }

  if (hasConfiguredBackendServer() && !isRelayBackendDown()) {
    try {
      const data = await request<AuthResponse>(
        '/api/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({ email: cleanEmail, password }),
        },
        false,
        4500,
      );
      setAdminSession(data.token, data.user);
      return data;
    } catch (err) {
      if (!isOfflineFallbackError(err)) {
        throw err;
      }
    }
  }
  let data: AuthResponse;
  try {
    data = await vaultLoginUser(email, password);
  } catch (err) {
    throw new ApiError(
      err instanceof Error ? err.message : 'Invalid email or password.',
      401,
    );
  }
  setAdminSession(data.token, data.user);
  return data;
}

export async function registerUploader(payload: {
  name: string;
  email: string;
  password: string;
  organization?: string;
  bio?: string;
}): Promise<AuthResponse> {
  // 1. Primary: Real Supabase Auth (creates verified global owner account)
  if (getSupabaseConfig()) {
    try {
      const sbRes = await supabaseSignUp({
        email: payload.email,
        password: payload.password,
        name: payload.name,
        organization: payload.organization,
      });
      if (sbRes.session) {
        const user: AdminUser = {
          email: sbRes.session.user.email,
          name: payload.name || sbRes.session.user.email.split('@')[0],
          role: 'admin',
          organization: payload.organization,
          bio: payload.bio,
        };
        setAdminSession(sbRes.session.access_token, user);
        return { token: sbRes.session.access_token, user };
      }
      // If email confirmation is still enabled on the Supabase project, fall through
      // so the user is signed in immediately without waiting for Gmail verification.
    } catch (err) {
      if (err instanceof ApiError) throw err;
      // Fall through to local vault if offline
    }
  }

  if (hasConfiguredBackendServer() && !isRelayBackendDown()) {
    try {
      const data = await request<AuthResponse>(
        '/api/auth/register',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
        false,
        4500,
      );
      setAdminSession(data.token, data.user);
      return data;
    } catch (err) {
      if (!isOfflineFallbackError(err)) {
        throw err;
      }
    }
  }
  let data: AuthResponse;
  try {
    data = await vaultRegisterUser(payload);
  } catch (err) {
    throw new ApiError(
      err instanceof Error ? err.message : 'Could not create uploader account.',
      400,
    );
  }
  setAdminSession(data.token, data.user);
  return data;
}

export async function getMyProfile(): Promise<UploaderProfileResponse> {
  const { user, avgQuality } = await vaultGetUserProfile(getAdminUser());
  // Strictly return ONLY venues built/owned by THIS signed-in account!
  const venues = await vaultGetAdminVenues(user.email);
  const totalPhotos = venues.reduce((a, v) => a + v.stats.photos, 0);
  const totalPlaces = venues.reduce((a, v) => a + v.stats.places, 0);
  return {
    user,
    stats: {
      venues_created: venues.length,
      nodes_mapped: totalPlaces,
      photos_uploaded: totalPhotos,
      avg_photo_quality: avgQuality,
    },
    venues,
  };
}

export async function updateMyProfile(payload: {
  name?: string;
  organization?: string;
  bio?: string;
  avatar_color?: string;
}): Promise<{ user: AdminUser }> {
  const cur = getAdminUser() ?? {
    name: 'Admin',
    email: 'admin@navigator.local',
    role: 'admin',
  };
  const updated = await vaultUpdateUserProfile(cur.email, payload);
  const tok = getAdminToken() || `local-vault-token-${Date.now()}`;
  setAdminSession(tok, updated);
  return { user: updated };
}

export async function changeAdminPassword(
  currentPassword: string,
  newPassword: string,
): Promise<AuthResponse> {
  const cur = getAdminUser();
  if (!cur?.email) {
    throw new ApiError('Your session expired. Please sign in again.', 401);
  }
  try {
    const data = await vaultChangePassword(cur.email, currentPassword, newPassword);
    setAdminSession(data.token, data.user);
    return data;
  } catch (err) {
    throw new ApiError(
      err instanceof Error ? err.message : 'Password update failed.',
      400,
    );
  }
}

export async function revokeOtherSessions(): Promise<AuthResponse> {
  const cur = getAdminUser();
  if (!cur?.email) {
    throw new ApiError('Your session expired. Please sign in again.', 401);
  }
  const data = await vaultRevokeSessions(cur.email);
  setAdminSession(data.token, data.user);
  return data;
}

// ---------------------------------------------------------------------------
// Tenant-Isolated Venue & Visual Map Builder API (Zero-Server On-Device Vault)
// ---------------------------------------------------------------------------

export async function getAdminVenues(): Promise<VenueSummary[]> {
  return vaultGetAdminVenues(getAdminUser()?.email ?? null);
}

export async function createAdminVenue(payload: CreateVenuePayload): Promise<VenueSummary> {
  return vaultCreateVenue(payload);
}

export async function updateAdminVenue(
  slug: string,
  payload: Partial<CreateVenuePayload> & {
    entrance_node_id?: string | null;
    emergency_node_id?: string | null;
  },
): Promise<VenueSummary> {
  return vaultUpdateVenue(slug, payload);
}

export async function uploadAdminVenueCover(
  slug: string,
  file: File,
): Promise<VenueSummary> {
  return vaultUploadVenueCover(slug, file);
}

export async function deleteAdminVenue(slug: string): Promise<{ ok: boolean }> {
  clearDeviceVenueCache(slug);
  return vaultDeleteVenue(slug);
}

export async function cleanAdminVenueData(
  slug: string,
  resetGraph = true,
): Promise<{
  ok: boolean;
  photos_deleted: number;
  nodes_deleted: number;
  edges_deleted: number;
}> {
  clearDeviceVenueCache(slug);
  return vaultCleanVenueData(slug, resetGraph);
}

export async function createAdminBuilding(
  slug: string,
  payload: {
    name: string;
    x?: number;
    y?: number;
    w?: number;
    d?: number;
    initial_level?: number;
    initial_floor_name?: string;
  },
): Promise<Building> {
  return vaultCreateBuilding(slug, payload);
}

export async function updateAdminBuilding(
  buildingId: string,
  payload: { name?: string; x?: number; y?: number; w?: number; d?: number },
): Promise<{ ok: boolean }> {
  return vaultUpdateBuilding(buildingId, payload);
}

export async function createAdminFloor(
  slug: string,
  payload: { building_id: string; level: number; name?: string },
): Promise<Floor> {
  return vaultCreateFloor(slug, payload);
}

export async function uploadFloorBlueprint(
  floorId: string,
  file: File,
): Promise<{ ok: boolean; blueprint_url: string; width: number; height: number }> {
  return vaultUploadBlueprint(floorId, file);
}

export function updateFloorBlueprintTransform(
  floorId: string,
  patch: Partial<BlueprintTransform>,
): Promise<{ ok: boolean; transform: BlueprintTransform }> {
  return vaultUpdateBlueprintTransform(floorId, patch);
}

export function removeFloorBlueprint(floorId: string): Promise<{ ok: boolean }> {
  return vaultRemoveBlueprint(floorId);
}

export function createAdminNode(
  slug: string,
  payload: CreateNodePayload,
): Promise<GNode> {
  return vaultCreateNode(slug, payload);
}

export function updateAdminNode(
  nodeId: string,
  payload: UpdateNodePayload,
): Promise<{ ok: boolean; x: number; y: number }> {
  return vaultUpdateNode(nodeId, payload);
}

export function deleteAdminNode(nodeId: string): Promise<{ ok: boolean }> {
  return vaultDeleteNode(nodeId);
}

export function createAdminEdge(
  slug: string,
  payload: CreateEdgePayload,
): Promise<GEdge> {
  return vaultCreateEdge(slug, payload);
}

export function deleteAdminEdge(edgeId: string): Promise<{ ok: boolean }> {
  return vaultDeleteEdge(edgeId);
}

export function updateAdminEdge(
  edgeId: string,
  payload: UpdateEdgePayload,
): Promise<{ ok: boolean }> {
  return vaultUpdateEdge(edgeId, payload);
}

export function updateAdminEdgeDistance(
  edgeId: string,
  distanceMeters: number,
): Promise<{ ok: boolean; distance: number }> {
  return vaultUpdateEdgeDistance(edgeId, distanceMeters);
}

export function calibrateAdminVenueScale(
  slug: string,
  scaleMultiplier: number,
  floorLevel: number | 'all' = 'all',
): Promise<{ ok: boolean; updatedEdges: number; scaleMultiplier: number }> {
  return vaultCalibrateVenueScale(slug, scaleMultiplier, floorLevel);
}

export function rotateAdminPhoto90(photoId: string): Promise<{ ok: boolean; url: string }> {
  return vaultRotatePhoto90(photoId);
}

export function promoteAdminPhotoCover(
  slug: string,
  photoId: string,
  alsoSetVenueCover = false,
): Promise<{ ok: boolean }> {
  return vaultPromotePhotoCover(slug, photoId, alsoSetVenueCover);
}

export function bulkCreateRoomsFromPhotos(
  slug: string,
  files: File[],
  buildingId: string,
  floorId: string,
  onProgress?: (pct: number, stage: string) => void,
): Promise<{ roomsCreated: number; photosSaved: number; errors: string[] }> {
  return vaultBulkCreateRoomsFromPhotos(slug, files, buildingId, floorId, onProgress);
}

export function exportVenuePackage(slug: string): Promise<void> {
  return exportPortableVenuePackage(slug);
}

export function importVenuePackage(file: File): Promise<VenueSummary> {
  return importPortableVenuePackage(file);
}

// ---------------------------------------------------------------------------
// Analytics, Dataset, Staff & Closures API (On-Device Zero-Struggle Vault)
// ---------------------------------------------------------------------------

export function getAdminOverview(slug: string): Promise<AdminOverview> {
  return vaultGetAdminOverview(slug);
}

export function getAdminDataset(slug: string): Promise<DatasetResponse> {
  return vaultGetAdminDataset(slug);
}

export async function uploadAdminPhotos(
  slug: string,
  nodeId: string,
  files: File[],
  headingDeg?: number | null,
  _exactNode = true,
  onProgress?: (pct: number, stage: string) => void,
): Promise<UploadPhotosResponse> {
  return vaultUploadPhotosToNode(
    slug,
    nodeId,
    files,
    compressImageForUpload,
    headingDeg,
    onProgress,
  );
}

export async function autoMapAdminDataset(
  slug: string,
  options: {
    mode: 'route' | 'ocr';
    fromNodeId?: string;
    toNodeId?: string;
    levelFilter?: number | null;
    fallbackNodeId?: string | null;
    files: File[];
    onProgressStage?: (stageText: string) => void;
  },
): Promise<AutoMapDatasetResponse> {
  return vaultAutoMapPhotos(slug, options, compressImageForUpload);
}

export function updateAdminPhoto(
  photoId: string,
  update: number | null | { heading_deg?: number | null; node_id?: string; ocr_text?: string },
): Promise<{ ok: boolean; heading_deg: number | null; node_id?: string; ocr_text?: string }> {
  const body =
    typeof update === 'object' && update !== null
      ? update
      : { heading_deg: update };
  return vaultUpdatePhoto(photoId, body);
}

export function deleteAdminPhoto(photoId: string): Promise<{ ok: boolean }> {
  return vaultDeletePhoto(photoId);
}

export function rebuildAdminIndex(slug: string): Promise<IndexReport> {
  return vaultGetIndexReport(slug);
}

export function getAdminIndexReport(slug: string): Promise<IndexReport | null> {
  return vaultGetIndexReport(slug);
}

export async function createAdminPerson(
  slug: string,
  payload: CreatePersonPayload,
): Promise<Person> {
  return vaultCreatePerson(slug, payload);
}

export async function updateAdminPerson(
  personId: string,
  payload: UpdatePersonPayload,
): Promise<Person> {
  return vaultUpdatePerson(personId, payload);
}

export async function getAdminClosures(slug: string): Promise<Closure[]> {
  return vaultGetClosures(slug);
}

export async function createAdminClosure(
  slug: string,
  edgeId: string,
  reason: string,
): Promise<Closure> {
  return vaultCreateClosure(slug, edgeId, reason);
}

export async function deleteAdminClosure(closureId: string): Promise<{ ok: boolean }> {
  return vaultDeleteClosure(closureId);
}

export async function getFloorWalkVideo(
  slug: string,
  level: number,
  options?: { strictLevel?: boolean },
): Promise<{
  videoUrl: string;
  reverseVideoUrl?: string;
  reverseDurationSec?: number;
  motionCurve?: number[];
  durationSec: number;
  level: number;
  stops: { nodeId: string; name: string; timeSec: number }[];
} | null> {
  return vaultGetFloorWalkVideo(slug, level, options);
}

export async function saveFloorWalkVideo(
  slug: string,
  floorId: string,
  level: number,
  file: File,
  durationSec = 15,
  options?: { isReverse?: boolean },
): Promise<{
  videoUrl: string;
  reverseVideoUrl?: string;
  reverseDurationSec?: number;
  motionCurve?: number[];
  durationSec: number;
  level: number;
  stops: { nodeId: string; name: string; timeSec: number }[];
}> {
  await vaultSaveFloorWalkVideo(slug, floorId, level, file, durationSec, [], options);
  const loaded = await vaultGetFloorWalkVideo(slug, level);
  return (
    loaded ?? {
      videoUrl: URL.createObjectURL(file),
      durationSec,
      level,
      stops: [],
    }
  );
}

export async function updateFloorWalkVideoStops(
  slug: string,
  level: number,
  stops: { nodeId: string; name: string; timeSec: number }[],
): Promise<{
  videoUrl: string;
  reverseVideoUrl?: string;
  reverseDurationSec?: number;
  motionCurve?: number[];
  durationSec: number;
  level: number;
  stops: { nodeId: string; name: string; timeSec: number }[];
} | null> {
  await vaultUpdateFloorWalkVideoStops(slug, level, stops);
  return vaultGetFloorWalkVideo(slug, level);
}

export async function saveBuildingOfflinePack(
  slug: string,
  onProgress?: (pct: number) => void,
): Promise<{ cachedAssets: number; cachedVideos: number }> {
  return vaultSaveBuildingOfflineWithVideos(slug, onProgress);
}

export async function autoConnectAdminGraph(
  slug: string,
  options?: { retraceFromBlueprint?: boolean; cleanGhostRooms?: boolean },
): Promise<{
  ok: boolean;
  edges_created: number;
  ghosts_removed?: number;
  total_nodes: number;
  total_edges: number;
}> {
  return vaultAutoConnectGraph(slug, options);
}
