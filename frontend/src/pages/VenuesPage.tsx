import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Briefcase,
  Compass,
  GraduationCap,
  Hospital,
  Plus,
  Search,
  ShoppingBag,
  X,
} from 'lucide-react';
import { Navbar } from '../components/Navbar';
import { VenueCard } from '../components/VenueCard';
import { ErrorState, VenuesGridSkeleton } from '../components/ErrorState';
import { getVenues } from '../lib/api';
import type { VenueSummary, VenueType } from '../lib/types';

const TYPE_FILTERS: {
  key: 'all' | VenueType;
  label: string;
  icon: React.ReactNode;
}[] = [
  { key: 'all', label: 'All Buildings', icon: <Compass className="h-3.5 w-3.5" /> },
  { key: 'campus', label: 'Campus / Hostel', icon: <GraduationCap className="h-3.5 w-3.5" /> },
  { key: 'hospital', label: 'Hospital', icon: <Hospital className="h-3.5 w-3.5" /> },
  { key: 'mall', label: 'Mall', icon: <ShoppingBag className="h-3.5 w-3.5" /> },
  { key: 'office', label: 'Office', icon: <Briefcase className="h-3.5 w-3.5" /> },
];

export const VenuesPage: React.FC = () => {
  const [venues, setVenues] = useState<VenueSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | VenueType>('all');

  const fetchList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getVenues();
      setVenues(data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load buildings right now.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchList();
  }, [fetchList]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return venues.filter((v) => {
      if (typeFilter !== 'all' && v.type !== typeFilter) return false;
      if (!q) return true;
      return (
        v.name.toLowerCase().includes(q) ||
        v.city.toLowerCase().includes(q) ||
        v.tagline.toLowerCase().includes(q) ||
        v.type.toLowerCase().includes(q)
      );
    });
  }, [venues, query, typeFilter]);

  return (
    <div className="visitor-surface venue-aurora-backdrop min-h-[100dvh] w-full max-w-[100vw] overflow-x-clip bg-slate-50 text-slate-900 flex flex-col">
      <Navbar variant="dark" />

      {/* Clean Friendly Header */}
      <div className="relative overflow-hidden bg-[#070B18] text-white border-b border-white/10">
        <div className="relative z-10 mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-9 sm:py-11">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-5">
            <div>
              <h1 className="font-display text-2xl sm:text-4xl font-extrabold tracking-tight">
                Choose a Building
              </h1>
              <p className="mt-1.5 text-sm sm:text-base text-slate-300 max-w-2xl">
                Tap any building below to view its floor map, search rooms, and follow step-by-step video directions.
              </p>
            </div>

            <Link
              to="/admin/map-editor"
              className="inline-flex items-center gap-2 self-start lg:self-auto rounded-2xl bg-emerald-500 px-4 py-3 text-xs font-extrabold text-slate-950 shadow-lg hover:bg-emerald-400 transition shrink-0"
            >
              <Plus className="h-4 w-4" />
              Add Your Building Map
            </Link>
          </div>

          {/* Search & Type Filter Bar */}
          <div className="mt-6 flex flex-col md:flex-row items-stretch md:items-center gap-3">
            <div className="relative flex-1 max-w-xl">
              <Search className="absolute left-3.5 top-3 h-4 w-4 text-slate-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by building name or city..."
                className="input-dark pl-10 pr-9 py-2.5"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="absolute right-3 top-2.5 text-slate-400 hover:text-white"
                  aria-label="Clear search"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            <div className="flex flex-nowrap sm:flex-wrap overflow-x-auto no-scrollbar items-center gap-2 py-1 -mx-1 px-1">
              {TYPE_FILTERS.map((f) => {
                const active = typeFilter === f.key;
                return (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setTypeFilter(f.key)}
                    className={`inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                      active
                        ? 'bg-gradient-to-r from-cyan-500 to-indigo-600 text-white shadow-md'
                        : 'bg-white/[0.06] text-slate-300 ring-1 ring-white/10 hover:bg-white/[0.12] hover:text-white'
                    }`}
                  >
                    {f.icon}
                    {f.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Venue Cards Grid */}
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 sm:px-6 lg:px-8 py-8">
        {loading ? (
          <VenuesGridSkeleton />
        ) : error ? (
          <ErrorState message={error} onRetry={() => void fetchList()} />
        ) : filtered.length === 0 ? (
          <div className="card rounded-2xl bg-white p-12 text-center ring-1 ring-slate-200 shadow-soft">
            <h3 className="font-display text-lg font-bold text-slate-900">
              No matching buildings found
            </h3>
            <p className="mt-1 text-sm text-slate-500">
              Try clearing your search or selecting &ldquo;All Buildings&rdquo;.
            </p>
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setTypeFilter('all');
              }}
              className="mt-4 btn-ghost text-xs"
            >
              Show All Buildings
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filtered.map((v) => (
              <VenueCard key={v.id} venue={v} />
            ))}
          </div>
        )}
      </main>
    </div>
  );
};
