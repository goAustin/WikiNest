/* Phase 12 — real map tiles under trip-map pins. MapLibre GL renders OpenFreeMap's
   OSM vector tiles (free, keyless) when EVERY pin in a cluster carries stored
   coordinates; TripMap falls back to the stylized canvas otherwise, and onFail
   re-falls-back at runtime (offline, style fetch error, no WebGL) — tiles are
   display sugar, never a requirement. Pins are MapLibre markers reusing the same
   bub/tail/lbl visuals and the parent's pin↔legend hover state. */
import { useEffect, useRef } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { TripMapPin } from "../types";

// The one tile knob: an OpenFreeMap style URL today; a self-hosted or PMTiles
// style later is a config change here, not surgery (the data layer never moves).
const MAP_STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";

export function RealMap({
  pins,
  active,
  focus,
  onActive,
  onFail,
}: {
  pins: TripMapPin[];
  active: number | null;
  // A legend click bumps `k` so re-clicking the same stop re-centres the map.
  focus: { i: number; k: number } | null;
  onActive: (i: number | null) => void;
  onFail: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const markerEls = useRef<HTMLDivElement[]>([]);
  const mapRef = useRef<maplibregl.Map | null>(null);

  useEffect(() => {
    if (!box.current) return;
    let map: maplibregl.Map;
    let loaded = false;
    let failed = false;
    const fail = (): void => {
      if (!failed) {
        failed = true;
        onFail();
      }
    };
    try {
      map = new maplibregl.Map({
        container: box.current,
        style: MAP_STYLE_URL,
        // Don't hijack page scroll: zooming needs ctrl/cmd (or two fingers).
        cooperativeGestures: true,
      });
    } catch {
      fail(); // WebGL unavailable
      return;
    }
    mapRef.current = map;
    map.on("load", () => {
      loaded = true;
    });
    // An error before the style ever loads means no map can appear (offline /
    // style fetch failure) → fall back to the stylized canvas. Errors after load
    // (a missing glyph, one dropped tile) are cosmetic — keep the map.
    map.on("error", () => {
      if (!loaded) fail();
    });

    const bounds = new maplibregl.LngLatBounds();
    markerEls.current = pins.map((p, i) => {
      const el = document.createElement("div");
      el.className = "rm-pin " + (p.kind || "");
      el.innerHTML = `<span class="lbl"></span><span class="bub"></span><span class="tail"></span>`;
      (el.querySelector(".lbl") as HTMLElement).textContent = p.title;
      (el.querySelector(".bub") as HTMLElement).textContent = String(p.n);
      el.addEventListener("mouseenter", () => onActive(i));
      el.addEventListener("mouseleave", () => onActive(null));
      new maplibregl.Marker({ element: el, anchor: "bottom" }).setLngLat([p.lng!, p.lat!]).addTo(map);
      bounds.extend([p.lng!, p.lat!]);
      return el;
    });
    map.fitBounds(bounds, {
      padding: { top: 56, bottom: 36, left: 52, right: 52 },
      maxZoom: 15, // a tight cluster (or single pin) still shows its neighborhood
      duration: 0,
    });

    return () => {
      map.remove();
      mapRef.current = null;
      markerEls.current = [];
    };
    // Mount-once: a fence's pins are immutable once parsed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The hover state lives in TripMap (shared with the legend); markers are
  // imperative DOM, so sync the active class by hand.
  useEffect(() => {
    markerEls.current.forEach((el, i) => el.classList.toggle("active", active === i));
  }, [active]);

  // Clicking a legend stop recentres the map on it. Zoom is sized to the nearest
  // other stop so neighbours stay in frame; a tight cluster caps out (maxZoom) so
  // a click never dives to street level, and a lone pin gets a sensible default.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focus) return;
    const p = pins[focus.i];
    if (p?.lng == null || p?.lat == null) return;
    const here: [number, number] = [p.lng, p.lat];
    let nearest = Infinity, dLng = 0, dLat = 0;
    pins.forEach((q, j) => {
      if (j === focus.i || q.lng == null || q.lat == null) return;
      const a = Math.abs(q.lng - p.lng!), b = Math.abs(q.lat - p.lat!);
      // Correct longitude span by latitude so the "nearest" pick is geographic.
      const d = Math.hypot(a * Math.cos((p.lat! * Math.PI) / 180), b);
      if (d < nearest) { nearest = d; dLng = a; dLat = b; }
    });
    if (nearest === Infinity) {
      map.flyTo({ center: here, zoom: 12, duration: 900 });
      return;
    }
    // A box centred on the stop reaching just past its nearest neighbour → that
    // neighbour stays visible while the clicked stop sits dead centre.
    const pad = 1.4;
    const cam = map.cameraForBounds(
      [[p.lng - dLng * pad, p.lat - dLat * pad], [p.lng + dLng * pad, p.lat + dLat * pad]],
      { maxZoom: 14 },
    );
    map.flyTo({ center: here, zoom: cam ? cam.zoom : 12, duration: 900 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  return <div ref={box} className="rm-map" />;
}
