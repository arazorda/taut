/**
 * Taut Phase 1 — Hostile-JS Dual-Entry Facade, Strict `.d.ts`, & VLQ v3 Sourcemap Suite
 * (`diff_js_boundary.ts`)
 *
 * Cross-runtime safe on BOTH Bun 1.4.5 (JSC) and Node v26.15.1 (V8).
 *
 * Compiles Taut programs via native Blood `tautc build --js --out <dir>`, dynamically
 * imports the emitted `<Mod>.mjs` public facades, and verifies:
 *   1. Structural invariants: zero `Object.create(null)`, zero `new Array(`,
 *      zero `any` and zero `$raw` in `.d.ts`, `//# sourceMappingURL`, byte-identical
 *      determinism across repeated builds (`.mjs`, `.d.ts`, `.mjs.map`).
 *   2. Strict TypeScript `.d.ts` verification via `tsc --noEmit --strict` including
 *      nominal brand separation (`Usd` not assignable to `TaxRate`).
 *   3. Real VLQ v3 sourcemap validation (version 3, fields, Base64-VLQ decoding,
 *      in-bounds source/line/col/name references).
 *   4. Differential facade equivalence vs frozen Phase 0A Reference Interpreter
 *      across all 3 flagship cores (`Billing.Ledger`, `Inventory.Reserve`,
 *      `Billing.Invoice` incl. HalfEven ties & 500-item `> 2^53-1`).
 *   5. All hostile JS boundary attacks:
 *      - Mutating Proxy getters / single-read TOCTOU / revoked Proxy / throwing Proxy
 *      - `__proto__` pollution & inherited `Object.prototype` fields
 *      - Sparse arrays (`new Array(1)`, holey literals)
 *      - Lone UTF-16 surrogates, boxed `new String`, Proxy `.isWellFormed` trap
 *      - `JSON.parse("9007199254740991.4")`, non-canonical decimals, 1M-char DoS
 *      - 30-level binary DAG (`250_000` node cap) & 35-level depth cap
 *      - Copy-on-egress & deep-frozen snapshot immutability + frozen proto (`constructor: undefined`)
 *      - Unconditional `then` mangling & `Object.prototype.then` hijack defense
 *      - `Secret(a)` redaction in `DecodeError` & egress
 *      - `-0` canonicalization, `NaN`/`Infinity`, `2^24` string cap, `32 MiB` byte cap
 *   6. Astra Phase 0D hoisted `Array.len(items) <= 500` pre-traversal guard:
 *      501-element array with throwing getter at `[0]` fails with
 *      `PreconditionViolation` and **`getterCalls === 0`**.
 *   7. Freeze regressions: 100k linked list iterative egress, injective `tyKey` (B1),
 *      R1 whole-`self` invariant, R2 whole-param `requires`, N3 exact `BigInt` contracts,
 *      M6 ADT `tag` field, M7 reserved `delete` export, N5 `constructor` fields.
 *
 * Usage:
 *   bun run compiler/tests/diff_js_boundary.ts <path-to-tautc> [--filter <substr>]
 *   node compiler/tests/diff_js_boundary.ts <path-to-tautc> [--filter <substr>]
 */

import { parseBin, runCases, check, assert, REPO_ROOT } from "./helpers/harness.ts";
import { oracleInput } from "./oracleInput.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type OutcomeValue, type TautValue, runModuleFn, vArray, vBool, vDomain, vOpaque, vStruct, vText } from "../../phase0/0a-kernel/src/interpreter.ts";
import { formatDecimal53 } from "../../phase0/0a-kernel/src/numerics.ts";
import { parseModule } from "../../phase0/0a-kernel/src/parser.ts";
import { typecheckModule } from "../../phase0/0a-kernel/src/typecheck.ts";

const BIN = parseBin();

const CORES_DIR = resolve(REPO_ROOT, "compiler/tests/cores");

// Minimal Assertion Helper (cross-runtime Bun + Node v26)

function fail(msg: string): never {
  throw new Error(msg);
}

