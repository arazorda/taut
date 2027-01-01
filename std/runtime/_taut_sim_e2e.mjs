// Interrupted-execution & deploy-skew simulation harness (`_taut_sim_e2e.mjs`, RFC-0001 §9.3 & §11 Gate 2).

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

export const BROWSER_BOUNDARY_INTERLEAVINGS = Object.freeze([
  Object.freeze(["CompositionStarted", "DraftChanged", "RemoteRefreshCompleted", "CompositionCommitted"]),
  Object.freeze(["CompositionStarted", "RemoteRefreshCompleted", "DraftChanged", "CompositionCommitted"]),
  Object.freeze(["DraftChanged", "CompositionStarted", "DraftChanged", "RemoteRefreshCompleted", "CompositionCommitted"]),
  Object.freeze(["CompositionStarted", "DraftChanged", "CompositionCommitted", "RemoteRefreshCompleted"]),
]);

function normalizeInvariantResult(res) {
  if (res === true || res === undefined) return { ok: true, reason: "" };
  if (res && typeof res === "object") {
    return { ok: Boolean(res.ok), reason: String(res.reason || res.message || (res.ok ? "" : "Invariant violated")) };
  }
  return { ok: Boolean(res), reason: res ? "" : "Invariant violated" };
}

/** Deterministic delta-debugging (`ddmin`) + right-to-left 1-minimal trace shrinker. */
export async function shrinkTrace(trace, fails) {
  let current = Array.from(trace);
  if (current.length <= 1) return current;

  let granularity = 2;
  while (current.length >= 2) {
    const chunkSize = Math.max(1, Math.floor(current.length / granularity));
    let reduced = false;

    if (granularity > 2) {
      for (let start = 0; start < current.length; start += chunkSize) {
        const subset = current.slice(start, start + chunkSize);
        if (subset.length > 0 && subset.length < current.length && (await fails(subset))) {
          current = subset;
          granularity = 2;
          reduced = true;
          break;
        }
      }
      if (reduced) continue;
    }

    for (let start = 0; start < current.length; start += chunkSize) {
      const end = Math.min(current.length, start + chunkSize);
      const complement = current.slice(0, start).concat(current.slice(end));
      if (complement.length > 0 && complement.length < current.length && (await fails(complement))) {
        current = complement;
        granularity = Math.max(2, granularity - 1);
        reduced = true;
        break;
      }
    }

    if (!reduced) {
      if (granularity >= current.length) break;
      granularity = Math.min(current.length, granularity * 2);
    }
  }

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

function normalizeSpecs(raw, defaults, kind, allowRecord = false) {
  if (!raw || (Array.isArray(raw) && raw.length === 0 && !allowRecord)) {
    return defaults.map((name) => ({ name, run: null }));
  }
  if (Array.isArray(raw)) {
    return raw.map((item) => {
      if (typeof item === "string") return { name: item, run: null };
      if (item && typeof item === "object" && typeof item.name === "string") {
        return { name: item.name, run: typeof item.run === "function" ? item.run : null };
      }
      throw new TypeError(`Each ${kind} must be a string or { name, run }`);
    });
  }
  if (allowRecord && typeof raw === "object") {
    return Object.entries(raw).map(([name, fn]) => ({ name, run: typeof fn === "function" ? fn : null }));
  }
  throw new TypeError(`${kind}s must be an array${allowRecord ? " or Record<name, fn>" : ""}`);
}

function buildCandidatePlans(cpSpecs, cpIdx, scSpec, includeReconcile) {
  const prefix = cpSpecs.slice(0, cpIdx + 1).map((c, index) => ({ kind: "checkpoint", name: c.name, index }));
  const checkpoint = cpSpecs[cpIdx].name;
  const finish = (steps, variant) => {
    if (includeReconcile) steps.push({ kind: "reconcile", name: "reconcile", afterScenario: scSpec.name });
    return { checkpoint, scenario: scSpec.name, variant, steps };
  };
  if (scSpec.name === "browser_boundary_events" && !scSpec.run) {
    return BROWSER_BOUNDARY_INTERLEAVINGS.map((seq, iv) =>
      finish(
        [...prefix, ...seq.map((name) => ({ kind: "browser_boundary", scenario: "browser_boundary_events", name, interleaving: iv }))],
        `interleaving_${iv}`,
      ),
    );
  }
  return [finish([...prefix, { kind: "scenario", name: scSpec.name, atCheckpoint: checkpoint }], "default")];
}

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

  const cpSpecs = normalizeSpecs(checkpoints, DEFAULT_CHECKPOINTS, "checkpoint");
  const scSpecs = normalizeSpecs(scenarios, DEFAULT_SCENARIOS, "scenario", true);
  const cpNames = cpSpecs.map((c) => c.name);
  const cpMap = new Map(cpSpecs.map((c) => [c.name, c]));
  const scMap = new Map(scSpecs.map((s) => [s.name, s]));

  async function runStep(world, step, ctx) {
    if (step.kind === "checkpoint") {
      const fn = cpMap.get(step.name)?.run;
      if (fn) await fn(world, ctx);
      else if (typeof runCheckpoint === "function") await runCheckpoint(world, step.name, ctx);
      else if (typeof world?.runCheckpoint === "function") await world.runCheckpoint(step.name, ctx);
    } else if (step.kind === "browser_boundary") {
      if (typeof runBrowserBoundaryEvent === "function") await runBrowserBoundaryEvent(world, step.name, ctx);
      else if (typeof runScenario === "function") await runScenario(world, "browser_boundary_events", { ...ctx, boundaryEvent: step.name });
      else if (typeof world?.onBrowserBoundaryEvent === "function") await world.onBrowserBoundaryEvent(step.name, ctx);
      else if (typeof world?.runScenario === "function") await world.runScenario("browser_boundary_events", { ...ctx, boundaryEvent: step.name });
    } else if (step.kind === "scenario") {
      const fn = scMap.get(step.name)?.run;
      if (fn) await fn(world, ctx);
      else if (typeof runScenario === "function") await runScenario(world, step.name, ctx);
      else if (typeof world?.runScenario === "function") await world.runScenario(step.name, ctx);
    } else if (step.kind === "reconcile") {
      if (typeof reconcile === "function") await reconcile(world, ctx);
      else if (typeof world?.reconcile === "function") await world.reconcile(ctx);
    }
  }

  async function executeTrace(steps) {
    const world = typeof createWorld === "function" ? await createWorld() : {};
    const executed = [];
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const ctx = { stepIndex: i, step, trace: executed, checkpoints: cpNames };
      try {
        await runStep(world, step, ctx);
      } catch (err) {
        executed.push(step);
        return { ok: false, reason: `Uncaught error at step '${step.name}': ${err?.message || err}`, failedAtStep: i, executed, world };
      }
      executed.push(step);
      let inv;
      try { inv = normalizeInvariantResult(await invariant(world, executed)); }
      catch (err) { inv = { ok: false, reason: `Invariant threw: ${err?.message || err}` }; }
      if (!inv.ok) return { ok: false, reason: inv.reason, failedAtStep: i, executed, world };
    }
    return { ok: true, reason: "", failedAtStep: -1, executed, world };
  }

  const includeReconcile = typeof reconcile === "function" || createWorld === null;
  let explored = 0;
  const violations = [];
  const checkpointsTested = new Set();
  const scenariosTested = new Set();

  for (let cpIdx = 0; cpIdx < cpSpecs.length; cpIdx++) {
    for (const scSpec of scSpecs) {
      for (const plan of buildCandidatePlans(cpSpecs, cpIdx, scSpec, includeReconcile)) {
        explored++;
        checkpointsTested.add(plan.checkpoint);
        scenariosTested.add(plan.scenario);
        const res = await executeTrace(plan.steps);
        if (res.ok) continue;

        const originalTrace = res.executed;
        let shrunkTrace = originalTrace;
        let finalWorld = res.world;
        let finalReason = res.reason;
        if (shrink && originalTrace.length > 1) {
          shrunkTrace = await shrinkTrace(originalTrace, async (cand) => !(await executeTrace(cand)).ok);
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

  return {
    ok: violations.length === 0,
    explored,
    checkpointsTested: Array.from(checkpointsTested),
    scenariosTested: Array.from(scenariosTested),
    failure: violations[0] ?? null,
    violations,
  };
}
