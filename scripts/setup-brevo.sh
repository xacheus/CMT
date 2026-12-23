#!/usr/bin/env bash
# CMT — insert Brevo variables into the Firebase Functions environment.
#
# What this does:
#   1. Sets BREVO_API_KEY in Firebase Secret Manager (project cmt-97eeb).
#   2. Generates a random CMT_OTP_PEPPER and sets it in Secret Manager.
#   3. Writes ONLY the non-secret sender params (BREVO_SENDER_EMAIL /
#      BREVO_SENDER_NAME) into the git-ignored functions/.env, which
#      `firebase deploy` bakes into the function configuration.
# It never prints the secret values.
#
# What this deliberately does NOT do: put anything on Vercel. The Vercel
# deployment is a static Vite build that only reads VITE_* variables, and
# anything VITE_-prefixed ends up in the public bundle. Brevo credentials
# belong to Firebase Functions only (see EMAIL_SETUP.md).
#
# Usage:
#   ./scripts/setup-brevo.sh              interactive (secret input hidden)
#   ./scripts/setup-brevo.sh --dry-run    preview masked values, change nothing
#   ./scripts/setup-brevo.sh --yes        skip the confirmation prompt
#   ./scripts/setup-brevo.sh --pepper-only  generate + set only CMT_OTP_PEPPER
#   ./scripts/setup-brevo.sh --check        verify sender vars (+ secret names if logged in)
# Non-interactive: BREVO_API_KEY=... BREVO_SENDER_EMAIL=... ./scripts/setup-brevo.sh --yes
# Overrides: FIREBASE_PROJECT (default cmt-97eeb), CMT_OTP_PEPPER (default: generated)

set -euo pipefail

DRY_RUN=0
PEPPER_ONLY=0
CHECK_ONLY=0
ASSUME_YES="${SETUP_BREVO_YES:-0}"
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --check) CHECK_ONLY=1 ;;
    --pepper-only) PEPPER_ONLY=1 ;;
    --yes) ASSUME_YES=1 ;;
    *) echo "Unknown option: $arg (usage: setup-brevo.sh [--dry-run] [--check] [--pepper-only] [--yes])" >&2; exit 2 ;;
  esac
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
PROJECT="${FIREBASE_PROJECT:-cmt-97eeb}"
SENDER_NAME_DEFAULT="CMT — Chama Mobility Transport"

if [ "$CHECK_ONLY" = 1 ]; then
  echo "CMT Brevo environment check — Firebase project: $PROJECT"
  status=0
  sender_email=""
  sender_name=""
  if [ -f "functions/.env" ]; then
    line="$(grep -E '^BREVO_SENDER_EMAIL=' functions/.env | tail -1 || true)"
    sender_email="${line#BREVO_SENDER_EMAIL=}"
    sender_email="${sender_email%\"}"; sender_email="${sender_email#\"}"
    sender_email="${sender_email%$'\r'}"
    line="$(grep -E '^BREVO_SENDER_NAME=' functions/.env | tail -1 || true)"
    sender_name="${line#BREVO_SENDER_NAME=}"
    sender_name="${sender_name%\"}"; sender_name="${sender_name#\"}"
    sender_name="${sender_name%$'\r'}"
  else
    echo "MISSING functions/.env — run ./scripts/setup-brevo.sh (or copy functions/.env.example) and set the sender vars."
    status=1
  fi
  if [ -z "$sender_email" ]; then
    echo "MISSING BREVO_SENDER_EMAIL in functions/.env"
    if [ -n "${BREVO_SENDER_EMAIL:-}" ]; then
      echo "  (it is set in your current shell environment, but firebase deploy reads functions/.env — run the setup script to persist it there)"
    fi
    status=1
  elif ! printf '%s' "$sender_email" | grep -Eq '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'; then
    echo "INVALID BREVO_SENDER_EMAIL='$sender_email' in functions/.env"
    status=1
  else
    echo "OK      BREVO_SENDER_EMAIL = $sender_email (functions/.env)"
  fi
  if [ -z "$sender_name" ]; then
    echo "NOTE    BREVO_SENDER_NAME not set — code default applies: $SENDER_NAME_DEFAULT"
  else
    echo "OK      BREVO_SENDER_NAME  = $sender_name (functions/.env)"
  fi
  if command -v firebase >/dev/null 2>&1 && firebase projects:list --json >/dev/null 2>&1; then
    for secret_name in BREVO_API_KEY CMT_OTP_PEPPER; do
      # secrets:get prints a table of versions and fails when the secret does not exist.
      if details="$(firebase functions:secrets:get "$secret_name" --project "$PROJECT" 2>&1)" && printf '%s' "$details" | grep -q ENABLED; then
        echo "OK      secret present: $secret_name (Secret Manager)"
      else
        echo "MISSING secret: $secret_name — run ./scripts/setup-brevo.sh"
        printf '%s\n' "$details" | grep -i error | sed 's/^/          /' || true
        status=1
      fi
    done
  else
    echo "SKIP    remote secret check (Firebase CLI missing or not logged in — run: firebase login)"
  fi
  if [ "$status" = 0 ]; then
    echo "Sender configuration present. Next: firebase deploy --only functions, then Admin dashboard -> Security -> Send Brevo test email."
  fi
  exit "$status"
fi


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

# --- gather values (env first, prompt otherwise) ---
if [ "$PEPPER_ONLY" = 0 ]; then
prompt_hidden BREVO_API_KEY "Paste your Brevo API key (hidden)"
if [ "${#BREVO_API_KEY}" -lt 10 ]; then
  echo "ERROR: BREVO_API_KEY looks too short — paste the full key from Brevo (Settings → SMTP & API → API Keys)." >&2
  exit 1
