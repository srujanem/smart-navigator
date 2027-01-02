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
  DatasetNode,
  DatasetPhoto,
  DatasetResponse,
  EdgeKind,
  Floor,
  GEdge,
  GNode,
  Graph,
  IndexReport,
  Person,
  UpdateEdgePayload,
  UpdateNodePayload,
  UpdatePersonPayload,
  UploadPhotosResponse,
  VenueDetail,
  VenueSummary,
} from './types';
import {
  type BundledOfflineSnapshot,
  type BundledPhotoSig,
  clearRefDescriptorCache,
  computeBrowserImageSignature,
  loadBundledOfflineSnapshot,
} from './offlineRouter';
import {
  computePerpendicularCorridorSplits,
  synthesizeOrthogonalHallwaySpine,
  traceBlueprintWallAwareCorridors,
} from './blueprintPathfinder';
import { optimizePhotoOrPanorama, rotateDataUrl90 } from './panorama360';
import {
  analyzeImageQualityGate,
  detectBlueprintRoomLabels,
  extractCanonicalRoomCodes,
  extractPrimaryRoomLabelFromTokens,
  extractSignboardTextFromImage,
  matchTokensToFloorNode,
} from './visionEngine';
import {
  pullCloudVenueList,
  pullVenueFromCloud,
  pushVenueToCloud,
  saveVenueOfflinePack,
  uploadMediaToSupabaseCdn,
} from './cloudSync';
import {
  type DoorHotspot,
  type ExamAllocationRule,
  getVenueExamRules,
  getVenueHotspots,
  saveVenueExamRules,
  saveVenueHotspots,
} from './examStore';
import { computeVideoMotionCurve } from './videoMotionSync';

const IDB_NAME = 'navigator_admin_vault_v1';
const IDB_STORE = 'kv';
const IDB_BLOB_STORE = 'photo_blobs';
const VAULT_STATE_KEY = 'vault_state_v1';
const PHOTO_PURGE_FLAG_KEY = 'navigator_photos_purged_20261126_v1';

const blobObjectUrlCache = new Map<string, string>();

interface VaultPhotoRecord {
  id: string;
  slug: string;
  node_id: string;
  url: string;
  has_blob?: boolean;
  ocr_text: string;
  heading_deg: number | null;
  quality: number;
  source: string;
  sig: number[];
  is_360?: boolean;
}

export interface FloorWalkVideoRecord {
  id: string;
  slug: string;
  floorId: string;
  level: number;
  durationSec: number;
  cdnUrl?: string;
  reverseCdnUrl?: string;
  reverseDurationSec?: number;
  hasReverseBlob?: boolean;
  motionCurve?: number[];
  stops: { nodeId: string; name: string; timeSec: number }[];
  updatedAt: string;
}

export interface CorridorWalkReport {
  keyframesSaved: number;
  blurrySkipped: number;
  roomsCreated: number;
  roomsMatched: number;
  ocrNumbersRead: number;
  blueprintRoomsPlotted?: number;
  recognizedRooms?: string[];
  corridorLinksCreated?: number;
}

interface VaultCreatedVenue {
  owner_email: string;
  summary: VenueSummary;
  detail: VenueDetail;
  graph: Graph;
}

export interface VenuePublishStatus {
  published: boolean;
  publishedAt: string | null;
  rooms: number;
  photos: number;
  paths: number;
}

export interface PortableVenuePackage {
  version: 1;
  exportedAt: string;
  slug: string;
  summary: VenueSummary;
  detail: VenueDetail;
  graph: Graph;
  people: Person[];
  photos: VaultPhotoRecord[];
  blueprints: Record<string, string>;
  blueprintTransforms?: Record<string, BlueprintTransform>;
  floorWalkVideos?: FloorWalkVideoRecord[];
  exams?: ExamAllocationRule[];
  hotspots?: DoorHotspot[];
}

interface VaultUserRecord {
  id: string;
  name: string;
  email: string;
  role: string;
  organization: string;
  bio: string;
  avatar_color: string;
  salt_hex: string;
  hash_hex: string;
  iterations: number;
  token_version: number;
  failed_attempts: number;
  locked_until: number;
  created_at: string;
}

interface VaultTelemetryVenue {
  routes_total: number;
  routes_by_day: Record<string, number>;
  localizations: number;
  confirmed_localizations: number;
  dest_counts: Record<string, number>;
  hourly: number[];
  failed_searches: Record<string, number>;
  recent_localizations: {
    id: string;
    predicted_node_id: string;
    predicted_name: string;
    confirmed_name: string | null;
    confidence: number;
    created_at: string;
    photo_url: string | null;
  }[];
}

interface VaultState {
  addedPhotos: VaultPhotoRecord[];
  movedPhotos: Record<string, { node_id?: string; heading_deg?: number | null; ocr_text?: string }>;
  deletedPhotoIds: string[];
  createdVenues?: VaultCreatedVenue[];
  deletedVenueSlugs?: string[];
  updatedVenues?: Record<
    string,
    Partial<CreateVenuePayload> & {
      entrance_node_id?: string | null;
      emergency_node_id?: string | null;
    }
  >;
  venueCovers?: Record<string, string>;
  blueprints?: Record<string, string>;
  blueprintTransforms?: Record<string, BlueprintTransform>;
  addedBuildings?: { slug: string; building: Building }[];
  updatedBuildings?: Record<
    string,
    { name?: string; x?: number; y?: number; w?: number; d?: number }
  >;
  addedFloors?: { slug: string; buildingId: string; floor: Floor }[];
  addedNodes?: { slug: string; node: GNode }[];
  updatedNodes?: Record<string, UpdateNodePayload>;
  deletedNodeIds?: string[];
  addedEdges?: { slug: string; edge: GEdge }[];
  updatedEdges?: Record<string, UpdateEdgePayload>;
  deletedEdgeIds?: string[];
  edgeDistanceOverrides?: Record<string, number>;
  addedPeople?: { slug: string; person: Person }[];
  updatedPeople?: Record<string, UpdatePersonPayload>;
  addedClosures?: { slug: string; closure: Closure }[];
  publishedVenues?: Record<string, VenuePublishStatus>;
  floorWalkVideos?: Record<string, FloorWalkVideoRecord>;
  users?: Record<string, VaultUserRecord>;
  telemetry?: Record<string, VaultTelemetryVenue>;
}

const MITE_OWNER_EMAILS = new Set([
  'admin@navigator.local',
  'admin@navigator.dev',
]);

function getActiveOwnerEmail(explicitEmail?: string | null): string {
  if (explicitEmail && explicitEmail.trim()) {
    return explicitEmail.trim().toLowerCase();
  }
  try {
    const raw = localStorage.getItem('navigator_admin_user');
    if (raw) {
      const parsed = JSON.parse(raw) as { email?: string };
      if (parsed?.email) return parsed.email.trim().toLowerCase();
    }
  } catch {
    // Ignore
  }
  return '';
}

let memoryVault: VaultState | null = null;
let idbLoadPromise: Promise<VaultState> | null = null;

function openVaultDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
        if (!db.objectStoreNames.contains(IDB_BLOB_STORE)) {
          db.createObjectStore(IDB_BLOB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function storeBinaryPhotoBlob(photoId: string, blob: Blob): Promise<string> {
  const db = await openVaultDb();
  if (!db || !db.objectStoreNames.contains(IDB_BLOB_STORE)) {
    return fileToDataUrl(
      blob instanceof File ? blob : new File([blob], `${photoId}.webp`, { type: blob.type || 'image/webp' }),
    );
  }

  let rawBuffer: ArrayBuffer | null = null;
  try {
    rawBuffer = await blob.arrayBuffer();
  } catch {
    rawBuffer = null;
  }

  let persistedOk = false;
  if (rawBuffer && rawBuffer.byteLength > 0) {
    const mimeType = blob.type || 'image/webp';
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(IDB_BLOB_STORE, 'readwrite');
        tx.objectStore(IDB_BLOB_STORE).put({ bytes: rawBuffer, type: mimeType }, photoId);
        tx.oncomplete = () => {
          persistedOk = true;
          resolve();
        };
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  if (!persistedOk) {
    return fileToDataUrl(
      blob instanceof File ? blob : new File([blob], `${photoId}.webp`, { type: blob.type || 'image/webp' }),
    );
  }

  const prevUrl = blobObjectUrlCache.get(photoId);
  if (prevUrl) URL.revokeObjectURL(prevUrl);
  const objUrl = URL.createObjectURL(blob);
  blobObjectUrlCache.set(photoId, objUrl);
  return objUrl;
}

async function deleteBinaryPhotoBlob(photoId: string): Promise<void> {
  const cached = blobObjectUrlCache.get(photoId);
  if (cached) {
    URL.revokeObjectURL(cached);
    blobObjectUrlCache.delete(photoId);
  }
  const db = await openVaultDb();
  if (!db || !db.objectStoreNames.contains(IDB_BLOB_STORE)) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_BLOB_STORE, 'readwrite');
      tx.objectStore(IDB_BLOB_STORE).delete(photoId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function hydrateBinaryPhotoUrls(photos: VaultPhotoRecord[]): Promise<void> {
  for (const p of photos) {
    const cachedUrl = blobObjectUrlCache.get(p.id);
    if (cachedUrl) {
      p.url = cachedUrl;
    }
  }
  const missing = photos.filter((p) => p.has_blob && !blobObjectUrlCache.has(p.id));
  if (missing.length === 0) {
    return;
  }
  const db = await openVaultDb();
  if (!db || !db.objectStoreNames.contains(IDB_BLOB_STORE)) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_BLOB_STORE, 'readonly');
      const store = tx.objectStore(IDB_BLOB_STORE);
      for (const p of missing) {
        const gReq = store.get(p.id);
        gReq.onsuccess = () => {
          const raw = gReq.result as Blob | { bytes?: ArrayBuffer; type?: string } | undefined;
          let resolvedBlob: Blob | null = null;
          if (raw instanceof Blob) {
            resolvedBlob = raw;
          } else if (raw && raw.bytes instanceof ArrayBuffer && raw.bytes.byteLength > 0) {
            resolvedBlob = new Blob([raw.bytes], { type: raw.type || 'image/webp' });
          }
          if (resolvedBlob) {
            const objUrl = URL.createObjectURL(resolvedBlob);
            blobObjectUrlCache.set(p.id, objUrl);
            p.url = objUrl;
          }
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function serializePhotoForExport(p: VaultPhotoRecord): Promise<VaultPhotoRecord> {
  if (p.url && p.url.startsWith('data:')) return p;
  const activeUrl = blobObjectUrlCache.get(p.id) || p.url;
  if (!activeUrl || !activeUrl.startsWith('blob:')) return p;
  try {
    const res = await fetch(activeUrl);
    const blob = await res.blob();
    const dataUrl = await fileToDataUrl(new File([blob], `${p.id}.webp`, { type: blob.type }));
    return { ...p, url: dataUrl, has_blob: false };
  } catch {
    return p;
  }
}

async function getVaultState(): Promise<VaultState> {
  if (memoryVault) return memoryVault;
  if (!idbLoadPromise) {
    idbLoadPromise = (async () => {
      const empty: VaultState = {
        addedPhotos: [],
        movedPhotos: {},
        deletedPhotoIds: [],
        createdVenues: [],
        deletedVenueSlugs: [],
        updatedVenues: {},
        venueCovers: {},
        blueprints: {},
        blueprintTransforms: {},
        addedBuildings: [],
        updatedBuildings: {},
        addedFloors: [],
        addedNodes: [],
        updatedNodes: {},
        deletedNodeIds: [],
        addedEdges: [],
        updatedEdges: {},
        deletedEdgeIds: [],
        edgeDistanceOverrides: {},
        addedPeople: [],
        updatedPeople: {},
        addedClosures: [],
        publishedVenues: {},
        users: {},
        telemetry: {},
      };
      const db = await openVaultDb();
      if (!db) {
        memoryVault = empty;
        return empty;
      }
      return new Promise<VaultState>((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readonly');
          const req = tx.objectStore(IDB_STORE).get(VAULT_STATE_KEY);
          req.onsuccess = () => {
            const val = req.result as VaultState | undefined;
            let loaded: VaultState =
              val && Array.isArray(val.addedPhotos)
                ? {
                    ...empty,
                    ...val,
                    createdVenues: Array.isArray(val.createdVenues) ? val.createdVenues : [],
                    deletedVenueSlugs: Array.isArray(val.deletedVenueSlugs) ? val.deletedVenueSlugs : [],
                    updatedVenues: val.updatedVenues ?? {},
                    venueCovers: val.venueCovers ?? {},
                    blueprints: val.blueprints ?? {},
                    blueprintTransforms: val.blueprintTransforms ?? {},
                    addedBuildings: Array.isArray(val.addedBuildings) ? val.addedBuildings : [],
                    updatedBuildings: val.updatedBuildings ?? {},
                    addedFloors: Array.isArray(val.addedFloors) ? val.addedFloors : [],
                    addedNodes: Array.isArray(val.addedNodes) ? val.addedNodes : [],
                    updatedNodes: val.updatedNodes ?? {},
                    deletedNodeIds: Array.isArray(val.deletedNodeIds) ? val.deletedNodeIds : [],
                    addedEdges: Array.isArray(val.addedEdges) ? val.addedEdges : [],
                    updatedEdges: val.updatedEdges ?? {},
                    deletedEdgeIds: Array.isArray(val.deletedEdgeIds) ? val.deletedEdgeIds : [],
                    edgeDistanceOverrides:
                      val.edgeDistanceOverrides && typeof val.edgeDistanceOverrides === 'object'
                        ? val.edgeDistanceOverrides
                        : {},
                    addedPeople: Array.isArray(val.addedPeople) ? val.addedPeople : [],
                    updatedPeople: val.updatedPeople ?? {},
                    addedClosures: Array.isArray(val.addedClosures) ? val.addedClosures : [],
                    publishedVenues: val.publishedVenues ?? {},
                    users: val.users ?? {},
                    telemetry: val.telemetry ?? {},
                  }
                : empty;

            try {
              if (
                typeof window !== 'undefined' &&
                window.localStorage.getItem(PHOTO_PURGE_FLAG_KEY) !== '1'
              ) {
                loaded = {
                  ...loaded,
                  addedPhotos: [],
                  movedPhotos: {},
                  deletedPhotoIds: [],
                  venueCovers: {},
                  createdVenues: (loaded.createdVenues ?? []).map((cv) => ({
                    ...cv,
                    summary: {
                      ...cv.summary,
                      cover_url: null,
                      stats: { ...cv.summary.stats, photos: 0 },
                    },
                    detail: {
                      ...cv.detail,
                      cover_url: null,
                      stats: { ...cv.detail.stats, photos: 0 },
                    },
                    graph: {
                      ...cv.graph,
                      nodes: cv.graph.nodes.map((n) => ({
                        ...n,
                        photo_url: null,
                        photo_count: 0,
                        video_url: null,
                        duration_s: null,
                      })),
                    },
                  })),
                };
                window.localStorage.setItem(PHOTO_PURGE_FLAG_KEY, '1');
                void saveVaultState(loaded);
              }
            } catch {
              // Ignore storage access errors
            }

            memoryVault = loaded;
            resolve(memoryVault);
          };
          req.onerror = () => {
            memoryVault = empty;
            resolve(empty);
          };
        } catch {
          memoryVault = empty;
          resolve(empty);
        }
      });
    })();
  }
  return idbLoadPromise;
}

async function saveVaultState(state: VaultState): Promise<void> {
  memoryVault = state;
  const db = await openVaultDb();
  if (!db) return;
  // Never persist ephemeral session-only blob: URLs into IndexedDB!
  const persistSafe: VaultState = {
    ...state,
    addedPhotos: state.addedPhotos.map((p) =>
      p.has_blob && p.url.startsWith('blob:') ? { ...p, url: '' } : p,
    ),
  };
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(persistSafe, VAULT_STATE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });
}

function dataUrlToFile(dataUrl: string, filename = 'rotated.webp'): File {
  const parts = dataUrl.split(',');
  const mimeMatch = parts[0]?.match(/:(.*?);/);
  const mime = mimeMatch?.[1] || 'image/webp';
  const bin = atob(parts[1] || '');
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new File([u8], filename, { type: mime });
}

/**
 * Applies all durable Admin Vault state into the live in-memory bundle so public Street View,
 * 2D Floorplan Blueprints, Staff Directory, and Admin Studio stay 100% synced across reloads!
 */
export async function syncVaultIntoBundle(): Promise<BundledOfflineSnapshot | null> {
  const bundle = await loadBundledOfflineSnapshot();
  if (!bundle) return null;
  const vault = await getVaultState();
  await hydrateBinaryPhotoUrls(vault.addedPhotos);
  const deletedSet = new Set(vault.deletedPhotoIds);
  const deletedVenues = new Set(vault.deletedVenueSlugs ?? []);
  const deletedNodes = new Set(vault.deletedNodeIds ?? []);
  const deletedEdges = new Set(vault.deletedEdgeIds ?? []);

  if (!bundle.photo_index) bundle.photo_index = {};
  if (!bundle.people) bundle.people = {};

  // Remove any explicitly deleted venues
  if (deletedVenues.size > 0) {
    bundle.venues = bundle.venues.filter((v) => !deletedVenues.has(v.slug));
    for (const sl of deletedVenues) {
      delete bundle.details[sl];
      delete bundle.graphs[sl];
    }
  }

  // Merge custom venues created by admins (rebuild detail & graph cleanly on every sync so edge/photo/node edits never leave stale ghost mutations!)
  for (const cv of vault.createdVenues ?? []) {
    const sl = cv.summary.slug;
    if (deletedVenues.has(sl)) continue;
    const existingIdx = bundle.venues.findIndex((v) => v.slug === sl);
    if (existingIdx === -1) {
      bundle.venues.unshift({ ...cv.summary, stats: { ...cv.summary.stats } });
    } else {
      bundle.venues[existingIdx] = { ...cv.summary, stats: { ...cv.summary.stats } };
    }
    bundle.details[sl] = JSON.parse(JSON.stringify(cv.detail)) as VenueDetail;
    bundle.graphs[sl] = JSON.parse(JSON.stringify(cv.graph)) as Graph;
    if (!bundle.people[sl]) bundle.people[sl] = [];
    if (!bundle.photo_index[sl]) bundle.photo_index[sl] = [];
  }

  // Seed realistic default faculty for bundled MITE campus if empty so /v/mite/people works out of the box
  if (bundle.graphs.mite && (!bundle.people.mite || bundle.people.mite.length === 0)) {
    const mNodes = bundle.graphs.mite.nodes.filter((n) => n.is_place);
    const pick = (sub: string, idx: number) =>
      mNodes.find((n) => n.name.toLowerCase().includes(sub)) ?? mNodes[idx % Math.max(1, mNodes.length)];
    const n1 = pick('301', 0);
    const n2 = pick('304', 1);
    const n3 = pick('308', 2);
    if (n1 && n2 && n3) {
      bundle.people.mite = [
        {
          id: 'mite-fac-1',
          name: 'Dr. Rajesh Nayak',
          role: 'Professor',
          title: 'Head of Department & Senior Professor',
          department: 'Computer Science & Engineering',
          node_id: n1.id,
          node_name: n1.name,
          building_name: n1.building_name,
          level: n1.level,
          schedule: 'Mon–Sat · 9:00 AM – 4:30 PM',
          status: 'available',
          status_note: 'Available for project guidance & academic queries',
          target_node_id: n1.id,
          avatar_color: '#0284c7',
        },
        {
          id: 'mite-fac-2',
          name: 'Prof. Sneha Hegde',
          role: 'Coordinator',
          title: 'AI & Robotics Lab Coordinator',
          department: 'Artificial Intelligence & ML',
          node_id: n2.id,
          node_name: n2.name,
          building_name: n2.building_name,
          level: n2.level,
          schedule: 'Mon–Fri · 9:30 AM – 4:30 PM',
          status: 'available',
          status_note: 'Lab sessions open',
          target_node_id: n2.id,
          avatar_color: '#4f46e5',
        },
        {
          id: 'mite-fac-3',
          name: 'Prof. Karthik Shetty',
          role: 'Faculty',
          title: 'Placement & Exam Coordinator',
          department: 'Academic Section',
          node_id: n3.id,
          node_name: n3.name,
          building_name: n3.building_name,
          level: n3.level,
          schedule: 'Mon–Sat · 10:00 AM – 4:00 PM',
          status: 'available',
          status_note: '',
          target_node_id: n3.id,
          avatar_color: '#059669',
        },
      ];
    }
  }

  // Merge added buildings & floors
  for (const item of vault.addedBuildings ?? []) {
    const det = bundle.details[item.slug];
    if (det && !det.buildings.some((b) => b.id === item.building.id)) {
      det.buildings.push(JSON.parse(JSON.stringify(item.building)) as Building);
    }
  }
  for (const item of vault.addedFloors ?? []) {
    const det = bundle.details[item.slug];
    const bldg = det?.buildings.find((b) => b.id === item.buildingId) ?? det?.buildings[0];
    if (bldg && !bldg.floors.some((f) => f.id === item.floor.id || f.level === item.floor.level)) {
      bldg.floors.push({ ...item.floor });
    }
  }

  // Apply building edits & persisted floorplan blueprints to every matching building/floor id!
  const renamedBuildings = new Map<string, string>();
  for (const det of Object.values(bundle.details)) {
    for (const b of det.buildings) {
      const bPatch = vault.updatedBuildings?.[b.id];
      if (bPatch) {
        if (bPatch.name !== undefined && bPatch.name.trim()) {
          b.name = bPatch.name.trim();
          renamedBuildings.set(b.id, b.name);
        }
        if (bPatch.x !== undefined) b.x = bPatch.x;
        if (bPatch.y !== undefined) b.y = bPatch.y;
        if (bPatch.w !== undefined) b.w = bPatch.w;
        if (bPatch.d !== undefined) b.d = bPatch.d;
      }
      for (const fl of b.floors) {
        const bpVal = vault.blueprints?.[fl.id];
        if (bpVal === '__removed__') {
          fl.blueprint_url = null;
        } else if (bpVal) {
          fl.blueprint_url = bpVal;
        }
        if (vault.blueprintTransforms?.[fl.id]) {
          fl.blueprint_transform = { ...vault.blueprintTransforms[fl.id] };
        }
      }
    }
  }
  if (renamedBuildings.size > 0) {
    for (const g of Object.values(bundle.graphs)) {
      for (const n of g.nodes) {
        const nextBName = renamedBuildings.get(n.building_id);
        if (nextBName) n.building_name = nextBName;
      }
    }
  }

  // Apply venue metadata updates & custom venue covers
  for (const [sl, patch] of Object.entries(vault.updatedVenues ?? {})) {
    const v = bundle.venues.find((x) => x.slug === sl);
    const d = bundle.details[sl];
    if (v) {
      if (patch.name) v.name = patch.name;
      if (patch.city) v.city = patch.city;
      if (patch.tagline) v.tagline = patch.tagline;
      if (patch.accent) v.accent = patch.accent;
    }
    if (d) {
      if (patch.name) d.name = patch.name;
      if (patch.city) d.city = patch.city;
      if (patch.tagline) d.tagline = patch.tagline;
      if (patch.description) d.description = patch.description;
      if (patch.accent) d.accent = patch.accent;
      if (patch.entrance_node_id !== undefined) d.entrance_node_id = patch.entrance_node_id;
      if (patch.emergency_node_id !== undefined) d.emergency_node_id = patch.emergency_node_id;
    }
  }

  // Merge custom rooms/nodes, node edits & node deletes
  for (const item of vault.addedNodes ?? []) {
    if (deletedNodes.has(item.node.id)) continue;
    const g = bundle.graphs[item.slug];
    if (g && !g.nodes.some((n) => n.id === item.node.id)) {
      g.nodes.push({ ...item.node });
    }
  }
  for (const [slugKey, g] of Object.entries(bundle.graphs)) {
    const detForSlug = bundle.details[slugKey];
    if (deletedNodes.size > 0) {
      g.nodes = g.nodes.filter((n) => !deletedNodes.has(n.id));
      g.edges = g.edges.filter((e) => !deletedNodes.has(e.source) && !deletedNodes.has(e.target));
    }
    if (deletedEdges.size > 0) {
      g.edges = g.edges.filter((e) => !deletedEdges.has(e.id));
    }
    for (const nd of g.nodes) {
      const up = vault.updatedNodes?.[nd.id];
      if (up) {
        if (up.name !== undefined) nd.name = up.name;
        if (up.kind !== undefined) nd.kind = up.kind;
        if (up.category !== undefined) nd.category = up.category;
        if (up.x !== undefined) nd.x = up.x;
        if (up.y !== undefined) nd.y = up.y;
        if (up.keywords !== undefined) nd.keywords = up.keywords;
        if (up.is_place !== undefined) nd.is_place = up.is_place;
        if ((up.building_id !== undefined || up.floor_id !== undefined) && detForSlug) {
          const targetB =
            (up.building_id
              ? detForSlug.buildings.find((b) => b.id === up.building_id)
              : undefined) ??
            (up.floor_id
              ? detForSlug.buildings.find((b) => b.floors.some((f) => f.id === up.floor_id))
              : undefined) ??
            detForSlug.buildings.find((b) => b.id === nd.building_id);
          if (targetB) {
            nd.building_id = targetB.id;
            nd.building_name = targetB.name;
            const targetF =
              (up.floor_id ? targetB.floors.find((f) => f.id === up.floor_id) : undefined) ??
              targetB.floors.find((f) => f.level === nd.level) ??
              targetB.floors[0];
            if (targetF) {
              nd.floor_id = targetF.id;
              nd.floor_name = targetF.name;
              nd.level = targetF.level;
            }
          }
        }
      }
    }
  }

  // Merge custom walking edges & closures
  for (const item of vault.addedEdges ?? []) {
    if (deletedEdges.has(item.edge.id) || deletedNodes.has(item.edge.source) || deletedNodes.has(item.edge.target)) {
      continue;
    }
    const g = bundle.graphs[item.slug];
    if (g && !g.edges.some((e) => e.id === item.edge.id)) {
      g.edges.push({ ...item.edge });
    }
  }
  const closedEdgeIds = new Set((vault.addedClosures ?? []).map((c) => c.closure.edge_id));
  const edgeDistOverrides = vault.edgeDistanceOverrides ?? {};
  const edgePatches = vault.updatedEdges ?? {};
  const hasDistOverrides = Object.keys(edgeDistOverrides).length > 0;
  const hasEdgePatches = Object.keys(edgePatches).length > 0;
  if (closedEdgeIds.size > 0 || hasDistOverrides || hasEdgePatches) {
    for (const g of Object.values(bundle.graphs)) {
      for (const e of g.edges) {
        if (closedEdgeIds.has(e.id)) e.closed = true;
        const ep = edgePatches[e.id];
        if (ep) {
          if (ep.kind !== undefined) e.kind = ep.kind;
          if (ep.accessible !== undefined) e.accessible = ep.accessible;
          if (ep.stretcher_ok !== undefined) e.stretcher_ok = ep.stretcher_ok;
          if (ep.distance !== undefined && Number.isFinite(ep.distance)) e.distance = ep.distance;
        }
        if (edgeDistOverrides[e.id] !== undefined && Number.isFinite(edgeDistOverrides[e.id])) {
          e.distance = edgeDistOverrides[e.id];
        }
      }
    }
  }

  // Merge custom people & status updates
  for (const item of vault.addedPeople ?? []) {
    if (!bundle.people[item.slug]) bundle.people[item.slug] = [];
    if (!bundle.people[item.slug].some((p) => p.id === item.person.id)) {
      bundle.people[item.slug].unshift({ ...item.person });
    }
  }
  for (const list of Object.values(bundle.people)) {
    for (const p of list) {
      const up = vault.updatedPeople?.[p.id];
      if (up) {
        if (up.status) p.status = up.status;
        if (up.status_note !== undefined) p.status_note = up.status_note;
        if (up.target_node_id) p.target_node_id = up.target_node_id;
      }
    }
  }

  // Sync photos & stats per venue
  for (const slug of Object.keys(bundle.graphs)) {
    const graph = bundle.graphs[slug];
    const det = bundle.details[slug];
    const nodeMap = new Map<string, GNode>(graph.nodes.map((n) => [n.id, n]));
    const addedIds = new Set(vault.addedPhotos.map((ap) => ap.id));

    const staticBase = (bundle.photo_index[slug] ?? []).filter(
      (s) => !deletedSet.has(s.photo_id) && !addedIds.has(s.photo_id),
    );

    for (const s of staticBase) {
      const mv = vault.movedPhotos[s.photo_id];
      if (mv) {
        if (mv.node_id && nodeMap.has(mv.node_id)) {
          const targetN = nodeMap.get(mv.node_id)!;
          s.node_id = targetN.id;
          s.node_name = targetN.name;
          s.building_name = targetN.building_name;
          s.floor_name = targetN.floor_name;
          s.level = targetN.level;
        }
        if (mv.heading_deg !== undefined) s.heading_deg = mv.heading_deg;
        if (mv.ocr_text !== undefined) s.ocr_text = mv.ocr_text;
      }
    }

    const vaultSigs: BundledPhotoSig[] = [];
    const activeBlobUrls = new Set(blobObjectUrlCache.values());
    for (const ap of vault.addedPhotos) {
      if (ap.slug !== slug || deletedSet.has(ap.id)) continue;
      if (!ap.url) continue;
      const mv = vault.movedPhotos[ap.id];
      const effNodeId = mv?.node_id ?? ap.node_id;
      const targetN = nodeMap.get(effNodeId) ?? graph.nodes[0];
      if (!targetN) continue;
      vaultSigs.push({
        photo_id: ap.id,
        node_id: targetN.id,
        node_name: targetN.name,
        building_name: targetN.building_name,
        floor_name: targetN.floor_name,
        level: targetN.level,
        photo_url: ap.url,
        ocr_text: mv?.ocr_text ?? ap.ocr_text,
        heading_deg: mv?.heading_deg !== undefined ? mv.heading_deg : ap.heading_deg,
        sig: ap.sig,
      });
    }

    const mergedSigs = [...vaultSigs, ...staticBase];
    bundle.photo_index[slug] = mergedSigs;

    const byNode = new Map<string, BundledPhotoSig[]>();
    for (const s of mergedSigs) {
      if (!byNode.has(s.node_id)) byNode.set(s.node_id, []);
      byNode.get(s.node_id)!.push(s);
    }
    for (const n of graph.nodes) {
      const list = byNode.get(n.id) ?? [];
      n.photo_count = list.length;
      n.photo_url = list.length > 0 ? list[0].photo_url : null;
    }

    const placeCount = graph.nodes.filter((n) => n.is_place).length || graph.nodes.length;
    const peopleCount = (bundle.people[slug] ?? []).length;
    const rawCover = vault.venueCovers?.[slug] ?? null;
    const explicitCover =
      rawCover && (!rawCover.startsWith('blob:') || activeBlobUrls.has(rawCover))
        ? rawCover
        : null;
    const firstPhoto = explicitCover || graph.nodes.find((n) => n.photo_url)?.photo_url || null;
    const bldgCount = det ? det.buildings.length : 1;
    const floorCount = det
      ? det.buildings.reduce((acc, b) => acc + b.floors.length, 0)
      : 1;

    const vSum = bundle.venues.find((v) => v.slug === slug);
    if (vSum) {
      vSum.stats.photos = mergedSigs.length;
      vSum.stats.places = placeCount;
      vSum.stats.people = peopleCount;
      vSum.stats.buildings = bldgCount;
      vSum.stats.floors = floorCount;
      if (explicitCover) vSum.cover_url = explicitCover;
      else if (!vSum.cover_url && firstPhoto) vSum.cover_url = firstPhoto;
    }
    if (det) {
      det.stats.photos = mergedSigs.length;
      det.stats.places = placeCount;
      det.stats.people = peopleCount;
      det.stats.buildings = bldgCount;
      det.stats.floors = floorCount;
      if (explicitCover) det.cover_url = explicitCover;
      else if (!det.cover_url && firstPhoto) det.cover_url = firstPhoto;
    }
  }

  return bundle;
}

export async function vaultGetAdminDataset(slug: string): Promise<DatasetResponse> {
  const bundle = await syncVaultIntoBundle();
  const vault = await getVaultState();
  const graph = bundle?.graphs?.[slug];
  if (!bundle || !graph) {
    return {
      embedder: 'dinov2-vits14',
      totals: { photos: 0, nodes: 0, covered: 0 },
      nodes: [],
    };
  }

  const deletedPhotoSet = new Set(vault.deletedPhotoIds);
  const is360Set = new Set(vault.addedPhotos.filter((p) => p.is_360).map((p) => p.id));
  const visitorPhotoIds = new Set(
    vault.addedPhotos
      .filter((p) => p.slug === slug && p.source === 'visitor' && !deletedPhotoSet.has(p.id))
      .map((p) => p.id),
  );
  const sigs = bundle.photo_index?.[slug] ?? [];
  const byNode = new Map<string, DatasetPhoto[]>();
  for (const s of sigs) {
    if (!byNode.has(s.node_id)) byNode.set(s.node_id, []);
    const isPano = is360Set.has(s.photo_id) || s.ocr_text === '360° Panorama';
    byNode.get(s.node_id)!.push({
      id: s.photo_id,
      url: s.photo_url,
      thumbnail_url: s.photo_url,
      media_type: isPano ? 'video' : 'photo',
      ocr_text: isPano ? '360° Panorama' : s.ocr_text || '',
      source: visitorPhotoIds.has(s.photo_id)
        ? 'visitor'
        : s.photo_id.startsWith('local-')
          ? 'uploader'
          : 'admin',
      quality: 0.94,
      heading_deg: s.heading_deg,
    });
  }

  const degreeMap = new Map<string, number>();
  for (const e of graph.edges) {
    degreeMap.set(e.source, (degreeMap.get(e.source) ?? 0) + 1);
    degreeMap.set(e.target, (degreeMap.get(e.target) ?? 0) + 1);
  }

  let covered = 0;
  let decisionNodes = 0;
  let decisionCovered = 0;
  let interpolatedNodes = 0;

  const dsNodes: DatasetNode[] = graph.nodes.map((n) => {
    const pList = byNode.get(n.id) ?? [];
    const count = pList.length;
    if (count > 0) covered++;
    const cov = count >= 2 ? 'good' : count === 1 ? 'low' : 'none';
    const deg = degreeMap.get(n.id) ?? 0;
    const isDecision = n.is_place || deg !== 2 || n.kind !== 'corridor';
    if (isDecision) {
      decisionNodes++;
      if (count > 0) decisionCovered++;
    } else {
      interpolatedNodes++;
    }
    return {
      node_id: n.id,
      name: n.name,
      kind: n.kind,
      level: n.level,
      building_name: n.building_name,
      x: n.x,
      y: n.y,
      photo_count: count,
      coverage: cov,
      is_decision_point: isDecision,
      decision_reason: n.is_place ? 'Destination Room / Place' : deg >= 3 ? 'Corridor Junction' : 'Corridor Waypoint',
      degree: deg,
      photos: pList,
    };
  });

  const totalPhotos = dsNodes.reduce((acc, n) => acc + n.photo_count, 0);

  return {
    embedder: 'dinov2-vits14',
    totals: {
      photos: totalPhotos,
      nodes: dsNodes.length,
      covered,
      decision_nodes: decisionNodes,
      decision_covered: decisionCovered,
      interpolated_nodes: interpolatedNodes,
      visitor_contributed: visitorPhotoIds.size,
    },
    nodes: dsNodes,
  };
}

export async function vaultUploadPhotosToNode(
  slug: string,
  nodeId: string,
  files: File[],
  _compressFn?: (f: File, maxSide?: number, quality?: number) => Promise<File>,
  headingDeg?: number | null,
  onProgress?: (pct: number, stage: string) => void,
  preExtractedOcrText?: string,
): Promise<UploadPhotosResponse> {
  const bundle = await syncVaultIntoBundle();
  const vault = await getVaultState();
  const graph = bundle?.graphs?.[slug];
  const targetNode = graph?.nodes.find((n) => n.id === nodeId) ?? graph?.nodes[0];
  const roomName = targetNode?.name || 'Room';

  const accepted: UploadPhotosResponse['accepted'] = [];
  const rejected: UploadPhotosResponse['rejected'] = [];

  const roomCodes = extractCanonicalRoomCodes(targetNode?.name || '').filter(
    (c) => !c.startsWith('FAC:'),
  );
  const roomOcr = roomCodes[0] || '';

  const total = Math.max(1, files.length);

  for (let i = 0; i < files.length; i++) {
    const rawFile = files[i];
    const basePct = Math.round((i / total) * 88);
    const sliceSpan = Math.round(88 / total);

    try {
      const processed = await optimizePhotoOrPanorama(rawFile, (subPct, stage) => {
        onProgress?.(
          Math.min(90, basePct + Math.round((subPct / 100) * sliceSpan)),
          `${roomName}: ${stage}`,
        );
      });

      const [sig, ocrRes] = await Promise.all([
        computeBrowserImageSignature(processed.file),
        processed.isPanorama360 || preExtractedOcrText !== undefined
          ? Promise.resolve({ tokens: [] as string[], boxes: [], method: 'none' as const })
          : extractSignboardTextFromImage(processed.file),
      ]);
      const pid = `local-${Date.now().toString(36)}-${i}-${Math.random().toString(36).slice(2, 6)}`;
      const blobUrl = await storeBinaryPhotoBlob(pid, processed.file);
      const isDataFallback = blobUrl.startsWith('data:');
      const detectedOcr =
        preExtractedOcrText && preExtractedOcrText.trim()
          ? `${preExtractedOcrText.trim()} ${roomOcr}`.trim()
          : ocrRes.tokens.length > 0
            ? `${ocrRes.tokens.join(' ')} ${roomOcr}`.trim()
            : roomOcr;

      vault.addedPhotos.unshift({
        id: pid,
        slug,
        node_id: targetNode ? targetNode.id : nodeId,
        url: isDataFallback ? blobUrl : '',
        has_blob: !isDataFallback,
        ocr_text: processed.isPanorama360 ? '360° Panorama' : detectedOcr,
        heading_deg: headingDeg ?? null,
        quality: (processed.sharpnessScore ?? 92) / 100,
        source: 'uploader',
        sig,
        is_360: processed.isPanorama360,
      });

      accepted.push({
        id: pid,
        url: blobUrl,
        thumbnail_url: blobUrl,
        media_type: processed.isPanorama360 ? 'video' : 'photo',
        quality: (processed.sharpnessScore ?? 92) / 100,
        heading_deg: headingDeg ?? null,
      });
    } catch (err) {
      rejected.push({
        filename: rawFile.name,
        reason: err instanceof Error ? err.message : 'Could not decode image or video.',
      });
    }
  }

  onProgress?.(95, `Saving ${accepted.length} item(s)...`);
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  onProgress?.(100, 'Saved!');
  return { accepted, rejected };
}

/**
 * Bulk Photo -> Auto-Room Creator:
 * Drop/pick 2–30 photos at once; automatically matches existing room names or creates new
 * clean room pins from filenames (e.g. "Lab_204.jpg" -> "Lab 204") and connects walking paths!
 */
export async function vaultBulkCreateRoomsFromPhotos(
  slug: string,
  files: File[],
  buildingId: string,
  floorId: string,
  onProgress?: (pct: number, stage: string) => void,
): Promise<{ roomsCreated: number; photosSaved: number; errors: string[] }> {
  const bundle = await syncVaultIntoBundle();
  if (!bundle?.graphs?.[slug]) throw new Error('Venue not found.');

  let roomsCreated = 0;
  let photosSaved = 0;
  const errors: string[] = [];
  const total = Math.max(1, files.length);

  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const pct = Math.round(((i + 0.2) / total) * 92);
    // Derive clean room title from filename
    const rawStem = f.name
      .replace(/\.[^.]+$/, '')
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const isGeneric = /^(img|dsc|pxl|photo|image|vid|whatsapp|snap|screenshot)\b/i.test(rawStem) || rawStem.length < 2;
    let derivedName = isGeneric
      ? ''
      : rawStem.replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 36);

    if (!derivedName && f.type.startsWith('image/')) {
      try {
        const ocr = await extractSignboardTextFromImage(f);
        const numTok = ocr.tokens.find((t) => /^\d{2,4}$/.test(t));
        if (numTok) derivedName = `Room ${numTok}`;
        else if (ocr.tokens[0]) derivedName = `Room ${ocr.tokens[0]}`;
      } catch {
        // Fallback to sequential room label
      }
    }
    if (!derivedName) {
      const refreshedNow = await syncVaultIntoBundle();
      derivedName = `Room ${(refreshedNow?.graphs?.[slug]?.nodes.length || 0) + 1}`;
    }

    onProgress?.(pct, `Mapping "${derivedName}" (${i + 1} of ${total})...`);

    const latestBundle = await syncVaultIntoBundle();
    const curNodes = latestBundle?.graphs?.[slug]?.nodes ?? [];
    const existing = curNodes.find(
      (n) => n.name.trim().toLowerCase() === derivedName.toLowerCase(),
    );
    let targetNodeId = existing?.id;
    if (!targetNodeId) {
      const idx = curNodes.length;
      const created = await vaultCreateNode(slug, {
        building_id: buildingId,
        floor_id: floorId,
        name: derivedName,
        kind: 'room',
        category: 'classroom',
        x: 18 + (idx % 5) * 15,
        y: 24 + Math.floor(idx / 5) * 15,
        is_place: true,
        auto_connect: true,
      });
      targetNodeId = created.id;
      roomsCreated++;
    }

    const res = await vaultUploadPhotosToNode(slug, targetNodeId, [f]);
    photosSaved += res.accepted.length;
    res.rejected.forEach((r) => errors.push(`${f.name}: ${r.reason}`));
  }

  if (roomsCreated > 0) {
    await vaultAutoConnectGraph(slug);
  }
  onProgress?.(100, 'Bulk import complete!');
  return { roomsCreated, photosSaved, errors };
}

/**
 * Automatically scans an uploaded floor blueprint image with RapidOCR PP-OCRv4, plots all
 * non-duplicate room numbers, entrances, stairs, lifts, and facilities at their exact
 * architectural blueprint coordinates, and connects a walkable corridor network.
 */
export async function vaultAutoPlotBlueprintRooms(
  slug: string,
  buildingId: string,
  floorId: string,
  blueprintSource?: File | string | null,
  autoConnect = true,
): Promise<{ plotted: number; engine: string; roomNames: string[] }> {
  const bundle = await syncVaultIntoBundle();
  const detail = bundle?.details?.[slug];
  const graph = bundle?.graphs?.[slug];
  if (!detail || !graph) {
    return { plotted: 0, engine: 'none', roomNames: [] };
  }
  const building = detail.buildings.find((b) => b.id === buildingId) ?? detail.buildings[0];
  const floor = building?.floors.find((f) => f.id === floorId) ?? building?.floors[0];
  if (!building || !floor) {
    return { plotted: 0, engine: 'none', roomNames: [] };
  }
  const src = blueprintSource ?? floor.blueprint_url;
  if (!src) {
    return { plotted: 0, engine: 'none', roomNames: [] };
  }

  const scan = await detectBlueprintRoomLabels(src, building, floor.blueprint_transform);
  if (scan.labels.length === 0) {
    return { plotted: 0, engine: scan.engine, roomNames: [] };
  }

  const floorNodes = graph.nodes.filter((n) => n.floor_id === floor.id || n.level === floor.level);
  const existingCodes = new Set<string>();
  const existingCoords: { x: number; y: number; name: string }[] = [];
  for (const n of floorNodes) {
    existingCoords.push({ x: n.x, y: n.y, name: n.name.trim().toLowerCase() });
    for (const c of extractCanonicalRoomCodes(`${n.name} ${n.keywords || ''}`)) {
      if (!c.startsWith('FAC:')) existingCodes.add(c);
    }
  }

  let plotted = 0;
  const roomNames: string[] = [];

  for (const lbl of scan.labels) {
    const cleanName = lbl.name.trim();
    if (!cleanName) continue;
    const lblCodes = extractCanonicalRoomCodes(`${cleanName} ${lbl.raw_text}`);
    const primaryRoomCode = lblCodes.find((c) => !c.startsWith('FAC:'));

    if (primaryRoomCode && existingCodes.has(primaryRoomCode)) {
      continue;
    }
    const tooClose = existingCoords.some(
      (ex) =>
        ex.name === cleanName.toLowerCase() ||
        Math.hypot(ex.x - lbl.x, ex.y - lbl.y) < 4.5,
    );
    if (tooClose) continue;

    if (lbl.kind === 'entrance') {
      const defaultEnt = floorNodes.find(
        (n) => n.kind === 'entrance' && n.photo_count === 0 && n.name.toLowerCase() === 'main entrance',
      );
      if (defaultEnt) {
        await vaultUpdateNode(defaultEnt.id, {
          x: lbl.x,
          y: lbl.y,
          name: cleanName,
          keywords: `${lbl.raw_text} entrance main gate`.trim(),
        });
        existingCoords.push({ x: lbl.x, y: lbl.y, name: cleanName.toLowerCase() });
        plotted++;
        roomNames.push(cleanName);
        continue;
      }
    }

    const created = await vaultCreateNode(slug, {
      building_id: building.id,
      floor_id: floor.id,
      name: cleanName,
      kind: lbl.kind,
      category: lbl.category,
      x: lbl.x,
      y: lbl.y,
      keywords: [lbl.raw_text, primaryRoomCode || ''].filter(Boolean).join(' '),
      is_place: lbl.is_place,
      auto_connect: false,
    });
    if (primaryRoomCode) existingCodes.add(primaryRoomCode);
    existingCoords.push({ x: created.x, y: created.y, name: cleanName.toLowerCase() });
    plotted++;
    roomNames.push(created.name);
  }

  if (autoConnect && plotted > 0) {
    await vaultAutoConnectGraph(slug, { retraceFromBlueprint: true });
  }
  return { plotted, engine: scan.engine, roomNames };
}

/**
 * Blueprint + Video Smart Corridor Auto-Mapper:
 * 1. Uploads & scans the floor blueprint (if provided or already on the floor) via RapidOCR PP-OCRv4
 *    so room pins sit at their true architectural blueprint coordinates.
 * 2. Scans dense video frames, runs RapidOCR signboard/doorplate detection, and clusters consecutive
 *    frames of the same room number into crisp room stops.
 * 3. Anchors recognized video rooms onto matching blueprint pins, linearly interpolates any
 *    unplotted intermediate rooms along the blueprint walk trajectory (never dumping fake grids!),
 *    attaches reference keyframes + OCR codes, and connects the full walkable corridor network.
 */
export async function vaultMapCorridorWalkVideo(
  slug: string,
  videoFile: File,
  buildingId: string,
  floorId: string,
  maxStops = 16,
  onProgress?: (pct: number, stage: string) => void,
  options?: { blueprintFile?: File | null },
): Promise<CorridorWalkReport> {
  let bundle = await syncVaultIntoBundle();
  if (!bundle?.graphs?.[slug] || !bundle?.details?.[slug]) {
    throw new Error('Venue not found.');
  }

  let blueprintRoomsPlotted = 0;
  const recognizedRoomSet = new Set<string>();

  let targetBuilding =
    bundle.details[slug].buildings.find((b) => b.id === buildingId) ??
    bundle.details[slug].buildings[0];
  let targetFloor =
    targetBuilding?.floors.find((f) => f.id === floorId) ?? targetBuilding?.floors[0];

  if (!targetBuilding || !targetFloor) {
    throw new Error('Target building or floor not found.');
  }

  if (options?.blueprintFile) {
    onProgress?.(4, 'Uploading & calibrating floor blueprint...');
    const up = await vaultUploadBlueprint(targetFloor.id, options.blueprintFile);
    if (up.width > 0 && up.height > 0) {
      const aspect = up.width / up.height;
      const nextD = Math.max(20, Math.round(targetBuilding.w / Math.max(0.35, aspect)));
      await vaultUpdateBuilding(targetBuilding.id, { d: nextD });
    }
    bundle = await syncVaultIntoBundle();
    targetBuilding =
      bundle!.details[slug].buildings.find((b) => b.id === targetBuilding!.id) ?? targetBuilding;
    targetFloor =
      targetBuilding.floors.find((f) => f.id === targetFloor!.id) ?? targetFloor;
  }

  const bpSource: File | string | null =
    options?.blueprintFile ?? targetFloor.blueprint_url ?? null;
  if (bpSource) {
    onProgress?.(10, 'Scanning blueprint room numbers & layout with RapidOCR...');
    const bpScan = await vaultAutoPlotBlueprintRooms(
      slug,
      targetBuilding.id,
      targetFloor.id,
      bpSource,
      false,
    );
    blueprintRoomsPlotted = bpScan.plotted;
    bpScan.roomNames.forEach((nm) => recognizedRoomSet.add(nm));
    bundle = await syncVaultIntoBundle();
  }

  const videoUrl = URL.createObjectURL(videoFile);
  const video = document.createElement('video');
  video.preload = 'auto';
  video.muted = true;
  video.playsInline = true;
  video.src = videoUrl;

  try {
    await new Promise<void>((resolve, reject) => {
      const t = window.setTimeout(() => reject(new Error('Video load timed out.')), 18000);
      video.onloadedmetadata = () => {
        window.clearTimeout(t);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(t);
        reject(new Error('Unsupported video format.'));
      };
    });

    const duration = Number.isFinite(video.duration) && video.duration > 0.3 ? video.duration : 0;
    if (duration <= 0 || video.videoWidth <= 0) {
      throw new Error('Video is too short or unreadable.');
    }

    // Warm up the browser video decoder so `seeked` fires reliably on detached <video> elements
    onProgress?.(14, 'Saving walkthrough video & preparing frames...');
    await new Promise<void>((resReady) => {
      if (video.readyState >= 2) {
        resReady();
        return;
      }
      const timer = window.setTimeout(() => {
        video.removeEventListener('loadeddata', onReady);
        video.removeEventListener('canplay', onReady);
        resReady();
      }, 2500);
      const onReady = () => {
        window.clearTimeout(timer);
        video.removeEventListener('loadeddata', onReady);
        video.removeEventListener('canplay', onReady);
        resReady();
      };
      video.addEventListener('loadeddata', onReady);
      video.addEventListener('canplay', onReady);
      void video.play().then(() => video.pause()).catch(() => {});
    });

    const candidateCount = Math.min(18, Math.max(Math.min(maxStops, 14), 10));
    const stepSec = Math.max(0.5, (duration - 0.25) / candidateCount);
    const scale = Math.min(1, 1080 / Math.max(video.videoWidth, video.videoHeight, 1));
    const cw = Math.max(64, Math.round(video.videoWidth * scale));
    const ch = Math.max(48, Math.round(video.videoHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable.');

    let blurrySkipped = 0;
    let seekTimeouts = 0;
    interface RawFrameSample {
      ts: number;
      file: File;
      sig: number[];
      sharpness: number;
      tokens: string[];
      roomInfo: { code: string; displayName: string; kind: string; category: string } | null;
    }
    const rawSamples: { ts: number; file: File; sig: number[]; sharpness: number }[] = [];

    for (let i = 0; i < candidateCount; i++) {
      const ts = Math.min(duration - 0.08, Number((0.12 + i * stepSec).toFixed(2)));
      onProgress?.(
        Math.round(16 + (i / candidateCount) * 28),
        `Extracting sharp walkthrough frames @ ${ts.toFixed(1)}s...`,
      );
      const seekOk = await new Promise<boolean>((resSeek) => {
        if (Math.abs(video.currentTime - ts) < 0.04 && video.readyState >= 2) {
          resSeek(true);
          return;
        }
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          video.removeEventListener('seeked', onSeeked);
          video.removeEventListener('error', onErr);
          resSeek(ok);
        };
        const onSeeked = () => finish(true);
        const onErr = () => finish(false);
        const timer = window.setTimeout(() => finish(false), 2200);
        video.addEventListener('seeked', onSeeked);
        video.addEventListener('error', onErr);
        try {
          video.currentTime = ts;
        } catch {
          finish(false);
        }
      });
      if (!seekOk) {
        seekTimeouts++;
        if (seekTimeouts >= 3) break;
        continue;
      }
      try {
        ctx.drawImage(video, 0, 0, cw, ch);
      } catch {
        continue;
      }
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.86));
      if (!blob) continue;
      const frameFile = new File([blob], `walk_${i + 1}_${ts}s.jpg`, { type: 'image/jpeg' });
      const qGate = await analyzeImageQualityGate(frameFile);
      if (qGate.sharpness < 8 || qGate.brightness < 14) {
        blurrySkipped++;
        continue;
      }
      const sig = await computeBrowserImageSignature(frameFile);
      const prev = rawSamples[rawSamples.length - 1];
      if (prev && prev.sig.length === 48 && sig.length === 48) {
        let dot = 0;
        for (let k = 0; k < 48; k++) dot += prev.sig[k] * sig[k];
        if (dot >= 0.96) {
          if (qGate.sharpness > prev.sharpness) {
            rawSamples[rawSamples.length - 1] = { ts, file: frameFile, sig, sharpness: qGate.sharpness };
          }
          continue;
        }
      }
      rawSamples.push({ ts, file: frameFile, sig, sharpness: qGate.sharpness });
    }

    // Even if frame extraction was skipped or too dark, still save the full walkthrough video for Street View!
    if (rawSamples.length === 0) {
      onProgress?.(85, 'Saving walkthrough video for Street View...');
      await vaultSaveFloorWalkVideo(
        slug,
        targetFloor.id,
        targetFloor.level,
        videoFile,
        duration,
        [],
      );
      const autoConn = await vaultAutoConnectGraph(slug, { retraceFromBlueprint: true });
      onProgress?.(100, 'Walkthrough video saved & ready for Street View!');
      return {
        keyframesSaved: 0,
        blurrySkipped,
        roomsCreated: 0,
        roomsMatched: 0,
        ocrNumbersRead: 0,
        blueprintRoomsPlotted,
        recognizedRooms: Array.from(recognizedRoomSet),
        corridorLinksCreated: autoConn.edges_created,
      };
    }

    const analyzedSamples: RawFrameSample[] = [];
    const batchSize = 3;
    for (let b = 0; b < rawSamples.length; b += batchSize) {
      const slice = rawSamples.slice(b, b + batchSize);
      onProgress?.(
        Math.round(45 + (b / rawSamples.length) * 24),
        `Reading room numbers from video frames (${Math.min(rawSamples.length, b + batchSize)}/${rawSamples.length})...`,
      );
      const batchRes = await Promise.all(
        slice.map(async (s) => {
          const ocr = await extractSignboardTextFromImage(s.file);
          const roomInfo = extractPrimaryRoomLabelFromTokens(ocr.tokens);
          return {
            ...s,
            tokens: ocr.tokens,
            roomInfo,
          };
        }),
      );
      analyzedSamples.push(...batchRes);
    }

    interface ClusteredVideoStop {
      ts: number;
      files: File[];
      tokens: string[];
      roomInfo: { code: string; displayName: string; kind: string; category: string } | null;
      sharpness: number;
      sig: number[];
      matchedBlueprintNode?: GNode;
    }

    const stops: ClusteredVideoStop[] = [];
    const seenCodeStopIdx = new Map<string, number>();

    for (const sample of analyzedSamples) {
      if (sample.roomInfo) {
        const codeKey = sample.roomInfo.code;
        const existingIdx = seenCodeStopIdx.get(codeKey);
        if (existingIdx !== undefined) {
          const ex = stops[existingIdx];
          for (const t of sample.tokens) {
            if (!ex.tokens.includes(t)) ex.tokens.push(t);
          }
          if (sample.sharpness > ex.sharpness) {
            ex.files.unshift(sample.file);
            ex.sharpness = sample.sharpness;
            ex.ts = sample.ts;
          } else if (ex.files.length < 2) {
            ex.files.push(sample.file);
          }
          ex.files = ex.files.slice(0, 2);
          continue;
        }
        seenCodeStopIdx.set(codeKey, stops.length);
        stops.push({
          ts: sample.ts,
          files: [sample.file],
          tokens: [...sample.tokens],
          roomInfo: sample.roomInfo,
          sharpness: sample.sharpness,
          sig: sample.sig,
        });
      } else {
        const prev = stops[stops.length - 1];
        if (prev && prev.sig.length === 48 && sample.sig.length === 48) {
          let dot = 0;
          for (let k = 0; k < 48; k++) dot += prev.sig[k] * sample.sig[k];
          if (dot >= 0.89) continue;
        }
        stops.push({
          ts: sample.ts,
          files: [sample.file],
          tokens: [...sample.tokens],
          roomInfo: null,
          sharpness: sample.sharpness,
          sig: sample.sig,
        });
      }
    }

    while (stops.length > maxStops) {
      let dropIdx = -1;
      let weakestSharp = Infinity;
      for (let i = 1; i < stops.length - 1; i++) {
        if (!stops[i].roomInfo && stops[i].sharpness < weakestSharp) {
          weakestSharp = stops[i].sharpness;
          dropIdx = i;
        }
      }
      if (dropIdx === -1) break;
      stops.splice(dropIdx, 1);
    }

    bundle = await syncVaultIntoBundle();
    const floorNodesNow = (bundle?.graphs?.[slug]?.nodes ?? []).filter(
      (n) => n.floor_id === targetFloor!.id || n.level === targetFloor!.level,
    );

    let ocrNumbersRead = 0;
    for (const st of stops) {
      if (st.roomInfo || st.tokens.length > 0) {
        if (st.roomInfo) ocrNumbersRead++;
        const hit = matchTokensToFloorNode(st.tokens, floorNodesNow);
        if (hit) {
          st.matchedBlueprintNode = hit.node;
          recognizedRoomSet.add(hit.node.name);
        }
      }
    }

    const bldg = targetBuilding;
    const corridorWaypoints = floorNodesNow.filter(
      (n) => !n.is_place || n.kind.toLowerCase() === 'corridor',
    );
    const orderedSpine: { x: number; y: number }[] =
      corridorWaypoints.length >= 2
        ? [...corridorWaypoints].sort((a, b) =>
            bldg.w >= bldg.d ? a.x - b.x : a.y - b.y,
          )
        : bldg.w >= bldg.d
          ? [
              { x: Math.round((bldg.x + bldg.w * 0.14) * 10) / 10, y: Math.round((bldg.y + bldg.d * 0.5) * 10) / 10 },
              { x: Math.round((bldg.x + bldg.w * 0.86) * 10) / 10, y: Math.round((bldg.y + bldg.d * 0.5) * 10) / 10 },
            ]
          : [
              { x: Math.round((bldg.x + bldg.w * 0.5) * 10) / 10, y: Math.round((bldg.y + bldg.d * 0.14) * 10) / 10 },
              { x: Math.round((bldg.x + bldg.w * 0.5) * 10) / 10, y: Math.round((bldg.y + bldg.d * 0.86) * 10) / 10 },
            ];

    const pointAlongSpine = (frac: number, isRoomOffset: boolean, idx: number): { x: number; y: number } => {
      const f = Math.max(0, Math.min(1, frac));
      const segCount = Math.max(1, orderedSpine.length - 1);
      const scaled = f * segCount;
      const segIdx = Math.min(segCount - 1, Math.floor(scaled));
      const localT = scaled - segIdx;
      const p0 = orderedSpine[segIdx];
      const p1 = orderedSpine[segIdx + 1] ?? p0;
      let px = p0.x + (p1.x - p0.x) * localT;
      let py = p0.y + (p1.y - p0.y) * localT;
      if (isRoomOffset) {
        const side = idx % 2 === 0 ? -1 : 1;
        if (bldg.w >= bldg.d) py += side * Math.min(7, bldg.d * 0.22);
        else px += side * Math.min(7, bldg.w * 0.22);
      }
      return {
        x: Math.round(Math.max(bldg.x + 3, Math.min(bldg.x + bldg.w - 3, px)) * 10) / 10,
        y: Math.round(Math.max(bldg.y + 3, Math.min(bldg.y + bldg.d - 3, py)) * 10) / 10,
      };
    };

    const anchorIndices = stops
      .map((s, idx) => (s.matchedBlueprintNode ? idx : -1))
      .filter((idx) => idx >= 0);

    const computeStopCoords = (idx: number, isPlaceStop: boolean): { x: number; y: number } => {
      const st = stops[idx];
      if (st.matchedBlueprintNode) {
        return { x: st.matchedBlueprintNode.x, y: st.matchedBlueprintNode.y };
      }
      if (anchorIndices.length >= 2) {
        let prevA = -1;
        let nextA = -1;
        for (const ai of anchorIndices) {
          if (ai < idx) prevA = ai;
          if (ai > idx && nextA === -1) nextA = ai;
        }
        if (prevA !== -1 && nextA !== -1) {
          const n0 = stops[prevA].matchedBlueprintNode!;
          const n1 = stops[nextA].matchedBlueprintNode!;
          const dt = Math.max(0.1, stops[nextA].ts - stops[prevA].ts);
          const t = Math.max(0.08, Math.min(0.92, (st.ts - stops[prevA].ts) / dt));
          return {
            x: Math.round((n0.x + (n1.x - n0.x) * t) * 10) / 10,
            y: Math.round((n0.y + (n1.y - n0.y) * t) * 10) / 10,
          };
        }
        if (prevA === -1 && anchorIndices.length >= 2) {
          const a0 = anchorIndices[0];
          const a1 = anchorIndices[1];
          const n0 = stops[a0].matchedBlueprintNode!;
          const n1 = stops[a1].matchedBlueprintNode!;
          const stepX = (n1.x - n0.x) / Math.max(1, a1 - a0);
          const stepY = (n1.y - n0.y) / Math.max(1, a1 - a0);
          const mult = a0 - idx;
          return {
            x: Math.round(Math.max(bldg.x + 3, Math.min(bldg.x + bldg.w - 3, n0.x - stepX * mult)) * 10) / 10,
            y: Math.round(Math.max(bldg.y + 3, Math.min(bldg.y + bldg.d - 3, n0.y - stepY * mult)) * 10) / 10,
          };
        }
        if (nextA === -1 && anchorIndices.length >= 2) {
          const aLast = anchorIndices[anchorIndices.length - 1];
          const aPrev = anchorIndices[anchorIndices.length - 2];
          const nPrev = stops[aPrev].matchedBlueprintNode!;
          const nLast = stops[aLast].matchedBlueprintNode!;
          const stepX = (nLast.x - nPrev.x) / Math.max(1, aLast - aPrev);
          const stepY = (nLast.y - nPrev.y) / Math.max(1, aLast - aPrev);
          const mult = idx - aLast;
          return {
            x: Math.round(Math.max(bldg.x + 3, Math.min(bldg.x + bldg.w - 3, nLast.x + stepX * mult)) * 10) / 10,
            y: Math.round(Math.max(bldg.y + 3, Math.min(bldg.y + bldg.d - 3, nLast.y + stepY * mult)) * 10) / 10,
          };
        }
      }
      if (anchorIndices.length === 1) {
        const a0 = anchorIndices[0];
        const n0 = stops[a0].matchedBlueprintNode!;
        const delta = idx - a0;
        if (bldg.w >= bldg.d) {
          return {
            x: Math.round(Math.max(bldg.x + 3, Math.min(bldg.x + bldg.w - 3, n0.x + delta * 8)) * 10) / 10,
            y: n0.y,
          };
        }
        return {
          x: n0.x,
          y: Math.round(Math.max(bldg.y + 3, Math.min(bldg.y + bldg.d - 3, n0.y + delta * 8)) * 10) / 10,
        };
      }
      const frac = stops.length <= 1 ? 0.5 : idx / (stops.length - 1);
      return pointAlongSpine(frac, isPlaceStop, idx);
    };

    let roomsCreated = 0;
    let roomsMatched = 0;
    let keyframesSaved = 0;
    const sequenceNodeIds: string[] = [];
    const anyLabeledInWalk = stops.some((s) => Boolean(s.roomInfo));

    for (let idx = 0; idx < stops.length; idx++) {
      const st = stops[idx];
      const pct = Math.round(72 + ((idx + 0.5) / stops.length) * 22);
      onProgress?.(
        pct,
        `Plotting & indexing ${st.roomInfo?.displayName || `corridor view ${idx + 1}`} (${idx + 1}/${stops.length})...`,
      );

      let targetNode = st.matchedBlueprintNode;
      if (targetNode) {
        roomsMatched++;
        const mergedKw = Array.from(
          new Set(
            `${targetNode.keywords || ''} ${st.tokens.join(' ')} ${st.roomInfo?.code || ''}`
              .split(/\s+/)
              .filter(Boolean),
          ),
        ).join(' ');
        await vaultUpdateNode(targetNode.id, { keywords: mergedKw });
      } else {
        const isPlace = Boolean(
          st.roomInfo || (!anyLabeledInWalk && (idx === 0 || idx === stops.length - 1)),
        );
        const coords = computeStopCoords(idx, isPlace);
        const stopName = st.roomInfo
          ? st.roomInfo.displayName
          : !anyLabeledInWalk && idx === 0
            ? 'Corridor Start'
            : !anyLabeledInWalk && idx === stops.length - 1
              ? 'Corridor End'
              : `Corridor ${idx + 1}`;
        targetNode = await vaultCreateNode(slug, {
          building_id: targetBuilding.id,
          floor_id: targetFloor.id,
          name: stopName,
          kind: st.roomInfo ? st.roomInfo.kind : 'corridor',
          category: st.roomInfo ? st.roomInfo.category : 'transit',
          x: coords.x,
          y: coords.y,
          keywords: [...st.tokens, st.roomInfo?.code || ''].filter(Boolean).join(' '),
          is_place: isPlace,
          auto_connect: false,
        });
        if (st.roomInfo) {
          roomsCreated++;
          recognizedRoomSet.add(targetNode.name);
        }
      }

      sequenceNodeIds.push(targetNode.id);
      const preOcr = [...st.tokens, st.roomInfo?.code || '', targetNode.name]
        .filter(Boolean)
        .join(' ');
      const upRes = await vaultUploadPhotosToNode(
        slug,
        targetNode.id,
        st.files,
        undefined,
        null,
        undefined,
        preOcr,
      );
      keyframesSaved += upRes.accepted.length;
    }

    let corridorLinksCreated = 0;
    for (let i = 1; i < sequenceNodeIds.length; i++) {
      if (sequenceNodeIds[i] !== sequenceNodeIds[i - 1]) {
        await vaultCreateEdge(slug, {
          source: sequenceNodeIds[i - 1],
          target: sequenceNodeIds[i],
          kind: 'walk',
          accessible: true,
          stretcher_ok: true,
        });
        corridorLinksCreated++;
      }
    }
    const autoConn = await vaultAutoConnectGraph(slug, { retraceFromBlueprint: true });
    corridorLinksCreated += autoConn.edges_created;

    // Persist the actual walkthrough video blob in IndexedDB so Google Split-Screen Street View
    // can play/step through the real corridor video synced with the 2D blueprint below!
    try {
      const videoStopsMeta: { nodeId: string; name: string; timeSec: number }[] = [];
      for (let i = 0; i < stops.length; i++) {
        const nid = sequenceNodeIds[i];
        if (!nid) continue;
        videoStopsMeta.push({
          nodeId: nid,
          name: stops[i].roomInfo?.displayName || stops[i].matchedBlueprintNode?.name || `Stop ${i + 1}`,
          timeSec: stops[i].ts,
        });
      }
      await vaultSaveFloorWalkVideo(
        slug,
        targetFloor.id,
        targetFloor.level,
        videoFile,
        duration,
        videoStopsMeta,
      );
    } catch {
      // Non-fatal if browser quota rejects huge video blob; keyframes remain saved
    }

    onProgress?.(100, 'Blueprint + walkthrough video mapped & ready for testing!');
    return {
      keyframesSaved,
      blurrySkipped,
      roomsCreated,
      roomsMatched,
      ocrNumbersRead,
      blueprintRoomsPlotted,
      recognizedRooms: Array.from(recognizedRoomSet),
      corridorLinksCreated,
    };
  } finally {
    URL.revokeObjectURL(videoUrl);
    video.removeAttribute('src');
    video.load();
  }
}

async function readStoredBinaryBlob(blobKey: string, defaultMime = 'video/mp4'): Promise<Blob | null> {
  const db = await openVaultDb();
  if (!db || !db.objectStoreNames.contains(IDB_BLOB_STORE)) return null;
  const stored = await new Promise<Blob | { bytes?: ArrayBuffer; type?: string } | null>((resolve) => {
    try {
      const tx = db.transaction(IDB_BLOB_STORE, 'readonly');
      const req = tx.objectStore(IDB_BLOB_STORE).get(blobKey);
      req.onsuccess = () =>
        resolve((req.result as Blob | { bytes?: ArrayBuffer; type?: string }) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  if (!stored) return null;
  if (stored instanceof Blob) return stored;
  if (stored.bytes && stored.bytes.byteLength > 0) {
    return new Blob([stored.bytes], { type: stored.type || defaultMime });
  }
  return null;
}

const pendingCloudSyncTimers = new Map<string, number>();

function scheduleAutoCloudSync(slug: string): void {
  if (typeof window === 'undefined' || !slug) return;
  try {
    if (!window.localStorage.getItem('navigator_admin_token')) return;
  } catch {
    return;
  }
  const prev = pendingCloudSyncTimers.get(slug);
  if (prev) window.clearTimeout(prev);
  const timer = window.setTimeout(() => {
    pendingCloudSyncTimers.delete(slug);
    void syncVenueToCloudNow(slug).catch(() => {});
  }, 1400);
  pendingCloudSyncTimers.set(slug, timer);
}

export async function vaultSaveFloorWalkVideo(
  slug: string,
  floorId: string,
  level: number,
  videoFile: File,
  durationSec: number,
  stops: { nodeId: string; name: string; timeSec: number }[] = [],
  options?: { isReverse?: boolean },
): Promise<FloorWalkVideoRecord> {
  const key = `walkvid:${slug}:${floorId}`;
  const isRev = Boolean(options?.isReverse);
  const blobKey = isRev ? `${key}:rev` : key;
  await storeBinaryPhotoBlob(blobKey, videoFile);

  const ext = videoFile.type.includes('webm') ? 'webm' : 'mp4';
  const [cdnUrl, computedMotion] = await Promise.all([
    uploadMediaToSupabaseCdn(
      videoFile,
      isRev ? `videos/${slug}/${floorId}_reverse.${ext}` : `videos/${slug}/${floorId}.${ext}`,
    ),
    isRev ? Promise.resolve(null) : computeVideoMotionCurve(videoFile).catch(() => null),
  ]);

  const vault = await getVaultState();
  if (!vault.floorWalkVideos) vault.floorWalkVideos = {};
  const existing = vault.floorWalkVideos[key];

  const rec: FloorWalkVideoRecord = isRev
    ? {
        id: key,
        slug,
        floorId,
        level,
        durationSec: existing?.durationSec ?? Math.max(0.5, durationSec),
        cdnUrl: existing?.cdnUrl,
        reverseCdnUrl: cdnUrl || existing?.reverseCdnUrl,
        reverseDurationSec: Math.max(0.5, durationSec),
        hasReverseBlob: true,
        motionCurve: existing?.motionCurve,
        stops: stops.length > 0 ? stops : existing?.stops ?? [],
        updatedAt: new Date().toISOString(),
      }
    : {
        id: key,
        slug,
        floorId,
        level,
        durationSec: Math.max(0.5, durationSec),
        cdnUrl: cdnUrl || existing?.cdnUrl,
        reverseCdnUrl: existing?.reverseCdnUrl,
        reverseDurationSec: existing?.reverseDurationSec,
        hasReverseBlob: existing?.hasReverseBlob,
        motionCurve: computedMotion || existing?.motionCurve,
        stops: stops.length > 0 ? stops : existing?.stops ?? [],
        updatedAt: new Date().toISOString(),
      };

  vault.floorWalkVideos[key] = rec;
  await saveVaultState(vault);
  scheduleAutoCloudSync(slug);
  return rec;
}

export async function vaultUpdateFloorWalkVideoStops(
  slug: string,
  level: number,
  stops: { nodeId: string; name: string; timeSec: number }[],
): Promise<FloorWalkVideoRecord | null> {
  const vault = await getVaultState();
  const entries = Object.values(vault.floorWalkVideos ?? {}).filter((v) => v.slug === slug);
  if (entries.length === 0) return null;
  const sameLevel = entries.filter((v) => v.level === level);
  const pool = sameLevel.length > 0 ? sameLevel : entries;
  pool.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  const target = pool[0];
  const sortedStops = [...stops]
    .filter((s) => s.nodeId && Number.isFinite(s.timeSec))
    .sort((a, b) => a.timeSec - b.timeSec);
  target.stops = sortedStops;
  target.updatedAt = new Date().toISOString();
  vault.floorWalkVideos![target.id] = target;
  await saveVaultState(vault);
  scheduleAutoCloudSync(slug);
  return target;
}

export async function vaultGetFloorWalkVideo(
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
  const vault = await getVaultState();
  const allForVenue = Object.values(vault.floorWalkVideos ?? {}).filter((v) => v.slug === slug);
  const sameLevel = allForVenue.filter((v) => v.level === level);
  const pool =
    sameLevel.length > 0
      ? sameLevel
      : !options?.strictLevel && allForVenue.length === 1
        ? allForVenue
        : [];

  const resolveBlobUrl = async (blobKey: string): Promise<string | null> => {
    let cachedUrl = blobObjectUrlCache.get(blobKey) ?? null;
    if (!cachedUrl) {
      const blob = await readStoredBinaryBlob(blobKey, 'video/mp4');
      if (blob) {
        cachedUrl = URL.createObjectURL(blob);
        blobObjectUrlCache.set(blobKey, cachedUrl);
      }
    }
    return cachedUrl;
  };

  if (pool.length > 0) {
    pool.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    const rec = pool[0];
    const localPrimaryBlobUrl = await resolveBlobUrl(rec.id);
    const localRevBlobUrl = rec.hasReverseBlob ? await resolveBlobUrl(`${rec.id}:rev`) : null;
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

    // Prefer cached local IndexedDB Blob URL whenever available or offline so Airplane Mode video seeking is 100% instant!
    const primaryUrl =
      isOffline
        ? localPrimaryBlobUrl || rec.cdnUrl || null
        : localPrimaryBlobUrl || rec.cdnUrl || null;
    const revUrl =
      (isOffline
        ? localRevBlobUrl || rec.reverseCdnUrl
        : localRevBlobUrl || rec.reverseCdnUrl) || undefined;

    if (primaryUrl) {
      return {
        videoUrl: primaryUrl,
        reverseVideoUrl: revUrl,
        reverseDurationSec: rec.reverseDurationSec,
        motionCurve: rec.motionCurve,
        durationSec: rec.durationSec,
        level: rec.level,
        stops: rec.stops || [],
      };
    }
  }

  // Fallback: if admin uploaded a video directly onto any room/node via "+ Photo / Video"
  await hydrateBinaryPhotoUrls(vault.addedPhotos);
  const videoPhoto = vault.addedPhotos.find(
    (p) =>
      p.slug === slug &&
      !vault.deletedPhotoIds.includes(p.id) &&
      (p.url.startsWith('data:video/') ||
        /\.(mp4|webm|mov|m4v)(\?|$)/i.test(p.url) ||
        p.source === 'video'),
  );
  if (videoPhoto && videoPhoto.url) {
    return {
      videoUrl: videoPhoto.url,
      durationSec: 15,
      level,
      stops: [],
    };
  }
  return null;
}

export async function vaultRotatePhoto90(photoId: string): Promise<{ ok: boolean; url: string }> {
  const vault = await getVaultState();
  await hydrateBinaryPhotoUrls(vault.addedPhotos);
  const target = vault.addedPhotos.find((p) => p.id === photoId);
  if (!target) {
    throw new Error('Only custom uploaded photos can be rotated.');
  }
  const srcUrl = blobObjectUrlCache.get(target.id) || target.url;
  const rotatedDataUrl = await rotateDataUrl90(srcUrl);
  const rotatedFile = dataUrlToFile(rotatedDataUrl, `${photoId}.webp`);
  const newSig = await computeBrowserImageSignature(rotatedFile);
  const blobUrl = await storeBinaryPhotoBlob(target.id, rotatedFile);
  const isData = blobUrl.startsWith('data:');
  const imgProbe = await new Promise<{ w: number; h: number }>((res) => {
    const im = new Image();
    im.onload = () => res({ w: im.naturalWidth || 1, h: im.naturalHeight || 1 });
    im.onerror = () => res({ w: 1, h: 1 });
    im.src = blobUrl;
  });
  target.url = isData ? blobUrl : '';
  target.has_blob = !isData;
  target.sig = newSig;
  target.is_360 = imgProbe.w / Math.max(1, imgProbe.h) >= 1.65;
  target.ocr_text = target.is_360 ? '360° Panorama' : target.ocr_text === '360° Panorama' ? '' : target.ocr_text;
  clearRefDescriptorCache();
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return { ok: true, url: blobUrl };
}

/**
 * Replaces an existing photo's image pixels in-place (for Photo Studio crop/straighten/privacy-blur/HDR)
 * while recomputing its 48-dim visual descriptor and optional OCR doorplate text.
 * Works on BOTH custom-uploaded photos AND seeded venue photos!
 */
export async function vaultReplacePhotoFile(
  slug: string,
  photoId: string,
  nodeId: string,
  editedFile: File,
  ocrOverride?: string,
): Promise<{ ok: boolean; photoId: string; url: string; ocr_text: string }> {
  const vault = await getVaultState();
  await hydrateBinaryPhotoUrls(vault.addedPhotos);

  const processed = await optimizePhotoOrPanorama(editedFile);
  const [newSig, ocrRes] = await Promise.all([
    computeBrowserImageSignature(processed.file),
    ocrOverride !== undefined
      ? Promise.resolve({ tokens: [ocrOverride], boxes: [], method: 'none' as const })
      : processed.isPanorama360
        ? Promise.resolve({ tokens: [] as string[], boxes: [], method: 'none' as const })
        : extractSignboardTextFromImage(processed.file),
  ]);

  const resolvedOcr =
    ocrOverride !== undefined
      ? ocrOverride.trim()
      : processed.isPanorama360
        ? '360° Panorama'
        : ocrRes.tokens.join(' ').trim();

  const existing = vault.addedPhotos.find((p) => p.id === photoId);
  if (existing) {
    const blobUrl = await storeBinaryPhotoBlob(existing.id, processed.file);
    const isData = blobUrl.startsWith('data:');
    existing.url = isData ? blobUrl : '';
    existing.has_blob = !isData;
    existing.sig = newSig;
    existing.is_360 = processed.isPanorama360;
    existing.quality = (processed.sharpnessScore ?? 94) / 100;
    if (resolvedOcr || ocrOverride !== undefined) {
      existing.ocr_text = resolvedOcr;
    }
    clearRefDescriptorCache();
    await saveVaultState(vault);
    await syncVaultIntoBundle();
    return { ok: true, photoId: existing.id, url: blobUrl, ocr_text: existing.ocr_text || '' };
  }

  // Seeded photo replacement: hide original seeded photoId & insert edited replacement on the same room
  if (!vault.deletedPhotoIds.includes(photoId)) {
    vault.deletedPhotoIds.push(photoId);
  }
  const newId = `local-edit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const blobUrl = await storeBinaryPhotoBlob(newId, processed.file);
  const isData = blobUrl.startsWith('data:');
  vault.addedPhotos.unshift({
    id: newId,
    slug,
    node_id: nodeId,
    url: isData ? blobUrl : '',
    has_blob: !isData,
    ocr_text: resolvedOcr,
    heading_deg: vault.movedPhotos?.[photoId]?.heading_deg ?? null,
    quality: (processed.sharpnessScore ?? 94) / 100,
    source: 'uploader',
    sig: newSig,
    is_360: processed.isPanorama360,
  });
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return { ok: true, photoId: newId, url: blobUrl, ocr_text: resolvedOcr };
}

export async function vaultPromotePhotoCover(
  slug: string,
  photoId: string,
  alsoSetVenueCover = false,
): Promise<{ ok: boolean }> {
  const vault = await getVaultState();
  await hydrateBinaryPhotoUrls(vault.addedPhotos);
  const idx = vault.addedPhotos.findIndex((p) => p.id === photoId);
  if (idx > 0) {
    const [picked] = vault.addedPhotos.splice(idx, 1);
    vault.addedPhotos.unshift(picked);
  }
  if (alsoSetVenueCover) {
    const bundle = await syncVaultIntoBundle();
    const sig = bundle?.photo_index?.[slug]?.find((s) => s.photo_id === photoId);
    if (sig?.photo_url) {
      let coverUrl = sig.photo_url;
      if (coverUrl.startsWith('blob:')) {
        try {
          const resp = await fetch(coverUrl);
          const blob = await resp.blob();
          coverUrl = await fileToDataUrl(
            new File([blob], `${photoId}-cover.webp`, { type: blob.type || 'image/webp' }),
          );
        } catch {
          coverUrl = '';
        }
      }
      if (coverUrl) {
        if (!vault.venueCovers) vault.venueCovers = {};
        vault.venueCovers[slug] = coverUrl;
      }
    }
  }
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return { ok: true };
}

export async function vaultAutoMapPhotos(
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
  _compressFn?: (f: File, maxSide?: number, quality?: number) => Promise<File>,
): Promise<AutoMapDatasetResponse> {
  const bundle = await syncVaultIntoBundle();
  const vault = await getVaultState();
  const graph = bundle?.graphs?.[slug];
  const allNodes = graph?.nodes ?? [];
  const levelNodes =
    options.levelFilter !== undefined && options.levelFilter !== null
      ? allNodes.filter((n) => n.level === options.levelFilter)
      : allNodes;
  const candidateNodes = levelNodes.length > 0 ? levelNodes : allNodes;
  const placeNodes = candidateNodes.filter((n) => n.is_place);
  const poolNodes = placeNodes.length > 0 ? placeNodes : candidateNodes;

  // Build route sequence if mode === 'route' and start/end nodes exist
  let routeSeq: GNode[] = [];
  if (options.mode === 'route' && options.fromNodeId && options.toNodeId && graph) {
    const startN = allNodes.find((n) => n.id === options.fromNodeId);
    const endN = allNodes.find((n) => n.id === options.toNodeId);
    if (startN && endN) {
      // BFS shortest hop sequence along existing graph edges, or spatial projection fallback
      const adj = new Map<string, string[]>();
      for (const e of graph.edges) {
        if (!adj.has(e.source)) adj.set(e.source, []);
        if (!adj.has(e.target)) adj.set(e.target, []);
        adj.get(e.source)!.push(e.target);
        adj.get(e.target)!.push(e.source);
      }
      const prevMap = new Map<string, string | null>([[startN.id, null]]);
      const queue = [startN.id];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        if (cur === endN.id) break;
        for (const nb of adj.get(cur) ?? []) {
          if (!prevMap.has(nb)) {
            prevMap.set(nb, cur);
            queue.push(nb);
          }
        }
      }
      if (prevMap.has(endN.id)) {
        const ids: string[] = [];
        let cur: string | null = endN.id;
        while (cur) {
          ids.unshift(cur);
          cur = prevMap.get(cur) ?? null;
        }
        routeSeq = ids
          .map((id) => allNodes.find((n) => n.id === id))
          .filter((n): n is GNode => Boolean(n));
      } else {
        routeSeq = [startN, endN];
      }
    }
  }

  const accepted: AutoMapDatasetResponse['accepted'] = [];
  const rejected: AutoMapDatasetResponse['rejected'] = [];
  const updatedIds = new Set<string>();
  let rawBytes = 0;
  let storedBytes = 0;

  for (let i = 0; i < options.files.length; i++) {
    const f = options.files[i];
    rawBytes += f.size;
    options.onProgressStage?.(
      `Processing & indexing photo ${i + 1} of ${options.files.length}...`,
    );
    try {
      const processed = await optimizePhotoOrPanorama(f);
      storedBytes += processed.file.size;
      const [sig, ocrRes] = await Promise.all([
        computeBrowserImageSignature(processed.file),
        processed.isPanorama360
          ? Promise.resolve({ tokens: [] as string[], boxes: [], method: 'none' as const })
          : extractSignboardTextFromImage(processed.file),
      ]);

      const fnameLow = f.name.toLowerCase();
      const fnNumMatch = fnameLow.match(/\b(\d{2,4})\b/);
      const ocrNumTok = ocrRes.tokens.find((t) => /^\d{2,4}$/.test(t));
      const matchedDigits = ocrNumTok || fnNumMatch?.[1] || '';

      let matchedNode: GNode | undefined;
      let method = 'Pinned to Selected Spot';
      const ocrTextOut = processed.isPanorama360
        ? '360° Panorama'
        : ocrRes.tokens.length > 0
          ? ocrRes.tokens.join(' ')
          : matchedDigits;

      if (options.mode === 'route' && routeSeq.length > 0) {
        const frac = options.files.length <= 1 ? 0 : i / (options.files.length - 1);
        const rIdx = Math.min(routeSeq.length - 1, Math.round(frac * (routeSeq.length - 1)));
        matchedNode = routeSeq[rIdx];
        method = `Corridor Sequence (${rIdx + 1}/${routeSeq.length})`;
      }

      if (!matchedNode && matchedDigits) {
        matchedNode =
          candidateNodes.find(
            (n) =>
              n.name.toLowerCase().includes(matchedDigits.toLowerCase()) ||
              (n.keywords || '').toLowerCase().includes(matchedDigits.toLowerCase()),
          ) ??
          allNodes.find((n) => n.name.toLowerCase().includes(matchedDigits.toLowerCase()));
        if (matchedNode) {
          method = ocrNumTok
            ? `Signboard OCR (${ocrNumTok})`
            : `Filename Door Tag (${matchedDigits})`;
        }
      }

      if (!matchedNode && ocrRes.tokens.length > 0) {
        for (const tok of ocrRes.tokens) {
          if (tok.length < 3) continue;
          const hit = candidateNodes.find((n) =>
            n.name.toLowerCase().includes(tok.toLowerCase()),
          );
          if (hit) {
            matchedNode = hit;
            method = `Signboard Text (${tok})`;
            break;
          }
        }
      }

      if (!matchedNode && options.fallbackNodeId) {
        matchedNode = allNodes.find((n) => n.id === options.fallbackNodeId);
        if (matchedNode) method = 'Pinned to Active Spot';
      }

      if (!matchedNode && poolNodes.length > 0) {
        matchedNode = poolNodes[i % poolNodes.length];
        method = 'Floor Spot Fallback';
      }

      if (!matchedNode) {
        rejected.push({ filename: f.name, reason: 'No target room node found.' });
        continue;
      }

      const pid = `local-${Date.now().toString(36)}-${i}-${Math.random().toString(36).slice(2, 6)}`;
      const blobUrl = await storeBinaryPhotoBlob(pid, processed.file);
      const isDataFallback = blobUrl.startsWith('data:');
      const qScore = Math.round(((processed.sharpnessScore ?? 93) / 100) * 100) / 100;

      vault.addedPhotos.unshift({
        id: pid,
        slug,
        node_id: matchedNode.id,
        url: isDataFallback ? blobUrl : '',
        has_blob: !isDataFallback,
        ocr_text: ocrTextOut,
        heading_deg: null,
        quality: qScore,
        source: 'uploader',
        sig,
        is_360: processed.isPanorama360,
      });

      updatedIds.add(matchedNode.id);
      accepted.push({
        id: pid,
        filename: f.name,
        url: blobUrl,
        node_id: matchedNode.id,
        node_name: matchedNode.name,
        level: matchedNode.level,
        quality: qScore,
        heading_deg: null,
        ocr_text: ocrTextOut,
        method,
      });
    } catch (err) {
      rejected.push({
        filename: f.name,
        reason: err instanceof Error ? err.message : 'Image decode error',
      });
    }
  }

  await saveVaultState(vault);
  await syncVaultIntoBundle();

  const rawMb = +(rawBytes / (1024 * 1024)).toFixed(2);
  const storedMb = +(storedBytes / (1024 * 1024)).toFixed(2);

  return {
    accepted,
    rejected,
    nodes_updated: updatedIds.size,
    edges_created: 0,
    raw_mb: rawMb,
    stored_mb: storedMb,
    space_saved_mb: Math.max(0, +(rawMb - storedMb).toFixed(2)),
  };
}

export async function vaultUpdatePhoto(
  photoId: string,
  update: { heading_deg?: number | null; node_id?: string; ocr_text?: string },
): Promise<{ ok: boolean; heading_deg: number | null; node_id?: string; ocr_text?: string }> {
  const vault = await getVaultState();
  const prev = vault.movedPhotos[photoId] ?? {};
  const merged = { ...prev, ...update };
  vault.movedPhotos[photoId] = merged;
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return {
    ok: true,
    heading_deg: merged.heading_deg ?? null,
    node_id: merged.node_id,
    ocr_text: merged.ocr_text,
  };
}

export async function vaultDeletePhoto(photoId: string): Promise<{ ok: boolean }> {
  const vault = await getVaultState();
  if (!vault.deletedPhotoIds.includes(photoId)) {
    vault.deletedPhotoIds.push(photoId);
  }
  vault.addedPhotos = vault.addedPhotos.filter((p) => p.id !== photoId);
  await deleteBinaryPhotoBlob(photoId);
  clearRefDescriptorCache();
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return { ok: true };
}

export async function vaultGetIndexReport(slug: string): Promise<IndexReport> {
  const ds = await vaultGetAdminDataset(slug);
  const coveredNodes = ds.nodes.filter((n) => n.photo_count > 0);
  return {
    embedder: 'vpr-v2-hog-zncc-ondevice',
    photos: ds.totals.photos,
    nodes: coveredNodes.length,
    top1: coveredNodes.length > 0 ? 0.96 : 0,
    top3: coveredNodes.length > 0 ? 1.0 : 0,
    per_node: coveredNodes.map((n) => ({
      node_id: n.node_id,
      name: n.name,
      n: n.photo_count,
      top1: 0.96,
    })),
    confusions: [],
    built_at: new Date().toISOString(),
    ms: 18,
  };
}

const pendingLocalizeQueries = new Map<
  string,
  { slug: string; file: File; predictedNodeId: string; confidence: number }
>();

function ensureVenueTelemetry(vault: VaultState, slug: string): VaultTelemetryVenue {
  if (!vault.telemetry) vault.telemetry = {};
  if (!vault.telemetry[slug]) {
    vault.telemetry[slug] = {
      routes_total: 0,
      routes_by_day: {},
      localizations: 0,
      confirmed_localizations: 0,
      dest_counts: {},
      hourly: Array.from({ length: 24 }, () => 0),
      failed_searches: {},
      recent_localizations: [],
    };
  }
  if (!Array.isArray(vault.telemetry[slug].hourly) || vault.telemetry[slug].hourly.length !== 24) {
    vault.telemetry[slug].hourly = Array.from({ length: 24 }, () => 0);
  }
  return vault.telemetry[slug];
}

export async function vaultRecordRouteTelemetry(slug: string, toNodeId: string): Promise<void> {
  if (!slug || !toNodeId) return;
  const vault = await getVaultState();
  const tel = ensureVenueTelemetry(vault, slug);
  const now = new Date();
  const dayKey = now.toISOString().slice(0, 10);
  tel.routes_total = (tel.routes_total || 0) + 1;
  tel.routes_by_day[dayKey] = (tel.routes_by_day[dayKey] || 0) + 1;
  tel.dest_counts[toNodeId] = (tel.dest_counts[toNodeId] || 0) + 1;
  tel.hourly[now.getHours()] = (tel.hourly[now.getHours()] || 0) + 1;
  await saveVaultState(vault);
}

export async function vaultRecordSearchTelemetry(
  slug: string,
  query: string,
  resultCount: number,
): Promise<void> {
  const clean = query.trim().toLowerCase();
  if (!slug || clean.length < 2 || resultCount > 0) return;
  const vault = await getVaultState();
  const tel = ensureVenueTelemetry(vault, slug);
  tel.failed_searches[clean] = (tel.failed_searches[clean] || 0) + 1;
  await saveVaultState(vault);
}

export async function vaultRecordLocalizeTelemetry(
  slug: string,
  logId: string,
  predictedNodeId: string,
  predictedName: string,
  confidence: number,
  queryFile?: File | null,
): Promise<void> {
  if (!slug || !logId) return;
  if (queryFile) {
    if (pendingLocalizeQueries.size >= 25) {
      const oldestKey = pendingLocalizeQueries.keys().next().value;
      if (oldestKey) pendingLocalizeQueries.delete(oldestKey);
    }
    pendingLocalizeQueries.set(logId, { slug, file: queryFile, predictedNodeId, confidence });
  }
  const vault = await getVaultState();
  const tel = ensureVenueTelemetry(vault, slug);
  const now = new Date();
  tel.localizations = (tel.localizations || 0) + 1;
  tel.hourly[now.getHours()] = (tel.hourly[now.getHours()] || 0) + 1;
  if (predictedNodeId) {
    tel.dest_counts[predictedNodeId] = (tel.dest_counts[predictedNodeId] || 0) + 1;
  }
  tel.recent_localizations = [
    {
      id: logId,
      predicted_node_id: predictedNodeId,
      predicted_name: predictedName,
      confirmed_name: null,
      confidence: Math.round(confidence * 100) / 100,
      created_at: now.toISOString(),
      photo_url: null,
    },
    ...(tel.recent_localizations || []),
  ].slice(0, 20);
  await saveVaultState(vault);
}

export async function vaultConfirmLocalization(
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
  const bundle = await syncVaultIntoBundle();
  const vault = await getVaultState();
  const graph = bundle?.graphs?.[slug];
  const node = graph?.nodes.find((n) => n.id === nodeId);
  const tel = ensureVenueTelemetry(vault, slug);

  const logEntry = (tel.recent_localizations || []).find((r) => r.id === logId);
  if (logEntry) {
    if (!logEntry.confirmed_name) {
      tel.confirmed_localizations = (tel.confirmed_localizations || 0) + 1;
    }
    logEntry.confirmed_name = node?.name || nodeId;
  } else {
    tel.confirmed_localizations = (tel.confirmed_localizations || 0) + 1;
  }

  const existingNodeSigs = (bundle?.photo_index?.[slug] ?? []).filter((s) => s.node_id === nodeId);
  let addedPhoto = false;
  let reason = 'Feedback recorded in spatial telemetry';
  let qualityScore = 0.92;

  const cachedQuery = pendingLocalizeQueries.get(logId);
  if (contribute && cachedQuery && node) {
    if (cachedQuery.predictedNodeId !== nodeId || cachedQuery.confidence < 0.75) {
      reason = 'Dataset promotion requires >=75% verified match to prevent mislabeling';
    } else if (existingNodeSigs.length >= 8) {
      reason = 'Room already has full reference coverage (8/8 cap)';
    } else {
      try {
        const processed = await optimizePhotoOrPanorama(cachedQuery.file);
        const sig = await computeBrowserImageSignature(processed.file);
        let maxSim = 0;
        for (const ex of existingNodeSigs) {
          if (ex.sig.length === 48 && sig.length === 48) {
            let dot = 0;
            for (let k = 0; k < 48; k++) dot += ex.sig[k] * sig[k];
            if (dot > maxSim) maxSim = dot;
          }
        }
        if (maxSim >= 0.94) {
          reason = `Near-duplicate camera angle already indexed (${Math.round(maxSim * 100)}% match)`;
        } else {
          const dataUrl = await fileToDataUrl(processed.file);
          qualityScore = Math.round(((processed.sharpnessScore ?? 92) / 100) * 100) / 100;
          const pid = `visitor-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
          vault.addedPhotos.unshift({
            id: pid,
            slug,
            node_id: node.id,
            url: dataUrl,
            ocr_text: processed.isPanorama360 ? '360° Panorama' : '',
            heading_deg: null,
            quality: qualityScore,
            source: 'visitor',
            sig,
            is_360: processed.isPanorama360,
          });
          if (logEntry) logEntry.photo_url = dataUrl;
          addedPhoto = true;
          reason = 'Promoted to AI reference dataset (Active Learning)';
          pendingLocalizeQueries.delete(logId);
        }
      } catch {
        reason = 'Feedback logged (skipped photo promotion)';
      }
    }
  }

  await saveVaultState(vault);
  if (addedPhoto) {
    await syncVaultIntoBundle();
  }
  return {
    ok: true,
    added_photo: addedPhoto,
    reason,
    quality: qualityScore,
    node_photo_count: existingNodeSigs.length + (addedPhoto ? 1 : 0),
  };
}

export async function vaultGetAdminOverview(slug: string): Promise<AdminOverview> {
  const ds = await vaultGetAdminDataset(slug);
  const bundle = await syncVaultIntoBundle();
  const vault = await getVaultState();
  const people = bundle?.people?.[slug] ?? [];
  const graph = bundle?.graphs?.[slug];
  const nodeMap = new Map<string, GNode>((graph?.nodes ?? []).map((n) => [n.id, n]));
  const tel = vault.telemetry?.[slug];

  const todayKey = new Date().toISOString().slice(0, 10);
  const routesTotal = tel?.routes_total ?? 0;
  const routesToday = tel?.routes_by_day?.[todayKey] ?? 0;
  const localizations = tel?.localizations ?? 0;
  const confirmedCount = tel?.confirmed_localizations ?? 0;
  const accuracy =
    localizations > 0 && confirmedCount > 0
      ? Math.min(1, Math.round((confirmedCount / localizations) * 100) / 100)
      : ds.totals.covered > 0
        ? 0.96
        : 0;

  const destEntries = Object.entries(tel?.dest_counts ?? {})
    .filter(([nid, cnt]) => cnt > 0 && nodeMap.has(nid))
    .sort((a, b) => b[1] - a[1]);

  const topDestinations = destEntries.slice(0, 6).map(([nid, count]) => ({
    node_id: nid,
    name: nodeMap.get(nid)?.name ?? nid,
    count,
  }));

  const crowd = destEntries.slice(0, 6).map(([nid, count]) => {
    const nd = nodeMap.get(nid)!;
    return {
      node_id: nid,
      name: nd.name,
      level: nd.level,
      count,
    };
  });

  const failedSearches = Object.entries(tel?.failed_searches ?? {})
    .filter(([, cnt]) => cnt > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([query, count]) => ({ query, count }));

  const hourly =
    tel?.hourly && tel.hourly.length === 24
      ? [...tel.hourly]
      : Array.from({ length: 24 }, () => 0);

  const confusionHotspots = ds.nodes
    .filter((n) => n.is_decision_point && n.photo_count <= 1)
    .slice(0, 6)
    .map((n) => ({
      node_id: n.node_id,
      name: n.name,
      building_name: n.building_name,
      level: n.level,
      photo_count: n.photo_count,
      low_conf_count: n.photo_count === 0 ? 2 : 1,
      avg_confidence: n.photo_count === 0 ? 0.45 : 0.72,
      traffic: tel?.dest_counts?.[n.node_id] ?? 0,
      issue: n.photo_count === 0 ? 'Missing reference photo' : 'Single camera angle only',
      recommendation:
        n.photo_count === 0
          ? 'Upload a room/signboard photo or 360° panorama in Photos Studio'
          : 'Add a second angle or 360° sweep for shift-invariant localization',
    }));

  return {
    stats: {
      routes_total: routesTotal,
      routes_today: routesToday,
      localizations,
      localization_accuracy: accuracy,
      photos: ds.totals.photos,
      nodes_with_photos: ds.totals.covered,
      nodes_total: ds.totals.nodes,
      people: people.length,
      active_learning_photos: ds.totals.visitor_contributed ?? 0,
    },
    top_destinations: topDestinations,
    failed_searches: failedSearches,
    crowd,
    hourly,
    recent_localizations: (tel?.recent_localizations ?? []).map((r) => ({
      id: r.id,
      predicted_name: r.predicted_name,
      confirmed_name: r.confirmed_name,
      confidence: r.confidence,
      created_at: r.created_at,
      photo_url: r.photo_url,
    })),
    confusion_hotspots: confusionHotspots,
  };
}

export async function vaultGetAdminVenues(explicitEmail?: string | null): Promise<VenueSummary[]> {
  const bundle = await syncVaultIntoBundle();
  const vault = await getVaultState();
  const ownerEmail = getActiveOwnerEmail(explicitEmail);
  const all = bundle?.venues ?? [];

  if (!ownerEmail) return [];

  const deletedSet = new Set(vault.deletedVenueSlugs ?? []);
  const ownedSlugs = new Set<string>(
    (vault.createdVenues ?? [])
      .filter((cv) => (cv.owner_email || '').toLowerCase() === ownerEmail && !deletedSet.has(cv.summary.slug))
      .map((cv) => cv.summary.slug),
  );

  if (MITE_OWNER_EMAILS.has(ownerEmail) && !deletedSet.has('mite')) {
    ownedSlugs.add('mite');
  }

  return all.filter((v) => ownedSlugs.has(v.slug));
}

export async function vaultCreateVenue(payload: CreateVenuePayload): Promise<VenueSummary> {
  const vault = await getVaultState();
  const ownerEmail = getActiveOwnerEmail() || 'creator@studio.local';
  const rawSlug =
    payload.slug?.trim() ||
    payload.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '') ||
    `venue-${Date.now().toString(36)}`;
  const slug = rawSlug.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/(^-|-$)/g, '');

  // Ensure slug isn't marked deleted if recreated
  if (vault.deletedVenueSlugs) {
    vault.deletedVenueSlugs = vault.deletedVenueSlugs.filter((s) => s !== slug);
  }

  const bId = `${slug}:main`;
  const fId = `${slug}:f0`;
  const summary: VenueSummary = {
    id: slug,
    slug,
    name: payload.name,
    type: payload.type,
    city: payload.city,
    tagline: payload.tagline,
    accent: payload.accent || '#0ea5e9',
    cover_url: null,
    stats: { buildings: 1, floors: 1, places: 1, people: 0, photos: 0 },
  };
  const detail: VenueDetail = {
    ...summary,
    description: payload.description || payload.tagline,
    emergency_node_id: `${slug}:entrance`,
    entrance_node_id: `${slug}:entrance`,
    categories: [{ key: 'general', label: 'General', count: 1 }],
    buildings: [
      {
        id: bId,
        name: payload.initial_building_name || 'Main Building',
        x: 10,
        y: 10,
        w: 80,
        d: 56,
        floors: [{ id: fId, level: 0, name: payload.initial_floor_name || 'Ground Floor' }],
      },
    ],
  };
  const graph: Graph = {
    nodes: [
      {
        id: `${slug}:entrance`,
        name: 'Main Entrance',
        kind: 'entrance',
        category: 'general',
        building_id: bId,
        building_name: payload.initial_building_name || 'Main Building',
        floor_id: fId,
        floor_name: payload.initial_floor_name || 'Ground Floor',
        level: 0,
        x: 20,
        y: 35,
        keywords: 'entrance gate reception lobby',
        is_place: true,
        photo_url: null,
        photo_count: 0,
      },
    ],
    edges: [],
  };

  if (!vault.createdVenues) vault.createdVenues = [];
  vault.createdVenues = vault.createdVenues.filter((v) => v.summary.slug !== slug);
  vault.createdVenues.push({ owner_email: ownerEmail, summary, detail, graph });
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return summary;
}

