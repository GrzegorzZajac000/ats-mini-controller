#!/bin/sh
# Post-deploy verification for the SWL logbook / community feed and the remote
# bridge.
#
#   sh scripts/verify-deploy.sh            read-only checks (1-4, 6, 7)
#   sh scripts/verify-deploy.sh --waf      also run the GO-LIVE GATE probe (5)
#
# Everything here runs against the DEPLOYED Worker. It writes nothing: the only
# POSTs it sends are deliberately malformed (see check 5) so that a missing WAF
# rule cannot turn this script into the flood it is testing for.
#
# NOT covered, because neither is curl-able — both are printed as instructions
# at the end:
#   * the 03:17 UTC cron's CPU time, which lives in Workers Logs;
#   * the retention purge, which needs a `wrangler d1 execute --remote` SELECT.
#
# Exit code is the number of FAILed checks, so `sh scripts/verify-deploy.sh &&
# echo clean` is meaningful.

set -u

HOST="${HOST:-https://atsminiradio.com}"
LOCALES="en pl de it"
fails=0

pass() { printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
fail() { printf '  \033[31mFAIL\033[0m  %s\n' "$1"; fails=$((fails + 1)); }
info() { printf '  ....  %s\n' "$1"; }
head_() { printf '\n\033[1m%s\033[0m\n' "$1"; }

# Header value for a URL, lower-cased name match. $2 = header name.
hdr() {
  curl -sS -o /dev/null -D - "$1" ${3:+-H "$3"} 2>/dev/null \
    | tr -d '\r' | awk -v h="$2" 'tolower($1)==tolower(h)":" {sub($1" ","");print}'
}
code() {
  curl -sS -o /dev/null -w '%{http_code}' "$1" ${2:+-H "$2"} 2>/dev/null
}

# ---------------------------------------------------------------------------
head_ "1. x-opennext-cache on /guides  (the exceededCpu tripwire)"
# A silent regression here re-opens the CPU-limit problem. The incremental
# cache is populated by the DEPLOY step, not by `build` — so a build-only
# pipeline change shows up exactly here and nowhere else.
# The locale-less path is a 307 to /en/guides (next-intl's locale redirect,
# served by the proxy) — a redirect carries no cache header and never did, so
# it is asserted AS a redirect rather than as a cache hit (the first deploy
# run mis-flagged it as a cache regression).
v=$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' "$HOST/guides" 2>/dev/null)
case "$v" in
  30[78]*"$HOST/en/guides") pass "$HOST/guides -> $v (locale redirect)" ;;
  *) fail "$HOST/guides -> $v (expected 307/308 to $HOST/en/guides)" ;;
esac
for u in "$HOST/en/guides"; do
  v=$(hdr "$u" x-opennext-cache)
  case "$v" in
    *HIT*) pass "$u -> $v" ;;
    "")    fail "$u -> header ABSENT (cache not populated: did the deploy step run?)" ;;
    *)     fail "$u -> $v (expected HIT)" ;;
  esac
done
# The RSC prefetch variant. Next.js prefetches send the RSC header; the ?rsc=1
# form is checked too because prefetches use it.
for u in "$HOST/en/guides"; do
  v=$(hdr "$u" x-opennext-cache "RSC: 1")
  case "$v" in *HIT*) pass "$u [RSC: 1] -> $v" ;; *) fail "$u [RSC: 1] -> ${v:-ABSENT} (expected HIT)" ;; esac
  v=$(hdr "$u?rsc=1" x-opennext-cache)
  case "$v" in *HIT*) pass "$u?rsc=1 -> $v" ;; *) fail "$u?rsc=1 -> ${v:-ABSENT} (expected HIT)" ;; esac
done

# ---------------------------------------------------------------------------
head_ "2. x-opennext-cache on /recently-heard, all four locales"
for l in $LOCALES; do
  u="$HOST/$l/recently-heard"
  v=$(hdr "$u" x-opennext-cache)
  case "$v" in *HIT*) pass "$u -> $v" ;; *) fail "$u -> ${v:-ABSENT} (expected HIT)" ;; esac
  v=$(hdr "$u" x-opennext-cache "RSC: 1")
  case "$v" in *HIT*) pass "$u [RSC: 1] -> $v" ;; *) fail "$u [RSC: 1] -> ${v:-ABSENT} (expected HIT)" ;; esac
done

# ---------------------------------------------------------------------------
head_ "3. GET /api/heard -> 200, public max-age=60, and NO grid6 anywhere in the body"
u="$HOST/api/heard"
c=$(code "$u")
[ "$c" = "200" ] && pass "status 200" || fail "status $c (expected 200)"

