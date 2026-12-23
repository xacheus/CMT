import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { collection, getDocs, query, where } from "firebase/firestore";
import { MapPin, ShieldCheck, Wallet, Bell, ArrowRight } from "lucide-react";
import { db } from "../lib/firebase";
import { CATEGORIES } from "../lib/domain";
import { CategoryIcon } from "../components/ui";
import { optimized } from "../lib/cloudinary";

export default function Landing() {
  const [promotions, setPromotions] = useState([]);
  useEffect(() => {
    let active = true;
    getDocs(query(collection(db, "promotions"), where("active", "==", true)))
      .then((s) => { if (active) setPromotions(s.docs.map((d) => ({ id: d.id, ...d.data() }))); })
      .catch(() => { if (active) setPromotions([]); });
    return () => { active = false; };
  }, []);
  return <>
    <section className="hero">
      <div className="hero-inner">
        <img src="/cmt-wordmark.webp" decoding="async" alt="CMT — Chama Mobility Transport" className="hero-logo" />
        <h1>Every Ride. <span>One Platform.</span></h1>
        <p>Cars &amp; taxis, motorbikes, bicycles and parcel delivery across Chama, Zambia — booked in minutes, tracked live, paid your way.</p>
        <div className="hero-cta"><Link className="btn primary lg" to="/register">Book a ride <ArrowRight size={18} /></Link><Link className="btn outline lg" to="/driver-register">Become a driver</Link></div>
        <div className="hero-cats">{CATEGORIES.map((c) => <Link key={c.id} to={c.id === "delivery" ? "/deliveries" : "/register"} className="hero-cat"><CategoryIcon icon={c.icon} /><b>{c.label}</b><small>{c.desc}</small></Link>)}</div>
      </div>
    </section>
    {promotions.length > 0 && <section className="features">{promotions.map((p) => <div key={p.id} className="card feature promotion">{p.imageUrl && <img src={optimized(p.imageUrl, 1000)} alt={p.title || "CMT promotion"} loading="lazy" decoding="async" />}<h3>{p.title}</h3><p className="muted">{p.body}</p></div>)}</section>}
    <section className="features">
      {[["Live tracking", "Watch your driver approach in real time with trip PIN verification.", MapPin], ["Manual payments", "Cash, MTN MoMo, Airtel Money, Zamtel Money, bank transfer or CMT wallet — verified by our team.", Wallet], ["Verified drivers", "Every driver is identity- and document-verified before carrying passengers.", ShieldCheck], ["Instant alerts", "Booking, driver and payment updates pushed straight to you.", Bell]].map(([t, d, Icon]) => <div key={t} className="card feature"><Icon size={26} /><h3>{t}</h3><p className="muted">{d}</p></div>)}
    </section>
  </>;
}