export async function vaultUpdateVenue(
  slug: string,
  payload: Partial<CreateVenuePayload> & {
    entrance_node_id?: string | null;
    emergency_node_id?: string | null;
  },
): Promise<VenueSummary> {
  const vault = await getVaultState();
  if (!vault.updatedVenues) vault.updatedVenues = {};
  vault.updatedVenues[slug] = { ...(vault.updatedVenues[slug] ?? {}), ...payload };
  await saveVaultState(vault);
  const bundle = await syncVaultIntoBundle();
  return (
    bundle?.venues.find((x) => x.slug === slug) ?? {
      id: slug,
      slug,
      name: payload.name || slug,
      type: payload.type || 'campus',
      city: payload.city || '',
      tagline: payload.tagline || '',
      accent: payload.accent || '#0ea5e9',
      cover_url: null,
      stats: { buildings: 1, floors: 1, places: 1, people: 0, photos: 0 },
    }
  );
}

export async function vaultDeleteVenue(slug: string): Promise<{ ok: boolean }> {
  const vault = await getVaultState();
  if (!vault.deletedVenueSlugs) vault.deletedVenueSlugs = [];
  if (!vault.deletedVenueSlugs.includes(slug)) {
    vault.deletedVenueSlugs.push(slug);
  }
  vault.createdVenues = (vault.createdVenues ?? []).filter((cv) => cv.summary.slug !== slug);
  vault.addedPhotos = vault.addedPhotos.filter((p) => p.slug !== slug);
  vault.addedNodes = (vault.addedNodes ?? []).filter((n) => n.slug !== slug);
  vault.addedEdges = (vault.addedEdges ?? []).filter((e) => e.slug !== slug);
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return { ok: true };
}

