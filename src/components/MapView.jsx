import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { GOOGLE_MAPS_KEY } from "../lib/firebase";
import { loadGoogleMaps } from "../lib/maps";

// Google Maps when configured; OpenStreetMap/Leaflet otherwise. No map key is required for the pilot fallback.
export default function MapView({ center, markers = [], route = null, onMapClick, height = 340 }) {
  const element = useRef(null), mapRef = useRef(null), layerRef = useRef(null), googleOverlays = useRef([]);
  const clickRef = useRef(onMapClick); const [error, setError] = useState("");
  useEffect(() => { clickRef.current = onMapClick; }, [onMapClick]);
  const markerKey = JSON.stringify(markers), routeKey = JSON.stringify(route);
  const draw = () => {
    const current = mapRef.current; if (!current) return;
    if (current.type === "leaflet") {
      if (layerRef.current) layerRef.current.clearLayers();
      const group = L.layerGroup().addTo(current.map); layerRef.current = group;
      markers.forEach((m) => L.marker([m.lat, m.lng]).addTo(group).bindPopup(m.label || ""));
      if (route?.length > 1) L.polyline(route.map((p) => [p.lat, p.lng]), { color: "#F47A20", weight: 4 }).addTo(group);
    } else {
      googleOverlays.current.forEach((overlay) => overlay.setMap(null)); googleOverlays.current = [];
      markers.forEach((m) => googleOverlays.current.push(new current.maps.Marker({ position: m, map: current.map, title: m.label })));
      if (route?.length > 1) googleOverlays.current.push(new current.maps.Polyline({ path: route, map: current.map, strokeColor: "#F47A20", strokeWeight: 4 }));
    }
  };
  useEffect(() => {
    if (!center || !element.current) return;
    let cancelled = false, leafletMap = null;
    setError("");
    if (GOOGLE_MAPS_KEY) {
      loadGoogleMaps().then((maps) => {
        if (cancelled || !element.current) return;
        const map = new maps.Map(element.current, { center, zoom: 14, mapTypeControl: false, streetViewControl: false });
        mapRef.current = { type: "google", map, maps };
        map.addListener("click", (e) => clickRef.current?.({ lat: e.latLng.lat(), lng: e.latLng.lng() }));
        draw();
      }).catch(() => { if (!cancelled) setError("Google Maps could not load. Check the API key and authorized domains."); });
    } else {
      leafletMap = L.map(element.current).setView([center.lat, center.lng], 14);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "© OpenStreetMap contributors" }).addTo(leafletMap);
      mapRef.current = { type: "leaflet", map: leafletMap };
      layerRef.current = L.layerGroup().addTo(leafletMap);
      leafletMap.on("click", (e) => clickRef.current?.({ lat: e.latlng.lat, lng: e.latlng.lng }));
      draw();
    }
    return () => { cancelled = true; if (leafletMap) leafletMap.remove(); mapRef.current = null; layerRef.current = null; googleOverlays.current = []; };
    // The map is recreated only when its center changes; overlays have their own effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [center?.lat, center?.lng]);
  useEffect(() => { draw(); }, [markerKey, routeKey]);
  return <div className="map-shell"><div ref={element} style={{ height, width: "100%", borderRadius: 12, overflow: "hidden", zIndex: 0 }} data-testid="map" />{error && <p className="alert error">{error}</p>}</div>;
}
