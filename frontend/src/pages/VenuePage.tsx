import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Box,
  Camera,
  Check,
  CheckCircle2,
  Compass,
  Download,
  Flag,
  Footprints,
  GraduationCap,
  Layers,
  ListChecks,
  Loader2,
  Map as MapIcon,
  MapPin,
  Mic,
  MicOff,
  Moon,
  Navigation,
  Plus,
  QrCode,
  Search,
  Share2,
  ShieldCheck,
  Sparkles,
  Sun,
  User,
  Users,
  X,
} from 'lucide-react';
import { FloorPlan2D } from '../components/FloorPlan2D';
import { IsometricVenueArt } from '../components/VenueCard';
import { PhotoLocateModal, type ConfirmedSpot } from '../components/PhotoLocateModal';
import { QrScannerModal } from '../components/QrScannerModal';
import { ReportMapIssueModal } from '../components/ReportMapIssueModal';
import { StatusChip, VenueTypeBadge } from '../components/StatusChip';
import { ErrorState, Skeleton3D, VenueHubSkeleton } from '../components/ErrorState';
import { Canvas3DErrorBoundary } from '../components/ErrorBoundary';
import {
  getVenue,
  getVenueGraph,
  getVenuePeople,
  mediaUrl,
  saveBuildingOfflinePack,
  searchVenue,
} from '../lib/api';
import { getSavedOfflineVenues } from '../lib/cloudSync';
import { getVenueExamRules, lookupExamOrEvent } from '../lib/examStore';
import { parseSpokenNavigationCommand } from '../lib/voiceCommandParser';
import {
  formatDistanceUnit,
  formatHumanDistance,
  formatLevel,
  useDistanceUnit,
  useVisitorLocation,
} from '../lib/locationStore';
import { buildVenueAccentStyle, useVisualTheme } from '../lib/themeStore';
import {
  computeDistancesFromNode,
  loadBundledOfflineSnapshot,
} from '../lib/offlineRouter';
import { getFacilityOperatingStatus } from '../lib/datasetIntelligence';
import type {
  GNode,
  Graph,
  Person,
  SearchResponse,
  VenueDetail,
} from '../lib/types';

