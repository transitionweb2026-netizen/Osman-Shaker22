# shellcheck shell=bash
# Reviewed, non-secret values that pin the Hostinger deployment of https://dr-osmanshaker.com.
# Sourced by the other scripts in this folder; changing them is a code change (reviewed in a
# commit), unlike repository secrets and variables.
#
# Deployment refuses to run while APPROVED_DOCUMENT_ROOT_SHA256 or TRUSTED_HOST_FINGERPRINT
# is empty. Fill both only with values read directly in hPanel for this website:
#   - APPROVED_DOCUMENT_ROOT_SHA256: sha256 of the exact document root path, e.g.
#       printf '%s' '/home/u123456789/domains/dr-osmanshaker.com/public_html' | sha256sum
#     (the path itself is not committed: it contains the hosting account name and this
#     repository is public). The path must also match DOCUMENT_ROOT_PATTERN below.
#   - TRUSTED_HOST_FINGERPRINT: the server's SSH host key fingerprint, as shown in hPanel
#     (SSH Access), in the form SHA256:<43 base64 characters>.

# The public address the export must have been built for (canonical URLs, sitemap).
readonly DEPLOY_SITE_ORIGIN="https://dr-osmanshaker.com"

# Hostinger layout for this domain's website folder; the exact path is pinned by its hash.
readonly DOCUMENT_ROOT_PATTERN='^/home/[A-Za-z0-9_]+/domains/dr-osmanshaker\.com/public_html$'
readonly APPROVED_DOCUMENT_ROOT_SHA256="0b729036bd3849c0060655d2f67a2f443a5f5efd60ca85c000e7cdea7c797c84"

# SSH host key of the Hostinger server (type and fingerprint).
readonly TRUSTED_HOST_KEY_TYPE="ed25519"
readonly TRUSTED_HOST_FINGERPRINT="SHA256:cWq/FRZoyXjcrUscur9CPL5xYV0bTuk6O+ad9tFzSqU"
