import { useEffect, useMemo, useState } from "react";
import { addDoc, collection, deleteDoc, doc, getDoc, getDocs, runTransaction, serverTimestamp, setDoc, updateDoc, writeBatch } from "firebase/firestore";
import { db } from "../lib/firestore";
import { useAuth } from "../context/AuthContext";
import { DEFAULT_PRICING, DEFAULT_PAYMENT_SETTINGS, PAYMENT_METHODS, clearSettingsCache, fmtZMW, getPaymentSettings, getPricingRules, audit } from "../lib/domain";
import { DEFAULT_SERVICE_AREA, CHAMA_TOWN } from "../lib/geo";
import MapView from "../components/MapView";
import { driverBalance, driverEarning, priceFor, recordedRevenue, rideTotal, waitingFee } from "../lib/money";
import { adminCancelTrip, recordSettlement, refundPayment, reviewPayment, reviewWithdrawal, waiveCancellationFee } from "../lib/trips";
import { testBrevoEmail, brevoConfigStatus } from "../lib/email";
import { deleteFromCloudinary, uploadToCloudinary, FOLDERS } from "../lib/cloudinary";
import { optimized } from "../lib/media.js";
import { useLowData } from "../lib/network";
import { Badge, Empty, ErrorBox, SuccessBox, Spinner, statusTone, fmtDate, DataTable } from "../components/ui";
import { Users, Car, Package, Wallet, CreditCard, Tag, Megaphone, BarChart3, ScrollText, ShieldCheck, Search, Download, CheckCircle2, XCircle, Eye, FileCheck, LifeBuoy, MapPin, Plus, Trash2, Mail } from "lucide-react";
import { useAsyncData, useFirestoreCollection } from "../lib/firestoreData";
import { userMessage } from "../lib/errors.js";

function useCollection(name, options = {}) {
  return useFirestoreCollection(name, [], options);
}
// Display-only logs, messages and management tables grow without bound;
// stream only the newest page so a browser never downloads an entire
// history. Money totals and export/review screens are the documented
// exceptions (see the allowlist in tests/performance.test.js).
const RECENT_PAGE = { orderBy: ["createdAt", "desc"], limitTo: 100 };
const sorted = (rows) => [...rows].sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
const dateOf = (value) => value?.toDate ? value.toDate() : value ? new Date(value) : null;
const activeStatuses = ["requested", "accepted", "arriving_at_pickup", "arrived_at_pickup", "in_progress"];
const deliveryActive = ["pending", "accepted", "arriving_at_pickup", "arrived_at_pickup", "parcel_collected", "in_transit"];

async function adminTransaction(collectionName, id, patch, action, options = {}) {
  const ref = doc(db, collectionName, id);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Record not found");
    // Run any related reads before the first write, as required by database transactions.
    if (typeof options.tx === "function") await options.tx(tx, snap.data());
    tx.update(ref, { ...patch, updatedAt: serverTimestamp() });
    const auditRef = doc(collection(db, "audit_logs"));
    tx.set(auditRef, { adminUid: options.adminUid, action, targetType: collectionName, targetId: id, details: patch, createdAt: serverTimestamp() });
  });
}

/** `err` and `msg` are shown inside, because the page's own messages are hidden behind the window. */
function Modal({ title, onClose, err, msg, children }) {
  return <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={(e) => e.target === e.currentTarget && onClose()}><div className="modal"><div className="row-between"><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close">×</button></div><ErrorBox msg={err} /><SuccessBox msg={msg} />{children}</div></div>;
}
function useSearch(rows, keys) {
  const [term, setTerm] = useState("");
  return { term, setTerm, filtered: rows.filter((r) => keys.some((k) => String(r[k] || "").toLowerCase().includes(term.toLowerCase()))) };
}
function SearchInput({ value, onChange, placeholder = "Search…" }) { return <div className="search"><Search size={16} /><input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} /></div>; }
function downloadCsv(filename, rows) {
  if (!rows.length) return;
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const esc = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
  const csv = [keys.map(esc).join(","), ...rows.map((r) => keys.map((k) => esc(typeof r[k] === "object" ? JSON.stringify(r[k]) : r[k])).join(","))].join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); const a = document.createElement("a"); a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url);
}

function EmailServiceTest() {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState(""), [err, setErr] = useState("");
  const [status, setStatus] = useState(null), [statusBusy, setStatusBusy] = useState(false), [statusErr, setStatusErr] = useState("");
  const send = async () => {
    setBusy(true); setErr(""); setMsg("");
    try {
      const result = await testBrevoEmail();
      setMsg(`The test email was accepted for delivery. Check ${user?.email || "your inbox"} in a few minutes.`);
    } catch (error) {
      setErr(error?.message || "The test email could not be sent. Check the configuration status below.");
    } finally { setBusy(false); }
  };
  const check = async () => {
    setStatusBusy(true); setStatusErr("");
    try { setStatus(await brevoConfigStatus()); }
    catch (error) { setStatusErr(error?.message || "Could not read the email configuration status."); }
    finally { setStatusBusy(false); }
  };
  const row = (label, ok, extra = "") => <li>{ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />} <b>{label}:</b> {ok ? "set" : "MISSING"}{extra}</li>;
  return <div style={{ marginTop: 12 }}><h3>Email delivery test</h3><p className="muted">Sends a CMT test message to verify that verification codes and receipts can be delivered. The status check reports what is missing on the deployed service — values are never shown.</p><SuccessBox msg={msg} /><ErrorBox msg={err} /><ErrorBox msg={statusErr} />
    {status && <ul className="plain-list config-status">
      {row("Email delivery key", status.apiKeyConfigured)}
      {row("Verified sender address", status.senderEmailConfigured, status.senderEmail ? ` (${status.senderEmail})` : "")}
      {row("Verification code signing key", status.pepperConfigured)}
      <li><b>Sender name:</b> {status.senderName}</li>
    </ul>}
    <details className="tech-details"><summary>Technical diagnostic names (internal)</summary><p className="muted">BREVO_API_KEY · BREVO_SENDER_EMAIL · BREVO_SENDER_NAME · CMT_OTP_PEPPER</p></details>
    <div className="row"><button className="btn secondary sm" onClick={check} disabled={statusBusy}>{statusBusy ? <Spinner /> : "Check email configuration"}</button><button className="btn secondary sm" onClick={send} disabled={busy}>{busy ? <Spinner /> : "Send test email to me"}</button></div></div>;
}

