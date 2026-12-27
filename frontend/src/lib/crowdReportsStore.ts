import { API_BASE, getAdminToken } from './api';
import {
  clearRelayBackendDown,
  getOrCreateCloudOwnerKey,
  isRelayBackendDown,
  markRelayBackendDown,
} from './cloudSync';

export type CrowdIssueType =
  | 'lift_broken'
  | 'corridor_blocked'
  | 'room_renamed'
  | 'missing_photo'
  | 'other';

export type CrowdReportStatus = 'pending' | 'approved' | 'dismissed';

export interface VisitorCrowdReport {
  id: string;
  slug: string;
  node_id: string;
  node_name: string;
  next_node_id?: string | null;
  edge_id?: string | null;
  level: number;
  issue_type: CrowdIssueType;
  suggested_name?: string | null;
  note: string;
  photo_data_url?: string | null;
  status: CrowdReportStatus;
  created_at: string;
  resolved_at?: string | null;
  resolution_summary?: string | null;
}

export const CROWD_ISSUE_META: Record<
  CrowdIssueType,
  { label: string; shortAction: string; badgeClass: string; defaultReason: string }
> = {
  lift_broken: {
    label: 'Lift / Elevator Out of Order',
    shortAction: '1-Click Close Lift Shaft',
    badgeClass: 'bg-rose-100 text-rose-800 ring-rose-200',
    defaultReason: 'Visitor Report: Lift Out of Order',
  },
  corridor_blocked: {
    label: 'Corridor / Path Blocked',
    shortAction: '1-Click Block & Reroute',
    badgeClass: 'bg-amber-100 text-amber-900 ring-amber-200',
    defaultReason: 'Visitor Report: Corridor Temporarily Blocked',
  },
  room_renamed: {
    label: 'Room Sign / Name Changed',
    shortAction: '1-Click Update Room Name',
    badgeClass: 'bg-indigo-100 text-indigo-800 ring-indigo-200',
    defaultReason: 'Visitor Report: Room Name Updated',
  },
  missing_photo: {
    label: 'New / Updated Spot Photo',
    shortAction: '1-Click Promote Photo to AI',
    badgeClass: 'bg-cyan-100 text-cyan-900 ring-cyan-200',
    defaultReason: 'Visitor Photo Contribution',
  },
  other: {
    label: 'General Map Feedback',
    shortAction: '1-Click Mark Resolved',
    badgeClass: 'bg-slate-100 text-slate-800 ring-slate-200',
    defaultReason: 'Visitor Map Feedback',
  },
};

const STORAGE_KEY = 'navigator_crowd_reports_v1';
export const CROWD_REPORTS_CHANGED_EVENT = 'navigator-crowd-reports-changed';

function emitReportsChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CROWD_REPORTS_CHANGED_EVENT));
  }
}

function readAllLocalReports(): VisitorCrowdReport[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as VisitorCrowdReport[]) : [];
  } catch {
    return [];
  }
}

function writeAllLocalReports(list: VisitorCrowdReport[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, 150)));
    emitReportsChanged();
  } catch {
    // If storage quota is tight, trim photo data on older resolved reports
    try {
      const trimmed = list.slice(0, 80).map((r, idx) =>
        idx > 15 && r.status !== 'pending' ? { ...r, photo_data_url: null } : r,
      );
      localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
      emitReportsChanged();
    } catch {
      // Ignore quota errors
    }
  }
}

export function getLocalVenueCrowdReports(slug: string): VisitorCrowdReport[] {
  const clean = slug.trim().toLowerCase();
  return readAllLocalReports()
    .filter((r) => r.slug.toLowerCase() === clean)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function getPendingCrowdReportCount(slug: string): number {
  if (!slug) return 0;
  return getLocalVenueCrowdReports(slug).filter((r) => r.status === 'pending').length;
}

function canUseBackendRelay(): boolean {
  if (API_BASE.length > 0) return true;
  if (
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1' ||
      window.location.hostname.endsWith('.vercel.app'))
  ) {
    return true;
  }
  return false;
}

function buildReportAuthHeaders(includeJsonContentType = false): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeJsonContentType) headers['Content-Type'] = 'application/json';
  const tok = getAdminToken();
  if (tok && tok.includes('.')) {
    headers.Authorization = `Bearer ${tok}`;
  }
  const ownerKey = getOrCreateCloudOwnerKey();
  if (ownerKey) {
    headers['X-Venue-Owner-Key'] = ownerKey;
  }
  return headers;
}

