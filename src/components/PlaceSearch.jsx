import { useEffect, useRef, useState } from "react";
import { MapPin, Search, X, BadgeCheck } from "lucide-react";
import { placePredictions } from "../lib/maps";
import { useLowData } from "../lib/network";
import { ErrorBox, Spinner } from "./ui";
import { userMessage } from "../lib/errors.js";
import { readRecents, saveRecent } from "../lib/offlinePlaces";

/**
 * Location autocomplete: verified CMT directory places (Chama Boma landmarks,
 * Matumbo, Lundazi) combined with OpenStreetMap place search restricted to
 * Zambia, plus recent places and a manual map-pin fallback hint. Every
 * suggestion carries its coordinates, so selecting a place sets it on the map
 * without any manual coordinate entry. Controlled: the parent owns the query
 * text.
 */
export default function PlaceSearch({ query, onQueryChange, onSelect, placeholder = "Search Chama Boma places, Matumbo or Lundazi…", label = "Place", directory = null }) {
  const [results, setResults] = useState([]), [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const [focused, setFocused] = useState(false), [recents, setRecents] = useState(readRecents);
  const lowData = useLowData();
  const lowDataRef = useRef(lowData);
  lowDataRef.current = lowData;
  const requestSeq = useRef(0), suppressRef = useRef(false);

  useEffect(() => {
    if (suppressRef.current) { suppressRef.current = false; return; }
    const q = (query || "").trim();
    if (q.length < 2) { setResults([]); setBusy(false); setErr(""); return; }
    const seq = ++requestSeq.current;
    setBusy(true);
    const timer = setTimeout(async () => {
      try {
        const predictions = await placePredictions(q, directory);
        if (seq !== requestSeq.current) return;
        setResults(predictions); setErr("");
        if (!predictions.length) setErr("No matching places found yet. Tap the map to drop a pin, then use “Save destination” to keep it.");
      } catch (e) {
        if (seq === requestSeq.current) { setResults([]); setErr(userMessage(e)); }
      } finally { if (seq === requestSeq.current) setBusy(false); }
    }, lowDataRef.current ? 550 : 260);
    return () => clearTimeout(timer);
  }, [query, directory]);

  const choose = (place) => {
    if (place.lat == null || place.lng == null) return;
    suppressRef.current = true;
    setResults([]); setErr("");
    saveRecent({ name: place.name, lat: place.lat, lng: place.lng });
    setRecents(readRecents());
    onQueryChange?.(place.name);
    onSelect({
      name: place.name, lat: place.lat, lng: place.lng,
      placeRef: place.placeRef || null, scope: place.scope || null,
    });
  };

  const showRecents = focused && !(query || "").trim() && recents.length > 0;
  return <div className="place-search">
    <label className="place-field">{label}
      <span className="search-input-wrap">
        <Search size={15} aria-hidden="true" />
        <input value={query || ""} placeholder={placeholder} aria-label={`${label} — search places in Chama Boma, Matumbo or Lundazi`}
          onChange={(e) => onQueryChange?.(e.target.value)}
          onFocus={() => setFocused(true)} onBlur={() => setTimeout(() => setFocused(false), 180)} />
        {busy ? <Spinner /> : (query || "").trim() && <button type="button" className="icon-btn sm" aria-label="Clear search" onMouseDown={(e) => e.preventDefault()} onClick={() => { onQueryChange?.(""); setResults([]); setErr(""); }}><X size={14} /></button>}
      </span>
    </label>
    <ErrorBox msg={err} />
    {showRecents && <div className="place-results" role="listbox" aria-label="Recent places"><span className="muted">Recent places</span>{recents.map((p, i) => <button type="button" key={`${p.lat}-${p.lng}-${i}`} className="chip" onMouseDown={(e) => { e.preventDefault(); choose(p); }}><MapPin size={13} /> {p.name}</button>)}</div>}
    {results.length > 0 && <div className="place-results" role="listbox" aria-label="Place suggestions">
      {results.map((p, i) => <button type="button" key={`${p.placeRef || `${p.lat}-${p.lng}`}-${i}`} className="place-suggestion" onMouseDown={(e) => { e.preventDefault(); choose(p); }}>
        {p.verified ? <BadgeCheck size={15} className="verified-icon" /> : <MapPin size={14} />}
        <span><b>{p.name}</b>{p.detail && p.detail !== p.name && <small>{p.detail}</small>}</span>
        {p.scope === "inter_town" && <span className="badge info">Inter-town</span>}
        {p.scope === "district" && <span className="badge info">District</span>}
      </button>)}
    </div>}
  </div>;
}
