import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  Accessibility,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Compass,
  Footprints,
  Loader2,
  MapPin,
  Maximize2,
  Minimize2,
  Navigation,
  QrCode,
  RotateCcw,
  Search,
  Siren,
  Smartphone,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import { FloorPlan2D } from '../components/FloorPlan2D';
import { ErrorState } from '../components/ErrorState';
import { answerVisitorConciergeQuery } from '../lib/aiConcierge';
import {
  computeNearestRoute,
  computeRoute,
  getVenue,
  getVenueGraph,
  getVenuePeople,
} from '../lib/api';
import { estimateWalkSteps, formatEta, formatLevel } from '../lib/locationStore';
import { computeDistancesFromNode } from '../lib/offlineRouter';
import { encodeQrMatrix } from '../lib/qrEncoder';
import type {
  GNode,
  Graph,
  Person,
  Route,
  RouteProfile,
  VenueDetail,
} from '../lib/types';

const IDLE_TIMEOUT_SECONDS = 45;

const QrMatrixSvg: React.FC<{ value: string; sizePx?: number }> = ({
  value,
  sizePx = 168,
}) => {
  const matrix = useMemo(() => encodeQrMatrix(value), [value]);
  const n = matrix.length;
  const quiet = 3;
  const total = n + quiet * 2;

  return (
    <svg
      viewBox={`0 0 ${total} ${total}`}
      width={sizePx}
      height={sizePx}
      shapeRendering="crispEdges"
      className="rounded-2xl bg-white p-1.5 shadow-lg ring-2 ring-cyan-400/50"
      aria-label="Scan QR code to open route on your phone"
    >
      <rect x={0} y={0} width={total} height={total} fill="#ffffff" />
      {matrix.map((row, y) =>
        row.map((dark, x) =>
          dark ? (
            <rect
              key={`${x}-${y}`}
              x={x + quiet}
              y={y + quiet}
              width={1}
              height={1}
              fill="#090d16"
            />
          ) : null,
        ),
      )}
    </svg>
  );
};

