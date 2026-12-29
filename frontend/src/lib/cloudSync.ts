/**
 * Global Supabase Cloud Engine + Offline Campus Pack Manager.
 *
 * Connects Smart Navigator to Supabase Postgres (RLS-enforced), Supabase Auth (JWT),
 * and Supabase Storage CDN (`navigator-media` bucket) with zero extra npm dependencies,
 * so blueprints, room photos, and corridor walkthrough videos persist permanently
 * and stream globally across every phone and laptop.
 */

import type { PortableVenuePackage } from './adminVault';

const SUPABASE_CFG_KEY = 'navigator_supabase_cloud_cfg_v1';
const SUPABASE_SESSION_KEY = 'navigator_sb_session_v1';
const CLOUD_OWNER_KEY_STORAGE = 'navigator_cloud_owner_key_v1';
const OFFLINE_VENUES_META_KEY = 'navigator_offline_saved_venues_v1';
const OFFLINE_MEDIA_CACHE = 'navigator-offline-venues-v1';

// Public project URL & publishable key (safe for frontend bundles — protected by Postgres RLS)
const DEFAULT_SUPABASE_URL = 'https://zlvrlcfxpfbvuuhwegmd.supabase.co';
const DEFAULT_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_Ziag_CQ0rQJQri04ePKKTQ__DN6yJZP';
const STORAGE_BUCKET = 'navigator-media';

const EXPLICIT_API_BASE = (
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_URL?.trim() || ''
).replace(/\/+$/, '');

type RelayDownGlobal = typeof globalThis & { __navRelayDownUntil?: number };

export function isRelayBackendDown(): boolean {
  const g = globalThis as RelayDownGlobal;
  return typeof g.__navRelayDownUntil === 'number' && Date.now() < g.__navRelayDownUntil;
}

export function markRelayBackendDown(durationMs = 45_000): void {
  const g = globalThis as RelayDownGlobal;
  g.__navRelayDownUntil = Date.now() + durationMs;
}

export function clearRelayBackendDown(): void {
  const g = globalThis as RelayDownGlobal;
  g.__navRelayDownUntil = 0;
}

export function getOrCreateCloudOwnerKey(): string {
  if (typeof window === 'undefined') return '';
  try {
    let key = localStorage.getItem(CLOUD_OWNER_KEY_STORAGE) || '';
    if (key.length >= 24) return key;
    const bytes = new Uint8Array(24);
    if (window.crypto?.getRandomValues) {
      window.crypto.getRandomValues(bytes);
    }
    key = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    if (key.length < 24) {
      key = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    }
    localStorage.setItem(CLOUD_OWNER_KEY_STORAGE, key);
    return key;
  } catch {
    return '';
  }
}

function getRelayApiBase(): string | null {
  if (EXPLICIT_API_BASE) return EXPLICIT_API_BASE;
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host.endsWith('.vercel.app')
    ) {
      return '';
    }
  }
  return null;
}

export interface SupabaseCloudConfig {
  url: string;
  anonKey: string;
}

export interface SupabaseSession {
  access_token: string;
  refresh_token: string;
  expires_at: number; // unix seconds
  user: {
    id: string;
    email: string;
    name?: string;
  };
}

export interface PendingVisitorPhoto {
  id: string;
  venue_slug: string;
  node_id: string;
  node_name: string;
  photo_url: string;
  ocr_text: string;
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
}

export function getSupabaseConfig(): SupabaseCloudConfig | null {
  const env = (import.meta as unknown as { env?: Record<string, string> }).env;
  const envUrl = (env?.VITE_SUPABASE_URL || '').trim();
  const envKey = (env?.VITE_SUPABASE_PUBLISHABLE_KEY || env?.VITE_SUPABASE_ANON_KEY || '').trim();
  if (envUrl && envKey) {
    return { url: envUrl.replace(/\/+$/, ''), anonKey: envKey };
  }
  if (typeof window !== 'undefined') {
    try {
      const raw = localStorage.getItem(SUPABASE_CFG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<SupabaseCloudConfig>;
        if (parsed.url?.trim() && parsed.anonKey?.trim()) {
          return {
            url: parsed.url.trim().replace(/\/+$/, ''),
            anonKey: parsed.anonKey.trim(),
          };
        }
      }
    } catch {
      // Ignore
    }
  }
  if (DEFAULT_SUPABASE_URL && DEFAULT_SUPABASE_PUBLISHABLE_KEY) {
    return {
      url: DEFAULT_SUPABASE_URL,
      anonKey: DEFAULT_SUPABASE_PUBLISHABLE_KEY,
    };
  }
  return null;
}

