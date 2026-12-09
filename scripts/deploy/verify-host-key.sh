#!/usr/bin/env bash
# Verifies the SSH host key of the Hostinger server before any connection, against the
# fingerprint pinned in hostinger-pins.sh (read in hPanel). No trust on first use: the key the
# server presents is accepted only when its fingerprint matches, and then only that exact key
# is written to KNOWN_HOSTS_FILE, a file dedicated to this deployment. ssh and rsync then run
# with StrictHostKeyChecking=yes against that file alone.
#
# Environment: HOSTINGER_SSH_HOST, HOSTINGER_SSH_PORT, KNOWN_HOSTS_FILE.
# SSH_KEYSCAN_BIN / SSH_KEYGEN_BIN replace the real tools in the tests; KEYSCAN_ATTEMPTS and
# KEYSCAN_RETRY_DELAY (seconds) set how often an empty scan is retried.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
load_pins
require_pins

: "${HOSTINGER_SSH_HOST:?HOSTINGER_SSH_HOST is not set}"
: "${HOSTINGER_SSH_PORT:?HOSTINGER_SSH_PORT is not set}"
: "${KNOWN_HOSTS_FILE:?KNOWN_HOSTS_FILE is not set}"
SSH_KEYSCAN_BIN="${SSH_KEYSCAN_BIN:-ssh-keyscan}"
SSH_KEYGEN_BIN="${SSH_KEYGEN_BIN:-ssh-keygen}"
CONNECT_TIMEOUT="${CONNECT_TIMEOUT:-15}"

case "$TRUSTED_HOST_KEY_TYPE" in
  ed25519) ALGORITHM="ssh-ed25519" ;;
  ecdsa) ALGORITHM="ecdsa-sha2-nistp(256|384|521)" ;;
  rsa) ALGORITHM="ssh-rsa" ;;
esac
KEYSCAN_ATTEMPTS="${KEYSCAN_ATTEMPTS:-3}"
KEYSCAN_RETRY_DELAY="${KEYSCAN_RETRY_DELAY:-5}"

# One line per key: "<host> <algorithm> <base64 key>"
scan_host_key() {
  "$SSH_KEYSCAN_BIN" -T "$CONNECT_TIMEOUT" -t "$TRUSTED_HOST_KEY_TYPE" -p "$HOSTINGER_SSH_PORT" "$HOSTINGER_SSH_HOST" 2>/dev/null | grep -E "^[^ #]+ $ALGORITHM [A-Za-z0-9+/=]+\$" || true
}
# The Hostinger server sometimes answers a scan with no key at all (about one scan in three
# during setup on 2026-12-09). Only that empty answer is retried, a few times; a key that does
# not match, or several keys, are refused at once below, never retried.
SCANNED=""
for ((attempt = 1; attempt <= KEYSCAN_ATTEMPTS; attempt++)); do
  SCANNED="$(scan_host_key)"
  if [ -n "$SCANNED" ]; then break; fi
  if [ "$attempt" -lt "$KEYSCAN_ATTEMPTS" ]; then
    deploy_log "  no host key received (attempt $attempt of $KEYSCAN_ATTEMPTS), trying again in ${KEYSCAN_RETRY_DELAY}s"
    sleep "$KEYSCAN_RETRY_DELAY"
  fi
done
LINES="$(printf '%s' "$SCANNED" | grep -c . || true)"
if [ "$LINES" != "1" ]; then
  deploy_die "the server did not present exactly one $TRUSTED_HOST_KEY_TYPE host key (got $LINES). Refusing to connect."
fi

FINGERPRINT="$(printf '%s\n' "$SCANNED" | "$SSH_KEYGEN_BIN" -lf - -E sha256 2>/dev/null | awk '{print $2}')"
if [ -z "$FINGERPRINT" ]; then
  deploy_die "could not compute the fingerprint of the presented host key. Refusing to connect."
fi
if [ "$FINGERPRINT" != "$TRUSTED_HOST_FINGERPRINT" ]; then
  printf '[deploy]   expected: %s\n[deploy]   presented: %s\n' "$TRUSTED_HOST_FINGERPRINT" "$FINGERPRINT" >&2
  deploy_die "HOST KEY MISMATCH: the server presented a different key than the one verified in hPanel. It is not accepted. If Hostinger really changed it, verify the new fingerprint in hPanel before updating hostinger-pins.sh."
fi

mkdir -p "$(dirname "$KNOWN_HOSTS_FILE")"
printf '%s\n' "$SCANNED" > "$KNOWN_HOSTS_FILE"
deploy_log "host key verified ($TRUSTED_HOST_FINGERPRINT)."
