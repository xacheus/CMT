import { Link } from "react-router-dom";
import { MapPin, ShieldCheck, Wallet, Bell, ArrowRight } from "lucide-react";
import { CATEGORIES } from "../lib/constants.js";
import { CategoryIcon, ErrorBox } from "../components/ui";
import { useAsyncData } from "../lib/firestoreData";
import { imageWidth, optimized } from "../lib/media.js";
import { readStoredCache, writeStoredCache } from "../lib/cache";
import { useLowData } from "../lib/network";
import { useEffect, useState } from "react";

const PROMOTIONS_KEY = "cmt:promotions:v1";

export default function Landing() {
  // Promotions are public marketing data: render the last fetched copy
  // instantly from local storage and skip the network entirely while it is
  // still fresh. Firebase/Firestore is loaded only when a refresh is needed.
  const [cached] = useState(() => readStoredCache(PROMOTIONS_KEY));
  const lowData = useLowData();
  // Promotions are marketing content, not part of the critical path. The
  // stored copy renders immediately; the refresh waits until the browser is
  // idle so it never competes with the interface (or a booking) for a slow
  // connection. In data-saver mode a stored copy is used as-is.
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    if ("requestIdleCallback" in window) {
      const handle = window.requestIdleCallback(() => setIdle(true), { timeout: 3500 });
      return () => window.cancelIdleCallback?.(handle);
    }
    const timer = setTimeout(() => setIdle(true), 2000);
    return () => clearTimeout(timer);
  }, []);
  const promotionsRequest = useAsyncData(async () => {
    const stored = readStoredCache(PROMOTIONS_KEY);
    if (stored?.fresh) return stored.value;
    if (!idle || (lowData && stored)) return stored?.value || [];
    const { collection, db, getDocs, limit, query, where } = await import("../lib/firestore.js");
    const snap = await getDocs(query(collection(db, "promotions"), where("active", "==", true), limit(6)));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }, [idle]);
  useEffect(() => {
    if (promotionsRequest.data) writeStoredCache(PROMOTIONS_KEY, promotionsRequest.data, 30 * 60 * 1000);
  }, [promotionsRequest.data]);
  const promotions = promotionsRequest.data || cached?.value || [];
  const showLoading = promotionsRequest.loading && !cached && idle;
  const showError = cached ? "" : promotionsRequest.error;
  return <>
    <section className="hero">
      <div className="hero-inner">
        <img src="/cmt-wordmark-light.svg" decoding="async" fetchPriority="high" width={720} height={232} alt="CMT — Chama Mobility Transport" className="hero-logo" />
        <h1>Every Ride. <span>One Platform.</span></h1>
        <p>Cars &amp; taxis, motorbikes, bicycles and parcel delivery across Chama, Zambia — booked in minutes, tracked live, paid your way.</p>
        <div className="hero-cta"><Link className="btn primary lg" to="/register">Book a ride <ArrowRight size={18} /></Link><Link className="btn outline lg" to="/driver-register">Become a driver</Link></div>
        <div className="hero-cats">{CATEGORIES.map((c) => <Link key={c.id} to={c.id === "delivery" ? "/deliveries" : "/register"} className="hero-cat"><CategoryIcon icon={c.icon} /><b>{c.label}</b><small>{c.desc}</small></Link>)}</div>
      </div>
    </section>
    {showLoading && <p className="muted center" role="status">Loading promotions…</p>}
    <ErrorBox msg={showError} onRetry={promotionsRequest.retry} />
    {promotions.length > 0 && <section className="features">{promotions.map((p) => <div key={p.id} className="card feature promotion">{p.imageUrl && <img src={optimized(p.imageUrl, imageWidth(lowData))} alt={p.title || "CMT promotion"} loading="lazy" decoding="async" />}<h3>{p.title}</h3><p className="muted">{p.body}</p></div>)}</section>}
    <section className="features">
      {[["Live tracking", "Watch your driver approach in real time with trip PIN verification.", MapPin], ["Manual payments", "Cash, MTN MoMo, Airtel Money, Zamtel Money, bank transfer or CMT wallet — verified by our team.", Wallet], ["Verified drivers", "Every driver is identity- and document-verified before carrying passengers.", ShieldCheck], ["Instant alerts", "Booking, driver and payment updates pushed straight to you.", Bell]].map(([t, d, Icon]) => <div key={t} className="card feature"><Icon size={26} /><h3>{t}</h3><p className="muted">{d}</p></div>)}
    </section>
  </>;
}
