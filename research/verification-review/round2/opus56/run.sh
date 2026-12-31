#!/usr/bin/env bash
# Reruns every experiment in this folder. TAUTC and TAUT_STD_DIR point at a tautc built from 464088f and its std.
#   ./run.sh <snapshot of the repo at 464088f> <node_modules/fast-check> [<dir with the tla npm package>]
set -uo pipefail; cd "$(dirname "$0")"; snap=$1 fc=$2 tla=${3:-}; t=$(mktemp -d); trap 'rm -rf "$t"' EXIT; o=results/protocol; mkdir -p $o
echo "# rules"; for c in tabs split reply reply_sending; do bun rule.ts cases/$c; done
echo "# probes"; probes/question_mark/run.sh | tee results/question_mark.txt; bun probes/failure_semantics/run.ts; bun exp/replay.ts | tee results/replay_reply.txt
echo "# mutants"; for c in tabs split reply; do bun exp/compare.ts $c "$fc" > "$t/$c" 2>&1 & done; wait; for c in tabs split reply; do sed -n 1,9p "$t/$c"; done
echo "# protocol"; protocol/build.sh "$t/ck"; protocol/build.sh "$t/slip" wrong-key; e=protocol/explore.mjs
node $e "$t/ck" >$o/shipped_node.json & bun $e "$t/ck" >$o/shipped_bun.json & node $e "$t/ck" shipped --no-faults >$o/shipped_no_faults.json & node $e "$t/ck" repair >$o/repair.json & wait
node $e "$t/ck" repair-own-key >$o/repair_own_key.json & node $e "$t/ck" repair --provider-forgets >$o/provider_forgets.json & node $e "$t/slip" >$o/server_slip_shipped.json & node $e "$t/slip" repair >$o/server_slip_repair.json &
MAX_JOBS=2 node $e "$t/ck" >$o/shipped_jobs2.json & MAX_JOBS=2 node $e "$t/ck" repair >$o/repair_jobs2.json & wait; grep -H -A1 'states\|charged at most\|always still' $o/*.json
cp -r protocol/dpor "$t/dpor"; "$TAUTC" test --sim --dpor --shrink --std-dir "$TAUT_STD_DIR" "$t/dpor" </dev/null | tee $o/dpor.txt
[ -n "$tla" ] && for v in shipped repair ownkey forgets; do "$tla/node_modules/.bin/tla" protocol/Checkout.tla -config protocol/$v.cfg -noTE -metadir "$t/m_$v" >$o/tla_$v.txt 2>&1 </dev/null; grep -H "violated\|distinct\|No error" $o/tla_$v.txt | tail -3; done
echo "# timing, one process at a time"; bun exp/timing.ts; bun exp/overlap.ts "$snap" | tee results/overlap.jsonl; exp/timing_checkout.sh "$snap" | tee results/timing_checkout.jsonl
