#!/usr/bin/env bash
# CMT — insert Cloudinary credentials into Firebase Secret Manager.
#
# The cloud NAME (hpxm6znp) is public: it also goes on Vercel as
# VITE_CLOUDINARY_CLOUD_NAME. The API key/secret are backend-only: they are
# set here as Firebase secrets for the cmtCloudinarySign function and must
# never go into the frontend bundle (no VITE_ prefix), into Git, or into chat.
# (Alternative signer: the same pair as server-only, unprefixed variables
# on Vercel for api/cloudinary-sign.js — see .env.example section 2a.)
# (A single CLOUDINARY_URL=cloudinary://key:secret@cloud env var on the
# function is also parsed as a fallback — see functions/index.js.)
#
# Usage:
#   ./scripts/setup-cloudinary.sh            interactive (secret input hidden)
#   ./scripts/setup-cloudinary.sh --dry-run  preview masked, change nothing
#   ./scripts/setup-cloudinary.sh --check    verify secret names + print Vercel vars
#   ./scripts/setup-cloudinary.sh --yes      skip the confirmation prompt
# Non-interactive: CLOUDINARY_API_KEY=... CLOUDINARY_API_SECRET=... ./scripts/setup-cloudinary.sh --yes
# Overrides: FIREBASE_PROJECT (default cmt-97eeb), CLOUDINARY_CLOUD_NAME (default hpxm6znp)

set -euo pipefail

DRY_RUN=0
CHECK_ONLY=0
ASSUME_YES="${SETUP_CLOUDINARY_YES:-0}"
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --check) CHECK_ONLY=1 ;;
    --yes) ASSUME_YES=1 ;;
    *) echo "Unknown option: $arg (usage: setup-cloudinary.sh [--dry-run] [--check] [--yes])" >&2; exit 2 ;;
  esac
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
PROJECT="${FIREBASE_PROJECT:-cmt-97eeb}"
CLOUD_NAME_DEFAULT="hpxm6znp"
SIGN_ENDPOINT="https://us-central1-cmt-97eeb.cloudfunctions.net/cmtCloudinarySign"

mask() {
  local v="$1"
  if [ "${#v}" -le 6 ]; then echo "***"; else echo "${v:0:3}***${v: -3}"; fi
}

prompt_hidden() { # $1 = env var name, $2 = prompt label
  local var="$1" label="$2" value=""
  if [ -n "${!var:-}" ]; then return; fi
  if [ ! -t 0 ]; then
    echo "ERROR: set $var in the environment (stdin is not a terminal)." >&2
    exit 1
  fi
  read -rsp "$label: " value
  echo
  printf -v "$var" '%s' "$value"
}

firebase_ready() {
  command -v firebase >/dev/null 2>&1 && firebase projects:list --json >/dev/null 2>&1
}

if [ "$CHECK_ONLY" = 1 ]; then
  echo "CMT Cloudinary environment check — Firebase project: $PROJECT"
  echo "Frontend (Vercel, public values):"
  echo "  VITE_CLOUDINARY_CLOUD_NAME=${CLOUDINARY_CLOUD_NAME:-$CLOUD_NAME_DEFAULT}"
  echo "  VITE_CLOUDINARY_SIGN_ENDPOINT=$SIGN_ENDPOINT"
  echo "  Signed preset: CMT (applied by cmtCloudinarySign — no Vercel preset var needed)"
  status=0
  if firebase_ready; then
    for secret_name in CLOUDINARY_API_KEY CLOUDINARY_API_SECRET CLOUDINARY_CLOUD_NAME; do
      # secrets:get prints a table of versions and fails when the secret does not exist.
      if details="$(firebase functions:secrets:get "$secret_name" --project "$PROJECT" 2>&1)" && printf '%s' "$details" | grep -q ENABLED; then
        echo "OK      secret present: $secret_name (Secret Manager)"
      else
        echo "MISSING secret: $secret_name — run ./scripts/setup-cloudinary.sh"
        printf '%s\n' "$details" | grep -i error | sed 's/^/          /' || true
        status=1
      fi
    done
  else
    echo "SKIP    remote secret check (Firebase CLI missing or not logged in — run: firebase login)"
  fi
  if [ "$status" = 0 ]; then
    echo "Next: firebase deploy --only functions, set the two VITE_ vars on Vercel, redeploy Vercel, then test an upload. (Or skip Firebase secrets and set server-only CLOUDINARY_API_KEY/CLOUDINARY_API_SECRET on Vercel for api/cloudinary-sign.js.)"
  fi
  exit "$status"
