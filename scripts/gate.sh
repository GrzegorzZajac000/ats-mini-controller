#!/usr/bin/env bash
# The full verification gate: everything CI runs, plus the checks that need a
# real machine (timing tests, the end-to-end suite, the Worker greps).
#
#   yarn gate                 # everything
#   GATE_E2E=0 yarn gate      # without the end-to-end suite
#   GATE_BASELINE=/path/to/built/checkout yarn gate
#                             # also prints initial JS / HTML / CSS sizes of
#                             # three pages beside those of another checkout
#                             # (e.g. `git worktree add --detach ../base main`,
#                             # then `yarn install --immutable && yarn build` there)
#
# One log per step in .gate/, one line per step in .gate/summary.txt. The gate
# does not stop at the first failure: read the summary.
set -u
cd "$(dirname "$0")/.." || exit 1
OUT=.gate
rm -rf "$OUT" && mkdir -p "$OUT"

# Scripts that spawn `yarn` need the pinned Yarn 4. Where plain `yarn` is
# something else (Yarn 1), put a Corepack shim first in PATH.
if ! yarn --version 2>/dev/null | grep -q '^4\.'; then
  SHIM=$(mktemp -d)
  printf '#!/bin/sh\nexec corepack yarn "$@"\n' > "$SHIM/yarn" && chmod +x "$SHIM/yarn"
  export PATH="$SHIM:$PATH"
fi

FAILED=0
step() {
  local name=$1; shift
  local t0=$SECONDS
  ( "$@" ) > "$OUT/$name.log" 2>&1
  local rc=$?
  [ $rc -ne 0 ] && FAILED=1
  echo "$name exit $rc ($((SECONDS - t0)) s)" | tee -a "$OUT/summary.txt"
}

# Light, untimed steps side by side; everything with timing in it runs alone.
step lint yarn lint &
step messages node scripts/generate-messages.mjs --check &
step aviation-data node scripts/build-aviation-data.mjs --check &
step map-data node scripts/build-map-data.mjs --check &
step audit yarn npm audit --all --recursive &
wait

step build yarn build
step bridge-chunks node scripts/check-bridge-chunks.mjs

sumof() {
  local root=$1 page=$2 ext=$3 t=0 s c
  for c in $(grep -o "static/chunks/[a-z0-9_.-]*\.$ext" "$root/.next/server/app/$page" | sort -u); do
    s=$(gzip -9 -c "$root/.next/$c" | wc -c); t=$((t + s))
  done
  echo "$t"
}
{
  for root in ${GATE_BASELINE:-} .; do
    for p in en.html en/guides.html en/firmware.html; do
      echo "$root $p: JS $(sumof "$root" $p js) B, HTML $(gzip -9 -c "$root/.next/server/app/$p" | wc -c) B, CSS $(sumof "$root" $p css) B (gzip)"
    done
  done
  echo "decoders UI chunk (budget 18 944 B gzip):"
  for c in $(grep -l data-decoder-id .next/static/chunks/*.js); do echo "  $c $(gzip -9 -c "$c" | wc -c)"; done
  grep -E "precached pages|static assets" "$OUT/build.log" | tail -n 2
} > "$OUT/sizes.log" 2>&1

step test-node yarn test:node
step test-unit yarn test:unit
# The SDR tests must not depend on their order.
step shuffle-7 env TZ=UTC yarn vitest run tests/unit/sdr src/features/sdr tests/contract --sequence.shuffle --sequence.seed=7
step shuffle-31337 env TZ=UTC yarn vitest run tests/unit/sdr src/features/sdr tests/contract --sequence.shuffle --sequence.seed=31337

# Builds the Worker with the OpenNext adapter, then compares its size.
step worker-size node scripts/check-worker-size.mjs
S=.open-next/server-functions/default/.next/server
{
  echo "bridge crypto in the Worker (expect none):"; grep -rl CPaceRistretto255 $S
  echo "RTL-SDR engine in the Worker (expect none):"; ls $S/chunks/ssr | grep -i sdr | grep -v 'rtl-sdr_page_actions'
  echo "aviation data in the Worker (expect none):"; grep -rl '"sourceDate"\|data/aviation' $S
  echo "PSK Reporter client in ssr chunks (expect exactly one file):"; grep -rl 'pskr/filter/v2' $S/chunks/ssr
  echo "messages outside ssr chunks (expect none):"; find $S/chunks -path '*/ssr' -prune -o -name '*i18n_messages*' -print
  echo "env compiled into the Worker (expect three empty objects):"; cat .open-next/cloudflare/next-env.mjs
} > "$OUT/worker-greps.log" 2>&1
step wrangler-dry-run npx wrangler deploy --dry-run --outdir "$OUT/wrangler-dry-run"

if [ "${GATE_E2E:-1}" != "0" ]; then
  step e2e-build yarn e2e:build
  step bridge-chunks-e2e env NEXT_DIST_DIR=.next-e2e node scripts/check-bridge-chunks.mjs
  step e2e yarn e2e --reporter=list
  # The SDR folders run three more times; the five sweep files only once
  # (they are most of the suite's time).
  G='sdr/ux-acceptance|ux-fit\.spec|sdr-(tablet|phone)/fit\.spec'
  step e2e-sdr-x3 yarn e2e e2e/specs/sdr --project=desktop-dark --repeat-each=3 --grep-invert "$G" --reporter=list
  step e2e-sdr-tablet-x3 yarn e2e e2e/specs/sdr-tablet --project=sdr-tablet --repeat-each=3 --grep-invert "$G" --reporter=list
  step e2e-sdr-phone-x3 yarn e2e e2e/specs/sdr-phone --project=sdr-mobile --repeat-each=3 --grep-invert "$G" --reporter=list
fi

echo "Logs: $OUT/. Sizes: $OUT/sizes.log. Worker contents: $OUT/worker-greps.log."
exit $FAILED
