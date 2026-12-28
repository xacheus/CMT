import { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { isOnline, useOnline, watchDataSaver } from "../lib/network";

// OpenFreeMap serves the OpenMapTiles vector style built from OpenStreetMap
// data. The map data and required attribution are: © OpenStreetMap contributors.
// The attribution control renders this credit on the map itself.
const OPENFREEMAP_STYLE = "https://tiles.openfreemap.org/styles/liberty";

// Distinct, brand-consistent marker colours so pickup, destination and the
// driver are never confused on a busy map.
const MARKER_STYLES = {
  pickup: { colour: "#102D46", label: "P" },
  destination: { colour: "#F47A20", label: "D" },
  driver: { colour: "#0E8A5F", label: "»" },
  place: { colour: "#4A5A6A", label: "•" },
};

function markerStyleFor(marker, index) {
  const key = marker.kind || (index === 0 ? "pickup" : "destination");
  return MARKER_STYLES[key] || MARKER_STYLES.place;
}

function makeMarkerElement(style) {
  const el = document.createElement("div");
  el.className = "cmt-map-marker";
  el.style.background = style.colour;
  el.textContent = style.label;
  return el;
}

/**
 * Interactive MapLibre GL map on OpenFreeMap vector tiles (OpenStreetMap data).
 *
 * Renders real vector tiles with road and place labels, pickup / destination /
 * driver markers, the calculated road-route line, zoom and locate-me controls,
 * smooth pan/zoom and a route-fit-to-screen action. Tiles are always loaded
 * (low-data mode optimises loading rather than pausing the map), and map clicks
 * set a location pin for manual selection.
 */
export default function MapView({ center, markers = [], route = null, onMapClick, height = 340 }) {
  const element = useRef(null), mapRef = useRef(null);
  const routeSourceRef = useRef(null);
  const markerRefs = useRef([]);
  const clickRef = useRef(onMapClick), centerRef = useRef(center);
  const markersRef = useRef(markers), routeRef = useRef(route);
  const [error, setError] = useState(""), [mapReady, setMapReady] = useState(false);
  const online = useOnline();

  useEffect(() => {
    centerRef.current = center;
    markersRef.current = markers;
    routeRef.current = route;
    clickRef.current = onMapClick;
  }, [center, markers, route, onMapClick]);

  // The map is created once and survives overlay/centre changes; only the
  // overlays and view are updated by the effects below.
  useEffect(() => {
    if (!centerRef.current || !element.current) return undefined;
    let cancelled = false;
    let map = null;
    setError("");
    setMapReady(false);
    try {
      map = new maplibregl.Map({
        container: element.current,
        style: OPENFREEMAP_STYLE,
        center: [centerRef.current.lng, centerRef.current.lat],
        zoom: 14,
        attributionControl: true,
        antialias: true,
        // Vector tiles stay crisp at any zoom and load only the visible
        // viewport, which keeps mobile data use low without pausing the map.
        maxZoom: 19,
        minZoom: 3,
      });
    } catch (e) {
      setError("The map could not load. You can still search for a place or tap the map to set the location.");
      return undefined;
    }
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), "top-right");
    map.addControl(new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: false }), "top-right");
    map.on("click", (e) => clickRef.current?.({ lat: e.lngLat.lat, lng: e.lngLat.lng }));
    map.on("load", () => {
      if (cancelled) return;
      // Route line source, created once the style is ready.
      map.addSource("cmt-route", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      routeSourceRef.current = "cmt-route";
      map.addLayer({
        id: "cmt-route-line",
        type: "line",
        source: "cmt-route",
        paint: { "line-color": "#F47A20", "line-width": 5, "line-opacity": 0.95 },
        layout: { "line-cap": "round", "line-join": "round" },
      });
      setMapReady(true);
      draw();
    });
    map.on("error", (e) => {
      // A tile or style load error is surfaced as a CMT message; the map
      // shell remains interactive so a pin can still be set.
      if (e?.error?.message && !cancelled) setError("The map is having trouble loading right now. You can still search for a place or tap the map to set the location.");
    });
    // Keep the map sized to its container (responsive layouts resize it).
    const resize = () => map.resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element.current);
    return () => {
      cancelled = true;
      observer.disconnect();
      markerRefs.current.forEach((m) => m?.remove());
      markerRefs.current = [];
      if (map) { map.remove(); map = null; }
      mapRef.current = null;
      routeSourceRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  const draw = () => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    // Markers.
    markerRefs.current.forEach((m) => m?.remove());
    markerRefs.current = [];
    (markersRef.current || []).forEach((m, index) => {
      if (!Number.isFinite(Number(m.lat)) || !Number.isFinite(Number(m.lng))) return;
      const el = makeMarkerElement(markerStyleFor(m, index));
      const marker = new maplibregl.Marker({ element: el, anchor: "center" })
        .setLngLat([Number(m.lng), Number(m.lat)])
        .addTo(map);
      if (m.label) el.title = m.label;
      markerRefs.current.push(marker);
    });
    // Route line.
    const currentRoute = routeRef.current;
    if (map.getSource("cmt-route") && currentRoute && currentRoute.length > 1) {
      map.getSource("cmt-route").setData({
        type: "FeatureCollection",
        features: [{
          type: "Feature",
          properties: {},
          geometry: { type: "LineString", coordinates: currentRoute.map((p) => [Number(p.lng), Number(p.lat)]) },
        }],
      });
    } else if (map.getSource("cmt-route")) {
      map.getSource("cmt-route").setData({ type: "FeatureCollection", features: [] });
    }
  };

  // Overlay changes (markers / route) redraw without recreating the map.
  const markerKey = JSON.stringify(markers), routeKey = JSON.stringify(route);
  useEffect(() => { draw(); }, [markerKey, routeKey, mapReady]);

  // Centre and fit-route effects.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (center?.lat != null && center?.lng != null) {
      map.panTo([center.lng, center.lat], { animate: false });
    }
  }, [center?.lat, center?.lng, mapReady]);

  // Fit the route (and its markers) to the screen when it changes.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const points = [...(route || []), ...(markers || [])];
    const valid = points.filter((p) => Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)));
    if (valid.length >= 2) {
      const bounds = valid.reduce((b, p) => b.extend([Number(p.lng), Number(p.lat)]), new maplibregl.LngLatBounds());
      map.fitBounds(bounds, { padding: 90, maxZoom: 16, duration: 600 });
    }
  }, [routeKey, markerKey, mapReady]);

  // Low-data mode never pauses tiles; it only avoids extra requests the page
  // controls separately. Re-evaluate so a manual data-saver change keeps the
  // map responsive without a remount.
  useEffect(() => watchDataSaver(() => { /* tiles stay loaded; nothing to pause */ }), []);

  return <div className="map-shell">
    <div ref={element} style={{ height, width: "100%", borderRadius: 12, overflow: "hidden", zIndex: 0 }} data-testid="map" />
    {!online && <p className="map-note muted">Saved places and route lines are shown. Map imagery may be unavailable right now.</p>}
    {error && <p className="alert error">{error}</p>}
  </div>;
}
