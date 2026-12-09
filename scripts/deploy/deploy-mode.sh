#!/usr/bin/env bash
# Decides whether this workflow run only builds the site or also deploys it to Hostinger.
# It receives only whether each setting exists (HAS_* = "true"/"false"), never the values.
#
#   no Hostinger setting at all       → build-only (the site is built and checked, nothing uploaded)
#   some settings but not all         → error (a half-configured deployment is never guessed at)
#   all settings, pins empty          → error (hostinger-pins.sh must be filled from hPanel first)
#   all settings, pins set, not main  → build-only
#   all settings, pins set, main      → deploy
#
# Writes `mode=build-only` or `mode=deploy` to $GITHUB_OUTPUT (stdout outside GitHub Actions).
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
load_pins

SETTINGS=(
  "HAS_SSH_HOST:HOSTINGER_SSH_HOST (secret)"
  "HAS_SSH_PORT:HOSTINGER_SSH_PORT (secret)"
  "HAS_SSH_USER:HOSTINGER_SSH_USER (secret)"
  "HAS_SSH_KEY:HOSTINGER_SSH_KEY (secret)"
  "HAS_DOCUMENT_ROOT:HOSTINGER_DOCUMENT_ROOT (variable)"
)
present=()
missing=()
for entry in "${SETTINGS[@]}"; do
  flag="${entry%%:*}"
  name="${entry#*:}"
  if [ "${!flag:-false}" = "true" ]; then present+=("$name"); else missing+=("$name"); fi
done

mode="build-only"
if [ "${#present[@]}" -eq 0 ]; then
  deploy_notice "Hostinger is not configured: this run builds and checks the static site but uploads nothing."
elif [ "${#missing[@]}" -gt 0 ]; then
  deploy_die "Hostinger is only partly configured. Missing: ${missing[*]}. Add them or remove the others; nothing is deployed with a partial configuration."
else
  require_pins
  if [ "${DEPLOY_REF:-}" != "refs/heads/main" ]; then
    deploy_notice "Not the main branch (${DEPLOY_REF:-unknown}): build-only."
  else
    mode="deploy"
    deploy_log "Hostinger is configured: this run deploys after every check passes."
  fi
fi

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  printf 'mode=%s\n' "$mode" >> "$GITHUB_OUTPUT"
fi
printf 'mode=%s\n' "$mode"