export function AdminDashboard() {
  const users = useCollection("users"), drivers = useCollection("drivers"), bookings = useCollection("bookings"), deliveries = useCollection("deliveries"), payments = useCollection("payments");
  // Live money totals must stay exact, so withdrawals and wallet balances are
  // unbounded by policy (see tests/performance.test.js allowlist).
  const withdrawals = useCollection("withdrawals"), wallets = useCollection("wallets");
  const onlineLocations = useCollection("driver_locations", { limitTo: 100 });
  const loading = users.loading || drivers.loading || bookings.loading || deliveries.loading || payments.loading || withdrawals.loading || wallets.loading || onlineLocations.loading;
  const error = users.error || drivers.error || bookings.error || deliveries.error || payments.error || withdrawals.error || wallets.error || onlineLocations.error;
  const retry = () => [users, drivers, bookings, deliveries, payments, withdrawals, wallets, onlineLocations].forEach((request) => request.retry());
  const approvedDrivers = drivers.rows.filter((d) => d.verificationStatus === "approved").length;
  const pendingDrivers = drivers.rows.filter((d) => ["pending", "under_review"].includes(d.verificationStatus)).length;
  const onlineDrivers = onlineLocations.rows.filter((d) => d.isOnline && d.verificationStatus === "approved").length;
  const activeTrips = bookings.rows.filter((b) => activeStatuses.includes(b.status)).length;
  const completed = bookings.rows.filter((b) => b.status === "completed"), delivered = deliveries.rows.filter((d) => d.status === "delivered");
  const cancelled = bookings.rows.filter((b) => b.status === "cancelled").length;
  const revenue = recordedRevenue(payments.rows, completed);
  const commission = [...completed, ...delivered].reduce((s, job) => s + (job.commission || 0), 0);
  const pendingPayments = payments.rows.filter((p) => ["pending", "under_review"].includes(p.status)).length;
  // Wallet figures come from real records, never demo numbers.
  const deposits = payments.rows.filter((p) => p.type === "wallet_topup");
  const pendingDeposits = deposits.filter((d) => ["pending", "under_review"].includes(d.status));
  const approvedDepositTotal = deposits.filter((d) => d.status === "approved").reduce((s, d) => s + (Number(d.amount) || 0), 0);
  const walletLiabilities = wallets.rows.reduce((s, w) => s + (Number(w.balance) || 0), 0);
  const pendingWithdrawalTotal = withdrawals.rows.filter((w) => w.status === "pending" && w.type !== "settlement").reduce((s, w) => s + (Number(w.amount) || 0), 0);
  const driverEarningsTotal = [...completed, ...delivered].reduce((s, job) => s + driverEarning(job).net, 0);
  const passengers = users.rows.filter((u) => u.role === "user").length;
  const stats = [
    [Users, "Registered passengers", passengers], [Users, "Total users", users.rows.length],
    [Car, "Approved drivers", approvedDrivers], [FileCheck, "Pending applications", pendingDrivers],
    [Car, "Drivers online now", onlineDrivers], [Car, "Active trips", activeTrips],
    [CheckCircle2, "Completed trips", completed.length], [Package, "Active deliveries", deliveries.rows.filter((d) => deliveryActive.includes(d.status)).length],
    [Wallet, "Pending deposits", `${pendingDeposits.length} · ${fmtZMW(pendingDeposits.reduce((s, d) => s + (Number(d.amount) || 0), 0))}`],
    [Wallet, "Approved wallet deposits", fmtZMW(approvedDepositTotal)],
    [Wallet, "Wallet liabilities", fmtZMW(walletLiabilities)],
    [Wallet, "Driver net earnings", fmtZMW(driverEarningsTotal)],
    [CreditCard, "Recorded revenue", fmtZMW(revenue)], [CreditCard, "CMT commissions", fmtZMW(commission)],
    [CreditCard, "Pending payments", pendingPayments], [CreditCard, "Pending withdrawals", fmtZMW(pendingWithdrawalTotal)],
  ];
  return <div className="page"><div className="row-between"><div><h1>Administrator overview</h1><p className="muted">Live operational and financial totals.</p></div><Badge tone="danger"><ShieldCheck size={13} /> Admin only</Badge></div><ErrorBox msg={error} onRetry={retry} />{error ? null : loading ? <div className="stats-grid">{stats.map(([Icon, label], i) => <div className="stat skeleton" key={i} />)}</div> : <div className="stats-grid">{stats.map(([Icon, label, value]) => <div className="stat" key={label}><Icon size={22} /><span>{label}</span><b>{value}</b></div>)}</div>}
    {!error && <div className="grid-2"><div className="card"><h2>Needs attention</h2><ul className="plain-list"><li>{pendingDrivers} driver application(s) awaiting review</li><li>{pendingPayments} manual payment(s) awaiting verification</li><li>{pendingDeposits.length} wallet deposit(s) awaiting verification</li><li>{withdrawals.rows.filter((w) => w.status === "pending" && w.type !== "settlement").length} withdrawal request(s) awaiting review</li><li>{deliveries.rows.filter((d) => d.status === "pending").length} delivery request(s) waiting for a courier</li><li>{bookings.rows.filter((b) => b.status === "requested").length} ride request(s) waiting for a driver</li></ul></div><div className="card"><h2>Security</h2><p className="muted">Administrator access comes from <code>users/{'{uid}'}.role</code>. Role changes are observed live and every financial action is written to the audit log.</p><EmailServiceTest /></div></div>}
  </div>;
}

export function AdminUsers() {
  const { user } = useAuth(); const { rows, error, loading, retry } = useCollection("users", RECENT_PAGE); const { term, setTerm, filtered } = useSearch(rows, ["fullName", "email", "phone", "role"]);
  const [selected, setSelected] = useState(null), [form, setForm] = useState({}), [msg, setMsg] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const edit = (u) => { setSelected(u); setForm({ fullName: u.fullName || "", phone: u.phone || "", role: u.role || "user", status: u.status || "active" }); setMsg(""); setErr(""); };
  const save = async () => {
    if (!selected) return; setBusy(true); setErr("");
    try {
      if (selected.id === user.uid && (form.role !== selected.role || form.status !== selected.status)) throw new Error("You cannot change your own role or status. Ask another administrator.");
      await adminTransaction("users", selected.id, { fullName: form.fullName, phone: form.phone, role: form.role, status: form.status }, "user.update", { adminUid: user.uid });
      setMsg("User updated. Role changes take effect immediately for the signed-in user."); setSelected(null);
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  const quick = async (u, status) => { if (u.id === user.uid) return setErr("You cannot suspend or activate your own administrator account."); if (!confirm(`${status === "suspended" ? "Suspend" : "Activate"} ${u.fullName || u.email}?`)) return; try { await adminTransaction("users", u.id, { status }, "user.status", { adminUid: user.uid }); setMsg("Account status updated."); } catch (e) { setErr(userMessage(e)); } };
  return <div className="page"><h1><Users size={25} /> User management</h1><ErrorBox msg={error} onRetry={retry} /><SuccessBox msg={msg} /><ErrorBox msg={err} /><SearchInput value={term} onChange={setTerm} placeholder="Search name, email, phone or role" />
    {!loading && !error && rows.length >= 100 && <p className="muted">Showing the newest 100 accounts.</p>}
    {loading ? <p className="muted" role="status">Loading users…</p> : error ? null : filtered.length === 0 ? <Empty title="No users found" hint="Try a different search or check back later." /> : <DataTable minWidth={826}><table><thead><tr><th>User</th><th>Contact</th><th>Role</th><th>Status</th><th>Joined</th><th>Actions</th></tr></thead><tbody>{filtered.map((u) => <tr key={u.id}><td><b>{u.fullName || "Unnamed"}</b><small>{u.id}</small></td><td>{u.email}<br />{u.phone}</td><td><Badge tone={u.role === "admin" ? "danger" : "info"}>{u.role}</Badge></td><td><Badge tone={statusTone(u.status)}>{u.status}</Badge></td><td>{fmtDate(u.createdAt)}</td><td><div className="row"><button className="btn ghost sm" onClick={() => edit(u)}>Edit</button><button className="btn danger-ghost sm" onClick={() => quick(u, u.status === "suspended" ? "active" : "suspended")}>{u.status === "suspended" ? "Activate" : "Suspend"}</button></div></td></tr>)}</tbody></table></DataTable>}
    {selected && <Modal title="Edit user" err={err} onClose={() => setSelected(null)}><div className="form"><label>Full name<input value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} /></label><label>Phone<input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label><label>Role<select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}><option value="user">user</option><option value="driver">driver</option><option value="admin">admin</option></select></label><label>Status<select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}><option value="active">active</option><option value="suspended">suspended</option><option value="deleted">deleted</option></select></label><p className="muted">Roles are never set by the browser during registration. Only an administrator can change them. Setting a user to driver does not create a driver application — the driver must complete the vehicle/document application (Driver dashboard → Complete your driver application) before going online.</p><button className="btn primary" onClick={save} disabled={busy}>{busy ? <Spinner /> : "Save & audit"}</button></div></Modal>}
  </div>;
}