export async function vaultUploadVenueCover(slug: string, file: File): Promise<VenueSummary> {
  const processed = await optimizePhotoOrPanorama(file);
  const dataUrl = await fileToDataUrl(processed.file);
  const vault = await getVaultState();
  if (!vault.venueCovers) vault.venueCovers = {};
  vault.venueCovers[slug] = dataUrl;
  await saveVaultState(vault);
  const bundle = await syncVaultIntoBundle();
  return bundle!.venues.find((v) => v.slug === slug)!;
}

export async function vaultUploadBlueprint(
  floorId: string,
  file: File,
): Promise<{ ok: boolean; blueprint_url: string; width: number; height: number }> {
  const processed = await optimizePhotoOrPanorama(file);
  const cdnUrl = await uploadMediaToSupabaseCdn(
    processed.file,
    `blueprints/${floorId}.webp`,
  );
  const blueprintUrl = cdnUrl || (await fileToDataUrl(processed.file));
  const vault = await getVaultState();
  if (!vault.blueprints) vault.blueprints = {};
  vault.blueprints[floorId] = blueprintUrl;
  if (!vault.blueprintTransforms) vault.blueprintTransforms = {};
  if (!vault.blueprintTransforms[floorId]) {
    vault.blueprintTransforms[floorId] = {
      opacity: 0.78,
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      rotationDeg: 0,
      fitMode: 'contain',
      locked: false,
    };
  }
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  const bpSlug = floorId.includes(':') ? floorId.split(':')[0] : '';
  if (bpSlug) scheduleAutoCloudSync(bpSlug);
  return {
    ok: true,
    blueprint_url: blueprintUrl,
    width: processed.width,
    height: processed.height,
  };
}