export function saveSupabaseConfig(cfg: SupabaseCloudConfig | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!cfg || !cfg.url.trim() || !cfg.anonKey.trim()) {
      localStorage.removeItem(SUPABASE_CFG_KEY);
    } else {
      localStorage.setItem(
        SUPABASE_CFG_KEY,
        JSON.stringify({
          url: cfg.url.trim().replace(/\/+$/, ''),
          anonKey: cfg.anonKey.trim(),
        }),
      );
    }
  } catch {
    // Ignore
  }
}

// ---------------------------------------------------------------------------
// Supabase Auth (Email/Password JWT Sessions for Verified Venue Owners)
// ---------------------------------------------------------------------------

export function getStoredSupabaseSession(): SupabaseSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(SUPABASE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SupabaseSession;
    if (parsed?.access_token && parsed?.user?.id) return parsed;
  } catch {
    // Ignore
  }
  return null;
}

function saveSupabaseSession(session: SupabaseSession | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!session) {
      localStorage.removeItem(SUPABASE_SESSION_KEY);
    } else {
      localStorage.setItem(SUPABASE_SESSION_KEY, JSON.stringify(session));
    }
  } catch {
    // Ignore
  }
}

export async function getValidSupabaseSession(): Promise<SupabaseSession | null> {
  const cur = getStoredSupabaseSession();
  if (!cur) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  if (cur.expires_at > nowSec + 45) return cur;

  const sb = getSupabaseConfig();
  if (!sb || !cur.refresh_token) return cur;
  try {
    const res = await fetch(`${sb.url}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: {
        apikey: sb.anonKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ refresh_token: cur.refresh_token }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      user?: { id: string; email?: string; user_metadata?: { name?: string } };
    };
    if (!data.access_token || !data.user?.id) return null;
    const refreshed: SupabaseSession = {
      access_token: data.access_token,
      refresh_token: data.refresh_token || cur.refresh_token,
      expires_at: Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
      user: {
        id: data.user.id,
        email: data.user.email || cur.user.email,
        name: data.user.user_metadata?.name || cur.user.name,
      },
    };
    saveSupabaseSession(refreshed);
    return refreshed;
  } catch {
    return cur;
  }
}

export async function supabaseSignUp(payload: {
  email: string;
  password: string;
  name?: string;
  organization?: string;
}): Promise<{ session: SupabaseSession | null; needsEmailConfirm: boolean; error?: string }> {
  const sb = getSupabaseConfig();
  if (!sb) return { session: null, needsEmailConfirm: false, error: 'Supabase not configured' };
  const res = await fetch(`${sb.url}/auth/v1/signup`, {
    method: 'POST',
    headers: {
      apikey: sb.anonKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      email: payload.email.trim().toLowerCase(),
      password: payload.password,
      data: {
        name: payload.name || '',
        organization: payload.organization || '',
      },
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    user?: { id: string; email?: string };
    msg?: string;
    error_description?: string;
  };
  if (!res.ok) {
    return {
      session: null,
      needsEmailConfirm: false,
      error: data.msg || data.error_description || 'Sign up failed.',
    };
  }
  if (data.access_token && data.user?.id) {
    const sess: SupabaseSession = {
      access_token: data.access_token,
      refresh_token: data.refresh_token || '',
      expires_at: Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
      user: {
        id: data.user.id,
        email: data.user.email || payload.email.trim().toLowerCase(),
        name: payload.name,
      },
    };
    saveSupabaseSession(sess);
    return { session: sess, needsEmailConfirm: false };
  }
  // Auto-confirmed in Postgres trigger: sign in immediately to obtain verified JWT session
  const autoLogin = await supabaseSignIn(payload.email, payload.password);
  if (autoLogin.session) {
    return { session: autoLogin.session, needsEmailConfirm: false };
  }
  return { session: null, needsEmailConfirm: true };
}

export async function supabaseSignIn(
  email: string,
  password: string,
): Promise<{ session: SupabaseSession | null; error?: string }> {
  const sb = getSupabaseConfig();
  if (!sb) return { session: null, error: 'Supabase not configured' };
  const res = await fetch(`${sb.url}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: {
      apikey: sb.anonKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      email: email.trim().toLowerCase(),
      password,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    user?: { id: string; email?: string; user_metadata?: { name?: string } };
    msg?: string;
    error_description?: string;
  };
  if (!res.ok || !data.access_token || !data.user?.id) {
    return {
      session: null,
      error: data.error_description || data.msg || 'Invalid email or password.',
    };
  }
  const sess: SupabaseSession = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || '',
    expires_at: Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
    user: {
      id: data.user.id,
      email: data.user.email || email.trim().toLowerCase(),
      name: data.user.user_metadata?.name,
    },
  };
  saveSupabaseSession(sess);
  return { session: sess };
}

export async function supabaseSignOut(): Promise<void> {
  const sb = getSupabaseConfig();
  const sess = getStoredSupabaseSession();
  saveSupabaseSession(null);
  if (sb && sess?.access_token) {
    try {
      await fetch(`${sb.url}/auth/v1/logout`, {
        method: 'POST',
        headers: {
          apikey: sb.anonKey,
          Authorization: `Bearer ${sess.access_token}`,
        },
      });
    } catch {
      // Ignore network errors on sign out
    }
  }
}

// ---------------------------------------------------------------------------
// Supabase Storage Global CDN Upload (Blueprints, Room Photos, Walkthrough MP4)
// ---------------------------------------------------------------------------

export async function uploadMediaToSupabaseCdn(
  blob: Blob,
  subPath: string,
): Promise<string | null> {
  const sb = getSupabaseConfig();
  const sess = await getValidSupabaseSession();
  if (!sb || !sess?.access_token || !sess.user?.id) return null;

  const cleanSub = subPath.replace(/^\/+/, '').replace(/[^a-zA-Z0-9._/-]/g, '_');
  const objectPath = `${sess.user.id}/${cleanSub}`;

  try {
    const res = await fetch(
      `${sb.url}/storage/v1/object/${STORAGE_BUCKET}/${objectPath}`,
      {
        method: 'POST',
        headers: {
          apikey: sb.anonKey,
          Authorization: `Bearer ${sess.access_token}`,
          'Content-Type': blob.type || 'application/octet-stream',
          'x-upsert': 'true',
          'cache-control': '3600',
        },
        body: blob,
      },
    );
    if (!res.ok) return null;
    return `${sb.url}/storage/v1/object/public/${STORAGE_BUCKET}/${objectPath}`;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Visitor Photo Moderation Queue (Admin Approval Before Public Indexing)
// ---------------------------------------------------------------------------

export async function submitPendingVisitorPhoto(payload: {
  venue_slug: string;
  node_id: string;
  node_name: string;
  photo_url: string;
  ocr_text?: string;
}): Promise<boolean> {
  const sb = getSupabaseConfig();
  if (!sb) return false;
  try {
    const res = await fetch(`${sb.url}/rest/v1/pending_visitor_photos`, {
      method: 'POST',
      headers: {
        apikey: sb.anonKey,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify({
        venue_slug: payload.venue_slug,
        node_id: payload.node_id,
        node_name: payload.node_name,
        photo_url: payload.photo_url,
        ocr_text: payload.ocr_text || '',
        status: 'pending',
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function getPendingVisitorPhotos(venueSlug: string): Promise<PendingVisitorPhoto[]> {
  const sb = getSupabaseConfig();
  const sess = await getValidSupabaseSession();
  if (!sb || !sess?.access_token) return [];
  try {
    const res = await fetch(
      `${sb.url}/rest/v1/pending_visitor_photos?venue_slug=eq.${encodeURIComponent(venueSlug)}&status=eq.pending&order=created_at.desc&limit=50`,
      {
        headers: {
          apikey: sb.anonKey,
          Authorization: `Bearer ${sess.access_token}`,
        },
      },
    );
    if (!res.ok) return [];
    const rows = (await res.json()) as PendingVisitorPhoto[];
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

export async function moderatePendingVisitorPhoto(
  id: string,
  status: 'approved' | 'rejected',
): Promise<boolean> {
  const sb = getSupabaseConfig();
  const sess = await getValidSupabaseSession();
  if (!sb || !sess?.access_token) return false;
  try {
    const res = await fetch(
      `${sb.url}/rest/v1/pending_visitor_photos?id=eq.${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        headers: {
          apikey: sb.anonKey,
          Authorization: `Bearer ${sess.access_token}`,
          'Content-Type': 'application/json',
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({ status }),
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}

export const SUPABASE_SQL_SETUP = `-- Managed via Supabase project smart-navigator (zlvrlcfxpfbvuuhwegmd)
-- Tables: public.navigator_venues, public.pending_visitor_photos
-- Storage Bucket: navigator-media (public CDN read, per-owner authenticated write)`;

/**
 * Pushes a published venue package to Supabase Postgres (RLS-enforced owner JWT)
 * AND `/api/cloud-venues/{slug}` when backend relay is reachable.
 */
export async function pushVenueToCloud(
  pkg: PortableVenuePackage,
  ownerEmail = '',
): Promise<{ synced: boolean; target: 'supabase' | 'api' | 'local' }> {
  let syncedTarget: 'supabase' | 'api' | 'local' = 'local';

  // 1. Persistent Supabase PostgREST with verified user JWT (RLS enforced!)
  const sb = getSupabaseConfig();
  const sess = await getValidSupabaseSession();
  if (sb && sess?.access_token && sess.user?.id) {
    try {
      const sbCtrl = new AbortController();
      const sbTimer = window.setTimeout(() => sbCtrl.abort(), 6500);
      try {
        const res = await fetch(`${sb.url}/rest/v1/navigator_venues?on_conflict=slug`, {
          method: 'POST',
          headers: {
            apikey: sb.anonKey,
            Authorization: `Bearer ${sess.access_token}`,
            'Content-Type': 'application/json',
            Prefer: 'resolution=merge-duplicates',
          },
          body: JSON.stringify({
            slug: pkg.slug,
            name: pkg.summary.name,
            owner_id: sess.user.id,
            owner_email: ownerEmail || sess.user.email,
            is_published: true,
            updated_at: new Date().toISOString(),
            payload: pkg,
          }),
          signal: sbCtrl.signal,
        });
        if (res.ok) {
          syncedTarget = 'supabase';
        }
      } finally {
        window.clearTimeout(sbTimer);
      }
    } catch {
      // Continue to API relay
    }
  }

  // 2. Also push to `/api/cloud-venues/{slug}` FastAPI relay when backend API host is active
  const relayBase = getRelayApiBase();
  if (relayBase !== null && !isRelayBackendDown()) {
    try {
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), 4500);
      const ownerKey = getOrCreateCloudOwnerKey();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (ownerKey) headers['X-Venue-Owner-Key'] = ownerKey;
      try {
        const tok = localStorage.getItem('navigator_admin_token');
        if (tok && tok.includes('.')) headers.Authorization = `Bearer ${tok}`;
      } catch {
        // Ignore
      }
      try {
        const res = await fetch(`${relayBase}/api/cloud-venues/${encodeURIComponent(pkg.slug)}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(pkg),
          signal: ctrl.signal,
        });
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (res.ok && !ct.includes('application/json')) {
          markRelayBackendDown(60_000);
        } else if (res.ok && ct.includes('application/json')) {
          clearRelayBackendDown();
          if (syncedTarget === 'local') {
            syncedTarget = 'api';
          }
        }
      } finally {
        window.clearTimeout(timer);
      }
    } catch {
      markRelayBackendDown();
    }
  }

  return { synced: syncedTarget !== 'local', target: syncedTarget };
}

/**
 * Fetches a single venue package from Cloud Sync (Supabase first, then `/api/cloud-venues/{slug}`)
 * whenever a visitor opens `/v/{slug}` on a fresh phone or browser worldwide!
 */
export async function pullVenueFromCloud(slug: string): Promise<PortableVenuePackage | null> {
  const sb = getSupabaseConfig();
  if (sb) {
    try {
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), 4000);
      const sess = getStoredSupabaseSession();
      const headers: Record<string, string> = { apikey: sb.anonKey };
      if (sess?.access_token) headers.Authorization = `Bearer ${sess.access_token}`;
      const res = await fetch(
        `${sb.url}/rest/v1/navigator_venues?slug=eq.${encodeURIComponent(slug)}&select=payload&limit=1`,
        {
          headers,
          signal: ctrl.signal,
        },
      );
      window.clearTimeout(timer);
      if (res.ok) {
        const rows = (await res.json()) as { payload?: PortableVenuePackage }[];
        if (rows[0]?.payload?.slug) return rows[0].payload;
      }
    } catch {
      // Fall through to API relay
    }
  }

  const relayBase = getRelayApiBase();
  if (relayBase !== null && !isRelayBackendDown()) {
    try {
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), 1800);
      try {
        const res = await fetch(`${relayBase}/api/cloud-venues/${encodeURIComponent(slug)}`, {
          signal: ctrl.signal,
        });
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (res.ok && !ct.includes('application/json')) {
          markRelayBackendDown(60_000);
        } else if (res.ok && ct.includes('application/json')) {
          clearRelayBackendDown();
          const pkg = (await res.json()) as PortableVenuePackage;
          if (pkg?.slug) return pkg;
        }
      } finally {
        window.clearTimeout(timer);
      }
    } catch {
      markRelayBackendDown();
    }
  }

  return null;
}

/**
 * Pulls list of all cloud-published venue summaries so `/venues` directory shows cross-device creations!
 */
export async function pullCloudVenueList(): Promise<PortableVenuePackage[]> {
  const results: PortableVenuePackage[] = [];
  const seen = new Set<string>();

  const sb = getSupabaseConfig();
  if (sb) {
    try {
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), 3500);
      const sess = getStoredSupabaseSession();
      const headers: Record<string, string> = { apikey: sb.anonKey };
      if (sess?.access_token) headers.Authorization = `Bearer ${sess.access_token}`;
      const res = await fetch(
        `${sb.url}/rest/v1/navigator_venues?select=payload&order=updated_at.desc&limit=30`,
        {
          headers,
          signal: ctrl.signal,
        },
      );
      window.clearTimeout(timer);
      if (res.ok) {
        const rows = (await res.json()) as { payload?: PortableVenuePackage }[];
        for (const r of rows) {
          if (r.payload?.slug && !seen.has(r.payload.slug)) {
            seen.add(r.payload.slug);
            results.push(r.payload);
          }
        }
      }
    } catch {
      // Ignore
    }
  }

  const relayBase = getRelayApiBase();
  if (relayBase !== null && !isRelayBackendDown()) {
    try {
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), 1800);
      try {
        const res = await fetch(`${relayBase}/api/cloud-venues`, { signal: ctrl.signal });
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (res.ok && !ct.includes('application/json')) {
          markRelayBackendDown(60_000);
        } else if (res.ok && ct.includes('application/json')) {
          clearRelayBackendDown();
          const list = (await res.json()) as PortableVenuePackage[];
          if (Array.isArray(list)) {
            for (const pkg of list) {
              if (pkg?.slug && !seen.has(pkg.slug)) {
                seen.add(pkg.slug);
                results.push(pkg);
              }
            }
          }
        }
      } finally {
        window.clearTimeout(timer);
      }
    } catch {
      markRelayBackendDown();
    }
  }

  return results;
}

// ---------------------------------------------------------------------------
// 1-Tap "Save Campus Offline" Pack (Caches Venue Bundle + All Photos in Browser)
// ---------------------------------------------------------------------------

export function getSavedOfflineVenues(): Record<string, { savedAt: string; count: number }> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(OFFLINE_VENUES_META_KEY);
    return raw ? (JSON.parse(raw) as Record<string, { savedAt: string; count: number }>) : {};
  } catch {
    return {};
  }
}