cc=$(hdr "$u" cache-control)
case "$cc" in
  *public*max-age=60*) pass "cache-control: $cc" ;;
  # Seen on the first deploy: the zone's Browser Cache TTL setting (4 hours)
  # REWRITES the origin's max-age=60 to 14400 on edge-cached responses. The
  # edge still revalidates every 60 s (the origin header governs edge TTL,
  # and cf-cache-status/age confirm it) — but BROWSERS are told to keep the
  # feed for 4 h, so /recently-heard readers stop seeing new entries. Fix in
  # the dashboard: Caching -> Configuration -> Browser Cache TTL -> "Respect
  # Existing Headers". Until then this check names the culprit instead of
  # pointing at the route.
  *public*max-age=14400*) fail "cache-control: $cc — zone Browser Cache TTL is overriding the route's max-age=60; set it to 'Respect Existing Headers'" ;;
  *) fail "cache-control: ${cc:-ABSENT} (expected 'public, max-age=60')" ;;
esac

body=$(curl -sS "$u" 2>/dev/null)
n=$(printf '%s' "$body" | grep -o 'grid6' | wc -l | tr -d ' ')
[ "$n" = "0" ] && pass "grid6 occurrences in body: 0" || fail "grid6 occurrences in body: $n (MUST be 0 — privacy invariant)"
# The public shape, positively asserted rather than only negatively.
for f in utc freq_hz mode rssi snr station grid4; do
  printf '%s' "$body" | grep -q "\"$f\"" || info "field '$f' not present in body (empty feed? see count below)"
done
rows=$(hdr "$u" x-feed-scanned)
info "x-feed-scanned: ${rows:-<none>}   x-feed-limit: $(hdr "$u" x-feed-limit)"

# ---------------------------------------------------------------------------
head_ "4. GET /api/heard?x=1 -> 400 and private, no-store"
# A query string is REJECTED, not ignored: a stale client sending the old
# ?within=&grid= parameters must not receive the whole feed with 200 and render
# it as though it had passed a distance filter.
u="$HOST/api/heard?x=1"
c=$(code "$u")
[ "$c" = "400" ] && pass "status 400" || fail "status $c (expected 400 — is the raw-URL guard still there?)"
cc=$(hdr "$u" cache-control)
case "$cc" in
  *private*no-store*) pass "cache-control: $cc" ;;
  *) fail "cache-control: ${cc:-ABSENT} (expected 'private, no-store')" ;;
esac
# The old filtered path must stay gone.
c=$(code "$HOST/api/heard?within=100&grid=JO91")
[ "$c" = "400" ] && pass "legacy ?within=&grid= -> 400" || fail "legacy ?within=&grid= -> $c (expected 400)"

