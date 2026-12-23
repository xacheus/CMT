import { useState } from "react";
import { Search } from "lucide-react";
import { searchPlaces } from "../lib/maps";
import { ErrorBox, Spinner } from "./ui";

export default function PlaceSearch({ query, onSelect }) {
  const [results, setResults] = useState([]), [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const search = async () => { setBusy(true); setErr(""); try { setResults(await searchPlaces(query)); } catch (e) { setErr(e.message); setResults([]); } finally { setBusy(false); } };
  return <div className="place-search"><button type="button" className="btn ghost sm" onClick={search} disabled={busy}>{busy ? <Spinner /> : <Search size={14} />} Search places</button><ErrorBox msg={err} />{results.length > 0 && <div className="place-results">{results.map((p, i) => <button type="button" key={`${p.lat}-${p.lng}-${i}`} className="chip" onClick={() => { onSelect(p); setResults([]); }}>{p.name}</button>)}</div>}</div>;
}
