// Count evidence from the cold verification itself. A satisfied policy may
// still include sampled properties and bodies with unresolved conditions.
export type RuleEvidence = {
  module: string; label: string; required: string; status: string;
  admitted: number; states?: number; steps?: number; exhausted: boolean; cached: boolean;
};
export type BodyEvidence = { function: string; required: boolean; status: string; detail: string };
type Verification = {
  rules: RuleEvidence[];
  safety: BodyEvidence[];
  report: { modules: Array<{
    module: string; functions: Array<{
      fnName: string; status: string; vcs: Array<{ id: string; kind: string; passed: boolean }>;
    }>;
  }> };
};

// These are release requirements. Removing a rule or changing its evidence
// class must be visible even when a new lock file is generated with it.
const protectedRules = [
  ["Checkout.Reply", "only a valid acceptance for this order settles payment", "Proved"],
  ["Checkout.Payment", "on ui", "Proved"],
  ["Checkout.Payment", "on server", "Proved"],
  ["Checkout.Recovery", "at most one provider charge", "ModelChecked"],
  ["Checkout.Recovery", "a saved attempt settles both clients", "ModelChecked"],
  ["Money.Allocate", "split even checked", "Proved"],
  ["Money.Allocate", "split even", "Proved"],
  ["TautPg.Delivery", "only a live claim can settle", "ModelChecked"],
  ["TautPg.Delivery", "delivery survives lease expiry", "ModelChecked"],
  ["TautPg.Delivery", "permanent failures reach the dead letter queue on claim three", "ModelChecked"],
  ["Std.HttpClient", "settlement releases one slot and fences stale completions", "Proved"],
  ["Std.CircuitBreaker", "an admitted probe can settle", "Proved"],
  ["Std.Ui.Pending", "acknowledged operations never replay", "Proved"],
  ["Std.Ui.Pending", "settling removes only that operation", "Proved"],
  ["Std.Ui.Pending", "an uncertain operation keeps its place", "Proved"],
  ["Std.Ui.Storage", "acknowledged entries leave the outbox", "Proved"],
];

export function evidence(target: string, v: Verification) {
  const modules = v.report.modules.map(m => m.module);
  const rules = v.rules.map(r => ({
    module: r.module, label: r.label, required: r.required, status: r.status,
    admitted: r.admitted, states: r.states, steps: r.steps, exhausted: r.exhausted, cached: r.cached,
  }));
  const unresolved = v.report.modules.flatMap(m => m.functions.flatMap(f => {
    const conditions = f.vcs.filter(vc => !vc.passed).map(({ id, kind }) => ({ id, kind }));
    return conditions.length ? [{ function: m.module + "." + f.fnName, rawStatus: f.status, conditions }] : [];
  }));
  const open = new Set(unresolved.map(f => f.function));
  // Proof helpers have their own evidence class. Effects are outside pure
  // safety even if VC generation happens to discover a condition there.
  const bodies = v.safety.filter(f => f.status !== "Proved").map(f => ({
    function: f.function, status: f.status, detail: f.detail, open: open.has(f.function),
  }));
  const conditions = v.report.modules.reduce((n, m) => n + m.functions.reduce((k, f) => k + f.vcs.length, 0), 0);
  return {
    target, modules, rules, unresolved, bodies, conditions,
    mandatory: v.safety.filter(f => f.required).map(f => f.function),
    unreplayed: v.safety.filter(f => f.detail.startsWith("Unreplayed solver candidate") || f.detail === "No executable safety replay").map(f => f.function),
    unconfirmed: v.safety.filter(f => f.detail === "No concrete replay").map(f => f.function),
    safety: v.safety.map(f => f.status),
  };
}

export type Measurements = {
  runtime: string;
  mutations?: string[];
  decoderChecks?: number;
  latency?: Record<string, { medianMs: number }>;
  faults?: Record<string, { proof: string }>;
  schedules?: Record<string, { states: number; steps: number; ciMs: number }>;
};

function count(items: string[]) {
  const totals: Record<string, number> = {};
  for (const item of items) totals[item] = (totals[item] ?? 0) + 1;
  return totals;
}

