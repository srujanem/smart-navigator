import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Building2,
  Camera,
  CheckCircle2,
  Compass,
  Cuboid,
  EyeOff,
  Film,
  Map as MapIcon,
  MapPin,
  Navigation,
  Plus,
  QrCode,
  Search,
  ShieldCheck,
  Volume2,
  X,
} from 'lucide-react';
import { Navbar } from '../components/Navbar';
import { IsometricVenueArt, VenueCard } from '../components/VenueCard';
import { ErrorState, Skeleton3D } from '../components/ErrorState';
import { Canvas3DErrorBoundary } from '../components/ErrorBoundary';
import { getVenues } from '../lib/api';
import type { VenueSummary } from '../lib/types';

const Hero3D = lazy(() => import('../components/Hero3D'));

const SIMPLE_STEPS = [
  {
    step: '1',
    title: 'Choose Your Building',
    description:
      'Tap your college, hostel, hospital, or office below. Everything opens right in your browser — no app install needed.',
    icon: Building2,
    color: 'from-cyan-500 to-sky-600',
  },
  {
    step: '2',
    title: 'Pick Where You Are',
    description:
      'Select your starting room from the list, scan a door QR sticker, or snap a quick photo of the nearest door sign.',
    icon: Camera,
    color: 'from-indigo-500 to-violet-600',
  },
  {
    step: '3',
    title: 'Follow Video or Floor Map',
    description:
      'Walk step-by-step using the real hallway video or clear floor map, with simple Left / Right door alerts and voice directions.',
    icon: Film,
    color: 'from-emerald-500 to-teal-600',
  },
];

