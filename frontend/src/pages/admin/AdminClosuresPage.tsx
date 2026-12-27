import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Check,
  CheckCircle2,
  ExternalLink,
  Flag,
  Inbox,
  Loader2,
  MapPin,
  Search,
  ShieldAlert,
  Unlock,
  X,
} from 'lucide-react';
import {
  createAdminClosure,
  deleteAdminClosure,
  getAdminClosures,
  getVenue,
  getVenueGraph,
  updateAdminNode,
  uploadAdminPhotos,
} from '../../lib/api';
import {
  CROWD_ISSUE_META,
  CROWD_REPORTS_CHANGED_EVENT,
  dataUrlToImageFile,
  fetchVenueCrowdReports,
  updateVisitorCrowdReportStatus,
  type VisitorCrowdReport,
} from '../../lib/crowdReportsStore';
import { formatLevel } from '../../lib/locationStore';
import { FloorPlan2D } from '../../components/FloorPlan2D';
import { ErrorState } from '../../components/ErrorState';
import { useAdminVenue } from './adminVenueContext';
import type { Closure, EdgeKind, GEdge, GNode, Graph, VenueDetail } from '../../lib/types';

const PRESET_REASONS = [
  'Lift Preventive Maintenance',
  'Wet Floor / Sanitization in Progress',
  'Corridor Renovation Work',
  'Emergency Clinical Isolation',
];