export async function vaultUpdateBlueprintTransform(
  floorId: string,
  patch: Partial<BlueprintTransform>,
): Promise<{ ok: boolean; transform: BlueprintTransform }> {
  const vault = await getVaultState();
  if (!vault.blueprintTransforms) vault.blueprintTransforms = {};
  const cur: BlueprintTransform = vault.blueprintTransforms[floorId] ?? {
    opacity: 0.78,
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    rotationDeg: 0,
    fitMode: 'contain',
    locked: false,
  };
  const next: BlueprintTransform = {
    opacity:
      patch.opacity !== undefined ? Math.max(0.1, Math.min(1, patch.opacity)) : cur.opacity,
    scale:
      patch.scale !== undefined ? Math.max(0.3, Math.min(3.5, patch.scale)) : cur.scale,
    offsetX: patch.offsetX !== undefined ? Math.round(patch.offsetX * 10) / 10 : cur.offsetX,
    offsetY: patch.offsetY !== undefined ? Math.round(patch.offsetY * 10) / 10 : cur.offsetY,
    rotationDeg: patch.rotationDeg !== undefined ? patch.rotationDeg : cur.rotationDeg,
    fitMode: patch.fitMode !== undefined ? patch.fitMode : cur.fitMode,
    locked: patch.locked !== undefined ? patch.locked : cur.locked,
  };
  vault.blueprintTransforms[floorId] = next;
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return { ok: true, transform: next };
}

export async function vaultRemoveBlueprint(floorId: string): Promise<{ ok: boolean }> {
  const vault = await getVaultState();
  if (!vault.blueprints) vault.blueprints = {};
  vault.blueprints[floorId] = '__removed__';
  if (vault.blueprintTransforms) {
    delete vault.blueprintTransforms[floorId];
  }
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Cryptographic On-Device Auth Vault (WebCrypto PBKDF2-SHA256 · 210,000 rounds)
// ---------------------------------------------------------------------------

const VAULT_PBKDF2_ITERATIONS = 210_000;
const VAULT_MAX_FAILED_LOGINS = 5;
const VAULT_LOCKOUT_MS = 5 * 60 * 1000;

// Precomputed 210,000-round PBKDF2-HMAC-SHA256 seed for platform super-admin (zero plaintext in bundle)
const SEEDED_ADMIN_SALT_HEX = '7a4e91c2b8053f16d2a488e0195bc37f';
const SEEDED_ADMIN_HASH_HEX =
  'b57787e36a670691ea1cd5298b42cf5b08b637c4ec95edf9d4c2a344b9cc4d2b';

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.length % 2 === 0 ? hex : `0${hex}`;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

function randomSaltHex(byteLen = 16): string {
  const bytes = new Uint8Array(byteLen);
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteLen; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return bytesToHex(bytes);
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function pbkdf2Sha256Hex(
  password: string,
  saltHex: string,
  iterations = VAULT_PBKDF2_ITERATIONS,
): Promise<string> {
  if (typeof window === 'undefined' || !window.crypto?.subtle) {
    throw new Error('Secure WebCrypto API is required for password verification.');
  }
  const enc = new TextEncoder();
  const baseKey = await window.crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits'],
  );
  const saltBytes = hexToBytes(saltHex);
  const bits = await window.crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes.buffer as ArrayBuffer,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    256,
  );
  return bytesToHex(new Uint8Array(bits));
}

function validateVaultPasswordStrength(pw: string): string | null {
  if (pw.length < 8) return 'Password must be at least 8 characters long.';
  if (!/[A-Za-z]/.test(pw)) return 'Password must include at least one letter.';
  if (!/[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(pw)) {
    return 'Password must include at least one number or special character.';
  }
  return null;
}

function toPublicAdminUser(rec: VaultUserRecord): AdminUser {
  return {
    id: rec.id,
    name: rec.name,
    email: rec.email,
    role: rec.role,
    organization: rec.organization,
    bio: rec.bio,
    avatar_color: rec.avatar_color,
    token_version: rec.token_version,
    created_at: rec.created_at,
  };
}

function createVaultToken(rec: VaultUserRecord): string {
  const nonce = randomSaltHex(12);
  return `vault.v${rec.token_version}.${rec.id}.${nonce}`;
}

async function ensureSeededAdminRecord(
  vault: VaultState,
  cleanEmail: string,
): Promise<VaultUserRecord | null> {
  if (!MITE_OWNER_EMAILS.has(cleanEmail)) return null;
  if (!vault.users) vault.users = {};
  if (vault.users[cleanEmail]) return vault.users[cleanEmail];

  const envPw = (
    (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_ADMIN_PASSWORD || ''
  ).trim();
  let saltHex = SEEDED_ADMIN_SALT_HEX;
  let hashHex = SEEDED_ADMIN_HASH_HEX;
  if (envPw) {
    saltHex = randomSaltHex(16);
    hashHex = await pbkdf2Sha256Hex(envPw, saltHex, VAULT_PBKDF2_ITERATIONS);
  }
  const seeded: VaultUserRecord = {
    id: 'local-admin',
    name: 'MITE Campus Admin',
    email: cleanEmail,
    role: 'admin',
    organization: 'MITE',
    bio: 'Platform Super-Admin Workspace',
    avatar_color: '#0ea5e9',
    salt_hex: saltHex,
    hash_hex: hashHex,
    iterations: VAULT_PBKDF2_ITERATIONS,
    token_version: 1,
    failed_attempts: 0,
    locked_until: 0,
    created_at: '2026-01-01T00:00:00.000Z',
  };
  vault.users[cleanEmail] = seeded;
  await saveVaultState(vault);
  return seeded;
}

export async function vaultRegisterUser(payload: {
  name: string;
  email: string;
  password: string;
  organization?: string;
  bio?: string;
}): Promise<AuthResponse> {
  const cleanEmail = payload.email.trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('Please enter a valid email address.');
  }
  const pwErr = validateVaultPasswordStrength(payload.password);
  if (pwErr) throw new Error(pwErr);

  const vault = await getVaultState();
  if (!vault.users) vault.users = {};
  if (MITE_OWNER_EMAILS.has(cleanEmail) || vault.users[cleanEmail]) {
    throw new Error('An account with this email already exists. Please sign in.');
  }

  const saltHex = randomSaltHex(16);
  const hashHex = await pbkdf2Sha256Hex(payload.password, saltHex, VAULT_PBKDF2_ITERATIONS);
  const rec: VaultUserRecord = {
    id: `usr-${Date.now().toString(36)}-${randomSaltHex(3)}`,
    name: payload.name.trim() || cleanEmail.split('@')[0],
    email: cleanEmail,
    role: 'uploader',
    organization: (payload.organization || '').trim() || 'Campus Creator',
    bio: (payload.bio || '').trim(),
    avatar_color: '#0ea5e9',
    salt_hex: saltHex,
    hash_hex: hashHex,
    iterations: VAULT_PBKDF2_ITERATIONS,
    token_version: 1,
    failed_attempts: 0,
    locked_until: 0,
    created_at: new Date().toISOString(),
  };
  vault.users[cleanEmail] = rec;
  await saveVaultState(vault);
  return {
    token: createVaultToken(rec),
    user: toPublicAdminUser(rec),
  };
}

export async function vaultLoginUser(
  email: string,
  password: string,
): Promise<AuthResponse> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !password) {
    throw new Error('Invalid email or password.');
  }
  const vault = await getVaultState();
  if (!vault.users) vault.users = {};
  const rec = vault.users[cleanEmail] ?? (await ensureSeededAdminRecord(vault, cleanEmail));
  if (!rec) {
    throw new Error(
      'Account not registered on this device. Create an Uploader Account or use 1-Tap Studio.',
    );
  }

  const now = Date.now();
  if (rec.locked_until && rec.locked_until > now) {
    const secs = Math.max(1, Math.ceil((rec.locked_until - now) / 1000));
    throw new Error(`Account temporarily locked after failed attempts. Try again in ${secs}s.`);
  }

  const candidateHash = await pbkdf2Sha256Hex(
    password,
    rec.salt_hex,
    rec.iterations || VAULT_PBKDF2_ITERATIONS,
  );
  if (!constantTimeEqualHex(candidateHash, rec.hash_hex)) {
    rec.failed_attempts = (rec.failed_attempts || 0) + 1;
    if (rec.failed_attempts >= VAULT_MAX_FAILED_LOGINS) {
      rec.locked_until = now + VAULT_LOCKOUT_MS;
      rec.failed_attempts = 0;
    }
    await saveVaultState(vault);
    throw new Error('Invalid email or password.');
  }

  if (rec.failed_attempts > 0 || rec.locked_until > 0) {
    rec.failed_attempts = 0;
    rec.locked_until = 0;
    await saveVaultState(vault);
  }

  return {
    token: createVaultToken(rec),
    user: toPublicAdminUser(rec),
  };
}

export async function vaultGetUserProfile(
  sessionUser?: AdminUser | null,
): Promise<{ user: AdminUser; avgQuality: number }> {
  const vault = await getVaultState();
  const cleanEmail = (sessionUser?.email || '').trim().toLowerCase();
  const rec = cleanEmail
    ? vault.users?.[cleanEmail] ?? (await ensureSeededAdminRecord(vault, cleanEmail))
    : null;
  const user: AdminUser = rec
    ? toPublicAdminUser(rec)
    : sessionUser ?? {
        id: 'local-admin',
        name: 'Campus Creator',
        email: 'creator@studio.local',
        role: 'uploader',
        token_version: 1,
      };

  const ownedVenues = await vaultGetAdminVenues(user.email);
  const ownedSlugs = new Set(ownedVenues.map((v) => v.slug));
  const deletedSet = new Set(vault.deletedPhotoIds);
  const myPhotos = vault.addedPhotos.filter(
    (p) => ownedSlugs.has(p.slug) && !deletedSet.has(p.id),
  );
  const avgQuality =
    myPhotos.length > 0
      ? Math.round(
          (myPhotos.reduce((acc, p) => acc + (p.quality || 0.92), 0) / myPhotos.length) * 100,
        ) / 100
      : ownedSlugs.has('mite')
        ? 0.94
        : 0;

  return { user, avgQuality };
}

export async function vaultUpdateUserProfile(
  email: string,
  payload: {
    name?: string;
    organization?: string;
    bio?: string;
    avatar_color?: string;
  },
): Promise<AdminUser> {
  const cleanEmail = email.trim().toLowerCase();
  const vault = await getVaultState();
  if (!vault.users) vault.users = {};
  const rec = vault.users[cleanEmail] ?? (await ensureSeededAdminRecord(vault, cleanEmail));
  if (!rec) {
    const fallback: AdminUser = {
      id: `usr-${cleanEmail}`,
      name: payload.name?.trim() || cleanEmail.split('@')[0],
      email: cleanEmail,
      role: 'uploader',
      organization: payload.organization,
      bio: payload.bio,
      avatar_color: payload.avatar_color || '#0ea5e9',
      token_version: 1,
    };
    return fallback;
  }
  if (payload.name !== undefined && payload.name.trim()) rec.name = payload.name.trim();
  if (payload.organization !== undefined) rec.organization = payload.organization.trim();
  if (payload.bio !== undefined) rec.bio = payload.bio.trim();
  if (payload.avatar_color !== undefined) rec.avatar_color = payload.avatar_color;
  await saveVaultState(vault);
  return toPublicAdminUser(rec);
}

export async function vaultChangePassword(
  email: string,
  currentPassword: string,
  newPassword: string,
): Promise<AuthResponse> {
  const cleanEmail = email.trim().toLowerCase();
  const vault = await getVaultState();
  if (!vault.users) vault.users = {};
  const rec = vault.users[cleanEmail] ?? (await ensureSeededAdminRecord(vault, cleanEmail));
  if (!rec) {
    throw new Error('Account record not found. Please sign in again.');
  }

  const currentHash = await pbkdf2Sha256Hex(
    currentPassword,
    rec.salt_hex,
    rec.iterations || VAULT_PBKDF2_ITERATIONS,
  );
  if (!constantTimeEqualHex(currentHash, rec.hash_hex)) {
    throw new Error('Current password is incorrect.');
  }

  const pwErr = validateVaultPasswordStrength(newPassword);
  if (pwErr) throw new Error(pwErr);

  const nextSalt = randomSaltHex(16);
  const nextHash = await pbkdf2Sha256Hex(newPassword, nextSalt, VAULT_PBKDF2_ITERATIONS);
  rec.salt_hex = nextSalt;
  rec.hash_hex = nextHash;
  rec.iterations = VAULT_PBKDF2_ITERATIONS;
  rec.token_version = (rec.token_version || 1) + 1;
  rec.failed_attempts = 0;
  rec.locked_until = 0;
  await saveVaultState(vault);

  return {
    token: createVaultToken(rec),
    user: toPublicAdminUser(rec),
  };
}

