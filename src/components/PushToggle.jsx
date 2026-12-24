import { useState } from "react";
import { BellRing } from "lucide-react";
import { enablePushNotifications } from "../lib/fcm";
import { ErrorBox, SuccessBox, Spinner } from "./ui";
import { userMessage } from "../lib/errors.js";

export default function PushToggle() {
  const [busy, setBusy] = useState(false), [err, setErr] = useState(""), [msg, setMsg] = useState("");
  const enable = async () => { setBusy(true); setErr(""); setMsg(""); try { await enablePushNotifications(); setMsg("Push notifications are enabled on this device."); } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); } };
  return <div className="card push-card"><div className="row-between"><div><h2><BellRing size={19} /> Push notifications</h2><p className="muted">Allow CMT booking, driver and payment alerts on this device.</p></div><button className="btn secondary" onClick={enable} disabled={busy}>{busy ? <Spinner /> : "Enable push"}</button></div><ErrorBox msg={err} /><SuccessBox msg={msg} /></div>;
}
