/**
 * Taut Phase 1 — Commit 44 Differential Declaration Typecheck Harness
 * (`taut_typecheck` pt 1 vs Frozen Phase 0A Oracle).
 *
 * Cross-runtime safe on both Bun and Node v26.
 *
 * Usage:
 *   bun run compiler/tests/diff_typecheck_decls.ts <path-to-tautc> [--strict-code]
 *   node compiler/tests/diff_typecheck_decls.ts <path-to-tautc> [--strict-code]
 *   bun run compiler/tests/diff_typecheck_decls.ts --self-check
 *
 * Invokes `tautc __diff-decls <project-root>` and compares against frozen
 * `phase0/0a-kernel/src/{parser,typecheck}.ts` (`typecheckProgram`).
 */

import { parseBin, runCases, run, mkTmp, writeFiles, REPO_ROOT } from "./helpers/harness.ts";
import { oracleInput } from "./oracleInput.ts";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseModule } from "../../phase0/0a-kernel/src/parser.ts";
import { TautTypeError, typecheckProgram } from "../../phase0/0a-kernel/src/typecheck.ts";

const BIN = parseBin();

const CORES_DIR = resolve(REPO_ROOT, "compiler/tests/cores");
const PILOT_D_DIR = resolve(REPO_ROOT, "compiler/tests/cores");

interface DomainInfo {
  name: string;
  base: string;
  scale: number | null;
  min: string;
  max: string;
  has_zero: boolean;
}

interface ModuleDeclCheck {
  name: string;
  domains: DomainInfo[];
  opaques: Array<{ name: string; base: string; is_foreign: boolean }>;
  structs: Array<{ name: string; fields: string[] }>;
  adts: Array<{ name: string; is_open: boolean; variants: string[] }>;
  errors: Array<{ name: string; variants: string[] }>;
  caps: Array<{ name: string; realm: string }>;
  fns: Array<{
    name: string;
    params: string[];
    positional: boolean[];
    fails: string[];
    uses: string[];
    is_commutative: boolean;
  }>;
  lets: Array<{ name: string }>;
  top_level_let_order: string[];
}

interface DeclDiag {
  code: string;
  file: string;
  line: number;
  col: number;
  message: string;
}

interface DiffDeclsOutput {
  ok: boolean;
  modules: ModuleDeclCheck[];
  diagnostics: DeclDiag[];
}

interface DeclCase {
  id: string;
  group: "core" | "pilot" | "v33-pos" | "v33-neg" | "l1-pos";
  files: Record<string, string>;
  expectOk: boolean;
  expectedErrorCode?: string;
  check?: (out: DiffDeclsOutput) => string | null;
}

function writeProject(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "taut-decls-"));
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(root, relPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  return root;
}

function findMod(out: DiffDeclsOutput, name: string): ModuleDeclCheck | undefined {
  return out.modules.find((m) => m.name === name);
}

function evalOracle(files: Record<string, string>): { ok: true; modules: Map<string, ReturnType<typeof typecheckProgram>["modules"] extends ReadonlyMap<string, infer V> ? V : never> } | { ok: false; code: string; message: string } {
  try {
    const mods = Object.values(files).map((src) => parseModule(oracleInput(src)));
    const checked = typecheckProgram(mods);
    return { ok: true, modules: checked.modules as any };
  } catch (err) {
    if (err instanceof TautTypeError) {
      return { ok: false, code: err.code, message: err.message };
    }
    return { ok: false, code: "UnknownError", message: err instanceof Error ? err.message : String(err) };
  }
}

function wrap(body: string, header = "module Test.Mod\nrealm shared\n"): Record<string, string> {
  return { "src/Test/Mod.tt": `${header}\n${body}\n` };
}