export const AdminClosuresPage: React.FC = () => {
  const { selectedSlug, selectedVenue } = useAdminVenue();

  const [venue, setVenue] = useState<VenueDetail | null>(null);
  const [graph, setGraph] = useState<Graph | null>(null);
  const [closures, setClosures] = useState<Closure[]>([]);
  const [reports, setReports] = useState<VisitorCrowdReport[]>([]);
  const [reportTab, setReportTab] = useState<'pending' | 'resolved'>('pending');
  const [actingReportId, setActingReportId] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedLevel, setSelectedLevel] = useState<number>(0);
  const [edgeSearch, setEdgeSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | EdgeKind>('all');
  const [selectedEdgeId, setSelectedEdgeId] = useState<string>('');
  const [reason, setReason] = useState('Lift Preventive Maintenance');
  const [submitting, setSubmitting] = useState(false);
  const [reopeningId, setReopeningId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!selectedSlug) return;
    setLoading(true);
    setError(null);
    try {
      const [v, g, cList, rList] = await Promise.all([
        getVenue(selectedSlug),
        getVenueGraph(selectedSlug),
        getAdminClosures(selectedSlug),
        fetchVenueCrowdReports(selectedSlug),
      ]);
      setVenue(v);
      setGraph(g);
      setClosures(cList);
      setReports(rList);
      if (g.nodes.length > 0) {
        setSelectedLevel(g.nodes[0].level);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load corridor closures.',
      );
    } finally {
      setLoading(false);
    }
  }, [selectedSlug]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!selectedSlug) return;
    const syncReports = () => {
      void fetchVenueCrowdReports(selectedSlug).then(setReports);
    };
    window.addEventListener(CROWD_REPORTS_CHANGED_EVENT, syncReports);
    window.addEventListener('storage', syncReports);
    return () => {
      window.removeEventListener(CROWD_REPORTS_CHANGED_EVENT, syncReports);
      window.removeEventListener('storage', syncReports);
    };
  }, [selectedSlug]);

  const nodeMap = useMemo(() => {
    const m = new Map<string, GNode>();
    graph?.nodes.forEach((n) => m.set(n.id, n));
    return m;
  }, [graph]);

  const closedEdgeIds = useMemo(
    () => new Set(closures.map((c) => c.edge_id)),
    [closures],
  );

  const enrichedEdges = useMemo(() => {
    if (!graph) return [];
    return graph.edges.map((e) => {
      const s = nodeMap.get(e.source);
      const t = nodeMap.get(e.target);
      return {
        ...e,
        closed: e.closed || closedEdgeIds.has(e.id),
        sourceName: s?.name ?? e.source,
        targetName: t?.name ?? e.target,
        level: s?.level ?? 0,
      };
    });
  }, [graph, nodeMap, closedEdgeIds]);

  const availableEdges = useMemo(() => {
    const q = edgeSearch.trim().toLowerCase();
    return enrichedEdges.filter((e) => {
      if (e.closed) return false;
      if (kindFilter !== 'all' && e.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        e.sourceName.toLowerCase().includes(q) ||
        e.targetName.toLowerCase().includes(q) ||
        e.kind.toLowerCase().includes(q)
      );
    });
  }, [enrichedEdges, edgeSearch, kindFilter]);

  const handleBlockEdge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSlug || !selectedEdgeId || !reason.trim()) return;
    setSubmitting(true);
    try {
      await createAdminClosure(selectedSlug, selectedEdgeId, reason.trim());
      setSelectedEdgeId('');
      const [g, cList] = await Promise.all([
        getVenueGraph(selectedSlug),
        getAdminClosures(selectedSlug),
      ]);
      setGraph(g);
      setClosures(cList);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to block corridor.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReopen = async (closureId: string) => {
    if (!selectedSlug) return;
    setReopeningId(closureId);
    try {
      await deleteAdminClosure(closureId);
      const [g, cList] = await Promise.all([
        getVenueGraph(selectedSlug),
        getAdminClosures(selectedSlug),
      ]);
      setGraph(g);
      setClosures(cList);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Could not reopen path.');
    } finally {
      setReopeningId(null);
    }
  };

  const handleApproveReport = async (rep: VisitorCrowdReport) => {
    if (!selectedSlug || !graph) return;
    setActingReportId(rep.id);
    try {
      let summary = 'Approved by Admin';
      const meta = CROWD_ISSUE_META[rep.issue_type];

      if (rep.issue_type === 'lift_broken' || rep.issue_type === 'corridor_blocked') {
        const openEdges = enrichedEdges.filter((e) => !e.closed);
        const targetEdges: typeof openEdges = [];

        if (rep.edge_id) {
          const exact = openEdges.find((e) => e.id === rep.edge_id);
          if (exact) targetEdges.push(exact);
        }
        if (targetEdges.length === 0 && rep.next_node_id) {
          const between = openEdges.find(
            (e) =>
              (e.source === rep.node_id && e.target === rep.next_node_id) ||
              (e.source === rep.next_node_id && e.target === rep.node_id),
          );
          if (between) targetEdges.push(between);
        }
        if (targetEdges.length === 0 && rep.issue_type === 'lift_broken') {
          const liftEdges = openEdges.filter(
            (e) =>
              e.kind === 'lift' &&
              (e.source === rep.node_id || e.target === rep.node_id),
          );
          if (liftEdges.length > 0) {
            targetEdges.push(...liftEdges);
          } else {
            const anyFloorLift = openEdges.find(
              (e) => e.kind === 'lift' && e.level === rep.level,
            );
            if (anyFloorLift) targetEdges.push(anyFloorLift);
          }
        }
        if (targetEdges.length === 0) {
          const attached = openEdges.find(
            (e) => e.source === rep.node_id || e.target === rep.node_id,
          );
          if (attached) targetEdges.push(attached);
        }

        const closureReason = rep.note ? `${meta.defaultReason}: ${rep.note}` : meta.defaultReason;
        for (const te of targetEdges) {
          await createAdminClosure(selectedSlug, te.id, closureReason);
        }
        summary =
          targetEdges.length > 0
            ? `Blocked ${targetEdges[0].sourceName} ↔ ${targetEdges[0].targetName} & rerouted visitors`
            : 'Marked issue approved (no open path attached to block)';
      } else if (rep.issue_type === 'room_renamed' && rep.suggested_name) {
        await updateAdminNode(rep.node_id, { name: rep.suggested_name.trim() });
        summary = `Renamed "${rep.node_name}" → "${rep.suggested_name.trim()}"`;
      }

      if (rep.photo_data_url && (rep.issue_type === 'missing_photo' || rep.issue_type === 'room_renamed')) {
        const imgFile = await dataUrlToImageFile(
          rep.photo_data_url,
          `visitor-report-${rep.id}.webp`,
        );
        await uploadAdminPhotos(selectedSlug, rep.node_id, [imgFile], null, true);
        summary =
          rep.issue_type === 'missing_photo'
            ? `Promoted visitor photo to "${rep.node_name}" AI dataset`
            : `${summary} + added photo`;
      }

      await updateVisitorCrowdReportStatus(selectedSlug, rep.id, 'approved', summary);
      const [g, cList, rList] = await Promise.all([
        getVenueGraph(selectedSlug),
        getAdminClosures(selectedSlug),
        fetchVenueCrowdReports(selectedSlug),
      ]);
      setGraph(g);
      setClosures(cList);
      setReports(rList);
      setToastMsg(summary);
      window.setTimeout(() => setToastMsg(null), 4500);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to apply report.');
    } finally {
      setActingReportId(null);
    }
  };

  const handleDismissReport = async (rep: VisitorCrowdReport) => {
    if (!selectedSlug) return;
    setActingReportId(rep.id);
    try {
      await updateVisitorCrowdReportStatus(
        selectedSlug,
        rep.id,
        'dismissed',
        'Dismissed by Admin',
      );
      const rList = await fetchVenueCrowdReports(selectedSlug);
      setReports(rList);
    } finally {
      setActingReportId(null);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-20">
        <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
        <p className="mt-3 text-sm text-slate-500">
          Loading venue corridors, lifts, and active closures...
        </p>
      </div>
    );
  }

  if (error || !venue || !graph) {
    return (
      <ErrorState
        message={error || 'Graph unavailable.'}
        onRetry={() => void loadData()}
      />
    );
  }

  const selectedEdgeObj = enrichedEdges.find((e) => e.id === selectedEdgeId);
  const pendingReports = reports.filter((r) => r.status === 'pending');
  const resolvedReports = reports.filter((r) => r.status !== 'pending');
  const shownReports = reportTab === 'pending' ? pendingReports : resolvedReports;

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {toastMsg && (
        <div className="fixed bottom-20 sm:bottom-5 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2 rounded-2xl bg-slate-950 px-4 py-3 text-xs font-extrabold text-emerald-300 shadow-2xl ring-1 ring-emerald-400/50">
          <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* Header */}
      <div>
        <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-slate-950">
          Real-Time Closures &amp; Visitor Crowd-Reports
        </h1>
        <p className="text-xs sm:text-sm text-slate-500">
          {selectedVenue?.name} · Approve visitor issue reports in 1 click or block any hallway, staircase, or elevator to auto-reroute visitors
        </p>
      </div>

      {/* VISITOR CROWD-REPORTS 1-CLICK APPROVAL INBOX */}
      <div className="card p-5 sm:p-6 space-y-4 ring-1 ring-indigo-200/80 bg-gradient-to-br from-white via-white to-indigo-50/40">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <div className="flex h-9 w-9 items-center justify-center rounded-2xl bg-indigo-600 text-white shadow-sm">
              <Inbox className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-display text-base font-extrabold text-slate-900 flex items-center gap-2">
                <span>Visitor Crowd-Reports Inbox</span>
                {pendingReports.length > 0 && (
                  <span className="rounded-full bg-rose-600 px-2.5 py-0.5 text-[11px] font-black text-white">
                    {pendingReports.length} Pending
                  </span>
                )}
              </h2>
              <p className="text-xs text-slate-500">
                Issues reported by visitors while walking routes — 1 click blocks broken lifts/corridors, updates room names, or promotes doorway photos
              </p>
            </div>
          </div>

          <div className="inline-flex rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setReportTab('pending')}
              className={`rounded-lg px-3 py-1.5 text-xs font-extrabold transition ${
                reportTab === 'pending'
                  ? 'bg-white text-indigo-700 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Pending ({pendingReports.length})
            </button>
            <button
              type="button"
              onClick={() => setReportTab('resolved')}
              className={`rounded-lg px-3 py-1.5 text-xs font-extrabold transition ${
                reportTab === 'resolved'
                  ? 'bg-white text-indigo-700 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              History ({resolvedReports.length})
            </button>
          </div>
        </div>

        {shownReports.length === 0 ? (
          <div className="flex items-center gap-2.5 rounded-2xl bg-slate-50 p-4 text-xs font-semibold text-slate-600 ring-1 ring-slate-200/80">
            <Flag className="h-4 w-4 text-indigo-500 shrink-0" />
            <span>
              {reportTab === 'pending'
                ? 'No pending visitor reports right now. Visitors can tap "Report Issue" on any route or venue page.'
                : 'No resolved crowd-reports yet.'}
            </span>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {shownReports.map((rep) => {
              const meta = CROWD_ISSUE_META[rep.issue_type] ?? CROWD_ISSUE_META.other;
              const busy = actingReportId === rep.id;
              return (
                <div
                  key={rep.id}
                  className="flex flex-col justify-between gap-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-extrabold ring-1 ${meta.badgeClass}`}
                      >
                        {meta.label}
                      </span>
                      <span className="text-[10px] font-semibold text-slate-400">
                        {new Date(rep.created_at).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
                      <MapPin className="h-4 w-4 text-indigo-600 shrink-0" />
                      <span className="truncate">{rep.node_name}</span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600 shrink-0">
                        {formatLevel(rep.level)}
                      </span>
                    </div>

                    {rep.suggested_name && (
                      <div className="rounded-xl bg-indigo-50 px-3 py-1.5 text-xs font-bold text-indigo-900 ring-1 ring-indigo-200">
                        Suggested New Sign: &ldquo;{rep.suggested_name}&rdquo;
                      </div>
                    )}

                    {rep.note && (
                      <p className="text-xs text-slate-600 leading-relaxed">
                        &ldquo;{rep.note}&rdquo;
                      </p>
                    )}

                    {rep.photo_data_url &&
                      rep.photo_data_url.startsWith('data:image/') && (
                        <img
                          src={rep.photo_data_url}
                          alt="Visitor attached report"
                          className="h-28 w-full rounded-xl object-cover ring-1 ring-slate-200"
                        />
                      )}

                    {rep.status !== 'pending' && (
                      <div
                        className={`rounded-xl px-2.5 py-1.5 text-[11px] font-bold ${
                          rep.status === 'approved'
                            ? 'bg-emerald-50 text-emerald-800'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {rep.status === 'approved' ? '✓ ' : '✕ '}
                        {rep.resolution_summary || rep.status.toUpperCase()}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                    <Link
                      to={`/admin/map-editor?venue=${encodeURIComponent(selectedSlug)}&node=${encodeURIComponent(rep.node_id)}`}
                      className="inline-flex items-center gap-1 text-[11px] font-extrabold text-indigo-600 hover:underline"
                    >
                      <ExternalLink className="h-3 w-3" /> Inspect on Map
                    </Link>

                    {rep.status === 'pending' && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDismissReport(rep)}
                          className="inline-flex items-center gap-1 rounded-xl bg-slate-100 px-2.5 py-1.5 text-xs font-bold text-slate-600 hover:bg-slate-200 disabled:opacity-50"
                        >
                          <X className="h-3.5 w-3.5" /> Dismiss
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleApproveReport(rep)}
                          className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-extrabold text-white shadow-sm hover:bg-emerald-500 disabled:opacity-50"
                        >
                          {busy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Check className="h-3.5 w-3.5" />
                          )}
                          <span>{meta.shortAction}</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Active Closures List */}
      <div className="card p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-base font-extrabold text-slate-900 flex items-center gap-2">
            <ShieldAlert className="h-5 w-5 text-rose-600" />
            Active Path Closures ({closures.length})
          </h2>
        </div>

        {closures.length === 0 ? (
          <div className="flex items-center gap-2.5 rounded-2xl bg-emerald-50 p-4 text-xs font-semibold text-emerald-800 ring-1 ring-emerald-200">
            <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
            All corridors, staircases, and elevators are currently open!
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {closures.map((c) => {
              const edgeMeta = graph.edges.find((e) => e.id === c.edge_id);
              return (
                <div
                  key={c.id}
                  className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 rounded-2xl bg-rose-50/70 p-4 ring-1 ring-rose-200"
                >
                  <div className="min-w-0 space-y-1 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="rounded-md bg-rose-600 px-2 py-0.5 text-[10px] font-bold uppercase text-white shrink-0">
                        {edgeMeta?.kind || 'Blocked'}
                      </span>
                      <span className="text-sm font-extrabold text-slate-900 truncate">
                        {c.source_name} ↔ {c.target_name}
                      </span>
                    </div>
                    <p className="text-xs text-rose-900">
                      <strong>Reason:</strong> {c.reason}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={reopeningId === c.id}
                    onClick={() => void handleReopen(c.id)}
                    className="w-full sm:w-auto min-h-[40px] shrink-0 inline-flex items-center justify-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-xs font-bold text-emerald-700 ring-1 ring-emerald-300 hover:bg-emerald-600 hover:text-white transition shadow-sm"
                  >
                    {reopeningId === c.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Unlock className="h-3.5 w-3.5" />
                    )}
                    Reopen
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Interactive Blueprint + Searchable Edge Blocker */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Visual Blueprint Edge Selector */}
        <div className="lg:col-span-7 card p-4 space-y-3">
          <div>
            <h2 className="font-display text-base font-extrabold text-slate-900">
              Visual Corridor & Lift Map
            </h2>
            <p className="text-xs text-slate-500">
              Tap any corridor line on the blueprint (or pick from the list below) to select it for closure
            </p>
          </div>

          <div className="h-[350px] sm:h-[420px] w-full">
            <FloorPlan2D
              venue={venue}
              graph={graph}
              selectedLevel={selectedLevel}
              onChangeLevel={(lvl) => setSelectedLevel(lvl)}
              selectedEdgeId={selectedEdgeId}
              onSelectEdge={(edge: GEdge) => {
                if (!edge.closed) setSelectedEdgeId(edge.id);
              }}
            />
          </div>
        </div>

        {/* Searchable Edge Picker + Reason Form */}
        <div className="lg:col-span-5 card p-5 space-y-4">
          <h2 className="font-display text-base font-extrabold text-slate-900">
            Block a Corridor, Staircase, or Lift
          </h2>

          {/* Search + Kind Filter */}
          <div className="space-y-2">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                type="text"
                value={edgeSearch}
                onChange={(e) => setEdgeSearch(e.target.value)}
                placeholder="Search connection (e.g. Lift, Atrium, Ward)..."
                className="input min-h-[42px] pl-9 py-2 text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(['all', 'lift', 'stairs', 'walk', 'door', 'outdoor'] as const).map(
                (k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setKindFilter(k)}
                    className={`min-h-[40px] rounded-xl px-3 py-2 text-xs font-bold uppercase transition ${
                      kindFilter === k
                        ? 'bg-slate-900 text-white shadow-sm'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {k}
                  </button>
                ),
              )}
            </div>
          </div>

          {/* Edge List */}
          <div className="max-h-52 overflow-y-auto divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200 thin-scrollbar">
            {availableEdges.slice(0, 60).map((e) => {
              const active = e.id === selectedEdgeId;
              return (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => {
                    setSelectedEdgeId(e.id);
                    setSelectedLevel(e.level);
                  }}
                  className={`w-full min-h-[44px] flex items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs transition ${
                    active
                      ? 'bg-amber-50 text-amber-950 font-bold'
                      : 'bg-white hover:bg-slate-50 text-slate-800'
                  }`}
                >
                  <div className="truncate pr-2">
                    <span>
                      {e.sourceName} ↔ {e.targetName}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-slate-600">
                      {e.kind}
                    </span>
                    <span className="text-[10px] text-slate-400">
                      {Math.round(e.distance)}m
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Closure Submission Form */}
          <form onSubmit={(e) => void handleBlockEdge(e)} className="space-y-3 pt-2 border-t border-slate-100">
            {selectedEdgeObj ? (
              <div className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-950 ring-1 ring-amber-200">
                Selected: <strong>{selectedEdgeObj.sourceName}</strong> ↔{' '}
                <strong>{selectedEdgeObj.targetName}</strong> ({selectedEdgeObj.kind})
              </div>
            ) : (
              <div className="text-xs text-slate-400 italic">
                Select a connection above or on the blueprint to block it.
              </div>
            )}

            <div>
              <label className="label">Closure Reason</label>
              <input
                type="text"
                required
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Reason displayed to rerouted visitors..."
                className="input min-h-[42px] text-xs py-2"
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {PRESET_REASONS.map((pr) => (
                  <button
                    key={pr}
                    type="button"
                    onClick={() => setReason(pr)}
                    className="min-h-[40px] rounded-full bg-slate-100 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-200 transition"
                  >
                    {pr}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="submit"
              disabled={!selectedEdgeId || submitting}
              className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-xs font-extrabold text-white shadow-sm hover:bg-rose-500 disabled:opacity-50 transition"
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ShieldAlert className="h-4 w-4" />
              )}
              Block Path & Reroute Visitors
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
