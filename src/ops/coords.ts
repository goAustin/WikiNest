// Phase 9 — deterministic guard for `**Coords:** <lat>, <lng>` lines (the geocoding
// engine line on place pages, see WIKI_SCHEMA.md). The agent proposes coordinates at
// ingest time; this validator decides what may be COMMITTED: parseable, in-range,
// non-degenerate, at most one per page. Anything else is stripped before the commit,
// so a malformed or absurd coordinate can never persist — precision is bounded by
// code, not by trusting the model.

/** A whole line carrying coordinates: `**Coords:** 37.3891, -5.9845`. */
const COORDS_LINE = /^\*\*Coords:\*\*(.*)$/;

/**
 * Engine page types that are never a single place — a Coords line on them is a
 * misfiling (observed live: a weak model geocoding the source's Summary page), so it
 * is stripped regardless of the value. Only the engine-invariant ids are matched here
 * (`summary` always exists with that id — api/schema.ts re-adds it; `Plan` pages get
 * their geography from the ```map fence): schema-defined types are user vocabulary
 * that code can't classify, so their placement stays a prompt rule.
 */
const NON_PLACE_TYPE = /^\*\*Type:\*\*\s*(Summary|Plan)\s*$/im;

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

/**
 * Sanitize every `**Coords:**` line in a page's markdown: an invalid payload is
 * dropped (the line is removed, content above/below untouched), a valid one is
 * normalized to `**Coords:** <lat>, <lng>` — keeping the agent's decimals, which
 * signal precision (2 ≈ a town, 3–4 ≈ an exact site). Only the first valid line
 * survives; duplicates are dropped.
 */
export function sanitizeCoordsLines(markdown: string): { text: string; dropped: number } {
  let dropped = 0;
  let kept = NON_PLACE_TYPE.test(markdown); // non-place page → keep none, drop all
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
