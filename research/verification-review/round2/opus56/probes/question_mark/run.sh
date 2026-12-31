#!/usr/bin/env bash
# A failure that leaves a function through `?` is invisible to the prover. TAUTC and TAUT_STD_DIR must be set.
cd "$(dirname "$0")"; out=$(mktemp -d); trap 'rm -rf "$out"' EXIT
for p in bug control works_today; do echo "== $p"; "$TAUTC" verify --json --no-cache --std-dir "$TAUT_STD_DIR" $p </dev/null | python3 -c "
import json,sys
for m in json.load(sys.stdin)['modules']:
  for f in m['functions']: print(' ', m['module']+'.'+f['fnName'], f['status'])"; done
echo "== verified build of bug, run with -1"; "$TAUTC" build --js --verified --no-cache --std-dir "$TAUT_STD_DIR" --out "$out" bug </dev/null >"$out/log" 2>&1; echo "  build exit $?"
for e in node bun; do echo "import(process.argv.at(-1)).then(M => console.log('  $e', JSON.stringify(M.never_fails(-1)), JSON.stringify(M.never_fails_plain(-1))))" > "$out/t.mjs"; $e "$out/t.mjs" "$out/M.mjs"; done
