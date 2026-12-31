#!/usr/bin/env bash
# Reproduces all four Round-2 adversarial experiments on both Node (V8) and Bun (JSC).
# Never modifies the checkout. Builds an isolated `tautc` in a temporary directory unless TAUTC is set.
#
# Usage (from repo root):
#   TAUTC=/abs/path/to/tautc bash research/verification-review/round2/neon/experiments/run_all.sh
# or without TAUTC (builds from HEAD in a private temp dir):
#   bash research/verification-review/round2/neon/experiments/run_all.sh
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../../../../.." && pwd)
OUT_DIR=$(mktemp -d "${TMPDIR:-/tmp}/taut-r2-neon-run.XXXXXX")
trap 'rm -rf "$OUT_DIR"' EXIT

if [[ -z "${TAUTC:-}" ]]; then
  echo "[run_all] Building isolated tautc from HEAD into $OUT_DIR..." >&2
  git -C "$ROOT" archive HEAD compiler/pkg compiler/workspace.blood | tar -x -C "$OUT_DIR"
  (cd "$OUT_DIR/compiler" && blood build --release --opt 3 --lto thin taut_driver.main -o "$OUT_DIR/tautc")
  export TAUTC="$OUT_DIR/tautc"
fi

echo "[run_all] Using TAUTC=$TAUTC" >&2
for exp in exp1_modularity exp2_failures_vacuity exp3_tla_checkout exp4_cost_timing_and_rivals; do
  echo "[run_all] Running $exp (Node & Bun)..." >&2
  node "$HERE/$exp.mjs" > "$OUT_DIR/${exp}_node.json"
  bun  "$HERE/$exp.mjs" > "$OUT_DIR/${exp}_bun.json"
  node -e '
    const fs = require("fs");
    const [a, b] = process.argv.slice(1).map((p) => JSON.parse(fs.readFileSync(p, "utf8")));
    const strip = (o) => JSON.parse(JSON.stringify(o, (k, v) =>
      (k === "runtime" || k === "ms" || k === "coldMs" || k === "warmCacheMs" || k === "incrementalEditMs" || k === "tabs_rival_500500_loop_ms") ? undefined : v));
    const ok = JSON.stringify(strip(a)) === JSON.stringify(strip(b));
    console.log(`  parity(${process.argv[3]}): ${ok ? "PASS" : "FAIL"}`);
    if (!ok) process.exit(1);
  ' "$OUT_DIR/${exp}_node.json" "$OUT_DIR/${exp}_bun.json" "$exp"
done

echo "[run_all] All four experiments completed with 100% Node/Bun parity." >&2