fi

if [ -z "${BREVO_SENDER_EMAIL:-}" ]; then
  if [ ! -t 0 ]; then echo "ERROR: set BREVO_SENDER_EMAIL in the environment." >&2; exit 1; fi
  read -rp "Brevo sender email (must be verified in Brevo): " BREVO_SENDER_EMAIL
fi
if ! printf '%s' "$BREVO_SENDER_EMAIL" | grep -Eq '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'; then
  echo "ERROR: BREVO_SENDER_EMAIL='$BREVO_SENDER_EMAIL' is not a valid email address." >&2
  exit 1
fi

if [ -z "${BREVO_SENDER_NAME:-}" ]; then
  if [ -t 0 ]; then
    read -rp "Sender display name [$SENDER_NAME_DEFAULT]: " BREVO_SENDER_NAME || true
  fi
  BREVO_SENDER_NAME="${BREVO_SENDER_NAME:-$SENDER_NAME_DEFAULT}"
fi
fi # PEPPER_ONLY gathering

if [ -z "${CMT_OTP_PEPPER:-}" ]; then
  CMT_OTP_PEPPER="$(openssl rand -hex 32)"
  PEPPER_SOURCE="generated (openssl rand -hex 32)"
else
  PEPPER_SOURCE="from environment"
fi

# --- show the plan (masked) and confirm ---
echo "Brevo environment setup — Firebase project: $PROJECT"
if [ "$PEPPER_ONLY" = 0 ]; then
  echo "  BREVO_API_KEY       = $(mask "$BREVO_API_KEY")  -> Secret Manager"
fi
echo "  CMT_OTP_PEPPER      = $(mask "$CMT_OTP_PEPPER")  -> Secret Manager ($PEPPER_SOURCE)"
if [ "$PEPPER_ONLY" = 1 ]; then
  echo "  NOTE: this REPLACES any existing pepper. Outstanding OTP codes (10-minute expiry) become invalid; users request new ones."
fi
if [ "$PEPPER_ONLY" = 0 ]; then
  echo "  BREVO_SENDER_EMAIL  = $BREVO_SENDER_EMAIL  -> functions/.env"
  echo "  BREVO_SENDER_NAME   = $BREVO_SENDER_NAME  -> functions/.env"
fi
echo "Nothing is written to Vercel."

if [ "$DRY_RUN" = 1 ]; then
  echo "[dry-run] Would run:"
  if [ "$PEPPER_ONLY" = 0 ]; then
    echo "  firebase functions:secrets:set BREVO_API_KEY --project $PROJECT"
  fi
  echo "  firebase functions:secrets:set CMT_OTP_PEPPER --project $PROJECT"
  if [ "$PEPPER_ONLY" = 0 ]; then
    echo "  write BREVO_SENDER_EMAIL/BREVO_SENDER_NAME to functions/.env"
  fi
  exit 0
fi

if [ "$ASSUME_YES" != 1 ]; then
  read -rp "Apply these to Firebase project $PROJECT? [y/N] " answer
  case "$answer" in y|Y|yes|YES) ;; *) echo "Aborted — nothing changed."; exit 1 ;; esac
fi

# --- prerequisites ---
if ! command -v firebase >/dev/null 2>&1; then
  echo "ERROR: Firebase CLI not found. Install it (npm i -g firebase-tools) and run: firebase login" >&2
  exit 1
fi
if ! firebase projects:list --json >/dev/null 2>&1; then
  echo "ERROR: not logged in to Firebase (or project $PROJECT not found). Run: firebase login" >&2
  exit 1
fi

# --- set secrets (values piped via stdin, never echoed, never in argv) ---
if [ "$PEPPER_ONLY" = 0 ]; then
  printf '%s' "$BREVO_API_KEY" | firebase functions:secrets:set BREVO_API_KEY --project "$PROJECT"
fi
printf '%s' "$CMT_OTP_PEPPER" | firebase functions:secrets:set CMT_OTP_PEPPER --project "$PROJECT"
unset BREVO_API_KEY CMT_OTP_PEPPER

# --- write non-secret sender params to functions/.env (git-ignored) ---
if [ "$PEPPER_ONLY" = 0 ]; then
  ENV_FILE="functions/.env"
  touch "$ENV_FILE"
  TMP_FILE="$(mktemp)"
  grep -vE '^(BREVO_SENDER_EMAIL|BREVO_SENDER_NAME)=' "$ENV_FILE" > "$TMP_FILE" || true
  { cat "$TMP_FILE"; printf 'BREVO_SENDER_EMAIL=%s\nBREVO_SENDER_NAME=%s\n' "$BREVO_SENDER_EMAIL" "$BREVO_SENDER_NAME"; } > "$ENV_FILE"
  rm -f "$TMP_FILE"
  chmod 600 "$ENV_FILE"
  echo "Wrote sender params to $ENV_FILE (git-ignored; contains no secrets)."
else
  echo "Pepper-only mode: functions/.env unchanged."
fi

cat <<'NEXT'

Next steps:
  1. Deploy Functions:   firebase deploy --only functions
  2. Verify end-to-end:  sign in to CMT as admin → Admin dashboard → Security
                         → "Send Brevo test email to me"
  3. Check the test email arrives, Brevo logs show the send, and the
     Firestore email_deliveries document flips pending -> sent.
NEXT