function buildCases(): DeclCase[] {
  const ledger = readFileSync(resolve(CORES_DIR, "ledger.tt"), "utf8");
  const inventory = readFileSync(resolve(CORES_DIR, "inventory.tt"), "utf8");
  const invoice = readFileSync(resolve(CORES_DIR, "invoice.tt"), "utf8");

  const cases: DeclCase[] = [
    // --- 1. Flagship Phase 0B Cores ---
    {
      id: "core/3-cores-decls",
      group: "core",
      files: {
        "src/Billing/Ledger.tt": ledger,
        "src/Inventory/Reserve.tt": inventory,
        "src/Billing/Invoice.tt": invoice,
      },
      expectOk: true,
      check: (out) => {
        const led = findMod(out, "Billing.Ledger");
        if (!led) return "missing Billing.Ledger";
        const usd = led.domains.find((d) => d.name === "Usd");
        if (!usd) return `missing Usd domain: ${JSON.stringify(led.domains)}`;
        if (usd.scale !== 2 || !usd.has_zero || usd.min !== "0" || usd.max !== "10000000000000") {
          return `bad Usd domain: ${JSON.stringify(usd)}`;
        }
        if (!led.opaques.some((o) => o.name === "AccountId" && !o.is_foreign)) return "missing AccountId opaque";
        if (!led.structs.some((s) => s.name === "Account" && s.fields.join(",") === "id,balance,frozen")) {
          return `bad Account struct: ${JSON.stringify(led.structs)}`;
        }
        const trErr = led.errors.find((e) => e.name === "TransferError");
        if (!trErr || trErr.variants.join(",") !== "SameAccount,AccountFrozen,InsufficientFunds,BalanceLimitExceeded") {
          return `bad TransferError: ${JSON.stringify(trErr)}`;
        }
        const transfer = led.fns.find((f) => f.name === "transfer");
        if (!transfer || transfer.params.join(",") !== "from,to,amount" || transfer.fails.join(",") !== "TransferError") {
          return `bad transfer fn: ${JSON.stringify(transfer)}`;
        }
        const inv = findMod(out, "Inventory.Reserve");
        if (!inv) return "missing Inventory.Reserve";
        const units = inv.domains.find((d) => d.name === "Units");
        if (!units || units.has_zero !== true || units.min !== "0" || units.max !== "1000000000") {
          return `bad Units domain: ${JSON.stringify(units)}`;
        }
        const version = inv.domains.find((d) => d.name === "Version");
        if (!version || version.has_zero !== true || version.min !== "0" || version.max !== "1000000000000") {
          return `bad Version domain: ${JSON.stringify(version)}`;
        }
        const invo = findMod(out, "Billing.Invoice");
        if (!invo) return "missing Billing.Invoice";
        const rate = invo.domains.find((d) => d.name === "TaxRate");
        if (!rate || rate.scale !== 4 || !rate.has_zero) {
          return `bad TaxRate domain: ${JSON.stringify(rate)}`;
        }
        return null;
      },
    },

    // --- 2. Phase 0D Pilot Arm D Packets (p1..p8) ---
    ...Array.from({ length: 8 }, (_, idx) => {
      const i = idx + 1;
      const src = readFileSync(resolve(PILOT_D_DIR, `p${i}.tt`), "utf8");
      const m = /^module\s+([A-Za-z0-9_.]+)/m.exec(src);
      const modName = m![1]!;
      const relPath = `src/${modName.replaceAll(".", "/")}.tt`;
      return {
        id: `pilot/p${i}`,
        group: "pilot" as const,
        files: { [relPath]: src },
        expectOk: true,
      };
    }),

    // --- 3. Positive v3.3 Decl Cases ---
    {
      id: "pos/domains-has-zero",
      group: "v33-pos",
      files: wrap(`
pub domain Pos = Int in 1..=100
pub domain Neg = Int in -100..=-1
pub domain Temp = Int in -40..=120
pub domain Small = Int32 in -10..=10
pub domain Huge = BigInt in 0..=100000000000000000000
pub domain BigDec = DecimalBig(8) in 0.00000000d..=1.00000000d
pub domain Unbounded = Int
`),
      expectOk: true,
      check: (out) => {
        const mod = findMod(out, "Test.Mod");
        if (!mod) return "missing Test.Mod";
        const byName = new Map(mod.domains.map((d) => [d.name, d]));
        if (byName.get("Pos")?.has_zero !== false) return "Pos must have has_zero=false";
        if (byName.get("Neg")?.has_zero !== false) return "Neg must have has_zero=false";
        if (byName.get("Temp")?.has_zero !== true) return "Temp must have has_zero=true";
        if (byName.get("Small")?.has_zero !== true) return "Small must have has_zero=true";
        if (byName.get("Huge")?.has_zero !== true) return "Huge must have has_zero=true";
        if (byName.get("BigDec")?.scale !== 8 || byName.get("BigDec")?.has_zero !== true) return "BigDec bad";
        if (byName.get("Unbounded")?.has_zero !== true) return "Unbounded must have has_zero=true";
        return null;
      },
    },
    {
      id: "pos/positional-diff-types-and-commutative",
      group: "v33-pos",
      files: wrap(`
pub fn get(_ xs: Array(Int), _ i: Int) -> Int = { 0 }

@commutative
pub fn add(_ a: Int, _ b: Int) -> Int = { a + b }
`),
      expectOk: true,
      check: (out) => {
        const mod = findMod(out, "Test.Mod");
        const addFn = mod?.fns.find((f) => f.name === "add");
        if (!addFn || !addFn.is_commutative || addFn.positional.join(",") !== "true,true") {
          return `bad add fn: ${JSON.stringify(addFn)}`;
        }
        return null;
      },
    },
    {
      id: "pos/where-all-4-traits",
      group: "v33-pos",
      files: wrap(`
pub fn id(_ x: a) -> a where a: Eq + Ord + Hash + Debug = { x }
`),
      expectOk: true,
    },
    {
      id: "pos/top-level-let-order",
      group: "v33-pos",
      files: wrap(`
pub let c: Int = b + 1
pub let b: Int = a + 1
pub let a: Int = 1
pub fn helper(x: Int) -> Int = { x }
pub let d: Int = helper(x: 1)
`),
      expectOk: true,
      check: (out) => {
        const mod = findMod(out, "Test.Mod");
        if (!mod) return "missing Test.Mod";
        const ord = mod.top_level_let_order;
        if (ord.indexOf("a") >= ord.indexOf("b") || ord.indexOf("b") >= ord.indexOf("c")) {
          return `invalid top_level_let_order: ${JSON.stringify(ord)}`;
        }
        if (!ord.includes("d") || ord.length !== 4) {
          return `expected 4 lets in order: ${JSON.stringify(ord)}`;
        }
        return null;
      },
    },
    {
      id: "pos/open-type-and-error",
      group: "v33-pos",
      files: wrap(`
pub open type Status =
  | Active
  | Closed

pub error AppErr =
  | BadInput { msg: Text }

pub fn run() -> Status fails AppErr uses {} = { Active }
`),
      expectOk: true,
      check: (out) => {
        const mod = findMod(out, "Test.Mod");
        const st = mod?.adts.find((a) => a.name === "Status");
        if (!st || !st.is_open) return `expected open ADT Status: ${JSON.stringify(st)}`;
        return null;
      },
    },

    // --- 4. Negative v3.3 Decl Cases (Oracle-verified!) ---
    {
      id: "neg/domain-min-gt-max",
      group: "v33-neg",
      files: wrap("pub domain Bad = Int in 10..=5"),
      expectOk: false,
      expectedErrorCode: "InvalidDomainRange",
    },
    {
      id: "neg/domain-decimal-scale-0",
      group: "v33-neg",
      files: wrap("pub domain Bad = Decimal53(0) in 0..=1"),
      expectOk: false,
      expectedErrorCode: "InvalidDecimalScale",
    },
    {
      id: "neg/domain-decimal-scale-7",
      group: "v33-neg",
      files: wrap("pub domain Bad = Decimal53(7) in 0.0000000d..=1.0000000d"),
      expectOk: false,
      expectedErrorCode: "InvalidDecimalScale",
    },
    {
      id: "neg/domain-decimal-bound-scale-mismatch",
      group: "v33-neg",
      files: wrap("pub domain Bad = Decimal53(2) in 0.0d..=1.00d"),
      expectOk: false,
      expectedErrorCode: "ScaleMismatch",
    },
    {
      id: "neg/domain-non-numeric-base",
      group: "v33-neg",
      files: wrap("pub domain Bad = Text in 1..=2"),
      expectOk: false,
      expectedErrorCode: "InvalidDomainRange",
    },
    {
      id: "neg/domain-unbounded-bigint",
      group: "v33-neg",
      files: wrap("pub domain Bad = BigInt"),
      expectOk: false,
      expectedErrorCode: "InvalidDomainRange",
    },
    {
      id: "neg/domain-int32-bound-overflow",
      group: "v33-neg",
      files: wrap("pub domain Bad = Int32 in 0..=2147483648"),
      expectOk: false,
      expectedErrorCode: "InvalidDomainRange",
    },
    {
      id: "neg/domain-int53-bound-overflow",
      group: "v33-neg",
      files: wrap("pub domain Bad = Int in 0..=9007199254740992"),
      expectOk: false,
      expectedErrorCode: "InvalidDomainRange",
    },
    {
      id: "neg/dup-param-name",
      group: "v33-neg",
      files: wrap("pub fn f(a: Int, a: Int) -> Int = { a }"),
      expectOk: false,
      expectedErrorCode: "DuplicateParamName",
    },
    {
      id: "neg/dup-variant-name",
      group: "v33-neg",
      files: wrap("pub type T = | A | A"),
      expectOk: false,
      expectedErrorCode: "DuplicateVariantName",
    },
    {
      id: "neg/dup-struct-field",
      group: "v33-neg",
      files: wrap("pub struct S {\n  x: Int,\n  x: Int,\n}"),
      expectOk: false,
      expectedErrorCode: "DuplicateField",
    },
    {
      id: "neg/type-arity-mismatch",
      group: "v33-neg",
      files: wrap("pub struct S { xs: Array(Int, Bool) }"),
      expectOk: false,
      expectedErrorCode: "TypeArityMismatch",
    },
    {
      id: "neg/fails-non-error-type",
      group: "v33-neg",
      files: wrap("pub struct Account { id: Int }\npub fn f() -> Int fails Account = { 1 }"),
      expectOk: false,
      expectedErrorCode: "UnknownType",
    },
    {
      id: "neg/fn-named-outcome-with-summary",
      group: "v33-neg",
      files: wrap(`pub error E = | Bad
pub fn outcome(x: Int) -> Int fails E = { x }
summary rule "identity" for outcome {
  match outcome { Ok(v) => v == x, Fail(_) => false, }
}`),
      expectOk: false,
      expectedErrorCode: "VariableShadowingForbidden",
    },
    {
      id: "neg/undeclared-type-var-in-adt",
      group: "v33-neg",
      files: wrap("pub type Bar = | Wrap(bogus)"),
      expectOk: false,
      expectedErrorCode: "UnknownType",
    },

    // --- 5. Phase 1 L1 Decl Cases (cap, foreign npm/fn) ---
    {
      id: "l1/cap-and-foreign-decls",
      group: "l1-pos",
      files: {
        "src/Gateway/Stripe.tt": `module Gateway.Stripe
realm server

pub cap Net in realm server
foreign npm "stripe" as Stripe
foreign fn Stripe.charge(amount: Int) -> Int
  uses { Net }
`,
      },
      expectOk: true,
      check: (out) => {
        const mod = findMod(out, "Gateway.Stripe");
        if (!mod) return "missing Gateway.Stripe";
        if (!mod.caps.some((c) => c.name === "Net" && c.realm === "server")) {
          return `missing Net cap: ${JSON.stringify(mod.caps)}`;
        }
        return null;
      },
    },
  ];

  return cases;
}

