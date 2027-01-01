// Every module in the frozen Phase 0 tests, cores and pilot packets must parse,
// format and typecheck in tautc exactly as it does in the frozen Phase 0A oracle.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { TautSyntaxError } from "../../phase0/0a-kernel/src/ast.ts";
import { parseModule } from "../../phase0/0a-kernel/src/parser.ts";
import { PatternCompileError } from "../../phase0/0a-kernel/src/patterns.ts";
import { TautTypeError, typecheckModule } from "../../phase0/0a-kernel/src/typecheck.ts";
import { parseBin, REPO_ROOT, run, runCases } from "./helpers/harness.ts";
import { oracleInput, tautInput } from "./oracleInput.ts";

const BIN = parseBin();
const KERNEL_TESTS = join(REPO_ROOT, "phase0/0a-kernel/tests");

// Supported by Phase 1 and rejected by Phase 0A: `foreign npm` and `remote fn`.
// typecheck.test.ts:1450 collides with the `outcome` that a summary binds.
const EXTENSIONS = new Set(["parser.test.ts:570", "typecheck.test.ts:1450", "typecheck.test.ts:1484", "typecheck.test.ts:2148"]);

// SPEC §4.2 needs `decreases` on recursion; Phase 0A had no termination check.
const NEEDS_DECREASES = new Set(["interpreter.test.ts:1349", "interpreter.test.ts:1363"]);

/** Module sources by origin: `.tt` files, and the string literals of the kernel tests. */
function collectCorpus(): { id: string; src: string }[] {
  const bySource = new Map<string, string>();
  const add = (id: string, raw: string) => {
    const src = raw.replace(/\r\n/g, "\n");
    if (/^\s*module\s+[A-Z]/.test(src) && !bySource.has(src)) bySource.set(src, id);
  };
  for (const dir of ["phase0/0b-verify/cores", "phase0/0d-audit-pilot/arms/arm_d_taut"]) {
    for (const name of readdirSync(join(REPO_ROOT, dir))) if (name.endsWith(".tt")) add(name, readFileSync(join(REPO_ROOT, dir, name), "utf8"));
  }
  for (const name of ["parser.test.ts", "typecheck.test.ts", "interpreter.test.ts"]) {
    const file = ts.createSourceFile(name, readFileSync(join(KERNEL_TESTS, name), "utf8"), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      const id = `${name}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
      if (ts.isStringLiteralLike(node)) add(id, node.text);
      else if (ts.isCallExpression(node) && node.expression.getText() === "wrapModule" && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0]!)) {
        add(id, `module Test.Mod\nlevel L3\nrealm shared\n\n${node.arguments[0].text}\n`);
      } else ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return [...bySource].map(([src, id]) => ({ id, src }));
}

type Parsed = ReturnType<typeof parseModule>;

/** What the formatter must keep: declarations with their parameters, and every unary minus. */
function shape({ decls }: Parsed): string {
  let minuses = 0;
  JSON.stringify(decls, (_, node) => {
    if (node?.kind === "UnaryExpr" && node.op === "-") minuses++;
    return typeof node === "bigint" ? 0 : node;
  });
  return JSON.stringify([
    decls.map((d) => [
      d.kind,
      "name" in d ? d.name.name : "",
      "params" in d ? d.params.map((p) => ("positional" in p ? [p.name.name, p.positional] : [])) : [],
    ]),
    minuses,
  ]);
}

/** The oracle's result, or the code of the error it reports. */
function oracle<T>(f: () => T): { value: T } | { code: string } {
  try {
    return { value: f() };
  } catch (e) {
    if (e instanceof TautSyntaxError || e instanceof TautTypeError || e instanceof PatternCompileError) return { code: e.code };
    throw e;
  }
}

function tautc(args: string[], input: string): string {
  const r = run(BIN, args, { input });
  if (r.status !== 0) throw new Error(`tautc ${args.join(" ")} exited ${r.status}: ${r.stderr}`);
  return r.stdout;
}

interface TypecheckReply {
  ok: boolean;
  modules: { narrowings: { target: string }[]; opaque_obligations: { target: string }[] }[];
  diagnostics: { code: string }[];
}

await runCases(collectCorpus(), ({ id, src }) => {
  if (EXTENSIONS.has(id)) return;
  const parsed = oracle(() => parseModule(oracleInput(src)));
  const expected = "code" in parsed ? parsed.code : "ok";
  // The level header exists only in the frozen syntax.
  if (expected === "InvalidAssuranceLevel") return;
  const source = tautInput(src);
  const native: { ok: boolean; code?: string } = JSON.parse(tautc(["__diff-parse"], source));
  if ((native.ok ? "ok" : native.code) !== expected) throw new Error(`parse: oracle ${expected}, tautc ${JSON.stringify(native)}`);
  if ("code" in parsed) return;

  const formatted = tautc(["fmt"], source);
  if (tautc(["fmt"], formatted) !== formatted) throw new Error(`fmt is not idempotent:\n${formatted}`);
  const reparsed = shape(parseModule(oracleInput(formatted)));
  if (reparsed !== shape(parsed.value)) throw new Error(`fmt changed the program: ${shape(parsed.value)} became ${reparsed}`);

  // Some snippets import a module that only their own test provides.
  if (parsed.value.imports.some((i) => i.path.segments[0]?.name !== "Core")) return;
  const checked = oracle(() => typecheckModule(parsed.value));
  const reply: TypecheckReply = JSON.parse(tautc(["__diff-typecheck", "--stdin"], source));
  const codes = reply.diagnostics.map((d) => d.code);
  const got = reply.ok ? "ok" : codes[0];
  const want = NEEDS_DECREASES.has(id) ? "MissingDecreases" : "code" in checked ? checked.code : "ok";
  if (got !== want) throw new Error(`typecheck: oracle ${want}, tautc ${codes.join() || "ok"}`);
  if ("code" in checked || !reply.ok) return;
  const targets = (n: string[], o: string[]) => JSON.stringify([n.sort(), o.sort()]);
  const oracleTargets = targets(checked.value.narrowings.map((n) => n.targetDomain.name), checked.value.opaqueObligations.map((o) => o.targetOpaque.name));
  const nativeTargets = targets(reply.modules[0]!.narrowings.map((n) => n.target), reply.modules[0]!.opaque_obligations.map((o) => o.target));
  if (oracleTargets !== nativeTargets) throw new Error(`narrowings and obligations: oracle ${oracleTargets}, tautc ${nativeTargets}`);
});
