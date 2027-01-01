interface Vc { id: string; kind: string; passed: boolean }
interface Rule { module: string; label: string; required: string; status: string; admitted: number; states?: number; exhausted: boolean; cached: boolean }
interface Body { function: string; required: boolean; status: string; detail: string }

/** One `tautc verify --json` run. */
export interface VerifyRun {
  name: string;
  rules: Rule[];
  safety: Body[];
  report: { modules: Array<{ module: string; functions: Array<{ fnName: string; status: string; vcs: Vc[] }> }> };
}

// Removing a rule or weakening its evidence must fail here even when the lock file is regenerated with it.
const PROTECTED_RULES = [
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
] as const;

const PROVED_MODULES = ["Std.Schedule", "Std.CircuitBreaker", "Std.RateLimiter", "Std.Outbox", "Std.Durable"];

const PROVED_SAFE = [
  "Core.Map.is_empty", "Core.Map.size", "Core.Map.get", "Core.Map.contains", "Core.Map.min_entry", "Core.Map.max_entry",
  "Std.HttpClient.effective_attempt_timeout", "Std.HttpClient.compute_wait_ms", "Std.HttpClient.settle",
  "TautPg.Validator.collect_lower", "TautPg.Validator.collect_raw",
  "Regex.Nfa.parse_uint_loop", "Regex.Nfa.flatten_states_loop", "Regex.Nfa.append_ranges_flat",
  "Regex.Nfa.step_threads_loop", "Regex.Nfa.push_node",
  "Workshop.RoomStore.build_live_options_loop", "Workshop.UiView.zip_options_loop", "Workshop.Wire.tally_unique_votes",
];

const REPLAYED = [
  "Workshop.RoomStore.verify_presenter_token_db", "TautPg.Outbox.sqlite_claim_rows_loop", "TautPg.Outbox.pg_claim_rows_loop",
];

/** Reports evidence that got weaker in runs that otherwise satisfied their own lock files. */
export function verificationErrors(runs: VerifyRun[]): string[] {
  const rules = runs.flatMap((run) => run.rules);
  const bodies = runs.flatMap((run) => run.safety);
  const functions = runs.flatMap((run) => run.report.modules.flatMap((m) =>
    m.functions.map((f) => ({ ...f, run: run.name, module: m.module, name: `${m.module}.${f.fnName}`, open: f.vcs.filter((vc) => !vc.passed) }))));
  const errors: string[] = [];
  const need = (ok: boolean, message: string): void => { if (!ok) errors.push(message); };

  for (const run of runs) need(run.report.modules.length > 0, `${run.name} verified no modules`);
  for (const r of rules) need(r.status === r.required, `${r.module} "${r.label}" is ${r.status}, required ${r.required}`);
  for (const b of bodies) need(b.status !== "Refuted" && (!b.required || b.status === "ProvedSafe"), `${b.function} is ${b.status}`);

  for (const [module, label, status] of PROTECTED_RULES) {
    const found = rules.filter((r) => r.module === module && r.label === label);
    const r = found[0];
    need(found.length === 1 && r?.status === status && !r.cached && (status === "Proved" || (r.exhausted && !!r.states)),
      `${module} "${label}" must be ${status}`);
  }
  for (const module of PROVED_MODULES) {
    const own = functions.filter((f) => f.module === module);
    need(own.some((f) => f.vcs.length > 0) && own.every((f) => f.status === "Proved" && !f.open.length), `${module} must be proved`);
  }
  for (const name of PROVED_SAFE) {
    const found = bodies.filter((b) => b.function === name);
    need(found.length === 1 && found[0]!.status === "ProvedSafe" && !functions.some((f) => f.name === name && f.open.length), `${name} must be proved safe`);
  }
  for (const b of bodies) {
    need(!REPLAYED.includes(b.function) || !b.detail.startsWith("Unreplayed solver candidate"), `${b.function} lost its replay`);
  }
  for (const f of functions.filter((f) => f.run !== "std")) {
    if (f.status === "Refuted" || f.module === "Regex.Nfa") {
      const open = f.open.filter((vc) => vc.kind === "ArrayBounds" || vc.kind === "DivByZero").map((vc) => vc.kind).join();
      // The debug callback of `biz_cast_vote` divides by `zero_guard` to show that a filtered log never runs it.
      need(open === (f.name === "WorkshopOtel.App.biz_cast_vote" ? "DivByZero" : ""), `${f.name} has open bounds or division conditions: ${open}`);
    }
    need(f.name !== "TautOs.Fs.sim_write_node_op" || !f.open.some((vc) => vc.kind === "IntOverflow"), `${f.name} lost the type of its filtered entries`);
  }
  return errors;
}
