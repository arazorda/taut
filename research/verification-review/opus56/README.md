# Verification review (independent study "opus56")

- [REPORT.md](REPORT.md): findings, evidence, competing designs, recommendation
- [SPEC-PROPOSAL.md](SPEC-PROPOSAL.md): replacement for the assurance parts of `SPEC.md`
- [evaluation/REQUIREMENTS.md](evaluation/REQUIREMENTS.md): requirements, defects and criteria, written before the experiments
- [prototype/](prototype/): checker for the proposed design (`rules.ts`), one-page guide, five rewritten modules
- [experiments/](experiments/): scripts, agent sources and `results/*.json`

Nothing outside this folder was changed. Nothing here is production code.

## Reproduce

Measured on commit `464088f` with Bun 1.4.5, Node 26.15.1, Z3 5.5.0 and a release build of `tautc`.
The verifier, `packages/` and `examples/` are identical at `a0f81d2`.

```sh
T=$(mktemp -d); git archive 464088f | tar -x -C $T
(cd $T/compiler && blood build --release --opt 3 --lto thin taut_driver.main)     # about 2 minutes
export TAUTC=<that binary> TAUT_HOME=$T TAUT_STD_DIR=$T/std
cap="python3 experiments/leak/cap.py 2500 900"       # memory (MB) and time cap: use it, see E10

$cap bun prototype/rules.ts prototype/cases/payment --unpinned
$cap bun experiments/matrix.ts $T                    # E2, about 2 minutes, 0.8 GB
$cap bun experiments/cost.ts $T                      # E5
bun experiments/rival_cost.ts                        # E5b
$cap bun experiments/pilot.ts <checkout of this repo>      # E6
$cap bun experiments/corpus.ts $T                    # E1, E7
$cap bun experiments/agent_score.ts experiments/agents/runs     # E8
$cap bun experiments/agent_literal.ts experiments/agents/runs   # E8b
$cap bun experiments/template.ts                     # E9
$cap $TAUTC verify --no-cache experiments/leak/chain           # E10: 10 calls, 36 MB. Do not raise to 21 uncapped.
$cap $TAUTC verify --no-cache experiments/leak/chain-summary   # E10: 21 calls through a summary, 4 MB
```

E4a needs `TautWs.Protocol` built with its functions exported, because the shipped module exports none: copy the
package, replace `pub fn` with `pub export fn`, run `tautc build --js`, then
`bun experiments/ws_conformance.mjs <TautWs.Protocol.mjs> packages/taut-ws/runtime/taut_ws.mjs`.
For the first released runtime use `git show b013a82:packages/taut-ws/runtime/taut_ws.mjs`.

E4b: `tautc build` the apps in `experiments/popover-app` and `experiments/popover-app-stateless`, then
`bun experiments/popover_browser.ts <dist>` (needs Chromium).
