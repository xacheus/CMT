import { useEffect, useRef, useState } from "react";
import { Car, Bike, Package, Loader2, AlertCircle, CheckCircle2, Inbox } from "lucide-react";

export const CategoryIcon = ({ icon, size = 26 }) =>
  icon === "car" ? <Car size={size} /> : icon === "bike" ? <Bike size={size} /> : icon === "bicycle" ? <Bike size={size} /> : <Package size={size} />;

export const Spinner = () => <span className="inline-spin"><Loader2 size={16} className="spin" /></span>;
export const Skeleton = ({ n = 3 }) => <div>{Array.from({ length: n }).map((_, i) => <div key={i} className="skeleton" />)}</div>;
export const Empty = ({ title = "Nothing here yet", hint }) => (
  <div className="empty"><Inbox size={36} /><b>{title}</b>{hint && <p className="muted">{hint}</p>}</div>
);
/**
 * Every CMT data table goes through this wrapper (the one responsive table
 * system for passenger, driver and admin pages).
 *
 * Layout contract (enforced in styles.css): the wrapper owns horizontal
 * scrolling on narrow screens — width/max-width 100%, overflow-x auto — so
 * the page itself never scrolls sideways. The table keeps a sensible
 * per-table minimum width (columns × ~118px, set at each call site), so on a
 * phone the user swipes inside the table instead of columns being crushed
 * until headings break letter by letter. Headings and short values
 * (references, amounts, dates, badges) never wrap; only cells explicitly
 * marked `td-wrap` (long descriptions) may wrap in a controlled way.
 */
export const DataTable = ({ children, minWidth = 640, label }) => (
  <div className="table-wrap" role="region" aria-label={label || "Data table"} tabIndex={0} style={{ "--cmt-table-min-width": `${minWidth}px` }}>
    {children}
  </div>
);
/** Scrolls itself into view, because the button that caused the error can be far down the page on a phone. */
export const ErrorBox = ({ msg, onRetry }) => {
  const box = useRef(null);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => { if (msg && !onRetry) box.current?.scrollIntoView({ block: "nearest" }); }, [msg, onRetry]);
  // A real retry: runs the caller's retry exactly once per tap, shows a
  // loading state, and cannot be double-tapped into duplicate requests.
  const retry = async () => {
    if (retrying || !onRetry) return;
    setRetrying(true);
    try { await onRetry(); } finally { setRetrying(false); }
  };
  return msg ? <div ref={box} className="alert error" role="alert"><AlertCircle size={16} /><span>{msg}</span>{onRetry && <button type="button" className="link" onClick={retry} disabled={retrying} aria-busy={retrying}>{retrying ? <><Spinner /> Retrying…</> : "Retry"}</button>}</div> : null;
};
export const SuccessBox = ({ msg }) => msg ? <div className="alert success"><CheckCircle2 size={16} /> {msg}</div> : null;
export const Badge = ({ children, tone = "info" }) => <span className={`badge ${tone}`}>{children}</span>;
export const statusTone = (s) => ({ completed: "success", delivered: "success", approved: "success", active: "success", cancelled: "danger", rejected: "danger", suspended: "danger", pending: "warn", requested: "warn", under_review: "warn", in_progress: "info", in_transit: "info", accepted: "info" }[s] || "info");
export const fmtDate = (t) => t?.toDate ? t.toDate().toLocaleString() : t ? new Date(t).toLocaleString() : "—";
