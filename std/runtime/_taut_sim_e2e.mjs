// Taut Standard Library — Interrupted-Execution & Deploy-Skew Simulation Harness (`_taut_sim_e2e.mjs`)
// RFC-0001 §9.3 & §11 Gate 2:
// - Suspends execution after EVERY durable/observable checkpoint:
//     intent_persisted -> request_submitted -> provider_accepted -> server_committed -> response_received
// - Systematically explores all 7 fault / skew / browser-boundary scenarios:
//     1. fresh_reload
//     2. concurrent_tab_distinct_opkey
//     3. delayed_earlier_reply
//     4. deploy_skew_prev_client_new_server
//     5. account_switch
//     6. cleared_browser_storage
//     7. browser_boundary_events (CompositionStarted, DraftChanged, RemoteRefreshCompleted, CompositionCommitted)
// - Deterministic delta-debugger trace shrinking (`ddmin` + 1-minimal pass) returning
//   a minimal counterexample sequence whenever an invariant fails.

export const DEFAULT_CHECKPOINTS = Object.freeze([
  "intent_persisted",
  "request_submitted",
  "provider_accepted",
  "server_committed",
  "response_received",
]);

export const DEFAULT_SCENARIOS = Object.freeze([
  "fresh_reload",
  "concurrent_tab_distinct_opkey",
  "delayed_earlier_reply",
  "deploy_skew_prev_client_new_server",
  "account_switch",
  "cleared_browser_storage",
  "browser_boundary_events",
]);

export const BROWSER_BOUNDARY_EVENTS = Object.freeze([
  "CompositionStarted",
  "DraftChanged",
  "RemoteRefreshCompleted",
  "CompositionCommitted",
]);

// Key browser-boundary interleavings exploring remote refresh arriving before,
// during, and after active IME composition & draft edits.
export const BROWSER_BOUNDARY_INTERLEAVINGS = Object.freeze([
  Object.freeze([
    "CompositionStarted",
    "DraftChanged",
    "RemoteRefreshCompleted",
    "CompositionCommitted",
  ]),
  Object.freeze([
    "CompositionStarted",
    "RemoteRefreshCompleted",
    "DraftChanged",
    "CompositionCommitted",
  ]),
  Object.freeze([
    "DraftChanged",
    "CompositionStarted",
    "DraftChanged",
    "RemoteRefreshCompleted",
    "CompositionCommitted",
  ]),
  Object.freeze([
    "CompositionStarted",
    "DraftChanged",
    "CompositionCommitted",
    "RemoteRefreshCompleted",
  ]),
]);

function normalizeInvariantResult(res) {
  if (res === true || res === undefined) return { ok: true, reason: "" };
  if (res === false) return { ok: false, reason: "Invariant violated" };
  if (res && typeof res === "object") {
    return {
      ok: Boolean(res.ok),
      reason: String(res.reason || res.message || (res.ok ? "" : "Invariant violated")),
    };
  }
  return { ok: Boolean(res), reason: res ? "" : "Invariant violated" };
}

/**
 * Deterministic Delta-Debugging (`ddmin`) + 1-minimal trace shrinker.
 * Given a failing `trace` array and an async/sync predicate `fails(candidate)`
 * returning truthy when `candidate` reproduces the failure, returns a minimal
 * subsequence that still fails.
 */
export async function shrinkTrace(trace, fails) {
  let current = Array.from(trace);
  if (current.length <= 1) return current;

  let granularity = 2;
  while (current.length >= 2) {
    const chunkSize = Math.max(1, Math.floor(current.length / granularity));
    let reduced = false;

    // 1. Try single chunks (aggressive subset reduction)
    if (granularity > 2) {
      for (let start = 0; start < current.length; start += chunkSize) {
        const subset = current.slice(start, start + chunkSize);
        if (subset.length > 0 && subset.length < current.length) {
          if (await fails(subset)) {
            current = subset;
            granularity = 2;
            reduced = true;
            break;
          }
        }
      }
      if (reduced) continue;
    }

    // 2. Try complements (removing each chunk)
    for (let start = 0; start < current.length; start += chunkSize) {
      const end = Math.min(current.length, start + chunkSize);
      const complement = current.slice(0, start).concat(current.slice(end));
      if (complement.length > 0 && complement.length < current.length) {
        if (await fails(complement)) {
          current = complement;
          granularity = Math.max(2, granularity - 1);
          reduced = true;
          break;
        }
      }
    }

    if (!reduced) {
      if (granularity >= current.length) break;
      granularity = Math.min(current.length, granularity * 2);
    }
  }

  // Final deterministic 1-minimal sweep from right to left so no redundant step remains
  let changed = true;
  while (changed && current.length > 1) {
    changed = false;
    for (let i = current.length - 1; i >= 0; i--) {
      const candidate = current.slice(0, i).concat(current.slice(i + 1));
      if (candidate.length > 0 && (await fails(candidate))) {
        current = candidate;
        changed = true;
        break;
      }
    }
  }

  return current;
}

