import { useEffect, useState } from "react";
import { BellRing } from "lucide-react";
import { enablePushNotifications, pushPermissionState } from "../lib/fcm";
import { ErrorBox, SuccessBox, Spinner } from "./ui";

/**
 * Push opt-in with honest states. The button performs the real registration
 * (permission → service worker → token → stored on the user profile) and
 * the current browser state is shown before the tap, so a blocked browser
 * is told exactly where to fix it instead of failing silently.
 */
export default function PushToggle() {
  const [busy, setBusy] = useState(false), [err, setErr] = useState(""), [msg, setMsg] = useState("");
  const [permission, setPermission] = useState(() => pushPermissionState());
  useEffect(() => { setPermission(pushPermissionState()); }, []);
  const enable = async () => {
    setBusy(true); setErr(""); setMsg("");
    try {
      await enablePushNotifications();
      setPermission(pushPermissionState());
      setMsg("Push notifications are enabled on this device. In-app notifications work whether or not push is on.");
    } catch (e) {
      setErr(e?.message || "Push notifications could not be enabled on this device.");
      setPermission(pushPermissionState());
    } finally { setBusy(false); }
  };
  return <div className="card push-card"><div className="row-between"><div><h2><BellRing size={19} /> Push notifications</h2><p className="muted">Allow CMT booking, driver and payment alerts on this device. {permission === "granted" ? "This browser has granted notification permission." : permission === "denied" ? "Permission is currently blocked in this browser — allow CMT notifications in your browser site settings, then tap Enable push again." : permission === "unsupported" ? "This browser does not support push — in-app notifications remain available." : ""}</p></div><button className="btn secondary" onClick={enable} disabled={busy || permission === "unsupported"}>{busy ? <Spinner /> : "Enable push"}</button></div><ErrorBox msg={err} /><SuccessBox msg={msg} /></div>;
}
