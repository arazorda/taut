#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/../../.."
snap=464088f24fc444c5b9a942922d546efc37a22b6b
work=$(mktemp -d "${TMPDIR:-/tmp}/taut-economics.XXXXXX")
echo "Scratch tree and raw evidence in $work"
git archive "$snap" compiler/pkg compiler/workspace.blood compiler/tests/helpers \
  compiler/tests/diff_gate5_packages.ts std phase0 examples/checkout \
  packages/taut-ui-kit packages/taut-otel packages/taut-edge packages/taut-local | tar -x -C "$work"
d=research/verification-review/astra
mkdir -p "$work/$d" "$work/evidence"
cp "$here"/*.py "$here"/*.ts "$here"/meta.mjs "$work/$d/"
cd "$work"
if [[ -z "${TAUTC:-}" ]]; then
  export TAUTC="$work/tautc"
  (cd compiler && blood build --release --opt 3 --lto thin taut_driver.main -o "$TAUTC")
fi
export PYTHONDONTWRITEBYTECODE=1
r="$work/r"
python3 "$d/study.py" "$r" commerce host > evidence/commerce.jsonl
for name in tabs change extra identity cost; do
  python3 "$d/$name.py" "$r" > "evidence/$name.jsonl"
done
for engine in node bun; do
  "$engine" "$d/replay.ts" "$r" > "evidence/replay-$engine.jsonl"
  "$engine" "$d/popover.ts" > "evidence/popover-$engine.jsonl"
done
node --import "./$d/meta.mjs" "$d/pilot.ts" > evidence/pilot-node.jsonl
bun "$d/pilot.ts" > evidence/pilot-bun.jsonl
for part in replay popover pilot; do
  cmp "evidence/$part-node.jsonl" "evidence/$part-bun.jsonl"
done
cat "$r"/solver-*.smt2 > evidence/rare.smt2
z3 -smt2 evidence/rare.smt2 > evidence/rare-model.txt
cp "$r"/sample.mjs "$r"/concise.proposed evidence/
cp "$r"/audit_*.json "$r"/mutate_*.json "$r"/law_base.proposed "$r"/law_rare.json evidence/
python3 "$here/check.py" evidence