fi

# --- gather values (env first, prompt otherwise) ---
if [ -z "${CLOUDINARY_CLOUD_NAME:-}" ]; then
  if [ -t 0 ]; then
    read -rp "Cloudinary cloud name [$CLOUD_NAME_DEFAULT]: " CLOUDINARY_CLOUD_NAME || true
  fi
  CLOUDINARY_CLOUD_NAME="${CLOUDINARY_CLOUD_NAME:-$CLOUD_NAME_DEFAULT}"
fi
prompt_hidden CLOUDINARY_API_KEY "Paste Cloudinary API key (hidden)"
prompt_hidden CLOUDINARY_API_SECRET "Paste Cloudinary API secret (hidden)"
if [ "${#CLOUDINARY_API_KEY}" -lt 8 ] || [ "${#CLOUDINARY_API_SECRET}" -lt 8 ]; then
  echo "ERROR: API key/secret look too short — copy the full values from Cloudinary Console → Settings → API Keys." >&2
  exit 1
fi

echo "Cloudinary setup — Firebase project: $PROJECT"
echo "  CLOUDINARY_CLOUD_NAME = $CLOUD_NAME_DEFAULT -> Secret Manager (also public VITE_ var)"
echo "  CLOUDINARY_API_KEY    = $(mask "$CLOUDINARY_API_KEY") -> Secret Manager"
echo "  CLOUDINARY_API_SECRET = $(mask "$CLOUDINARY_API_SECRET") -> Secret Manager"
echo "Key/secret are backend-only: never in the frontend bundle (no VITE_ prefix)."

if [ "$DRY_RUN" = 1 ]; then
  echo "[dry-run] Would run:"
  echo "  firebase functions:secrets:set CLOUDINARY_CLOUD_NAME --project $PROJECT"
  echo "  firebase functions:secrets:set CLOUDINARY_API_KEY --project $PROJECT"
  echo "  firebase functions:secrets:set CLOUDINARY_API_SECRET --project $PROJECT"
  exit 0
fi

if [ "$ASSUME_YES" != 1 ]; then
  read -rp "Apply these to Firebase project $PROJECT? [y/N] " answer
  case "$answer" in y|Y|yes|YES) ;; *) echo "Aborted — nothing changed."; exit 1 ;; esac
fi

if ! command -v firebase >/dev/null 2>&1; then
  echo "ERROR: Firebase CLI not found. Install it (npm i -g firebase-tools) and run: firebase login" >&2
  exit 1
fi
if ! firebase projects:list --json >/dev/null 2>&1; then
  echo "ERROR: not logged in to Firebase (or project $PROJECT not found). Run: firebase login" >&2
  exit 1
fi

printf '%s' "$CLOUDINARY_CLOUD_NAME" | firebase functions:secrets:set CLOUDINARY_CLOUD_NAME --project "$PROJECT"
printf '%s' "$CLOUDINARY_API_KEY" | firebase functions:secrets:set CLOUDINARY_API_KEY --project "$PROJECT"
printf '%s' "$CLOUDINARY_API_SECRET" | firebase functions:secrets:set CLOUDINARY_API_SECRET --project "$PROJECT"
unset CLOUDINARY_API_KEY CLOUDINARY_API_SECRET

cat <<NEXT

Next steps:
  1. Deploy Functions:   firebase deploy --only functions
  2. On Vercel set the PUBLIC frontend vars (Production + Preview), then redeploy:
       VITE_CLOUDINARY_CLOUD_NAME=$CLOUDINARY_CLOUD_NAME
       VITE_CLOUDINARY_SIGN_ENDPOINT=$SIGN_ENDPOINT
     Signed uploads automatically apply the "CMT" preset (Signed) via the
     sign function — do not set VITE_CLOUDINARY_UPLOAD_PRESET=CMT on Vercel.
  3. Test an upload in the deployed app (profile photo or payment proof).
     Failures show as "Cloudinary signed uploads are not configured" in the
     Functions logs until the secrets above are set and deployed.
NEXT
