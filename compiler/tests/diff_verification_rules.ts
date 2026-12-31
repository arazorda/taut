// RFC-0003 failure semantics, executable rules, replay and policy checks.
// Run on Node and Bun with --bin <tautc>. No fixtures depend on the research tree.
import { runSuite } from "./rules/harness.ts";
import { failureParity } from "./rules/failureParity.ts";
import { pureRules } from "./rules/pureRules.ts";
import { policy } from "./rules/policy.ts";
import { applications } from "./rules/applications.ts";
import { machines } from "./rules/machines.ts";
import { replay } from "./rules/replay.ts";
import { dependencies } from "./rules/dependencies.ts";
import { unfolding } from "./rules/unfolding.ts";
import { audit } from "./rules/audit.ts";
import { tasks } from "./rules/tasks.ts";
import { boundaries } from "./rules/boundaries.ts";
import { recovery } from "./rules/recovery.ts";
import { editor } from "./rules/editor.ts";
import { singlePolicy } from "./rules/singlePolicy.ts";

const functions = await runSuite(failureParity);
await runSuite(pureRules);
await runSuite(policy);
await runSuite(applications);
await runSuite(machines);
const mutations = await runSuite(replay);
await runSuite(dependencies);
await runSuite(unfolding);
await runSuite(audit);
await runSuite(tasks);
mutations.push(...await runSuite(recovery));
const rows = await runSuite(boundaries);
mutations.push(...rows.mutations);
await runSuite(editor);
await runSuite(singlePolicy);
console.log(JSON.stringify({ status: "PASS", runtime: "bun" in process.versions ? "bun" : "node", functions, mutations, decoderChecks: rows.decoderChecks }));
