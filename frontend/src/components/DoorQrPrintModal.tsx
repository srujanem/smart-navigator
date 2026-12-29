import React, { useMemo, useState } from 'react';
import { Building2, DoorOpen, Printer, QrCode, X } from 'lucide-react';
import type { GNode, VenueDetail } from '../lib/types';
import { encodeQrMatrix } from '../lib/qrEncoder';
import { formatLevel } from '../lib/locationStore';

export interface DoorQrPrintModalProps {
  open: boolean;
  onClose: () => void;
  venue: VenueDetail;
  nodes: GNode[];
}

function buildQrSvgString(url: string, pxSize = 180): string {
  const matrix = encodeQrMatrix(url);
  const count = matrix.length;
  const quiet = 3;
  const total = count + quiet * 2;
  const rects: string[] = [];
  for (let y = 0; y < count; y++) {
    for (let x = 0; x < count; x++) {
      if (matrix[y][x]) {
        rects.push(`<rect x="${x + quiet}" y="${y + quiet}" width="1" height="1" />`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${pxSize}" height="${pxSize}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><g fill="#0f172a">${rects.join('')}</g></svg>`;
}

export const DoorQrPrintModal: React.FC<DoorQrPrintModalProps> = ({
  open,
  onClose,
  venue,
  nodes,
}) => {
  const [printMode, setPrintMode] = useState<'poster' | 'stickers'>('poster');
  const [floorFilter, setFloorFilter] = useState<string>('all');
  const [gateNodeId, setGateNodeId] = useState<string>('');

  const places = useMemo(
    () =>
      nodes
        .filter((n) => n.is_place)
        .slice()
        .sort((a, b) => a.level - b.level || a.name.localeCompare(b.name)),
    [nodes],
  );

  const defaultGate = useMemo(() => {
    if (venue.entrance_node_id) {
      const found = nodes.find((n) => n.id === venue.entrance_node_id);
      if (found) return found;
    }
    return (
      places.find((n) => n.kind.toLowerCase().includes('entrance')) ??
      places[0] ??
      nodes[0] ??
      null
    );
  }, [venue.entrance_node_id, nodes, places]);

  const activeGate = useMemo(
    () => places.find((p) => p.id === gateNodeId) ?? defaultGate,
    [places, gateNodeId, defaultGate],
  );

  const levels = useMemo(() => {
    const s = new Set<number>();
    places.forEach((p) => s.add(p.level));
    return Array.from(s).sort((a, b) => a - b);
  }, [places]);

  const visiblePlaces = useMemo(
    () =>
      floorFilter === 'all'
        ? places
        : places.filter((p) => String(p.level) === floorFilter),
    [places, floorFilter],
  );

  if (!open) return null;

  const origin =
    typeof window !== 'undefined'
      ? window.location.origin
      : 'https://smart-navigator-vert.vercel.app';

  const makeCheckinUrl = (nodeId: string) =>
    `${origin}/v/${encodeURIComponent(venue.slug)}?at=${encodeURIComponent(nodeId)}`;

  const posterUrl = activeGate
    ? makeCheckinUrl(activeGate.id)
    : `${origin}/v/${encodeURIComponent(venue.slug)}`;

  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const handlePrintPoster = () => {
    const win = window.open('', '_blank', 'width=860,height=920');
    if (!win) {
      window.print();
      return;
    }
    const qrSvg = buildQrSvgString(posterUrl, 310);
    const gateLabel = activeGate
      ? `${activeGate.name} · ${formatLevel(activeGate.level, activeGate.floor_name)}`
      : 'Main Entrance';

    win.document.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${esc(venue.name)} - Entrance Welcome QR Poster</title>
  <style>
    @page { size: A4 portrait; margin: 14mm; }
    body { font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 18px; background: #fff; color: #0f172a; }
    .poster { max-width: 680px; margin: 0 auto; border: 4px solid #0f172a; border-radius: 28px; padding: 36px 32px; text-align: center; }
    .badge { display: inline-block; background: #ecfeff; color: #0369a1; border: 1.5px solid #7dd3fc; border-radius: 999px; padding: 6px 18px; font-size: 13px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.06em; }
    h1 { font-size: 36px; font-weight: 900; margin: 16px 0 6px; line-height: 1.12; color: #0f172a; }
    .sub { font-size: 17px; font-weight: 600; color: #475569; margin: 0 0 22px; }
    .qr-box { display: inline-flex; flex-direction: column; align-items: center; border: 3px solid #0284c7; border-radius: 24px; padding: 18px 22px; background: #ffffff; }
    .gate { margin-top: 10px; font-size: 14px; font-weight: 800; color: #0369a1; }
    .steps { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; margin-top: 26px; text-align: left; }
    .step { background: #f8fafc; border: 1.5px solid #cbd5e1; border-radius: 16px; padding: 14px; }
    .num { display: inline-block; background: #0f172a; color: #fff; border-radius: 8px; padding: 2px 9px; font-size: 12px; font-weight: 900; margin-bottom: 6px; }
    .st-title { font-size: 14px; font-weight: 800; color: #0f172a; }
    .st-desc { font-size: 12px; color: #475569; margin-top: 3px; line-height: 1.35; }
    .url { margin-top: 20px; font-size: 12px; font-weight: 700; color: #64748b; word-break: break-all; }
    @media print { .no-print { display: none; } body { padding: 0; } }
  </style>
</head>
<body>
  <div class="no-print" style="max-width:680px;margin:0 auto 14px;display:flex;justify-content:space-between;align-items:center;">
    <strong>A4 Entrance Gate Poster Ready</strong>
    <button onclick="window.print()" style="padding:10px 20px;border:none;border-radius:10px;background:#059669;color:#fff;font-weight:800;cursor:pointer;">Print Poster Now</button>
  </div>
  <div class="poster">
    <div class="badge">Official Indoor Directions · No App Needed</div>
    <h1>Find Any Room Inside ${esc(venue.name)}</h1>
    <p class="sub">Scan with your phone camera for instant floor maps &amp; hallway walking video</p>
    <div class="qr-box">
      ${qrSvg}
      <div class="gate">You Are Here: ${esc(gateLabel)}</div>
    </div>
    <div class="steps">
      <div class="step">
        <span class="num">STEP 1</span>
        <div class="st-title">Scan QR Code</div>
        <div class="st-desc">Open your phone camera and point it at this code.</div>
      </div>
      <div class="step">
        <span class="num">STEP 2</span>
        <div class="st-title">Pick Your Room</div>
        <div class="st-desc">Tap or type the room number you want to visit.</div>
      </div>
      <div class="step">
        <span class="num">STEP 3</span>
        <div class="st-title">Follow the Video</div>
        <div class="st-desc">Walk along the hallway video straight to your door!</div>
      </div>
    </div>
    <div class="url">${esc(posterUrl)}</div>
  </div>
</body>
</html>`);
    win.document.close();
    win.focus();
    window.setTimeout(() => win.print(), 250);
  };

  const handlePrintStickers = () => {
    const win = window.open('', '_blank', 'width=900,height=700');
    if (!win) {
      window.print();
      return;
    }
    const cardsHtml = visiblePlaces
      .map((n) => {
        const url = makeCheckinUrl(n.id);
        const svg = buildQrSvgString(url, 172);
        return `
          <div class="card">
            <div class="venue">${esc(venue.name)}</div>
            <div class="room">${esc(n.name)}</div>
            <div class="floor">${esc(formatLevel(n.level, n.floor_name))}</div>
            <div class="qr">${svg}</div>
            <div class="hint">Scan with phone camera for instant indoor directions</div>
          </div>`;
      })
      .join('');

    win.document.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${esc(venue.name)} - Door QR Stickers</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 20px; background: #fff; color: #0f172a; }
    .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 18px; }
    .card { border: 2px dashed #94a3b8; border-radius: 16px; padding: 18px; text-align: center; break-inside: avoid; page-break-inside: avoid; }
    .venue { font-size: 11px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; color: #0284c7; }
    .room { font-size: 22px; font-weight: 900; margin-top: 4px; color: #0f172a; }
    .floor { font-size: 12px; font-weight: 600; color: #475569; margin-bottom: 10px; }
    .qr { display: flex; justify-content: center; margin: 6px 0; }
    .hint { font-size: 11px; font-weight: 600; color: #334155; margin-top: 8px; }
    @media print { .no-print { display: none; } body { padding: 8px; } }
  </style>
</head>
<body>
  <div class="no-print" style="margin-bottom:16px;display:flex;justify-content:space-between;align-items:center;">
    <strong>${visiblePlaces.length} Door QR Sticker(s) Ready</strong>
    <button onclick="window.print()" style="padding:10px 18px;border:none;border-radius:10px;background:#0f172a;color:#fff;font-weight:800;cursor:pointer;">Print Now</button>
  </div>
  <div class="grid">${cardsHtml}</div>
</body>
</html>`);
    win.document.close();
    win.focus();
    window.setTimeout(() => win.print(), 250);
  };

  const posterMatrix = encodeQrMatrix(posterUrl);
  const posterCount = posterMatrix.length;
  const posterQuiet = 3;
  const posterTotal = posterCount + posterQuiet * 2;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-3 sm:p-5">
      <div className="flex w-full max-w-4xl max-h-[90vh] flex-col overflow-hidden rounded-3xl bg-white shadow-2xl ring-1 ring-slate-200">
        {/* Top Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 bg-[#070B18] px-5 py-4 text-white">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40">
              <QrCode className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-display text-base font-extrabold">
                Printable Entrance Gate Poster &amp; Door QRs
              </h2>
              <p className="text-xs text-slate-300">
                Print 1 welcome poster for your building entrance, or individual stickers for room doors.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/10 text-white hover:bg-white/20"
            aria-label="Close QR modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Switcher + Print Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl bg-slate-200/80 p-1">
              <button
                type="button"
                onClick={() => setPrintMode('poster')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-extrabold transition ${
                  printMode === 'poster'
                    ? 'bg-white text-slate-950 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Building2 className="h-3.5 w-3.5 text-emerald-600" />
                <span>Entrance Poster (A4)</span>
              </button>
              <button
                type="button"
                onClick={() => setPrintMode('stickers')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-extrabold transition ${
                  printMode === 'stickers'
                    ? 'bg-white text-slate-950 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <DoorOpen className="h-3.5 w-3.5 text-indigo-600" />
                <span>Door Stickers ({places.length})</span>
              </button>
            </div>

            {printMode === 'poster' && places.length > 0 && (
              <select
                value={activeGate?.id || ''}
                onChange={(e) => setGateNodeId(e.target.value)}
                className="min-h-[36px] rounded-xl bg-white px-3 py-1.5 text-xs font-bold text-slate-800 ring-1 ring-slate-200"
                aria-label="Poster placement spot"
              >
                {places.map((p) => (
                  <option key={p.id} value={p.id}>
                    Poster Spot: {p.name} ({formatLevel(p.level)})
                  </option>
                ))}
              </select>
            )}

            {printMode === 'stickers' && (
              <select
                value={floorFilter}
                onChange={(e) => setFloorFilter(e.target.value)}
                className="min-h-[36px] rounded-xl bg-white px-3 py-1.5 text-xs font-bold text-slate-800 ring-1 ring-slate-200"
                aria-label="Filter QR stickers by floor"
              >
                <option value="all">All Floors ({places.length} rooms)</option>
                {levels.map((lvl) => (
                  <option key={lvl} value={String(lvl)}>
                    {formatLevel(lvl)}
                  </option>
                ))}
              </select>
            )}
          </div>

          <button
            type="button"
            disabled={printMode === 'stickers' && visiblePlaces.length === 0}
            onClick={printMode === 'poster' ? handlePrintPoster : handlePrintStickers}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-extrabold text-white shadow hover:bg-emerald-500 disabled:opacity-40 transition"
          >
            <Printer className="h-4 w-4" />
            <span>
              {printMode === 'poster'
                ? 'Print Entrance Poster (A4)'
                : `Print Door Stickers (${visiblePlaces.length})`}
            </span>
          </button>
        </div>

        {/* Preview Workspace */}
        <div className="flex-1 overflow-y-auto p-5">
          {printMode === 'poster' ? (
            <div className="mx-auto max-w-xl rounded-3xl border-4 border-slate-900 bg-white p-6 sm:p-8 text-center shadow-lg space-y-4">
              <span className="inline-block rounded-full bg-cyan-50 px-3.5 py-1 text-[11px] font-extrabold uppercase tracking-wider text-sky-700 ring-1 ring-sky-200">
                Official Indoor Directions · No App Needed
              </span>
              <div>
                <h3 className="font-display text-2xl sm:text-3xl font-black text-slate-950">
                  Find Any Room Inside {venue.name}
                </h3>
                <p className="text-xs sm:text-sm font-semibold text-slate-500 mt-1">
                  Scan with your phone camera for instant floor maps &amp; hallway walking video
                </p>
              </div>

              <div className="inline-flex flex-col items-center rounded-2xl border-2 border-sky-500 bg-white p-4 shadow-sm">
                <svg
                  viewBox={`0 0 ${posterTotal} ${posterTotal}`}
                  className="h-48 w-48 sm:h-56 sm:w-56"
                  shapeRendering="crispEdges"
                  aria-label={`Entrance QR poster for ${venue.name}`}
                >
                  <rect width={posterTotal} height={posterTotal} fill="#ffffff" />
                  <g fill="#0f172a">
                    {posterMatrix.map((row, y) =>
                      row.map((on, x) =>
                        on ? (
                          <rect
                            key={`${x}-${y}`}
                            x={x + posterQuiet}
                            y={y + posterQuiet}
                            width={1}
                            height={1}
                          />
                        ) : null,
                      ),
                    )}
                  </g>
                </svg>
                {activeGate && (
                  <span className="mt-2 text-xs font-extrabold text-sky-700">
                    You Are Here: {activeGate.name} ({formatLevel(activeGate.level, activeGate.floor_name)})
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-left pt-1">
                <div className="rounded-2xl bg-slate-50 p-3 ring-1 ring-slate-200">
                  <span className="inline-block rounded bg-slate-900 px-2 py-0.5 text-[10px] font-black text-white">
                    STEP 1
                  </span>
                  <div className="text-xs font-extrabold text-slate-900 mt-1">Scan QR Code</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Point your phone camera at this sign.
                  </div>
                </div>
                <div className="rounded-2xl bg-slate-50 p-3 ring-1 ring-slate-200">
                  <span className="inline-block rounded bg-slate-900 px-2 py-0.5 text-[10px] font-black text-white">
                    STEP 2
                  </span>
                  <div className="text-xs font-extrabold text-slate-900 mt-1">Pick Your Room</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Tap the room number you want to visit.
                  </div>
                </div>
                <div className="rounded-2xl bg-slate-50 p-3 ring-1 ring-slate-200">
                  <span className="inline-block rounded bg-slate-900 px-2 py-0.5 text-[10px] font-black text-white">
                    STEP 3
                  </span>
                  <div className="text-xs font-extrabold text-slate-900 mt-1">Follow the Video</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Walk along the hallway video straight there!
                  </div>
                </div>
              </div>
            </div>
          ) : visiblePlaces.length === 0 ? (
            <div className="rounded-2xl bg-slate-50 p-8 text-center text-sm text-slate-500 ring-1 ring-slate-200">
              No rooms found on this floor yet. Add rooms on your floor plan first to generate door stickers.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {visiblePlaces.map((n) => {
                const matrix = encodeQrMatrix(makeCheckinUrl(n.id));
                const count = matrix.length;
                const quiet = 3;
                const total = count + quiet * 2;
                return (
                  <div
                    key={n.id}
                    className="flex flex-col items-center rounded-2xl border-2 border-dashed border-slate-300 bg-white p-4 text-center"
                  >
                    <div className="text-[10px] font-extrabold uppercase tracking-wider text-sky-600">
                      {venue.name}
                    </div>
                    <div className="mt-0.5 font-display text-base font-black text-slate-950">
                      {n.name}
                    </div>
                    <div className="text-[11px] font-semibold text-slate-500 mb-2">
                      {formatLevel(n.level, n.floor_name)}
                    </div>
                    <svg
                      viewBox={`0 0 ${total} ${total}`}
                      className="h-36 w-36 rounded-lg bg-white"
                      shapeRendering="crispEdges"
                      aria-label={`QR code for ${n.name}`}
                    >
                      <rect width={total} height={total} fill="#ffffff" />
                      <g fill="#0f172a">
                        {matrix.map((row, y) =>
                          row.map((on, x) =>
                            on ? (
                              <rect
                                key={`${x}-${y}`}
                                x={x + quiet}
                                y={y + quiet}
                                width={1}
                                height={1}
                              />
                            ) : null,
                          ),
                        )}
                      </g>
                    </svg>
                    <div className="mt-2 text-[10px] font-semibold text-slate-600">
                      Scan with phone camera for instant indoor directions
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
