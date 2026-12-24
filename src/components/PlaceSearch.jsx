import { useEffect, useRef, useState } from "react";
import { MapPin, Search, X, BadgeCheck } from "lucide-react";
import { placeDetails, placePredictions } from "../lib/maps";
import { useLowData } from "../lib/network";
import { ErrorBox, Spinner } from "./ui";
import { userMessage } from "../lib/errors.js";
import { readRecents, saveRecent } from "../lib/offlinePlaces";

/**
 * Location autocomplete: verified CMT directory places (Chama Boma landmarks,
 * Matumbo, Lundazi) combined with Google Maps Places predictions restricted to
 * Zambia, plus recent places and a manual map-pin fallback hint.
 * Controlled: the parent owns the query text.
 */
export default function PlaceSearch({ query, onQueryChange, onSelect, placeholder = "Search Chama Boma places, Matumbo or Lundazi…", label = "Place", directory = null }) {
  const [results, setResults] = useState([]), [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const [focused, setFocused] = useState(false), [recents, setRecents] = useState(readRecents);
  const lowData = useLowData();
  const lowDataRef = useRef(lowData);
  lowDataRef.current = lowData;
  const sessionTokenRef = useRef(null), requestSeq = useRef(0), suppressRef = useRef(false);

  useEffect(() => {
    if (suppressRef.current) { suppressRef.current = false; return; }
    const q = (query || "").trim();
    if (q.length < 2) { setResults([]); setBusy(false); setErr(""); return; }
    const seq = ++requestSeq.current;
    setBusy(true);
    const timer = setTimeout(async () => {
      try {
        if (!sessionTokenRef.current && window.google?.maps?.places?.AutocompleteSessionToken) {
          sessionTokenRef.current = new window.google.maps.places.AutocompleteSessionToken();
        }
        const predictions = await placePredictions(q, sessionTokenRef.current, directory);
        if (seq !== requestSeq.current) return;
        setResults(predictions); setErr("");
        if (!predictions.length) setErr("No matching places found yet. Tap the map to drop a pin, then use “Save destination” to keep it.");
      } catch (e) {
        if (seq === requestSeq.current) { setResults([]); setErr(userMessage(e)); }
      } finally { if (seq === requestSeq.current) setBusy(false); }
    }, lowDataRef.current ? 550 : 260);
    return () => clearTimeout(timer);
  }, [query, directory]);

  const choose = async (place) => {
    let resolved = place;
    if ((resolved.lat == null || resolved.lng == null) && resolved.placeId) {
      setBusy(true); setErr("");
      try { resolved = await placeDetails(resolved.placeId); }
      catch (e) { setErr(userMessage(e)); setBusy(false); return; }
      setBusy(false);
    }
    if (resolved.lat == null || resolved.lng == null) return;
    suppressRef.current = true;
    sessionTokenRef.current = null;
    setResults([]); setErr("");
    saveRecent({ name: resolved.name, lat: resolved.lat, lng: resolved.lng });
    setRecents(readRecents());
    onQueryChange?.(resolved.name);
    onSelect({
      name: resolved.name, lat: resolved.lat, lng: resolved.lng,
      placeRef: resolved.placeRef || null, scope: resolved.scope || null,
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
      {results.map((p, i) => <button type="button" key={`${p.placeId || p.placeRef || `${p.lat}-${p.lng}`}-${i}`} className="place-suggestion" onMouseDown={(e) => { e.preventDefault(); choose(p); }}>
        {p.verified ? <BadgeCheck size={15} className="verified-icon" /> : <MapPin size={14} />}
        <span><b>{p.name}</b>{p.detail && p.detail !== p.name && <small>{p.detail}</small>}</span>
        {p.scope === "inter_town" && <span className="badge info">Inter-town</span>}
      </button>)}
    </div>}
  </div>;
}
