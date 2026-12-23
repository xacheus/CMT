import { useEffect, useRef } from "react";
import { Car, Bike, Package, Loader2, AlertCircle, CheckCircle2, Inbox } from "lucide-react";

export const CategoryIcon = ({ icon, size = 26 }) =>
  icon === "car" ? <Car size={size} /> : icon === "bike" ? <Bike size={size} /> : icon === "bicycle" ? <Bike size={size} /> : <Package size={size} />;

export const Spinner = () => <span className="inline-spin"><Loader2 size={16} className="spin" /></span>;
export const Skeleton = ({ n = 3 }) => <div>{Array.from({ length: n }).map((_, i) => <div key={i} className="skeleton" />)}</div>;
export const Empty = ({ title = "Nothing here yet", hint }) => (
  <div className="empty"><Inbox size={36} /><b>{title}</b>{hint && <p className="muted">{hint}</p>}</div>
);
/** Scrolls itself into view, because the button that caused the error can be far down the page on a phone. */
export const ErrorBox = ({ msg, onRetry }) => {
  const box = useRef(null);
  useEffect(() => { if (msg && !onRetry) box.current?.scrollIntoView({ block: "nearest" }); }, [msg, onRetry]);
  return msg ? <div ref={box} className="alert error" role="alert"><AlertCircle size={16} /><span>{msg}</span>{onRetry && <button type="button" className="link" onClick={onRetry}>Retry</button>}</div> : null;
};
export const SuccessBox = ({ msg }) => msg ? <div className="alert success"><CheckCircle2 size={16} /> {msg}</div> : null;
export const Badge = ({ children, tone = "info" }) => <span className={`badge ${tone}`}>{children}</span>;
export const statusTone = (s) => ({ completed: "success", delivered: "success", approved: "success", active: "success", cancelled: "danger", rejected: "danger", suspended: "danger", pending: "warn", requested: "warn", under_review: "warn", in_progress: "info", in_transit: "info", accepted: "info" }[s] || "info");
export const fmtDate = (t) => t?.toDate ? t.toDate().toLocaleString() : t ? new Date(t).toLocaleString() : "—";
