// Adversarial typechecker probes from outside reviews. tautc must accept or
// reject each one as the frozen Phase 0A oracle does.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseModule } from "../../phase0/0a-kernel/src/parser.ts";
import { typecheckProgram } from "../../phase0/0a-kernel/src/typecheck.ts";
import { check, mkTmp, parseBin, run, runCases, TESTS_DIR, writeFiles } from "./helpers/harness.ts";
import { oracleInput } from "./oracleInput.ts";

const BIN = parseBin();
const PROBES = join(TESTS_DIR, "opus_probes");

// Phase 0A has no cap declarations and misses these escapes of ArrayBuilder
// methods and captured regions.
const KNOWN_DIFFERENCES = new Map<string, readonly [oracle: string, native: string]>([
  ["e:realm-omitted-cap", ["UnexpectedToken", "ACCEPT"]],
  ["d:cap-private-xmod", ["UnexpectedToken", "PrivateSymbolAccess"]],
  ["r:reg-pipe-into-outer-closure", ["ACCEPT", "TypeMismatch"]],
  ["y:push-self-let", ["ACCEPT", "TypeMismatch"]],
  ["y:push-self-method-inner", ["ACCEPT", "TypeMismatch"]],
  ["y:pushval-tuple-escape", ["ACCEPT", "TypeMismatch"]],
  ["y:put-pipe", ["ACCEPT", "TypeMismatch"]],
]);

/** Splits `text` at the lines that start with `marker`: the rest of the line, then the body. */
const sections = (text: string, marker: string) => text.split(new RegExp(`^${marker} `, "m")).slice(1).map((s) => {
  const eol = s.indexOf("\n");
  return [s.slice(0, eol).trim(), s.slice(eol + 1)] as const;
});

const probes = readdirSync(PROBES).flatMap((file) => sections(readFileSync(join(PROBES, file), "utf8"), "###").map(([name, body]) => {
  const files = sections(body, "===");
  return { id: `${file.slice(0, -4)}:${name}`, files: files.length ? files : [["Mod.tt", (/^module /m.test(body) ? "" : "module Test.Mod\nrealm shared\n") + body] as const] };
}));

function oracleCode(sources: readonly string[]): string {
  try {
    typecheckProgram(sources.map((s) => parseModule(oracleInput(s))));
    return "ACCEPT";
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
}

await runCases(probes, ({ id, files }) => {
  let r;
  if (files.length > 1) {
    const root = mkTmp();
    writeFiles(root, Object.fromEntries(files));
    r = run(BIN, ["__diff-typecheck", root]);
  } else r = run(BIN, ["__diff-typecheck", "--stdin"], { input: files[0]![1] });
  if (r.status !== 0) throw new Error(`tautc exited ${r.status}: ${r.stderr}`);
  const reply: { ok: boolean; diagnostics: { code: string; message: string }[] } = JSON.parse(r.stdout);
  const oracle = oracleCode(files.map(([, source]) => source));
  const native = reply.ok ? "ACCEPT" : reply.diagnostics[0]!.code;
  const known = KNOWN_DIFFERENCES.get(id);
  const agree = known ? oracle === known[0] && native === known[1] : (oracle === "ACCEPT") === reply.ok;
  if (!agree) throw new Error(`oracle ${oracle}, tautc ${native} ${reply.diagnostics[0]?.message ?? ""}`);
});
for (const id of KNOWN_DIFFERENCES.keys()) check(probes.some((p) => p.id === id), `missing probe ${id}`);
