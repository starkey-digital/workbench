#!/usr/bin/env bash
# Resolves every Sentry issue named in the commit messages on stdin: a line starting
# `Fixes WORKBENCH-X` (or Closes/Resolves). $1 is Sentry's statusDetails, $2 names it
# in the log. Needs SENTRY_AUTH_TOKEN with event:write.
#   merge:   '{"inNextRelease":true}'   fixed in code; old builds' events don't reopen it
#   release: '{"inRelease":"workbench@X"}' only acts on one reopened since the merge, and
#            never on one seen in X or later: that's a regression the release reported
set -uo pipefail

api=https://sentry.starkeydigital.com/api/0
ids=$(grep -oiE '^ *(fix(es|ed)?|close[sd]?|resolve[sd]?):? +WORKBENCH-[0-9A-Z]+' \
  | tr '[:lower:]' '[:upper:]' | grep -oE 'WORKBENCH-[0-9A-Z]+' | sort -u || true)
[ -n "$ids" ] || { echo "No Sentry issues named"; exit 0; }

release=$(jq -r '.inRelease // empty' <<<"$1")
body=$(jq -nc --argjson details "$1" '{status:"resolved",statusDetails:$details}')
failed=0
for id in $ids; do
  issue=$(curl -fsS -H "Authorization: Bearer $SENTRY_AUTH_TOKEN" "$api/organizations/starkey-digital/shortids/$id/") \
    || { echo "::error::could not look up $id in Sentry"; failed=1; continue; }
  # Sentry skips an issue that's already resolved and still answers 200, so don't claim it.
  if [ "$(jq -r .group.status <<<"$issue")" = resolved ]; then echo "$id is already resolved"; continue; fi
  group=$(jq -r .groupId <<<"$issue")
  if [ -n "$release" ]; then
    seen=$(curl -fsS -H "Authorization: Bearer $SENTRY_AUTH_TOKEN" "$api/organizations/starkey-digital/issues/$group/tags/release/values/?sort=-last_seen&per_page=100" \
      | jq -r '.[].value | select(startswith("workbench@")) | ltrimstr("workbench@")') \
      || { echo "::error::could not read the releases $id was seen in"; failed=1; continue; }
    newest=$(printf '%s\n' "${release#workbench@}" $seen | sort -V | tail -n1)
    if [ "$newest" != "${release#workbench@}" ] || grep -qxF "${release#workbench@}" <<<"$seen"; then
      echo "::warning::$id was seen in $newest, so it regressed in or after $release; leaving it open"; continue
    fi
  fi
  curl -fsS -o /dev/null -X PUT -H "Authorization: Bearer $SENTRY_AUTH_TOKEN" \
    -H 'Content-Type: application/json' -d "$body" "$api/projects/starkey-digital/workbench/issues/?id=$group" \
    && echo "Resolved $id in $2" \
    || { echo "::error::could not resolve $id in Sentry (the token needs event:write)"; failed=1; }
done
exit $failed
