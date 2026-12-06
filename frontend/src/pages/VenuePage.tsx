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
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Box,
  Camera,
  Check,
  CheckCircle2,
  Compass,
  Download,
  Footprints,
  GraduationCap,
  Hash,
  Layers,
  ListChecks,
  Loader2,
  Lock,
  Map as MapIcon,
  MapPin,
  Mic,
  MicOff,
  Navigation,
  Plus,
  QrCode,
  Search,
  Share2,
  ShieldCheck,
  Siren,
  Sparkles,
  Upload,
  User,
  Users,
  X,
} from 'lucide-react';
import { FloorPlan2D } from '../components/FloorPlan2D';
import { IsometricVenueArt } from '../components/VenueCard';
import { PhotoLocateModal, type ConfirmedSpot } from '../components/PhotoLocateModal';
import { PrintableQrSheetModal } from '../components/PrintableQrSheetModal';
import { QrScannerModal } from '../components/QrScannerModal';
import { StatusChip, VenueTypeBadge } from '../components/StatusChip';
import { ErrorState, Skeleton3D, VenueHubSkeleton } from '../components/ErrorState';
import { Canvas3DErrorBoundary } from '../components/ErrorBoundary';
import {
  computeNearestRoute,
  getVenue,
  getVenueGraph,
  getVenuePeople,
  mediaUrl,
  searchVenue,
} from '../lib/api';
import { getSavedOfflineVenues, saveVenueOfflinePack } from '../lib/cloudSync';
import { getVenueExamRules, lookupExamOrEvent } from '../lib/examStore';
import {
  formatHumanDistance,
  formatLevel,
  useVisitorLocation,
} from '../lib/locationStore';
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
  const [heroDragActive, setHeroDragActive] = useState(false);
  const [queuedDest, setQueuedDest] = useState<{
    nodeId: string;
    name: string;
  } | null>(null);
  const [manualSelectValue, setManualSelectValue] = useState('');
  const [copiedSpotLink, setCopiedSpotLink] = useState(false);

  // Nearest SOS / Facility Routing State
  const [nearestNotice, setNearestNotice] = useState<string | null>(null);

  // Multi-Stop Visit Checklist State
  const [tripStops, setTripStops] = useState<GNode[]>([]);

  // Smart Search State
  const [searchQuery, setSearchQuery] = useState('');
  const [searchRes, setSearchRes] = useState<SearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [listening, setListening] = useState(false);

  // Offline Pack & Printable QR Sheet State
  const [qrSheetOpen, setQrSheetOpen] = useState(false);
  const [savingOfflinePct, setSavingOfflinePct] = useState<number | null>(null);
  const [savedOfflineReady, setSavedOfflineReady] = useState<boolean>(() =>
    Boolean(getSavedOfflineVenues()[slug]),
  );

  // Twin & Places State (default 2D on mobile phones for instant zero-lag startup)
  const [twinMode, setTwinMode] = useState<'3d' | '2d'>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? '2d' : '3d',
  );
  const [selectedLevel, setSelectedLevel] = useState<number | 'all'>('all');
  const [inspectedNode, setInspectedNode] = useState<GNode | null>(null);
  const [activeCategory, setActiveCategory] = useState<string>('all');
  const [showAllPlaces, setShowAllPlaces] = useState(false);
  const [doorPadQuery, setDoorPadQuery] = useState('');
  const [showDoorKeypad, setShowDoorKeypad] = useState(false);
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

  const handleShareMeetLink = async (nodeId: string, nodeName: string) => {
    if (!slug) return;
    const url = `${window.location.origin}/v/${encodeURIComponent(slug)}?meet=${encodeURIComponent(nodeId)}`;
    const shareTitle = `Meet me at ${nodeName} (${venue?.name || slug})`;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        await navigator.share({
          title: shareTitle,
          text: `Tap to get indoor turn-by-turn directions straight to me at ${nodeName}:`,
          url,
        });
        return;
      }
    } catch {
      // Fall back to clipboard if user cancels native share sheet or unsupported
    }
    try {
      await navigator.clipboard.writeText(url);
      setMeetCopiedToast(`Copied "Meet Me at ${nodeName}" link!`);
      window.setTimeout(() => setMeetCopiedToast(null), 3200);
    } catch {
      // Ignore clipboard error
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

  const doorPadMatches = useMemo(() => {
    const q = doorPadQuery.trim().toLowerCase();
    if (!q) return [];
    return placeNodes
      .filter((n) => `${n.name} ${n.keywords}`.toLowerCase().includes(q))
      .slice(0, 4);
  }, [placeNodes, doorPadQuery]);

  const examHits = useMemo(() => {
    if (!graph || !searchQuery.trim()) return [];
    const rules = getVenueExamRules(slug, graph.nodes);
    return lookupExamOrEvent(searchQuery, rules);
  }, [slug, graph, searchQuery]);

  const handleSaveCampusOffline = async () => {
    if (!graph || savingOfflinePct !== null) return;
    setSavingOfflinePct(5);
    try {
      const urls = graph.nodes
        .map((n) => (n.photo_url ? mediaUrl(n.photo_url) : ''))
        .filter(Boolean);
      await saveVenueOfflinePack(slug, urls, (pct) => setSavingOfflinePct(pct));
      setSavedOfflineReady(true);
    } finally {
      window.setTimeout(() => setSavingOfflinePct(null), 600);
    }
  };

  const exampleQueries = useMemo(() => {
    if (!venue) return ['nearest washroom', 'reception'];
    if (venue.type === 'hospital') {
      return ['heart doctor', 'blood test', 'nearest washroom', 'pharmacy', 'emergency'];
    }
    if (venue.type === 'campus') {
      return ['4MT23CS024', 'pay exam fee', 'nearest washroom', 'AI Lab'];
    }
    return ['nearest washroom', 'help desk', 'cafeteria', 'elevator'];
  }, [venue]);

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
        if (transcript) setSearchQuery(transcript);
      };
      rec.onerror = () => setListening(false);
      rec.onend = () => setListening(false);
      rec.start();
    } catch {
      setListening(false);
    }
  };

  const handleNavigateToDestination = (destNodeId: string, destName: string) => {
    if (visitorLoc?.nodeId) {
      navigate(
        `/v/${slug}/route?from=${encodeURIComponent(visitorLoc.nodeId)}&to=${encodeURIComponent(destNodeId)}`,
      );
      return;
    }
    setQueuedDest({ nodeId: destNodeId, name: destName });
    setDroppedFile(null);
    setLocateOpen(true);
  };

  const handleNearestFacility = async (targetKind: string, label: string) => {
    if (!slug) return;
    const originId = visitorLoc?.nodeId ?? entranceNode?.id;
    if (!originId) {
      setLocateOpen(true);
      return;
    }
    setNearestNotice(null);
    try {
      const r = await computeNearestRoute(slug, originId, targetKind, 'walk', {
        headingDeg: visitorLoc?.headingDeg ?? null,
      });
      const fallbackFlag = visitorLoc?.nodeId ? '' : '&fromEntrance=1';
      const emergencyFlag =
        targetKind === 'emergency' || targetKind === 'exit' ? '&emergency=1' : '';
      navigate(
        `/v/${slug}/route?from=${encodeURIComponent(r.from_node)}&to=${encodeURIComponent(
          r.to_node,
        )}${emergencyFlag}${fallbackFlag}`,
      );
    } catch (err) {
      setNearestNotice(
        err instanceof Error
          ? err.message
          : `No mapped ${label.toLowerCase()} node found in this venue yet.`,
      );
      setTimeout(() => setNearestNotice(null), 4000);
    }
  };

  const handleEmergencyRoute = () => {
    const fromId = visitorLoc?.nodeId ?? entranceNode?.id;
    if (venue?.emergency_node_id && fromId && fromId !== venue.emergency_node_id) {
      const fallbackFlag = visitorLoc?.nodeId ? '' : '&fromEntrance=1';
      navigate(
        `/v/${slug}/route?from=${encodeURIComponent(fromId)}&to=${encodeURIComponent(
          venue.emergency_node_id,
        )}&emergency=1${fallbackFlag}`,
      );
      return;
    }
    void handleNearestFacility('exit', 'Emergency Exit');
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
    if (spot.activeLearningPromoted) {
      setActiveLearningToast(
        '🧠 Active Learning: Your sharp photo was auto-indexed into this venue’s reference dataset!',
      );
      window.setTimeout(() => setActiveLearningToast(null), 6500);
    }
    if (queuedDest) {
      const destId = queuedDest.nodeId;
      setQueuedDest(null);
      navigate(
        `/v/${slug}/route?from=${encodeURIComponent(spot.nodeId)}&to=${encodeURIComponent(destId)}`,
      );
    }
  };

  const handleShareMySpot = async (viaWhatsApp = false) => {
    if (!visitorLoc || !venue) return;
    const meetUrl = `${window.location.origin}/v/${encodeURIComponent(slug)}?meet=${encodeURIComponent(visitorLoc.nodeId)}`;
    const text = `Meet me at ${visitorLoc.name} (${visitorLoc.buildingName}, ${formatLevel(visitorLoc.level, visitorLoc.floorName)}) inside ${venue.name}: ${meetUrl}`;
    if (viaWhatsApp) {
      window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
      return;
    }
    try {
      await navigator.clipboard.writeText(meetUrl);
      setCopiedSpotLink(true);
      setTimeout(() => setCopiedSpotLink(false), 2500);
    } catch {
      // Ignore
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
    <div className="min-h-[100dvh] w-full max-w-[100vw] overflow-x-clip bg-slate-50 text-slate-900 pb-24">
      {/* =================================================================== */}
      {/* STICKY TOP VENUE HUB BAR                                            */}
      {/* =================================================================== */}
      <header className="sticky top-0 z-40 border-b border-white/10 bg-[#070B18] sm:bg-[#070B18]/95 sm:backdrop-blur-md text-white safe-top-header">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 sm:gap-3 px-3 sm:px-6 lg:px-8 py-2.5 sm:py-3">
          {/* Left: Back + Venue Identity */}
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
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

          {/* Right: Current Location Pill + Quick Links + Emergency CTA */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Visitor Current Location Pill */}
            <button
              type="button"
              onClick={() => {
                setQueuedDest(null);
                setDroppedFile(null);
                setLocateOpen(true);
              }}
              className={`inline-flex h-10 items-center justify-center gap-1.5 sm:gap-2 rounded-xl px-3 text-xs font-semibold transition ring-1 ${
                visitorLoc
                  ? 'bg-emerald-500/15 text-emerald-200 ring-emerald-400/35 hover:bg-emerald-500/25'
                  : 'bg-amber-500/15 text-amber-200 ring-amber-400/35 hover:bg-amber-500/25'
              }`}
            >
              {visitorLoc ? (
                <>
                  <span className="h-2 w-2 rounded-full bg-emerald-400 shrink-0" />
                  <span className="max-w-[92px] sm:max-w-[160px] truncate">
                    {visitorLoc.name}
                  </span>
                  <span className="hidden sm:inline text-[10px] underline opacity-80">Change</span>
                </>
              ) : (
                <>
                  <Camera className="h-3.5 w-3.5 text-amber-300 shrink-0" />
                  <span className="lg:hidden">Set Spot</span>
                  <span className="hidden lg:inline">Location not set · Upload photo</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => void handleSaveCampusOffline()}
              className={`inline-flex h-10 min-w-[40px] items-center justify-center gap-1.5 rounded-xl px-2.5 sm:px-3 text-xs font-semibold transition ring-1 ${
                savedOfflineReady
                  ? 'bg-emerald-500/15 text-emerald-200 ring-emerald-400/35'
                  : 'bg-white/[0.07] text-cyan-200 ring-white/10 hover:bg-white/15'
              }`}
              title="Download this venue's photos & map for zero-internet basement offline use"
              aria-label="Save venue offline"
            >
              {savingOfflinePct !== null ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin text-cyan-300" />
                  <span>{savingOfflinePct}%</span>
                </>
              ) : savedOfflineReady ? (
                <>
                  <Check className="h-4 w-4 text-emerald-400" />
                  <span className="hidden sm:inline">Offline Ready</span>
                </>
              ) : (
                <>
                  <Download className="h-4 w-4 text-cyan-300" />
                  <span className="hidden sm:inline">Save Offline</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => setQrSheetOpen(true)}
              className="hidden sm:inline-flex h-10 items-center gap-1.5 rounded-xl bg-white/[0.07] px-2.5 text-xs font-semibold text-slate-200 ring-1 ring-white/10 hover:bg-white/15 transition"
              title="Printable QR Checkpoints"
            >
              <QrCode className="h-3.5 w-3.5 text-emerald-400" />
              <span>QR</span>
            </button>

            <Link
              to={`/v/${slug}/people`}
              className="inline-flex h-10 min-w-[40px] items-center justify-center gap-1.5 rounded-xl bg-white/[0.07] px-2.5 sm:px-3 text-xs font-semibold text-slate-200 ring-1 ring-white/10 hover:bg-white/15 hover:text-white transition"
              title={venue.type === 'hospital' ? 'Doctors Directory' : 'People Directory'}
              aria-label={venue.type === 'hospital' ? 'Doctors Directory' : 'People Directory'}
            >
              <Users className="h-4 w-4 text-cyan-400" />
              <span className="hidden sm:inline">
                {venue.type === 'hospital' ? 'Doctors' : 'People'}
              </span>
            </Link>

            <Link
              to={`/admin/map-editor?venue=${encodeURIComponent(slug)}`}
              className="hidden md:inline-flex items-center gap-1.5 rounded-xl bg-white/[0.07] px-3 py-1.5 text-xs font-semibold text-slate-300 ring-1 ring-white/10 hover:bg-white/15 hover:text-white transition"
            >
              <Lock className="h-3.5 w-3.5 text-indigo-400" />
              Map Studio
            </Link>

            <button
              type="button"
              onClick={handleEmergencyRoute}
              className="hidden sm:inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-1.5 text-xs font-extrabold text-white shadow-md shadow-rose-600/25 ring-1 ring-rose-400/50 hover:bg-rose-500 transition"
              title="One-Click Nearest Emergency Exit Route"
            >
              <Siren className="h-3.5 w-3.5" />
              Emergency Exit
            </button>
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
      {/* HERO ACTION ROW: SMART SEARCH FIRST ON PHONES + WHERE AM I CARD     */}
      {/* =================================================================== */}
      <div className="bg-gradient-to-b from-[#070B18] via-[#0B1329] to-slate-50 pt-4 sm:pt-7 pb-6 sm:pb-8">
        <div className="mx-auto max-w-7xl px-3.5 sm:px-6 lg:px-8 space-y-4 sm:space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 items-stretch">
            {/* Prominent "Where am I? Upload Photo" Hero Card (Second on Mobile so Search is immediately at thumb reach) */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setHeroDragActive(true);
              }}
              onDragLeave={() => setHeroDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setHeroDragActive(false);
                const f = e.dataTransfer.files?.[0];
                if (f && f.type.startsWith('image/')) {
                  setQueuedDest(null);
                  setDroppedFile(f);
                  setLocateOpen(true);
                }
              }}
              className={`order-2 lg:order-1 lg:col-span-5 relative rounded-3xl p-4 sm:p-6 text-white transition-all overflow-hidden flex flex-col justify-between ${
                heroDragActive
                  ? 'bg-cyan-950 ring-2 ring-cyan-400 scale-[1.01]'
                  : 'bg-gradient-to-br from-[#0F1B3D] via-[#0C1530] to-[#080E20] ring-1 ring-white/15 shadow-2xl'
              }`}
            >
              <div className="pointer-events-none absolute -right-12 -top-12 h-44 w-44 rounded-full bg-cyan-500/20 blur-3xl" />

              <div className="relative z-10 space-y-3">
                <div className="inline-flex items-center gap-1.5 rounded-full bg-cyan-500/15 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-cyan-300 ring-1 ring-cyan-400/30">
                  <Camera className="h-3.5 w-3.5" />
                  Visual Start Localization (Optional)
                </div>

                <h2 className="font-display text-2xl font-extrabold leading-tight">
                  📷 Where am I? Upload Photo
                </h2>
                <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                  Snap a still photo of the corridor or signboard in front of you — or drop an image right onto this card. No QR codes or beacons needed.
                </p>

                {visitorLoc && (
                  <div className="rounded-2xl bg-emerald-500/15 px-3.5 py-2.5 ring-1 ring-emerald-400/30 text-xs space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 min-w-0">
                        <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                        <div className="truncate">
                          <span className="text-emerald-200">Current start: </span>
                          <strong className="text-white">{visitorLoc.name}</strong>
                          <span className="text-emerald-300/80 ml-1">
                            ({formatLevel(visitorLoc.level, visitorLoc.floorName)})
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setVisitorLoc(null)}
                        className="text-emerald-300 hover:text-white ml-2"
                        title="Clear start location"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="flex items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={() => void handleShareMySpot(false)}
                        className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-white/20 transition"
                      >
                        {copiedSpotLink ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-300" /> Meet Link Copied!
                          </>
                        ) : (
                          <>
                            <Share2 className="h-3 w-3 text-cyan-300" /> Share My Spot
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleShareMySpot(true)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600/90 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-500 transition"
                      >
                        WhatsApp
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="relative z-10 mt-5 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setQueuedDest(null);
                      setDroppedFile(null);
                      setLocateOpen(true);
                    }}
                    className="w-full flex items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-cyan-400 via-sky-500 to-indigo-600 px-4 py-3.5 text-xs sm:text-sm font-extrabold text-white shadow-lg shadow-cyan-500/25 hover:from-cyan-300 hover:to-indigo-500 transition"
                  >
                    <Upload className="h-4 w-4 shrink-0" />
                    <span>{visitorLoc ? 'Re-check via Photo' : 'Upload / Snap Photo'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setQrScanOpen(true)}
                    className="w-full flex items-center justify-center gap-2 rounded-2xl bg-emerald-500/20 hover:bg-emerald-500/30 px-4 py-3.5 text-xs sm:text-sm font-extrabold text-emerald-200 ring-1 ring-emerald-400/40 transition"
                  >
                    <QrCode className="h-4 w-4 text-emerald-300 shrink-0" />
                    <span>Scan Door QR</span>
                  </button>
                </div>

                {/* 3-Second Quick Door Number Pad (Zero-Camera Instant Spot Lock) */}
                <div className="rounded-2xl bg-white/[0.06] p-3 ring-1 ring-white/15 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-extrabold uppercase tracking-wider text-cyan-300">
                      🔢 3-Sec Door Number Locator
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowDoorKeypad((v) => !v)}
                      className="min-h-[36px] rounded-xl bg-white/10 px-3 py-1.5 text-xs font-bold text-cyan-200 hover:bg-white/20 transition"
                    >
                      {showDoorKeypad ? 'Hide Keypad' : '0–9 Keypad'}
                    </button>
                  </div>

                  <div className="relative flex items-center gap-1.5">
                    <input
                      type="text"
                      inputMode="numeric"
                      value={doorPadQuery}
                      onChange={(e) => setDoorPadQuery(e.target.value)}
                      placeholder="Door # (e.g. 308, 201)"
                      className="w-full min-h-[44px] rounded-xl bg-slate-950/70 px-3 py-2 text-base sm:text-sm font-bold text-white ring-1 ring-white/15 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-400"
                    />
                    {doorPadQuery && (
                      <button
                        type="button"
                        onClick={() => setDoorPadQuery('')}
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/10 text-slate-300 hover:text-white"
                        title="Clear number"
                        aria-label="Clear door number"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    )}
                  </div>

                  {showDoorKeypad && (
                    <div className="grid grid-cols-5 gap-1.5 pt-0.5">
                      {['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'].map((d) => (
                        <button
                          key={d}
                          type="button"
                          onClick={() => setDoorPadQuery((prev) => (prev + d).slice(0, 6))}
                          className="h-11 rounded-xl bg-white/15 text-sm font-extrabold text-white hover:bg-cyan-500 hover:text-slate-950 active:scale-95 transition"
                        >
                          {d}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => setDoorPadQuery((prev) => prev.slice(0, -1))}
                        className="col-span-3 h-11 rounded-xl bg-rose-500/20 text-xs font-extrabold text-rose-200 hover:bg-rose-500/35 active:scale-95 transition"
                      >
                        ⌫ Backspace
                      </button>
                      <button
                        type="button"
                        onClick={() => setDoorPadQuery('')}
                        className="col-span-2 h-11 rounded-xl bg-white/10 text-xs font-bold text-slate-200 hover:bg-white/20 active:scale-95 transition"
                      >
                        Clear
                      </button>
                    </div>
                  )}

                  {doorPadMatches.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      {doorPadMatches.map((m) => (
                        <div
                          key={m.id}
                          className="flex items-center justify-between gap-2 rounded-xl bg-slate-950/85 px-2.5 py-2 text-xs ring-1 ring-cyan-400/30"
                        >
                          <div className="min-w-0">
                            <div className="font-extrabold text-white truncate">{m.name}</div>
                            <div className="text-[10px] text-cyan-300/80 truncate">
                              {formatLevel(m.level, m.floor_name)}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setVisitorLoc({
                                  nodeId: m.id,
                                  name: m.name,
                                  buildingName: m.building_name,
                                  level: m.level,
                                  floorName: m.floor_name,
                                  headingDeg: null,
                                  source: 'manual',
                                  updatedAt: Date.now(),
                                });
                                setDoorPadQuery('');
                              }}
                              className="min-h-[38px] rounded-xl bg-emerald-500 px-2.5 py-1.5 text-[11px] font-extrabold text-slate-950 hover:bg-emerald-400 transition"
                            >
                              📍 Here
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setDoorPadQuery('');
                                handleNavigateToDestination(m.id, m.name);
                              }}
                              className="min-h-[38px] rounded-xl bg-cyan-500/20 px-2.5 py-1.5 text-[11px] font-bold text-cyan-200 ring-1 ring-cyan-400/40 hover:bg-cyan-500 hover:text-slate-950 transition"
                            >
                              🚶 Go
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Manual Start Selector */}
                <div className="flex items-center gap-2 pt-1">
                  <select
                    value={manualSelectValue}
                    onChange={(e) => {
                      const id = e.target.value;
                      setManualSelectValue('');
                      const found = placeNodes.find((n) => n.id === id);
                      if (found) {
                        setVisitorLoc({
                          nodeId: found.id,
                          name: found.name,
                          buildingName: found.building_name,
                          level: found.level,
                          floorName: found.floor_name,
                          headingDeg: null,
                          source: 'manual',
                          updatedAt: Date.now(),
                        });
                      }
                    }}
                    className="flex-1 rounded-xl bg-white/[0.07] px-3 py-2 text-xs text-slate-200 ring-1 ring-white/15 focus:outline-none focus:ring-2 focus:ring-cyan-400"
                    aria-label="Or pick starting spot manually"
                  >
                    <option value="" className="text-slate-900">
                      Or pick starting spot manually...
                    </option>
                    {placeNodes.map((n) => (
                      <option key={n.id} value={n.id} className="text-slate-900">
                        {n.name} ({n.building_name} · {formatLevel(n.level, n.floor_name)})
                      </option>
                    ))}
                  </select>

                  {entranceNode && visitorLoc?.nodeId !== entranceNode.id && (
                    <button
                      type="button"
                      onClick={() =>
                        setVisitorLoc({
                          nodeId: entranceNode.id,
                          name: entranceNode.name,
                          buildingName: entranceNode.building_name,
                          level: entranceNode.level,
                          floorName: entranceNode.floor_name,
                          headingDeg: null,
                          source: 'manual',
                          updatedAt: Date.now(),
                        })
                      }
                      className="shrink-0 rounded-xl bg-white/10 px-3 py-2 text-xs font-semibold text-cyan-300 ring-1 ring-white/15 hover:bg-white/15 transition"
                    >
                      Main Entrance
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Smart Destination, Symptom & Doctor Search Card (First on Mobile for instant 1-tap routing!) */}
            <div className="order-1 lg:order-2 lg:col-span-7 rounded-3xl bg-white p-4 sm:p-6 shadow-lift ring-1 ring-slate-900/[0.07] flex flex-col justify-between">
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <span className="inline-flex items-center gap-1 text-xs font-bold uppercase tracking-wider text-indigo-600">
                      <Sparkles className="h-3.5 w-3.5" />
                      Smart Destination &amp; Directory Search
                    </span>
                    <h2 className="font-display text-xl sm:text-2xl font-extrabold text-slate-950 mt-0.5">
                      Where do you need to go?
                    </h2>
                  </div>
                </div>

                {/* Search Input + Voice Mic */}
                <div className="relative flex items-center gap-2">
                  <div className="relative flex-1">
                    <Search className="absolute left-4 top-3.5 h-5 w-5 text-slate-400" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={
                        venue.type === 'hospital'
                          ? 'Room, doctor, or symptom...'
                          : 'Room, USN ("4MT23CS024"), or staff...'
                      }
                      className="w-full rounded-2xl bg-slate-50 pl-11 pr-10 py-3.5 text-sm font-medium text-slate-900 ring-1 ring-slate-200/90 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="absolute right-3.5 top-3.5 text-slate-400 hover:text-slate-700"
                        aria-label="Clear search"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={startVoiceSearch}
                    className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ring-1 transition ${
                      listening
                        ? 'bg-rose-600 text-white ring-rose-400 animate-pulse'
                        : 'bg-slate-100 text-slate-700 ring-slate-200 hover:bg-indigo-50 hover:text-indigo-600'
                    }`}
                    title="Voice search"
                    aria-label="Voice search"
                  >
                    {listening ? (
                      <MicOff className="h-5 w-5" />
                    ) : (
                      <Mic className="h-5 w-5" />
                    )}
                  </button>
                </div>

                {/* Example Natural Queries + 1-Tap Instant Go-To Rooms */}
                {!searchQuery && (
                  <div className="space-y-3 pt-1">
                    {/* 1-Tap Instant Go-To Rooms Visual Photo Carousel + Pill Bar */}
                    {placeNodes.length > 0 && (
                      <div className="rounded-2xl bg-gradient-to-r from-indigo-50/90 via-cyan-50/70 to-emerald-50/80 p-3 ring-1 ring-indigo-200/80 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-900">
                            ⚡ 1-Tap Instant Go-To Rooms (No Typing Needed)
                          </span>
                          <span className="text-[10px] font-semibold text-indigo-700">
                            Tap any room door to launch Street View →
                          </span>
                        </div>

                        {/* Horizontal Visual Door Photo Cards */}
                        <div className="flex gap-2.5 overflow-x-auto pb-1.5 thin-scrollbar snap-x">
                          {placeNodes.slice(0, 14).map((rm) => (
                            <button
                              key={`visual-card-${rm.id}`}
                              type="button"
                              onClick={() => handleNavigateToDestination(rm.id, rm.name)}
                              className="group snap-start shrink-0 w-32 sm:w-36 overflow-hidden rounded-2xl bg-slate-950 text-left ring-1 ring-slate-200/90 shadow-md hover:ring-2 hover:ring-indigo-500 active:scale-95 transition flex flex-col"
                            >
                                <div className="relative h-24 w-full bg-slate-900 overflow-hidden flex items-center justify-center">
                                  {rm.photo_url && !failedPhotoUrls.has(rm.photo_url) ? (
                                    <img
                                      src={mediaUrl(rm.photo_url)}
                                      alt={rm.name}
                                      loading="lazy"
                                      onError={() => markPhotoFailed(rm.photo_url!)}
                                      className="h-full w-full object-cover object-center group-hover:scale-105 transition-transform duration-300"
                                    />
                                  ) : (
                                    <div className="flex flex-col items-center justify-center text-slate-400">
                                      <MapPin className="h-5 w-5 text-cyan-400" />
                                    </div>
                                  )}
                                  <span className="absolute top-1.5 left-1.5 z-[2] rounded-md bg-slate-950/85 px-1.5 py-0.5 text-[9px] font-extrabold text-cyan-300 ring-1 ring-white/15">
                                    {formatLevel(rm.level, rm.floor_name)}
                                  </span>
                                </div>
                                <div className="p-2 bg-white flex-1 flex flex-col justify-between gap-1">
                                  <div className="text-xs font-extrabold text-slate-900 truncate">
                                    {rm.name}
                                  </div>
                                  <div className="inline-flex items-center gap-1 text-[10px] font-extrabold text-indigo-600 group-hover:text-indigo-700">
                                    <Navigation className="h-2.5 w-2.5 shrink-0" />
                                    <span>1-Tap Walk →</span>
                                  </div>
                                </div>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs text-slate-400 mr-1">Try asking:</span>
                      {exampleQueries.map((eq) => (
                        <button
                          key={eq}
                          type="button"
                          onClick={() => setSearchQuery(eq)}
                          className="min-h-[40px] rounded-full bg-slate-100 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 transition"
                        >
                          "{eq}"
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Search Results Panel (Including Instant Exam USN / Event Hall Matches!) */}
                {searchQuery.trim() !== '' && (
                  <div className="space-y-2.5 pt-1">
                    {examHits.length > 0 && (
                      <div className="space-y-2">
                        {examHits.map((hit) => (
                          <div
                            key={hit.rule.id}
                            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-gradient-to-r from-indigo-950 via-slate-900 to-emerald-950 p-3.5 text-white ring-2 ring-emerald-400/60 shadow-lg"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40">
                                <GraduationCap className="h-5 w-5" />
                              </div>
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5 text-xs font-extrabold text-emerald-300">
                                  <span>🎓 {hit.rule.title}</span>
                                  {hit.computedSeat && (
                                    <span className="rounded-md bg-emerald-400 px-1.5 py-0.5 text-[10px] font-black text-slate-950">
                                      {hit.computedSeat}
                                    </span>
                                  )}
                                </div>
                                <div className="font-display text-base font-extrabold text-white truncate">
                                  Assigned Hall: {hit.rule.roomName}
                                </div>
                                <div className="text-[11px] text-slate-300 truncate">
                                  Matched USN / Event: {hit.matchedQuery}
                                </div>
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={() =>
                                handleNavigateToDestination(hit.rule.nodeId, hit.rule.roomName)
                              }
                              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-400 to-cyan-400 px-4 py-2.5 text-xs font-black text-slate-950 shadow hover:brightness-105 active:scale-95 transition"
                            >
                              <Navigation className="h-3.5 w-3.5" />
                              <span>Walk to Hall →</span>
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {searching && (
                      <div className="flex items-center gap-2 text-xs text-slate-500 py-2">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
                        Searching places, symptoms & directory...
                      </div>
                    )}

                    {searchRes?.interpreted && (
                      <div className="flex items-center gap-2 rounded-xl bg-indigo-50 px-3.5 py-2 text-xs font-semibold text-indigo-900 ring-1 ring-indigo-200">
                        <Sparkles className="h-4 w-4 text-indigo-600 shrink-0" />
                        <span>AI Intent Match: {searchRes.interpreted}</span>
                      </div>
                    )}

                    {!searching && searchRes && searchRes.results.length === 0 && examHits.length === 0 && (
                      <div className="rounded-xl bg-slate-50 p-4 text-center text-xs text-slate-500">
                        No matching rooms, USNs, or staff for "{searchQuery}". Try another keyword or browse categories below.
                      </div>
                    )}

                    {searchRes && searchRes.results.length > 0 && (
                      <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200 bg-white thin-scrollbar">
                        {searchRes.results.map((r) => (
                          <button
                            key={`${r.type}-${r.id}`}
                            type="button"
                            onClick={() => handleNavigateToDestination(r.node_id, r.name)}
                            className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-indigo-50/50 transition"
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
                                <div className="text-xs text-slate-500 truncate">
                                  {r.subtitle}
                                </div>
                              </div>
                            </div>

                            <span className="inline-flex items-center gap-1 rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white shrink-0">
                              Route
                              <ArrowRight className="h-3.5 w-3.5" />
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {!searchQuery && (
                <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <span>{venue.description}</span>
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
              <h2 className="font-display text-xl sm:text-2xl font-extrabold text-slate-950 flex items-center gap-2">
                <Compass className="h-6 w-6 text-indigo-600" />
                Interactive Spatial Digital Twin
              </h2>
              <p className="text-xs sm:text-sm text-slate-500">
                Click any room, department, lift, or entrance node to view its photo, set it as your location, or route straight there.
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

              {/* 3D / 2D Mode Switcher */}
              <div className="flex items-center rounded-xl bg-slate-200/80 p-1">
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
                  3D Twin
                </button>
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
                  2D Blueprint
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
              />
            )}

            {/* Selected Node Inspector Overlay Card (Anchored Bottom-Right so it NEVER overlaps 3D/2D top toolbars!) */}
            {inspectedNode && (
              <div className="absolute inset-x-3 bottom-3 sm:left-auto sm:right-3 sm:w-80 z-30 overflow-hidden rounded-2xl bg-white shadow-2xl ring-1 ring-slate-900/10 transition-all">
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
                <h2 className="font-display text-xl font-extrabold text-slate-950">
                  {peopleSectionTitle}
                </h2>
                <p className="text-xs sm:text-sm text-slate-500">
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
              <h2 className="font-display text-xl font-extrabold text-slate-950 flex items-center gap-2">
                <Layers className="h-5 w-5 text-cyan-600" />
                Departments, Rooms & Facilities
              </h2>
              <p className="text-xs sm:text-sm text-slate-500">
                Walking distances measured from{' '}
                <strong className="text-slate-800">{distanceOriginLabel}</strong> · tap{' '}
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
                  className="group overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200/85 hover:ring-indigo-500/45 shadow-soft hover:shadow-xl hover:-translate-y-1 transition-all duration-300 flex flex-col justify-between"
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
                      onClick={() => void handleShareMeetLink(place.id, place.name)}
                      title={`Share "Meet Me at ${place.name}" link`}
                      aria-label={`Share Meet Me link for ${place.name}`}
                      className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-xl bg-slate-50 text-slate-600 ring-1 ring-slate-200 hover:bg-cyan-50 hover:text-cyan-700 transition"
                    >
                      <Share2 className="h-3.5 w-3.5" />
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
        <div className="sm:hidden fixed bottom-0 inset-x-0 z-30 border-t border-slate-200 bg-white px-3 pt-2 safe-bottom-bar shadow-[0_-4px_20px_rgba(15,23,42,0.12)]">
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => {
                setQueuedDest(null);
                setDroppedFile(null);
                setLocateOpen(true);
              }}
              className="flex h-11 items-center justify-center gap-1 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-600 px-2 text-[11px] font-extrabold text-white whitespace-nowrap shadow-sm active:scale-[0.98]"
            >
              <Camera className="h-4 w-4 shrink-0" />
              <span>Snap Spot</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setShowDoorKeypad((prev) => !prev);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-slate-100 px-2.5 text-xs font-extrabold text-slate-800 ring-1 ring-slate-200 active:scale-[0.98]"
            >
              <Hash className="h-4 w-4 shrink-0 text-indigo-600" />
              <span>Door #</span>
            </button>
            <button
              type="button"
              onClick={handleEmergencyRoute}
              className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-2.5 text-xs font-extrabold text-white shadow-sm active:scale-[0.98]"
            >
              <Siren className="h-4 w-4 shrink-0" />
              <span>Emergency</span>
            </button>
          </div>
        </div>
      )}

      {/* FLOATING MULTI-STOP VISIT CHECKLIST DRAWER */}
      {tripStops.length > 0 && (
        <div className="fixed bottom-4 inset-x-4 z-40 mx-auto max-w-4xl rounded-2xl bg-[#070B18]/95 p-4 text-white shadow-2xl ring-1 ring-cyan-400/40 backdrop-blur-xl">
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

      <PrintableQrSheetModal
        open={qrSheetOpen}
        onClose={() => setQrSheetOpen(false)}
        venue={venue}
        nodes={graph.nodes}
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
    </div>
  );
};