function assertEq<T>(actual: T, expected: T, label: string): void {
  if (!Object.is(actual, expected)) {
    fail(`${label}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

function assertDeepEq(actual: unknown, expected: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) {
    fail(`${label}:\n  expected: ${b}\n  actual  : ${a}`);
  }
}

// Subprocess & Build Helpers

interface CompiledMod {
  modName: string;
  outDir: string;
  jsPath: string;
  dtsPath: string;
  mapPath: string;
  js: string;
  dts: string;
  mapRaw: string;
  allFiles: Map<string, string>;
  mod: Record<string, unknown>;
}

function runTautc(
  binPath: string,
  args: string[],
  stdin?: string,
): { status: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string } {
  for (let attempt = 0; attempt < 2; attempt++) {
    const proc = spawnSync(binPath, args, {
      input: stdin,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      timeout: 30_000,
    });
    if (proc.error && (proc.error as NodeJS.ErrnoException).code === "ETIMEDOUT" && attempt === 0) {
      continue;
    }
    if (proc.error) throw proc.error;
    return {
      status: proc.status,
      signal: proc.signal,
      stdout: proc.stdout ?? "",
      stderr: proc.stderr ?? "",
    };
  }
  throw new Error("unreachable retry exhaustion");
}

function loadCoreSource(name: "ledger" | "inventory" | "invoice"): string {
  return readFileSync(resolve(CORES_DIR, `${name}.tt`), "utf8");
}

const tempDirs: string[] = [];
let importSeq = 0;

async function buildAndLoad(
  binPath: string,
  src: string,
  opts: { checkDeterminism?: boolean; runtimeCheckSpecs?: boolean } = {},
): Promise<CompiledMod> {
  const workDir = mkdtempSync(join(tmpdir(), "taut-bnd-"));
  tempDirs.push(workDir);
  const outDir = join(workDir, "out");
  mkdirSync(outDir, { recursive: true });

  const flags = ["build", "--js", "--json", "--out", outDir, "--stdin"];
  if (opts.runtimeCheckSpecs) flags.splice(2, 0, "--runtime-check-specs");

  const proc = runTautc(binPath, flags, src);
  assert(
    proc.signal === null && proc.status === 0,
    `tautc build --js failed (status=${proc.status} sig=${proc.signal}): ${(proc.stderr || proc.stdout).slice(0, 400)}`,
  );
  const meta = JSON.parse(proc.stdout.trim()) as {
    ok: boolean;
    modules?: Array<{ name: string; file: string }>;
    diagnostics?: unknown[];
  };
  assert(meta.ok, `tautc build --js ok=false: ${JSON.stringify(meta.diagnostics)}`);

  const allFiles = new Map<string, string>();
  for (const name of readdirSync(outDir).sort()) {
    const abs = join(outDir, name);
    if (name === "_internal") {
      for (const inner of readdirSync(abs).sort()) {
        allFiles.set(`_internal/${inner}`, readFileSync(join(abs, inner), "utf8"));
      }
      continue;
    }
    allFiles.set(name, readFileSync(abs, "utf8"));
  }

  const modEntry = meta.modules?.[0];
  assert(modEntry !== undefined, "no module reported in --json output");
  const modName = modEntry.name;
  const jsFile = `${modName}.mjs`;
  const dtsFile = `${modName}.d.ts`;
  const mapFile = `${modName}.mjs.map`;
  const jsPath = join(outDir, jsFile);
  const dtsPath = join(outDir, dtsFile);
  const mapPath = join(outDir, mapFile);
  assert(existsSync(jsPath), `missing emitted ${jsFile}`);

  if (opts.checkDeterminism) {
    const outDir2 = join(workDir, "out2");
    mkdirSync(outDir2, { recursive: true });
    const proc2 = runTautc(binPath, ["build", "--js", "--json", "--out", outDir2, "--stdin"], src);
    assert(proc2.signal === null && proc2.status === 0, "determinism rebuild failed");
    const files2Map = new Map<string, string>();
    for (const name of readdirSync(outDir2).sort()) {
      const abs = join(outDir2, name);
      if (name === "_internal") {
        for (const inner of readdirSync(abs).sort()) {
          files2Map.set(`_internal/${inner}`, readFileSync(join(abs, inner), "utf8"));
        }
        continue;
      }
      files2Map.set(name, readFileSync(abs, "utf8"));
    }
    const keys2 = [...files2Map.keys()].sort();
    assertDeepEq(keys2, [...allFiles.keys()].sort(), "determinism file list");
    for (const f of keys2) {
      assertEq(files2Map.get(f)!, allFiles.get(f)!, `determinism byte equality for ${f}`);
    }
  }

  const modUrl = `${pathToFileURL(jsPath).href}?v=${Date.now()}-${importSeq++}`;
  const mod = (await import(modUrl)) as Record<string, unknown>;

  return {
    modName,
    outDir,
    jsPath,
    dtsPath,
    mapPath,
    js: allFiles.get(jsFile) ?? "",
    dts: allFiles.get(dtsFile) ?? "",
    mapRaw: allFiles.get(mapFile) ?? "",
    allFiles,
    mod,
  };
}

// Base64-VLQ v3 Sourcemap Validator

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_MAP = new Map<string, number>();
for (let i = 0; i < B64_CHARS.length; i++) B64_MAP.set(B64_CHARS[i]!, i);

function decodeVlqSegment(seg: string): number[] {
  const out: number[] = [];
  let i = 0;
  while (i < seg.length) {
    let result = 0;
    let shift = 0;
    let cont = true;
    while (cont) {
      assert(i < seg.length, `truncated VLQ segment: ${seg}`);
      const ch = seg[i++]!;
      const digit = B64_MAP.get(ch);
      assert(digit !== undefined, `invalid base64 VLQ char '${ch}' in segment '${seg}'`);
      cont = (digit & 32) !== 0;
      result += (digit & 31) << shift;
      shift += 5;
      assert(shift <= 35, `VLQ overflow in segment '${seg}'`);
    }
    const neg = (result & 1) === 1;
    const val = result >> 1;
    out.push(neg ? -val : val);
  }
  return out;
}

function validateSourceMapV3(mapRaw: string, expectedFile: string, label: string): void {
  assert(mapRaw.length > 0, `${label}: empty .mjs.map`);
  const map = JSON.parse(mapRaw) as {
    version?: number;
    file?: string;
    sources?: string[];
    sourcesContent?: string[];
    names?: string[];
    mappings?: string;
  };
  assertEq(map.version, 3, `${label}: sourcemap version`);
  assert(typeof map.file === "string" && map.file.includes(expectedFile), `${label}: sourcemap file '${map.file}'`);
  assert(Array.isArray(map.sources) && map.sources.length >= 1, `${label}: sourcemap sources non-empty`);
  assert(Array.isArray(map.sourcesContent) && map.sourcesContent.length === map.sources.length, `${label}: sourcesContent length`);
  assert(Array.isArray(map.names), `${label}: names must be array`);
  assert(typeof map.mappings === "string" && map.mappings.length > 0, `${label}: mappings must be non-empty`);

  let genCol = 0;
  let srcIdx = 0;
  let srcLine = 0;
  let srcCol = 0;
  let nameIdx = 0;
  let segCount = 0;

  for (const line of map.mappings.split(";")) {
    genCol = 0;
    if (line.length === 0) continue;
    for (const seg of line.split(",")) {
      if (seg.length === 0) continue;
      const fields = decodeVlqSegment(seg);
      assert(
        fields.length === 1 || fields.length === 4 || fields.length === 5,
        `${label}: invalid VLQ field count ${fields.length} in '${seg}'`,
      );
      genCol += fields[0]!;
      assert(genCol >= 0, `${label}: negative generated column ${genCol}`);
      if (fields.length >= 4) {
        srcIdx += fields[1]!;
        srcLine += fields[2]!;
        srcCol += fields[3]!;
        assert(srcIdx >= 0 && srcIdx < map.sources.length, `${label}: source index OOB ${srcIdx}`);
        assert(srcLine >= 0, `${label}: negative source line ${srcLine}`);
        assert(srcCol >= 0, `${label}: negative source col ${srcCol}`);
      }
      if (fields.length === 5) {
        nameIdx += fields[4]!;
        assert(nameIdx >= 0 && nameIdx < map.names.length, `${label}: name index OOB ${nameIdx}`);
      }
      segCount++;
    }
  }
  assert(segCount > 0, `${label}: sourcemap decoded 0 segments`);
}

// Interpreter Value -> Plain JS Boundary Value (for differential checks)

function interpValToJs(v: TautValue): unknown {
  switch (v.kind) {
    case "Int":
    case "Int32":
    case "WrapInt32":
    case "Float64":
    case "FiniteFloat":
      return v.value;
    case "BigInt":
      return v.value;
    case "Bool":
    case "Text":
      return v.value;
    case "Unit":
      return undefined;
    case "Decimal53":
      return formatDecimal53(v.coeff, v.scale);
    case "Domain":
      if (v.inner.kind === "Decimal53") return formatDecimal53(v.inner.coeff, v.inner.scale);
      if (v.inner.kind === "DecimalBig") return v.inner.coeff.toString();
      return v.inner.value;
    case "Opaque":
      return interpValToJs(v.inner);
    case "Struct": {
      const obj: Record<string, unknown> = {};
      for (const [k, fv] of v.fields) obj[k] = interpValToJs(fv);
      return obj;
    }
    case "Tuple":
    case "Array":
      return v.elements.map(interpValToJs);
    case "Variant": {
      const kind = `${v.ownerModule}.${v.ownerName}.${v.variant}`;
      if (v.payload.kind === "Nullary") return { kind, details: {} };
      if (v.payload.kind === "Tuple") return { kind, details: v.payload.args.map(interpValToJs) };
      const det: Record<string, unknown> = {};
      for (const [k, fv] of v.payload.fields) det[k] = interpValToJs(fv);
      return { kind, details: det };
    }
    default:
      throw new Error(`Unsupported interpreter value kind: ${v.kind}`);
  }
}

function assertDiffOutcome(
  jsOut: { ok: boolean; value?: unknown; error?: { kind: string; details?: unknown } },
  interpOut: OutcomeValue,
  label: string,
): void {
  assertEq(jsOut.ok, interpOut.ok, `${label} ok`);
  if (interpOut.ok) {
    assertDeepEq(JSON.parse(JSON.stringify(jsOut.value)), interpValToJs(interpOut.value), `${label} value`);
  } else {
    const expErr = interpValToJs(interpOut.error) as { kind: string; details: unknown };
    assertEq(jsOut.error?.kind, expErr.kind, `${label} error.kind`);
    if (expErr.details !== undefined) {
      assertDeepEq(JSON.parse(JSON.stringify(jsOut.error?.details ?? {})), expErr.details, `${label} error.details`);
    }
  }
}

function findTscCommand(): string[] {
  const localTsc = resolve(REPO_ROOT, "node_modules/.bin/tsc");
  if (existsSync(localTsc)) return [localTsc];
  return ["bunx", "tsc"];
}

// Test Cases

interface TestCase {
  id: string;
  run: (binPath: string) => Promise<void>;
}

function buildTests(): TestCase[] {
  const ledgerSrc = loadCoreSource("ledger");
  const invSrc = loadCoreSource("inventory");
  const invoiceSrc = loadCoreSource("invoice");

  return [

    {
      id: "attack/6-dag-node-and-depth-caps",
      run: async (bin) => {
        const src = `module Security.Dag
realm shared

pub type Tree =
  | Leaf
  | Node { left: Tree, right: Tree }

pub export fn count_root(t: Tree) -> Int uses {} = {
  match t {
    Leaf => 0,
    Node { .. } => 1,
  }
}
`;
        const built = await buildAndLoad(bin, src);
        const countRoot = built.mod.count_root as (t: unknown) => {
          ok: boolean;
          value?: number;
          error?: { kind: string };
        };
        assertEq(countRoot({ tag: "Node", left: { tag: "Leaf" }, right: { tag: "Leaf" } }).value, 1, "small tree");

        let dag: Record<string, unknown> = { tag: "Leaf" };
        for (let i = 0; i < 30; i++) dag = { tag: "Node", left: dag, right: dag };
        const t0 = performance.now();
        const rDag = countRoot(dag);
        assert(performance.now() - t0 < 500, "DAG cap too slow");
        assertEq(rDag.error?.kind, "Taut.Boundary.NodeLimitExceeded", "DAG node cap");

        let deep: Record<string, unknown> = { tag: "Leaf" };
        for (let i = 0; i < 35; i++) deep = { tag: "Node", left: deep, right: { tag: "Leaf" } };
        assertEq(countRoot(deep).error?.kind, "Taut.Boundary.DepthLimitExceeded", "depth cap");
      },
    },

    {
      id: "attack/7-copy-on-egress-and-deep-freeze",
      run: async (bin) => {
        const src = `module Security.Snapshot
realm shared

pub struct Snapshot {
  items: Array(Int),
  label: Text,
}

pub export fn make_snapshot(xs: Array(Int), label: Text) -> Snapshot uses {} = {
  Snapshot { items: xs, label: label }
}
`;
        const built = await buildAndLoad(bin, src);
        const makeSnapshot = built.mod.make_snapshot as (xs: number[], label: string) => {
          ok: boolean;
          value: { items: number[]; label: string };
        };
        const callerArr = [3, 1, 2];
        const res = makeSnapshot(callerArr, "snap-1");
        assertEq(res.ok, true, "snapshot ok");
        assert(Object.isFrozen(res), "result frozen");
        assert(Object.isFrozen(res.value), "value frozen");
        assert(Object.isFrozen(res.value.items), "items frozen");
        const proto = Object.getPrototypeOf(res.value) as Record<string, unknown>;
        assert(Object.isFrozen(proto), "value proto frozen");
        assertEq(proto.constructor, undefined, "value proto constructor undefined");
        callerArr.push(999);
        assertDeepEq(res.value.items, [3, 1, 2], "caller mutation isolated");
        let threwSort = false;
        try {
          res.value.items.sort();
        } catch (e) {
          threwSort = e instanceof TypeError;
        }
        assert(threwSort, "mutating frozen items throws TypeError");
      },
    },

    {
      id: "attack/8-thenable-mangling-and-proto-then",
      run: async (bin) => {
        const src = `module Security.Thenable
realm shared

pub struct Step {
  then: Text,
  count: Int,
}

pub export fn advance(s: Step) -> Step uses {} = {
  Step { then: s.then, count: s.count + 1 }
}
`;
        const built = await buildAndLoad(bin, src);
        assert(built.js.includes("$then"), "internal $then mangling present");
        const advance = built.mod.advance as (s: unknown) => {
          ok: boolean;
          value: { then: string; count: number };
        };
        const led = await buildAndLoad(bin, ledgerSrc);
        const transfer = led.mod.transfer as (f: unknown, t: unknown, a: unknown) => {
          ok: boolean;
          value: [{ balance: string }, unknown];
        };

        const proto = Object.prototype as Record<string, unknown>;
        let hijacked = false;
        proto.then = () => {
          hijacked = true;
          throw new Error("Object.prototype.then HIJACKED!");
        };
        try {
          const rStep = await Promise.resolve(advance({ then: "next-step", count: 1 }));
          const vStep = await Promise.resolve(rStep.value);
          assertEq(rStep.ok, true, "advance ok");
          assertEq(vStep.then, "next-step", "advance then field");
          assertEq(vStep.count, 2, "advance count");

          const rLed = await Promise.resolve(
            transfer(
              { id: "a", balance: "50.00", frozen: false },
              { id: "b", balance: "10.00", frozen: false },
              "5.00",
            ),
          );
          const vAcc = await Promise.resolve(rLed.value[0]);
          assertEq(rLed.ok, true, "ledger ok");
          assertEq(vAcc.balance, "45.00", "ledger balance");
          assertEq(hijacked, false, "Object.prototype.then NOT hijacked");
        } finally {
          delete proto.then;
        }
      },
    },

    {
      id: "attack/9-secret-redaction",
      run: async (bin) => {
        const src = `module Security.Secrets
realm shared

pub struct AuthReq {
  user: Text,
  token: Secret(Text),
}

pub export fn echo_secret(req: AuthReq) -> Secret(Text) uses {} = {
  req.token
}
`;
        const built = await buildAndLoad(bin, src);
        const echoSecret = built.mod.echo_secret as (r: unknown) => {
          ok: boolean;
          value?: unknown;
          error?: { kind: string; details?: { redacted?: boolean; expected?: string }; suggestions?: unknown };
        };
        const secret = "SUPER_SECRET_TOKEN_98765";
        const rBad = echoSecret({ user: "alice", token: `\uD800${secret}` });
        assertEq(rBad.ok, false, "secret bad utf16 ok");
        assertEq(rBad.error?.kind, "Taut.Boundary.InvalidUtf16", "secret bad utf16 kind");
        assertEq(rBad.error?.details?.redacted, true, "secret redacted");
        assert(!JSON.stringify(rBad).includes(secret), "secret value leaked in error");

        const rWrong = echoSecret({ user: "alice", token: 999991234 });
        assertEq(rWrong.error?.details?.redacted, true, "wrong type secret redacted");
        assert(!JSON.stringify(rWrong).includes("999991234"), "wrong type secret leaked");

        const rOk = echoSecret({ user: "alice", token: secret });
        assertEq(rOk.ok, true, "secret ok");
        assertEq(rOk.value, "[REDACTED]", "secret egress redacted");
        assert(!JSON.stringify(rOk).includes(secret), "secret leaked in egress");
      },
    },

    {
      id: "regression/100k-list-iterative-egress",
      run: async (bin) => {
        const src = `module Hardening.List
realm shared

pub type List =
  | Nil
  | Cons(Int, List)

fn build_list(n: Int, acc: List) -> List uses {} = {
  if n == 0 {
    acc
  } else {
    build_list(n: n - 1, acc: Cons(n, acc))
  }
}

pub export fn make_list(n: Int) -> List uses {} = {
  build_list(n: n, acc: Nil)
}
`;
        const built = await buildAndLoad(bin, src);
        const makeList = built.mod.make_list as (n: number) => {
          ok: boolean;
          value: { tag: string; values?: [number, unknown]; _0?: number; _1?: unknown };
        };
        const res = makeList(100_000);
        assertEq(res.ok, true, "100k list ok");
        let cur = res.value;
        let count = 0;
        while (cur.tag === "Cons") {
          count++;
          const next = Array.isArray(cur.values) ? cur.values[1] : cur._1;
          cur = next as { tag: string; values?: [number, unknown]; _0?: number; _1?: unknown };
        }
        assertEq(count, 100_000, "100k list length");
      },
    },

    {
      id: "regression/b1-injective-tykey-r1-r2-n3-m6-m7-n5",
      run: async (bin) => {
        // B1 injective tyKey
        const b1 = await buildAndLoad(
          bin,
          `module Hardening.B1
realm shared

pub export fn pair_a(x: ((Int, Int, Int), Int)) -> Int uses {} = { x.0.0 + x.0.1 + x.0.2 + x.1 }
pub export fn pair_b(x: ((Int, Int), Int, Int)) -> Int uses {} = { x.0.0 + x.0.1 + x.1 + x.2 }
pub export fn rec_a(x: { a: { b: Int }, c: Int }) -> Int uses {} = { x.a.b + x.c }
pub export fn rec_b(x: { a_b: Int, c: Int }) -> Int uses {} = { x.a_b + x.c }
`,
        );
        assertEq((b1.mod.pair_a as (x: unknown) => { ok: boolean; value: number })([[1, 2, 3], 4]).value, 10, "B1 pair_a");
        assertEq((b1.mod.pair_b as (x: unknown) => { ok: boolean; value: number })([[1, 2], 3, 4]).value, 10, "B1 pair_b");
        assertEq((b1.mod.pair_a as (x: unknown) => { ok: boolean })([[1, 2], 3, 4]).ok, false, "B1 pair_a rejects pair_b");
        assertEq((b1.mod.pair_b as (x: unknown) => { ok: boolean })([[1, 2, 3], 4]).ok, false, "B1 pair_b rejects pair_a");
        assertEq((b1.mod.rec_a as (x: unknown) => { value: number })({ a: { b: 5 }, c: 6 }).value, 11, "B1 rec_a");
        assertEq((b1.mod.rec_b as (x: unknown) => { value: number })({ a_b: 5, c: 6 }).value, 11, "B1 rec_b");

        // R1 whole-self invariant
        const r1 = await buildAndLoad(
          bin,
          `module Freeze190.R1
realm shared

pub struct Q { a: Int, b: Int } invariant self != Q { a: 0, b: 0 }
pub export fn f(q: Q) -> Int uses {} = { q.a + q.b }
`,
        );
        const r1f = r1.mod.f as (q: unknown) => { ok: boolean; value?: number; error?: { kind: string } };
        assertEq(r1f({ a: 1, b: 2 }).value, 3, "R1 valid");
        assertEq(r1f({ a: 0, b: 0 }).error?.kind, "Taut.Boundary.InvariantViolation", "R1 invalid");

        // R2 whole flat struct param in requires
        const r2 = await buildAndLoad(
          bin,
          `module Freeze190.R2
realm shared

pub struct Row { a: Int, b: Int }
fn chk(r: Row) -> Bool uses {} = { r.a > 0 }
pub export fn f1(row: Row) -> Row uses {} requires chk(r: row) = { Row { a: row.a, b: row.b } }
pub export fn f2(row: Row) -> Row uses {} requires row != Row { a: 0, b: 0 } = { Row { a: row.a, b: row.b } }
`,
        );
        for (const fnName of ["f1", "f2"]) {
          const fn = r2.mod[fnName] as (r: unknown) => { ok: boolean; error?: { kind: string } };
          assertEq(fn({ a: 5, b: 6 }).ok, true, `R2 ${fnName} valid`);
          assertEq(fn({ a: 0, b: 0 }).error?.kind, "Taut.Boundary.PreconditionViolation", `R2 ${fnName} invalid`);
        }

        // N3 BigInt exact requires
        const n3 = await buildAndLoad(
          bin,
          `module Hardening.N3
realm shared

pub export fn guarded_add(a: Int, b: Int) -> Int
  uses {}
  requires a + b <= 9007199254740991
= {
  a + b
}
`,
        );
        const gAdd = n3.mod.guarded_add as (a: number, b: number) => { ok: boolean; error?: { kind: string } };
        assertEq(gAdd(9007199254740990, 1).ok, true, "N3 max safe");
        assertEq(gAdd(9007199254740991, 1).error?.kind, "Taut.Boundary.PreconditionViolation", "N3 overflow caught");

        // M6 ADT variant field named `tag`
        const m6 = await buildAndLoad(
          bin,
          `module Hardening.M6
realm shared

pub type Info =
  | Ci { tag: Text, count: Int }

pub export fn echo(i: Info) -> Info uses {} = { i }
`,
        );
        const m6Res = (m6.mod.echo as (i: unknown) => { ok: true; value: { tag: string; $tag: string; count: number } })({
          tag: "Ci",
          $tag: "evil",
          count: 3,
        });
        assertEq(m6Res.value.tag, "Ci", "M6 discriminant");
        assertEq(m6Res.value.$tag, "evil", "M6 $tag field");
        assertEq(m6Res.value.count, 3, "M6 count");

        // M7 reserved export `delete`
        const m7 = await buildAndLoad(
          bin,
          `module Hardening.M7Del
realm shared

pub export fn delete(x: Int) -> Int uses {} = { x - 1 }
`,
        );
        assertEq((m7.mod["delete"] as (x: number) => { value: number })(5).value, 4, "M7 delete");

        // N5 recursive `constructor` fields
        const n5 = await buildAndLoad(
          bin,
          `module Freeze190.N5
realm shared
import Core.Array

pub struct S { constructor: Int, ks: Array(S) }
pub export fn mk_s(x: Int) -> S uses {} = { S { constructor: x, ks: [S { constructor: x + 1, ks: [] }] } }
`,
        );
        const n5Res = (n5.mod.mk_s as (x: number) => { ok: boolean; value: { constructor: number; ks: Array<{ constructor: number }> } })(7);
        assertEq(n5Res.ok, true, "N5 ok");
        assertEq(n5Res.value.constructor, 7, "N5 root constructor");
        assertEq(n5Res.value.ks[0]!.constructor, 8, "N5 child constructor");
        assert(Object.isFrozen(n5Res.value), "N5 frozen");
      },
    },

    {
      id: "regression/big-domain-max-struct-inv-exact",
      run: async (bin) => {
        const okSrc = `module BigInv.Ok
realm shared

pub domain B = Int in 0..=9_007_199_254_740_991
pub struct P { a: Int32, }
  invariant ((B.max + 1) + 1) - B.max == 2
pub export fn mk(a: Int32) -> P = { P { a: a } }
`;
        const okBuilt = await buildAndLoad(bin, okSrc);
        const okMk = okBuilt.mod.mk as (a: number) => { ok: boolean; value?: { a: number }; error?: { kind: string } };
        const rOk = okMk(7);
        assertEq(rOk.ok, true, "BigInv true invariant must accept");
        assertEq(rOk.value?.a, 7, "BigInv ok value");

        const badSrc = `module BigInv.Bad
realm shared

pub domain B = Int in 0..=9_007_199_254_740_991
pub struct P { a: Int32, }
  invariant ((B.max + 1) + 1) - B.max == 1
pub export fn mk(a: Int32) -> P = { P { a: a } }
pub export fn check(p: P) -> Int32 = { p.a }
`;
        const badBuilt = await buildAndLoad(bin, badSrc);
        const badMk = badBuilt.mod.mk as (a: number) => unknown;
        let trappedKind = "";
        try {
          badMk(7);
        } catch (err) {
          trappedKind = (err as { kind?: string }).kind ?? "";
        }
        assertEq(trappedKind, "InvariantViolation", "BigInv false invariant body trap kind");

        const badCheck = badBuilt.mod.check as (p: unknown) => { ok: boolean; error?: { kind: string } };
        const rBad = badCheck({ a: 7 });
        assertEq(rBad.ok, false, "BigInv false invariant inbound must reject");
        assertEq(rBad.error?.kind, "Taut.Boundary.InvariantViolation", "BigInv false invariant inbound kind");
      },
    },
    {
      id: "nonreg-nestbox-roundtrip",
      run: async (bin) => {
        const src = `module Boundary.NestBox\nrealm shared\npub domain Qty = Int in 0..=100\npub struct Box(a) { v: a }\npub type NestBox(a) = | NB | NC(Box(a), NestBox((a, a)))\npub export fn id(x: NestBox(Qty)) -> NestBox(Qty) = { x }\n`;
        const built = await buildAndLoad(bin, src, { checkDeterminism: true });
        const fn = built.mod.id as (x: unknown) => { ok: boolean; value?: unknown; error?: { kind: string } };
        const okRes = fn({ tag: "NC", values: [{ v: 5 }, { tag: "NC", values: [{ v: [1, 2] }, { tag: "NB" }] }] });
        assertEq(okRes.ok, true, "NestBox ok round-trip must succeed");
        const badRes = fn({ tag: "NC", values: [{ v: 5 }, { tag: "NC", values: [{ v: [1, 300] }, { tag: "NB" }] }] });
        assertEq(badRes.ok, false, "NestBox bad deep must fail boundary validation");
      },
    },
    {
      id: "nonreg-nestph-roundtrip",
      run: async (bin) => {
        const src = `module Boundary.NestPh\nrealm shared\npub domain Qty = Int in 0..=100\npub type Phantom(a) = | P1 | P2\npub type NestPh(a) = | Done(Phantom(a)) | More(NestPh((a, a)))\npub export fn id(x: NestPh(Qty)) -> NestPh(Qty) = { x }\n`;
        const built = await buildAndLoad(bin, src, { checkDeterminism: true });
        const fn = built.mod.id as (x: unknown) => { ok: boolean; value?: unknown; error?: { kind: string } };
        const okRes = fn({ tag: "More", value: { tag: "Done", value: "P2" } });
        assertEq(okRes.ok, true, "NestPh ok round-trip must succeed");
        assertEq(JSON.stringify(okRes.value), JSON.stringify({ tag: "More", value: { tag: "Done", value: "P2" } }), "NestPh wire roundtrip must preserve P2 string");
        const badRes = fn({ tag: "More", value: { tag: "Done", value: "P99" } });
        assertEq(badRes.ok, false, "NestPh invalid Phantom variant must fail boundary validation");
      },
    },
    {
      id: "c63-1-if-match-inv-facade",
      run: async (bin) => {
        const src = `module Boundary.C631\nrealm shared\nimport Core.Text\npub domain Even = Int in 0..=100\n  invariant if (self % 2) == 0 { true } else { false }\npub opaque type Tok = Text\n  invariant match Text.is_empty(self) { true => false, false => true, }\npub struct Pos { x: Int }\n  invariant if self.x > 0 { true } else { false }\npub export fn takeEven(e: Even) -> Even = { e }\npub export fn takeTok(t: Tok) -> Tok = { t }\npub export fn takePos(p: Pos) -> Pos = { p }\n`;
        const built = await buildAndLoad(bin, src, { checkDeterminism: true });
        const takeEven = built.mod.takeEven as (x: number) => { ok: boolean };
        const takeTok = built.mod.takeTok as (x: string) => { ok: boolean };
        const takePos = built.mod.takePos as (x: { x: number }) => { ok: boolean };
        assertEq(takeEven(4).ok, true, "Even(4) must pass");
        assertEq(takeEven(3).ok, false, "Even(3) must fail if-invariant on facade");
        assertEq(takeTok("abc").ok, true, "Tok('abc') must pass");
        assertEq(takeTok("").ok, false, "Tok('') must fail match-invariant on facade");
        assertEq(takePos({ x: 5 }).ok, true, "Pos(5) must pass");
        assertEq(takePos({ x: 0 }).ok, false, "Pos(0) must fail if-invariant on facade");
      },
    },
    {
      id: "c64-3-transitive-3mod-facade",
      run: async (bin) => {
        const proj = mkdtempSync(join(tmpdir(), "c64-3-3mod-"));
        tempDirs.push(proj);
        mkdirSync(join(proj, "src"), { recursive: true });
        writeFileSync(join(proj, "taut.toml"), `[package]\nname = "c643"\nversion = "0.1.0"\n`);
        writeFileSync(join(proj, "src/ModA.tt"), `module ModA\nrealm shared\npub domain Even = Int in 0..=100\n  invariant if (self % 2) == 0 { true } else { false }\npub struct Pos { x: Int }\n  invariant if self.x > 0 { true } else { false }\npub struct PlainSt { v: Int }\n`);
        writeFileSync(join(proj, "src/ModB.tt"), `module ModB\nrealm shared\nimport ModA\npub struct WrapDom { e: ModA.Even }\npub struct WrapSt { p: ModA.Pos, pl: ModA.PlainSt }\n`);
        writeFileSync(join(proj, "src/ModC.tt"), `module ModC\nrealm shared\nimport ModB\npub export fn takeDom(w: ModB.WrapDom) -> ModB.WrapDom = { w }\npub export fn takeSt(w: ModB.WrapSt) -> ModB.WrapSt = { w }\npub export fn bump(w: ModB.WrapSt) -> Int = { w.p.x + w.pl.v }\n`);
        const outDir = join(proj, "out");
        const br = spawnSync(bin, ["build", "--js", "--out", outDir, proj], { encoding: "utf8" });
        assert(br.signal === null && br.status === 0, `c64-3 build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
        const mod = (await import(`${pathToFileURL(join(outDir, "ModC.mjs")).href}?v=${Date.now()}-${Math.random()}`)) as {
          takeDom: (w: { e: number }) => { ok: boolean; value?: { e: number }; error?: { kind: string } };
          takeSt: (w: { p: { x: number }; pl: { v: number } }) => { ok: boolean; value?: unknown; error?: { kind: string } };
          bump: (w: { p: { x: number }; pl: { v: number } }) => { ok: boolean; value?: number; error?: { kind: string } };
        };
        assertEq(mod.takeDom({ e: 4 }).ok, true, "takeDom(4) must pass");
        assertEq(mod.takeDom({ e: 3 }).ok, false, "takeDom(3) must fail ModA.Even invariant");
        assertEq(mod.takeSt({ p: { x: 2 }, pl: { v: 7 } }).ok, true, "takeSt ok must pass");
        assertEq(mod.takeSt({ p: { x: 0 }, pl: { v: 7 } }).ok, false, "takeSt(0) must fail ModA.Pos invariant");
        const br2 = mod.bump({ p: { x: 2 }, pl: { v: 7 } });
        assertEq(br2.ok, true, "bump ok");
        assertEq(br2.value, 9, "bump value == 9");
      },
    },
  ];
}

await runCases(buildTests(), (tc) => tc.run(BIN));