export function coverage(projects: ReturnType<typeof evidence>[], measurements: Measurements[]) {
  const rules = projects.flatMap(p => p.rules);
  const safety = projects.flatMap(p => p.safety);
  const ordinary = projects.flatMap(p => p.bodies.map(b => ({ ...b, target: p.target })));
  const pure = ordinary.filter(b => b.status !== "Unchecked");
  const limited = pure.filter(b => b.status === "RuntimeGuarded" || b.status === "Unknown");
  const unresolved = projects.flatMap(p => p.unresolved.map(f => ({ target: p.target, ...f })));
  const modules = projects.flatMap(p => p.modules.map(module => ({
    target: p.target, module, rules: p.rules.filter(r => r.module === module).length,
  })));
  const properties = protectedRules.map(([module, label, required]) => {
    const found = rules.filter(r => r.module === module && r.label === label);
    const row = found[0];
    const ok = found.length === 1 && row.required === required && row.status === required && !row.cached
      && (required !== "ModelChecked" || (row.exhausted && !!row.states))
      && (required !== "Tested" || row.admitted > 0);
    return { module, label, required, observed: row?.status ?? "Missing", ok, states: row?.states, admitted: row?.admitted };
  });
  const engines = ["bun", "node"].map(runtime => {
    const data = measurements.filter(m => m.runtime === runtime);
    const benchmark = data.find(m => m.latency);
    const probes = data.flatMap(m => m.mutations ?? []);
    const tabs = Object.entries(benchmark?.faults ?? {}).filter(([, f]) => f.proof === "Refuted").map(([k]) => "Tabs/" + k);
    return { runtime, detected: [...probes, ...tabs], decoderChecks: data.reduce((n, m) => n + (m.decoderChecks ?? 0), 0),
      latency: benchmark?.latency, schedules: benchmark?.schedules };
  });
  return {
    modules, withRules: modules.filter(m => m.rules).length, properties, engines,
    required: count(rules.map(r => r.required)), observed: count(rules.map(r => r.status)),
    bodies: {
      ordinary: ordinary.length, effects: ordinary.length - pure.length,
      pure: pure.length, pureStatus: count(pure.map(b => b.status)),
      withOpenConditions: limited.filter(b => b.open), withoutOpenConditions: limited.filter(b => !b.open),
    },
    conditions: projects.reduce((n, p) => n + p.conditions, 0),
    safety: count(safety), mandatory: projects.flatMap(p => p.mandatory),
    unreplayed: projects.flatMap(p => p.unreplayed),
    unconfirmed: projects.flatMap(p => p.unconfirmed), unresolved,
    openByKind: count(unresolved.flatMap(f => f.conditions.map(vc => vc.kind))),
    rules: projects.flatMap(p => p.rules.map(r => ({ target: p.target, ...r }))),
  };
}

export function coverageMarkdown(c: ReturnType<typeof coverage>) {
  const counts = (values: Record<string, number>) => Object.entries(values).map(([k, n]) => n + " " + k).join(", ") || "none";
  const lines = [
    "## Application verification coverage", "",
    `Rules cover ${c.withRules} of ${c.modules.length} project modules. The observed verdicts include ${counts(c.observed)}.`,
    `Of ${c.bodies.ordinary} ordinary bodies, ${c.bodies.effects} are effectful. The ${c.bodies.pure} pure bodies include ${counts(c.bodies.pureStatus)}. Mandatory safety applies to ${c.mandatory.length} functions.`,
    `Among guarded or unknown pure bodies, ${c.bodies.withOpenConditions.length} have open conditions and ${c.bodies.withoutOpenConditions.length} have none. Unmodeled operations can prevent a proof even when all generated conditions pass.`,
    `Across ${c.conditions} generated conditions, open conditions span ${c.unresolved.length} functions (${counts(c.openByKind)}).`, "",
    `Replay found no concrete violation for ${c.unconfirmed.length} functions with solver candidates. Another ${c.unreplayed.length} functions had no executable replay. Neither result establishes safety.`, "",
    "| Module | Protected property | Required | Observed |",
    "|---|---|---|---|",
    ...c.properties.map(p => `| ${p.module} | ${p.label} | ${p.required} | ${p.observed}${p.states ? " (" + p.states + " states)" : p.required === "Tested" ? " (" + p.admitted + " cases)" : ""} |`), "",
    "### Mutation detection and verification latency", "",
    "Each runtime replays the same defects. Times are median milliseconds for the Tabs benchmark.", "",
    "| Runtime | Detected mutations | Row decoder checks | Cold | Unchanged | Unrelated edit | Rule edit | CI |",
    "|---|---:|---:|---:|---:|---:|---:|---:|",
    ...c.engines.map(e => `| ${e.runtime} | ${e.detected.length} | ${e.decoderChecks} | ${["cold", "unchanged", "unrelated", "changed", "ci"].map(k => e.latency?.[k]?.medianMs ?? "missing").join(" | ")} |`), "",
  ];
  return lines;
}
