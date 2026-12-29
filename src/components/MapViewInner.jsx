import { useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useOnline } from "../lib/network";
import {
  MAP_MODES, MAP_MODE_STORAGE_KEY, ROAD_STYLE_URL, SATELLITE_LAYER_ID, SATELLITE_SOURCE_ID,
  applyModePlan, normalizeMapMode, satelliteMapLibreObjects, satelliteProvider,
} from "../lib/mapStyles";

// The road map is OpenFreeMap serving the OpenMapTiles vector style built from
// OpenStreetMap data (© OpenStreetMap contributors), unchanged from before.
// That credit is rendered by MapLibre's own attribution control together with
// the imagery credit of whichever satellite provider is configured.
const provider = satelliteProvider();
const SATELLITE = satelliteMapLibreObjects(provider);

// Distinct, brand-consistent marker colours so pickup, destination, the driver
// and plain places are never confused on a busy map.
const MARKER_STYLES = {
  pickup: { colour: "#102D46", label: "P" },
  destination: { colour: "#F47A20", label: "D" },
  driver: { colour: "#0E8A5F", label: "D" },
  place: { colour: "#4A5A6A", label: "•" },
  landmark: { colour: "#1769AA", label: "L" },
  editing: { colour: "#B26A00", label: "✎" },
};

const markerStyleFor = (marker, index) => {
  const key = marker?.kind || (index === 0 ? "pickup" : "destination");
  return MARKER_STYLES[key] || MARKER_STYLES.place;
};

function makeMarkerElement(style, marker) {
  const el = document.createElement("div");
  el.className = `cmt-map-marker cmt-marker-${marker.kind || "place"}${marker.stale ? " is-stale" : ""}`;
  el.style.background = marker.stale ? "#8A97A6" : (marker.colour || style.colour);
  el.textContent = marker.stale ? "•" : style.label;
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", marker.label || `${marker.kind || "place"} marker`);
  if (marker.label) el.title = marker.label;
  if (marker.draggable) {
    el.classList.add("is-draggable");
    el.title = marker.label ? `${marker.label} — drag to adjust` : "Drag to adjust";
  }
  return el;
}

const validPoint = (p) => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng));

/**
 * Interactive MapLibre GL map on OpenFreeMap vector tiles (OpenStreetMap data),
 * with three view modes:
 *
 *   Map        — road map with names, buildings and landmarks (the existing view)
 *   Satellite  — real satellite/aerial imagery tiles
 *   Hybrid     — the same imagery with OSM road names and settlement labels
 *
 * Also renders keyed pickup / destination / driver / place markers, one or more
 * real road-route lines, smooth driver-marker movement, draggable markers for
 * map-pin confirmation, zoom / locate controls and automatic route fitting.
 */
