import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { GOOGLE_MAPS_KEY } from "../lib/env.js";
import { loadGoogleMaps } from "../lib/maps";
import { isLowData, useOnline, watchDataSaver } from "../lib/network";

// Google Maps when configured; OpenStreetMap/Leaflet otherwise. Data-saver mode
// pauses tile downloads. While service is down the Leaflet view keeps location
// selection, markers and route lines, and previously viewed tiles are served
// from the device cache by the app cache worker.
export default function MapView({ center, markers = [], route = null, onMapClick, height = 340 }) {
  const element = useRef(null), mapRef = useRef(null), layerRef = useRef(null), googleOverlays = useRef([]);
  const clickRef = useRef(onMapClick), centerRef = useRef(center), markersRef = useRef(markers), routeRef = useRef(route);
  const [error, setError] = useState(""), [mapReady, setMapReady] = useState(false), [lowData, setLowData] = useState(isLowData);
  const online = useOnline();
  // Only data-saver pauses tiles outright; an unavailable connection falls
  // back to Leaflet, whose previously viewed tiles come from the device cache.
  const tilesPaused = lowData;

  useEffect(() => {
    centerRef.current = center;
    markersRef.current = markers;
    routeRef.current = route;
    clickRef.current = onMapClick;
  }, [center, markers, route, onMapClick]);
  useEffect(() => watchDataSaver(() => setLowData(isLowData())), []);

  const markerKey = JSON.stringify(markers), routeKey = JSON.stringify(route);
  const draw = () => {
    const current = mapRef.current;
    if (!current) return;
    const currentMarkers = markersRef.current || [], currentRoute = routeRef.current;
    if (current.type === "leaflet") {
      if (!layerRef.current) layerRef.current = L.layerGroup().addTo(current.map);
      const group = layerRef.current;
      group.clearLayers();
      currentMarkers.forEach((m) => L.marker([m.lat, m.lng]).addTo(group).bindPopup(m.label || ""));
      if (currentRoute?.length > 1) L.polyline(currentRoute.map((p) => [p.lat, p.lng]), { color: "#F47A20", weight: 4 }).addTo(group);
    } else {
      googleOverlays.current.forEach((overlay) => overlay.setMap(null));
      googleOverlays.current = [];
      currentMarkers.forEach((m) => googleOverlays.current.push(new current.maps.Marker({ position: m, map: current.map, title: m.label })));
      if (currentRoute?.length > 1) googleOverlays.current.push(new current.maps.Polyline({ path: currentRoute, map: current.map, strokeColor: "#F47A20", strokeWeight: 4 }));
    }
  };

  useEffect(() => {
    if (!centerRef.current || !element.current) return;
    let cancelled = false, leafletMap = null;
    setError("");
    setMapReady(false);
    const initialCenter = centerRef.current;
    if (GOOGLE_MAPS_KEY && online && !tilesPaused) {
      loadGoogleMaps().then((maps) => {
        if (cancelled || !element.current) return;
        const map = new maps.Map(element.current, { center: initialCenter, zoom: 14, mapTypeControl: false, streetViewControl: false, fullscreenControl: false });
        mapRef.current = { type: "google", map, maps };
        map.addListener("click", (e) => clickRef.current?.({ lat: e.latLng.lat(), lng: e.latLng.lng() }));
        setMapReady(true);
        draw();
      }).catch(() => { if (!cancelled) setError("The map could not load. You can still search for a place or tap the map to set the location."); });
    } else {
      leafletMap = L.map(element.current, { preferCanvas: true }).setView([initialCenter.lat, initialCenter.lng], 14);
      if (!tilesPaused) {
        // crossOrigin lets the app cache worker keep viewed tiles on the
        // device (public imagery only), so this area stays mapped offline.
        L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          attribution: "© OpenStreetMap contributors",
          crossOrigin: true,
          updateWhenIdle: true,
          keepBuffer: 2,
          maxZoom: 19,
        }).addTo(leafletMap);
      }
      mapRef.current = { type: "leaflet", map: leafletMap };
      layerRef.current = L.layerGroup().addTo(leafletMap);
      leafletMap.on("click", (e) => clickRef.current?.({ lat: e.latlng.lat, lng: e.latlng.lng }));
      setMapReady(true);
      draw();
    }
    return () => {
      cancelled = true;
      if (leafletMap) leafletMap.remove();
      mapRef.current = null;
      layerRef.current = null;
      googleOverlays.current = [];
    };
    // Center and overlay changes are handled by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lowData, online]);

  useEffect(() => {
    if (!mapReady || !center || !mapRef.current) return;
    const current = mapRef.current;
    if (current.type === "leaflet") current.map.setView([center.lat, center.lng], current.map.getZoom(), { animate: false });
    else current.map.panTo(center);
  }, [center?.lat, center?.lng, mapReady]);

  useEffect(() => { draw(); }, [markerKey, routeKey, mapReady]);

  return <div className="map-shell"><div key={tilesPaused ? "paused" : "standard"} ref={element} style={{ height, width: "100%", borderRadius: 12, overflow: "hidden", zIndex: 0 }} data-testid="map" />{(tilesPaused || !online) && <p className="map-note muted">{tilesPaused ? "Low-data mode: map tiles are paused. Tap the map to set a location." : "Saved places and route lines are shown. Map imagery may be unavailable right now."}</p>}{error && <p className="alert error">{error}</p>}</div>;
}
