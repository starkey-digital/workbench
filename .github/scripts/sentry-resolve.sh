#!/usr/bin/env bash
# Resolves every Sentry issue named in the commit messages on stdin: a line starting
# `Fixes WORKBENCH-X` (or Closes/Resolves). $1 is Sentry's statusDetails, $2 names it
# in the log. Needs SENTRY_AUTH_TOKEN with event:write and org:read.
#   merge:   '{"inNextRelease":true}'   fixed in code; old builds' events don't reopen it
#   release: '{"inRelease":"workbench@X"}' only acts on one reopened since the merge, and
#            never on one seen in X (desktop or Android): a regression the release reported
set -uo pipefail

api=https://sentry.starkeydigital.com/api/0
auth="Authorization: Bearer $SENTRY_AUTH_TOKEN"
ids=$(grep -oiE '^ *(fix(es|ed)?|close[sd]?|resolve[sd]?):? +WORKBENCH-[0-9A-Z]+' \
  | tr '[:lower:]' '[:upper:]' | grep -oE 'WORKBENCH-[0-9A-Z]+' | sort -u || true)
[ -n "$ids" ] || { echo "No Sentry issues named"; exit 0; }

release=$(jq -r '.inRelease // empty' <<<"$1")
version=${release#*@}
body=$(jq -nc --argjson details "$1" '{status:"resolved",statusDetails:$details}')

# Prints the versions on stdin newer than $1 by SemVer precedence (numeric prerelease
# identifiers compare as numbers); a `package@` prefix is ignored.
read -r -d '' semver_newer <<'PY'
import re, sys

def key(v):
    m = re.fullmatch(r"(?:[^@]*@)?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?", v.strip())
    if not m:
        return None
    pre = m.group(4)
    ids = [(0, int(p), "") if p.isdigit() else (1, 0, p) for p in pre.split(".")] if pre else None
    return tuple(map(int, m.group(1, 2, 3))), ids

def newer(a, b):
    if a[0] != b[0]:
        return a[0] > b[0]
    if a[1] is None or b[1] is None:
        return a[1] is None and b[1] is not None
    return a[1] > b[1]

target = key(sys.argv[1])
for line in sys.stdin:
    k = key(line)
    if k and newer(k, target):
        print(line.strip())
PY

# Every release Sentry knows for the project (workbench@ and workbench-mobile@), all pages;
# an empty `status` includes archived ones, so archiving a newer build can't hide it.
all_releases() {
  local cursor="" headers page next
  headers=$(mktemp)
  while :; do
    page=$(curl -fsS -D "$headers" -H "$auth" "$api/organizations/starkey-digital/releases/?project=20&status=&per_page=100&cursor=$cursor") || return 1
    jq -r '.[].version' <<<"$page"
    next=$(grep -i '^link:' "$headers" | grep -oE 'rel="next"; results="true"; cursor="[^"]*"' | sed -E 's/.*cursor="([^"]*)"/\1/')
    [ -n "$next" ] || return 0
    cursor=$next
  done
}

# The release, if any, in which Sentry has an event of issue $1 from $version.
seen_in_release() {
  curl -fsS -G -H "$auth" "$api/organizations/starkey-digital/events/" \
    --data-urlencode "query=issue:$1 release:[workbench@$version,workbench-mobile@$version]" \
    -d dataset=errors -d field=release -d statsPeriod=90d -d per_page=1 | jq -er '.data[0].release // ""'
}

if [ -n "$release" ]; then
  # A newer release means a re-run late or an older line: events from the newer one could
  # predate Sentry's retention, so don't decide for it. Otherwise $version is the newest
  # and minutes old, so the 90-day event search covers all of it.
  releases=$(all_releases) || { echo "::error::could not list Sentry releases"; exit 1; }
  newer=$(python3 -c "$semver_newer" "$version" <<<"$releases")
  if [ -n "$newer" ]; then
    echo "::warning::Sentry already has $(head -n1 <<<"$newer"), newer than $version: resolve these by hand if they're fixed: $(tr '\n' ' ' <<<"$ids")"
    exit 0
  fi
fi

failed=0 resolved=""
for id in $ids; do
  issue=$(curl -fsS -H "$auth" "$api/organizations/starkey-digital/shortids/$id/") \
    || { echo "::error::could not look up $id in Sentry"; failed=1; continue; }
  # Sentry skips an issue that's already resolved and still answers 200, so don't claim it.
  if [ "$(jq -r .group.status <<<"$issue")" = resolved ]; then echo "$id is already resolved"; continue; fi
  group=$(jq -r .groupId <<<"$issue")
  if [ -n "$release" ]; then
    seen=$(seen_in_release "$id") || { echo "::error::could not check $id for events from $version"; failed=1; continue; }
    if [ -n "$seen" ]; then echo "::warning::$id was seen in $seen, so it regressed in $release; leaving it open"; continue; fi
  fi
  curl -fsS -o /dev/null -X PUT -H "$auth" -H 'Content-Type: application/json' \
    -d "$body" "$api/projects/starkey-digital/workbench/issues/?id=$group" \
    && { echo "Resolved $id in $2"; resolved="$resolved $id:$group"; } \
    || { echo "::error::could not resolve $id in Sentry (the token needs event:write)"; failed=1; }
done

# An event from $version that Sentry took between the check and the resolve doesn't
# reopen the issue, so look again once it's searchable and reopen it ourselves.
if [ -n "$release" ] && [ -n "$resolved" ]; then
  sleep "${SENTRY_RECHECK_DELAY:-15}"
  for entry in $resolved; do
    id=${entry%%:*} group=${entry#*:}
    seen=$(seen_in_release "$id") || { echo "::error::could not recheck $id"; failed=1; continue; }
    [ -n "$seen" ] || continue
    curl -fsS -o /dev/null -X PUT -H "$auth" -H 'Content-Type: application/json' \
      -d '{"status":"unresolved"}' "$api/projects/starkey-digital/workbench/issues/?id=$group" \
      && echo "::warning::$id was seen in $seen while resolving; reopened it" \
      || { echo "::error::$id was seen in $seen while resolving and could not be reopened"; failed=1; }
  done
fi
exit $failed
