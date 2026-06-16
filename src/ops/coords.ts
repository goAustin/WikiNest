// Phase 9 — deterministic guard for `**Coords:** <lat>, <lng>` lines (the geocoding
// engine line on place pages, see src/prompts/WIKI_SCHEMA.md). The agent proposes coordinates at
// ingest time; this validator decides what may be COMMITTED: parseable, in-range,
// non-degenerate, at most one per page, and only on pages whose schema type declares
// `coords: true` (Phase 10 — geo is a per-topic opt-in). Anything else is stripped
// before the commit, so a malformed, absurd, or mis-placed coordinate can never
// persist — precision is bounded by code, not by trusting the model.

/** A whole line carrying coordinates: `**Coords:** 37.3891, -5.9845`. */
const COORDS_LINE = /^\*\*Coords:\*\*(.*)$/;

/** The page's `**Type:**` word (loose tail, mirroring core's classify()). */
const TYPE_LINE = /^\*\*Type:\*\*\s*(\w+)/m;

/** The payload: exactly two plain decimal numbers, comma-separated. */
const COORDS_VALUE = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;

/** Parse one Coords payload; null unless it is a plausible Earth coordinate. */
export function parseCoordsValue(payload: string): { lat: number; lng: number } | null {
  const m = payload.match(COORDS_VALUE);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (lat === 0 && lng === 0) return null; // the (0,0) null-island default is never a real place here
  return { lat, lng };
}

/** Whether the page already carries a valid `**Coords:**` line. */
export function hasValidCoords(markdown: string): boolean {
  for (const line of markdown.split("\n")) {
    const m = line.trim().match(COORDS_LINE);
    if (m && parseCoordsValue(m[1])) return true;
  }
  return false;
}

/**
 * Sanitize every `**Coords:**` line in a page's markdown: an invalid payload is
 * dropped (the line is removed, content above/below untouched), a valid one is
 * normalized to `**Coords:** <lat>, <lng>` — keeping the agent's decimals, which
 * signal precision (2 ≈ a town, 3–4 ≈ an exact site). Only the first valid line
 * survives; duplicates are dropped.
 *
 * `coordTypes` is the set of schema type ids declaring `coords: true` for this
 * vault: a Coords line on any other page is a misfiling (observed live: a weak
 * model geocoding the source's Summary page) and is stripped regardless of value.
 * Engine kinds — Summary, Plan, index/log, filed answers — are never in the set,
 * and a vault with no geo types keeps no Coords line at all.
 */
export function sanitizeCoordsLines(
  markdown: string,
  coordTypes: ReadonlySet<string>,
): { text: string; dropped: number } {
  const type = markdown.match(TYPE_LINE)?.[1]?.toLowerCase();
  let kept = !(type && coordTypes.has(type)); // non-place page → keep none, drop all
  let dropped = 0;
  const lines = markdown.split("\n").map((line) => {
    const m = line.trim().match(COORDS_LINE);
    if (!m) return line;
    const coords = parseCoordsValue(m[1]);
    if (!coords || kept) {
      dropped++;
      return null;
    }
    kept = true;
    return `**Coords:** ${coords.lat}, ${coords.lng}`;
  });
  return { text: lines.filter((l) => l !== null).join("\n"), dropped };
}
