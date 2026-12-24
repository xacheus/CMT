import { useEffect, useRef, useState } from "react";
import { WifiOff, X } from "lucide-react";

/**
 * Connection notices are deliberately quiet.
 *
 * A single dropped request is normal on a mobile network, so the banner only
 * appears after the device has been offline for a few seconds — never while a
 * page is simply still loading — and it disappears the moment the connection
 * returns. It is phrased as CMT service language, never as technical network
 * detail, and the customer can dismiss it.
 */
const SHOW_AFTER_MS = 4000;

export default function ConnectionStatus() {
  const [offline, setOffline] = useState(typeof navigator === "undefined" ? false : navigator.onLine === false);
  const [visible, setVisible] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const timer = useRef(null);

  useEffect(() => {
    const up = () => { setOffline(false); setVisible(false); setDismissed(false); };
    const down = () => { setOffline(true); };
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);

  useEffect(() => {
    if (!offline) { setVisible(false); return undefined; }
    timer.current = setTimeout(() => setVisible(true), SHOW_AFTER_MS);
    return () => clearTimeout(timer.current);
  }, [offline]);

  if (!visible || dismissed) return null;
  return (
    <div className="connection-banner" role="status">
      <WifiOff size={16} aria-hidden="true" />
      <span>CMT is reconnecting. Your saved details stay available, and requests continue automatically.</span>
      <button type="button" className="icon-btn sm" aria-label="Dismiss" onClick={() => setDismissed(true)}><X size={14} /></button>
    </div>
  );
}
