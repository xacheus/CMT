# CMT — Chama Mobility Transport

**Every Ride. One Platform.**

CMT is a responsive ride-hailing and parcel-delivery platform for Chama, Zambia, with passenger, driver, and administrator applications sharing one Firebase backend. The interface uses the supplied CMT logo/wordmark and a navy/orange design system with Lucide SVG icons.

## Included applications

- **Passenger:** email/password, email sign-in links, phone OTP, password reset, email verification, profile/photo management, saved addresses, live maps, place search, route/distance estimates, car/moto/bicycle booking, delivery booking, trip tracking, private trip PINs, ratings, manual payments, wallet top-ups, support, complaints, and notifications.
- **Driver:** application and Cloudinary verification documents, vehicle details, approval workflow, online/offline availability, live location sharing only while online, incoming requests, accept/reject, arrival and PIN-verified trip states, completion, delivery handoff, earnings reports, and withdrawal requests.
- **Administrator:** live role-based dashboard, user/role/status management, driver and vehicle review, ride/delivery management, manual payment verification, proof review, refunds, wallet top-up crediting, withdrawals, pricing, payment instructions, service areas, broadcasts, Cloudinary banners, reports/CSV export, support, and immutable audit logs.

## Architecture

- React 18 + Vite, React Router, route-level lazy loading.
- Firebase Authentication, Cloud Firestore, and Firebase Cloud Messaging.
- **Firebase Storage is not imported or initialized anywhere in the application.** All media uses Cloudinary.
- Cloudinary signed uploads/deletes through a trusted Cloud Function. An unsigned preset is available only as an alternative for non-sensitive media.
- Google Maps/Places/Directions when `VITE_GOOGLE_MAPS_API_KEY` is configured. OpenStreetMap/Leaflet, Nominatim, and OSRM provide real fallback search/routing; a labelled straight-line estimate is used only if routing is unavailable.
- Firestore transactions and security rules protect booking locks, request acceptance, state transitions, PIN verification, roles, and financial decisions.
- `users/{firebaseAuthUid}` is the sole source of role/status authorization. `onSnapshot` updates access live when an administrator changes a role.

### Performance and data usage

- Firestore uses IndexedDB persistent caching where supported, with an in-memory fallback. Cached profiles are **not** treated as verified authorization: protected pages wait for a fresh server profile, and reconnecting refreshes it so stale admin roles cannot be used offline.
- Place and route lookups use short-lived in-memory TTL caches and share duplicate requests. OSRM requests simplified geometry; data-saver/2G connections request less geometry and smaller map output.
- Driver GPS updates are throttled to 30 seconds (60 seconds in data-saver mode), with movement thresholds and lower-power GPS settings. Location sharing still stops when the driver goes offline.
- Delivery PINs are read individually only for listed deliveries instead of listening to the whole collection. Landing promotions and saved addresses use one-time reads; active bookings, payments, notifications, and roles remain live where needed.
- Maps reuse layers and pan instead of recreating on every center update. Browser data-saver mode pauses map tiles while retaining map selection. Supplied branding is served as optimized WebP assets, and below-the-fold images use lazy loading.
- FCM and its SDK are loaded only after the user explicitly enables push notifications.

## Run locally

```bash
cp .env.example .env
npm install
npm run dev
```

The dev server binds to `0.0.0.0:5173` and accepts the Arena preview host. Create a production build with:

```bash
npm run build
npm run preview
```

`.env` is ignored. Do not commit Cloudinary secrets or Firebase service-account credentials.

## Firebase setup

The supplied web configuration is centralized in `src/lib/firebase.js` and can also be supplied through the `VITE_FIREBASE_*` variables in `.env.example`.

1. In Firebase Console, enable **Email/Password**, **Phone**, and **Email link** authentication providers as needed.
2. Create a Cloud Firestore database in a region appropriate for Zambia/users.
3. Add the local, Firebase Hosting, and Vercel domains to Authentication → Settings → Authorized domains. Add any custom pilot domain as well.
4. Deploy the rules and indexes:

   ```bash
   firebase deploy --only firestore
   ```

5. Deploy the trusted functions:

   ```bash
   firebase deploy --only functions
   ```

### First administrator

There is deliberately no hardcoded administrator email or self-assignable admin role. Create a normal Firebase user, copy its UID, then either set `users/{uid}.role` to `admin` in Firebase Console or run the trusted bootstrap script with a service account:

```bash
GOOGLE_APPLICATION_CREDENTIALS=/secure/path/service-account.json \
  node functions/bootstrapAdmin.js <firebase-auth-uid>
```

