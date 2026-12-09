#!/usr/bin/env bash
# Uploads the static export (out/) to the Hostinger document root of https://dr-osmanshaker.com
# over SSH/rsync, in three ordered phases, adapted from the Waleed Mousa deployment:
#
#   phase 1  assets: /_next/ (hashed scripts, styles, fonts and their .htaccess), /media/,
#            /og/, icons; everything a page may reference, so it is in place first
#   phase 2  content: pages (.html), navigation data (.txt), sitemap.xml, robots.txt,
#            cms-build.json
#   phase 3  /.htaccess alone, last, once everything it routes to is in place
#
# Each phase uploads an explicit list of files computed from out/ (every file is in exactly one
# list, checked below). Files are never deleted on the server: there is no --delete (or any
# equivalent) here; pages still open in a browser keep finding the hashed files they load, and a
# bad build can never wipe the site. Each file is written to a temporary name and renamed by
# rsync, and `set -e` stops at the first failed phase, so a later phase never runs after a
# failure.
#
# Usage:
#   deploy-release.sh --plan <out dir>   show the three phases; no network, no secrets
#   deploy-release.sh <out dir>          deploy (all of the following are required)
#
# Environment for a deploy: HOSTINGER_SSH_HOST, HOSTINGER_SSH_PORT, HOSTINGER_SSH_USER,
# HOSTINGER_SSH_KEY (private key text), HOSTINGER_DOCUMENT_ROOT; DEPLOY_DRY_RUN=1 makes rsync
# list what it would change without writing anything. SSH_BIN, RSYNC_BIN, SSH_KEYSCAN_BIN and
# SSH_KEYGEN_BIN replace the real tools in the tests.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
load_pins

PLAN_ONLY=0
if [ "${1:-}" = "--plan" ]; then
  PLAN_ONLY=1
  shift
fi
OUT_DIR="${1:?usage: deploy-release.sh [--plan] <out dir>}"
OUT_DIR="${OUT_DIR%/}"
[ -d "$OUT_DIR" ] || deploy_die "$OUT_DIR is not a directory."

# ---- The export must be complete, public-only and built for this domain ----------------------

for file in index.html 404.html .htaccess _next/static/.htaccess sitemap.xml robots.txt cms-build.json; do
  [ -f "$OUT_DIR/$file" ] || deploy_die "$OUT_DIR/$file is missing: not a complete static export (npm run build:export)."
done
for dir in admin api cms-media _admin _api _cms-media; do
  [ ! -e "$OUT_DIR/$dir" ] || deploy_die "$OUT_DIR/$dir exists: server-only routes must never be uploaded."
done
if [ -n "$(find "$OUT_DIR" -type l -print -quit)" ]; then
  deploy_die "$OUT_DIR contains symbolic links; refusing to upload them."