export async function fetchVenueCrowdReports(slug: string): Promise<VisitorCrowdReport[]> {
  const clean = slug.trim().toLowerCase();
  const local = getLocalVenueCrowdReports(clean);
  if (!clean || !canUseBackendRelay() || isRelayBackendDown()) return local;

  const hasAuth = Boolean(
    getAdminToken() ||
      (typeof window !== 'undefined' && localStorage.getItem('navigator_cloud_owner_key_v1')),
  );
  if (!hasAuth) return local;

  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 2500);
    try {
      const res = await fetch(`${API_BASE}/api/venues/${encodeURIComponent(clean)}/reports`, {
        headers: buildReportAuthHeaders(false),
        signal: ctrl.signal,
      });
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (res.ok && !ct.includes('application/json')) {
        markRelayBackendDown(60_000);
        return local;
      }
      if (res.ok) {
        clearRelayBackendDown();
        const remote = (await res.json()) as VisitorCrowdReport[];
        if (Array.isArray(remote)) {
          // Merge remote + local by id (preferring whichever has a non-pending resolution if resolved locally)
          const allOtherVenues = readAllLocalReports().filter(
            (r) => r.slug.toLowerCase() !== clean,
          );
          const mergedMap = new Map<string, VisitorCrowdReport>();
          for (const loc of local) mergedMap.set(loc.id, loc);
          for (const rem of remote) {
            const existing = mergedMap.get(rem.id);
            if (!existing) {
              mergedMap.set(rem.id, rem);
            } else if (existing.status === 'pending' && rem.status !== 'pending') {
              mergedMap.set(rem.id, rem);
            }
          }
          const mergedVenue = Array.from(mergedMap.values()).sort((a, b) =>
            b.created_at.localeCompare(a.created_at),
          );
          writeAllLocalReports([...mergedVenue, ...allOtherVenues]);
          return mergedVenue;
        }
      }
    } finally {
      window.clearTimeout(timer);
    }
  } catch {
    markRelayBackendDown();
  }
  return local;
}

export async function downscaleReportPhotoToDataUrl(
  file: File,
  maxSide = 860,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width || 1;
        const h = img.naturalHeight || img.height || 1;
        const scale = Math.min(1, maxSide / Math.max(w, h));
        const cw = Math.max(32, Math.round(w * scale));
        const ch = Math.max(32, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(url);
          reject(new Error('Canvas context unavailable.'));
          return;
        }
        ctx.drawImage(img, 0, 0, cw, ch);
        let dataUrl = canvas.toDataURL('image/webp', 0.78);
        if (!dataUrl.startsWith('data:image/webp')) {
          dataUrl = canvas.toDataURL('image/jpeg', 0.78);
        }
        URL.revokeObjectURL(url);
        resolve(dataUrl);
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err instanceof Error ? err : new Error('Failed to compress photo.'));
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode attached image.'));
    };
    img.src = url;
  });
}

export async function dataUrlToImageFile(dataUrl: string, filename: string): Promise<File> {
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  return new File([blob], filename, { type: blob.type || 'image/webp' });
}

export async function submitVisitorCrowdReport(
  slug: string,
  input: {
    node_id: string;
    node_name: string;
    next_node_id?: string | null;
    edge_id?: string | null;
    level: number;
    issue_type: CrowdIssueType;
    suggested_name?: string;
    note: string;
    photo_data_url?: string | null;
  },
): Promise<VisitorCrowdReport> {
  const clean = slug.trim().toLowerCase();
  const rep: VisitorCrowdReport = {
    id: `rep-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    slug: clean,
    node_id: input.node_id,
    node_name: input.node_name,
    next_node_id: input.next_node_id ?? null,
    edge_id: input.edge_id ?? null,
    level: input.level,
    issue_type: input.issue_type,
    suggested_name: input.suggested_name?.trim() || null,
    note: input.note.trim(),
    photo_data_url: input.photo_data_url ?? null,
    status: 'pending',
    created_at: new Date().toISOString(),
    resolved_at: null,
    resolution_summary: null,
  };

  const all = readAllLocalReports();
  writeAllLocalReports([rep, ...all]);

  if (canUseBackendRelay() && !isRelayBackendDown()) {
    try {
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), 3000);
      try {
        const res = await fetch(`${API_BASE}/api/venues/${encodeURIComponent(clean)}/reports`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(rep),
          signal: ctrl.signal,
        });
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (res.ok && !ct.includes('application/json')) {
          markRelayBackendDown(60_000);
        } else if (res.ok) {
          clearRelayBackendDown();
        }
      } finally {
        window.clearTimeout(timer);
      }
    } catch {
      markRelayBackendDown();
    }
  }

  return rep;
}

export async function updateVisitorCrowdReportStatus(
  slug: string,
  reportId: string,
  status: CrowdReportStatus,
  resolutionSummary?: string,
): Promise<void> {
  const clean = slug.trim().toLowerCase();
  const nowIso = status === 'pending' ? null : new Date().toISOString();
  const all = readAllLocalReports().map((r) =>
    r.id === reportId
      ? {
          ...r,
          status,
          resolved_at: nowIso,
          resolution_summary: resolutionSummary ?? r.resolution_summary ?? null,
        }
      : r,
  );
  writeAllLocalReports(all);

  if (canUseBackendRelay() && !isRelayBackendDown()) {
    try {
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), 3000);
      try {
        await fetch(
          `${API_BASE}/api/venues/${encodeURIComponent(clean)}/reports/${encodeURIComponent(reportId)}`,
          {
            method: 'PATCH',
            headers: buildReportAuthHeaders(true),
            body: JSON.stringify({ status, resolution_summary: resolutionSummary }),
            signal: ctrl.signal,
          },
        );
      } finally {
        window.clearTimeout(timer);
      }
    } catch {
      markRelayBackendDown();
    }
  }
}