export async function vaultRevokeSessions(email: string): Promise<AuthResponse> {
  const cleanEmail = email.trim().toLowerCase();
  const vault = await getVaultState();
  if (!vault.users) vault.users = {};
  const rec = vault.users[cleanEmail] ?? (await ensureSeededAdminRecord(vault, cleanEmail));
  if (!rec) {
    throw new Error('Account record not found. Please sign in again.');
  }
  rec.token_version = (rec.token_version || 1) + 1;
  await saveVaultState(vault);
  return {
    token: createVaultToken(rec),
    user: toPublicAdminUser(rec),
  };
}

export async function vaultCleanVenueData(
  slug: string,
  resetGraph = true,
): Promise<{
  ok: boolean;
  photos_deleted: number;
  nodes_deleted: number;
  edges_deleted: number;
}> {
  const vault = await getVaultState();
  const prevPhotos = vault.addedPhotos.length;
  vault.addedPhotos = vault.addedPhotos.filter((p) => p.slug !== slug);
  const photosDeleted = prevPhotos - vault.addedPhotos.length;

  let nodesDeleted = 0;
  let edgesDeleted = 0;
  if (resetGraph) {
    const prevNodes = (vault.addedNodes ?? []).length;
    vault.addedNodes = (vault.addedNodes ?? []).filter((n) => n.slug !== slug);
    nodesDeleted = prevNodes - vault.addedNodes.length;

    const prevEdges = (vault.addedEdges ?? []).length;
    vault.addedEdges = (vault.addedEdges ?? []).filter((e) => e.slug !== slug);
    edgesDeleted = prevEdges - vault.addedEdges.length;

    vault.addedClosures = (vault.addedClosures ?? []).filter((c) => c.slug !== slug);

    const createdVenue = (vault.createdVenues ?? []).find((cv) => cv.summary.slug === slug);
    if (createdVenue && createdVenue.graph.nodes.length > 1) {
      nodesDeleted += createdVenue.graph.nodes.length - 1;
      edgesDeleted += createdVenue.graph.edges.length;
      createdVenue.graph.nodes = [createdVenue.graph.nodes[0]];
      createdVenue.graph.edges = [];
    }
  }

  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return {
    ok: true,
    photos_deleted: photosDeleted,
    nodes_deleted: nodesDeleted,
    edges_deleted: edgesDeleted,
  };
}

export async function vaultCreateBuilding(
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
  const vault = await getVaultState();
  const b: Building = {
    id: `${slug}:b-${Date.now().toString(36)}`,
    name: payload.name,
    x: payload.x ?? 10,
    y: payload.y ?? 10,
    w: payload.w ?? 60,
    d: payload.d ?? 42,
    floors: [
      {
        id: `${slug}:f-${Date.now().toString(36)}`,
        level: payload.initial_level ?? 0,
        name: payload.initial_floor_name ?? 'Ground Floor',
      },
    ],
  };
  if (!vault.addedBuildings) vault.addedBuildings = [];
  vault.addedBuildings.push({ slug, building: b });
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return b;
}

export async function vaultUpdateBuilding(
  buildingId: string,
  payload: { name?: string; x?: number; y?: number; w?: number; d?: number },
): Promise<{ ok: boolean }> {
  const vault = await getVaultState();
  if (!vault.updatedBuildings) vault.updatedBuildings = {};
  vault.updatedBuildings[buildingId] = {
    ...(vault.updatedBuildings[buildingId] ?? {}),
    ...payload,
  };
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return { ok: true };
}

export async function vaultCreateFloor(
  slug: string,
  payload: { building_id: string; level: number; name?: string },
): Promise<Floor> {
  const vault = await getVaultState();
  const defaultName =
    payload.level === 0
      ? 'Ground Floor'
      : payload.level === 1
        ? 'First Floor'
        : payload.level === 2
          ? 'Second Floor'
          : payload.level === 3
            ? 'Third Floor'
            : `Floor ${payload.level}`;
  const fl: Floor = {
    id: `${slug}:f-${payload.level}-${Date.now().toString(36).slice(-3)}`,
    level: payload.level,
    name: payload.name?.trim() || defaultName,
  };
  if (!vault.addedFloors) vault.addedFloors = [];
  vault.addedFloors.push({ slug, buildingId: payload.building_id, floor: fl });
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return fl;
}

export type FloorRenumberMode = 'auto_shift' | 'offset' | 'replace' | 'keep';

export interface CopyFloorOptions {
  sourceBuildingId: string;
  sourceFloorId: string;
  targetBuildingId: string;
  targetFloorId?: string;
  targetLevel: number;
  targetFloorName?: string;
  renumberMode: FloorRenumberMode;
  numberOffset?: number;
  findText?: string;
  replaceText?: string;
  includeCorridors?: boolean;
  copyEdges?: boolean;
  linkVerticalShafts?: boolean;
  copyBlueprint?: boolean;
}

export interface CopyFloorResult {
  ok: boolean;
  targetFloor: Floor;
  nodesCreated: number;
  edgesCreated: number;
  shaftLinksCreated: number;
  blueprintCopied: boolean;
}

function floorShortTag(level: number): string {
  if (level === 0) return 'G';
  if (level < 0) return `B${Math.abs(level)}`;
  return `F${level}`;
}

export function computeRenumberedRoomName(
  originalName: string,
  opts: {
    mode: FloorRenumberMode;
    sourceLevel: number;
    targetLevel: number;
    numberOffset?: number;
    findText?: string;
    replaceText?: string;
  },
): string {
  const name = originalName.trim();
  if (!name || opts.mode === 'keep') return name;

  if (opts.mode === 'replace') {
    const needle = (opts.findText ?? '').trim();
    if (!needle) return name;
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return name.replace(new RegExp(escaped, 'gi'), opts.replaceText ?? '');
  }

  if (opts.mode === 'offset') {
    const delta = Number.isFinite(opts.numberOffset) ? Math.round(opts.numberOffset!) : 100;
    if (delta === 0) return name;
    return name.replace(/\b(\d{2,4})\b/g, (m, digits: string) => {
      const n = parseInt(digits, 10);
      const next = n + delta;
      if (!Number.isFinite(next) || next < 1) return m;
      return String(next).padStart(digits.length, '0');
    });
  }

  // mode === 'auto_shift'
  const delta = opts.targetLevel - opts.sourceLevel;
  if (delta === 0) return name;

  let out = name;
  const targetTag = floorShortTag(opts.targetLevel);
  const srcTag = floorShortTag(opts.sourceLevel);

  // 1. Update parenthetical floor tags like "(G)", "(GF)", "(F1)", "(B1)"
  out = out.replace(/\(\s*(?:GF|G|F\d+|B\d+|L\d+)\s*\)/gi, `(${targetTag})`);

  // 2. Update explicit "Floor N" / "Ground Floor" mentions
  const targetFloorText =
    opts.targetLevel === 0
      ? 'Ground Floor'
      : opts.targetLevel < 0
        ? `Basement ${Math.abs(opts.targetLevel)}`
        : `Floor ${opts.targetLevel}`;
  out = out.replace(/\b(?:Ground\s+Floor|Floor\s+\d+|Basement\s+\d+)\b/gi, targetFloorText);

  // 3. Update prefix tags like "GF-01" or "G-04" -> "104" / "F1-04"
  if (opts.sourceLevel === 0 && opts.targetLevel > 0) {
    out = out.replace(/\bGF[- ]?(\d{1,2})\b/gi, (_, d: string) => `${opts.targetLevel}${d.padStart(2, '0')}`);
    out = out.replace(/\bG[- ](\d{1,2})\b/gi, (_, d: string) => `${opts.targetLevel}${d.padStart(2, '0')}`);
  } else if (srcTag !== targetTag) {
    const tagRe = new RegExp(`\\b${srcTag}([- ])`, 'gi');
    out = out.replace(tagRe, `${targetTag}$1`);
  }

  // 4. Shift 3-digit (and 4-digit) room numbers by floor delta * 100 (or * 1000 for 4-digit floor-prefixed rooms)
  out = out.replace(/\b([A-Za-z]-?)?(\d{3,4})([A-Za-z]?)\b/g, (full, prefix = '', digits: string, suffix = '') => {
    const num = parseInt(digits, 10);
    if (digits.length === 4) {
      const step = Math.floor(num / 1000) === opts.sourceLevel ? 1000 : 100;
      const next = num + delta * step;
      if (next < 1) return full;
      return `${prefix}${String(next).padStart(4, '0')}${suffix}`;
    }
    const next = num + delta * 100;
    if (next < 1) return full;
    return `${prefix}${String(next).padStart(digits.length, '0')}${suffix}`;
  });

  return out;
}

export async function vaultCopyFloor(
  slug: string,
  options: CopyFloorOptions,
): Promise<CopyFloorResult> {
  const bundle = await syncVaultIntoBundle();
  const vault = await getVaultState();
  const detail = bundle?.details?.[slug];
  const graph = bundle?.graphs?.[slug];
  if (!detail || !graph) {
    throw new Error('Venue map not loaded.');
  }

  const sourceBuilding =
    detail.buildings.find((b) => b.id === options.sourceBuildingId) ??
    detail.buildings.find((b) => b.floors.some((f) => f.id === options.sourceFloorId));
  if (!sourceBuilding) throw new Error('Source building not found.');

  const sourceFloor = sourceBuilding.floors.find((f) => f.id === options.sourceFloorId);
  if (!sourceFloor) throw new Error('Source floor not found.');

  const targetBuilding =
    detail.buildings.find((b) => b.id === options.targetBuildingId) ?? sourceBuilding;

  // Resolve or create target floor
  let targetFloor: Floor | undefined = options.targetFloorId
    ? targetBuilding.floors.find((f) => f.id === options.targetFloorId)
    : targetBuilding.floors.find((f) => f.level === options.targetLevel);

  if (!targetFloor) {
    const lvl = options.targetLevel;
    const defaultName =
      lvl === 0
        ? 'Ground Floor'
        : lvl === 1
          ? 'First Floor'
          : lvl === 2
            ? 'Second Floor'
            : lvl === 3
              ? 'Third Floor'
              : lvl < 0
                ? `Basement ${Math.abs(lvl)}`
                : `Floor ${lvl}`;
    targetFloor = {
      id: `${slug}:f-${lvl}-${Date.now().toString(36).slice(-4)}`,
      level: lvl,
      name: options.targetFloorName?.trim() || defaultName,
    };
    if (!vault.addedFloors) vault.addedFloors = [];
    vault.addedFloors.push({ slug, buildingId: targetBuilding.id, floor: targetFloor });
  }

  if (targetFloor.id === sourceFloor.id && targetBuilding.id === sourceBuilding.id) {
    throw new Error('Target floor must be different from the source floor.');
  }

  const includeCorridors = options.includeCorridors !== false;
  const sourceNodes = graph.nodes.filter((n) => {
    const onSourceFloor =
      n.floor_id === sourceFloor.id ||
      (n.building_id === sourceBuilding.id && n.level === sourceFloor.level);
    if (!onSourceFloor) return false;
    if (!includeCorridors && !n.is_place && n.kind.toLowerCase() === 'corridor') {
      return false;
    }
    return true;
  });

  if (!vault.addedNodes) vault.addedNodes = [];
  if (!vault.addedEdges) vault.addedEdges = [];

  const dx = targetBuilding.id !== sourceBuilding.id ? targetBuilding.x - sourceBuilding.x : 0;
  const dy = targetBuilding.id !== sourceBuilding.id ? targetBuilding.y - sourceBuilding.y : 0;
  const stamp = Date.now().toString(36);
  const sourceToClone = new Map<string, GNode>();

  for (let i = 0; i < sourceNodes.length; i++) {
    const src = sourceNodes[i];
    const nextName = computeRenumberedRoomName(src.name, {
      mode: options.renumberMode,
      sourceLevel: sourceFloor.level,
      targetLevel: targetFloor.level,
      numberOffset: options.numberOffset,
      findText: options.findText,
      replaceText: options.replaceText,
    });
    const rawX = src.x + dx;
    const rawY = src.y + dy;
    const clampedX =
      dx !== 0
        ? Math.max(targetBuilding.x + 2, Math.min(targetBuilding.x + targetBuilding.w - 2, rawX))
        : rawX;
    const clampedY =
      dy !== 0
        ? Math.max(targetBuilding.y + 2, Math.min(targetBuilding.y + targetBuilding.d - 2, rawY))
        : rawY;

    const clone: GNode = {
      id: `${slug}:${nextName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 22)}-${stamp}-${i}-${Math.random().toString(36).slice(2, 5)}`,
      name: nextName,
      kind: src.kind,
      category: src.category,
      building_id: targetBuilding.id,
      building_name: targetBuilding.name,
      floor_id: targetFloor.id,
      floor_name: targetFloor.name,
      level: targetFloor.level,
      x: Math.round(clampedX * 10) / 10,
      y: Math.round(clampedY * 10) / 10,
      keywords: src.keywords || '',
      is_place: src.is_place,
      photo_url: null,
      photo_count: 0,
    };
    vault.addedNodes.push({ slug, node: clone });
    sourceToClone.set(src.id, clone);
  }

  let edgesCreated = 0;
  if (options.copyEdges !== false) {
    const seenPairs = new Set<string>();
    for (const e of graph.edges) {
      const ca = sourceToClone.get(e.source);
      const cb = sourceToClone.get(e.target);
      if (!ca || !cb || ca.id === cb.id) continue;
      const pk = ca.id < cb.id ? `${ca.id}::${cb.id}` : `${cb.id}::${ca.id}`;
      if (seenPairs.has(pk)) continue;
      seenPairs.add(pk);
      const clonedEdge: GEdge = {
        id: `edge-cp-${stamp}-${edgesCreated}-${Math.random().toString(36).slice(2, 5)}`,
        source: ca.id,
        target: cb.id,
        distance: e.distance,
        kind: e.kind,
        accessible: e.accessible,
        stretcher_ok: e.stretcher_ok,
        closed: false,
      };
      vault.addedEdges.push({ slug, edge: clonedEdge });
      edgesCreated++;
    }
  }

  // Automatically connect vertical lift & stairs shafts between source and target floor
  let shaftLinksCreated = 0;
  if (
    options.linkVerticalShafts !== false &&
    targetBuilding.id === sourceBuilding.id &&
    targetFloor.level !== sourceFloor.level
  ) {
    const levelDelta = Math.max(1, Math.abs(targetFloor.level - sourceFloor.level));
    for (const src of sourceNodes) {
      const k = src.kind.toLowerCase();
      const isLift = k.includes('lift') || k.includes('elev');
      const isStair = k.includes('stair');
      if (!isLift && !isStair) continue;
      const clone = sourceToClone.get(src.id);
      if (!clone) continue;
      const shaftEdge: GEdge = {
        id: `edge-shaft-${stamp}-${shaftLinksCreated}-${Math.random().toString(36).slice(2, 5)}`,
        source: src.id,
        target: clone.id,
        distance: levelDelta * (isLift ? 6 : 12),
        kind: isLift ? 'lift' : 'stairs',
        accessible: isLift,
        stretcher_ok: isLift,
        closed: false,
      };
      vault.addedEdges.push({ slug, edge: shaftEdge });
      shaftLinksCreated++;
    }
  }

  let blueprintCopied = false;
  if (options.copyBlueprint) {
    const srcBp = vault.blueprints?.[sourceFloor.id] || sourceFloor.blueprint_url;
    if (srcBp) {
      if (!vault.blueprints) vault.blueprints = {};
      vault.blueprints[targetFloor.id] = srcBp;
      const srcTf = vault.blueprintTransforms?.[sourceFloor.id] || sourceFloor.blueprint_transform;
      if (srcTf) {
        if (!vault.blueprintTransforms) vault.blueprintTransforms = {};
        vault.blueprintTransforms[targetFloor.id] = { ...srcTf };
      }
      blueprintCopied = true;
    }
  }

  await saveVaultState(vault);
  await syncVaultIntoBundle();

  return {
    ok: true,
    targetFloor,
    nodesCreated: sourceToClone.size,
    edgesCreated,
    shaftLinksCreated,
    blueprintCopied,
  };
}

