#!/usr/bin/env bash
# Resolves every Sentry issue named in the commit messages on stdin: a line starting
# `Fixes WORKBENCH-X` (or Closes/Resolves). $1 is Sentry's statusDetails, $2 names it
# in the log. Needs SENTRY_AUTH_TOKEN with event:write.
#   merge:   '{"inNextRelease":true}'   fixed in code; old builds' events don't reopen it
#   release: '{"inRelease":"workbench@X"}' only acts on one reopened since the merge
set -uo pipefail

api=https://sentry.starkeydigital.com/api/0
ids=$(grep -oiE '^ *(fix(es|ed)?|close[sd]?|resolve[sd]?):? +WORKBENCH-[0-9A-Z]+' \
  | tr '[:lower:]' '[:upper:]' | grep -oE 'WORKBENCH-[0-9A-Z]+' | sort -u || true)
[ -n "$ids" ] || { echo "No Sentry issues named"; exit 0; }

body=$(jq -nc --argjson details "$1" '{status:"resolved",statusDetails:$details}')
failed=0
for id in $ids; do
  issue=$(curl -fsS -H "Authorization: Bearer $SENTRY_AUTH_TOKEN" "$api/organizations/starkey-digital/shortids/$id/") \
    || { echo "::error::could not look up $id in Sentry"; failed=1; continue; }
  # Sentry skips an issue that's already resolved and still answers 200, so don't claim it.
  if [ "$(jq -r .group.status <<<"$issue")" = resolved ]; then echo "$id is already resolved"; continue; fi
  curl -fsS -o /dev/null -X PUT -H "Authorization: Bearer $SENTRY_AUTH_TOKEN" \
    -H 'Content-Type: application/json' -d "$body" "$api/projects/starkey-digital/workbench/issues/?id=$(jq -r .groupId <<<"$issue")" \
    && echo "Resolved $id in $2" \
    || { echo "::error::could not resolve $id in Sentry (the token needs event:write)"; failed=1; }
done
exit $failed
