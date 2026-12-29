import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Link,
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
  useSearchParams,
} from 'react-router-dom';
import {
  Activity,
  Camera,
  Compass,
  ExternalLink,
  Loader2,
  LogOut,
  Map as MapIcon,
  Monitor,
  Plus,
  ShieldAlert,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {
  clearAdminSession,
  createAdminFloor,
  createAdminVenue,
  getAdminToken,
  getAdminUser,
  getAdminVenues,
  uploadAdminVenueCover,
} from '../../lib/api';
import { ErrorState } from '../../components/ErrorState';
import {
  CROWD_REPORTS_CHANGED_EVENT,
  fetchVenueCrowdReports,
  getPendingCrowdReportCount,
} from '../../lib/crowdReportsStore';
import { AdminVenueContext } from './adminVenueContext';
import type { VenueSummary, VenueType } from '../../lib/types';

const SELECTED_VENUE_KEY = 'navigator_admin_selected_venue';

const DIRECT_TABS = [
  {
    to: '/admin/map-editor',
    label: '1. Map Setup',
    icon: MapIcon,
  },
  {
    to: '/admin/dataset',
    label: '2. Room Photos',
    icon: Camera,
  },
  {
    to: '/admin/people',
    label: 'Staff',
    icon: Users,
  },
  {
    to: '/admin/closures',
    label: 'Closures',
    icon: ShieldAlert,
  },
  {
    to: '/admin/overview',
    label: 'Stats',
    icon: Activity,
  },
];

export const AdminLayout: React.FC = () => {
  const token = getAdminToken();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [venues, setVenues] = useState<VenueSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const hasLoadedOnceRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  // "+ New Place" Complete Setup Modal State
  const [createOpen, setCreateOpen] = useState(false);
  const [vName, setVName] = useState('');
  const [vSlug, setVSlug] = useState('');
  const [vType, setVType] = useState<VenueType>('campus');
  const [vCity, setVCity] = useState('');
  const [vInitialBldg, setVInitialBldg] = useState('Main Building');
  const [vFloorCount, setVFloorCount] = useState<number>(1);
  const [vCoverFile, setVCoverFile] = useState<File | null>(null);
  const [creatingVenue, setCreatingVenue] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);

  // Never pre-populate another user's venue slug before verifying strict ownership!
  const [selectedSlug, setSelectedSlugState] = useState<string>('');
  const [pendingReportsCount, setPendingReportsCount] = useState<number>(0);

  useEffect(() => {
    if (!selectedSlug) {
      setPendingReportsCount(0);
      return;
    }
    setPendingReportsCount(getPendingCrowdReportCount(selectedSlug));
    void fetchVenueCrowdReports(selectedSlug).then((list) => {
      setPendingReportsCount(list.filter((r) => r.status === 'pending').length);
    });
    const syncCount = () => {
      setPendingReportsCount(getPendingCrowdReportCount(selectedSlug));
    };
    window.addEventListener(CROWD_REPORTS_CHANGED_EVENT, syncCount);
    window.addEventListener('storage', syncCount);
    return () => {
      window.removeEventListener(CROWD_REPORTS_CHANGED_EVENT, syncCount);
      window.removeEventListener('storage', syncCount);
    };
  }, [selectedSlug]);

  const setSelectedSlug = useCallback(
    (slug: string) => {
      setSelectedSlugState(slug);
      try {
        if (slug) localStorage.setItem(SELECTED_VENUE_KEY, slug);
        else localStorage.removeItem(SELECTED_VENUE_KEY);
      } catch {
        // Ignore
      }
      const next = new URLSearchParams(searchParams);
      if (slug) next.set('venue', slug);
      else next.delete('venue');
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  const refreshVenues = useCallback(async () => {
    // Only show full-page loading screen on the very first load — never unmount <Outlet /> during publish/upload!
    if (!hasLoadedOnceRef.current) {
      setLoading(true);
    }
    setError(null);
    try {
      // Strictly returns ONLY venues built/owned by the currently signed-in account
      const list = await getAdminVenues();
      setVenues(list);
      if (list.length > 0) {
        const queryVenue = searchParams.get('venue');
        const saved = localStorage.getItem(SELECTED_VENUE_KEY);
        const match =
          list.find((v) => v.slug === queryVenue) ||
          list.find((v) => v.slug === saved) ||
          list[0];
        if (match) {
          setSelectedSlugState(match.slug);
          try {
            localStorage.setItem(SELECTED_VENUE_KEY, match.slug);
          } catch {
            // Ignore
          }
          if (queryVenue && queryVenue !== match.slug) {
            const next = new URLSearchParams(searchParams);
            next.set('venue', match.slug);
            setSearchParams(next, { replace: true });
          }
        }
      } else {
        setSelectedSlugState('');
        try {
          localStorage.removeItem(SELECTED_VENUE_KEY);
        } catch {
          // Ignore
        }
        if (searchParams.get('venue')) {
          const next = new URLSearchParams(searchParams);
          next.delete('venue');
          setSearchParams(next, { replace: true });
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load your places.');
    } finally {
      hasLoadedOnceRef.current = true;
      setLoading(false);
    }
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    if (token) {
      void refreshVenues();
    }
  }, [token, refreshVenues]);

  if (!token) {
    const venueParam = searchParams.get('venue');
    return (
      <Navigate
        to={
          venueParam
            ? `/admin/login?venue=${encodeURIComponent(venueParam)}`
            : '/admin/login'
        }
        replace
      />
    );
  }

  // Send /admin directly to 1. Map Setup so admin starts on the simple 1-2-3 setup guide
  if (location.pathname === '/admin' || location.pathname === '/admin/') {
    return (
      <Navigate
        to={
          selectedSlug
            ? `/admin/map-editor?venue=${encodeURIComponent(selectedSlug)}`
            : '/admin/map-editor'
        }
        replace
      />
    );
  }

  const selectedVenue = venues.find((v) => v.slug === selectedSlug) ?? null;

  const handleLogout = () => {
    clearAdminSession();
    navigate('/admin/login', { replace: true });
  };

  const handleCreateVenue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vName.trim()) return;
    setCreatingVenue(true);
    setCreateErr(null);
    try {
      const created = await createAdminVenue({
        name: vName.trim(),
        slug: vSlug.trim() || undefined,
        type: vType,
        city: vCity.trim() || 'Campus',
        tagline: `Indoor navigation for ${vName.trim()}`,
        description: '',
        accent: '#0ea5e9',
        initial_building_name: vInitialBldg.trim() || 'Main Building',
        initial_floor_name: 'Ground Floor',
      });

      const bldgId = `${created.slug}:main`;
      for (let lvl = 1; lvl < vFloorCount; lvl++) {
        await createAdminFloor(created.slug, { building_id: bldgId, level: lvl });
      }
      if (vCoverFile) {
        await uploadAdminVenueCover(created.slug, vCoverFile);
      }

      setCreateOpen(false);
      setVName('');
      setVSlug('');
      setVCity('');
      setVInitialBldg('Main Building');
      setVFloorCount(1);
      setVCoverFile(null);
      await refreshVenues();
      setSelectedSlug(created.slug);
      navigate(`/admin/dataset?venue=${encodeURIComponent(created.slug)}`);
    } catch (err) {
      setCreateErr(err instanceof Error ? err.message : 'Could not create place.');
    } finally {
      setCreatingVenue(false);
    }
  };

  return (
    <AdminVenueContext.Provider
      value={{
        venues,
        selectedSlug,
        selectedVenue,
        setSelectedSlug,
        refreshVenues,
      }}
    >
      <div className="min-h-screen w-full max-w-[100vw] overflow-x-clip bg-slate-100 text-slate-900 flex flex-col">
        {/* ================================================================= */}
        {/* DIRECT TOP ADMIN BAR (Top Tabs on Desktop, Bottom App Bar on Phone)*/}
        {/* ================================================================= */}
        <header className="sticky top-0 z-30 bg-[#070B18] text-white border-b border-white/10 shadow-lg safe-top-header">
          <div className="max-w-6xl mx-auto px-3 sm:px-6 py-2.5 space-y-2.5">
            {/* Row 1: Campus Switcher + "+ New Place" + Live Map + Logout */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <Link
                  to="/"
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-400 to-indigo-600 text-white shadow"
                  title="Home"
                  aria-label="Home"
                >
                  <Compass className="h-4 w-4" />
                </Link>

                {venues.length > 1 ? (
                  <select
                    value={selectedSlug}
                    onChange={(e) => setSelectedSlug(e.target.value)}
                    aria-label="Select your campus"
                    className="h-10 min-w-0 max-w-[140px] sm:max-w-xs truncate rounded-xl bg-[#0F172A] px-2.5 py-0 text-sm font-extrabold leading-normal text-white ring-1 ring-white/20 focus:outline-none focus:ring-2 focus:ring-cyan-400"
                  >
                    {venues.map((v) => (
                      <option key={v.slug} value={v.slug}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="font-display text-sm sm:text-base font-extrabold text-white truncate">
                    {selectedVenue?.name || 'Admin Portal'}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setCreateOpen(true)}
                  className="inline-flex h-10 items-center justify-center gap-1 rounded-xl bg-emerald-500 px-2.5 sm:px-3 text-xs font-extrabold text-slate-950 shadow hover:bg-emerald-400 active:scale-95 transition"
                >
                  <Plus className="h-4 w-4 stroke-[2.5] shrink-0" />
                  <span className="sm:hidden">New</span>
                  <span className="hidden sm:inline">New Place</span>
                </button>

                {selectedSlug && (
                  <>
                    <Link
                      to={`/kiosk/${encodeURIComponent(selectedSlug)}`}
                      className="inline-flex h-10 min-w-[40px] items-center justify-center gap-1 rounded-xl bg-white/10 px-2.5 text-xs font-bold text-indigo-300 ring-1 ring-white/15 hover:bg-white/15 transition"
                      title="Launch Touch-Screen Lobby Kiosk Mode"
                      aria-label="Launch Lobby Kiosk Mode"
                    >
                      <Monitor className="h-4 w-4" />
                      <span className="hidden md:inline">Kiosk</span>
                    </Link>
                    <Link
                      to={`/v/${encodeURIComponent(selectedSlug)}`}
                      className="inline-flex h-10 min-w-[40px] items-center justify-center gap-1 rounded-xl bg-white/10 px-2.5 text-xs font-bold text-cyan-300 ring-1 ring-white/15 hover:bg-white/15 transition"
                      title="Open Public Map"
                      aria-label="Open Public Map"
                    >
                      <ExternalLink className="h-4 w-4" />
                      <span className="hidden sm:inline">Live Map</span>
                    </Link>
                  </>
                )}

                <Link
                  to={
                    selectedSlug
                      ? `/admin/profile?venue=${encodeURIComponent(selectedSlug)}`
                      : '/admin/profile'
                  }
                  className={`inline-flex h-10 min-w-[40px] items-center justify-center gap-1 rounded-xl px-2.5 text-xs font-bold ring-1 transition ${
                    location.pathname.startsWith('/admin/profile')
                      ? 'bg-indigo-600 text-white ring-indigo-400'
                      : 'bg-white/10 text-slate-200 ring-white/15 hover:bg-white/15'
                  }`}
                  title={`Account & Security Vault (${getAdminUser()?.email || 'Profile'})`}
                  aria-label="Account and Security"
                >
                  <UserCheck className="h-4 w-4 text-emerald-300" />
                  <span className="hidden sm:inline">Account</span>
                </Link>

                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 text-slate-300 ring-1 ring-white/15 hover:bg-rose-500/20 hover:text-rose-300 transition"
                  title="Sign Out"
                  aria-label="Sign Out"
                >
                  <LogOut className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Row 2 (Tablet/Desktop): Always-Visible Direct Navigation Tabs */}
            {selectedSlug && (
              <nav className="hidden sm:grid sm:grid-cols-5 gap-1.5">
                {DIRECT_TABS.map((tab) => {
                  const Icon = tab.icon;
                  const isActive = location.pathname.startsWith(tab.to);
                  const targetHref = `${tab.to}?venue=${encodeURIComponent(selectedSlug)}`;

                  return (
                    <Link
                      key={tab.to}
                      to={targetHref}
                      className={`flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl px-2 py-2 text-xs font-extrabold whitespace-nowrap transition ${
                        isActive
                          ? 'bg-gradient-to-r from-cyan-500 to-indigo-600 text-white shadow'
                          : 'bg-white/[0.06] text-slate-300 hover:bg-white/[0.12] hover:text-white'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span>{tab.label}</span>
                      {tab.to === '/admin/closures' && pendingReportsCount > 0 && (
                        <span className="rounded-full bg-rose-500 px-1.5 py-0.2 text-[10px] font-black text-white">
                          {pendingReportsCount}
                        </span>
                      )}
                    </Link>
                  );
                })}
              </nav>
            )}
          </div>
        </header>

        {/* Main Admin Workspace (Extra bottom padding on phones for Native Bottom Tab Bar) */}
        <main className="flex-1 w-full max-w-6xl mx-auto p-3 sm:p-6 pb-24 sm:pb-6 min-w-0">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-24">
              <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
              <p className="mt-3 text-sm font-semibold text-slate-500">
                Loading Admin Portal...
              </p>
            </div>
          ) : error ? (
            <ErrorState message={error} onRetry={() => void refreshVenues()} />
          ) : !selectedSlug && !location.pathname.startsWith('/admin/profile') ? (
            <div className="mx-auto max-w-md rounded-3xl bg-white p-8 text-center shadow-lg ring-1 ring-slate-200 space-y-4 mt-8">
              <h2 className="font-display text-xl font-extrabold text-slate-950">
                Create Your Own Place
              </h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                You only have access to maps and photos that <strong>you</strong> build. Tap below to create your campus, building, or office.
              </p>
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="w-full inline-flex items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-5 py-3 text-sm font-extrabold text-white shadow hover:bg-emerald-500 transition"
              >
                <Plus className="h-4 w-4" />
                Create New Place
              </button>
            </div>
          ) : (
            <Outlet />
          )}
        </main>

        {/* Mobile Native App Sticky Bottom Tab Bar (Zero tab clipping & 1-handed thumb ergonomics) */}
        {selectedSlug && (
          <nav
            aria-label="Admin Studio Mobile Navigation"
            className="sm:hidden fixed bottom-0 inset-x-0 z-40 border-t border-white/15 bg-[#070B18] px-1.5 pt-1.5 shadow-[0_-8px_28px_rgba(0,0,0,0.55)] safe-bottom-bar"
          >
            <div className="grid grid-cols-5 gap-1">
              {DIRECT_TABS.map((tab) => {
                const Icon = tab.icon;
                const isActive = location.pathname.startsWith(tab.to);
                const targetHref = `${tab.to}?venue=${encodeURIComponent(selectedSlug)}`;

                return (
                  <Link
                    key={`mob-${tab.to}`}
                    to={targetHref}
                    className={`flex min-h-[54px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1.5 text-[10px] font-extrabold transition active:scale-95 ${
                      isActive
                        ? 'bg-gradient-to-b from-cyan-500 to-indigo-600 text-white shadow-md'
                        : 'text-slate-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <div className="relative">
                      <Icon className="h-4 w-4 shrink-0" />
                      {tab.to === '/admin/closures' && pendingReportsCount > 0 && (
                        <span className="absolute -top-1.5 -right-2.5 rounded-full bg-rose-500 px-1 text-[9px] font-black text-white">
                          {pendingReportsCount}
                        </span>
                      )}
                    </div>
                    <span className="leading-none truncate max-w-full">{tab.label}</span>
                  </Link>
                );
              })}
            </div>
          </nav>
        )}

        {/* Simple "+ New Place" Modal */}
        {createOpen && (
          <div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/75 p-0 sm:p-4"
            onClick={() => setCreateOpen(false)}
          >
            <div
              className="w-full max-w-md max-h-[92dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-white p-5 sm:p-6 shadow-2xl ring-1 ring-slate-200 space-y-4 safe-bottom-bar"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <h2 className="font-display text-lg font-extrabold text-slate-950">
                  Add New Place / Campus
                </h2>
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 bg-slate-100 hover:bg-slate-200 hover:text-slate-800"
                  aria-label="Close modal"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {createErr && (
                <div className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700 ring-1 ring-rose-200">
                  {createErr}
                </div>
              )}

              <form onSubmit={(e) => void handleCreateVenue(e)} className="space-y-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Place / College Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={vName}
                    onChange={(e) => setVName(e.target.value)}
                    placeholder="e.g. MITE Block B"
                    className="w-full rounded-xl bg-slate-50 px-3.5 py-2.5 text-sm font-semibold text-slate-900 ring-1 ring-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Type
                    </label>
                    <select
                      value={vType}
                      onChange={(e) => setVType(e.target.value as VenueType)}
                      className="w-full rounded-xl bg-slate-50 px-3 py-2.5 text-sm font-semibold text-slate-900 ring-1 ring-slate-200"
                    >
                      <option value="campus">College / Campus</option>
                      <option value="hospital">Hospital</option>
                      <option value="office">Office</option>
                      <option value="mall">Mall / Building</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      City
                    </label>
                    <input
                      type="text"
                      value={vCity}
                      onChange={(e) => setVCity(e.target.value)}
                      placeholder="e.g. Moodabidri"
                      className="w-full rounded-xl bg-slate-50 px-3 py-2.5 text-sm font-semibold text-slate-900 ring-1 ring-slate-200"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Main Building Name
                    </label>
                    <input
                      type="text"
                      value={vInitialBldg}
                      onChange={(e) => setVInitialBldg(e.target.value)}
                      placeholder="Main Building"
                      className="w-full rounded-xl bg-slate-50 px-3.5 py-2.5 text-sm font-semibold text-slate-900 ring-1 ring-slate-200"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Floors to Create
                    </label>
                    <select
                      value={String(vFloorCount)}
                      onChange={(e) => setVFloorCount(Number(e.target.value))}
                      className="w-full rounded-xl bg-slate-50 px-3 py-2.5 text-sm font-semibold text-slate-900 ring-1 ring-slate-200"
                    >
                      <option value="1">Ground Floor Only</option>
                      <option value="2">Ground + 1st Floor</option>
                      <option value="3">Ground + 2 Floors</option>
                      <option value="4">Ground + 3 Floors</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Custom URL Slug (Optional)
                    </label>
                    <input
                      type="text"
                      value={vSlug}
                      onChange={(e) => setVSlug(e.target.value)}
                      placeholder="e.g. mite-cs-block"
                      className="w-full rounded-xl bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-900 ring-1 ring-slate-200"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Cover Photo (Optional)
                    </label>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={(e) => setVCoverFile(e.target.files?.[0] ?? null)}
                      className="w-full rounded-xl bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 ring-1 ring-slate-200 file:mr-2 file:rounded-lg file:border-0 file:bg-indigo-600 file:px-2.5 file:py-1 file:text-xs file:font-bold file:text-white"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setCreateOpen(false)}
                    className="rounded-xl bg-slate-100 px-4 py-2.5 text-xs font-bold text-slate-700"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={creatingVenue}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-extrabold text-white shadow hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {creatingVenue ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Plus className="h-4 w-4" />
                    )}
                    Create Place
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    </AdminVenueContext.Provider>
  );
};