function normalizeCheckpoints(raw) {
  const list = Array.isArray(raw) && raw.length > 0 ? raw : DEFAULT_CHECKPOINTS;
  return list.map((item) => {
    if (typeof item === "string") return { name: item, run: null };
    if (item && typeof item === "object" && typeof item.name === "string") {
      return { name: item.name, run: typeof item.run === "function" ? item.run : null };
    }
    throw new TypeError("Each checkpoint must be a string or { name, run }");
  });
}

function normalizeScenarios(raw) {
  if (!raw) {
    return DEFAULT_SCENARIOS.map((name) => ({ name, run: null }));
  }
  if (Array.isArray(raw)) {
    return raw.map((item) => {
      if (typeof item === "string") return { name: item, run: null };
      if (item && typeof item === "object" && typeof item.name === "string") {
        return { name: item.name, run: typeof item.run === "function" ? item.run : null };
      }
      throw new TypeError("Each scenario must be a string or { name, run }");
    });
  }
  if (typeof raw === "object") {
    return Object.entries(raw).map(([name, fn]) => ({
      name,
      run: typeof fn === "function" ? fn : null,
    }));
  }
  throw new TypeError("scenarios must be an array or Record<name, fn>");
}

/**
 * Builds the concrete step plan for suspending after `checkpointIdx` and
 * injecting `scenarioSpec` (plus optional post-fault reconciliation).
 */
function buildCandidatePlans(checkpointSpecs, checkpointIdx, scenarioSpec, includeReconcile) {
  const prefix = [];
  for (let i = 0; i <= checkpointIdx; i++) {
    prefix.push({
      kind: "checkpoint",
      name: checkpointSpecs[i].name,
      index: i,
    });
  }

  const plans = [];
  if (scenarioSpec.name === "browser_boundary_events" && !scenarioSpec.run) {
    for (let iv = 0; iv < BROWSER_BOUNDARY_INTERLEAVINGS.length; iv++) {
      const seq = BROWSER_BOUNDARY_INTERLEAVINGS[iv];
      const steps = prefix.slice();
      for (const ev of seq) {
        steps.push({
          kind: "browser_boundary",
          scenario: "browser_boundary_events",
          name: ev,
          interleaving: iv,
        });
      }
      if (includeReconcile) {
        steps.push({ kind: "reconcile", name: "reconcile", afterScenario: scenarioSpec.name });
      }
      plans.push({
        checkpoint: checkpointSpecs[checkpointIdx].name,
        scenario: scenarioSpec.name,
        variant: `interleaving_${iv}`,
        steps,
      });
    }
  } else {
    const steps = prefix.slice();
    steps.push({
      kind: "scenario",
      name: scenarioSpec.name,
      atCheckpoint: checkpointSpecs[checkpointIdx].name,
    });
    if (includeReconcile) {
      steps.push({ kind: "reconcile", name: "reconcile", afterScenario: scenarioSpec.name });
    }
    plans.push({
      checkpoint: checkpointSpecs[checkpointIdx].name,
      scenario: scenarioSpec.name,
      variant: "default",
      steps,
    });
  }

  return plans;
}

/**
 * Runs the systematic Interrupted-Execution & Deploy-Skew Simulation Harness
 * (RFC-0001 §9.3 & §11 Gate 2).
 */
