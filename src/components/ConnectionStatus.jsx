import { useEffect, useRef, useState } from "react";
import { WifiOff, RefreshCw, X } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useOnline } from "../lib/network";
import { useOfflineSync } from "../lib/useOfflineSync";

const SHOW_AFTER_MS = 4000;

/**
 * Quiet, customer-facing CMT service status. Appears only after a few seconds
 * without a connection and can be dismissed. Describes saved-data behaviour,
 * never technical network diagnostics or who is at fault.
 */
export default function ConnectionStatus() {
  const online = useOnline();
  const { user, offlineMode } = useAuth();
  const { pending, syncing, error, syncNow } = useOfflineSync(user?.uid);
  const [visible, setVisible] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const timer = useRef(null);

  useEffect(() => {
    const up = () => { setVisible(false); setDismissed(false); };
    const down = () => { setVisible(false); setDismissed(false); };
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);

  useEffect(() => {
    if (online) { setVisible(false); return undefined; }
    timer.current = setTimeout(() => setVisible(true), SHOW_AFTER_MS);
    return () => clearTimeout(timer.current);
  }, [online]);

  if (online) {
    if (!user || (!pending.length && !error)) return null;
    return <div className="connection-banner" role="status">
      <RefreshCw size={16} aria-hidden="true" className={syncing ? "spin" : ""} />
      <span>{error || `CMT is sending ${pending.length} saved ${pending.length === 1 ? "change" : "changes"}…`}</span>
      {!syncing && <button type="button" className="link" onClick={syncNow}>Sync now</button>}
    </div>;
  }
  if (!visible || dismissed) return null;
  return (
    <div className="connection-banner" role="status">
      <WifiOff size={16} aria-hidden="true" />
      <span>{offlineMode ? "CMT is showing your saved details. " : ""}{pending.length > 0 ? `${pending.length} saved ${pending.length === 1 ? "change" : "changes"} will be sent automatically. ` : ""}Live updates resume when service returns.</span>
      <button type="button" className="icon-btn sm" aria-label="Dismiss" onClick={() => setDismissed(true)}><X size={14} /></button>
    </div>
  );
}