export const LandingPage: React.FC = () => {
  const [venues, setVenues] = useState<VenueSummary[]>([]);
  const [loadingVenues, setLoadingVenues] = useState(true);
  const [venuesError, setVenuesError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [showInteractive3D, setShowInteractive3D] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true,
  );

  const loadData = useCallback(async () => {
    setLoadingVenues(true);
    setVenuesError(null);
    try {
      const vList = await getVenues();
      setVenues(vList);
    } catch (err) {
      setVenuesError(
        err instanceof Error ? err.message : 'Could not load buildings right now.',
      );
    } finally {
      setLoadingVenues(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const filteredVenues = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return venues;
    return venues.filter(
      (v) =>
        v.name.toLowerCase().includes(q) ||
        v.city.toLowerCase().includes(q) ||
        v.tagline.toLowerCase().includes(q),
    );
  }, [venues, search]);

  return (
    <div className="min-h-[100dvh] w-full max-w-[100vw] overflow-x-clip bg-slate-50 text-slate-900 flex flex-col">
      <Navbar variant="dark" />

      {/* =================================================================== */}
      {/* SIMPLE, WELCOMING HERO WITH INTERACTIVE 3D BUILDING                 */}
      {/* =================================================================== */}
      <section className="relative overflow-hidden bg-[#070B18] text-white border-b border-white/10 spatial-grid-dark">
        <div className="aurora-orb pointer-events-none absolute -top-36 left-1/5 h-[34rem] w-[34rem] rounded-full bg-cyan-500/20 blur-[135px]" />
        <div className="aurora-orb pointer-events-none absolute top-20 right-1/5 h-[30rem] w-[30rem] rounded-full bg-indigo-600/25 blur-[145px]" />

        <div className="relative z-10 mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 pt-10 pb-14 lg:py-16">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
            {/* Left: Friendly Copy + Instant Search */}
            <div className="lg:col-span-6 space-y-5">
              <div className="inline-flex items-center gap-2 rounded-full bg-white/[0.08] px-3.5 py-1.5 text-xs font-bold text-cyan-300 ring-1 ring-white/15">
                <Navigation className="h-3.5 w-3.5 text-cyan-400" />
                <span>Easy Indoor Maps &amp; Hallway Video Directions</span>
              </div>

              <h1 className="font-display text-3xl sm:text-5xl lg:text-[3.35rem] font-extrabold tracking-tight leading-[1.07] text-white">
                Find Any Room Inside a Building{' '}
                <span className="bg-gradient-to-r from-cyan-300 via-sky-400 to-emerald-300 bg-clip-text text-transparent">
                  in Seconds
                </span>
              </h1>

              <p className="text-sm sm:text-lg text-slate-300 leading-relaxed max-w-xl">
                Pick your building below, choose your starting room (or snap a door photo), and follow clear floor-map and walking-video directions straight to your room.
              </p>

              {/* Instant Search Bar */}
              <div className="max-w-xl pt-1">
                <div className="relative flex items-center">
                  <Search className="absolute left-4 h-5 w-5 text-slate-400 pointer-events-none" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search your college, hostel, hospital, or building..."
                    className="w-full min-h-[50px] rounded-2xl bg-white px-12 py-3 text-sm sm:text-base font-semibold text-slate-900 shadow-2xl ring-2 ring-cyan-400/40 placeholder:text-slate-400 focus:outline-none focus:ring-cyan-400"
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch('')}
                      className="absolute right-3.5 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                      aria-label="Clear search"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>

              {/* Friendly Feature Pills */}
              <div className="flex flex-wrap items-center gap-2 pt-1 text-xs font-semibold text-slate-300">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.06] px-3 py-1.5 ring-1 ring-white/10">
                  <Film className="h-3.5 w-3.5 text-emerald-400" />
                  Hallway Video
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.06] px-3 py-1.5 ring-1 ring-white/10">
                  <Camera className="h-3.5 w-3.5 text-cyan-400" />
                  Door Photo Spot
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.06] px-3 py-1.5 ring-1 ring-white/10">
                  <QrCode className="h-3.5 w-3.5 text-indigo-400" />
                  Door QR
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.06] px-3 py-1.5 ring-1 ring-white/10">
                  <Volume2 className="h-3.5 w-3.5 text-amber-300" />
                  Voice Guide
                </span>
              </div>
            </div>

            {/* Right: Interactive 3D Building Structure */}
            <div className="lg:col-span-6 relative h-[360px] sm:h-[460px] lg:h-[510px] rounded-3xl bg-[#0A1024]/95 ring-1 ring-white/15 shadow-[0_25px_70px_-15px_rgba(14,165,233,0.28)] overflow-hidden">
              {showInteractive3D ? (
                <Canvas3DErrorBoundary
                  fallbackTitle="3D View Paused"
                  onFallbackTo2D={() => setShowInteractive3D(false)}
                >
                  <Suspense fallback={<Skeleton3D label="Loading 3D Building View..." />}>
                    <Hero3D />
                  </Suspense>
                </Canvas3DErrorBoundary>
              ) : (
                <div className="relative h-full w-full">
                  <IsometricVenueArt
                    accent="#06b6d4"
                    buildings={3}
                    floors={4}
                    venueType="campus"
                  />
                  <div className="absolute inset-0 flex flex-col items-center justify-center p-4 bg-slate-950/20">
                    <button
                      type="button"
                      onClick={() => setShowInteractive3D(true)}
                      className="inline-flex min-h-[44px] items-center gap-2 rounded-2xl bg-slate-950/90 px-4 py-3 text-xs font-extrabold text-cyan-200 ring-1 ring-cyan-400/50 shadow-xl active:scale-[0.97] transition"
                    >
                      <Cuboid className="h-4 w-4 text-cyan-400" />
                      Tap to Open Live 3D View
                    </button>
                    <span className="mt-2 text-[11px] font-medium text-slate-300">
                      Drag to rotate the 3D building
                    </span>
                  </div>
                </div>
              )}

              <div
                className={`pointer-events-none absolute top-3.5 left-3.5 ${
                  showInteractive3D ? 'hidden sm:flex' : 'flex'
                } items-center gap-2 rounded-xl bg-slate-950/85 px-3 py-1.5 text-[11px] sm:text-xs font-semibold text-cyan-300 ring-1 ring-cyan-400/30`}
              >
                <span className="h-2 w-2 rounded-full bg-cyan-400" />
                {showInteractive3D ? 'Interactive 3D Building · Drag to Rotate' : '3D Building Preview'}
              </div>

              <div className="pointer-events-none absolute bottom-3 left-3 right-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-slate-950/85 px-3.5 py-2 text-[11px] sm:text-xs ring-1 ring-white/15">
                <div className="flex items-center gap-2 text-slate-200">
                  <span className="h-2 w-2 rounded-full bg-sky-400" />
                  <span>Start: Entrance</span>
                </div>
                <div className="flex items-center gap-2 text-emerald-300 font-semibold">
                  <span>Lift → Your Room</span>
                  <span className="h-2 w-2 rounded-full bg-emerald-400" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* AVAILABLE BUILDINGS RIGHT UP FRONT (1-TAP TO OPEN!)                 */}
      {/* =================================================================== */}
      <section className="py-10 sm:py-14 border-b border-slate-200/80">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-7">
            <div>
              <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-slate-950 flex items-center gap-2">
                <MapPin className="h-6 w-6 text-cyan-600" />
                Select a Building to Start
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 mt-1">
                Tap any building card below to open its floor map and get room-to-room directions.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Link
                to="/admin/map-editor"
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-extrabold text-white shadow-sm hover:bg-emerald-500 transition"
              >
                <Plus className="h-4 w-4" />
                Add / Edit Building Map
              </Link>
              {venues.length > 6 && (
                <Link
                  to="/venues"
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 transition"
                >
                  View All ({venues.length})
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              )}
            </div>
          </div>

          {loadingVenues ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="h-80 rounded-2xl bg-white ring-1 ring-slate-200 p-4 animate-pulse flex flex-col justify-between"
                >
                  <div className="h-40 rounded-xl bg-slate-200" />
                  <div className="space-y-3">
                    <div className="h-4 w-2/3 rounded bg-slate-200" />
                    <div className="h-3 w-full rounded bg-slate-100" />
                    <div className="h-10 w-full rounded-xl bg-slate-100" />
                  </div>
                </div>
              ))}
            </div>
          ) : venuesError ? (
            <ErrorState
              title="Could Not Load Buildings"
              message={venuesError}
              onRetry={() => void loadData()}
            />
          ) : filteredVenues.length === 0 ? (
            <div className="rounded-3xl bg-white p-10 text-center ring-1 ring-slate-200 shadow-sm space-y-3">
              <Building2 className="h-10 w-10 text-cyan-600 mx-auto" />
              <h3 className="font-display text-lg font-extrabold text-slate-900">
                {search ? `No building matched "${search}"` : 'No buildings mapped yet'}
              </h3>
              <p className="text-sm text-slate-500 max-w-md mx-auto">
                {search
                  ? 'Try clearing your search or check another building name.'
                  : 'Are you a building owner or admin? Create your first indoor map in just 2 minutes.'}
              </p>
              <div className="pt-1 flex justify-center gap-2">
                {search ? (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-bold text-white"
                  >
                    Show All Buildings
                  </button>
                ) : (
                  <Link
                    to="/admin/login?mode=register"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-extrabold text-white shadow hover:bg-emerald-500"
                  >
                    <Plus className="h-4 w-4" />
                    Create First Building Map
                  </Link>
                )}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {filteredVenues.slice(0, 9).map((venue) => (
                <VenueCard key={venue.id} venue={venue} />
              ))}
            </div>
          )}
        </div>
      </section>

      {/* =================================================================== */}
      {/* HOW IT WORKS IN 3 SIMPLE STEPS                                      */}
      {/* =================================================================== */}
      <section
        id="how-it-works"
        className="py-14 sm:py-16 bg-white border-b border-slate-200/80"
      >
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="text-center max-w-2xl mx-auto mb-10">
            <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-slate-950">
              How It Works — Simple as 1, 2, 3
            </h2>
            <p className="mt-2 text-sm sm:text-base text-slate-600">
              Designed so any first-time visitor, student, patient, or parent can find their room without confusion.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {SIMPLE_STEPS.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.step}
                  className="rounded-3xl bg-slate-50 p-6 ring-1 ring-slate-200/90 space-y-3"
                >
                  <div className="flex items-center gap-3">
                    <div
                      className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br ${item.color} text-white shadow-md`}
                    >
                      <Icon className="h-6 w-6" />
                    </div>
                    <span className="rounded-full bg-white px-3 py-1 text-xs font-extrabold text-slate-700 ring-1 ring-slate-200">
                      Step {item.step}
                    </span>
                  </div>
                  <h3 className="font-display text-lg font-extrabold text-slate-950">
                    {item.title}
                  </h3>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    {item.description}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* FOR BUILDING ADMINS + PRIVACY PROMISE                               */}
      {/* =================================================================== */}
      <section id="privacy" className="py-14 sm:py-16 bg-[#070B18] text-white">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Map Your Own Building */}
          <div className="lg:col-span-7 rounded-3xl bg-gradient-to-br from-[#0F1E3A] to-[#091124] p-6 sm:p-8 ring-1 ring-white/15 flex flex-col justify-between space-y-5">
            <div className="space-y-3">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-bold text-emerald-300 ring-1 ring-emerald-400/30">
                <MapIcon className="h-3.5 w-3.5" />
                For Building Owners &amp; Admins
              </span>
              <h2 className="font-display text-2xl sm:text-3xl font-extrabold">
                Set up your building map in 3 easy steps
              </h2>
              <ul className="space-y-2.5 text-sm text-slate-300 pt-1">
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>
                    <strong className="text-white">1. Upload a Floor Plan:</strong> Upload a floor blueprint or clean drawing with room numbers.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>
                    <strong className="text-white">2. Upload a Short Hallway Video:</strong> Walk down the corridor once — room numbers and walking paths connect automatically.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>
                    <strong className="text-white">3. Print Door QRs or Share the Link:</strong> Visitors open the link on any phone and walk straight to their room.
                  </span>
                </li>
              </ul>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <Link
                to="/admin/map-editor"
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-xs sm:text-sm font-extrabold text-slate-950 shadow-lg hover:bg-emerald-400 transition"
              >
                Open Map Studio
                <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                to="/admin/login?mode=register"
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-white/10 px-4 py-2.5 text-xs sm:text-sm font-bold text-white ring-1 ring-white/15 hover:bg-white/15 transition"
              >
                Create Free Admin Account
              </Link>
            </div>
          </div>

          {/* Built-in Safety & Privacy */}
          <div className="lg:col-span-5 rounded-3xl bg-white/[0.04] p-6 sm:p-8 ring-1 ring-white/10 flex flex-col justify-between space-y-4">
            <div className="space-y-3">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-cyan-500/15 px-3 py-1 text-xs font-bold text-cyan-300 ring-1 ring-cyan-400/30">
                <ShieldCheck className="h-3.5 w-3.5" />
                Safe &amp; Private by Default
              </span>
              <h3 className="font-display text-xl sm:text-2xl font-extrabold">
                Respects everyone&apos;s privacy
              </h3>
              <div className="space-y-3 pt-1 text-xs sm:text-sm text-slate-300">
                <div className="flex items-start gap-2.5">
                  <EyeOff className="h-4 w-4 text-cyan-400 shrink-0 mt-0.5" />
                  <span>
                    <strong className="text-white">Automatic Person &amp; Face Blur:</strong> People walking in hallway videos or photos are blurred automatically.
                  </span>
                </div>
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>
                    <strong className="text-white">No Background Tracking:</strong> Your camera is only used when you tap to scan a door photo or QR code.
                  </span>
                </div>
              </div>
            </div>

            <p className="text-xs text-slate-400 border-t border-white/10 pt-3">
              Works on Android, iPhone, tablet, and desktop browsers with zero extra hardware on walls.
            </p>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* SIMPLE FOOTER                                                       */}
      {/* =================================================================== */}
      <footer className="border-t border-white/[0.08] bg-[#050812] py-8 text-slate-400 mt-auto">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-cyan-500 to-indigo-600 text-white">
              <Compass className="h-4 w-4" />
            </div>
            <span className="font-display text-sm font-bold text-white">
              Navigator
            </span>
            <span className="text-xs text-slate-500">
              · Indoor Maps &amp; Walking Directions
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-4 text-xs font-medium">
            <Link to="/venues" className="hover:text-white transition">
              Buildings
            </Link>
            <a href="#how-it-works" className="hover:text-white transition">
              How It Works
            </a>
            <Link to="/admin/map-editor" className="hover:text-cyan-300 transition">
              Admin Studio
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
};