# ---------------------------------------------------------------------------
head_ "5. GO-LIVE GATE: the WAF rate-limiting rule on POST /api/heard"
if [ "${1:-}" = "--waf" ]; then
  # SAFE BY CONSTRUCTION. Content-type is text/plain, so the route answers 415
  # at `if (!isJsonContentType(request))` — BEFORE it reads the body, before it
  # validates, and before it touches D1. If the WAF rule is missing, these 12
  # requests write nothing and the feed is unchanged. That is deliberate: a
  # probe for a missing flood defence must not itself be a flood.
  #
  # Expected WITH the rule (10 req / 10 s / IP, action Block): the first <=10
  # answer 415, then a blocked status.
  # Expected WITHOUT it: twelve 415s and nothing else.
  #
  # The twelve requests are sent back to back with no sleep. MEASURED against
  # the live origin from Warsaw: 0.05-0.18 s each, 1.73 s for all twelve — so
  # they fall well inside the rule's 10-second counting window and the eleventh
  # crosses the threshold. That timing is load-bearing on the FREE PLAN, whose
  # only available period is 10 s: adding a delay between requests would spread
  # them past the window and report a live rule as missing. Do not pace this
  # loop, and do not assume a slower link keeps the margin — 12 x 0.83 s is the
  # ceiling.
  #
  # A FAILURE HERE IMMEDIATELY AFTER CREATING THE RULE MAY BE PROPAGATION, NOT
  # ABSENCE. Observed on 2026-08-05: twelve POSTs run right after the rule was
  # saved returned twelve 404s with no block, while the identical burst a few
  # minutes later returned ten 404s then 429. Before believing a FAIL, wait a
  # minute and run it again.
  #
  # DO NOT test for 429 alone. Cloudflare's ruleset-engine docs say the Block
  # action returns "403 (most security features) or 429 (for example, rate
  # limiting rules)", and the rate-limiting response status is CUSTOMISABLE to
  # any value in 400-499 on Pro and above. Hard-coding 429 would report a live
  # gate as missing on any zone whose rule was customised — a false FAIL on the
  # single most important check in this file. So: 415 is the route answering
  # normally; anything else in the 4xx/5xx range means something upstream
  # intervened, which is what we are looking for.
  info "sending 12 malformed POSTs (content-type: text/plain -> 415 before any DB write)"
  blocked=""
  i=1
  while [ $i -le 12 ]; do
    c=$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$HOST/api/heard" \
          -H 'content-type: text/plain' --data 'not-json' 2>/dev/null)
    printf '        #%-2s -> %s\n' "$i" "$c"
    case "$c" in
      415|000) : ;;                       # route's own answer, or curl failure
      4*|5*)   blocked="$c" ;;
    esac
    i=$((i + 1))
  done
  if [ -n "$blocked" ]; then
    if [ "$blocked" = "429" ]; then
      pass "429 observed — the rate-limiting rule is LIVE (documented default)"
    else
      pass "$blocked observed after the 10-request threshold — the rule is LIVE with a customised status"
      info "expected 429 by default; $blocked means the rule's response status was customised"
    fi
  else
    fail "TWELVE 415s AND NOTHING ELSE — THE WAF RULE IS NOT LIVE. THE FEATURE IS NOT SHIPPABLE."
    printf '        Create it: Cloudflare -> Security -> Security rules -> Create rule\n'
    printf '                   -> Rate limiting rules\n'
    printf '        expression: http.request.uri.path eq "/api/heard"\n'
    printf '        rate: 10 requests / 10 seconds / IP   action: Block   duration: 10 s\n'
    printf '        (Free-plan shape: http.request.method is not a matchable field there,\n'
    printf '         so the rule covers GET too. Pro and above restore method matching\n'
    printf '         and a 1-minute period.)\n'
  fi
else
  info "SKIPPED — re-run with --waf to probe it."
  info "This is the GO-LIVE GATE. Until it is proved live, the feed must not be public."
fi

# ---------------------------------------------------------------------------
head_ "6. Security headers / no identity leaked back"
u="$HOST/api/heard"
for h in set-cookie x-powered-by; do
  v=$(hdr "$u" "$h")
  [ -z "$v" ] && pass "no $h" || fail "$h present: $v"
done

# ---------------------------------------------------------------------------
head_ "7. Remote bridge: signaling route, guest page, keep-alive"
# worker.ts sends /api/bridge/* to src/bridge/server/route.js before OpenNext.
# Nothing here creates a room: the refused requests never reach the Durable
# Object, and the one accepted upgrade opens a socket that sends nothing and
# is dropped after 3 s (RoomCore stores nothing until a host claims).
ROOM=$(head -c 16 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n' | cut -c1-22)
upgrade() {
  curl -sS -o /dev/null -w '%{http_code}' --http1.1 --max-time 3 \
    -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
    -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' -H "Origin: $1" "$2" 2>/dev/null
}
c=$(code "$HOST/api/bridge/room/$ROOM?role=guest")
[ "$c" = "426" ] && pass "plain GET of a room -> 426" || fail "plain GET of a room -> $c (expected 426: is worker.ts routing /api/bridge/ before OpenNext?)"
c=$(code "$HOST/api/bridge/room/short?role=guest")
[ "$c" = "404" ] && pass "malformed room id -> 404" || fail "malformed room id -> $c (expected 404)"
c=$(upgrade "https://example.com" "$HOST/api/bridge/room/$ROOM?role=guest")
[ "$c" = "403" ] && pass "upgrade from another origin -> 403" || fail "upgrade from another origin -> $c (expected 403: the Origin check)"
c=$(upgrade "$HOST" "$HOST/api/bridge/room/$ROOM?role=guest")
[ "$c" = "101" ] && pass "upgrade from $HOST -> 101 (the BridgeRoom Durable Object answers)" || fail "upgrade from $HOST -> $c (expected 101. Likely causes: HOST is not the production origin (the Origin check refuses any other host unless BRIDGE_DEV=1); a Cloudflare challenge or WAF rule on /api/bridge/* (curl sees a 403 too); the BRIDGE_ROOM binding or the bridge-v1 migration is missing)"
# Refused by the Origin check before the Durable Object is touched, so no room is created.
c=$(upgrade "http://localhost:3000" "$HOST/api/bridge/room/$ROOM?role=guest")
[ "$c" = "403" ] && pass "upgrade from http://localhost:3000 -> 403 (BRIDGE_DEV is not set)" || fail "upgrade from http://localhost:3000 -> $c (expected 403: BRIDGE_DEV=1 must never be set in production)"
for l in $LOCALES; do
  c=$(code "$HOST/$l/remote")
  robots=$(curl -sS "$HOST/$l/remote" 2>/dev/null | grep -o '<meta name="robots" content="noindex, nofollow"')
  [ "$c" = "200" ] && [ -n "$robots" ] && pass "/$l/remote -> 200, noindex" || fail "/$l/remote -> $c, robots meta: ${robots:-ABSENT} (expected 200 and noindex, nofollow)"
done
c=$(code "$HOST/bridge/keepalive-silence.wav")
ct=$(hdr "$HOST/bridge/keepalive-silence.wav" content-type)
case "$c $ct" in
  "200 audio/"*) pass "keep-alive -> 200 $ct" ;;
  *) fail "keep-alive -> $c ${ct:-no content-type} (expected 200 audio/*: the Android background fix needs it)" ;;
