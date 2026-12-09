# shellcheck shell=bash
# Shared helpers for the Hostinger deployment scripts in this folder (sourced, not run).

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

deploy_log() { printf '[deploy] %s\n' "$*"; }

# Errors go to stderr and, on GitHub Actions, become an annotation on the run.
deploy_die() {
  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then printf '::error::%s\n' "$*"; fi
  printf '[deploy] ERROR: %s\n' "$*" >&2
  exit 1
}

deploy_notice() {
  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then printf '::notice::%s\n' "$*"; fi
  printf '[deploy] %s\n' "$*"
}

# Hides a value in GitHub Actions logs (variables, unlike secrets, are not masked by default).
deploy_mask() {
  if [ "${GITHUB_ACTIONS:-}" = "true" ] && [ -n "${1:-}" ]; then printf '::add-mask::%s\n' "$1"; fi
}

# The reviewed pins (hostinger-pins.sh). DEPLOY_PINS_FILE exists only for the tests in this
# folder; the workflow never sets it.
load_pins() {
  local file="${DEPLOY_PINS_FILE:-$DEPLOY_DIR/hostinger-pins.sh}"
  [ -f "$file" ] || deploy_die "pins file not found: $file"
  # shellcheck source=hostinger-pins.sh
  source "$file"
}

sha256_text() {
  if command -v sha256sum >/dev/null 2>&1; then
    printf '%s' "$1" | sha256sum | awk '{print $1}'
  else
    printf '%s' "$1" | shasum -a 256 | awk '{print $1}'
  fi
}

# Both pins must be filled (from hPanel) before anything may connect to the server.
require_pins() {
  if [ -z "${APPROVED_DOCUMENT_ROOT_SHA256:-}" ] || [ -z "${TRUSTED_HOST_FINGERPRINT:-}" ]; then
    deploy_die "the deployment pins are not set yet (APPROVED_DOCUMENT_ROOT_SHA256 / TRUSTED_HOST_FINGERPRINT in scripts/deploy/hostinger-pins.sh). Read both in hPanel and commit them; nothing is deployed until then."
  fi
  [[ "$APPROVED_DOCUMENT_ROOT_SHA256" =~ ^[0-9a-f]{64}$ ]] || deploy_die "APPROVED_DOCUMENT_ROOT_SHA256 is not a sha256 hex digest."
  [[ "$TRUSTED_HOST_FINGERPRINT" =~ ^SHA256:[A-Za-z0-9+/]{43}$ ]] || deploy_die "TRUSTED_HOST_FINGERPRINT is not of the form SHA256:<43 base64 characters>."
  [[ "$TRUSTED_HOST_KEY_TYPE" =~ ^(ed25519|ecdsa|rsa)$ ]] || deploy_die "TRUSTED_HOST_KEY_TYPE must be ed25519, ecdsa or rsa."
}

# The configured document root must be this domain's website folder AND exactly the pinned
# path (compared by hash). The value itself is never printed.
check_document_root() {
  local root="${1:-}"
  [ -n "$root" ] || deploy_die "HOSTINGER_DOCUMENT_ROOT is empty."
  deploy_mask "$root"
  [[ "$root" =~ $DOCUMENT_ROOT_PATTERN ]] || deploy_die "HOSTINGER_DOCUMENT_ROOT is not the website folder of this domain (expected /home/<account>/domains/dr-osmanshaker.com/public_html, exactly, without a final slash)."
  [ -n "${APPROVED_DOCUMENT_ROOT_SHA256:-}" ] || deploy_die "APPROVED_DOCUMENT_ROOT_SHA256 is not set in scripts/deploy/hostinger-pins.sh; nothing is deployed until it is."
  [ "$(sha256_text "$root")" = "$APPROVED_DOCUMENT_ROOT_SHA256" ] || deploy_die "HOSTINGER_DOCUMENT_ROOT does not match the approved document root (pinned by hash in scripts/deploy/hostinger-pins.sh). Refusing to deploy; fix the repository variable, the script will not guess."
}

check_ssh_target() {
  [[ "${HOSTINGER_SSH_HOST:-}" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || deploy_die "HOSTINGER_SSH_HOST is not a plain host name or IP address."
  [[ "${HOSTINGER_SSH_PORT:-}" =~ ^[0-9]{1,5}$ ]] && [ "$HOSTINGER_SSH_PORT" -ge 1 ] && [ "$HOSTINGER_SSH_PORT" -le 65535 ] || deploy_die "HOSTINGER_SSH_PORT is not a port number."
  [[ "${HOSTINGER_SSH_USER:-}" =~ ^[A-Za-z0-9._-]+$ ]] || deploy_die "HOSTINGER_SSH_USER is not a plain user name."
}