fi
FIRST_LOC="$(grep -o '<loc>[^<]*</loc>' "$OUT_DIR/sitemap.xml" | head -n1 | sed -e 's/<loc>//' -e 's#</loc>##')"
case "$FIRST_LOC" in
  "$DEPLOY_SITE_ORIGIN"/*) ;;
  *) deploy_die "the export was built for another address (sitemap starts with '$FIRST_LOC', expected $DEPLOY_SITE_ORIGIN/)." ;;
esac

# ---- The three phases ----------------------------------------------------------------------------

WORK="$(mktemp -d)"
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

(cd "$OUT_DIR" && find . -type f -printf '%P\t%s\n') | LC_ALL=C sort > "$WORK/files.tsv"
: > "$WORK/phase1.list"
: > "$WORK/phase2.list"
: > "$WORK/phase3.list"
awk -F'\t' -v dir="$WORK" '
  {
    path = $1
    if (path == "" || path ~ /^\// || path ~ /(^|\/)\.\.(\/|$)/ || path ~ /\r/) { print "unexpected file name: " path > "/dev/stderr"; bad = 1; next }
    if (path == ".htaccess") phase = 3
    else if (path ~ /^_next\//) phase = 1
    else if (path ~ /\.(html|txt|xml|json|webmanifest)$/) phase = 2
    else phase = 1
    print path > (dir "/phase" phase ".list")
    count[phase]++
    bytes[phase] += $2
  }
  END {
    for (p = 1; p <= 3; p++) printf "%d %d %d\n", p, count[p] + 0, bytes[p] + 0 > (dir "/summary")
    exit bad
  }
' "$WORK/files.tsv" || deploy_die "the export contains file names that cannot be uploaded safely."

TOTAL="$(wc -l < "$WORK/files.tsv")"
LISTED="$(cat "$WORK/phase1.list" "$WORK/phase2.list" "$WORK/phase3.list" | wc -l)"
[ "$TOTAL" -eq "$LISTED" ] || deploy_die "the three phases list $LISTED files, the export has $TOTAL."
[ -z "$(cat "$WORK/phase1.list" "$WORK/phase2.list" "$WORK/phase3.list" | LC_ALL=C sort | uniq -d)" ] || deploy_die "a file is listed in two phases."
[ "$(cat "$WORK/phase3.list")" = ".htaccess" ] || deploy_die "phase 3 must contain /.htaccess only."
grep -qx 'index.html' "$WORK/phase2.list" && grep -qx '404.html' "$WORK/phase2.list" || deploy_die "phase 2 must contain the pages."
! grep -qx '.htaccess' "$WORK/phase1.list" "$WORK/phase2.list" || deploy_die "/.htaccess must only be uploaded last."

PHASE_LABELS=("" "assets" "content" ".htaccess")
deploy_log "upload plan for $OUT_DIR ($TOTAL files):"
while read -r phase count bytes; do
  awk -v p="$phase" -v l="${PHASE_LABELS[$phase]}" -v c="$count" -v b="$bytes" \
    'BEGIN { printf "[deploy]   phase %d/3 %-9s %5d files  %8.1f MB\n", p, l, c, b / 1048576 }'
done < "$WORK/summary"

if [ "$PLAN_ONLY" = "1" ]; then
  exit 0
fi

# ---- Deployment settings ------------------------------------------------------------------------

: "${HOSTINGER_SSH_HOST:?HOSTINGER_SSH_HOST is not set}"
: "${HOSTINGER_SSH_PORT:?HOSTINGER_SSH_PORT is not set}"
: "${HOSTINGER_SSH_USER:?HOSTINGER_SSH_USER is not set}"
: "${HOSTINGER_SSH_KEY:?HOSTINGER_SSH_KEY is not set}"
: "${HOSTINGER_DOCUMENT_ROOT:?HOSTINGER_DOCUMENT_ROOT is not set}"
require_pins
check_ssh_target
check_document_root "$HOSTINGER_DOCUMENT_ROOT"
ROOT="$HOSTINGER_DOCUMENT_ROOT"

SSH_BIN="${SSH_BIN:-ssh}"
RSYNC_BIN="${RSYNC_BIN:-rsync}"
CONNECT_TIMEOUT="${CONNECT_TIMEOUT:-15}"
command -v "$SSH_BIN" >/dev/null 2>&1 || deploy_die "ssh is not installed."
command -v "$RSYNC_BIN" >/dev/null 2>&1 || deploy_die "rsync is not installed."

# The private key only ever exists in this run's temporary folder (removed on exit).
KEY_FILE="$WORK/id_deploy"
(umask 077 && printf '%s\n' "$HOSTINGER_SSH_KEY" | tr -d '\r' > "$KEY_FILE")
grep -q -- '-----BEGIN [A-Z ]*PRIVATE KEY-----' "$KEY_FILE" || deploy_die "HOSTINGER_SSH_KEY does not look like a private key."

export KNOWN_HOSTS_FILE="$WORK/known_hosts"
export HOSTINGER_SSH_HOST HOSTINGER_SSH_PORT CONNECT_TIMEOUT
bash "$DEPLOY_DIR/verify-host-key.sh"

SSH_OPTIONS="-p $HOSTINGER_SSH_PORT -i $KEY_FILE -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$KNOWN_HOSTS_FILE -o GlobalKnownHostsFile=/dev/null -o ConnectTimeout=$CONNECT_TIMEOUT -o ServerAliveInterval=15 -o LogLevel=ERROR"
for part in "$SSH_BIN" "$KEY_FILE" "$KNOWN_HOSTS_FILE"; do
  [[ "$part" != *[[:space:]]* ]] || deploy_die "paths used for ssh must not contain spaces."
done
TARGET="$HOSTINGER_SSH_USER@$HOSTINGER_SSH_HOST"

deploy_log "checking the document root on the server"
# shellcheck disable=SC2086 # SSH_OPTIONS is a list of plain words (checked above)
RESOLVED="$("$SSH_BIN" $SSH_OPTIONS "$TARGET" "cd -- '$ROOT' && test -w . && pwd -P" || true)"
RESOLVED="$(printf '%s' "$RESOLVED" | tr -d '\r' | tail -n1)"
if [ -z "$RESOLVED" ]; then
  deploy_die "the document root does not exist on the server, is not writable, or the server could not be reached. Refusing to deploy."
fi
if [ "$RESOLVED" != "$ROOT" ]; then
  deploy_die "the document root resolves to another folder on the server (a symbolic link?). Refusing to write through it."
fi
deploy_log "document root verified on the server."

RSYNC_OPTIONS=(-lptz --checksum --chmod=D755,F644 --timeout=120 --human-readable --stats)
if [ "${DEPLOY_DRY_RUN:-0}" = "1" ]; then
  RSYNC_OPTIONS+=(--dry-run --itemize-changes)
  deploy_notice "dry run: rsync lists what it would change and writes nothing."
fi

upload_phase() {
  local phase="$1"
  local list="$WORK/phase$phase.list"
  deploy_log "phase $phase/3: ${PHASE_LABELS[$phase]} ($(wc -l < "$list") files)"
  if [ ! -s "$list" ]; then
    deploy_log "phase $phase/3: nothing to upload."
    return 0
  fi
  "$RSYNC_BIN" "${RSYNC_OPTIONS[@]}" --files-from="$list" -e "$SSH_BIN $SSH_OPTIONS" "$OUT_DIR/" "$TARGET:$ROOT/"
}

upload_phase 1
upload_phase 2
upload_phase 3

if [ "${DEPLOY_DRY_RUN:-0}" = "1" ]; then
  deploy_log "dry run finished: nothing was written on the server."
else
  deploy_log "done: all three phases uploaded to the document root of $DEPLOY_SITE_ORIGIN."
fi