export default function MapView({
  center, markers = [], route = null, routes = null, onMapClick, onMarkerDrag,
  height = 340, mode: controlledMode = null, onModeChange, showModeSwitch = true,
  fitKey = "", autoFit = true,
}) {
  const element = useRef(null), mapRef = useRef(null);
  const mapReadyRef = useRef(false);
  const hiddenByModeRef = useRef(new Set());
  const markerRefs = useRef(new Map());
  const animationRef = useRef(new Map());
  const clickRef = useRef(onMapClick), dragRef = useRef(onMarkerDrag);
  const markersRef = useRef(markers), routeRef = useRef(route), routesRef = useRef(routes);
  const modeRef = useRef(normalizeMapMode(controlledMode));
  const [error, setError] = useState("");
  const [mapReady, setMapReady] = useState(false);
  const [internalMode, setInternalMode] = useState(() => {
    if (controlledMode) return normalizeMapMode(controlledMode);
    try { return normalizeMapMode(window.localStorage.getItem(MAP_MODE_STORAGE_KEY)); } catch { return "road"; }
  });
  const mode = normalizeMapMode(controlledMode || internalMode);
  // The render-time value is what the style-load handler applies, so a stored
  // satellite preference is honoured on first paint.
  modeRef.current = mode;
  const online = useOnline();

  useEffect(() => {
    clickRef.current = onMapClick;
    dragRef.current = onMarkerDrag;
    markersRef.current = markers;
    routeRef.current = route;
    routesRef.current = routes;
  }, [markers, route, routes, onMapClick, onMarkerDrag]);

  useEffect(() => {
    modeRef.current = mode;
    const map = mapRef.current;
    if (!map || !mapReady) return;
    applyMapMode(map, mode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, mapReady]);

  const setMode = (next) => {
    const value = normalizeMapMode(next);
    if (!controlledMode) setInternalMode(value);
    try { window.localStorage.setItem(MAP_MODE_STORAGE_KEY, value); } catch { /* private mode */ }
    onModeChange?.(value);
  };

  /** Switch which layers of the loaded style are visible. */
  function applyMapMode(map, nextMode) {
    try {
      const styleLayers = map.getStyle()?.layers || [];
      const plan = applyModePlan(nextMode, styleLayers);
      // Restore only the layers this control hid — layers the style itself
      // keeps hidden (for zoom levels, say) must stay hidden.
      for (const id of hiddenByModeRef.current) {
        if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", "visible");
      }
      hiddenByModeRef.current.clear();
      for (const id of plan.hiddenLayerIds) {
        if (map.getLayer(id)) {
          map.setLayoutProperty(id, "visibility", "none");
          hiddenByModeRef.current.add(id);
        }
      }
      if (map.getLayer(SATELLITE_LAYER_ID)) {
        map.setLayoutProperty(SATELLITE_LAYER_ID, "visibility", plan.satelliteVisible ? "visible" : "none");
      }
      // Keep the app's own route lines above the imagery in every mode.
      for (const layer of styleLayers) {
        if (layer.id.startsWith("cmt-route") && map.getLayer(layer.id)) {
          map.setLayoutProperty(layer.id, "visibility", "visible");
        }
      }
    } catch { /* a style reload in flight: the load handler re-applies the mode */ }
  }

  // The map is created once and survives mode/overlay changes.
  useEffect(() => {
    if (!center?.lat || !element.current) return undefined;
    let cancelled = false;
    let map = null;
    setError("");
    setMapReady(false);
    try {
      map = new maplibregl.Map({
        container: element.current,
        style: ROAD_STYLE_URL,
        center: [Number(center.lng), Number(center.lat)],
        zoom: 13.5,
        attributionControl: true,
        antialias: true,
        maxZoom: 19,
        minZoom: 3,
      });
    } catch {
      setError("The map could not load. You can still search for a place or tap the map to set the location.");
      return undefined;
    }
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), "top-right");
    map.addControl(new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: false }), "top-right");
    map.on("click", (e) => clickRef.current?.({ lat: e.lngLat.lat, lng: e.lngLat.lng }));
    map.on("load", () => {
      if (cancelled) return;
      // Satellite raster sits underneath the vector style, above its background.
      const firstVector = (map.getStyle()?.layers || []).find((l) => l.type !== "background");
      if (!map.getSource(SATELLITE_SOURCE_ID)) map.addSource(SATELLITE_SOURCE_ID, SATELLITE.source);
      if (!map.getLayer(SATELLITE_LAYER_ID)) {
        if (firstVector) map.addLayer(SATELLITE.layer, firstVector.id);
        else map.addLayer(SATELLITE.layer);
      }
      mapReadyRef.current = true;
      setMapReady(true);
      applyMapMode(map, modeRef.current);
      drawOverlays(map);
    });
    map.on("error", (e) => {
      // Tile hiccups are normal on rural connections; only a broken style is
      // worth telling the passenger about.
      const status = Number(e?.error?.status);
      if (cancelled || status === 404 || status === 429) return;
      if (e?.error?.message) setError("The map is having trouble loading right now. You can still search for a place or tap the map to set the location.");
    });
    const resize = () => map.resize();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    observer?.observe(element.current);
    return () => {
      cancelled = true;
      observer?.disconnect();
      animationRef.current.forEach((frame) => cancelAnimationFrame(frame));
      animationRef.current.clear();
      markerRefs.current.forEach((marker) => marker?.remove());
      markerRefs.current.clear();
      mapReadyRef.current = false;
      if (map) { map.remove(); map = null; }
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Animate a marker from its current position to a new GPS point. */
  function moveMarker(marker, key, target, animate) {
    const current = marker.getLngLat();
    const from = { lat: current.lat, lng: current.lng };
    const previous = animationRef.current.get(key);
    if (previous) cancelAnimationFrame(previous);
    if (!animate || (Math.abs(from.lat - target.lat) < 1e-7 && Math.abs(from.lng - target.lng) < 1e-7)) {
      marker.setLngLat([target.lng, target.lat]);
      return;
    }
    const startedAt = performance.now();
    const duration = 900;
    const step = (now) => {
      const t = Math.min(1, (now - startedAt) / duration);
      const eased = t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2;
      marker.setLngLat([from.lng + (target.lng - from.lng) * eased, from.lat + (target.lat - from.lat) * eased]);
      if (t < 1) animationRef.current.set(key, requestAnimationFrame(step));
      else animationRef.current.delete(key);
    };
    animationRef.current.set(key, requestAnimationFrame(step));
  }

  /** Create/update/remove markers and route lines without rebuilding the map. */
  function drawOverlays(map) {
    if (!map || !mapReadyRef.current) return;
    const seen = new Set();
    (markersRef.current || []).forEach((m, index) => {
      if (!validPoint(m)) return;
      const key = `${m.kind || "pin"}:${m.id ?? index}`;
      seen.add(key);
      const target = { lat: Number(m.lat), lng: Number(m.lng) };
      const existing = markerRefs.current.get(key);
      if (existing) {
        moveMarker(existing.marker, key, target, m.kind === "driver");
        if (existing.el) {
          existing.el.classList.toggle("is-stale", Boolean(m.stale));
          if (m.stale && existing.el.style.background !== "rgb(138, 151, 166)") existing.el.style.background = "#8A97A6";
          if (!m.stale) existing.el.style.background = m.colour || markerStyleFor(m, index).colour;
          if (m.label) { existing.el.title = m.label; existing.el.setAttribute("aria-label", m.label); }
        }
        return;
      }
      const el = makeMarkerElement(markerStyleFor(m, index), m);
      const marker = new maplibregl.Marker({ element: el, anchor: "bottom", draggable: Boolean(m.draggable) })
        .setLngLat([target.lng, target.lat])
        .addTo(map);
      if (m.draggable) {
        marker.on("dragend", () => {
          const lngLat = marker.getLngLat();
          dragRef.current?.({ lat: lngLat.lat, lng: lngLat.lng, id: m.id ?? null, kind: m.kind || "place" });
        });
      }
      markerRefs.current.set(key, { marker, el });
    });
    for (const [key, entry] of markerRefs.current) {
      if (seen.has(key)) continue;
      entry.marker.remove();
      markerRefs.current.delete(key);
      const frame = animationRef.current.get(key);
      if (frame) cancelAnimationFrame(frame);
      animationRef.current.delete(key);
    }
    drawRoutes(map);
  }

  function drawRoutes(map) {
    const lines = [];
    if (Array.isArray(routes) && routes.length) lines.push(...routes);
    else if (Array.isArray(route) && route.length > 1) lines.push({ points: route });
    lines.slice(0, 3).forEach((line, index) => {
      const id = `cmt-route-${index}`;
      const sourceId = `${id}-source`;
      const data = Array.isArray(line.points) && line.points.length > 1
        ? {
          type: "FeatureCollection",
          features: [{
            type: "Feature",
            properties: {},
            geometry: { type: "LineString", coordinates: line.points.filter(validPoint).map((p) => [Number(p.lng), Number(p.lat)]) },
          }],
        }
        : { type: "FeatureCollection", features: [] };
      if (!map.getSource(sourceId)) map.addSource(sourceId, { type: "geojson", data });
      else map.getSource(sourceId).setData(data);
      if (!map.getLayer(id)) {
        map.addLayer({
          id,
          type: "line",
          source: sourceId,
          paint: {
            "line-color": line.colour || "#F47A20",
            "line-width": line.width || 5,
            "line-opacity": line.opacity ?? 0.95,
          },
          layout: { "line-cap": "round", "line-join": "round" },
        });
      }
      map.setLayoutProperty(id, "visibility", "visible");
    });
    // Clear any line layers beyond the current set.
    for (let index = lines.length; index < 3; index += 1) {
      const sourceId = `cmt-route-${index}-source`;
      if (map.getSource(sourceId)) map.getSource(sourceId).setData({ type: "FeatureCollection", features: [] });
    }
  }

  // Overlay changes redraw without recreating the map. Driver coordinates move
  // often, so their updates are applied with animation rather than a rebuild.
  const markerSignature = useMemo(() => JSON.stringify((markers || []).map((m) => [m.kind, m.id, m.lat, m.lng, m.stale, m.label])), [markers]);
  const routesSignature = useMemo(() => JSON.stringify(routes || route || []), [routes, route]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    drawOverlays(map);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markerSignature, routesSignature, mapReady]);

  // Centre changes pan without fighting route fitting.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (center?.lat != null && center?.lng != null) map.easeTo({ center: [center.lng, center.lat], duration: 500 });
  }, [center?.lat, center?.lng, mapReady]);

  // Fit the real route and its pins to the screen. Driver movement does not
  // re-fit, so the map never jumps while a driver is being tracked.
  const fitSignature = useMemo(() => {
    const routePoints = (Array.isArray(routes) && routes.length ? routes.flatMap((r) => r.points || []) : (route || []));
    const pins = (markers || []).filter((m) => m.kind !== "driver").filter(validPoint).map((m) => [m.lat, m.lng]);
    const ends = routePoints.filter(validPoint);
    return `${fitKey}|${JSON.stringify([ends[0] && [ends[0].lat, ends[0].lng], ends[ends.length - 1] && [ends[ends.length - 1].lat, ends[ends.length - 1].lng], pins])}`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, routesSignature, markerSignature]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !autoFit) return;
    const valid = [
      ...(Array.isArray(routes) && routes.length ? routes.flatMap((r) => r.points || []) : (route || [])),
      ...(markers || []).filter((m) => m.kind !== "driver"),
    ].filter(validPoint);
    if (valid.length >= 2) {
      const bounds = valid.reduce((b, p) => b.extend([Number(p.lng), Number(p.lat)]), new maplibregl.LngLatBounds());
      map.fitBounds(bounds, { padding: 70, maxZoom: 15.5, duration: 700 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitSignature, mapReady, autoFit]);

  return <div className="map-shell">
    <div ref={element} style={{ height, width: "100%", borderRadius: 12, overflow: "hidden", zIndex: 0 }} data-testid="map" aria-label="CMT map" />
    {showModeSwitch && <div className="map-mode-switch" role="group" aria-label="Map type">
      {MAP_MODES.map((option) => <button
        key={option.id}
        type="button"
        className={mode === option.id ? "active" : ""}
        aria-pressed={mode === option.id}
        title={option.hint}
        onClick={() => setMode(option.id)}
      >{option.label}</button>)}
    </div>}
    {!online && <p className="map-note muted">Saved places and route lines are shown. Map imagery may be unavailable right now.</p>}
    {error && <p className="alert error">{error}</p>}
  </div>;
}