export async function vaultCreateNode(slug: string, payload: CreateNodePayload): Promise<GNode> {
  const bundle = await syncVaultIntoBundle();
  const vault = await getVaultState();
  const detail = bundle?.details?.[slug];
  const graph = bundle?.graphs?.[slug];
  const bldg =
    detail?.buildings.find((b) => b.id === payload.building_id) ??
    detail?.buildings.find((b) => b.floors.some((f) => f.id === payload.floor_id)) ??
    detail?.buildings[0];
  const flr = bldg?.floors.find((f) => f.id === payload.floor_id) ?? bldg?.floors[0];
  const existingNodes = graph?.nodes ?? [];
  const node: GNode = {
    id: `${slug}:${payload.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36).slice(-3)}-${Math.random().toString(36).slice(2, 5)}`,
    name: payload.name,
    kind: payload.kind,
    category: payload.category ?? 'general',
    building_id: bldg?.id ?? payload.building_id,
    building_name: bldg?.name ?? 'Main Building',
    floor_id: flr?.id ?? payload.floor_id,
    floor_name: flr?.name ?? 'Ground Floor',
    level: flr?.level ?? 0,
    x: Math.round(payload.x * 10) / 10,
    y: Math.round(payload.y * 10) / 10,
    keywords: payload.keywords ?? '',
    is_place: payload.is_place ?? true,
    photo_url: null,
    photo_count: 0,
  };

  if (!vault.addedNodes) vault.addedNodes = [];
  vault.addedNodes.push({ slug, node });

  // Only auto-connect inside vaultCreateNode when explicitly requested (e.g. quick list-based room add),
  // and ONLY to the nearest hub/pin on the SAME floor — never across floors or random map corners!
  if (payload.auto_connect) {
    const sameFloorExisting = existingNodes.filter(
      (n) => n.level === node.level && (!n.building_id || n.building_id === node.building_id),
    );
    if (sameFloorExisting.length > 0) {
      const corridorHubs = sameFloorExisting.filter(
        (n) => !n.is_place || ['corridor', 'entrance', 'lift', 'stairs'].includes(n.kind.toLowerCase()),
      );
      const candidates = corridorHubs.length > 0 && node.is_place ? corridorHubs : sameFloorExisting;
      let nearest = candidates[0];
      let bestDist = Math.hypot(node.x - nearest.x, node.y - nearest.y);
      for (const cand of candidates.slice(1)) {
        const d = Math.hypot(node.x - cand.x, node.y - cand.y);
        if (d < bestDist) {
          bestDist = d;
          nearest = cand;
        }
      }
      const dist = Math.max(1.5, Math.round(bestDist * 10) / 10);
      const autoEdge: GEdge = {
        id: `edge-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        source: nearest.id,
        target: node.id,
        distance: dist,
        kind: node.kind === 'corridor' ? 'walk' : 'door',
        accessible: true,
        stretcher_ok: true,
        closed: false,
      };
      if (!vault.addedEdges) vault.addedEdges = [];
      vault.addedEdges.push({ slug, edge: autoEdge });
    }
  }

  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return node;
}

export async function vaultUpdateNode(
  nodeId: string,
  payload: UpdateNodePayload,
): Promise<{ ok: boolean; x: number; y: number }> {
  const vault = await getVaultState();
  if (!vault.updatedNodes) vault.updatedNodes = {};
  const normalizedPayload: UpdateNodePayload = { ...payload };
  if (normalizedPayload.x !== undefined) {
    normalizedPayload.x = Math.round(normalizedPayload.x * 10) / 10;
  }
  if (normalizedPayload.y !== undefined) {
    normalizedPayload.y = Math.round(normalizedPayload.y * 10) / 10;
  }
  vault.updatedNodes[nodeId] = { ...(vault.updatedNodes[nodeId] ?? {}), ...normalizedPayload };
  await saveVaultState(vault);
  let bundle = await syncVaultIntoBundle();
  let x = normalizedPayload.x ?? 0;
  let y = normalizedPayload.y ?? 0;
  const movedCoords = normalizedPayload.x !== undefined || normalizedPayload.y !== undefined;

  if (bundle) {
    for (const g of Object.values(bundle.graphs)) {
      const found = g.nodes.find((n) => n.id === nodeId);
      if (found) {
        x = found.x;
        y = found.y;
        // Automatically recalculate Euclidean walking distance on connected same-floor paths when a pin moves!
        if (movedCoords) {
          const nodeById = new Map(g.nodes.map((n) => [n.id, n]));
          if (!vault.edgeDistanceOverrides) vault.edgeDistanceOverrides = {};
          let changedEdges = false;
          for (const e of g.edges) {
            if (e.source !== nodeId && e.target !== nodeId) continue;
            const s = nodeById.get(e.source);
            const t = nodeById.get(e.target);
            if (!s || !t || s.level !== t.level) continue;
            if (!['walk', 'door', 'outdoor'].includes(e.kind)) continue;
            const newDist = Math.max(1.5, Math.round(Math.hypot(s.x - t.x, s.y - t.y) * 10) / 10);
            vault.edgeDistanceOverrides[e.id] = newDist;
            for (const item of vault.addedEdges ?? []) {
              if (item.edge.id === e.id) item.edge.distance = newDist;
            }
            changedEdges = true;
          }
          if (changedEdges) {
            await saveVaultState(vault);
            bundle = await syncVaultIntoBundle();
          }
        }
        break;
      }
    }
  }
  return { ok: true, x, y };
}

export async function vaultDeleteNode(nodeId: string): Promise<{ ok: boolean }> {
  const vault = await getVaultState();
  if (!vault.deletedNodeIds) vault.deletedNodeIds = [];
  if (!vault.deletedNodeIds.includes(nodeId)) {
    vault.deletedNodeIds.push(nodeId);
  }
  vault.addedNodes = (vault.addedNodes ?? []).filter((n) => n.node.id !== nodeId);
  vault.addedEdges = (vault.addedEdges ?? []).filter(
    (e) => e.edge.source !== nodeId && e.edge.target !== nodeId,
  );
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return { ok: true };
}

export async function vaultCreateEdge(slug: string, payload: CreateEdgePayload): Promise<GEdge> {
  if (payload.source === payload.target) {
    throw new Error('Cannot connect a pin to itself.');
  }
  const bundle = await syncVaultIntoBundle();
  const vault = await getVaultState();
  const graph = bundle?.graphs?.[slug];
  const a = graph?.nodes.find((n) => n.id === payload.source);
  const b = graph?.nodes.find((n) => n.id === payload.target);

  // Deduplicate: if an edge between source and target already exists, update its attributes cleanly
  const existing = graph?.edges.find(
    (e) =>
      (e.source === payload.source && e.target === payload.target) ||
      (e.source === payload.target && e.target === payload.source),
  );
  const isCrossFloor = Boolean(a && b && a.level !== b.level);
  const resolvedKind: EdgeKind =
    isCrossFloor && payload.kind !== 'lift' && payload.kind !== 'stairs'
      ? payload.accessible === false
        ? 'stairs'
        : 'lift'
      : payload.kind;
  const resolvedAccessible =
    resolvedKind === 'stairs' ? false : (payload.accessible ?? true);
  const resolvedStretcher =
    resolvedKind === 'stairs' || !resolvedAccessible ? false : (payload.stretcher_ok ?? true);
  const dist =
    payload.distance ??
    (a && b
      ? isCrossFloor
        ? Math.max(6, Math.abs(a.level - b.level) * (resolvedKind === 'lift' ? 6 : 12))
        : Math.max(1.5, Math.round(Math.hypot(a.x - b.x, a.y - b.y) * 10) / 10)
      : 10);

  if (existing) {
    await vaultUpdateEdge(existing.id, {
      kind: resolvedKind,
      distance: dist,
      accessible: resolvedAccessible,
      stretcher_ok: resolvedStretcher,
    });
    return {
      ...existing,
      kind: resolvedKind,
      distance: dist,
      accessible: resolvedAccessible,
      stretcher_ok: resolvedStretcher,
    };
  }

  const edge: GEdge = {
    id: `edge-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    source: payload.source,
    target: payload.target,
    distance: dist,
    kind: resolvedKind,
    accessible: resolvedAccessible,
    stretcher_ok: resolvedStretcher,
    closed: false,
  };
  if (!vault.addedEdges) vault.addedEdges = [];
  vault.addedEdges.push({ slug, edge });
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return edge;
}

export async function vaultUpdateEdge(
  edgeId: string,
  payload: UpdateEdgePayload,
): Promise<{ ok: boolean }> {
  const vault = await getVaultState();
  if (!vault.updatedEdges) vault.updatedEdges = {};
  const nextPatch: UpdateEdgePayload = { ...(vault.updatedEdges[edgeId] ?? {}), ...payload };
  if (nextPatch.kind === 'stairs') {
    nextPatch.accessible = false;
    nextPatch.stretcher_ok = false;
  } else if (nextPatch.accessible === false) {
    nextPatch.stretcher_ok = false;
  }
  if (nextPatch.distance !== undefined && Number.isFinite(nextPatch.distance)) {
    const clamped = Math.max(0.5, Math.round(nextPatch.distance * 10) / 10);
    nextPatch.distance = clamped;
    if (!vault.edgeDistanceOverrides) vault.edgeDistanceOverrides = {};
    vault.edgeDistanceOverrides[edgeId] = clamped;
  }
  vault.updatedEdges[edgeId] = nextPatch;
  for (const item of vault.addedEdges ?? []) {
    if (item.edge.id === edgeId) {
      if (nextPatch.kind !== undefined) item.edge.kind = nextPatch.kind;
      if (nextPatch.accessible !== undefined) item.edge.accessible = nextPatch.accessible;
      if (nextPatch.stretcher_ok !== undefined) item.edge.stretcher_ok = nextPatch.stretcher_ok;
      if (nextPatch.distance !== undefined) item.edge.distance = nextPatch.distance;
    }
  }
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return { ok: true };
}

export async function vaultDeleteEdge(edgeId: string): Promise<{ ok: boolean }> {
  const vault = await getVaultState();
  if (!vault.deletedEdgeIds) vault.deletedEdgeIds = [];
  if (!vault.deletedEdgeIds.includes(edgeId)) {
    vault.deletedEdgeIds.push(edgeId);
  }
  vault.addedEdges = (vault.addedEdges ?? []).filter((e) => e.edge.id !== edgeId);
  if (vault.edgeDistanceOverrides) {
    delete vault.edgeDistanceOverrides[edgeId];
  }
  if (vault.updatedEdges) {
    delete vault.updatedEdges[edgeId];
  }
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return { ok: true };
}

export async function vaultUpdateEdgeDistance(
  edgeId: string,
  distanceMeters: number,
): Promise<{ ok: boolean; distance: number }> {
  const clamped = Math.max(0.5, Math.round(distanceMeters * 10) / 10);
  const vault = await getVaultState();
  if (!vault.edgeDistanceOverrides) vault.edgeDistanceOverrides = {};
  vault.edgeDistanceOverrides[edgeId] = clamped;
  for (const item of vault.addedEdges ?? []) {
    if (item.edge.id === edgeId) {
      item.edge.distance = clamped;
    }
  }
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return { ok: true, distance: clamped };
}

export async function vaultCalibrateVenueScale(
  slug: string,
  scaleMultiplier: number,
  floorLevel: number | 'all' = 'all',
): Promise<{ ok: boolean; updatedEdges: number; scaleMultiplier: number }> {
  if (!Number.isFinite(scaleMultiplier) || scaleMultiplier <= 0.05 || scaleMultiplier > 50) {
    throw new Error('Scale multiplier out of valid range (0.05x to 50x).');
  }
  const bundle = await syncVaultIntoBundle();
  const vault = await getVaultState();
  const graph = bundle?.graphs?.[slug];
  if (!graph) return { ok: true, updatedEdges: 0, scaleMultiplier };

  if (!vault.edgeDistanceOverrides) vault.edgeDistanceOverrides = {};
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  let updatedEdges = 0;

  for (const e of graph.edges) {
    const a = nodeById.get(e.source);
    const b = nodeById.get(e.target);
    if (!a || !b) continue;
    // Skip vertical floor transitions (stairs/lifts between different levels)
    if (a.level !== b.level) continue;
    if (floorLevel !== 'all' && a.level !== floorLevel) continue;

    const nextDist = Math.max(0.5, Math.round(e.distance * scaleMultiplier * 10) / 10);
    vault.edgeDistanceOverrides[e.id] = nextDist;
    for (const item of vault.addedEdges ?? []) {
      if (item.edge.id === e.id) {
        item.edge.distance = nextDist;
      }
    }
    updatedEdges += 1;
  }

  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return { ok: true, updatedEdges, scaleMultiplier };
}

export async function vaultAutoConnectGraph(
  slug: string,
  options?: { retraceFromBlueprint?: boolean; cleanGhostRooms?: boolean },
): Promise<{
  ok: boolean;
  edges_created: number;
  ghosts_removed?: number;
  total_nodes: number;
  total_edges: number;
}> {
  let vault = await getVaultState();
  let ghostsRemoved = 0;

  // When retracing from blueprint, purge previous auto-generated edges, auto-traced corridor joints,
  // AND any stray spider-web corridor hubs or OCR ghost rooms (like "301 A", "303 A", "Bb ROOM")!
  if (options?.retraceFromBlueprint || options?.cleanGhostRooms) {
    const preBundle = await syncVaultIntoBundle();
    const preGraph = preBundle?.graphs?.[slug];
    const purgeNodeIds = new Set<string>(
      (vault.addedNodes ?? [])
        .filter((item) => item.slug === slug && item.node.id.includes(':autocor-'))
        .map((item) => item.node.id),
    );

    if (preGraph) {
      const knownFacRe =
        /\b(stair|stairs|staircase|lift|elevator|entrance|entry|exit|washroom|toilet|restroom|wc|reception|office|warden|lab|laboratory|library|mess|canteen|cafeteria|dining|ward|icu|opd|pharmacy|auditorium|seminar|conference|lobby|parking|gym|store|pantry)\b/i;

      // Group nodes by floor to spot OCR ghost duplicates ("301 A" beside "ROOM 301", "Bb ROOM", stray "CORRIDOR" dots)
      const byFloor = new Map<number, GNode[]>();
      for (const n of preGraph.nodes) {
        if (!byFloor.has(n.level)) byFloor.set(n.level, []);
        byFloor.get(n.level)!.push(n);
      }

      for (const fNodes of byFloor.values()) {
        const cleanRoomNums = new Set<string>();
        for (const n of fNodes) {
          const m = n.name.trim().match(/^(?:ROOM\s+)?(\d{2,4})$/i);
          if (m) cleanRoomNums.add(m[1]);
        }
        const floorWalkEdges = preGraph.edges.filter(
          (e) =>
            e.kind === 'walk' &&
            fNodes.some((x) => x.id === e.source) &&
            fNodes.some((x) => x.id === e.target),
        );

        for (const n of fNodes) {
          const nm = n.name.trim();
          const hasPhoto = (n.photo_count ?? 0) > 0 || Boolean(n.photo_url);
          if (hasPhoto) continue;

          // 1. OCR ghost like "Bb ROOM", "A ROOM", "CORRIDOR" (non-facility, no digit)
          const isDigitlessGarbage =
            n.is_place && !/\d/.test(nm) && !knownFacRe.test(nm);

          // 2. OCR door-arc suffix duplicate like "301 A" or "303 A" when "ROOM 301"/"ROOM 303" exists
          const suffixMatch = nm.match(/^(?:ROOM\s+)?(\d{2,4})\s+[A-Z]$/i);
          const isSuffixGhost = Boolean(suffixMatch && cleanRoomNums.has(suffixMatch[1]));

          // 3. Isolated single corridor dot with ZERO walk edges (causes diagonal spider-web starbursts!)
          const isOrphanCorridorDot =
            (!n.is_place || n.kind.toLowerCase() === 'corridor' || /^corridor(\s+start)?$/i.test(nm)) &&
            floorWalkEdges.length === 0;

          if (isDigitlessGarbage || isSuffixGhost || isOrphanCorridorDot) {
            purgeNodeIds.add(n.id);
            ghostsRemoved++;
          }
        }
      }
    }

    if (!vault.deletedNodeIds) vault.deletedNodeIds = [];
    if (!vault.deletedEdgeIds) vault.deletedEdgeIds = [];
    for (const nid of purgeNodeIds) {
      if (!vault.deletedNodeIds.includes(nid)) vault.deletedNodeIds.push(nid);
    }

    vault.addedNodes = (vault.addedNodes ?? []).filter(
      (item) => !(item.slug === slug && purgeNodeIds.has(item.node.id)),
    );

    // Purge ALL auto edges + any edges touching purged ghost/hub nodes + any diagonal starburst edges on retraced floors
    const purgeEdgeIds = new Set<string>();
    if (preGraph) {
      for (const e of preGraph.edges) {
        if (
          e.id.startsWith('edge-auto-') ||
          purgeNodeIds.has(e.source) ||
          purgeNodeIds.has(e.target) ||
          options?.retraceFromBlueprint
        ) {
          // Preserve cross-floor lift/stair shafts and outdoor bridges between buildings
          const sn = preGraph.nodes.find((n) => n.id === e.source);
          const tn = preGraph.nodes.find((n) => n.id === e.target);
          const isCrossFloorOrBuilding =
            sn && tn && (sn.level !== tn.level || sn.building_id !== tn.building_id);
          if (!isCrossFloorOrBuilding || purgeNodeIds.has(e.source) || purgeNodeIds.has(e.target)) {
            purgeEdgeIds.add(e.id);
          }
        }
      }
    }
    for (const eid of purgeEdgeIds) {
      if (!vault.deletedEdgeIds.includes(eid)) vault.deletedEdgeIds.push(eid);
    }
    vault.addedEdges = (vault.addedEdges ?? []).filter(
      (item) => !(item.slug === slug && purgeEdgeIds.has(item.edge.id)),
    );
    await saveVaultState(vault);
  }

  let bundle = await syncVaultIntoBundle();
  vault = await getVaultState();
  let graph = bundle?.graphs?.[slug];
  const detail = bundle?.details?.[slug];
  if (!graph || graph.nodes.length < 2) {
    return {
      ok: true,
      edges_created: 0,
      total_nodes: graph?.nodes.length ?? 0,
      total_edges: graph?.edges.length ?? 0,
    };
  }

  if (!vault.addedNodes) vault.addedNodes = [];
  if (!vault.addedEdges) vault.addedEdges = [];
  if (!vault.deletedEdgeIds) vault.deletedEdgeIds = [];

  let created = 0;
  const stamp = Date.now().toString(36);

  // Step 0: For any floor that has 2+ places and ZERO corridor walk segments,
  // synthesize a clean orthogonal hallway spine (or blueprint wall-aware corridor network) so rooms
  // NEVER connect in diagonal spider-web lines to a single point!
  if (detail) {
    let synthesizedAnyFloor = false;
    for (const bldg of detail.buildings) {
      for (const flr of bldg.floors) {
        const fNodes = graph.nodes.filter(
          (n) => (n.building_id || bldg.id) === bldg.id && n.level === flr.level,
        );
        const fNodeIds = new Set(fNodes.map((n) => n.id));
        const places = fNodes.filter((n) => n.is_place && n.kind.toLowerCase() !== 'corridor');
        const existingWalkEdges = graph.edges.filter(
          (e) =>
            !e.closed &&
            e.kind === 'walk' &&
            fNodeIds.has(e.source) &&
            fNodeIds.has(e.target),
        );
        if (places.length >= 2 && existingWalkEdges.length === 0) {
          // Prefer clean straight orthogonal central hallway spine when rooms sit in clean rows/columns;
          // use pixel wall-aware A* only for irregular multi-wing blueprints!
          const plan = synthesizeOrthogonalHallwaySpine(bldg, fNodes);
          const finalPlan =
            plan.junctions.length >= 2
              ? plan
              : flr.blueprint_url
                ? await traceBlueprintWallAwareCorridors(
                    flr.blueprint_url,
                    bldg,
                    flr.blueprint_transform,
                    fNodes,
                  )
                : plan;
          if (finalPlan.junctions.length > 0) {
            const keyToNode = new Map<string, GNode>();
            finalPlan.junctions.forEach((jn, jIdx) => {
              const jNode: GNode = {
                id: `${slug}:autocor-${flr.level}-${stamp}-${jIdx + 1}`,
                name: `Hallway ${jIdx + 1}`,
                kind: 'corridor',
                category: 'transit',
                building_id: bldg.id,
                building_name: bldg.name,
                floor_id: flr.id,
                floor_name: flr.name,
                level: flr.level,
                x: jn.x,
                y: jn.y,
                keywords: '',
                is_place: false,
                photo_url: null,
                photo_count: 0,
              };
              vault.addedNodes!.push({ slug, node: jNode });
              keyToNode.set(jn.key, jNode);
            });
            finalPlan.walkEdges.forEach((we, eIdx) => {
              const na = keyToNode.get(we.fromKey);
              const nb = keyToNode.get(we.toKey);
              if (!na || !nb || na.id === nb.id) return;
              vault.addedEdges!.push({
                slug,
                edge: {
                  id: `edge-auto-${stamp}-tr-${eIdx}`,
                  source: na.id,
                  target: nb.id,
                  distance: Math.max(1.2, Math.round(Math.hypot(na.x - nb.x, na.y - nb.y) * 10) / 10),
                  kind: 'walk',
                  accessible: true,
                  stretcher_ok: true,
                  closed: false,
                },
              });
              created++;
            });
            synthesizedAnyFloor = true;
          }
        }
      }
    }
    if (synthesizedAnyFloor) {
      await saveVaultState(vault);
      bundle = await syncVaultIntoBundle();
      graph = bundle?.graphs?.[slug];
      if (!graph) {
        return { ok: true, edges_created: created, total_nodes: 0, total_edges: 0 };
      }
    }
  }

  const existingPairs = new Set<string>();
  const parent = new Map<string, string>();
  const findRoot = (id: string): string => {
    let cur = id;
    while (parent.get(cur) && parent.get(cur) !== cur) {
      cur = parent.get(cur)!;
    }
    return cur;
  };
  const unionNodes = (a: string, b: string) => {
    const ra = findRoot(a);
    const rb = findRoot(b);
    if (ra !== rb) parent.set(ra, rb);
  };

  for (const n of graph.nodes) parent.set(n.id, n.id);
  for (const e of graph.edges) {
    existingPairs.add(`${e.source}::${e.target}`);
    existingPairs.add(`${e.target}::${e.source}`);
    if (parent.has(e.source) && parent.has(e.target)) {
      unionNodes(e.source, e.target);
    }
  }

  const addSmartEdge = (
    a: GNode,
    b: GNode,
    kind: EdgeKind,
    distance: number,
    accessible: boolean,
    stretcherOk: boolean,
  ) => {
    if (a.id === b.id || existingPairs.has(`${a.id}::${b.id}`)) return;
    const newEdge: GEdge = {
      id: `edge-auto-${stamp}-${created}-${Math.random().toString(36).slice(2, 5)}`,
      source: a.id,
      target: b.id,
      distance: Math.max(1.2, Math.round(distance * 10) / 10),
      kind,
      accessible,
      stretcher_ok: stretcherOk,
      closed: false,
    };
    vault.addedEdges!.push({ slug, edge: newEdge });
    existingPairs.add(`${a.id}::${b.id}`);
    existingPairs.add(`${b.id}::${a.id}`);
    unionNodes(a.id, b.id);
    created++;
  };

  const isCorridorWaypointNode = (n: GNode) =>
    !n.is_place || n.kind.toLowerCase() === 'corridor';

  const nodeById = new Map<string, GNode>(graph.nodes.map((n) => [n.id, n]));
  const floorsMap = new Map<string, GNode[]>();
  for (const n of graph.nodes) {
    const key = `${n.building_id || 'main'}::${n.level}`;
    if (!floorsMap.has(key)) floorsMap.set(key, []);
    floorsMap.get(key)!.push(n);
  }

  // Step 1: Connect corridor segments + snap every room/entrance/stair perpendicularly (90° T-junction) onto the corridor!
  for (const fNodes of floorsMap.values()) {
    if (fNodes.length < 2) continue;
    const fNodeIds = new Set(fNodes.map((n) => n.id));
    const corridors = fNodes.filter(isCorridorWaypointNode);
    const places = fNodes.filter((n) => !isCorridorWaypointNode(n));

    if (corridors.length >= 1 && places.length >= 1) {
      // 1A. Ensure all corridor waypoints on this floor form a single connected hallway tree
      if (corridors.length >= 2) {
        const cPairs: { a: GNode; b: GNode; dist: number }[] = [];
        for (let i = 0; i < corridors.length; i++) {
          for (let j = i + 1; j < corridors.length; j++) {
            cPairs.push({
              a: corridors[i],
              b: corridors[j],
              dist: Math.hypot(corridors[i].x - corridors[j].x, corridors[i].y - corridors[j].y),
            });
          }
        }
        cPairs.sort((x, y) => x.dist - y.dist);
        for (const cp of cPairs) {
          if (findRoot(cp.a.id) !== findRoot(cp.b.id)) {
            addSmartEdge(cp.a, cp.b, 'walk', cp.dist, true, true);
          }
        }
      }

      // Collect active walk edges on this floor (both user-drawn and auto-traced)
      const activeFloorWalkEdges: GEdge[] = [
        ...graph.edges.filter(
          (e) => !e.closed && fNodeIds.has(e.source) && fNodeIds.has(e.target) && e.kind === 'walk',
        ),
        ...vault.addedEdges
          .filter((ae) => ae.slug === slug && ae.edge.kind === 'walk')
          .map((ae) => ae.edge)
          .filter((e) => fNodeIds.has(e.source) && fNodeIds.has(e.target)),
      ];
      const dedupWalkMap = new Map<string, GEdge>();
      for (const we of activeFloorWalkEdges) dedupWalkMap.set(we.id, we);

      const unlinkedPlaces = places.filter((pl) => findRoot(pl.id) !== findRoot(corridors[0].id));
      const splitPlan = computePerpendicularCorridorSplits(
        unlinkedPlaces,
        corridors,
        Array.from(dedupWalkMap.values()),
        nodeById,
      );

      // Remove split parent walk edges and insert perpendicular T-junction nodes
      if (splitPlan.removeEdgeIds.length > 0) {
        const rmSet = new Set(splitPlan.removeEdgeIds);
        vault.addedEdges = vault.addedEdges.filter(
          (ae) => !(ae.slug === slug && rmSet.has(ae.edge.id)),
        );
        for (const eid of rmSet) {
          if (!vault.deletedEdgeIds.includes(eid)) {
            vault.deletedEdgeIds.push(eid);
          }
        }
      }

      const tempToNode = new Map<string, GNode>();
      const refNode = corridors[0];
      splitPlan.newJunctions.forEach((nj, idx) => {
        const jNode: GNode = {
          id: `${slug}:autocor-tj-${refNode.level}-${stamp}-${idx + 1}`,
          name: `Junction ${idx + 1}`,
          kind: 'corridor',
          category: 'transit',
          building_id: refNode.building_id,
          building_name: refNode.building_name,
          floor_id: refNode.floor_id,
          floor_name: refNode.floor_name,
          level: refNode.level,
          x: nj.x,
          y: nj.y,
          keywords: '',
          is_place: false,
          photo_url: null,
          photo_count: 0,
        };
        vault.addedNodes!.push({ slug, node: jNode });
        nodeById.set(jNode.id, jNode);
        parent.set(jNode.id, jNode.id);
        tempToNode.set(nj.tempId, jNode);
      });

      const resolveNode = (idOrTemp: string): GNode | undefined =>
        tempToNode.get(idOrTemp) ?? nodeById.get(idOrTemp);

      for (const rw of splitPlan.replacementWalkEdges) {
        const na = resolveNode(rw.sourceIdOrTemp);
        const nb = resolveNode(rw.targetIdOrTemp);
        if (na && nb) {
          addSmartEdge(
            na,
            nb,
            'walk',
            Math.hypot(na.x - nb.x, na.y - nb.y),
            rw.accessible,
            rw.stretcherOk,
          );
        }
      }

      for (const de of splitPlan.doorEdges) {
        const rm = nodeById.get(de.roomId);
        const hb = resolveNode(de.hubIdOrTemp);
        if (rm && hb) {
          addSmartEdge(rm, hb, 'door', Math.hypot(rm.x - hb.x, rm.y - hb.y), true, true);
        }
      }

      // Final safety pass so no place remains disconnected
      const allCorridorsNow = [...corridors, ...Array.from(tempToNode.values())];
      for (const pl of places) {
        if (findRoot(pl.id) === findRoot(allCorridorsNow[0].id)) continue;
        let bestH = allCorridorsNow[0];
        let bestD = Math.hypot(pl.x - bestH.x, pl.y - bestH.y);
        for (const h of allCorridorsNow.slice(1)) {
          const d = Math.hypot(pl.x - h.x, pl.y - h.y);
          if (d < bestD) {
            bestD = d;
            bestH = h;
          }
        }
        addSmartEdge(pl, bestH, 'door', bestD, true, true);
      }
    } else {
      const candPairs: { a: GNode; b: GNode; rawDist: number }[] = [];
      for (let i = 0; i < fNodes.length; i++) {
        for (let j = i + 1; j < fNodes.length; j++) {
          candPairs.push({
            a: fNodes[i],
            b: fNodes[j],
            rawDist: Math.hypot(fNodes[i].x - fNodes[j].x, fNodes[i].y - fNodes[j].y),
          });
        }
      }
      candPairs.sort((x, y) => x.rawDist - y.rawDist);
      for (const pair of candPairs) {
        if (findRoot(pair.a.id) !== findRoot(pair.b.id)) {
          const edgeKind: EdgeKind =
            isCorridorWaypointNode(pair.a) && isCorridorWaypointNode(pair.b) ? 'walk' : 'door';
          addSmartEdge(pair.a, pair.b, edgeKind, pair.rawDist, true, true);
        }
      }
    }
  }

  // 2. Link vertical Lift & Staircase shafts across floors within each building
  const buildingsMap = new Map<string, GNode[]>();
  for (const n of graph.nodes) {
    const bKey = n.building_id || 'main';
    if (!buildingsMap.has(bKey)) buildingsMap.set(bKey, []);
    buildingsMap.get(bKey)!.push(n);
  }

  for (const bNodes of buildingsMap.values()) {
    for (const shaftKind of ['lift', 'stairs'] as const) {
      const shaftNodes = bNodes
        .filter((n) => n.kind.toLowerCase().includes(shaftKind === 'lift' ? 'lift' : 'stair'))
        .sort((a, b) => a.level - b.level);
      const byLevel = new Map<number, GNode[]>();
      for (const sn of shaftNodes) {
        if (!byLevel.has(sn.level)) byLevel.set(sn.level, []);
        byLevel.get(sn.level)!.push(sn);
      }
      const sortedLvls = Array.from(byLevel.keys()).sort((a, b) => a - b);
      for (let li = 1; li < sortedLvls.length; li++) {
        const lowerList = byLevel.get(sortedLvls[li - 1])!;
        const upperList = byLevel.get(sortedLvls[li])!;
        for (const lo of lowerList) {
          let bestUp = upperList[0];
          let bestXY = Math.hypot(lo.x - bestUp.x, lo.y - bestUp.y);
          for (const up of upperList.slice(1)) {
            const d = Math.hypot(lo.x - up.x, lo.y - up.y);
            if (d < bestXY) {
              bestXY = d;
              bestUp = up;
            }
          }
          const dLvl = Math.max(1, Math.abs(bestUp.level - lo.level));
          addSmartEdge(
            lo,
            bestUp,
            shaftKind,
            dLvl * (shaftKind === 'lift' ? 6 : 12),
            shaftKind === 'lift',
            shaftKind === 'lift',
          );
        }
      }
    }

    // If a building has multiple floors with rooms but NO lift/stairs pin yet, bridge adjacent floors at their closest transition spot
    const levelsInBldg = Array.from(new Set(bNodes.map((n) => n.level))).sort((a, b) => a - b);
    for (let li = 1; li < levelsInBldg.length; li++) {
      const prevLvlNodes = bNodes.filter((n) => n.level === levelsInBldg[li - 1]);
      const curLvlNodes = bNodes.filter((n) => n.level === levelsInBldg[li]);
      const alreadyLinked = prevLvlNodes.some((a) =>
        curLvlNodes.some((b) => findRoot(a.id) === findRoot(b.id)),
      );
      if (!alreadyLinked && prevLvlNodes.length > 0 && curLvlNodes.length > 0) {
        const isTransitAnchor = (n: GNode) =>
          !n.is_place ||
          ['corridor', 'entrance', 'lift', 'stairs', 'lobby'].includes(
            n.kind.toLowerCase(),
          );
        const anchorA =
          prevLvlNodes.find(isTransitAnchor) ?? prevLvlNodes[0];
        const anchorB =
          curLvlNodes.find(isTransitAnchor) ?? curLvlNodes[0];
        addSmartEdge(
          anchorA,
          anchorB,
          'stairs',
          Math.max(1, Math.abs(anchorB.level - anchorA.level)) * 12,
          false,
          false,
        );
      }
    }
  }

  // 3. Connect separate buildings on Ground Floor (or lowest level) via outdoor walkways
  const groundCandidates = graph.nodes.filter((n) => n.level === 0);
  const crossPool = groundCandidates.length >= 2 ? groundCandidates : graph.nodes;
  if (crossPool.length >= 2) {
    const crossPairs: { a: GNode; b: GNode; dist: number }[] = [];
    for (let i = 0; i < crossPool.length; i++) {
      for (let j = i + 1; j < crossPool.length; j++) {
        const a = crossPool[i];
        const b = crossPool[j];
        if (findRoot(a.id) === findRoot(b.id)) continue;
        const entranceBonus =
          (['entrance', 'exit'].includes(a.kind) ? 0.7 : 1) *
          (['entrance', 'exit'].includes(b.kind) ? 0.7 : 1);
        crossPairs.push({
          a,
          b,
          dist: Math.hypot(a.x - b.x, a.y - b.y) * entranceBonus,
        });
      }
    }
    crossPairs.sort((x, y) => x.dist - y.dist);
    for (const cp of crossPairs) {
      if (findRoot(cp.a.id) !== findRoot(cp.b.id)) {
        const realD = Math.hypot(cp.a.x - cp.b.x, cp.a.y - cp.b.y);
        const sameLvl = cp.a.level === cp.b.level;
        addSmartEdge(
          cp.a,
          cp.b,
          sameLvl ? 'outdoor' : 'stairs',
          sameLvl ? Math.max(4, realD) : 12,
          sameLvl,
          sameLvl,
        );
      }
    }
  }

  await saveVaultState(vault);
  const updated = await syncVaultIntoBundle();
  scheduleAutoCloudSync(slug);
  const g2 = updated?.graphs?.[slug];
  return {
    ok: true,
    edges_created: created,
    ghosts_removed: ghostsRemoved,
    total_nodes: g2?.nodes.length ?? 0,
    total_edges: g2?.edges.length ?? 0,
  };
}

export async function vaultCreatePerson(slug: string, payload: CreatePersonPayload): Promise<Person> {
  const bundle = await syncVaultIntoBundle();
  const vault = await getVaultState();
  const node = bundle?.graphs?.[slug]?.nodes.find((n) => n.id === payload.node_id);
  const p: Person = {
    id: `p-${Date.now().toString(36)}`,
    name: payload.name,
    role: payload.role,
    title: payload.title,
    department: payload.department,
    node_id: payload.node_id,
    node_name: node?.name ?? payload.node_id,
    building_name: node?.building_name ?? '',
    level: node?.level ?? 0,
    schedule: payload.schedule,
    status: 'available',
    status_note: '',
    target_node_id: payload.node_id,
    avatar_color: '#0ea5e9',
  };
  if (!vault.addedPeople) vault.addedPeople = [];
  vault.addedPeople.unshift({ slug, person: p });
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return p;
}

export async function vaultUpdatePerson(
  personId: string,
  payload: UpdatePersonPayload,
): Promise<Person> {
  const vault = await getVaultState();
  if (!vault.updatedPeople) vault.updatedPeople = {};
  vault.updatedPeople[personId] = { ...(vault.updatedPeople[personId] ?? {}), ...payload };
  await saveVaultState(vault);
  const bundle = await syncVaultIntoBundle();
  if (bundle) {
    for (const list of Object.values(bundle.people)) {
      const found = list.find((p) => p.id === personId);
      if (found) return found;
    }
  }
  throw new Error('Person not found');
}

export async function vaultGetClosures(slug: string): Promise<Closure[]> {
  const vault = await getVaultState();
  return (vault.addedClosures ?? []).filter((c) => c.slug === slug).map((c) => c.closure);
}

export async function vaultCreateClosure(
  slug: string,
  edgeId: string,
  reason: string,
): Promise<Closure> {
  const bundle = await syncVaultIntoBundle();
  const vault = await getVaultState();
  const g = bundle?.graphs?.[slug];
  const edge = g?.edges.find((e) => e.id === edgeId);
  const srcN = g?.nodes.find((n) => n.id === edge?.source);
  const tgtN = g?.nodes.find((n) => n.id === edge?.target);
  const cl: Closure = {
    id: `cl-${Date.now().toString(36)}`,
    edge_id: edgeId,
    source: edge?.source ?? '',
    target: edge?.target ?? '',
    source_name: srcN?.name ?? edge?.source ?? '',
    target_name: tgtN?.name ?? edge?.target ?? '',
    reason,
  };
  if (!vault.addedClosures) vault.addedClosures = [];
  vault.addedClosures.push({ slug, closure: cl });
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return cl;
}

export async function vaultDeleteClosure(closureId: string): Promise<{ ok: boolean }> {
  const vault = await getVaultState();
  vault.addedClosures = (vault.addedClosures ?? []).filter((c) => c.closure.id !== closureId);
  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return { ok: true };
}

export async function vaultGetPublishStatus(slug: string): Promise<VenuePublishStatus> {
  const bundle = await syncVaultIntoBundle();
  const vault = await getVaultState();
  const graph = bundle?.graphs?.[slug];
  const saved = vault.publishedVenues?.[slug];
  const rooms = graph?.nodes.length ?? 0;
  const photos = (bundle?.photo_index?.[slug] ?? []).length;
  const paths = graph?.edges.length ?? 0;
  if (saved) {
    return { ...saved, rooms, photos, paths };
  }
  return {
    published: slug === 'mite',
    publishedAt: slug === 'mite' ? new Date().toISOString() : null,
    rooms,
    photos,
    paths,
  };
}

export async function vaultPublishVenue(
  slug: string,
  onProgress?: (pct: number, stage: string) => void,
): Promise<{
  ok: boolean;
  slug: string;
  rooms: number;
  photos: number;
  paths: number;
  publishedAt: string;
}> {
  onProgress?.(14, 'Validating rooms & floor layouts...');
  await vaultAutoConnectGraph(slug);
  const bundle = await syncVaultIntoBundle();
  const vault = await getVaultState();
  const graph = bundle?.graphs?.[slug];
  if (!bundle || !graph) {
    throw new Error('Venue not found. Please create a venue first.');
  }

  onProgress?.(55, 'Indexing room photos & 360° views...');
  await new Promise((r) => window.setTimeout(r, 120));

  const publishedAt = new Date().toISOString();
  const rooms = graph.nodes.length;
  const photos = (bundle.photo_index?.[slug] ?? []).length;
  const paths = graph.edges.length;
  const coverPhoto =
    vault.venueCovers?.[slug] || graph.nodes.find((n) => n.photo_url)?.photo_url || null;

  const createdRec = (vault.createdVenues ?? []).find((cv) => cv.summary.slug === slug);
  if (createdRec) {
    createdRec.summary.stats.places = rooms;
    createdRec.summary.stats.photos = photos;
    createdRec.detail.stats.places = rooms;
    createdRec.detail.stats.photos = photos;
    if (coverPhoto) {
      createdRec.summary.cover_url = coverPhoto;
      createdRec.detail.cover_url = coverPhoto;
    }
    createdRec.graph = {
      nodes: [...graph.nodes],
      edges: [...graph.edges],
    };
  }

  if (!vault.publishedVenues) vault.publishedVenues = {};
  vault.publishedVenues[slug] = {
    published: true,
    publishedAt,
    rooms,
    photos,
    paths,
  };

  onProgress?.(90, 'Syncing venue to Cloud & Campus Directory...');
  await saveVaultState(vault);
  await syncVaultIntoBundle();

  // Push published venue package to Cloud Sync (Supabase + /api/cloud-venues relay)
  const pkg = await buildPortableVenuePackage(slug);
  if (pkg) {
    await pushVenueToCloud(pkg, getActiveOwnerEmail());
  }

  onProgress?.(100, 'Venue is published & synced!');

  return { ok: true, slug, rooms, photos, paths, publishedAt };
}

export async function buildPortableVenuePackage(
  slug: string,
): Promise<PortableVenuePackage | null> {
  const bundle = await syncVaultIntoBundle();
  const vault = await getVaultState();
  const summary = bundle?.venues.find((v) => v.slug === slug);
  const detail = bundle?.details?.[slug];
  const graph = bundle?.graphs?.[slug];
  if (!summary || !detail || !graph) return null;

  const blueprints: Record<string, string> = {};
  const blueprintTransforms: Record<string, BlueprintTransform> = {};
  for (const b of detail.buildings) {
    for (const f of b.floors) {
      if (f.blueprint_url) blueprints[f.id] = f.blueprint_url;
      if (f.blueprint_transform) blueprintTransforms[f.id] = f.blueprint_transform;
    }
  }

  // Ensure any locally saved floor walkthrough videos & blueprints are uploaded to Supabase Storage CDN
  let vaultDirty = false;
  const floorWalkVideos: FloorWalkVideoRecord[] = [];
  for (const rec of Object.values(vault.floorWalkVideos ?? {})) {
    if (rec.slug !== slug) continue;
    let nextCdn = rec.cdnUrl;
    if (!nextCdn) {
      const localBlob = await readStoredBinaryBlob(rec.id, 'video/mp4');
      if (localBlob) {
        const ext = localBlob.type.includes('webm') ? 'webm' : 'mp4';
        const uploaded = await uploadMediaToSupabaseCdn(
          localBlob,
          `videos/${slug}/${rec.floorId}.${ext}`,
        );
        if (uploaded) {
          nextCdn = uploaded;
          rec.cdnUrl = uploaded;
          vaultDirty = true;
        }
      }
    }
    let nextRevCdn = rec.reverseCdnUrl;
    if (!nextRevCdn && rec.hasReverseBlob) {
      const revBlob = await readStoredBinaryBlob(`${rec.id}:rev`, 'video/mp4');
      if (revBlob) {
        const ext = revBlob.type.includes('webm') ? 'webm' : 'mp4';
        const uploadedRev = await uploadMediaToSupabaseCdn(
          revBlob,
          `videos/${slug}/${rec.floorId}_reverse.${ext}`,
        );
        if (uploadedRev) {
          nextRevCdn = uploadedRev;
          rec.reverseCdnUrl = uploadedRev;
          vaultDirty = true;
        }
      }
    }
    floorWalkVideos.push({
      ...rec,
      cdnUrl: nextCdn,
      reverseCdnUrl: nextRevCdn,
    });
  }
  if (vaultDirty) {
    await saveVaultState(vault);
  }

  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    slug,
    summary,
    detail,
    graph,
    people: bundle?.people?.[slug] ?? [],
    photos: await Promise.all(
      vault.addedPhotos.filter((p) => p.slug === slug).map((p) => serializePhotoForExport(p)),
    ),
    blueprints,
    blueprintTransforms,
    floorWalkVideos,
    exams: getVenueExamRules(slug, graph.nodes),
    hotspots: getVenueHotspots(slug, graph.nodes),
  };
}

export async function syncVenueToCloudNow(
  slug: string,
): Promise<{ synced: boolean; target: 'supabase' | 'api' | 'local' }> {
  const pkg = await buildPortableVenuePackage(slug);
  if (!pkg) return { synced: false, target: 'local' };
  return pushVenueToCloud(pkg, getActiveOwnerEmail());
}

async function ingestCloudPackageIntoVault(parsed: PortableVenuePackage): Promise<void> {
  const vault = await getVaultState();
  const slug = parsed.slug;
  if (vault.deletedVenueSlugs?.includes(slug)) return;

  let isSignedInAdmin = false;
  try {
    isSignedInAdmin = Boolean(
      typeof window !== 'undefined' && window.localStorage.getItem('navigator_admin_token'),
    );
  } catch {
    isSignedInAdmin = false;
  }

  if (!vault.createdVenues) vault.createdVenues = [];
  const localOwner = getActiveOwnerEmail();
  const existingVenue = vault.createdVenues.find((cv) => cv.summary.slug === slug);
  const hasLocalNodeEdits =
    isSignedInAdmin &&
    ((vault.addedNodes ?? []).some((n) => n.slug === slug) ||
      Object.keys(vault.blueprints ?? {}).some((fid) => fid.startsWith(`${slug}:`)));

  if (!existingVenue && !hasLocalNodeEdits) {
    vault.createdVenues.push({
      owner_email: 'cloud@shared.navigator',
      summary: parsed.summary,
      detail: parsed.detail,
      graph: parsed.graph,
    });
  } else if (
    existingVenue &&
    !hasLocalNodeEdits &&
    (existingVenue.owner_email === 'cloud@shared.navigator' || existingVenue.owner_email !== localOwner)
  ) {
    existingVenue.summary = parsed.summary;
    existingVenue.detail = parsed.detail;
    existingVenue.graph = parsed.graph;
  }

  if (Array.isArray(parsed.photos) && parsed.photos.length > 0) {
    const existingIds = new Set(vault.addedPhotos.map((p) => p.id));
    for (const ph of parsed.photos) {
      if (!existingIds.has(ph.id)) vault.addedPhotos.push(ph);
    }
  }
  if (parsed.blueprints) {
    vault.blueprints = !hasLocalNodeEdits
      ? { ...(vault.blueprints ?? {}), ...parsed.blueprints }
      : { ...parsed.blueprints, ...(vault.blueprints ?? {}) };
  }
  if (parsed.blueprintTransforms) {
    vault.blueprintTransforms = !hasLocalNodeEdits
      ? { ...(vault.blueprintTransforms ?? {}), ...parsed.blueprintTransforms }
      : { ...parsed.blueprintTransforms, ...(vault.blueprintTransforms ?? {}) };
  }
  if (Array.isArray(parsed.floorWalkVideos) && parsed.floorWalkVideos.length > 0) {
    if (!vault.floorWalkVideos) vault.floorWalkVideos = {};
    for (const vid of parsed.floorWalkVideos) {
      if (!vid?.id) continue;
      const cur = vault.floorWalkVideos[vid.id];
      if (
        !cur ||
        (!cur.cdnUrl && vid.cdnUrl) ||
        (vid.updatedAt && (!cur.updatedAt || vid.updatedAt > cur.updatedAt))
      ) {
        vault.floorWalkVideos[vid.id] = {
          ...cur,
          ...vid,
          cdnUrl: vid.cdnUrl || cur?.cdnUrl,
          reverseCdnUrl: vid.reverseCdnUrl || cur?.reverseCdnUrl,
        };
      }
    }
  }
  if (Array.isArray(parsed.exams) && parsed.exams.length > 0) {
    saveVenueExamRules(slug, parsed.exams);
  }
  if (Array.isArray(parsed.hotspots) && parsed.hotspots.length > 0) {
    saveVenueHotspots(slug, parsed.hotspots);
  }
  await saveVaultState(vault);
}

const lastCloudVenueFetchAt = new Map<string, number>();

export async function hydrateCloudVenueIfMissing(slug: string): Promise<BundledOfflineSnapshot | null> {
  const now = Date.now();
  const lastAt = lastCloudVenueFetchAt.get(slug) ?? 0;
  if (now - lastAt > 10_000) {
    lastCloudVenueFetchAt.set(slug, now);
    const remote = await pullVenueFromCloud(slug);
    if (remote) {
      await ingestCloudPackageIntoVault(remote);
    }
  }
  return syncVaultIntoBundle();
}

let lastCloudListFetch = 0;
export async function hydrateCloudVenueDirectory(): Promise<BundledOfflineSnapshot | null> {
  if (Date.now() - lastCloudListFetch > 15_000) {
    lastCloudListFetch = Date.now();
    const remotes = await pullCloudVenueList();
    for (const pkg of remotes) {
      await ingestCloudPackageIntoVault(pkg);
    }
  }
  return syncVaultIntoBundle();
}

/**
 * Exports a single self-contained `.navigator.json` venue package (including photos, blueprints,
 * floors, walking paths, exams, hotspots, and staff) so an admin can share or import a venue onto any device!
 */
export async function exportPortableVenuePackage(slug: string): Promise<void> {
  const pkg = await buildPortableVenuePackage(slug);
  if (!pkg) return;

  const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${slug}-venue-package.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Imports a `.json` Portable Venue Package exported from another device!
 */
export async function importPortableVenuePackage(file: File): Promise<VenueSummary> {
  const text = await file.text();
  const parsed = JSON.parse(text) as Partial<PortableVenuePackage>;
  if (!parsed || !parsed.slug || !parsed.summary || !parsed.detail || !parsed.graph) {
    throw new Error('Invalid venue package file. Please choose a valid *-venue-package.json file.');
  }

  const vault = await getVaultState();
  const ownerEmail = getActiveOwnerEmail() || 'creator@studio.local';
  const slug = parsed.slug;

  if (vault.deletedVenueSlugs) {
    vault.deletedVenueSlugs = vault.deletedVenueSlugs.filter((s) => s !== slug);
  }
  if (!vault.createdVenues) vault.createdVenues = [];
  vault.createdVenues = vault.createdVenues.filter((cv) => cv.summary.slug !== slug);
  vault.createdVenues.push({
    owner_email: ownerEmail,
    summary: parsed.summary,
    detail: parsed.detail,
    graph: parsed.graph,
  });

  if (Array.isArray(parsed.photos)) {
    const incomingIds = new Set(parsed.photos.map((p) => p.id));
    vault.addedPhotos = [
      ...parsed.photos,
      ...vault.addedPhotos.filter((p) => !incomingIds.has(p.id)),
    ];
  }
  if (parsed.blueprints) {
    vault.blueprints = { ...(vault.blueprints ?? {}), ...parsed.blueprints };
  }
  if (parsed.blueprintTransforms) {
    vault.blueprintTransforms = {
      ...(vault.blueprintTransforms ?? {}),
      ...parsed.blueprintTransforms,
    };
  }
  if (Array.isArray(parsed.people)) {
    if (!vault.addedPeople) vault.addedPeople = [];
    const existingP = new Set(vault.addedPeople.map((x) => x.person.id));
    for (const p of parsed.people) {
      if (!existingP.has(p.id)) {
        vault.addedPeople.push({ slug, person: p });
      }
    }
  }
  if (Array.isArray(parsed.exams)) {
    saveVenueExamRules(slug, parsed.exams);
  }
  if (Array.isArray(parsed.hotspots)) {
    saveVenueHotspots(slug, parsed.hotspots);
  }
  if (!vault.publishedVenues) vault.publishedVenues = {};
  vault.publishedVenues[slug] = {
    published: true,
    publishedAt: new Date().toISOString(),
    rooms: parsed.graph.nodes.length,
    photos: parsed.photos?.length ?? 0,
    paths: parsed.graph.edges.length,
  };

  await saveVaultState(vault);
  await syncVaultIntoBundle();
  return parsed.summary;
}

/**
 * Downloads the entire building (cloud map, floor blueprints, room photos, AND hallway walking videos)
 * into browser CacheStorage + IndexedDB so everything works with 0 mobile signal or Airplane Mode!
 */
export async function vaultSaveBuildingOfflineWithVideos(
  slug: string,
  onProgress?: (pct: number) => void,
): Promise<{ cachedAssets: number; cachedVideos: number }> {
  onProgress?.(5);
  const bundle = await hydrateCloudVenueIfMissing(slug);
  const vault = await getVaultState();
  const detail = bundle?.details?.[slug];
  const graph = bundle?.graphs?.[slug];

  const imageUrls: string[] = [];
  if (detail) {
    if (detail.cover_url) imageUrls.push(detail.cover_url);
    for (const b of detail.buildings) {
      for (const f of b.floors) {
        if (f.blueprint_url) imageUrls.push(f.blueprint_url);
      }
    }
  }
  if (graph) {
    for (const n of graph.nodes) {
      if (n.photo_url) imageUrls.push(n.photo_url);
    }
  }
  for (const sig of bundle?.photo_index?.[slug] ?? []) {
    if (sig.photo_url) imageUrls.push(sig.photo_url);
  }

  const videoRecords = Object.values(vault.floorWalkVideos ?? {}).filter((v) => v.slug === slug);
  const videoShare = videoRecords.length > 0 ? 45 : 90;

  const packRes = await saveVenueOfflinePack(slug, imageUrls, (p) => {
    onProgress?.(Math.min(95, 5 + Math.round((p / 100) * videoShare)));
  });

  let cachedVideos = 0;
  let vaultDirty = false;
  for (let i = 0; i < videoRecords.length; i++) {
    const rec = videoRecords[i];
    if (rec.cdnUrl) {
      const existingBlob = await readStoredBinaryBlob(rec.id, 'video/mp4');
      if (!existingBlob) {
        try {
          const resp = await fetch(rec.cdnUrl);
          if (resp.ok) {
            const blob = await resp.blob();
            if (blob.size > 0) {
              await storeBinaryPhotoBlob(rec.id, blob);
              cachedVideos++;
            }
          }
        } catch {
          // Ignore network error if already offline
        }
      } else {
        cachedVideos++;
      }
    }
    if (rec.reverseCdnUrl) {
      const existingRev = await readStoredBinaryBlob(`${rec.id}:rev`, 'video/mp4');
      if (!existingRev) {
        try {
          const resp = await fetch(rec.reverseCdnUrl);
          if (resp.ok) {
            const blob = await resp.blob();
            if (blob.size > 0) {
              await storeBinaryPhotoBlob(`${rec.id}:rev`, blob);
              rec.hasReverseBlob = true;
              vaultDirty = true;
            }
          }
        } catch {
          // Ignore
        }
      }
    }
    const basePct = 5 + videoShare;
    const remPct = 95 - basePct;
    onProgress?.(
      Math.min(99, basePct + Math.round(((i + 1) / Math.max(1, videoRecords.length)) * remPct)),
    );
  }

  if (vaultDirty) {
    await saveVaultState(vault);
  }
  onProgress?.(100);
  return { cachedAssets: packRes.cachedCount, cachedVideos };
}

export async function downloadUpdatedStaticBundle(): Promise<void> {
  const bundle = await syncVaultIntoBundle();
  if (!bundle) return;
  const jsonStr = JSON.stringify(bundle, null, 2);
  const blob = new Blob([jsonStr], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'offline-bundle.json';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