export const LobbyKioskPage: React.FC = () => {
  const { slug = '' } = useParams<{ slug: string }>();
  const [searchParams, setSearchParams] = useSearchParams();

  const [venue, setVenue] = useState<VenueDetail | null>(null);
  const [graph, setGraph] = useState<Graph | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Kiosk State
  const [query, setQuery] = useState('');
  const [activeTab, setActiveTab] = useState<'places' | 'people'>('places');
  const [levelFilter, setLevelFilter] = useState<number | 'all'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [profile, setProfile] = useState<RouteProfile>('walk');
  const [selectedDestId, setSelectedDestId] = useState<string | null>(null);
  const [activeMapLevel, setActiveMapLevel] = useState<number>(0);
  const [route, setRoute] = useState<Route | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeErr, setRouteErr] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Live Clock & Idle Reset Timer
  const [clockText, setClockText] = useState('');
  const [idleSeconds, setIdleSeconds] = useState(0);
  const lastInteractionRef = useRef<number>(0);

  const loadKioskBundle = useCallback(async () => {
    if (!slug) return;
    setLoading(true);
    setError(null);
    try {
      const [v, g, p] = await Promise.all([
        getVenue(slug),
        getVenueGraph(slug),
        getVenuePeople(slug),
      ]);
      setVenue(v);
      setGraph(g);
      setPeople(p);
      const ent =
        g.nodes.find((n) => n.id === v.entrance_node_id) ?? g.nodes[0];
      if (ent) setActiveMapLevel(ent.level);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load lobby kiosk.');
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    void loadKioskBundle();
  }, [loadKioskBundle]);

  // Station (where this physical kiosk TV/iPad is mounted)
  const stationNode: GNode | null = useMemo(() => {
    if (!graph || graph.nodes.length === 0) return null;
    const paramId = searchParams.get('station');
    if (paramId) {
      const found = graph.nodes.find((n) => n.id === paramId);
      if (found) return found;
    }
    const found = venue?.entrance_node_id
      ? graph.nodes.find((n) => n.id === venue.entrance_node_id)
      : undefined;
    if (found) return found;
    return (
      graph.nodes.find((n) => n.kind.toLowerCase() === 'entrance') ??
      graph.nodes.find((n) => n.kind.toLowerCase() === 'reception') ??
      graph.nodes[0]
    );
  }, [graph, venue, searchParams]);

  const resetKioskSession = useCallback(() => {
    setQuery('');
    setActiveTab('places');
    setLevelFilter('all');
    setCategoryFilter('all');
    setProfile('walk');
    setSelectedDestId(null);
    setRoute(null);
    setRouteErr(null);
    if (stationNode) setActiveMapLevel(stationNode.level);
    lastInteractionRef.current = Date.now();
    setIdleSeconds(0);
  }, [stationNode]);

  // Clock + 45s Idle Auto-Reset Watcher
  useEffect(() => {
    const updateClock = () => {
      const now = new Date();
      setClockText(
        now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      );
    };
    updateClock();
    lastInteractionRef.current = Date.now();

    const bumpActivity = () => {
      lastInteractionRef.current = Date.now();
      setIdleSeconds(0);
    };

    window.addEventListener('pointerdown', bumpActivity, { passive: true });
    window.addEventListener('keydown', bumpActivity, { passive: true });
    window.addEventListener('touchstart', bumpActivity, { passive: true });

    const interval = window.setInterval(() => {
      updateClock();
      const hasActiveSession =
        selectedDestId !== null ||
        query.trim().length > 0 ||
        categoryFilter !== 'all' ||
        levelFilter !== 'all' ||
        profile !== 'walk';
      if (!hasActiveSession) {
        lastInteractionRef.current = Date.now();
        setIdleSeconds(0);
        return;
      }
      const elapsed = Math.floor((Date.now() - lastInteractionRef.current) / 1000);
      if (elapsed >= IDLE_TIMEOUT_SECONDS) {
        resetKioskSession();
      } else {
        setIdleSeconds(elapsed);
      }
    }, 1000);

    return () => {
      window.removeEventListener('pointerdown', bumpActivity);
      window.removeEventListener('keydown', bumpActivity);
      window.removeEventListener('touchstart', bumpActivity);
      window.clearInterval(interval);
    };
  }, [
    selectedDestId,
    query,
    categoryFilter,
    levelFilter,
    profile,
    resetKioskSession,
  ]);

  // Recompute route whenever destination or accessibility profile changes
  const selectDestination = useCallback(
    async (destId: string, nextProfile?: RouteProfile) => {
      if (!slug || !stationNode || !graph) return;
      const useProf = nextProfile ?? profile;
      setSelectedDestId(destId);
      if (destId === stationNode.id) {
        setRoute(null);
        setRouteErr('You are already right here at this kiosk station!');
        return;
      }
      setRouteLoading(true);
      setRouteErr(null);
      try {
        const r = await computeRoute(slug, stationNode.id, destId, useProf);
        setRoute(r);
        const destNode = graph.nodes.find((n) => n.id === destId);
        if (destNode) setActiveMapLevel(destNode.level);
      } catch (err) {
        setRoute(null);
        setRouteErr(
          err instanceof Error
            ? err.message
            : 'No connected path found for this mode.',
        );
      } finally {
        setRouteLoading(false);
      }
    },
    [slug, stationNode, graph, profile],
  );

  const handleQuickNearestFacility = async (targetKind: string) => {
    if (!slug || !stationNode || !graph) return;
    setRouteLoading(true);
    setRouteErr(null);
    try {
      const r = await computeNearestRoute(slug, stationNode.id, targetKind, profile);
      const lastId = r.path[r.path.length - 1];
      if (lastId) {
        setSelectedDestId(lastId);
        const destNode = graph.nodes.find((n) => n.id === lastId);
        if (destNode) setActiveMapLevel(destNode.level);
      }
      setRoute(r);
    } catch (err) {
      setRouteErr(
        err instanceof Error ? err.message : `No nearby ${targetKind} found.`,
      );
    } finally {
      setRouteLoading(false);
    }
  };

  const distancesFromKiosk = useMemo(() => {
    if (!graph || !stationNode) return {};
    return computeDistancesFromNode(graph, stationNode.id);
  }, [graph, stationNode]);

  const levels = useMemo(() => {
    if (!graph) return [0];
    return Array.from(new Set(graph.nodes.map((n) => n.level))).sort((a, b) => a - b);
  }, [graph]);

  // Smart destination filtering (combines substring search + AI Concierge semantic matching!)
  const visiblePlaces = useMemo(() => {
    if (!graph || !venue) return [];
    const q = query.trim().toLowerCase();
    const base = graph.nodes.filter((n) => {
      if (!n.is_place) return false;
      if (stationNode && n.id === stationNode.id) return false;
      if (levelFilter !== 'all' && n.level !== levelFilter) return false;
      if (categoryFilter !== 'all' && (n.category || '') !== categoryFilter) return false;
      return true;
    });

    if (!q) {
      return base.sort((a, b) => {
        const da = distancesFromKiosk[a.id]?.distance_m ?? 9999;
        const db = distancesFromKiosk[b.id]?.distance_m ?? 9999;
        return da - db;
      });
    }

    const direct = base.filter((n) =>
      `${n.name} ${n.kind} ${n.category ?? ''} ${n.keywords} ${n.building_name}`
        .toLowerCase()
        .includes(q),
    );
    if (direct.length > 0) return direct;

    // Semantic fallback via AI Concierge (e.g. visitor types "fever" or "pay fees" at kiosk!)
    const ai = answerVisitorConciergeQuery({
      query,
      venue,
      graph,
      people,
      startNodeId: stationNode?.id ?? null,
    });
    const aiIds = new Set(ai.matches.map((m) => m.node.id));
    return base.filter((n) => aiIds.has(n.id));
  }, [
    graph,
    venue,
    people,
    query,
    stationNode,
    levelFilter,
    categoryFilter,
    distancesFromKiosk,
  ]);

  const visiblePeople = useMemo(() => {
    const q = query.trim().toLowerCase();
    return people.filter((p) => {
      if (levelFilter !== 'all' && p.level !== levelFilter) return false;
      if (!q) return true;
      return `${p.name} ${p.title} ${p.department} ${p.role} ${p.node_name}`
        .toLowerCase()
        .includes(q);
    });
  }, [people, query, levelFilter]);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
        setIsFullscreen(true);
      } else {
        await document.exitFullscreen();
        setIsFullscreen(false);
      }
    } catch {
      // Ignore browser fullscreen restriction
    }
  };

  const selectedDestNode = useMemo(
    () => (selectedDestId && graph ? graph.nodes.find((n) => n.id === selectedDestId) ?? null : null),
    [selectedDestId, graph],
  );

  const phoneHandoffUrl = useMemo(() => {
    if (!selectedDestNode || !stationNode || !venue) return '';
    const origin =
      typeof window !== 'undefined'
        ? window.location.origin
        : 'https://smart-navigator-vert.vercel.app';
    const qs = new URLSearchParams({
      from: stationNode.id,
      to: selectedDestNode.id,
    });
    if (profile !== 'walk') qs.set('profile', profile);
    return `${origin}/v/${venue.slug}/route?${qs.toString()}`;
  }, [selectedDestNode, stationNode, profile, venue]);

  if (loading) {
    return (
      <div className="min-h-[100dvh] bg-[#060B19] text-white flex flex-col items-center justify-center gap-3">
        <Loader2 className="h-9 w-9 animate-spin text-cyan-400" />
        <p className="text-sm font-bold text-slate-300">Starting Touch Lobby Kiosk...</p>
      </div>
    );
  }

  if (error || !venue || !graph || !stationNode) {
    return (
      <div className="min-h-[100dvh] bg-[#060B19] p-6 flex items-center justify-center">
        <ErrorState
          message={error || 'Venue map unavailable for kiosk.'}
          onRetry={() => void loadKioskBundle()}
        />
      </div>
    );
  }

  const countdownRemaining = IDLE_TIMEOUT_SECONDS - idleSeconds;

  return (
    <div className="min-h-[100dvh] bg-[#060B19] text-white flex flex-col select-none">
      {/* Idle Auto-Reset Warning Strip (last 10s) */}
      {countdownRemaining <= 10 && countdownRemaining > 0 && (
        <div className="bg-amber-400 text-slate-950 px-4 py-2 text-center text-xs sm:text-sm font-black tracking-wide animate-pulse">
          Resetting kiosk for the next visitor in {countdownRemaining}s — Tap anywhere on screen to keep viewing
        </div>
      )}

      {/* Top Kiosk Header Bar */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-[#0B1228] px-4 sm:px-6 py-3.5">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-cyan-400 to-indigo-600 shadow-lg shadow-cyan-500/20">
            <Compass className="h-6 w-6 text-white" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="font-display text-lg sm:text-2xl font-black tracking-tight truncate">
                {venue.name}
              </h1>
              <span className="rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-extrabold text-emerald-300 ring-1 ring-emerald-400/40 shrink-0">
                TOUCH KIOSK
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300 mt-0.5">
              <span className="inline-flex items-center gap-1 font-bold text-cyan-300">
                <MapPin className="h-3.5 w-3.5" />
                YOU ARE AT:
              </span>
              <select
                value={stationNode.id}
                onChange={(e) => {
                  const nextId = e.target.value;
                  const nextParams = new URLSearchParams(searchParams);
                  nextParams.set('station', nextId);
                  setSearchParams(nextParams, { replace: true });
                  setSelectedDestId(null);
                  setRoute(null);
                  const found = graph.nodes.find((n) => n.id === nextId);
                  if (found) setActiveMapLevel(found.level);
                }}
                className="rounded-lg bg-white/10 px-2 py-0.5 text-xs font-extrabold text-white ring-1 ring-white/20 focus:outline-none"
                title="Change physical kiosk location"
              >
                {graph.nodes
                  .filter((n) => n.is_place)
                  .map((n) => (
                    <option key={n.id} value={n.id} className="bg-slate-900 text-white">
                      {n.name} ({formatLevel(n.level)})
                    </option>
                  ))}
              </select>
            </div>
          </div>
        </div>

        {/* Right Controls: Clock, Wheelchair Mode, Emergency Exit, Reset, Fullscreen */}
        <div className="flex flex-wrap items-center gap-2">
          {clockText && (
            <div className="hidden md:flex items-center gap-1.5 rounded-2xl bg-white/[0.06] px-3.5 py-2 text-sm font-black text-cyan-200 ring-1 ring-white/10">
              <Clock className="h-4 w-4 text-cyan-400" />
              <span>{clockText}</span>
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              const next: RouteProfile = profile === 'wheelchair' ? 'walk' : 'wheelchair';
              setProfile(next);
              if (selectedDestId) void selectDestination(selectedDestId, next);
            }}
            className={`inline-flex min-h-[46px] items-center gap-2 rounded-2xl px-4 py-2 text-xs sm:text-sm font-extrabold ring-1 transition ${
              profile === 'wheelchair'
                ? 'bg-cyan-400 text-slate-950 ring-cyan-300 shadow-lg shadow-cyan-400/25'
                : 'bg-white/10 text-white ring-white/20 hover:bg-white/15'
            }`}
          >
            <Accessibility className="h-4 w-4" />
            <span>{profile === 'wheelchair' ? 'Wheelchair ON' : 'Wheelchair / Lift'}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleQuickNearestFacility('exit')}
            className="inline-flex min-h-[46px] items-center gap-2 rounded-2xl bg-rose-600 px-4 py-2 text-xs sm:text-sm font-extrabold text-white shadow-lg shadow-rose-600/30 hover:bg-rose-500 transition"
          >
            <Siren className="h-4 w-4" />
            <span>Nearest Exit</span>
          </button>

          {(selectedDestId || query) && (
            <button
              type="button"
              onClick={resetKioskSession}
              className="inline-flex min-h-[46px] items-center gap-1.5 rounded-2xl bg-white/10 px-3.5 py-2 text-xs sm:text-sm font-bold text-slate-200 ring-1 ring-white/20 hover:bg-white/15"
            >
              <RotateCcw className="h-4 w-4" />
              <span>Start Over</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            className="inline-flex h-[46px] w-[46px] items-center justify-center rounded-2xl bg-white/10 text-slate-200 ring-1 ring-white/15 hover:bg-white/20"
            title="Toggle Fullscreen Kiosk"
            aria-label="Toggle Fullscreen Kiosk"
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>

          <Link
            to={`/v/${venue.slug}`}
            className="inline-flex h-[46px] items-center gap-1 rounded-2xl bg-white/[0.05] px-3 text-xs font-bold text-slate-400 hover:text-white"
            title="Exit Kiosk Mode"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">Exit</span>
          </Link>
        </div>
      </header>

      {/* Main Split Touch Workspace */}
      <div className="grid flex-1 grid-cols-1 lg:grid-cols-12 gap-4 p-3 sm:p-5 overflow-y-auto lg:overflow-hidden">
        {/* LEFT COLUMN: Touch Destination Directory & Smart Search */}
        <div className="lg:col-span-5 flex flex-col max-h-[52dvh] lg:max-h-none rounded-3xl bg-[#0B1228] ring-1 ring-white/10 overflow-hidden">
          <div className="p-4 border-b border-white/10 space-y-3">
            {/* Big Search Box */}
            <div className="relative">
              <Search className="absolute left-4 top-3.5 h-5 w-5 text-cyan-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder='Tap to search room, doctor/staff, or task (e.g. "fees", "101")...'
                className="w-full rounded-2xl bg-white/10 pl-12 pr-10 py-3 text-sm font-bold text-white placeholder:text-slate-400 ring-1 ring-white/20 focus:outline-none focus:ring-2 focus:ring-cyan-400"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="absolute right-3 top-3 rounded-xl bg-white/10 p-1 text-slate-300 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            {/* Places vs Staff Toggle + Floor Pills */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-2xl bg-white/[0.06] p-1 ring-1 ring-white/10">
                <button
                  type="button"
                  onClick={() => setActiveTab('places')}
                  className={`rounded-xl px-3.5 py-1.5 text-xs font-extrabold transition ${
                    activeTab === 'places'
                      ? 'bg-gradient-to-r from-cyan-500 to-indigo-600 text-white shadow'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  Rooms &amp; Facilities ({visiblePlaces.length})
                </button>
                {people.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('people')}
                    className={`rounded-xl px-3.5 py-1.5 text-xs font-extrabold transition ${
                      activeTab === 'people'
                        ? 'bg-gradient-to-r from-cyan-500 to-indigo-600 text-white shadow'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    Doctors &amp; Staff ({visiblePeople.length})
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                <button
                  type="button"
                  onClick={() => setLevelFilter('all')}
                  className={`rounded-xl px-2.5 py-1.5 text-xs font-bold transition ${
                    levelFilter === 'all'
                      ? 'bg-cyan-400 text-slate-950 font-extrabold'
                      : 'bg-white/[0.06] text-slate-300 hover:bg-white/10'
                  }`}
                >
                  All Floors
                </button>
                {levels.map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setLevelFilter(lvl)}
                    className={`rounded-xl px-2.5 py-1.5 text-xs font-bold whitespace-nowrap transition ${
                      levelFilter === lvl
                        ? 'bg-cyan-400 text-slate-950 font-extrabold'
                        : 'bg-white/[0.06] text-slate-300 hover:bg-white/10'
                    }`}
                  >
                    {formatLevel(lvl)}
                  </button>
                ))}
              </div>
            </div>

            {/* Category Quick Pills */}
            {activeTab === 'places' && venue.categories.length > 0 && (
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                <button
                  type="button"
                  onClick={() => setCategoryFilter('all')}
                  className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-extrabold transition ${
                    categoryFilter === 'all'
                      ? 'bg-indigo-500 text-white'
                      : 'bg-white/[0.06] text-slate-300 hover:bg-white/10'
                  }`}
                >
                  All Categories
                </button>
                {venue.categories.map((cat) => (
                  <button
                    key={cat.key}
                    type="button"
                    onClick={() => setCategoryFilter(cat.key)}
                    className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-extrabold transition ${
                      categoryFilter === cat.key
                        ? 'bg-indigo-500 text-white'
                        : 'bg-white/[0.06] text-slate-300 hover:bg-white/10'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Touch Destination Tiles */}
          <div className="flex-1 overflow-y-auto p-3.5 space-y-2 max-h-[56vh] lg:max-h-[calc(100dvh-250px)]">
            {activeTab === 'places' ? (
              visiblePlaces.length === 0 ? (
                <div className="rounded-2xl bg-white/[0.04] p-8 text-center text-sm text-slate-400">
                  No matching rooms found. Try clearing filters above.
                </div>
              ) : (
                visiblePlaces.map((nd) => {
                  const active = selectedDestId === nd.id;
                  const dist = distancesFromKiosk[nd.id]?.distance_m;
                  return (
                    <button
                      key={nd.id}
                      type="button"
                      onClick={() => void selectDestination(nd.id)}
                      className={`w-full flex items-center justify-between gap-3 rounded-2xl p-3.5 text-left transition ${
                        active
                          ? 'bg-gradient-to-r from-cyan-500/25 to-indigo-600/30 ring-2 ring-cyan-400 shadow-lg'
                          : 'bg-white/[0.05] hover:bg-white/[0.09] ring-1 ring-white/10'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-sm sm:text-base font-extrabold text-white truncate">
                          {nd.name}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300 mt-0.5">
                          <span className="rounded-md bg-white/10 px-2 py-0.5 text-[11px] font-bold text-cyan-300">
                            {formatLevel(nd.level)}
                          </span>
                          {nd.building_name && <span className="truncate">{nd.building_name}</span>}
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        {dist !== undefined && Number.isFinite(dist) ? (
                          <div className="text-xs font-extrabold text-emerald-300">
                            ~{Math.round(dist)}m
                          </div>
                        ) : null}
                        <span className="mt-1 inline-flex items-center gap-1 rounded-xl bg-cyan-400/20 px-2.5 py-1 text-[11px] font-extrabold text-cyan-200">
                          <Navigation className="h-3 w-3" /> Tap for Route
                        </span>
                      </div>
                    </button>
                  );
                })
              )
            ) : visiblePeople.length === 0 ? (
              <div className="rounded-2xl bg-white/[0.04] p-8 text-center text-sm text-slate-400">
                No matching staff or doctors found.
              </div>
            ) : (
              visiblePeople.map((p) => {
                const targetId = p.target_node_id || p.node_id;
                const active = selectedDestId === targetId;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => void selectDestination(targetId)}
                    className={`w-full flex items-center justify-between gap-3 rounded-2xl p-3.5 text-left transition ${
                      active
                        ? 'bg-gradient-to-r from-cyan-500/25 to-indigo-600/30 ring-2 ring-cyan-400 shadow-lg'
                        : 'bg-white/[0.05] hover:bg-white/[0.09] ring-1 ring-white/10'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl text-sm font-black text-white"
                        style={{ backgroundColor: p.avatar_color || '#0ea5e9' }}
                      >
                        <User className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm sm:text-base font-extrabold text-white truncate">
                          {p.name}
                        </div>
                        <div className="text-xs text-slate-300 truncate">
                          {p.title} · {p.node_name} ({formatLevel(p.level)})
                        </div>
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-extrabold uppercase ${
                        p.status === 'available'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : p.status === 'moved'
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-slate-500/20 text-slate-300'
                      }`}
                    >
                      {p.status}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* RIGHT COLUMN: Live Floorplan Map + Phone QR Handoff Panel */}
        <div className="lg:col-span-7 flex flex-col gap-4 overflow-hidden">
          {/* Quick 1-Tap Facility Strip when idle */}
          {!selectedDestNode && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {(
                [
                  ['washroom', '🚻 Nearest Washroom'],
                  ['lift', '🛗 Nearest Lift'],
                  ['reception', '💁 Help Desk'],
                  ['cafeteria', '☕ Cafeteria'],
                ] as const
              ).map(([kind, label]) => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => void handleQuickNearestFacility(kind)}
                  className="rounded-2xl bg-[#0B1228] px-3.5 py-3 text-xs sm:text-sm font-extrabold text-cyan-200 ring-1 ring-white/10 hover:bg-white/10 hover:ring-cyan-400/50 transition"
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {/* Interactive 2D Floorplan Stage */}
          <div className="flex-1 min-h-[300px] rounded-3xl overflow-hidden ring-1 ring-white/15">
            <FloorPlan2D
              venue={venue}
              graph={graph}
              selectedLevel={activeMapLevel}
              onChangeLevel={setActiveMapLevel}
              startNodeId={stationNode.id}
              endNodeId={selectedDestNode?.id ?? null}
              routePath={route?.path ?? []}
              onSelectNode={(n) => void selectDestination(n.id)}
              dark
            />
          </div>

          {/* Bottom Phone QR Handoff & Route Summary Card */}
          {selectedDestNode ? (
            <div className="rounded-3xl bg-gradient-to-r from-[#0B1228] via-indigo-950/90 to-[#0B1228] p-4 sm:p-5 ring-2 ring-cyan-400/50 shadow-2xl">
              {routeLoading ? (
                <div className="flex items-center justify-center gap-2 py-8 text-sm font-bold text-cyan-300">
                  <Loader2 className="h-5 w-5 animate-spin" />
                  <span>Computing best path from {stationNode.name}...</span>
                </div>
              ) : routeErr ? (
                <div className="flex items-center gap-2 text-sm font-bold text-rose-300 py-4">
                  <AlertTriangle className="h-5 w-5 shrink-0" />
                  <span>{routeErr}</span>
                </div>
              ) : route ? (
                <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
                  {/* Route Stats & First Steps */}
                  <div className="flex-1 min-w-0 space-y-2.5 w-full">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-extrabold text-emerald-300 ring-1 ring-emerald-400/40">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        ROUTE READY
                      </span>
                      <span className="text-xs font-bold text-slate-300">
                        {stationNode.name} →{' '}
                        <strong className="text-white">{selectedDestNode.name}</strong> (
                        {formatLevel(selectedDestNode.level)})
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-sm sm:text-base font-black">
                      <span className="rounded-xl bg-white/10 px-3 py-1.5 text-cyan-300">
                        {Math.round(route.distance_m)}m
                      </span>
                      <span className="rounded-xl bg-white/10 px-3 py-1.5 text-white inline-flex items-center gap-1.5">
                        <Footprints className="h-4 w-4 text-cyan-400" />~
                        {estimateWalkSteps(route.distance_m)} steps
                      </span>
                      <span className="rounded-xl bg-white/10 px-3 py-1.5 text-emerald-300">
                        {formatEta(route.eta_s)}
                      </span>
                    </div>

                    <div className="space-y-1 max-h-28 overflow-y-auto pr-1 text-xs text-slate-200">
                      {route.steps.slice(0, 4).map((st, idx) => (
                        <div key={`${st.node_id}-${idx}`} className="flex items-start gap-2">
                          <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-cyan-500/30 text-[10px] font-black text-cyan-200 mt-0.5">
                            {idx + 1}
                          </span>
                          <span className="truncate">{st.instruction}</span>
                        </div>
                      ))}
                      {route.steps.length > 4 && (
                        <div className="text-[11px] font-bold text-cyan-300 pl-6">
                          + {route.steps.length - 4} more steps on your phone...
                        </div>
                      )}
                    </div>
                  </div>

                  {/* QR Code Phone Handoff */}
                  <div className="flex items-center gap-3.5 rounded-2xl bg-white/[0.06] p-3 ring-1 ring-white/15 shrink-0">
                    <QrMatrixSvg value={phoneHandoffUrl} sizePx={136} />
                    <div className="max-w-[165px] space-y-1.5">
                      <div className="inline-flex items-center gap-1 text-xs font-black uppercase tracking-wider text-cyan-300">
                        <Smartphone className="h-4 w-4" />
                        <span>Take It With You</span>
                      </div>
                      <p className="text-[11px] text-slate-300 leading-snug">
                        Scan with your phone camera for live voice guidance &amp; 360° photos as you walk!
                      </p>
                      <Link
                        to={`/v/${venue.slug}/route?from=${encodeURIComponent(stationNode.id)}&to=${encodeURIComponent(selectedDestNode.id)}${profile !== 'walk' ? `&profile=${profile}` : ''}`}
                        className="inline-flex items-center gap-1 text-[11px] font-extrabold text-cyan-300 hover:underline"
                      >
                        <QrCode className="h-3 w-3" /> Open Full Route View →
                      </Link>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="rounded-3xl bg-[#0B1228] px-5 py-4 ring-1 ring-white/10 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <Sparkles className="h-6 w-6 text-cyan-400 shrink-0" />
                <div>
                  <div className="text-sm font-extrabold text-white">
                    Tap any room, doctor, or facility on the left (or directly on the map)
                  </div>
                  <div className="text-xs text-slate-400">
                    Get instant floorplan directions here, then scan the QR code to carry voice navigation on your phone!
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
