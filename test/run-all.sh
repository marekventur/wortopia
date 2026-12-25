#!/usr/bin/env bash
# Runs every test in this folder, one process each, and fails if any of them does.
#
# ws_test.mjs is left out: it is a smoke test against a running dev server
# (`npm run dev`), not a standalone suite. Run it by hand with the server up.
#
# Every other test brings its own throwaway database and stubs out the network,
# so they run anywhere, CI included. NODE_ENV is set to "test" for each one:
# besides being what the tests expect, it is what keeps mail from being sent.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

failed=()
for t in test/*_test.mjs; do
  [[ "$t" == "test/ws_test.mjs" ]] && continue
  echo "=== $t"
  if ! NODE_ENV=test node "$t"; then
    failed+=("$t")
  fi
done

if (( ${#failed[@]} )); then
  echo "=== FAILED: ${failed[*]}"
  exit 1
fi
echo "=== All tests passed"
