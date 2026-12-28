import React, { useMemo, useState } from 'react';
import { Printer, QrCode, X } from 'lucide-react';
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
  const [floorFilter, setFloorFilter] = useState<string>('all');

  const places = useMemo(
    () =>
      nodes
        .filter((n) => n.is_place)
        .slice()
        .sort((a, b) => a.level - b.level || a.name.localeCompare(b.name)),
    [nodes],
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
    typeof window !== 'undefined' ? window.location.origin : 'https://smart-navigator-vert.vercel.app';

  const makeCheckinUrl = (nodeId: string) =>
    `${origin}/v/${encodeURIComponent(venue.slug)}?at=${encodeURIComponent(nodeId)}`;

  const handlePrint = () => {
    const win = window.open('', '_blank', 'width=900,height=700');
    if (!win) {
      window.print();
      return;
    }
    const cardsHtml = visiblePlaces
      .map((n) => {
        const url = makeCheckinUrl(n.id);
        const svg = buildQrSvgString(url, 172);
        const esc = (s: string) =>
          s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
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
  <title>${venue.name} - Door QR Stickers</title>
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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-3 sm:p-5">
      <div className="flex w-full max-w-4xl max-h-[90vh] flex-col overflow-hidden rounded-3xl bg-white shadow-2xl ring-1 ring-slate-200">
        <div className="flex flex-wrap items-center justify-between gap-2 bg-[#070B18] px-5 py-4 text-white">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40">
              <QrCode className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-display text-base font-extrabold">Printable Door QR Stickers</h2>
              <p className="text-xs text-slate-300">
                Put these on doors, stairs, or entrances. Visitors scan once with their phone camera to lock their exact spot.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/10 text-white hover:bg-white/20"
            aria-label="Close QR sticker sheet"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3">
          <div className="flex items-center gap-2">
            <select
              value={floorFilter}
              onChange={(e) => setFloorFilter(e.target.value)}
              className="min-h-[38px] rounded-xl bg-white px-3 py-1.5 text-xs font-bold text-slate-800 ring-1 ring-slate-200"
              aria-label="Filter QR stickers by floor"
            >
              <option value="all">All Floors ({places.length} rooms)</option>
              {levels.map((lvl) => (
                <option key={lvl} value={String(lvl)}>
                  {formatLevel(lvl)}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            disabled={visiblePlaces.length === 0}
            onClick={handlePrint}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-extrabold text-white shadow hover:bg-emerald-600 disabled:opacity-40 transition"
          >
            <Printer className="h-4 w-4" />
            <span>Print QR Stickers ({visiblePlaces.length})</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {visiblePlaces.length === 0 ? (
            <div className="rounded-2xl bg-slate-50 p-8 text-center text-sm text-slate-500 ring-1 ring-slate-200">
              No rooms found on this floor yet. Add rooms on your blueprint first to generate QR stickers.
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