Only an existing active administrator can subsequently change roles. Changing `user → admin` grants access on the next Firestore snapshot; changing `admin → user` immediately revokes it.

## Cloudinary

For the recommended signed flow, configure these **frontend** values (no secret):

```dotenv
VITE_CLOUDINARY_CLOUD_NAME=your_cloud_name
VITE_CLOUDINARY_SIGN_ENDPOINT=https://us-central1-cmt-97eeb.cloudfunctions.net/cmtCloudinarySign
```

Configure the following in the Functions environment/secrets, never in `src`:

```bash
firebase functions:secrets:set CLOUDINARY_CLOUD_NAME
firebase functions:secrets:set CLOUDINARY_API_KEY
firebase functions:secrets:set CLOUDINARY_API_SECRET
```

Set `CMT_ALLOWED_ORIGINS` in the Functions environment to a comma-separated list of additional pilot origins if needed. The function also accepts the configured Vercel/Arena preview origins and verifies a Firebase ID token on every signed request.

Uploads are limited to 10 MB images/raw files and organized as `cmt/{passengers|drivers|vehicles|verification|deliveries|payments|banners}` with per-user subfolders where applicable. The frontend shows progress and success/failure feedback, stores Cloudinary URLs/public IDs in Firestore, and supports profile-photo replacement/deletion. `optimized()` applies Cloudinary width/quality/format transformations.

An unsigned preset can be used instead with `VITE_CLOUDINARY_UPLOAD_PRESET`, but signed uploads are required for sensitive verification and payment documents.

## Maps and push notifications

- Set `VITE_GOOGLE_MAPS_API_KEY` for Google Maps, Places, and Directions. Without it, the app uses the OpenStreetMap fallback.
- Set `VITE_FCM_VAPID_KEY` and enable Cloud Messaging in Firebase. The passenger/driver/admin Notifications page has an explicit **Enable push** opt-in. `public/firebase-messaging-sw.js` handles background messages.
- FCM is optional; in-app Firestore notifications work without it.

## Vercel

`vercel.json` serves static files first and uses the SPA fallback for application routes. Add the same non-secret `VITE_*` values as Vercel environment variables and deploy:

```bash
vercel --prod
```

## Data and security notes

Collections include `users`, `drivers`, `vehicles`, `bookings`, `deliveries`, `driver_locations`, `payments`, `wallets`, `wallet_transactions`, `withdrawals`, `ratings`, `notifications`, `support_tickets`, `complaints`, `promotions`, `pricing_rules`, `service_areas`, `payment_settings`, `audit_logs`, plus private `booking_pins`/`delivery_pins` and duplicate-prevention lock collections.

- Users cannot assign their own admin role or change their own role/status except soft-deleting their account.
- Full driver identity/payment documents are readable only by that driver and admins.
- PINs are stored in owner/admin-only documents. Drivers submit an attempt; Firestore rules compare it with the private PIN before allowing trip start/delivery completion.
- Manual payments always start `pending`; only an administrator can approve/reject/refund them. Financial actions create audit records and notifications.
- Wallet top-ups are credited once on approval. Refunds either credit a trip refund or reverse a top-up appropriately.
- Account deletion is a soft delete for audit safety: the profile is blocked and the user is signed out.
- No payment gateway is called automatically. Mobile-money instructions must contain real administrator-configured merchant details.

## Validation performed

- `npm run build` — production bundle succeeds with route-level code splitting.
- `node --check functions/index.js` and `node --check functions/bootstrapAdmin.js` — backend syntax checks succeed.
- Vite preview host, service worker, and optimized WebP branding responses return HTTP 200.
- Cache deduplication/TTL and network-helper utility checks pass.
- Static checks confirm no Firebase Storage imports and no Cloudinary API secret in frontend code.

A Firebase CLI dry-run cannot authenticate in this sandbox, and no Firestore emulator/Java runtime is available here. Therefore live Firebase data workflows still need to be exercised after connecting Firebase credentials. Use the following pilot checklist against the deployed project or a local emulator:

1. Register/login with email, email link, and phone OTP; reset a password.
2. Change a Firestore user role `user → admin → user` and verify immediate access changes.
3. Register/review/approve a driver; verify only approved online drivers appear.
4. Book a ride, accept/reject requests, update location, verify the PIN, complete, and rate.
5. Book/track a delivery through recipient PIN confirmation.
6. Upload/replace/delete Cloudinary media and inspect progress/errors.
7. Submit manual payments/top-ups; approve, reject, and refund them as an admin.
8. Verify notifications, audit logs, CSV reports, mobile layouts, offline state, and security-rule denials.
