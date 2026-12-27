/**
 * Dual-Layer Cloud Sync + Offline Campus Pack Manager.
 *
 * Layer 1 (Zero-Config Built-in API Relay):
 *   Automatically syncs published venues with `/api/cloud-venues` whenever the backend
 *   serverless/FastAPI endpoint is reachable.
 *
 * Layer 2 (Persistent Supabase Cloud Sync — Zero NPM Bloat):
 *   Supports `VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY` (or keys saved in Admin Studio)
 *   via direct Supabase PostgREST (`navigator_venues` table) so published venues & photos
 *   persist permanently across all phones and laptops worldwide!
 */

import type { PortableVenuePackage } from './adminVault';

const SUPABASE_CFG_KEY = 'navigator_supabase_cloud_cfg_v1';
const CLOUD_OWNER_KEY_STORAGE = 'navigator_cloud_owner_key_v1';
const OFFLINE_VENUES_META_KEY = 'navigator_offline_saved_venues_v1';
const OFFLINE_MEDIA_CACHE = 'navigator-offline-venues-v1';
const EXPLICIT_API_BASE = (
  (import.meta.env.VITE_API_URL as string | undefined)?.trim() || ''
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

export function getSupabaseConfig(): SupabaseCloudConfig | null {
  const envUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() || '';
  const envKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() || '';
  if (envUrl && envKey) {
    return { url: envUrl.replace(/\/+$/, ''), anonKey: envKey };
  }
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(SUPABASE_CFG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SupabaseCloudConfig>;
    if (parsed.url?.trim() && parsed.anonKey?.trim()) {
      return {
        url: parsed.url.trim().replace(/\/+$/, ''),
        anonKey: parsed.anonKey.trim(),
      };
    }
  } catch {
    // Ignore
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

export const SUPABASE_SQL_SETUP = `create table if not exists public.navigator_venues (
  slug text primary key,
  name text not null,
  owner_email text,
  updated_at timestamptz default now(),
  payload jsonb not null
);
alter table public.navigator_venues enable row level security;
create policy "Public read venues" on public.navigator_venues for select using (true);
create policy "Creators upsert venues" on public.navigator_venues for insert with check (true);
create policy "Creators update venues" on public.navigator_venues for update using (true);`;

/**
 * Pushes a published venue package to Supabase (if configured) AND `/api/cloud-venues/{slug}`!
 */
export async function pushVenueToCloud(
  pkg: PortableVenuePackage,
  ownerEmail = '',
): Promise<{ synced: boolean; target: 'supabase' | 'api' | 'local' }> {
  let syncedTarget: 'supabase' | 'api' | 'local' = 'local';

  // 1. Try persistent Supabase PostgREST if configured
  const sb = getSupabaseConfig();
  if (sb) {
    try {
      const sbCtrl = new AbortController();
      const sbTimer = window.setTimeout(() => sbCtrl.abort(), 4500);
      try {
        const res = await fetch(`${sb.url}/rest/v1/navigator_venues?on_conflict=slug`, {
          method: 'POST',
          headers: {
            apikey: sb.anonKey,
            Authorization: `Bearer ${sb.anonKey}`,
            'Content-Type': 'application/json',
            Prefer: 'resolution=merge-duplicates',
          },
          body: JSON.stringify({
            slug: pkg.slug,
            name: pkg.summary.name,
            owner_email: ownerEmail,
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
 * whenever a visitor opens `/v/{slug}` on a fresh phone or browser!
 */
export async function pullVenueFromCloud(slug: string): Promise<PortableVenuePackage | null> {
  const sb = getSupabaseConfig();
  if (sb) {
    try {
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), 3500);
      const res = await fetch(
        `${sb.url}/rest/v1/navigator_venues?slug=eq.${encodeURIComponent(slug)}&select=payload&limit=1`,
        {
          headers: {
            apikey: sb.anonKey,
            Authorization: `Bearer ${sb.anonKey}`,
          },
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
      const timer = window.setTimeout(() => ctrl.abort(), 3000);
      const res = await fetch(
        `${sb.url}/rest/v1/navigator_venues?select=payload&order=updated_at.desc&limit=25`,
        {
          headers: {
            apikey: sb.anonKey,
            Authorization: `Bearer ${sb.anonKey}`,
          },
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
