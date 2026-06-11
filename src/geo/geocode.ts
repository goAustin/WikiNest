// Phase 11 — OpenCage geocoding adapter. The verified-lookup rank of the coords
// provenance ladder (source-embedded > lookup > omit; model memory only when no
// geocoder is configured). OpenCage because its terms permit storing results
// permanently — required here, since coordinates live in the vault's markdown
// forever (Google caps caching at 30 days and forbids non-Google-map display).
// Same pattern as the model registry: configured by env key, no key → absent.

export interface GeocodeHit {
  /** Rounded to the decimals the lookup's confidence justifies (the precision claim). */
  lat: string;
  lng: string;
  /** OpenCage confidence, 10 (< 0.25 km) … 1 (≥ 25 km); 0 = unknown. */
  confidence: number;
  /** The matched address, so the caller can verify it is the intended place. */
  formatted: string;
}

export function geocodeConfigured(): boolean {
  return !!process.env.OPENCAGE_API_KEY;
}

const API = "https://api.opencagedata.com/geocode/v1/json";

/** Confidence → decimals, per the schema's decimals-are-the-precision-claim rule
 *  (2 ≈ a town, 3–4 ≈ an exact site). ≤3 (≥ 20 km box) is too vague to claim. */
function decimalsFor(confidence: number): number {
  if (confidence >= 8) return 4;
  if (confidence >= 6) return 3;
  if (confidence >= 4) return 2;
  return 0;
}

/**
 * Geocode one place query. Returns null when OpenCage finds nothing, or nothing
 * confident enough to state (confidence ≤ 3). Throws on transport/key/quota errors
 * with OpenCage's own message, so the tool layer can surface a clear cause.
 */
export async function geocode(query: string, signal?: AbortSignal): Promise<GeocodeHit | null> {
  const key = process.env.OPENCAGE_API_KEY;
  if (!key) throw new Error("OPENCAGE_API_KEY is not set");

  const url = `${API}?${new URLSearchParams({ q: query, key, limit: "1", no_annotations: "1" })}`;
  const res = await fetch(url, { signal: signal ?? null });
  const body = (await res.json().catch(() => null)) as {
    status?: { message?: string };
    results?: { confidence?: number; formatted?: string; geometry?: { lat?: number; lng?: number } }[];
  } | null;
  if (!res.ok) {
    throw new Error(`OpenCage ${res.status}: ${body?.status?.message ?? res.statusText}`);
  }

  const hit = body?.results?.[0];
  const lat = hit?.geometry?.lat;
  const lng = hit?.geometry?.lng;
  if (typeof lat !== "number" || typeof lng !== "number") return null;

  const confidence = typeof hit?.confidence === "number" ? hit.confidence : 0;
  const decimals = decimalsFor(confidence);
  if (decimals === 0) return null;

  return {
    lat: lat.toFixed(decimals),
    lng: lng.toFixed(decimals),
    confidence,
    formatted: hit?.formatted ?? "",
  };
}