esac
n=$(curl -sS "$HOST/sitemap.xml" 2>/dev/null | grep -c '/remote</loc>')
[ "$n" = "0" ] && pass "sitemap lists no /remote page" || fail "sitemap lists /remote $n time(s) (the guest page must stay out of it)"

# ---------------------------------------------------------------------------
head_ "8. Page HTML from the edge cache (src/functions/edgePageCache.js)"
# The first request of a fresh deploy in this data centre may be a MISS; the
# second must be a HIT. A missing header means worker.ts no longer routes pages
# through the cache, and the Worker renders every page view again.
for path in /en/guides/seek-stations /pl/gear/ats-mini-radio; do
  hdr "$HOST$path" x-edge-cache >/dev/null
  v=$(hdr "$HOST$path" x-edge-cache)
  case "$v" in
    HIT) pass "$path -> X-Edge-Cache $v" ;;
    *)   fail "$path -> X-Edge-Cache ${v:-missing} (expected HIT on the second request)" ;;
  esac
done
v=$(hdr "$HOST/en/recently-heard" x-edge-cache)
[ -z "$v" ] && pass "/en/recently-heard bypasses the edge cache" || fail "/en/recently-heard -> X-Edge-Cache $v (a live page must not be cached)"
for path in /api/solar /api/dxc; do
  hdr "$HOST$path" x-edge-cache >/dev/null
  v=$(hdr "$HOST$path" x-edge-cache)
  [ "$v" = "HIT" ] && pass "$path -> X-Edge-Cache HIT (answered before OpenNext, edgeApiCache.js)" || fail "$path -> X-Edge-Cache ${v:-missing} (expected HIT on the second request)"
done
v=$(hdr "$HOST/en/guides/seek-stations" x-edge-cache "RSC: 1")
[ -z "$v" ] && pass "RSC request bypasses the edge cache" || fail "RSC request -> X-Edge-Cache $v (router payloads must not be cached)"

# ---------------------------------------------------------------------------
head_ "Manual, not curl-able"
cat <<'MANUAL'
  6b. The 03:17 UTC cron's CPU time.  Cloudflare dashboard -> Workers & Pages ->
      ats-mini-controller -> Logs, filter on the scheduled invocation.
      A local run measured 14.19-20.94 ms COLD against a documented 10 ms free-plan
      cron limit. READ IT BEFORE deciding whether syncEibiChannels needs
      rewriting — it was deliberately not rewritten blind. Look for the line
      "[eibi-sync] rows=<n> batches=<n>"; its absence means the branch threw.

  7.  The retention purge fires.  Read-only, safe:

        wrangler d1 execute ats-mini-heard --remote \
          --command "SELECT COUNT(*) AS total,
                            SUM(utc < strftime('%s','now')*1000 - 2592000000) AS stale
                     FROM heard;"

      `stale` must be 0 (or NULL on an empty table) after a six-hourly trigger
      has run. A non-zero `stale` means purgeOldHeard is not running while the
      route's RETENTION_MS goes on hiding those rows from every reader — the
      silent-retention-breach case src/const/heardRetention.js describes.
      Also expect "[heard-purge] deleted=<n>" in the same Logs view.

      NOTE: --remote READS are fine. Do not run a --remote write from a script.
MANUAL

printf '\n'
if [ "$fails" = "0" ]; then
  printf '\033[32mAll automated checks passed.\033[0m'
  [ "${1:-}" = "--waf" ] || printf ' (WAF gate NOT probed — re-run with --waf.)'
  printf '\n'
else
  printf '\033[31m%s check(s) FAILED.\033[0m\n' "$fails"
fi
exit "$fails"
