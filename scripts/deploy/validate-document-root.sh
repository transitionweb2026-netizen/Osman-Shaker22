#!/usr/bin/env bash
# Checks HOSTINGER_DOCUMENT_ROOT against the approved document root of https://dr-osmanshaker.com
# without any network access. Runs as its own workflow step before any SSH key is used, and
# again inside deploy-release.sh.
#
# Accepted only when it is exactly /home/<account>/domains/dr-osmanshaker.com/public_html
# (no other site's folder, no extra or missing segments, no final slash) AND its sha256 equals
# APPROVED_DOCUMENT_ROOT_SHA256 in hostinger-pins.sh. An exact allowlist, like the Waleed
# deployment: a repository variable alone can never point the upload at another folder.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
load_pins
check_document_root "${HOSTINGER_DOCUMENT_ROOT:-}"
deploy_log "document root matches the approved one."