export function AdminDrivers() {
  const { user } = useAuth(); const lowData = useLowData(); const { rows, error, loading, retry } = useCollection("drivers", RECENT_PAGE); const { term, setTerm, filtered } = useSearch(rows, ["fullName", "email", "phone", "plate", "verificationStatus"]);
  const [selected, setSelected] = useState(null), [msg, setMsg] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const review = async (status) => {
    if (!selected) return; if (["rejected", "suspended", "deactivated"].includes(status) && !confirm(`Mark this driver ${status}?`)) return;
    setBusy(true); setErr("");
    try {
      await adminTransaction("drivers", selected.id, { verificationStatus: status, reviewedBy: user.uid, reviewedAt: serverTimestamp(), ...(status === "approved" ? {} : { isOnline: false }) }, `driver.${status}`, {
        adminUid: user.uid,
        tx: async (tx) => {
          const accountRef = doc(db, "users", selected.id), account = await tx.get(accountRef);
          // Only approval lifts a suspension; a deleted account is never brought back by a review.
          if (status === "suspended") tx.update(accountRef, { status: "suspended" });
          else if (status === "approved" && account.data()?.status === "suspended") tx.update(accountRef, { status: "active" });
          const n = doc(collection(db, "notifications")); tx.set(n, { userId: selected.id, title: `Driver application ${status}`, body: `CMT updated your driver verification status to ${status}.`, read: false, createdAt: serverTimestamp() });
        },
      });
      setMsg(`Driver marked ${status}.`); setSelected(null);
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  const reviewVehicle = async (status) => {
    if (!selected) return; setErr(""); setMsg("");
    try { await adminTransaction("vehicles", selected.id, { verificationStatus: status, reviewedBy: user.uid, reviewedAt: serverTimestamp() }, `vehicle.${status}`, { adminUid: user.uid }); setMsg(`Vehicle marked ${status}.`); } catch (e) { setErr(userMessage(e)); }
  };
  return <div className="page"><h1><FileCheck size={25} /> Driver management</h1><ErrorBox msg={error} onRetry={retry} /><SuccessBox msg={msg} /><ErrorBox msg={err} /><SearchInput value={term} onChange={setTerm} placeholder="Search drivers, plates or status" />
    {!loading && !error && rows.length >= 100 && <p className="muted">Showing the newest 100 driver profiles.</p>}
    {loading ? <p className="muted" role="status">Loading drivers…</p> : error ? null : filtered.length === 0 ? <Empty title="No drivers found" hint="Try a different search or check back later." /> : <DataTable minWidth={826}><table><thead><tr><th>Driver</th><th>Category / plate</th><th>Verification</th><th>Rating</th><th>Documents</th><th>Review</th></tr></thead><tbody>{filtered.map((d) => <tr key={d.id}><td><b>{d.fullName}</b><small>{d.email} · {d.phone}</small></td><td>{d.category}<br />{d.plate || "No plate"}</td><td><Badge tone={statusTone(d.verificationStatus)}>{d.verificationStatus}</Badge></td><td>{d.rating || "—"} ({d.ratingCount || 0})</td><td>{d.licenceDocUrl ? <a href={d.licenceDocUrl} target="_blank" rel="noreferrer">Licence / ID</a> : "—"}{d.vehiclePhotoUrl && <> · <a href={d.vehiclePhotoUrl} target="_blank" rel="noreferrer">Vehicle</a></>}</td><td><button className="btn ghost sm" onClick={() => { setSelected(d); setErr(""); setMsg(""); }}>Review</button></td></tr>)}</tbody></table></DataTable>}
    {selected && <Modal title={`Review ${selected.fullName}`} err={err} msg={msg} onClose={() => setSelected(null)}><div className="driver-review"><p><b>National ID:</b> {selected.nationalId || "—"}</p><p><b>Licence:</b> {selected.licenceNo || "—"}</p><p><b>Emergency contact:</b> {selected.emergencyContact || "—"}</p>{selected.profilePhotoUrl && <img className="review-photo" src={optimized(selected.profilePhotoUrl, lowData ? 160 : 300)} alt="Driver profile" loading="lazy" decoding="async" />}{selected.licenceDocUrl && <a className="btn secondary" href={selected.licenceDocUrl} target="_blank" rel="noreferrer"><Eye size={15} /> Open verification document</a>}<div className="row">{["approved", "under_review", "rejected", "suspended", "deactivated"].map((s) => <button key={s} className={s === "approved" ? "btn primary sm" : "btn ghost sm"} onClick={() => review(s)} disabled={busy}>{s.replaceAll("_", " ")}</button>)}</div><h3>Vehicle verification</h3><div className="row"><button className="btn primary sm" onClick={() => reviewVehicle("approved")}>Approve vehicle</button><button className="btn danger-ghost sm" onClick={() => reviewVehicle("rejected")}>Reject vehicle</button></div></div></Modal>}
  </div>;
}

export function AdminBookings() {
  const { user } = useAuth(); const { rows, error, loading, retry } = useCollection("bookings", RECENT_PAGE); const { term, setTerm, filtered } = useSearch(rows, ["ref", "passengerName", "driverName", "destinationName"]);
  const [status, setStatus] = useState("all"), [selected, setSelected] = useState(null), [selectedPin, setSelectedPin] = useState(""), [msg, setMsg] = useState(""), [err, setErr] = useState("");
  const visible = filtered.filter((b) => status === "all" || b.status === status);
  const waive = async () => { if (!confirm("Remove this cancellation fee?")) return; try { await waiveCancellationFee(db, { adminUid: user.uid, bookingId: selected.id }); setMsg("Cancellation fee removed and audited."); setSelected(null); } catch (e) { setErr(userMessage(e)); } };
  const open = async (b) => { setSelected(b); setSelectedPin(b.pin || ""); setErr(""); try { const snap = await getDoc(doc(db, "booking_pins", b.id)); if (!snap.exists() && !b.pin) throw new Error("The trip PIN was not found. Retry opening the booking."); if (snap.exists()) setSelectedPin(snap.data().pin); } catch (error) { setErr(userMessage(error)); } };
  const cancel = async () => { if (!selected || !confirm("Cancel this booking?")) return; try { await adminCancelTrip(db, { adminUid: user.uid, collectionName: "bookings", id: selected.id }); setMsg("Booking cancelled and audited."); setSelected(null); } catch (e) { setErr(userMessage(e)); } };
  return <div className="page"><h1><Car size={25} /> Booking management</h1><ErrorBox msg={error} onRetry={retry} /><SuccessBox msg={msg} /><ErrorBox msg={err} /><div className="row"><SearchInput value={term} onChange={setTerm} placeholder="Search reference, passenger or driver" /><select value={status} onChange={(e) => setStatus(e.target.value)}><option value="all">All statuses</option>{["requested", "accepted", "arriving_at_pickup", "arrived_at_pickup", "in_progress", "completed", "cancelled"].map((s) => <option key={s}>{s}</option>)}</select></div>
    {!loading && !error && rows.length >= 100 && <p className="muted">Showing the newest 100 bookings.</p>}
    {loading ? <p className="muted" role="status">Loading bookings…</p> : error ? null : visible.length === 0 ? <Empty title="No bookings found" hint="Try a different status or search." /> : <DataTable minWidth={1062}><table><thead><tr><th>Reference</th><th>Passenger</th><th>Driver</th><th>Route</th><th>Fare</th><th>Status</th><th>Payment</th><th></th></tr></thead><tbody>{visible.map((b) => <tr key={b.id}><td>{b.ref}</td><td>{b.passengerName}</td><td>{b.driverName || "Unassigned"}</td><td>{b.destinationName || "—"}</td><td>{fmtZMW(b.fare)}</td><td><Badge tone={statusTone(b.status)}>{b.status.replaceAll("_", " ")}</Badge></td><td>{b.paymentStatus}</td><td><button className="btn ghost sm" onClick={() => open(b)}>Details</button></td></tr>)}</tbody></table></DataTable>}
    {selected && <Modal title={`Booking ${selected.ref}`} err={err} onClose={() => setSelected(null)}><div className="details"><p><b>Status:</b> {selected.status}</p><p><b>Passenger:</b> {selected.passengerName} ({selected.passengerId})</p><p><b>Driver:</b> {selected.driverName || "Unassigned"} {selected.driverPhone && `· ${selected.driverPhone}`}</p><p><b>Pickup:</b> {selected.pickup?.lat}, {selected.pickup?.lng}</p><p><b>Destination:</b> {selected.destinationName || `${selected.destination?.lat}, ${selected.destination?.lng}`}</p><p><b>Distance / fare:</b> {selected.distanceKm} km · {fmtZMW(selected.fare)}</p>{waitingFee(selected) > 0 && <p><b>Waiting charge:</b> {fmtZMW(waitingFee(selected))}</p>}{selected.carriedFee > 0 && <p><b>Earlier cancellation fee:</b> {fmtZMW(selected.carriedFee)}</p>}{selected.status === "cancelled" ? <p><b>Cancellation fee:</b> {fmtZMW(selected.cancellationFee)}</p> : <p><b>Total to pay:</b> {fmtZMW(rideTotal(selected))}</p>}<p><b>Trip PIN:</b> {selectedPin || selected.pin || "—"}</p><p><b>Payment:</b> {selected.paymentMethod} · {selected.paymentStatus}</p><p><b>Created:</b> {fmtDate(selected.createdAt)}</p>{selected.status !== "cancelled" && selected.status !== "completed" && <button className="btn danger" onClick={cancel}>Cancel booking</button>}{selected.cancellationFee > 0 && <button className="btn secondary" onClick={waive}>Remove cancellation fee</button>}</div></Modal>}
  </div>;
}

export function AdminPayments() {
  const { user } = useAuth(); const payments = useCollection("payments"), withdrawals = useCollection("withdrawals");
  const { term, setTerm, filtered } = useSearch(payments.rows, ["ref", "reference", "userId", "method"]); const [method, setMethod] = useState("all"), [status, setStatus] = useState("all"), [selected, setSelected] = useState(null), [reason, setReason] = useState(""), [msg, setMsg] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const visible = filtered.filter((p) => (method === "all" || p.method === method) && (status === "all" || p.status === status));
  const dataError = payments.error || withdrawals.error, dataLoading = payments.loading || withdrawals.loading;
  const retryData = () => { payments.retry(); withdrawals.retry(); };
  const decide = async (next) => {
    if (!selected) return; if (next === "rejected" && !reason.trim()) return setErr("Enter a rejection reason."); if (!confirm(`Mark this payment ${next}? This will be audited.`)) return;
    setBusy(true); setErr("");
    try {
      await reviewPayment(db, { adminUid: user.uid, paymentId: selected.id, decision: next, reason: reason.trim() });
      setMsg(`Payment marked ${next}. Customer notified and action audited.`); setSelected(null); setReason("");
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  const refund = async (p) => {
    if (!confirm(`Record a refund of ${fmtZMW(p.amount)} for ${p.ref}?`)) return;
    setBusy(true); setErr("");
    try {
      await refundPayment(db, { adminUid: user.uid, paymentId: p.id });
      setMsg("Refund recorded in the wallet and audit log.");
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  const decideWithdrawal = async (w, next) => {
    if (!confirm(`Mark withdrawal ${next}?`)) return;
    setBusy(true); setErr(""); setMsg("");
    try { await reviewWithdrawal(db, { adminUid: user.uid, withdrawal: w, decision: next }); setMsg("Withdrawal updated."); } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  return <div className="page"><h1><CreditCard size={25} /> Payment management</h1><ErrorBox msg={dataError} onRetry={retryData} />{dataLoading && <p className="muted" role="status">Loading payments…</p>}<SuccessBox msg={msg} /><ErrorBox msg={err} />
    <div className="row"><SearchInput value={term} onChange={setTerm} placeholder="Search reference, transaction ID or user" /><select value={method} onChange={(e) => setMethod(e.target.value)}><option value="all">All methods</option>{PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m.replaceAll("_", " ")}</option>)}</select><select value={status} onChange={(e) => setStatus(e.target.value)}><option value="all">All statuses</option>{["pending", "under_review", "approved", "rejected", "refunded", "cancelled"].map((s) => <option key={s}>{s}</option>)}</select><button className="btn secondary" onClick={() => downloadCsv("cmt-payments.csv", visible)}><Download size={16} /> Export CSV</button></div>
    {dataError || dataLoading ? null : visible.length === 0 ? <Empty title="No payments found" hint="Try a different method, status or search." /> : <DataTable minWidth={1062}><table><thead><tr><th>Booking / ref</th><th>User</th><th>Amount</th><th>Method</th><th>Reference</th><th>Status</th><th>Proof</th><th>Actions</th></tr></thead><tbody>{visible.map((p) => <tr key={p.id}><td>{p.ref || p.id}</td><td>{p.userId}</td><td>{fmtZMW(p.amount)}</td><td>{p.method.replaceAll("_", " ")}</td><td>{p.reference || "—"}</td><td><Badge tone={statusTone(p.status)}>{p.status}</Badge></td><td>{p.proofUrl ? <a href={p.proofUrl} target="_blank" rel="noreferrer"><Eye size={15} /> View proof</a> : "—"}</td><td><div className="row"><button className="btn ghost sm" onClick={() => { setSelected(p); setReason(""); setErr(""); }}>{["pending", "under_review"].includes(p.status) ? "Review" : "Details"}</button>{p.status === "approved" && <button className="btn danger-ghost sm" onClick={() => refund(p)} disabled={busy}>Refund</button>}</div></td></tr>)}</tbody></table></DataTable>}
    {selected && <Modal title={`Verify ${selected.ref || selected.id}`} onClose={() => setSelected(null)}><div className="details"><p><b>Amount:</b> {fmtZMW(selected.amount)} · <b>Method:</b> {selected.method.replaceAll("_", " ")}</p><p><b>User:</b> {selected.userId}</p><p><b>Reference:</b> {selected.reference || "—"}</p>{selected.proofUrl && <a className="btn secondary" href={selected.proofUrl} target="_blank" rel="noreferrer"><Eye size={15} /> Open payment proof</a>}<ErrorBox msg={err} />{["pending", "under_review", "rejected"].includes(selected.status) && <><label>Rejection reason (required for rejection)<textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></label><div className="row"><button className="btn primary" onClick={() => decide("approved")} disabled={busy}><CheckCircle2 size={15} /> Approve</button><button className="btn danger" onClick={() => decide("rejected")} disabled={busy}><XCircle size={15} /> Reject</button><button className="btn ghost" onClick={() => decide("under_review")} disabled={busy}>Under review</button></div></>}<p className="muted">{selected.method === "cmt_wallet" && (selected.walletAmount != null && Number(selected.walletAmount) < Number(selected.amount)
  ? `Approving debits ${fmtZMW(selected.walletAmount)} from the customer's wallet; the passenger pays the remaining ${fmtZMW(selected.secondaryAmount || 0)} in cash to the driver. `
  : "Approving takes the amount from the customer's wallet. ")}Approving never happens automatically. The decision, reviewer and reason are stored in audit_logs.</p></div></Modal>}
    <h2>Driver withdrawals</h2>{dataError || dataLoading ? null : withdrawals.rows.length === 0 ? <Empty title="No withdrawal requests" /> : <DataTable minWidth={708}><table><thead><tr><th>Driver</th><th>Amount</th><th>Status</th><th>Date</th><th>Actions</th></tr></thead><tbody>{sorted(withdrawals.rows).map((w) => <tr key={w.id}><td>{w.driverName || w.driverId}{w.type === "settlement" && <small>commission paid to CMT</small>}</td><td>{fmtZMW(w.amount)}</td><td><Badge tone={statusTone(w.status)}>{w.status}</Badge></td><td>{fmtDate(w.createdAt)}</td><td>{w.status === "pending" && <div className="row"><button className="btn primary sm" disabled={busy} onClick={() => decideWithdrawal(w, "approved")}>Approve</button><button className="btn danger-ghost sm" disabled={busy} onClick={() => decideWithdrawal(w, "rejected")}>Reject</button></div>}</td></tr>)}</tbody></table></DataTable>}
  </div>;
}

export function AdminPricing() {
  const { user } = useAuth();
  // Never edit a cached copy: saving it would undo newer changes.
  const pricingRequest = useAsyncData(() => { clearSettingsCache(); return getPricingRules(); }, []), paymentRequest = useAsyncData(() => { clearSettingsCache(); return getPaymentSettings(); }, []);
  const areas = useCollection("service_areas");
  const [pricing, setPricing] = useState(DEFAULT_PRICING), [settings, setSettings] = useState(DEFAULT_PAYMENT_SETTINGS), [msg, setMsg] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false), [area, setArea] = useState({ name: DEFAULT_SERVICE_AREA.name, lat: DEFAULT_SERVICE_AREA.lat, lng: DEFAULT_SERVICE_AREA.lng, radiusKm: DEFAULT_SERVICE_AREA.radiusKm });
  useEffect(() => { if (pricingRequest.data) setPricing(Object.fromEntries(Object.keys(DEFAULT_PRICING).map((cat) => [cat, priceFor(pricingRequest.data, cat)]))); }, [pricingRequest.data]);
  useEffect(() => { if (paymentRequest.data) setSettings({ ...DEFAULT_PAYMENT_SETTINGS, ...paymentRequest.data }); }, [paymentRequest.data]);
  const dataError = pricingRequest.error || paymentRequest.error, dataLoading = pricingRequest.loading || paymentRequest.loading;
  const retryData = () => { pricingRequest.retry(); paymentRequest.retry(); };
  const field = (cat, key, value) => setPricing((p) => ({ ...p, [cat]: { ...p[cat], [key]: Number(value) } }));
  const save = async () => {
    if (dataError || dataLoading) return setErr("Wait for the current settings to load successfully before saving.");
    setBusy(true); setErr("");
    try { await setDoc(doc(db, "pricing_rules", "default"), { ...pricing, updatedBy: user.uid, updatedAt: serverTimestamp() }, { merge: true }); await setDoc(doc(db, "payment_settings", "default"), { ...settings, updatedBy: user.uid, updatedAt: serverTimestamp() }, { merge: true }); await audit(user.uid, "pricing.payment_settings.updated", "settings", "default", { pricing: true, paymentSettings: true }); clearSettingsCache(); setMsg("Pricing and payment settings saved. New bookings use these rules."); } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  const changeArea = async (action, row, write) => { setErr(""); try { await write(); await audit(user.uid, `service_area.${action}`, "service_areas", row.id, { name: row.name }); clearSettingsCache(); setMsg(`Service area ${action}.`); } catch (e) { setErr(userMessage(e)); } };
  const addArea = async () => { setErr(""); if (!area.name.trim() || !(Number(area.radiusKm) > 0) || area.lat === "" || area.lng === "") return setErr("Enter a name, latitude, longitude and radius."); try { await addDoc(collection(db, "service_areas"), { ...area, lat: Number(area.lat), lng: Number(area.lng), radiusKm: Number(area.radiusKm), active: true, createdAt: serverTimestamp() }); await audit(user.uid, "service_area.created", "service_areas", area.name, area); clearSettingsCache(); setMsg("Service area added."); } catch (e) { setErr(userMessage(e)); } };
  return <div className="page"><h1><Tag size={25} /> Pricing &amp; payment settings</h1><ErrorBox msg={dataError} onRetry={retryData} />{dataLoading && <p className="muted" role="status">Loading pricing and payment settings…</p>}<ErrorBox msg={err} /><SuccessBox msg={msg} />
    <div className="card"><h2>Category pricing (ZMW)</h2><DataTable minWidth={1080}><table><thead><tr><th>Category</th><th>Base</th><th>Per km</th><th>Per minute</th><th>Minimum</th><th>Free waiting (min)</th><th>Waiting / min</th><th>Cancellation</th><th>Commission %</th></tr></thead><tbody>{Object.keys(pricing).filter((k) => ["car", "moto", "bicycle", "delivery"].includes(k)).map((cat) => <tr key={cat}><td><b>{cat}</b></td>{[["baseFare", "Base"], ["perKm", "Km"], ["perMinute", "Minute"], ["minimumFare", "Minimum"], ["freeWaitingMinutes", "Free waiting"], ["waitingPerMinute", "Waiting"], ["cancellationFee", "Cancellation"], ["commissionRate", "Commission"]].map(([key]) => <td key={key}><input className="table-input" type="number" min="0" step={key === "freeWaitingMinutes" ? "1" : "0.01"} value={pricing[cat]?.[key] ?? 0} onChange={(e) => field(cat, key, e.target.value)} /></td>)}</tr>)}</tbody></table></DataTable><p className="muted">Commission is stored as a decimal (0.15 = 15%). Existing bookings keep their quoted fare. Waiting and cancellation charges apply to rides only.</p></div>
    <div className="card"><h2>Manual payment instructions</h2><p className="muted">Only enter real CMT merchant details here. Private credentials must never be stored in the browser or in app records.</p><div className="form"><label>Currency<input value={settings.currency} onChange={(e) => setSettings({ ...settings, currency: e.target.value })} /></label>{PAYMENT_METHODS.map((m) => <label key={m}>{m.replaceAll("_", " ")} instructions<textarea rows={2} value={settings.instructions?.[m] || ""} onChange={(e) => setSettings({ ...settings, instructions: { ...settings.instructions, [m]: e.target.value } })} /></label>)}<label className="check"><input type="checkbox" checked={!!settings.requireProof} onChange={(e) => setSettings({ ...settings, requireProof: e.target.checked })} /> Require payment proof</label><label className="check"><input type="checkbox" checked={!!settings.requireReference} onChange={(e) => setSettings({ ...settings, requireReference: e.target.checked })} /> Require payment reference</label><button className="btn primary" onClick={save} disabled={busy || dataLoading || !!dataError}>{busy ? <Spinner /> : "Save all settings & audit"}</button></div></div>
    <div className="card"><h2>Service areas</h2><p className="muted">Passengers and senders can only book from inside an active area. With no active area, bookings are accepted from anywhere. The default centre is Chama town (-11.21639, 33.15862), the verified map position of the town centre — add further districts/provinces here as CMT expands.</p><ErrorBox msg={areas.error} onRetry={areas.retry} />
      {areas.rows.length > 0 && <DataTable minWidth={708}><table><thead><tr><th>Area</th><th>Centre</th><th>Radius</th><th>Status</th><th>Actions</th></tr></thead><tbody>{areas.rows.map((a) => <tr key={a.id}><td>{a.name}</td><td>{a.lat}, {a.lng}</td><td>{a.radiusKm} km</td><td><Badge tone={a.active !== false ? "success" : "warn"}>{a.active !== false ? "active" : "off"}</Badge></td><td><div className="row"><button className="btn ghost sm" onClick={() => changeArea(a.active !== false ? "disabled" : "enabled", a, () => updateDoc(doc(db, "service_areas", a.id), { active: a.active === false }))}>{a.active !== false ? "Turn off" : "Turn on"}</button><button className="btn danger-ghost sm" onClick={() => confirm(`Delete ${a.name}?`) && changeArea("deleted", a, () => deleteDoc(doc(db, "service_areas", a.id)))}><Trash2 size={14} /> Delete</button></div></td></tr>)}</tbody></table></DataTable>}
      <div className="form"><label>Area name<input value={area.name} onChange={(e) => setArea({ ...area, name: e.target.value })} /></label><div className="row"><label>Latitude<input type="number" step="any" value={area.lat} onChange={(e) => setArea({ ...area, lat: e.target.value })} /></label><label>Longitude<input type="number" step="any" value={area.lng} onChange={(e) => setArea({ ...area, lng: e.target.value })} /></label><label>Radius (km)<input type="number" value={area.radiusKm} onChange={(e) => setArea({ ...area, radiusKm: e.target.value })} /></label></div><button className="btn secondary" onClick={addArea}><Plus size={15} /> Add service area</button></div></div>
  </div>;
}

export function AdminNotifications() {
  const { user } = useAuth(); const [form, setForm] = useState({ audience: "all", title: "", body: "" }), [banner, setBanner] = useState(null), [msg, setMsg] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const banners = useCollection("promotions", RECENT_PAGE);
  const send = async () => {
    if (!form.title.trim() || !form.body.trim()) return setErr("Title and message are required.");
    setBusy(true); setErr("");
    try {
      const snap = await getDocs(collection(db, "users")); const recipients = snap.docs.map((d) => d.data()).filter((u) => u.uid && (form.audience === "all" || u.role === form.audience));
      for (let i = 0; i < recipients.length; i += 400) { const batch = writeBatch(db); recipients.slice(i, i + 400).forEach((u) => { const ref = doc(collection(db, "notifications")); batch.set(ref, { userId: u.uid, title: form.title, body: form.body, audience: form.audience, read: false, createdAt: serverTimestamp() }); }); await batch.commit(); }
      await audit(user.uid, "notification.broadcast", "notifications", form.audience, { title: form.title, recipients: recipients.length }); setMsg(`Announcement sent to ${recipients.length} recipient(s).`); setForm({ ...form, title: "", body: "" });
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  const uploadBanner = async () => {
    if (!banner) return setErr("Choose a banner image first.");
    setBusy(true); setErr("");
    try {
      const up = await uploadToCloudinary(banner, FOLDERS.banners);
      await addDoc(collection(db, "promotions"), { type: "banner", title: form.title.trim() || "CMT promotion", body: form.body.trim(), imageUrl: up.url, publicId: up.publicId, active: true, createdAt: serverTimestamp() });
      await audit(user.uid, "promotion.banner.created", "promotions", up.publicId, { title: form.title }); setMsg("Banner uploaded and published."); setBanner(null);
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  const changeBanner = async (action, b, write) => {
    setBusy(true); setErr(""); setMsg("");
    try { await write(); await audit(user.uid, `promotion.banner.${action}`, "promotions", b.id, { title: b.title || "" }); setMsg(`Banner ${action}.`); } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  const deleteBanner = (b) => confirm(`Delete the banner "${b.title}"?`) && changeBanner("deleted", b, async () => { await deleteDoc(doc(db, "promotions", b.id)); if (b.publicId) await deleteFromCloudinary(b.publicId).catch(() => {}); });
  return <div className="page"><h1><Megaphone size={25} /> Notifications &amp; announcements</h1><ErrorBox msg={err} /><SuccessBox msg={msg} /><div className="card" style={{ maxWidth: 640 }}><div className="form"><label>Audience<select value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })}><option value="all">All users</option><option value="user">Passengers</option><option value="driver">Drivers</option><option value="admin">Administrators</option></select></label><label>Title<input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label><label>Message<textarea rows={5} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} /></label><button className="btn primary" onClick={send} disabled={busy}>{busy ? <Spinner /> : "Publish announcement"}</button><p className="muted">Notifications are delivered in the app, and by push where the device supports it.</p></div></div><div className="card" style={{ maxWidth: 640 }}><h2>Promotional banner</h2><p className="muted">Upload an image. It will appear on the public CMT landing page and is optimised automatically.</p><div className="form"><label>Banner image<input type="file" accept="image/*" onChange={(e) => setBanner(e.target.files[0])} /></label><button className="btn secondary" onClick={uploadBanner} disabled={busy || !banner}>{busy ? <Spinner /> : "Upload & publish banner"}</button></div>
    <ErrorBox msg={banners.error} onRetry={banners.retry} />{banners.rows.length > 0 && <DataTable minWidth={480}><table><thead><tr><th>Banner</th><th>Status</th><th>Actions</th></tr></thead><tbody>{sorted(banners.rows).map((b) => <tr key={b.id}><td>{b.title}<small>{fmtDate(b.createdAt)}</small></td><td><Badge tone={b.active ? "success" : "warn"}>{b.active ? "shown" : "off"}</Badge></td><td><div className="row"><button className="btn ghost sm" disabled={busy} onClick={() => changeBanner(b.active ? "disabled" : "enabled", b, () => updateDoc(doc(db, "promotions", b.id), { active: !b.active }))}>{b.active ? "Turn off" : "Turn on"}</button><button className="btn danger-ghost sm" disabled={busy} onClick={() => deleteBanner(b)}><Trash2 size={14} /> Delete</button></div></td></tr>)}</tbody></table></DataTable>}</div></div>;
}

export function AdminReports() {
  const { user } = useAuth();
  const bookings = useCollection("bookings"), deliveries = useCollection("deliveries"), payments = useCollection("payments"), drivers = useCollection("drivers"), withdrawals = useCollection("withdrawals");
  const dataError = bookings.error || deliveries.error || payments.error || drivers.error || withdrawals.error;
  const dataLoading = bookings.loading || deliveries.loading || payments.loading || drivers.loading || withdrawals.loading;
  const retryData = () => [bookings, deliveries, payments, drivers, withdrawals].forEach((request) => request.retry());
  const [period, setPeriod] = useState("weekly"), [err, setErr] = useState(""), [msg, setMsg] = useState("");
  const since = useMemo(() => { const d = new Date(); if (period === "daily") d.setDate(d.getDate() - 1); else if (period === "weekly") d.setDate(d.getDate() - 7); else d.setDate(d.getDate() - 30); return d; }, [period]);
  const inPeriod = (r) => { const d = dateOf(r.completedAt || r.deliveredAt || r.createdAt); return d && d >= since; };
  const rides = bookings.rows.filter((b) => inPeriod(b) && b.status === "completed"), drops = deliveries.rows.filter((d) => inPeriod(d) && d.status === "delivered"), pays = payments.rows.filter((p) => inPeriod(p) && p.status === "approved");
  const revenue = recordedRevenue(pays, rides);
  const commission = rides.reduce((s, r) => s + (r.commission || 0), 0) + drops.reduce((s, d) => s + (d.commission || 0), 0);
  const performance = drivers.rows.map((d) => { const jobs = [...rides, ...drops].filter((job) => job.driverId === d.id).map(driverEarning); return { id: d.id, driver: d.fullName, trips: jobs.length, gross: jobs.reduce((s, j) => s + j.gross, 0), commission: jobs.reduce((s, j) => s + j.commission, 0), rating: d.rating || 0 }; });
  const of = (request, id) => request.rows.filter((row) => row.driverId === id);
  const balances = drivers.rows.map((d) => ({ id: d.id, name: d.fullName || d.id, ...driverBalance({ rides: of(bookings, d.id), deliveries: of(deliveries, d.id), withdrawals: of(withdrawals, d.id) }) })).sort((a, b) => a.balance - b.balance);
  const settle = async (b) => {
    const answer = prompt(`How much did ${b.name} pay to CMT, in kwacha?`, (-b.balance).toFixed(2));
    if (answer === null) return;
    setErr(""); setMsg("");
    try { await recordSettlement(db, { adminUid: user.uid, driverId: b.id, driverName: b.name, amount: Number(answer) }); setMsg(`Recorded ${fmtZMW(Number(answer))} from ${b.name}.`); } catch (e) { setErr(userMessage(e)); }
  };
  return <div className="page"><h1><BarChart3 size={25} /> Reports</h1><SuccessBox msg={msg} /><ErrorBox msg={err} /><ErrorBox msg={dataError} onRetry={retryData} />{dataLoading && <p className="muted" role="status">Loading reports…</p>}<div className="row"><label>Period<select value={period} onChange={(e) => setPeriod(e.target.value)}><option value="daily">Last 24 hours</option><option value="weekly">Last 7 days</option><option value="monthly">Last 30 days</option></select></label><button className="btn secondary" disabled={dataLoading || !!dataError} onClick={() => downloadCsv(`cmt-${period}-report.csv`, [{ period, rides: rides.length, deliveries: drops.length, revenue, commission }, ...performance.map((p) => ({ ...p, period }))])}><Download size={16} /> Export report</button></div>
    {dataError || dataLoading ? null : <div className="stats-grid"><div className="stat"><span>Completed rides</span><b>{rides.length}</b></div><div className="stat"><span>Delivered parcels</span><b>{drops.length}</b></div><div className="stat"><span>Recorded revenue</span><b>{fmtZMW(revenue)}</b></div><div className="stat"><span>CMT commission</span><b>{fmtZMW(commission)}</b></div></div>}
    {dataError || dataLoading ? null : performance.length === 0 ? <Empty title="No driver performance data" /> : <><h2>Driver balances (all time)</h2><p className="muted">Below zero means the driver owes CMT commission from cash jobs. Record it here when they pay.</p><DataTable minWidth={590}><table><thead><tr><th>Driver</th><th>Balance</th><th>Waiting for customer payment</th><th></th></tr></thead><tbody>{balances.map((b) => <tr key={b.id}><td>{b.name}</td><td><b>{fmtZMW(b.balance)}</b></td><td>{fmtZMW(b.awaiting)}</td><td>{b.balance < 0 && <button className="btn ghost sm" onClick={() => settle(b)}>Record payment</button>}</td></tr>)}</tbody></table></DataTable><h2>Driver performance</h2><DataTable minWidth={708}><table><thead><tr><th>Driver</th><th>Jobs</th><th>Gross</th><th>Commission</th><th>Rating</th></tr></thead><tbody>{performance.map((p) => <tr key={p.id}><td>{p.driver}</td><td>{p.trips}</td><td>{fmtZMW(p.gross)}</td><td>{fmtZMW(p.commission)}</td><td>{p.rating}</td></tr>)}</tbody></table></DataTable></>}
    {dataError || dataLoading ? null : rides.length === 0 ? <Empty title="No ride report data" /> : <><h2>Ride report</h2><DataTable minWidth={826}><table><thead><tr><th>Ref</th><th>Passenger</th><th>Driver</th><th>Total</th><th>Payment</th><th>Date</th></tr></thead><tbody>{rides.map((r) => <tr key={r.id}><td>{r.ref}</td><td>{r.passengerName}</td><td>{r.driverName}</td><td>{fmtZMW(rideTotal(r))}</td><td>{r.paymentStatus}</td><td>{fmtDate(r.createdAt)}</td></tr>)}</tbody></table></DataTable></>}
  </div>;
}

export function AdminSupport() {
  const { user } = useAuth(); const tickets = useCollection("support_tickets", RECENT_PAGE), complaints = useCollection("complaints", RECENT_PAGE);
  const dataError = tickets.error || complaints.error, dataLoading = tickets.loading || complaints.loading;
  const retryData = () => { tickets.retry(); complaints.retry(); };
  const [msg, setMsg] = useState(""), [err, setErr] = useState("");
  const update = async (kind, row, patch) => { try { await adminTransaction(kind, row.id, { ...patch, updatedAt: serverTimestamp() }, `${kind}.updated`, { adminUid: user.uid }); setMsg("Ticket updated."); } catch (e) { setErr(userMessage(e)); } };
  return <div className="page"><h1><LifeBuoy size={25} /> Support &amp; complaints</h1><SuccessBox msg={msg} /><ErrorBox msg={err} /><ErrorBox msg={dataError} onRetry={retryData} />{dataLoading && <p className="muted" role="status">Loading support requests…</p>}<h2>Support tickets</h2>{dataError || dataLoading ? null : tickets.rows.length === 0 ? <Empty title="No tickets" /> : tickets.rows.map((t) => <div className="card" key={t.id}><div className="row-between"><b>{t.subject}</b><Badge tone={statusTone(t.status)}>{t.status}</Badge></div><p>{t.message}</p><small className="muted">{t.userId} · {fmtDate(t.createdAt)}</small><div className="row"><select value={t.status} onChange={(e) => update("support_tickets", t, { status: e.target.value })}><option value="open">open</option><option value="in_progress">in progress</option><option value="resolved">resolved</option><option value="closed">closed</option></select></div></div>)}<h2>Complaints</h2>{dataError || dataLoading ? null : complaints.rows.length === 0 ? <Empty title="No complaints" /> : complaints.rows.map((c) => <div className="card" key={c.id}><b>{c.subject || "Complaint"}</b><p>{c.message}</p><Badge tone={statusTone(c.status)}>{c.status || "open"}</Badge><button className="btn ghost sm" onClick={() => update("complaints", c, { status: "investigating" })}>Start investigation</button><button className="btn ghost sm" onClick={() => update("complaints", c, { status: "resolved" })}>Resolve</button></div>)}</div>;
}

export function AdminDeliveries() {
  const { user } = useAuth(); const { rows, error, loading, retry } = useCollection("deliveries", RECENT_PAGE);
  const { term, setTerm, filtered } = useSearch(rows, ["ref", "passengerName", "recipientName", "driverName"]); const [status, setStatus] = useState("all"), [selected, setSelected] = useState(null), [selectedPin, setSelectedPin] = useState(""), [msg, setMsg] = useState(""), [err, setErr] = useState("");
  const visible = filtered.filter((d) => status === "all" || d.status === status);
  const open = async (d) => { setSelected(d); setSelectedPin(d.pin || ""); setErr(""); try { const snap = await getDoc(doc(db, "delivery_pins", d.id)); if (!snap.exists() && !d.pin) throw new Error("The delivery PIN was not found. Retry opening the delivery."); if (snap.exists()) setSelectedPin(snap.data().pin); } catch (error) { setErr(userMessage(error)); } };
  const cancel = async () => { if (!selected || !confirm("Cancel this delivery?")) return; try { await adminCancelTrip(db, { adminUid: user.uid, collectionName: "deliveries", id: selected.id }); setMsg("Delivery cancelled and audited."); setSelected(null); } catch (e) { setErr(userMessage(e)); } };
  return <div className="page"><h1><Package size={25} /> Delivery management</h1><ErrorBox msg={error} onRetry={retry} /><SuccessBox msg={msg} /><ErrorBox msg={err} />{loading && <p className="muted" role="status">Loading deliveries…</p>}<div className="row"><SearchInput value={term} onChange={setTerm} placeholder="Search delivery, recipient or courier" /><select value={status} onChange={(e) => setStatus(e.target.value)}><option value="all">All statuses</option>{["pending", "accepted", "arriving_at_pickup", "arrived_at_pickup", "parcel_collected", "in_transit", "delivered", "cancelled"].map((s) => <option key={s}>{s}</option>)}</select></div>
    {!loading && !error && rows.length >= 100 && <p className="muted">Showing the newest 100 deliveries.</p>}
    {loading ? null : error ? null : visible.length === 0 ? <Empty title="No deliveries found" hint="Try a different status or search." /> : <DataTable minWidth={1062}><table><thead><tr><th>Reference</th><th>Passenger</th><th>Recipient</th><th>Courier</th><th>Price</th><th>Status</th><th>Payment</th><th></th></tr></thead><tbody>{visible.map((d) => <tr key={d.id}><td>{d.ref}</td><td>{d.passengerName}</td><td>{d.recipientName}<small>{d.recipientPhone}</small></td><td>{d.driverName || "Unassigned"}</td><td>{fmtZMW(d.price)}</td><td><Badge tone={statusTone(d.status)}>{d.status.replaceAll("_", " ")}</Badge></td><td>{d.paymentStatus}</td><td><button className="btn ghost sm" onClick={() => open(d)}>Details</button></td></tr>)}</tbody></table></DataTable>}
    {selected && <Modal title={`Delivery ${selected.ref}`} err={err} onClose={() => setSelected(null)}><div className="details"><p><b>Status:</b> {selected.status}</p><p><b>Passenger:</b> {selected.passengerName} ({selected.passengerId})</p><p><b>Recipient:</b> {selected.recipientName} · {selected.recipientPhone}</p><p><b>Parcel:</b> {selected.parcelDescription}</p><p><b>Collection:</b> {selected.collectionName || `${selected.collectionPoint?.lat}, ${selected.collectionPoint?.lng}`}</p><p><b>Destination:</b> {selected.destinationName || `${selected.destination?.lat}, ${selected.destination?.lng}`}</p><p><b>Courier:</b> {selected.driverName || "Unassigned"}</p><p><b>Delivery PIN:</b> {selectedPin || selected.pin || "—"}</p><p><b>Price / payment:</b> {fmtZMW(selected.price)} · {selected.paymentStatus}</p>{selected.parcelPhotoUrl && <a className="btn secondary" href={selected.parcelPhotoUrl} target="_blank" rel="noreferrer"><Eye size={15} /> View parcel photo</a>}{selected.status !== "cancelled" && selected.status !== "delivered" && <button className="btn danger" onClick={cancel}>Cancel delivery</button>}</div></Modal>}
  </div>;
}

export function AdminAudit() {
  const { rows, error, loading, retry } = useCollection("audit_logs", RECENT_PAGE); const { term, setTerm, filtered } = useSearch(rows, ["action", "targetType", "targetId", "adminUid"]);
  return <div className="page"><h1><ScrollText size={25} /> Administrator audit log</h1><ErrorBox msg={error} onRetry={retry} /><p className="muted">Showing the newest {rows.length} audit events.</p><SearchInput value={term} onChange={setTerm} placeholder="Search action, record or administrator" />{loading ? <p className="muted" role="status">Loading audit log…</p> : error ? null : filtered.length === 0 ? <Empty title="No audit events found" hint="Try a different search." /> : <DataTable minWidth={708}><table><thead><tr><th>Date</th><th>Administrator</th><th>Action</th><th>Record</th><th>Details</th></tr></thead><tbody>{sorted(filtered).map((a) => <tr key={a.id}><td>{fmtDate(a.createdAt)}</td><td>{a.adminUid}</td><td><code>{a.action}</code></td><td>{a.targetType}/{a.targetId}</td><td className="td-wrap"><pre>{JSON.stringify(a.details || {}, null, 2)}</pre></td></tr>)}</tbody></table></DataTable>}</div>;
}

export function AdminFleet() {
  const lowData = useLowData();
  const locations = useFirestoreCollection("driver_locations", [["isOnline", "==", true]], { limitTo: lowData ? 20 : 100 });
  const drivers = useCollection("drivers");
  const online = locations.rows.filter((d) => d.isOnline && d.lat != null);
  const nameOf = (uid) => drivers.rows.find((d) => d.id === uid)?.fullName || uid;
  const center = online[0] ? { lat: online[0].lat, lng: online[0].lng } : CHAMA_TOWN;
  const error = locations.error || drivers.error, loading = locations.loading || drivers.loading;
  const retry = () => { locations.retry(); drivers.retry(); };
  return <div className="page"><h1><MapPin size={25} /> Live fleet map</h1><p className="muted">Approved drivers sharing live GPS while online. Exact positions are visible to administrators only.</p><ErrorBox msg={error} onRetry={retry} />
    {loading ? <p className="muted" role="status">Loading live locations…</p> : error ? null : <>
      <div className="card"><MapView center={center} markers={online.map((d) => ({ lat: d.lat, lng: d.lng, label: `${nameOf(d.uid)} · ${d.category || ""}` }))} height={380} /><p className="muted">{online.length} driver(s) online now.</p></div>
      {online.length === 0 ? <Empty title="No drivers online" hint="Live locations appear here as soon as an approved driver goes online." /> : <DataTable minWidth={590}><table><thead><tr><th>Driver</th><th>Category</th><th>Position</th><th>Updated</th></tr></thead><tbody>{online.map((d) => <tr key={d.uid}><td>{nameOf(d.uid)}</td><td>{d.category || "—"}</td><td>{d.lat?.toFixed(5)}, {d.lng?.toFixed(5)}</td><td>{fmtDate(d.updatedAt)}</td></tr>)}</tbody></table></DataTable>}
    </>}
  </div>;
}

/** Admin → Wallets & deposits. Real wallet balances, the deposit review queue
 *  and the totals behind them — all computed from stored records. */
export function AdminWallets() {
  const { user } = useAuth();
  const wallets = useCollection("wallets"), payments = useCollection("payments");
  const users = useCollection("users", RECENT_PAGE);
  const { term, setTerm, filtered } = useSearch(payments.rows, ["ref", "reference", "userId"]);
  const [status, setStatus] = useState("pending"), [selected, setSelected] = useState(null), [reason, setReason] = useState(""), [msg, setMsg] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const dataError = wallets.error || payments.error || users.error, dataLoading = wallets.loading || payments.loading || users.loading;
  const retryData = () => [wallets, payments, users].forEach((r) => r.retry());
  const deposits = filtered.filter((p) => p.type === "wallet_topup" && (status === "all" || p.status === status));
  const pendingDeposits = payments.rows.filter((p) => p.type === "wallet_topup" && ["pending", "under_review"].includes(p.status));
  const approvedDeposits = payments.rows.filter((p) => p.type === "wallet_topup" && p.status === "approved");
  const liabilities = wallets.rows.reduce((s, w) => s + (Number(w.balance) || 0), 0);
  const nameOf = (uid) => users.rows.find((u) => u.id === uid)?.fullName || uid;
  const decide = async (next) => {
    if (!selected) return;
    if (next === "rejected" && !reason.trim()) return setErr("Enter a rejection reason.");
    if (!confirm(`Mark this deposit ${next}? This will be audited and the passenger notified.`)) return;
    setBusy(true); setErr("");
    try {
      await reviewPayment(db, { adminUid: user.uid, paymentId: selected.id, decision: next, reason: reason.trim() });
      setMsg(`Deposit marked ${next}. The passenger was notified and the action audited.`);
      setSelected(null); setReason("");
    } catch (e) { setErr(userMessage(e)); } finally { setBusy(false); }
  };
  return <div className="page"><h1><Wallet size={25} /> Wallets &amp; deposits</h1><ErrorBox msg={dataError} onRetry={retryData} />{dataLoading && <p className="muted" role="status">Loading wallets…</p>}<SuccessBox msg={msg} /><ErrorBox msg={err} />
    <div className="stats-grid">
      <div className="stat"><span>Wallet liabilities (customer balances)</span><b>{dataError || dataLoading ? "—" : fmtZMW(liabilities)}</b></div>
      <div className="stat"><span>Pending deposits</span><b>{dataError || dataLoading ? "—" : `${pendingDeposits.length} · ${fmtZMW(pendingDeposits.reduce((s, d) => s + (Number(d.amount) || 0), 0))}`}</b></div>
      <div className="stat"><span>Total approved deposits</span><b>{dataError || dataLoading ? "—" : fmtZMW(approvedDeposits.reduce((s, d) => s + (Number(d.amount) || 0), 0))}</b></div>
      <div className="stat"><span>Wallet accounts</span><b>{dataError || dataLoading ? "—" : wallets.rows.length}</b></div>
    </div>
    <h2>Deposit verification queue</h2>
    <div className="row"><SearchInput value={term} onChange={setTerm} placeholder="Search deposits by reference or passenger" /><select value={status} onChange={(e) => setStatus(e.target.value)}><option value="pending">Pending</option><option value="under_review">Under review</option><option value="approved">Approved</option><option value="rejected">Rejected</option><option value="all">All statuses</option></select></div>
    {dataError || dataLoading ? null : deposits.length === 0 ? <Empty title="No wallet deposits here" hint="Passenger top-up submissions appear in this queue for verification." /> : <DataTable minWidth={1062}><table><thead><tr><th>Ref</th><th>Passenger</th><th>Amount</th><th>Method</th><th>Transaction reference</th><th>Proof</th><th>Status</th><th>Submitted</th><th>Actions</th></tr></thead><tbody>{deposits.map((d) => <tr key={d.id}><td>{d.ref || d.id}</td><td>{nameOf(d.userId)}<small>{d.userId}</small></td><td>{fmtZMW(d.amount)}</td><td>{String(d.method || "").replaceAll("_", " ")}</td><td>{d.reference || "—"}</td><td>{d.proofUrl ? <a href={d.proofUrl} target="_blank" rel="noreferrer"><Eye size={15} /> View proof</a> : "—"}</td><td><Badge tone={statusTone(d.status)}>{d.status}</Badge></td><td>{fmtDate(d.createdAt)}</td><td>{["pending", "under_review", "rejected"].includes(d.status) && <button className="btn ghost sm" onClick={() => { setSelected(d); setReason(""); setErr(""); }}>Review</button>}{d.status === "approved" && <button className="btn danger-ghost sm" disabled={busy} onClick={async () => { if (!confirm(`Reverse this approved deposit of ${fmtZMW(d.amount)}? The wallet is debited and audited.`)) return; try { await refundPayment(db, { adminUid: user.uid, paymentId: d.id }); setMsg("Deposit reversed in the wallet and audit log."); } catch (e) { setErr(userMessage(e)); } }}>Reverse</button>}</td></tr>)}</tbody></table></DataTable>}
    {selected && <Modal title={`Verify deposit ${selected.ref || selected.id}`} onClose={() => setSelected(null)}><div className="details"><p><b>Amount:</b> {fmtZMW(selected.amount)} · <b>Method:</b> {String(selected.method || "").replaceAll("_", " ")}</p><p><b>Passenger:</b> {nameOf(selected.userId)} ({selected.userId})</p><p><b>Transaction reference:</b> {selected.reference || "—"}</p>{selected.proofUrl && <a className="btn secondary" href={selected.proofUrl} target="_blank" rel="noreferrer"><Eye size={15} /> Open payment proof</a>}<ErrorBox msg={err} /><label>Rejection reason (required for rejection)<textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></label><div className="row"><button className="btn primary" onClick={() => decide("approved")} disabled={busy}><CheckCircle2 size={15} /> Approve &amp; credit wallet</button><button className="btn danger" onClick={() => decide("rejected")} disabled={busy}><XCircle size={15} /> Reject</button><button className="btn ghost" onClick={() => decide("under_review")} disabled={busy}>Under review</button></div><p className="muted">Approval credits the passenger's wallet exactly once, records the ledger entry, and never happens automatically. The decision, reviewer and reason are stored in audit_logs.</p></div></Modal>}
    <h2>Wallet balances</h2>
    {dataError || dataLoading ? null : wallets.rows.length === 0 ? <Empty title="No wallet accounts yet" hint="Wallets are created when deposits are approved." /> : <DataTable minWidth={590}><table><thead><tr><th>Passenger</th><th>Balance</th><th>Updated</th></tr></thead><tbody>{[...wallets.rows].sort((a, b) => (Number(b.balance) || 0) - (Number(a.balance) || 0)).map((w) => <tr key={w.id}><td>{nameOf(w.id)}<small>{w.id}</small></td><td><b>{fmtZMW(w.balance || 0)}</b></td><td>{fmtDate(w.updatedAt)}</td></tr>)}</tbody></table></DataTable>}
  </div>;
}

/** Admin → Email delivery logs. Every send attempt recorded by the backend,
 *  with its provider message id and failure detail (sanitized server-side). */
export function AdminEmailLogs() {
  const logs = useCollection("email_deliveries", RECENT_PAGE);
  const { term, setTerm, filtered } = useSearch(logs.rows, ["recipient", "template", "subject"]);
  const [status, setStatus] = useState("all");
  const visible = filtered.filter((l) => status === "all" || String(l.status || "pending") === status);
  return <div className="page"><h1><Mail size={25} /> Email delivery logs</h1><p className="muted">Newest {logs.rows.length} delivery attempts, newest first. Statuses: pending → sent, or failed with the recorded reason.</p><ErrorBox msg={logs.error} onRetry={logs.retry} />
    <div className="row"><SearchInput value={term} onChange={setTerm} placeholder="Search recipient, template or subject" /><select value={status} onChange={(e) => setStatus(e.target.value)}><option value="all">All statuses</option>{["pending", "sent", "failed"].map((s) => <option key={s}>{s}</option>)}</select></div>
    {logs.loading ? <p className="muted" role="status">Loading email delivery logs…</p> : logs.error ? null : visible.length === 0 ? <Empty title="No email delivery records" hint="Every verification code, booking update and receipt records an attempt here." /> : <DataTable minWidth={1062}><table><thead><tr><th>Date</th><th>Recipient</th><th>Subject</th><th>Template</th><th>Status</th><th>Provider message id</th><th>Error</th></tr></thead><tbody>{[...visible].sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)).map((l) => <tr key={l.id}><td>{fmtDate(l.createdAt)}</td><td>{l.recipient || "—"}</td><td>{l.subject || "—"}</td><td>{l.template || "—"}</td><td><Badge tone={l.status === "sent" ? "success" : l.status === "failed" ? "danger" : "info"}>{l.status || "pending"}</Badge></td><td className="td-wrap">{l.providerMessageId || "—"}</td><td className="td-wrap">{l.error || "—"}</td></tr>)}</tbody></table></DataTable>}
    <EmailServiceTest />
  </div>;
}
