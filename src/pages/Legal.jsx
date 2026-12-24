import { Link } from "react-router-dom";
import { CONTACT_EMAIL, CONTACT_PHONE } from "../lib/env.js";

// These pages describe what the code does today. Update them, UPDATED, and
// TERMS_VERSION in Auth.jsx together when data use or charges change.
const UPDATED = "23 December 2026";
const EMAIL = CONTACT_EMAIL, PHONE = CONTACT_PHONE;

const Contact = () => <p>Send a request from <Link to="/support">Support</Link> after signing in{EMAIL && <>, email <a href={`mailto:${EMAIL}`}>{EMAIL}</a></>}{PHONE && <>, or call <a href={`tel:${PHONE}`}>{PHONE}</a></>}.</p>;
const Page = ({ title, children }) => <div className="page legal"><h1>{title}</h1><p className="muted">CMT — Chama Mobility Transport, Chama, Zambia · Last updated {UPDATED}</p><div className="card">{children}</div></div>;

export function PrivacyPage() {
  return <Page title="Privacy policy">
    <p>This policy explains what personal data CMT collects, why, who sees it, and your rights under Zambia's Data Protection Act No. 3 of 2021.</p>
    <h2>What we collect</h2>
    <ul>
      <li><b>Everyone:</b> name, email, phone number, a profile photo if you add one, and support messages you send.</li>
      <li><b>Passengers and senders:</b> pickup and destination locations, saved addresses, trips, deliveries, ratings, payment references and proof-of-payment photos.</li>
      <li><b>Parcel recipients:</b> the name and phone number the sender gives us, and a parcel photo if one is added.</li>
      <li><b>Drivers:</b> national ID number, driving licence, vehicle and insurance details, photos of documents and vehicle, emergency contact, payout account, and live location while you are online.</li>
    </ul>
    <p>We do not collect card numbers or mobile money PINs. Never send them to us.</p>
    <h2>Why we use it</h2>
    <ul>
      <li>To run your trips, deliveries, payments and account.</li>
      <li>To check that drivers are who they say they are.</li>
      <li>To handle support requests, complaints, disputes and fraud.</li>
      <li>To send service messages such as codes, receipts and trip updates, and CMT announcements.</li>
    </ul>
    <p>We use your data because you agreed to it when you signed up. You can withdraw that agreement by deleting your account.</p>
    <h2>Who sees it</h2>
    <ul>
      <li><b>Approved drivers</b> see the name, phone number, pickup and destination on requests waiting for a driver, so they can accept them.</li>
      <li><b>Passengers</b> see their driver's name, phone number, photo, number plate and live location. Signed-in users can see the map position of online drivers.</li>
      <li><b>CMT administrators</b> see account, trip, payment and driver verification records.</li>
      <li><b>Service providers</b> process data for us under contract: secure cloud hosting and records for your account and trips, encrypted media storage for photos and documents, transactional email delivery for codes and receipts, and mapping services for place search and routes (which receive the locations you search or travel between).</li>
    </ul>
    <p>These providers store or process data on servers outside Zambia. We do not sell personal data.</p>
    <h2>How long we keep it</h2>
    <p>We keep data for as long as it is needed for the purposes above, and for at least one year after that, as the Act requires. Deleting your account blocks it straight away. Trip, payment and audit records are kept for that period.</p>
    <h2>Your rights</h2>
    <p>You can ask us to confirm what we hold about you and give you a copy, correct it, erase it, restrict its use, move it to another service, or tell you who received it. You can also object to how we use it, including for marketing. You can change most details yourself on your account page.</p>
    <Contact />
    <p>If you are not satisfied, you can complain to the Office of the Data Protection Commissioner of Zambia.</p>
    <h2>Security</h2>
    <p>Access rules limit each record to the people who need it, and administrator payment decisions are logged. If a breach puts your data at risk, we will report it as the Act requires.</p>
  </Page>;
}

export function TermsPage() {
  return <Page title="Terms of service">
    <p>These terms apply when you use CMT to book a ride, send a parcel, or work as a driver or courier. By creating an account you agree to them and to the <Link to="/privacy">privacy policy</Link>.</p>
    <h2>Your account</h2>
    <p>Give correct details and keep your password private. CMT may suspend accounts used for fraud, abuse or unsafe behaviour.</p>
    <h2>Rides</h2>
    <ul>
      <li>The fare is shown before you confirm. It is based on the distance, time and prices at that moment, and does not change after you book.</li>
      <li><b>Waiting:</b> the first minutes after your driver arrives are free. After that a charge per minute is added until the trip starts. The free minutes and the charge are shown before you book.</li>
      <li><b>Cancelling:</b> it is free until a driver accepts. After that a cancellation fee applies and is added to your next ride. You cannot cancel in the app once the trip has started.</li>
      <li>Give your trip PIN to the driver only when you are getting into the vehicle, and check the number plate first.</li>
    </ul>
    <h2>Deliveries</h2>
    <ul>
      <li>You can cancel for free until a courier accepts.</li>
      <li>Describe the parcel truthfully. Do not send anything illegal or dangerous.</li>
      <li>Give the delivery PIN only to the recipient. Entering it confirms that the parcel was handed over.</li>
    </ul>
    <h2>Payments and wallet</h2>
    <ul>
      <li>You can pay in cash, by mobile money or bank transfer, or from your CMT wallet. A CMT administrator checks each payment before it is marked as paid.</li>
      <li>Wallet payments are taken from your balance when they are approved.</li>
      <li>Approved refunds for rides and deliveries are paid into your CMT wallet.</li>
    </ul>
    <h2>Drivers and couriers</h2>
    <ul>
      <li>You must be approved by CMT and keep a valid licence, insurance and roadworthy vehicle where the law requires them.</li>
      <li>CMT charges a commission on each fare. On cash jobs you keep the cash and the commission is taken from your CMT balance, which can go below zero. You must pay CMT any amount owed.</li>
      <li>Earlier cancellation fees that you collect with a cash fare belong to CMT and are taken from your balance.</li>
      <li>Withdrawals are checked by an administrator and cannot exceed your balance.</li>
      <li>Use passenger and recipient details only to complete the job.</li>
    </ul>
    <h2>Problems and complaints</h2>
    <Contact />
    <p>In an emergency, contact the emergency services first.</p>
    <h2>Changes and law</h2>
    <p>We will post changes on this page with a new date. The laws of Zambia apply to these terms, and nothing here removes rights you have under them.</p>
  </Page>;
}
