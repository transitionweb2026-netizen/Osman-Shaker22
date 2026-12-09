#!/usr/bin/env bash
# Makes sure this run reads the CMS at least CMS_SETTLE_SECONDS (default 60) after its job
# started.
#
# Why: the database joins a publish made less than 30 seconds after the last deployment
# request to that request instead of asking GitHub again
# (supabase/migrations/20261209120000_cms_static_deploy.sql). The job starts after the request,
# so reading the CMS 60 seconds after the job started includes every publish that was joined
# to it. The earlier steps (install, tests, type check) usually take longer than that, and
# then nothing is waited.
#
# Environment: JOB_STARTED_AT (epoch seconds, recorded by the workflow's first step). If it is
# missing, the full time is waited. SETTLE_NOW and SLEEP_BIN exist for the tests.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

SETTLE="${CMS_SETTLE_SECONDS:-60}"
[[ "$SETTLE" =~ ^[0-9]{1,4}$ ]] || deploy_die "CMS_SETTLE_SECONDS must be a whole number of seconds."
NOW="${SETTLE_NOW:-$(date +%s)}"

if [[ "${JOB_STARTED_AT:-}" =~ ^[0-9]+$ ]] && [ "$JOB_STARTED_AT" -le "$NOW" ]; then
  REMAINING=$(( SETTLE - (NOW - JOB_STARTED_AT) ))
else
  deploy_notice "the start time of this run is unknown: waiting the full ${SETTLE}s."
  REMAINING="$SETTLE"
fi

if [ "$REMAINING" -gt 0 ]; then
  deploy_log "waiting ${REMAINING}s so the CMS is read at least ${SETTLE}s after this run started."
  "${SLEEP_BIN:-sleep}" "$REMAINING"
else
  deploy_log "this run started more than ${SETTLE}s ago: no wait needed."
fi