export async function runInterruptedSim({
  checkpoints = DEFAULT_CHECKPOINTS,
  scenarios = DEFAULT_SCENARIOS,
  createWorld = null,
  runCheckpoint = null,
  runScenario = null,
  runBrowserBoundaryEvent = null,
  reconcile = null,
  invariant = null,
  shrink = true,
  stopOnFirstFailure = true,
} = {}) {
  if (typeof invariant !== "function") {
    throw new TypeError("runInterruptedSim requires an `invariant(world, trace)` function");
  }

  const cpSpecs = normalizeCheckpoints(checkpoints);
  const scSpecs = normalizeScenarios(scenarios);
  const cpMap = new Map(cpSpecs.map((c) => [c.name, c]));
  const scMap = new Map(scSpecs.map((s) => [s.name, s]));

  async function executeTrace(steps) {
    const world = typeof createWorld === "function" ? await createWorld() : {};
    const executed = [];

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const ctx = {
        stepIndex: i,
        step,
        trace: executed,
        checkpoints: cpSpecs.map((c) => c.name),
      };

      try {
        if (step.kind === "checkpoint") {
          const spec = cpMap.get(step.name);
          if (spec?.run) {
            await spec.run(world, ctx);
          } else if (typeof runCheckpoint === "function") {
            await runCheckpoint(world, step.name, ctx);
          } else if (typeof world?.runCheckpoint === "function") {
            await world.runCheckpoint(step.name, ctx);
          }
        } else if (step.kind === "browser_boundary") {
          if (typeof runBrowserBoundaryEvent === "function") {
            await runBrowserBoundaryEvent(world, step.name, ctx);
          } else if (typeof runScenario === "function") {
            await runScenario(world, "browser_boundary_events", { ...ctx, boundaryEvent: step.name });
          } else if (typeof world?.onBrowserBoundaryEvent === "function") {
            await world.onBrowserBoundaryEvent(step.name, ctx);
          } else if (typeof world?.runScenario === "function") {
            await world.runScenario("browser_boundary_events", { ...ctx, boundaryEvent: step.name });
          }
        } else if (step.kind === "scenario") {
          const spec = scMap.get(step.name);
          if (spec?.run) {
            await spec.run(world, ctx);
          } else if (typeof runScenario === "function") {
            await runScenario(world, step.name, ctx);
          } else if (typeof world?.runScenario === "function") {
            await world.runScenario(step.name, ctx);
          }
        } else if (step.kind === "reconcile") {
          if (typeof reconcile === "function") {
            await reconcile(world, ctx);
          } else if (typeof world?.reconcile === "function") {
            await world.reconcile(ctx);
          }
        }
      } catch (err) {
        executed.push(step);
        return {
          ok: false,
          reason: `Uncaught error at step '${step.name}': ${err?.message || err}`,
          failedAtStep: i,
          executed,
          world,
        };
      }

      executed.push(step);

      // Check invariant after EVERY step so mid-flight violations (e.g. account switch leak
      // or premature double-charge) are caught immediately at the exact offending step!
      let inv;
      try {
        inv = normalizeInvariantResult(await invariant(world, executed));
      } catch (err) {
        inv = { ok: false, reason: `Invariant threw: ${err?.message || err}` };
      }
      if (!inv.ok) {
        return {
          ok: false,
          reason: inv.reason,
          failedAtStep: i,
          executed,
          world,
        };
      }
    }

    return {
      ok: true,
      reason: "",
      failedAtStep: -1,
      executed,
      world,
    };
  }

  const includeReconcile = typeof reconcile === "function" || createWorld === null;
  let explored = 0;
  const violations = [];
  const checkpointsTested = new Set();
  const scenariosTested = new Set();

  for (let cpIdx = 0; cpIdx < cpSpecs.length; cpIdx++) {
    for (let scIdx = 0; scIdx < scSpecs.length; scIdx++) {
      const plans = buildCandidatePlans(
        cpSpecs,
        cpIdx,
        scSpecs[scIdx],
        includeReconcile,
      );

      for (const plan of plans) {
        explored += 1;
        checkpointsTested.add(plan.checkpoint);
        scenariosTested.add(plan.scenario);

        const res = await executeTrace(plan.steps);
        if (!res.ok) {
          const originalTrace = res.executed;
          let shrunkTrace = originalTrace;
          let finalWorld = res.world;
          let finalReason = res.reason;

          if (shrink && originalTrace.length > 1) {
            shrunkTrace = await shrinkTrace(originalTrace, async (candidate) => {
              const check = await executeTrace(candidate);
              return !check.ok;
            });
            const verifyShrunk = await executeTrace(shrunkTrace);
            if (!verifyShrunk.ok) {
              finalWorld = verifyShrunk.world;
              finalReason = verifyShrunk.reason;
            }
          }

          const violation = {
            checkpoint: plan.checkpoint,
            scenario: plan.scenario,
            variant: plan.variant,
            reason: finalReason,
            originalTrace,
            shrunkTrace,
            originalLength: originalTrace.length,
            shrunkLength: shrunkTrace.length,
            finalWorld,
          };
          violations.push(violation);

          if (stopOnFirstFailure) {
            return {
              ok: false,
              explored,
              checkpointsTested: Array.from(checkpointsTested),
              scenariosTested: Array.from(scenariosTested),
              failure: violation,
              violations,
            };
          }
        }
      }
    }
  }

  return {
    ok: violations.length === 0,
    explored,
    checkpointsTested: Array.from(checkpointsTested),
    scenariosTested: Array.from(scenariosTested),
    failure: violations[0] ?? null,
    violations,
  };
}
