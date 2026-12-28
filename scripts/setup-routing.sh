#!/usr/bin/env bash
# Configure the primary routing provider key for CMT (names only are
# printed; the key itself is read interactively and never echoed).
#
#   ./scripts/setup-routing.sh
#
# Sets OPENROUTESERVICE_API_KEY in Firebase Secret Manager for the
# cmtCalculateRoute callable. For a Vercel deployment, set the same
# unprefixed variable in Vercel -> Project -> Settings -> Environment
# Variables (Production + Preview) and redeploy — the two hosts do not
# share variables. The key is OPTIONAL: without it routing runs on
# OSRM_BASE_URL (default: the public demo server) and, if that host cannot
# route either, on a key-free OSRM request made by the device itself — so a
# missing key never blocks a booking. Set OSRM_BASE_URL server-side to a
# self-hosted instance for production. The key lifts the fallback's fair-use
# limits and enables openrouteservice's cycling profile. Verify with:
#   node scripts/probe-routing.mjs
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v firebase >/dev/null 2>&1; then
  echo "firebase CLI not found. Install it, or set OPENROUTESERVICE_API_KEY" >&2
  echo "directly in Firebase Secret Manager and as a Vercel environment variable." >&2
  exit 1
fi

read -r -s -p "openrouteservice API key (input hidden): " ORS_KEY
echo
if [ -z "${ORS_KEY}" ]; then
  echo "No key entered; nothing changed." >&2
  exit 1
fi
printf '%s' "${ORS_KEY}" | firebase functions:secrets:set OPENROUTESERVICE_API_KEY
unset ORS_KEY
echo "Secret stored. Deploy functions (firebase deploy --only functions), set the"
echo "same variable on Vercel if api/route.js serves your deployment, redeploy,"
echo "then verify with: node scripts/probe-routing.mjs"
