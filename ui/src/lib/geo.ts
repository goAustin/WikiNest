/* Phase 9 — geocoding helpers. Place pages may carry a `**Coords:** <lat>, <lng>`
   engine line (written at ingest, validated server-side before commit). Here the
   coordinates are USED deterministically: `coordsOf` reads a page's coordinate for
   the reading-pane chip, and `projectPins` turns pins' real lat/lng into canvas
   positions — an aspect-true local equirectangular projection, so relative geography
   on a trip map is exact math, not model judgment. Validation rules mirror
   src/ops/coords.ts. */

import type { TripMapPin } from "../types";

const COORDS_LINE = /^\*\*Coords:\*\*\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;

function validCoord(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng)
    && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
    && !(lat === 0 && lng === 0);
}

/** True when this pin carries a valid stored coordinate (vs schematic x/y). */
export function pinIsGeo(p: TripMapPin): boolean {
  return p.lat !== undefined && p.lng !== undefined && validCoord(p.lat, p.lng);
}

/** True when EVERY pin carries a valid stored coordinate — the bar for rendering a
    cluster on real map tiles (Phase 12): a schematic pin has no geography to stand
    on, so one coordless pin keeps the whole cluster on the stylized canvas. */
export function allPinsGeo(pins: TripMapPin[]): boolean {
  return pins.length > 0 && pins.every(pinIsGeo);
}

/** The page's stored coordinate (first valid `**Coords:**` line), or null. */
export function coordsOf(markdown: string): { lat: number; lng: number } | null {
  for (const line of markdown.split("\n")) {
    const m = line.trim().match(COORDS_LINE);
    if (!m) continue;
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    if (validCoord(lat, lng)) return { lat, lng };
  }
  return null;
}

// The map canvas viewBox — projection must respect this aspect so a km east
// measures the same as a km north on screen.
const CANVAS_W = 1000;
const CANVAS_H = 580;
const MARGIN_X = 0.08; // fraction of width kept clear each side
const MARGIN_Y = 0.12; // pins carry labels above them — a bit more headroom

/**
 * Canvas positions (fractions 0–1) for a map's pins. Pins with stored lat/lng are
 * projected (local equirectangular: x = lng·cos(midLat), y = −lat, uniformly scaled
 * and centered), so their relative positions are geographically true. Pins without
 * coordinates keep their schematic x/y. Fewer than two projectable pins — or all of
 * them coincident — means no frame to scale against, so everything falls back to x/y.
 */
export function projectPins(pins: TripMapPin[]): { x: number; y: number }[] {
  const schematic = pins.map((p) => ({ x: p.x, y: p.y }));
  const geo = pins.filter((p) => p.lat !== undefined && p.lng !== undefined && validCoord(p.lat, p.lng!));
  if (geo.length < 2) return schematic;

  const lats = geo.map((p) => p.lat!);
  const midLat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const kx = Math.cos((midLat * Math.PI) / 180);
  const ux = (p: TripMapPin) => p.lng! * kx;
  const uy = (p: TripMapPin) => -p.lat!;

  const xs = geo.map(ux);
  const ys = geo.map(uy);
  const spanX = Math.max(...xs) - Math.min(...xs);
  const spanY = Math.max(...ys) - Math.min(...ys);
  if (spanX === 0 && spanY === 0) return schematic; // coincident points — nothing to frame

  const availW = CANVAS_W * (1 - 2 * MARGIN_X);
  const availH = CANVAS_H * (1 - 2 * MARGIN_Y);
  const scale = Math.min(spanX > 0 ? availW / spanX : Infinity, spanY > 0 ? availH / spanY : Infinity);
  const offX = (CANVAS_W - spanX * scale) / 2 - Math.min(...xs) * scale;
  const offY = (CANVAS_H - spanY * scale) / 2 - Math.min(...ys) * scale;

  return pins.map((p, i) =>
    geo.includes(p)
      ? { x: (ux(p) * scale + offX) / CANVAS_W, y: (uy(p) * scale + offY) / CANVAS_H }
      : schematic[i],
  );
}