export async function saveVenueOfflinePack(
  slug: string,
  photoUrls: string[],
  onProgress?: (pct: number) => void,
): Promise<{ cachedCount: number }> {
  if (typeof window === 'undefined' || !('caches' in window)) {
    onProgress?.(100);
    return { cachedCount: photoUrls.length };
  }

  const cache = await window.caches.open(OFFLINE_MEDIA_CACHE);
  const urls = Array.from(
    new Set(
      ['/offline-bundle.json', ...photoUrls].filter(
        (u) => Boolean(u) && !u.startsWith('data:') && !u.startsWith('blob:'),
      ),
    ),
  );

  let done = 0;
  const total = Math.max(1, urls.length);
  onProgress?.(8);

  for (const url of urls) {
    try {
      const resp = await fetch(url, { cache: 'reload' });
      if (resp.ok) {
        await cache.put(url, resp.clone());
      }
    } catch {
      // Ignore individual offline asset miss
    }
    done++;
    onProgress?.(Math.min(100, Math.round((done / total) * 100)));
  }

  const meta = getSavedOfflineVenues();
  meta[slug] = { savedAt: new Date().toISOString(), count: urls.length };
  try {
    localStorage.setItem(OFFLINE_VENUES_META_KEY, JSON.stringify(meta));
  } catch {
    // Ignore
  }

  return { cachedCount: urls.length };
}