const Venue3D = lazy(() => import('../components/Venue3D'));

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  0: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  results: {
    0: SpeechRecognitionResultLike;
  };
}
interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionInstance) | null {
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionInstance;
    webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const VenuePage: React.FC = () => {
  const { slug = '' } = useParams<{ slug: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { location: visitorLoc, setLocation: setVisitorLoc } = useVisitorLocation(slug);
  const { unit: distUnit, toggleUnit: toggleDistUnit } = useDistanceUnit();
  const { isCyber, toggleTheme } = useVisualTheme();
  const [quickDestId, setQuickDestId] = useState('');
  const [privacyOpen, setPrivacyOpen] = useState(false);

  const meetNodeParam = searchParams.get('meet') || '';
  const atNodeParam = searchParams.get('at') || '';
  const [activeLearningToast, setActiveLearningToast] = useState<string | null>(null);

  const [venue, setVenue] = useState<VenueDetail | null>(null);
  const [graph, setGraph] = useState<Graph | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Locate Modal State
  const [locateOpen, setLocateOpen] = useState(false);
  const [qrScanOpen, setQrScanOpen] = useState(false);
  const [droppedFile, setDroppedFile] = useState<File | null>(null);
  const [queuedDest, setQueuedDest] = useState<{
    nodeId: string;
    name: string;
  } | null>(null);

  // Friendly notice banner
  const [nearestNotice, setNearestNotice] = useState<string | null>(null);

  // Multi-Stop Visit Checklist State
  const [tripStops, setTripStops] = useState<GNode[]>([]);

  // Smart Search State
  const [searchQuery, setSearchQuery] = useState('');
  const [searchRes, setSearchRes] = useState<SearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [listening, setListening] = useState(false);

  // Issue reporter & 1-Tap Offline Pack (maps + photos + hallway videos)
  const [reportIssueOpen, setReportIssueOpen] = useState(false);
  const [offlinePct, setOfflinePct] = useState<number | null>(null);
  const [offlineReady, setOfflineReady] = useState<boolean>(() =>
    Boolean(getSavedOfflineVenues()[slug]),
  );

  // Twin & Places State (default 2D floorplan for instant clarity & blueprint visibility)
  const [twinMode, setTwinMode] = useState<'3d' | '2d'>('2d');
  const [selectedLevel, setSelectedLevel] = useState<number | 'all'>('all');
  const [inspectedNode, setInspectedNode] = useState<GNode | null>(null);
  const [activeCategory, setActiveCategory] = useState<string>('all');
  const [showAllPlaces, setShowAllPlaces] = useState(false);
  const [failedPhotoUrls, setFailedPhotoUrls] = useState<Set<string>>(() => new Set());
  const markPhotoFailed = (rawUrl: string) => {
    setFailedPhotoUrls((prev) => {
      if (prev.has(rawUrl)) return prev;
      const next = new Set(prev);
      next.add(rawUrl);
      return next;
    });
  };

  const loadVenueBundle = useCallback(async () => {
    if (!slug) return;
    setLoading(true);
    setError(null);
    try {
      const [vDetail, vGraph, vPeople] = await Promise.all([
        getVenue(slug),
        getVenueGraph(slug),
        getVenuePeople(slug).catch(() => [] as Person[]),
      ]);
      setVenue(vDetail);
      setGraph(vGraph);
      setPeople(vPeople);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load venue digital twin.',
      );
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    void loadVenueBundle();
  }, [loadVenueBundle]);

  // Debounced Smart Search
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q || !slug) {
      setSearchRes(null);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      searchVenue(slug, q, visitorLoc?.nodeId)
        .then((res) => {
          if (!cancelled) setSearchRes(res);
        })
        .catch(() => {
          if (!cancelled) setSearchRes({ query: q, interpreted: null, results: [] });
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery, slug, visitorLoc?.nodeId]);

  const allLevels = useMemo(() => {
    if (!venue || !graph) return [0];
    const s = new Set<number>();
    venue.buildings.forEach((b) => b.floors.forEach((f) => s.add(f.level)));
    graph.nodes.forEach((n) => s.add(n.level));
    const arr = Array.from(s).sort((a, b) => a - b);
    return arr.length ? arr : [0];
  }, [venue, graph]);

  const placeNodes = useMemo(
    () => (graph ? graph.nodes.filter((n) => n.is_place) : []),
    [graph],
  );

  const entranceNode = useMemo(() => {
    if (!venue || !graph) return null;
    if (venue.entrance_node_id) {
      const found = graph.nodes.find((n) => n.id === venue.entrance_node_id);
      if (found) return found;
    }
    return (
      graph.nodes.find((n) => n.kind.toLowerCase().includes('entrance')) ??
      placeNodes[0] ??
      graph.nodes[0] ??
      null
    );
  }, [venue, graph, placeNodes]);

  const meetNode = useMemo(
    () => (meetNodeParam && graph ? graph.nodes.find((n) => n.id === meetNodeParam) ?? null : null),
    [graph, meetNodeParam],
  );

  const qrCheckinNode = useMemo(
    () => (atNodeParam && graph ? graph.nodes.find((n) => n.id === atNodeParam) ?? null : null),
    [graph, atNodeParam],
  );

  // Instant 100%-confidence auto-checkin when scanning a QR Checkpoint sticker (?at=<nodeId>)
  useEffect(() => {
    if (!qrCheckinNode) return;
    if (visitorLoc?.nodeId !== qrCheckinNode.id) {
      setVisitorLoc({
        nodeId: qrCheckinNode.id,
        name: qrCheckinNode.name,
        buildingName: qrCheckinNode.building_name,
        level: qrCheckinNode.level,
        floorName: qrCheckinNode.floor_name,
        headingDeg: null,
        source: 'manual',
        updatedAt: Date.now(),
      });
      setSelectedLevel(qrCheckinNode.level);
    }
  }, [qrCheckinNode, visitorLoc?.nodeId, setVisitorLoc]);

  const [sortByNearest, setSortByNearest] = useState(true);
  const [meetCopiedToast, setMeetCopiedToast] = useState<string | null>(null);

  // Automatic Gate-Level Offline Preload: warm compact graph & visual signature index for zero-signal basements
  useEffect(() => {
    void loadBundledOfflineSnapshot();
  }, [slug]);

  const handleSaveBuildingOffline = async () => {
    if (!slug || offlinePct !== null) return;
    setOfflinePct(5);
    try {
      const res = await saveBuildingOfflinePack(slug, (pct) => setOfflinePct(pct));
      setOfflineReady(true);
      setMeetCopiedToast(
        res.cachedVideos > 0
          ? `Saved offline! Floor maps, photos & ${res.cachedVideos} hallway video(s) work with 0 signal.`
          : 'Saved offline! Building floor maps & room photos work with 0 signal.',
      );
      window.setTimeout(() => setMeetCopiedToast(null), 4200);
    } finally {
      window.setTimeout(() => setOfflinePct(null), 500);
    }
  };

  // 1-Tap WhatsApp "Send Direct Walking Video to This Room"
  const handleWhatsAppRoomDirections = async (targetNode: GNode) => {
    if (!slug) return;
    const gate =
      entranceNode && entranceNode.id !== targetNode.id
        ? entranceNode
        : placeNodes.find((n) => n.id !== targetNode.id) ?? null;
    const directUrl = gate
      ? `${window.location.origin}/v/${encodeURIComponent(slug)}/route?from=${encodeURIComponent(gate.id)}&to=${encodeURIComponent(targetNode.id)}`
      : `${window.location.origin}/v/${encodeURIComponent(slug)}?at=${encodeURIComponent(targetNode.id)}`;
    const floorLabel = formatLevel(targetNode.level, targetNode.floor_name);
    const msg = gate
      ? `Walk straight to ${targetNode.name} (${floorLabel}) inside ${venue?.name || slug} — tap for live hallway video & map directions from ${gate.name}: ${directUrl}`
      : `${targetNode.name} (${floorLabel}) inside ${venue?.name || slug}: ${directUrl}`;

    try {
      await navigator.clipboard.writeText(directUrl);
    } catch {
      // Ignore clipboard error
    }
    setMeetCopiedToast(`Link copied & opening WhatsApp for ${targetNode.name}!`);
    window.setTimeout(() => setMeetCopiedToast(null), 3200);
    window.open(
      `https://wa.me/?text=${encodeURIComponent(msg)}`,
      '_blank',
      'noopener,noreferrer',
    );
  };

  const handleShareMeetLink = async (nodeId: string, nodeName: string) => {
    const found = graph?.nodes.find((n) => n.id === nodeId);
    if (found) {
      await handleWhatsAppRoomDirections(found);
      return;
    }
    if (!slug) return;
    const url = `${window.location.origin}/v/${encodeURIComponent(slug)}?meet=${encodeURIComponent(nodeId)}`;
    try {
      await navigator.clipboard.writeText(url);
      setMeetCopiedToast(`Copied directions link for ${nodeName}!`);
      window.setTimeout(() => setMeetCopiedToast(null), 3200);
    } catch {
      // Ignore
    }
  };

  const distanceOriginId = visitorLoc?.nodeId ?? entranceNode?.id ?? null;
  const distanceOriginLabel = visitorLoc?.name ?? entranceNode?.name ?? 'Main Entrance';

  const distancesByNodeId = useMemo(
    () => computeDistancesFromNode(graph, distanceOriginId),
    [graph, distanceOriginId],
  );

  const filteredPlaces = useMemo(() => {
    const base =
      activeCategory === 'all'
        ? placeNodes
        : placeNodes.filter((n) => n.category === activeCategory);
    if (!sortByNearest || !distanceOriginId) return base;
    return [...base].sort((a, b) => {
      const da = distancesByNodeId[a.id]?.distance_m ?? Number.MAX_SAFE_INTEGER;
      const db = distancesByNodeId[b.id]?.distance_m ?? Number.MAX_SAFE_INTEGER;
      return da - db;
    });
  }, [placeNodes, activeCategory, sortByNearest, distanceOriginId, distancesByNodeId]);

  const examHits = useMemo(() => {
    if (!graph || !searchQuery.trim()) return [];
    const rules = getVenueExamRules(slug, graph.nodes);
    return lookupExamOrEvent(searchQuery, rules);
  }, [slug, graph, searchQuery]);

  const startVoiceSearch = () => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      alert('Voice search is not supported in this browser. Try Chrome or Edge.');
      return;
    }
    try {
      const rec = new Ctor();
      rec.lang = 'en-IN';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      setListening(true);
      rec.onresult = (event) => {
        const transcript = event.results[0]?.[0]?.transcript;
        if (!transcript) return;
        if (graph && slug) {
          const cmd = parseSpokenNavigationCommand(
            transcript,
            graph,
            people,
            visitorLoc?.nodeId || entranceNode?.id || placeNodes[0]?.id || null,
          );
          if (cmd && cmd.matched) {
            if (cmd.usedExplicitOrigin) {
              const origNode = graph.nodes.find((n) => n.id === cmd.fromNodeId);
              if (origNode) {
                setVisitorLoc({
                  nodeId: origNode.id,
                  name: origNode.name,
                  buildingName: origNode.building_name,
                  level: origNode.level,
                  floorName: origNode.floor_name,
                  headingDeg: null,
                  source: 'manual',
                  updatedAt: Date.now(),
                });
              }
            }
            navigate(
              `/v/${encodeURIComponent(slug)}/route?from=${encodeURIComponent(cmd.fromNodeId)}&to=${encodeURIComponent(cmd.toNodeId)}&profile=${encodeURIComponent(cmd.profile)}&autovoice=1`,
            );
            return;
          }
        }
        setSearchQuery(transcript);
      };
      rec.onerror = () => setListening(false);
      rec.onend = () => setListening(false);
      rec.start();
    } catch {
      setListening(false);
    }
  };

  const handleNavigateToDestination = (destNodeId: string, destName: string) => {
    const fromId = visitorLoc?.nodeId || entranceNode?.id || placeNodes[0]?.id || '';
    if (fromId && fromId === destNodeId) {
      const altStart = placeNodes.find((n) => n.id !== destNodeId);
      if (!visitorLoc?.nodeId && altStart) {
        navigate(
          `/v/${slug}/route?from=${encodeURIComponent(altStart.id)}&to=${encodeURIComponent(destNodeId)}&fromEntrance=1`,
        );
        return;
      }
      setNearestNotice(
        `Your starting point is already "${destName}". Pick a different room to go to, or change your starting spot above!`,
      );
      window.setTimeout(() => setNearestNotice(null), 4500);
      return;
    }
    if (fromId) {
      const fallbackFlag = visitorLoc?.nodeId ? '' : '&fromEntrance=1';
      navigate(
        `/v/${slug}/route?from=${encodeURIComponent(fromId)}&to=${encodeURIComponent(destNodeId)}${fallbackFlag}`,
      );
      return;
    }
    setQueuedDest({ nodeId: destNodeId, name: destName });
    setDroppedFile(null);
    setLocateOpen(true);
  };

  const handleSpotConfirmed = (spot: ConfirmedSpot) => {
    setVisitorLoc({
      nodeId: spot.nodeId,
      name: spot.name,
      buildingName: spot.buildingName,
      level: spot.level,
      floorName: spot.floorName,
      headingDeg: spot.headingDeg ?? null,
      source: spot.source,
      updatedAt: Date.now(),
    });
    setSelectedLevel(spot.level);
    if (spot.activeLearningPromoted) {
      setActiveLearningToast(
        'Starting spot saved!',
      );
      window.setTimeout(() => setActiveLearningToast(null), 4500);
    }
    const targetDestId = queuedDest?.nodeId || spot.navigateToNodeId || null;
    if (targetDestId && targetDestId !== spot.nodeId) {
      setQueuedDest(null);
      navigate(
        `/v/${slug}/route?from=${encodeURIComponent(spot.nodeId)}&to=${encodeURIComponent(targetDestId)}`,
      );
    }
  };

  const toggleTripStop = (node: GNode) => {
    setTripStops((prev) => {
      if (prev.some((p) => p.id === node.id)) {
        return prev.filter((p) => p.id !== node.id);
      }
      if (prev.length >= 5) return prev;
      return [...prev, node];
    });
  };

  const launchMultiStopTrip = (optimizeOrder: boolean) => {
    if (tripStops.length === 0) return;
    const originId = visitorLoc?.nodeId ?? entranceNode?.id;
    if (!originId) {
      setLocateOpen(true);
      return;
    }
    const allStopIds = [originId, ...tripStops.map((s) => s.id).filter((id) => id !== originId)];
    if (allStopIds.length < 2) return;
    const optQuery = optimizeOrder ? '&optimize=1' : '';
    navigate(
      `/v/${slug}/route?from=${encodeURIComponent(allStopIds[0])}&to=${encodeURIComponent(
        allStopIds[allStopIds.length - 1],
      )}&stops=${encodeURIComponent(allStopIds.join(','))}${optQuery}`,
    );
  };

  if (loading) {
    return <VenueHubSkeleton />;
  }

  if (error || !venue || !graph) {
    return (
      <div className="min-h-screen bg-slate-50 p-6">
        <div className="max-w-3xl mx-auto pt-12">
          <Link
            to="/venues"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 mb-4"
          >
            <ArrowLeft className="h-4 w-4" /> Back to Venues
          </Link>
          <ErrorState
            title="Unable to Load Venue"
            message={error || 'Venue not found.'}
            onRetry={() => void loadVenueBundle()}
          />
        </div>
      </div>
    );
  }

  const peopleSectionTitle =
    venue.type === 'hospital'
      ? 'Doctors & Specialists On-Duty'
      : venue.type === 'campus'
        ? 'Faculty & Lab Coordinators'
        : 'Directory & Staff On-Duty';

  return (
    <div
      style={buildVenueAccentStyle(venue.accent)}
      className="visitor-surface venue-aurora-backdrop min-h-[100dvh] w-full max-w-[100vw] overflow-x-clip bg-slate-50 text-slate-900 pb-24"
    >
      {/* =================================================================== */}
      {/* STICKY TOP VENUE HUB BAR (Strict Single-Row on Phones)              */}
      {/* =================================================================== */}
      <header className="sticky top-0 z-40 border-b border-white/10 bg-[#070B18] sm:bg-[#070B18]/95 sm:backdrop-blur-md text-white safe-top-header">
        <div className="mx-auto flex max-w-7xl flex-nowrap items-center justify-between gap-2 sm:gap-3 px-3 sm:px-6 lg:px-8 py-2.5 sm:py-3">
          {/* Left: Back + Venue Identity */}
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
            <Link
              to="/venues"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/[0.07] text-slate-300 ring-1 ring-white/10 hover:bg-white/15 hover:text-white transition"
              title="All Venues"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <div className="min-w-0 overflow-hidden">
              <div className="flex items-center gap-2 min-w-0">
                <h1 className="font-display text-sm sm:text-lg font-extrabold truncate">
                  {venue.name}
                </h1>
                <div className="hidden xl:block shrink-0">
                  <VenueTypeBadge type={venue.type} dark />
                </div>
                {venue.owner_name && (
                  <span className="hidden xl:inline-flex items-center gap-1 rounded-md bg-white/[0.07] px-2 py-0.5 text-[10px] font-semibold text-cyan-300 ring-1 ring-white/10 shrink-0">
                    <ShieldCheck className="h-3 w-3 text-emerald-400" />
                    Mapped by {venue.owner_name}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400 truncate">
                {venue.city} · {venue.stats.buildings} Buildings · {venue.stats.places} Places
              </p>
            </div>
          </div>

          {/* Right: Current Location Pill + Essential Quick Actions */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Visitor Current Location Pill */}
            <button
              type="button"
              onClick={() => {
                setQueuedDest(null);
                setDroppedFile(null);
                setLocateOpen(true);
              }}
              className={`inline-flex h-10 items-center justify-center gap-1.5 rounded-xl px-2.5 sm:px-3 text-xs font-semibold transition ring-1 ${
                visitorLoc
                  ? 'bg-emerald-500/15 text-emerald-200 ring-emerald-400/35 hover:bg-emerald-500/25'
                  : 'bg-amber-500/15 text-amber-200 ring-amber-400/35 hover:bg-amber-500/25'
              }`}
            >
              {visitorLoc ? (
                <>
                  <span className="h-2 w-2 rounded-full bg-emerald-400 shrink-0" />
                  <span className="max-w-[76px] sm:max-w-[160px] truncate">
                    {visitorLoc.name}
                  </span>
                  <span className="hidden sm:inline text-[10px] underline opacity-80">Change</span>
                </>
              ) : (
                <>
                  <Camera className="h-3.5 w-3.5 text-amber-300 shrink-0" />
                  <span className="lg:hidden">Spot</span>
                  <span className="hidden lg:inline">Set Start Spot</span>
                </>
              )}
            </button>

            {/* 1-Tap Save Building & Videos Offline Pill */}
            <button
              type="button"
              disabled={offlinePct !== null}
              onClick={() => void handleSaveBuildingOffline()}
              className={`inline-flex h-10 items-center justify-center gap-1.5 rounded-xl px-2.5 sm:px-3 text-xs font-extrabold ring-1 transition ${
                offlineReady
                  ? 'bg-emerald-500/20 text-emerald-200 ring-emerald-400/40 hover:bg-emerald-500/30'
                  : 'bg-white/[0.07] text-cyan-200 ring-white/15 hover:bg-white/15'
              }`}
              title="Download floor maps, room photos, and hallway videos so this building works even with zero internet signal"
            >
              {offlinePct !== null ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-300 shrink-0" />
                  <span>{offlinePct}%</span>
                </>
              ) : offlineReady ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                  <span className="hidden sm:inline">Offline Ready</span>
                </>
              ) : (
                <>
                  <Download className="h-3.5 w-3.5 text-cyan-300 shrink-0" />
                  <span className="hidden sm:inline">Save Offline</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={toggleDistUnit}
              className="inline-flex h-10 items-center justify-center rounded-xl bg-white/[0.07] px-2.5 text-xs font-extrabold text-cyan-200 ring-1 ring-white/10 hover:bg-white/15 transition"
              title="Switch distance units between Meters and Feet"
              aria-label="Toggle distance units"
            >
              {distUnit === 'm' ? 'm' : 'ft'}
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              className={`inline-flex h-10 w-10 items-center justify-center rounded-xl ring-1 transition ${
                isCyber
                  ? 'bg-cyan-500/20 text-amber-300 ring-cyan-400/40 hover:bg-cyan-500/30'
                  : 'bg-white/[0.07] text-cyan-300 ring-white/10 hover:bg-white/15'
              }`}
              title={isCyber ? 'Switch to Daylight Theme' : 'Switch to Dark Theme'}
              aria-label="Toggle visual theme"
            >
              {isCyber ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            {people.length > 0 && (
              <Link
                to={`/v/${slug}/people`}
                className="inline-flex h-10 min-w-[40px] items-center justify-center gap-1.5 rounded-xl bg-white/[0.07] px-2.5 sm:px-3 text-xs font-semibold text-slate-200 ring-1 ring-white/10 hover:bg-white/15 hover:text-white transition"
                title="People Directory"
              >
                <Users className="h-4 w-4 text-cyan-400" />
                <span className="hidden sm:inline">People</span>
              </Link>
            )}
          </div>
        </div>
      </header>

      {/* =================================================================== */}
      {/* QR CHECKPOINT INSTANT AUTO-CHECK-IN BANNER (WHEN ?at=<nodeId>)      */}
      {/* =================================================================== */}
      {qrCheckinNode && (
        <div className="bg-gradient-to-r from-cyan-700 via-sky-700 to-indigo-800 text-white border-b border-white/15">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-400/20 ring-1 ring-emerald-300/40">
                <CheckCircle2 className="h-4 w-4 text-emerald-300" />
              </div>
              <div className="text-xs sm:text-sm">
                <span className="font-extrabold uppercase tracking-wider text-cyan-200 mr-2">
                  ✅ QR Checkpoint Verified (100% Confidence):
                </span>
                Your starting location is locked at{' '}
                <strong className="underline decoration-white/60">
                  {qrCheckinNode.name}
                </strong>{' '}
                ({qrCheckinNode.building_name} · {formatLevel(qrCheckinNode.level, qrCheckinNode.floor_name)}). Pick any destination below!
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                const next = new URLSearchParams(searchParams);
                next.delete('at');
                setSearchParams(next);
              }}
              className="rounded-lg p-1.5 text-white/80 hover:bg-white/15 hover:text-white"
              aria-label="Dismiss QR banner"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* ACTIVE LEARNING PROMOTION TOAST BANNER                              */}
      {/* =================================================================== */}
      {activeLearningToast && (
        <div className="bg-indigo-950 text-indigo-100 border-b border-indigo-400/30">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-2.5 flex items-center justify-between gap-3 text-xs font-semibold">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-cyan-400 shrink-0" />
              <span>{activeLearningToast}</span>
            </div>
            <button
              type="button"
              onClick={() => setActiveLearningToast(null)}
              className="text-indigo-300 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* "MEET ME HERE" DEEP-LINK HANDOFF BANNER (WHEN ?meet=<nodeId>)       */}
      {/* =================================================================== */}
      {meetNode && (
        <div className="bg-gradient-to-r from-emerald-600 via-teal-600 to-cyan-700 text-white border-b border-white/15">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/15 ring-1 ring-white/25">
                <Share2 className="h-4 w-4 text-white" />
              </div>
              <div className="text-xs sm:text-sm">
                <span className="font-bold uppercase tracking-wider text-emerald-100 mr-2">
                  Meet Me Here Invite:
                </span>
                Someone shared their indoor spot at{' '}
                <strong className="underline decoration-white/60">
                  {meetNode.name}
                </strong>{' '}
                ({meetNode.building_name} · {formatLevel(meetNode.level, meetNode.floor_name)}).
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleNavigateToDestination(meetNode.id, meetNode.name)}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-xs font-extrabold text-slate-950 shadow-md hover:bg-emerald-50 transition"
              >
                <Navigation className="h-3.5 w-3.5 text-emerald-600" />
                {visitorLoc ? 'Route to Meet Them' : 'Upload My Photo & Route'}
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = new URLSearchParams(searchParams);
                  next.delete('meet');
                  setSearchParams(next);
                }}
                className="flex h-10 w-10 items-center justify-center rounded-xl text-white/80 hover:bg-white/15 hover:text-white"
                aria-label="Dismiss meet invite"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {meetCopiedToast && (
        <div className="bg-indigo-600 text-white px-4 py-2 text-center text-xs font-extrabold shadow">
          🤝 {meetCopiedToast}
        </div>
      )}

      {/* =================================================================== */}
      {/* ONE SIMPLE, UNIFIED "GET DIRECTIONS" BOX (NO DUPLICATE HEROES!)     */}
      {/* =================================================================== */}
      <div className="bg-gradient-to-b from-[#070B18] via-[#0B1329] to-slate-50 pt-4 sm:pt-6 pb-6 sm:pb-8">
        <div className="mx-auto max-w-7xl px-3.5 sm:px-6 lg:px-8 space-y-4">
          <div className="rounded-3xl bg-white p-4 sm:p-6 shadow-xl ring-1 ring-slate-200/90 space-y-5">
            {/* Card Header */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h2 className="font-display text-lg sm:text-xl font-extrabold text-slate-950 flex items-center gap-2">
                  <Navigation className="h-5 w-5 text-emerald-600" />
                  Get Indoor Directions
                </h2>
                <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                  Choose where you are starting and where you want to go — or tap any room below.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {(() => {
                  const activeSpotNode =
                    placeNodes.find((p) => p.id === visitorLoc?.nodeId) ||
                    entranceNode ||
                    placeNodes[0] ||
                    null;
                  if (!activeSpotNode) return null;
                  return (
                    <button
                      type="button"
                      onClick={() => void handleWhatsAppRoomDirections(activeSpotNode)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-50 px-3 py-1.5 text-xs font-extrabold text-emerald-800 ring-1 ring-emerald-200 hover:bg-emerald-100 transition"
                      title={`Send a WhatsApp link with walking video directions straight to ${activeSpotNode.name}`}
                    >
                      <Share2 className="h-3.5 w-3.5 text-emerald-600" />
                      <span>Send Directions to {activeSpotNode.name}</span>
                    </button>
                  );
                })()}
                <button
                  type="button"
                  onClick={() => setPrivacyOpen(true)}
                  className="text-xs font-semibold text-slate-500 hover:text-indigo-600 underline"
                >
                  Privacy Info
                </button>
              </div>
            </div>

            {/* Step 1 & Step 2 Clean Two-Column Form */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
              {/* 1. WHERE ARE YOU STARTING? */}
              <div className="lg:col-span-5 space-y-1.5">
                <label className="block text-xs font-extrabold uppercase tracking-wider text-slate-600">
                  1. Where are you right now?
                </label>
                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                  <select
                    value={visitorLoc?.nodeId || entranceNode?.id || placeNodes[0]?.id || ''}
                    onChange={(e) => {
                      const picked = placeNodes.find((p) => p.id === e.target.value);
                      if (!picked) return;
                      setVisitorLoc({
                        nodeId: picked.id,
                        name: picked.name,
                        buildingName: picked.building_name,
                        level: picked.level,
                        floorName: picked.floor_name,
                        headingDeg: null,
                        source: 'manual',
                        updatedAt: Date.now(),
                      });
                      setSelectedLevel(picked.level);
                    }}
                    aria-label="Your current room or entrance"
                    className="min-h-[46px] flex-1 min-w-[180px] rounded-2xl bg-slate-50 px-3.5 py-2.5 text-sm font-bold text-slate-900 ring-1 ring-slate-200 focus:bg-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                  >
                    {placeNodes.length === 0 && <option value="">No rooms added yet</option>}
                    {placeNodes.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.name} ({formatLevel(n.level, n.floor_name)})
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={() => {
                      setQueuedDest(null);
                      setDroppedFile(null);
                      setLocateOpen(true);
                    }}
                    className="min-h-[46px] inline-flex items-center justify-center gap-1.5 rounded-2xl bg-cyan-50 px-3.5 py-2 text-xs font-extrabold text-cyan-900 ring-1 ring-cyan-200 hover:bg-cyan-100 transition shrink-0"
                    title="Take a photo of the nearest door number to set your spot"
                  >
                    <Camera className="h-4 w-4 text-cyan-700" />
                    <span>Door Photo</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setQrScanOpen(true)}
                    className="min-h-[46px] inline-flex items-center justify-center gap-1.5 rounded-2xl bg-indigo-50 px-3 py-2 text-xs font-extrabold text-indigo-900 ring-1 ring-indigo-200 hover:bg-indigo-100 transition shrink-0"
                    title="Scan a door QR code sticker"
                  >
                    <QrCode className="h-4 w-4 text-indigo-700" />
                    <span>QR</span>
                  </button>
                </div>
              </div>

              {/* 2. WHERE DO YOU WANT TO GO? */}
              <div className="lg:col-span-5 space-y-1.5">
                <label className="block text-xs font-extrabold uppercase tracking-wider text-indigo-600">
                  2. Where do you want to go?
                </label>
                <div className="flex items-center gap-2">
                  <select
                    value={quickDestId}
                    onChange={(e) => setQuickDestId(e.target.value)}
                    aria-label="Destination room"
                    className="min-h-[46px] flex-1 rounded-2xl bg-slate-50 px-3.5 py-2.5 text-sm font-bold text-slate-900 ring-1 ring-slate-200 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="">Choose destination room...</option>
                    {placeNodes
                      .filter(
                        (n) =>
                          n.id !==
                          (visitorLoc?.nodeId || entranceNode?.id || placeNodes[0]?.id),
                      )
                      .map((n) => {
                        const distM = distancesByNodeId[n.id]?.distance_m;
                        return (
                          <option key={n.id} value={n.id}>
                            {n.name} ({formatLevel(n.level, n.floor_name)}
                            {distM ? ` · ${formatDistanceUnit(distM, distUnit)}` : ''})
                          </option>
                        );
                      })}
                  </select>
                </div>
              </div>

              {/* 3. BIG START BUTTON */}
              <div className="lg:col-span-2">
                <button
                  type="button"
                  disabled={!quickDestId}
                  onClick={() => {
                    const dest = placeNodes.find((p) => p.id === quickDestId);
                    if (!quickDestId) return;
                    handleNavigateToDestination(quickDestId, dest?.name || 'Destination');
                  }}
                  className="min-h-[46px] w-full inline-flex items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-emerald-500 to-cyan-500 px-4 py-2.5 text-sm font-black text-slate-950 shadow-md hover:brightness-105 disabled:opacity-40 transition"
                >
                  <Navigation className="h-4 w-4" />
                  <span>Show Way</span>
                </button>
              </div>
            </div>

            {/* Search by typing or voice */}
            <div className="space-y-2.5 pt-1">
              <div className="relative flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="absolute left-3.5 top-3.5 h-4 w-4 text-slate-400" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder='Type a room, or tap mic & say "From Room 301 to Room 305"...'
                    className="w-full min-h-[44px] rounded-2xl bg-slate-50 pl-10 pr-10 py-2.5 text-sm font-medium text-slate-900 ring-1 ring-slate-200/90 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-3.5 top-3 text-slate-400 hover:text-slate-700"
                      aria-label="Clear search"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={startVoiceSearch}
                  className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ring-1 transition ${
                    listening
                      ? 'bg-rose-600 text-white ring-rose-400 animate-pulse'
                      : 'bg-slate-100 text-slate-700 ring-slate-200 hover:bg-indigo-50 hover:text-indigo-600'
                  }`}
                  title='Speak a full sentence like "Take me from Room 301 to Room 305 without stairs"'
                  aria-label="Voice search and hands-free navigation"
                >
                  {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                </button>
              </div>

              {/* Instant Search Results */}
              {searchQuery.trim() !== '' && (
                <div className="space-y-2">
                  {examHits.map((hit) => (
                    <div
                      key={hit.rule.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-slate-900 p-3.5 text-white shadow"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <GraduationCap className="h-5 w-5 text-emerald-400 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-emerald-300">
                            {hit.rule.title} {hit.computedSeat ? `· ${hit.computedSeat}` : ''}
                          </div>
                          <div className="font-display text-sm font-extrabold truncate">
                            Room: {hit.rule.roomName}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          handleNavigateToDestination(hit.rule.nodeId, hit.rule.roomName)
                        }
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-400 px-3.5 py-2 text-xs font-black text-slate-950"
                      >
                        <Navigation className="h-3.5 w-3.5" />
                        <span>Show Way</span>
                      </button>
                    </div>
                  ))}

                  {searching && (
                    <div className="flex items-center gap-2 text-xs text-slate-500 py-1.5">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
                      Searching...
                    </div>
                  )}

                  {!searching &&
                    searchRes &&
                    searchRes.results.length === 0 &&
                    examHits.length === 0 && (
                      <div className="rounded-xl bg-slate-50 p-3.5 text-center text-xs text-slate-500">
                        No room or person matched &ldquo;{searchQuery}&rdquo;. Try another room number or tap a room below.
                      </div>
                    )}

                  {searchRes && searchRes.results.length > 0 && (
                    <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200 bg-white thin-scrollbar">
                      {searchRes.results.map((r) => (
                        <button
                          key={`${r.type}-${r.id}`}
                          type="button"
                          onClick={() => handleNavigateToDestination(r.node_id, r.name)}
                          className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-indigo-50/60 transition"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                                r.type === 'person'
                                  ? 'bg-indigo-100 text-indigo-700'
                                  : 'bg-cyan-100 text-cyan-700'
                              }`}
                            >
                              {r.type === 'person' ? (
                                <User className="h-4 w-4" />
                              ) : (
                                <MapPin className="h-4 w-4" />
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-bold text-slate-900 truncate">
                                  {r.name}
                                </span>
                                {r.status && <StatusChip status={r.status} />}
                              </div>
                              <div className="text-xs text-slate-500 truncate">{r.subtitle}</div>
                            </div>
                          </div>

                          <span className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white shrink-0">
                            Show Way
                            <ArrowRight className="h-3.5 w-3.5" />
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Quick 1-Tap Rooms Strip (No Typing Needed) */}
              {!searchQuery && placeNodes.length > 0 && (
                <div className="pt-1 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-extrabold text-slate-700">
                      Quick-Tap Rooms (1 tap to start walking):
                    </span>
                    <span className="text-[11px] text-slate-400">Swipe for more →</span>
                  </div>
                  <div className="flex gap-2.5 overflow-x-auto pb-1 thin-scrollbar snap-x">
                    {placeNodes
                      .filter(
                        (rm) =>
                          placeNodes.length <= 1 ||
                          rm.id !== (visitorLoc?.nodeId || entranceNode?.id),
                      )
                      .slice(0, 14)
                      .map((rm) => (
                        <button
                          key={`visual-card-${rm.id}`}
                          type="button"
                          onClick={() => handleNavigateToDestination(rm.id, rm.name)}
                          className="group snap-start shrink-0 w-32 sm:w-36 overflow-hidden rounded-2xl bg-white text-left ring-1 ring-slate-200 shadow-sm hover:ring-2 hover:ring-emerald-500 active:scale-95 transition flex flex-col"
                        >
                          <div className="relative h-20 w-full bg-slate-900 overflow-hidden flex items-center justify-center">
                            {rm.photo_url && !failedPhotoUrls.has(rm.photo_url) ? (
                              <img
                                src={mediaUrl(rm.photo_url)}
                                alt={rm.name}
                                loading="lazy"
                                onError={() => markPhotoFailed(rm.photo_url!)}
                                className="h-full w-full object-cover object-center group-hover:scale-105 transition-transform duration-300"
                              />
                            ) : (
                              <MapPin className="h-5 w-5 text-cyan-400" />
                            )}
                            <span className="absolute top-1.5 left-1.5 rounded-md bg-slate-950/85 px-1.5 py-0.5 text-[9px] font-extrabold text-cyan-300">
                              {formatLevel(rm.level, rm.floor_name)}
                            </span>
                          </div>
                          <div className="p-2.5 flex-1 flex flex-col justify-between gap-1">
                            <div className="text-xs font-extrabold text-slate-900 truncate">
                              {rm.name}
                            </div>
                            <div className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700">
                              <Navigation className="h-3 w-3 shrink-0" />
                              <span>Go Here →</span>
                            </div>
                          </div>
                        </button>
                      ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {nearestNotice && (
            <div className="rounded-xl bg-amber-50 px-4 py-2.5 text-xs font-semibold text-amber-900 ring-1 ring-amber-200">
              {nearestNotice}
            </div>
          )}
        </div>
      </div>

      {/* =================================================================== */}
      {/* MAIN CONTENT: 3D DIGITAL TWIN / 2D BLUEPRINT + DIRECTORY            */}
      {/* =================================================================== */}
      <main className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 space-y-12">
        {/* INTERACTIVE 3D DIGITAL TWIN + 2D FLOOR PLAN */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="visitor-heading font-display text-xl sm:text-2xl font-extrabold text-slate-950 flex items-center gap-2">
                <Compass className="h-6 w-6 text-indigo-600" />
                Building Floor Map
              </h2>
              <p className="visitor-muted text-xs sm:text-sm text-slate-500">
                Tap any room on the map to see its photo, set it as your starting spot, or get directions.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              {/* Floor Filter Pills (for 3D mode) */}
              {twinMode === '3d' && (
                <div className="flex flex-wrap items-center gap-1 rounded-xl bg-white p-1 ring-1 ring-slate-200">
                  <button
                    type="button"
                    onClick={() => setSelectedLevel('all')}
                    className={`min-h-[40px] rounded-lg px-3 py-2 text-xs font-semibold transition ${
                      selectedLevel === 'all'
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    All Floors
                  </button>
                  {allLevels.map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => setSelectedLevel(lvl)}
                      className={`min-h-[40px] rounded-lg px-3 py-2 text-xs font-semibold transition ${
                        selectedLevel === lvl
                          ? 'bg-slate-900 text-white'
                          : 'text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {formatLevel(lvl)}
                    </button>
                  ))}
                </div>
              )}

              {/* Floor Map / 3D View Switcher */}
              <div className="flex items-center rounded-xl bg-slate-200/80 p-1">
                <button
                  type="button"
                  onClick={() => {
                    setTwinMode('2d');
                    if (selectedLevel === 'all') {
                      setSelectedLevel(visitorLoc?.level ?? allLevels[0] ?? 0);
                    }
                  }}
                  className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
                    twinMode === '2d'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <MapIcon className="h-3.5 w-3.5 text-cyan-600" />
                  Floor Map
                </button>
                <button
                  type="button"
                  onClick={() => setTwinMode('3d')}
                  className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
                    twinMode === '3d'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Box className="h-3.5 w-3.5 text-indigo-600" />
                  3D View
                </button>
              </div>
            </div>
          </div>

          <div className="relative h-[450px] sm:h-[530px] w-full">
            {twinMode === '3d' ? (
              <Canvas3DErrorBoundary
                fallbackTitle="3D Twin Paused"
                onFallbackTo2D={() => {
                  setTwinMode('2d');
                  if (selectedLevel === 'all') {
                    setSelectedLevel(visitorLoc?.level ?? allLevels[0] ?? 0);
                  }
                }}
              >
                <Suspense fallback={<Skeleton3D />}>
                  <Venue3D
                    venue={venue}
                    graph={graph}
                    selectedLevel={selectedLevel}
                    selectedNodeId={inspectedNode?.id}
                    startNodeId={visitorLoc?.nodeId}
                    onSelectNode={(n) => setInspectedNode(n)}
                  />
                </Suspense>
              </Canvas3DErrorBoundary>
            ) : (
              <FloorPlan2D
                venue={venue}
                graph={graph}
                selectedLevel={
                  typeof selectedLevel === 'number'
                    ? selectedLevel
                    : visitorLoc?.level ?? allLevels[0] ?? 0
                }
                onChangeLevel={(lvl) => setSelectedLevel(lvl)}
                selectedNodeId={inspectedNode?.id}
                startNodeId={visitorLoc?.nodeId}
                headingDeg={visitorLoc?.headingDeg ?? null}
                onSelectNode={(n) => setInspectedNode(n)}
                dark={isCyber}
              />
            )}

            {/* Selected Node Inspector Overlay Card (Anchored Bottom-Right so it NEVER overlaps 3D/2D top toolbars!) */}
            {inspectedNode && (
              <div className="card absolute inset-x-3 bottom-3 sm:left-auto sm:right-3 sm:w-80 z-30 overflow-hidden rounded-2xl bg-white shadow-2xl ring-1 ring-slate-900/10 transition-all">
                <div className="relative h-40 w-full bg-slate-950 overflow-hidden">
                  {inspectedNode.photo_url && !failedPhotoUrls.has(inspectedNode.photo_url) ? (
                    <img
                      src={mediaUrl(inspectedNode.photo_url)}
                      alt={inspectedNode.name}
                      onError={() => markPhotoFailed(inspectedNode.photo_url!)}
                      className="h-full w-full object-contain bg-slate-950"
                    />
                  ) : (
                    <IsometricVenueArt
                      accent={venue.accent || '#0ea5e9'}
                      buildings={1}
                      floors={Math.max(2, Math.abs(inspectedNode.level) + 2)}
                      compact
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => setInspectedNode(null)}
                    className="absolute right-2 top-2 rounded-full bg-slate-950/75 p-1.5 text-white hover:bg-slate-950 transition"
                    aria-label="Close inspector"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">
                        {inspectedNode.building_name} ·{' '}
                        {formatLevel(inspectedNode.level, inspectedNode.floor_name)}
                      </div>
                      <h3 className="font-display text-base font-extrabold text-slate-900">
                        {inspectedNode.name}
                      </h3>
                      <p className="text-xs text-slate-500 capitalize">
                        {inspectedNode.kind.replace(/_/g, ' ')} ·{' '}
                        {inspectedNode.photo_count} reference{' '}
                        {inspectedNode.photo_count === 1 ? 'photo' : 'photos'}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setVisitorLoc({
                          nodeId: inspectedNode.id,
                          name: inspectedNode.name,
                          buildingName: inspectedNode.building_name,
                          level: inspectedNode.level,
                          floorName: inspectedNode.floor_name,
                          headingDeg: null,
                          source: 'manual',
                          updatedAt: Date.now(),
                        });
                        setInspectedNode(null);
                      }}
                      className="btn-ghost text-xs py-2 px-2.5"
                    >
                      <MapPin className="h-3.5 w-3.5 text-emerald-600" />
                      I'm Here
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleNavigateToDestination(
                          inspectedNode.id,
                          inspectedNode.name,
                        )
                      }
                      className="btn-primary text-xs py-2 px-2.5"
                    >
                      <Navigation className="h-3.5 w-3.5" />
                      Navigate
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* DOCTORS & STAFF ON-DUTY PREVIEW STRIP */}
        {people.length > 0 && (
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="visitor-heading font-display text-xl font-extrabold text-slate-950">
                  {peopleSectionTitle}
                </h2>
                <p className="visitor-muted text-xs sm:text-sm text-slate-500">
                  Live status & automatic cabin relocation routing
                </p>
              </div>
              <Link
                to={`/v/${slug}/people`}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-bold text-indigo-600 hover:bg-indigo-50 hover:text-indigo-500 transition shrink-0"
              >
                Full Directory ({people.length})
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {people.slice(0, 6).map((p) => (
                <div
                  key={p.id}
                  className="card p-4 flex flex-col justify-between gap-3 hover:shadow-lift transition"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl text-sm font-extrabold text-white shadow-sm"
                        style={{ backgroundColor: p.avatar_color || '#4f46e5' }}
                      >
                        {p.name
                          .split(' ')
                          .slice(0, 2)
                          .map((s) => s[0])
                          .join('')
                          .toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <h3 className="font-display text-sm font-bold text-slate-900 truncate">
                          {p.name}
                        </h3>
                        <p className="text-xs text-slate-500 truncate">
                          {p.title} · {p.department}
                        </p>
                      </div>
                    </div>
                    <StatusChip status={p.status} />
                  </div>

                  {p.status_note && (
                    <div className="rounded-xl bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-900 ring-1 ring-sky-200/70">
                      {p.status_note}
                    </div>
                  )}

                  <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs">
                    <span className="text-slate-500 truncate pr-2">
                      {(() => {
                        const relocated =
                          p.status === 'moved' && p.target_node_id !== p.node_id
                            ? graph.nodes.find((n) => n.id === p.target_node_id)
                            : null;
                        return relocated
                          ? `${relocated.building_name} · ${relocated.name} (from ${p.node_name})`
                          : `${p.building_name} · ${p.node_name}`;
                      })()}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        handleNavigateToDestination(p.target_node_id, p.name)
                      }
                      className="inline-flex min-h-[40px] items-center gap-1 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-indigo-500 shrink-0 transition"
                    >
                      Navigate
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* PLACES DIRECTORY WITH CATEGORY FILTER CHIPS + MULTI-STOP TRIP CHECKLIST */}
        <section className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="visitor-heading font-display text-xl font-extrabold text-slate-950 flex items-center gap-2">
                <Layers className="h-5 w-5 text-cyan-600" />
                Departments, Rooms & Facilities
              </h2>
              <p className="visitor-muted text-xs sm:text-sm text-slate-500">
                Walking distances measured from{' '}
                <strong className="visitor-heading text-slate-800">{distanceOriginLabel}</strong> · tap{' '}
                <strong>+ Trip</strong> for multi-stop visits
              </p>
            </div>
            {distanceOriginId && (
              <button
                type="button"
                onClick={() => setSortByNearest((v) => !v)}
                className={`min-h-[40px] self-start sm:self-auto inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-extrabold ring-1 transition shrink-0 ${
                  sortByNearest
                    ? 'bg-cyan-600 text-white ring-cyan-600 shadow-sm'
                    : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-100'
                }`}
              >
                <Footprints className="h-3.5 w-3.5 shrink-0" />
                <span>{sortByNearest ? 'Sorted: Nearest First' : 'Sort by Nearest'}</span>
              </button>
            )}
          </div>

          {/* Category Filter Chips (Clean multi-line wrap — zero clipping on narrow phones) */}
          <div className="flex flex-wrap items-center gap-2 pb-1">
            <button
              type="button"
              onClick={() => setActiveCategory('all')}
              className={`min-h-[40px] whitespace-nowrap rounded-full px-3.5 py-2 text-xs font-bold transition ${
                activeCategory === 'all'
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100'
              }`}
            >
              All Places ({placeNodes.length})
            </button>
            {venue.categories.map((cat) => (
              <button
                key={cat.key}
                type="button"
                onClick={() => setActiveCategory(cat.key)}
                className={`min-h-[40px] whitespace-nowrap rounded-full px-3.5 py-2 text-xs font-bold transition ${
                  activeCategory === cat.key
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100'
                }`}
              >
                {cat.label} ({cat.count})
              </button>
            ))}
          </div>

          {/* Places Grid (Paginated on Mobile for 60fps Smoothness) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {(showAllPlaces || activeCategory !== 'all'
              ? filteredPlaces
              : filteredPlaces.slice(0, 16)
            ).map((place) => {
              const isCurrentLoc = visitorLoc?.nodeId === place.id;
              const inTrip = tripStops.some((s) => s.id === place.id);
              const distInfo = distancesByNodeId[place.id];
              const humanDist =
                distInfo && !isCurrentLoc
                  ? formatHumanDistance(distInfo.distance_m, distInfo.floorDiff)
                  : null;
              const hoursStatus = getFacilityOperatingStatus(place);
              return (
                <div
                  key={place.id}
                  className="card group overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200/85 hover:ring-indigo-500/45 shadow-soft hover:shadow-xl hover:-translate-y-1 transition-all duration-300 flex flex-col justify-between"
                >
                  <div>
                    <div className="relative h-40 w-full overflow-hidden bg-[#060A16]">
                      {place.photo_url && !failedPhotoUrls.has(place.photo_url) ? (
                        <>
                          <img
                            src={mediaUrl(place.photo_url)}
                            alt={place.name}
                            loading="lazy"
                            onError={() => markPhotoFailed(place.photo_url!)}
                            className="h-full w-full object-cover hdr-photo transition-transform duration-500 ease-out group-hover:scale-110"
                          />
                          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-slate-950/75 via-transparent to-transparent" />
                        </>
                      ) : (
                        <IsometricVenueArt
                          accent={venue.accent || '#0ea5e9'}
                          buildings={1}
                          floors={Math.max(2, Math.abs(place.level) + 2)}
                          compact
                        />
                      )}
                      <span className="absolute left-2.5 top-2.5 rounded-lg bg-slate-950/80 px-2.5 py-0.5 text-[10px] font-bold text-white ring-1 ring-white/15 backdrop-blur-md">
                        {formatLevel(place.level, place.floor_name)}
                      </span>
                      {isCurrentLoc ? (
                        <span className="absolute right-2.5 top-2.5 rounded-lg bg-emerald-500 px-2.5 py-0.5 text-[10px] font-extrabold text-slate-950 shadow-sm">
                          You are here
                        </span>
                      ) : humanDist && humanDist.metersRounded > 0 ? (
                        <span className="absolute right-2.5 top-2.5 rounded-lg bg-slate-950/85 px-2.5 py-0.5 text-[10px] font-extrabold text-cyan-300 ring-1 ring-cyan-400/35 backdrop-blur-md">
                          {humanDist.metersRounded} m · {humanDist.etaLabel}
                        </span>
                      ) : null}
                    </div>

                    <div className="p-4">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="text-[11px] font-semibold text-indigo-600/90 truncate">
                          {place.building_name}
                        </span>
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ${hoursStatus.pillClass}`}
                        >
                          <span className={`h-1.5 w-1.5 rounded-full ${hoursStatus.dotColor}`} />
                          {hoursStatus.label}
                        </span>
                      </div>
                      <h3 className="font-display text-sm font-extrabold text-slate-900 truncate mt-0.5 group-hover:text-indigo-600 transition-colors">
                        {place.name}
                      </h3>
                      {humanDist && humanDist.metersRounded > 0 && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-slate-500">
                          <span className="inline-flex items-center gap-1 rounded-md bg-cyan-50 px-1.5 py-0.5 text-[10px] font-extrabold text-cyan-800 ring-1 ring-cyan-200/70">
                            {humanDist.feelLabel}
                          </span>
                          <span>~{humanDist.steps} steps</span>
                          {humanDist.floorHint && (
                            <span className="text-indigo-600 font-bold">
                              · {humanDist.floorHint}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="px-3.5 pb-3.5 pt-1 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        handleNavigateToDestination(place.id, place.name)
                      }
                      className="flex-1 min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-600 transition"
                    >
                      <Navigation className="h-3.5 w-3.5" />
                      Route
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleTripStop(place)}
                      title="Add/Remove from Multi-Stop Visit Checklist"
                      className={`min-h-[42px] inline-flex items-center gap-1 rounded-xl px-3 py-2 text-xs font-bold ring-1 transition ${
                        inTrip
                          ? 'bg-emerald-600 text-white ring-emerald-600'
                          : 'bg-slate-50 text-slate-700 ring-slate-200 hover:bg-indigo-50 hover:text-indigo-700'
                      }`}
                    >
                      {inTrip ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                      Trip
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleWhatsAppRoomDirections(place)}
                      title={`Send WhatsApp video directions straight to ${place.name}`}
                      aria-label={`Send WhatsApp directions to ${place.name}`}
                      className="min-h-[42px] inline-flex items-center gap-1 rounded-xl bg-emerald-50 px-2.5 py-2 text-xs font-extrabold text-emerald-800 ring-1 ring-emerald-200 hover:bg-emerald-100 transition shrink-0"
                    >
                      <Share2 className="h-3.5 w-3.5 text-emerald-600" />
                      <span>Send</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {!showAllPlaces && activeCategory === 'all' && filteredPlaces.length > 16 && (
            <div className="pt-2 text-center">
              <button
                type="button"
                onClick={() => setShowAllPlaces(true)}
                className="inline-flex items-center gap-2 rounded-2xl bg-slate-900 px-5 py-2.5 text-xs font-extrabold text-white shadow-md hover:bg-indigo-600 transition"
              >
                <Layers className="h-3.5 w-3.5 text-cyan-400" />
                Show All {filteredPlaces.length} Rooms & Places (+{filteredPlaces.length - 16} more)
              </button>
            </div>
          )}
        </section>
      </main>

      {/* MOBILE THUMB-FRIENDLY BOTTOM QUICK ACTION BAR */}
      {tripStops.length === 0 && (
        <div className="sm:hidden fixed bottom-0 inset-x-0 z-30 border-t border-white/15 bg-[#070B18] px-2.5 pt-2 text-white safe-bottom-bar shadow-[0_-8px_28px_rgba(0,0,0,0.5)]">
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => {
                setQueuedDest(null);
                setDroppedFile(null);
                setLocateOpen(true);
              }}
              className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-600 px-2 text-xs font-extrabold text-white whitespace-nowrap shadow-sm active:scale-[0.98]"
            >
              <Camera className="h-3.5 w-3.5 shrink-0" />
              <span>Door Photo</span>
            </button>
            <button
              type="button"
              onClick={() => setQrScanOpen(true)}
              className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-indigo-500/25 px-2 text-xs font-extrabold text-indigo-200 ring-1 ring-indigo-400/40 active:scale-[0.98]"
            >
              <QrCode className="h-3.5 w-3.5 shrink-0" />
              <span>Scan QR</span>
            </button>
            <button
              type="button"
              onClick={() => setReportIssueOpen(true)}
              className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-amber-500/20 px-2 text-xs font-extrabold text-amber-200 ring-1 ring-amber-400/35 active:scale-[0.98]"
            >
              <Flag className="h-3.5 w-3.5 shrink-0" />
              <span>Report</span>
            </button>
          </div>
        </div>
      )}

      {/* FLOATING MULTI-STOP VISIT CHECKLIST DRAWER */}
      {tripStops.length > 0 && (
        <div className="fixed bottom-3 inset-x-3 z-40 mx-auto max-w-4xl max-h-[48dvh] overflow-y-auto rounded-2xl bg-[#070B18]/95 p-4 text-white shadow-2xl ring-1 ring-cyan-400/40 backdrop-blur-xl safe-bottom-bar">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-cyan-300">
                <ListChecks className="h-4 w-4" />
                Multi-Stop Visit Checklist ({tripStops.length} stop{tripStops.length > 1 ? 's' : ''})
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="rounded-md bg-emerald-500/20 px-2 py-0.5 text-emerald-300 font-semibold">
                  Start: {visitorLoc?.name || entranceNode?.name || 'Pick Spot'}
                </span>
                {tripStops.map((st, idx) => (
                  <span
                    key={st.id}
                    className="inline-flex items-center gap-1 rounded-md bg-white/10 px-2 py-0.5 text-white"
                  >
                    {idx + 1}. {st.name}
                    <button
                      type="button"
                      onClick={() => toggleTripStop(st)}
                      className="text-slate-400 hover:text-rose-300"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setTripStops([])}
                className="rounded-xl bg-white/10 px-3 py-2 text-xs font-semibold text-slate-300 hover:bg-white/15"
              >
                Clear
              </button>
              {tripStops.length >= 2 && (
                <button
                  type="button"
                  onClick={() => launchMultiStopTrip(true)}
                  className="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-indigo-500 transition"
                >
                  Optimize & Route
                </button>
              )}
              <button
                type="button"
                onClick={() => launchMultiStopTrip(false)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-400 to-sky-500 px-4 py-2 text-xs font-extrabold text-slate-950 shadow-md hover:from-cyan-300 transition"
              >
                Launch Trip
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Photo Localization Modal */}
      <PhotoLocateModal
        open={locateOpen}
        onClose={() => {
          setLocateOpen(false);
          setDroppedFile(null);
          setQueuedDest(null);
        }}
        venue={venue}
        nodes={graph.nodes}
        initialFile={droppedFile}
        priorNodeId={visitorLoc?.nodeId}
        queuedDestination={queuedDest}
        onConfirmedLocation={handleSpotConfirmed}
      />

      <QrScannerModal
        open={qrScanOpen}
        onClose={() => setQrScanOpen(false)}
        venueName={venue.name}
        nodes={graph.nodes}
        onDetectedRoom={(room, optionalDestId) => {
          handleSpotConfirmed({
            nodeId: room.id,
            name: room.name,
            buildingName: room.building_name,
            level: room.level,
            floorName: room.floor_name,
            headingDeg: null,
            source: 'manual',
          });
          if (optionalDestId && optionalDestId !== room.id) {
            navigate(
              `/v/${encodeURIComponent(venue.slug)}/route?from=${encodeURIComponent(
                room.id,
              )}&to=${encodeURIComponent(optionalDestId)}`,
            );
          }
        }}
      />

      {/* Visitor Live Map Issue Reporter Modal */}
      <ReportMapIssueModal
        open={reportIssueOpen}
        onClose={() => setReportIssueOpen(false)}
        slug={venue.slug}
        venueName={venue.name}
        nodes={graph.nodes}
        defaultNodeId={
          inspectedNode?.id ||
          visitorLoc?.nodeId ||
          venue.entrance_node_id ||
          graph.nodes[0]?.id ||
          ''
        }
      />
      {/* Privacy & Camera Usage Policy Modal (Global GDPR / DPDP Compliance) */}
      {privacyOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-4">
          <div className="w-full max-w-lg rounded-3xl bg-white p-6 shadow-2xl ring-1 ring-slate-200 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-emerald-600" />
                <h2 className="font-display text-base font-extrabold text-slate-950">
                  Privacy, Camera &amp; Data Safety Notice
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setPrivacyOpen(false)}
                className="rounded-xl bg-slate-100 p-1.5 text-slate-600 hover:bg-slate-200"
                aria-label="Close privacy policy"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-2.5 text-xs text-slate-600 leading-relaxed">
              <p>
                <strong>Camera &amp; Photo Positioning:</strong> Photos you capture or upload to find your location are processed solely to match room signboards and indoor landmarks. We do not perform facial recognition or sell personal data.
              </p>
              <p>
                <strong>Admin Moderation:</strong> Visitor-submitted photos are face-blurred and held in an admin moderation queue before ever appearing on an official map.
              </p>
              <p>
                <strong>Cloud Security:</strong> Official venue maps are protected by Row-Level Security (RLS) so visitors have strictly read-only access and only verified venue administrators can publish updates.
              </p>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setPrivacyOpen(false)}
                className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-extrabold text-white hover:bg-slate-800"
              >
                Got It
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