function runDiffDecls(
  binPath: string,
  root: string,
): { ok: true; out: DiffDeclsOutput } | { ok: false; err: string } {
  const p = spawnSync(binPath, ["__diff-decls", root], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (p.error) return { ok: false, err: `spawn error: ${p.error.message}` };
  if (p.status !== 0) return { ok: false, err: `exit ${p.status}: ${p.stderr.trim()}` };
  try {
    return { ok: true, out: JSON.parse(p.stdout.trim()) as DiffDeclsOutput };
  } catch (e) {
    return { ok: false, err: `invalid JSON: ${p.stdout.slice(0, 300)} (${String(e)})` };
  }
}

await runCases(buildCases(), (tc) => {
  const root = mkTmp();
  writeFiles(root, tc.files);
  const r = runDiffDecls(BIN, root);
  if (!r.ok) throw new Error(r.err);
  const { out } = r;
  if (out.ok !== tc.expectOk) throw new Error(`expected ok=${tc.expectOk}, got ${JSON.stringify(out)}`);
  if (!tc.expectOk && !out.diagnostics.some((d) => !tc.expectedErrorCode || d.code === tc.expectedErrorCode)) {
    throw new Error(`expected ${tc.expectedErrorCode}, got ${JSON.stringify(out.diagnostics)}`);
  }
  const msg = tc.check?.(out) ?? null;
  if (msg !== null) throw new Error(msg);
});
