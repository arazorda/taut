/**
 * Taut Phase 6B Track 1 — Pure `.tt` Core Collections Differential & Property Suite
 * (`std/Core/Option.tt`, `std/Core/Outcome.tt`, `std/Core/Map.tt`, `std/Core/Set.tt`)
 *
 * Verifies all 4 pure `.tt` collection modules on BOTH Bun (JSC) and Node (V8),
 * `taut_interp` (`tautc run`), L3 Z3 verifier (`tautc verify --ci`), AND native C99
 * (`tautc build --native` with `-Wall -Wextra -Werror -O2` and `-fsanitize=address,undefined -DTAUT_RC_STATS`):
 *
 *   §0. `tautc fmt --check` directly on `std/Core/{Option,Outcome,Map,Set}.tt`
 *   §1. `Core.Option`: all 8 functions (pure, effectful sync cap, fallible, Async rejection,
 *       JS/interp/C99 parity, and L3 `@transparent` Z3 proofs + negative safety VC)
 *   §2. `Core.Outcome`: all 8 functions on built-in `Outcome(a, err)` (pure, sync cap, fallible,
 *       `all` short-circuiting, Async rejection, JS/interp/C99 parity, and L3 Z3 proofs)
 *   §3. `Core.Map`: all 20+ functions across `Map(Int, Text)`, `Map(Text, Int)`,
 *       `Map(KeyId, StructVal)`, and `Map(Int, Int)` + `>= 10,000` randomized operations
 *       differentially verified against a sorted-array reference model + Hirai-Yamamoto
 *       `(delta=3, gamma=2)` balance invariant + sorted/reverse/zig-zag height checks +
 *       persistence + `DuplicateKey` + `NonOrdType` rejections + JS/interp/C99 parity
 *   §4. `Core.Set`: all 16 functions + 200+ randomized algebraic law triples (commutativity,
 *       associativity, distributivity, De Morgan, absorption, idempotence, subset laws) across
 *       `Int` & `Text` + sync cap/fallible HOFs + JS/interp/C99 parity
 *   §5. Native C99 ASan/UBSan stress tests: `>= 100,000`-entry `Core.Map` (sorted `Int->Int`,
 *       reverse-sorted build + 50k removes, 100k random `Int->Text` heap strings, 20k `Set` algebra)
 *       with 0 leaks (`allocs == frees`) & 0 stack overflow
 *
 * Usage:
 *   bun run compiler/tests/diff_phase6b_collections.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase6b_collections.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");

interface CmdResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

const runtimeLabel = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "bun" : "node";
let checks = 0;

function check(cond: unknown, msg: string): void {
  checks++;
  if (!cond) throw new Error(`ASSERT FAIL [${checks}] (${runtimeLabel}): ${msg}`);
}

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    }
  }
  if (!bin && process.env.TAUTC_BIN) {
    bin = resolve(process.env.TAUTC_BIN);
  }
  if (!bin) {
    const candidate = resolve(__dirname, "../tautc");
    if (existsSync(candidate)) bin = candidate;
  }
  if (!bin || !existsSync(bin)) {
    throw new Error("Missing --bin <path-to-tautc> (binary not found)");
  }
  return bin;
}

function runCmd(cmd: string, args: string[], input?: string, cwd?: string): CmdResult {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    input,
    cwd,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: r.status, signal: r.signal, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

/**
 * Builds a clean pinned sidecar directory containing ONLY the files listed in `std/manifest.json`
 * so `tautc --std-dir <pinned>` validates `PINNED_STD_SHA256` cleanly (including under `--ci`)
 * even while new `.tt` files exist in `std/Core/` prior to coordinator manifest re-pinning.
 */
function preparePinnedStdDir(tmpRoot: string): string {
  const manifestPath = join(STD_DIR, "manifest.json");
  const pinned = join(tmpRoot, "std_pinned");
  mkdirSync(pinned, { recursive: true });
  cpSync(manifestPath, join(pinned, "manifest.json"));
  const mf = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    files: Array<{ path: string }>;
  };
  for (const entry of mf.files) {
    const src = join(STD_DIR, entry.path);
    const dst = join(pinned, entry.path);
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(src, dst);
  }
  return pinned;
}

/**
 * Stages verbatim `std/Core/{Option,Outcome,Map,Set}.tt` into `projDir/src/Std/Core/*.tt`,
 * rewriting ONLY the `module Core.<M>` / `import Core.<M>` header lines so every type,
 * `@transparent` attribute, contract, and function body runs 100% verbatim untouched.
 */
function stageStdCollections(projDir: string, mods: readonly string[]): void {
  for (const mod of mods) {
    const raw = readFileSync(join(STD_DIR, `Core/${mod}.tt`), "utf8");
    let staged = raw.replace(`module Core.${mod}`, `module Std.Core.${mod}`);
    for (const dep of ["Option", "Outcome", "Map", "Set"]) {
      staged = staged.replaceAll(`import Core.${dep}`, `import Std.Core.${dep}`);
    }
    writeProjFile(projDir, `src/Std/Core/${mod}.tt`, staged);
  }
}

function unwrapJs(r: unknown, label: string): unknown {
  if (r !== null && typeof r === "object" && "ok" in r) {
    const obj = r as { ok: boolean; value?: unknown };
    check(obj.ok === true, `${label}: JS facade returned not ok: ${JSON.stringify(r)}`);
    return obj.value;
  }
  return r;
}

function fromTagged(t: unknown): unknown {
  if (!t || typeof t !== "object") return t;
  const o = t as Record<string, unknown>;
  if (o.k === "Int") return Number(o.v);
  if (o.k === "Bool" || o.k === "Text") return o.v;
  if (o.k === "Domain") return fromTagged(o.inner);
  if (o.k === "Array" || o.k === "Tuple") return (o.v as unknown[]).map(fromTagged);
  if (o.k === "Struct" || o.k === "Record") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of o.v as [string, unknown][]) out[k] = fromTagged(val);
    return out;
  }
  if (o.k === "Variant") {
    if (o.payload === null || o.payload === undefined) return { tag: o.tag };
    if (Array.isArray(o.payload)) return { tag: o.tag, values: o.payload.map(fromTagged) };
    const p = o.payload as Record<string, unknown>;
    if (p.k === "Record") {
      const out: Record<string, unknown> = { tag: o.tag };
      for (const [k, val] of p.v as [string, unknown][]) out[k] = fromTagged(val);
      return out;
    }
    return { tag: o.tag, values: [fromTagged(p)] };
  }
  return t;
}

function normVal(v: unknown): unknown {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(normVal);
  const obj = v as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  if (keys.length === 2 && keys[0] === "ok" && keys[1] === "value" && obj.ok === true) {
    return { tag: "Ok", values: [normVal(obj.value)] };
  }
  if (keys.length === 2 && keys[0] === "error" && keys[1] === "ok" && obj.ok === false) {
    return { tag: "Fail", values: [normVal(obj.error)] };
  }
  if (keys.length === 2 && keys[0] === "tag" && keys[1] === "value") {
    return { tag: obj.tag, values: [normVal(obj.value)] };
  }
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = normVal(obj[k]);
  return out;
}

function parseRcStats(stderr: string): { allocs: number; frees: number; reuses: number } | null {
  const m = /TAUT_RC_STATS\s+allocs=(\d+)\s+frees=(\d+)\s+reuses=(\d+)/.exec(stderr);
  if (!m) return null;
  return { allocs: Number(m[1]), frees: Number(m[2]), reuses: Number(m[3]) };
}

function compileC99(outDir: string, name: string): { w2: string; san: string } {
  const cPath = join(outDir, "taut_module.c");
  const w2 = join(outDir, `${name}_w2`);
  const san = join(outDir, `${name}_san`);
  const rW2 = runCmd("cc", ["-std=c99", "-Wall", "-Wextra", "-Werror", "-O2", "-o", w2, cPath]);
  check(rW2.status === 0, `${name}: cc -O2 failed:\n${rW2.stderr}`);
  const rSan = runCmd("cc", [
    "-std=c99",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-O1",
    "-g",
    "-fsanitize=address,undefined",
    "-DTAUT_RC_STATS",
    "-o",
    san,
    cPath,
  ]);
  check(rSan.status === 0, `${name}: cc ASan/UBSan failed:\n${rSan.stderr}`);
  return { w2, san };
}

function runNativeJson(exe: string, fnName: string, jsonArgs: string) {
  const r = runCmd(exe, [fnName, jsonArgs]);
  let parsed: { ok?: boolean; value?: unknown; error?: unknown } | null = null;
  const trimmed = r.stdout.trim();
  if (trimmed.length > 0) {
    try {
      parsed = JSON.parse(trimmed) as { ok?: boolean; value?: unknown; error?: unknown };
    } catch {
      parsed = null;
    }
  }
  const rc = parseRcStats(r.stderr);
  return { exit: r.status ?? -1, signal: r.signal, out: parsed, rawOut: trimmed, stderr: r.stderr, rc };
}

function assertNoLeak(res: ReturnType<typeof runNativeJson>, label: string): void {
  check(res.signal === null, `${label}: crashed with signal=${res.signal}\nstderr=${res.stderr}`);
  check(res.rc !== null, `${label}: missing TAUT_RC_STATS:\n${res.stderr}`);
  check(
    res.rc!.allocs === res.rc!.frees,
    `${label}: Perceus RC leak allocs=${res.rc!.allocs} != frees=${res.rc!.frees}\nstderr=${res.stderr}`,
  );
}

/** Deterministic xorshift32 PRNG for reproducible property testing. */
function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
}

/** Unicode scalar comparison matching Taut's `Text` `Ord` semantics. */
function compareScalar(a: string, b: string): number {
  const aIter = Array.from(a);
  const bIter = Array.from(b);
  const n = Math.min(aIter.length, bIter.length);
  for (let i = 0; i < n; i++) {
    const ca = aIter[i].codePointAt(0)!;
    const cb = bIter[i].codePointAt(0)!;
    if (ca !== cb) return ca < cb ? -1 : 1;
  }
  if (aIter.length !== bIter.length) return aIter.length < bIter.length ? -1 : 1;
  return 0;
}

/** Independent sorted-array reference model for `Core.Map(k, v)`. */
class SortedArrayMapModel<K, V> {
  items: Array<[K, V]> = [];
  cmp: (a: K, b: K) => number;

  constructor(cmp: (a: K, b: K) => number, init?: Array<[K, V]>) {
    this.cmp = cmp;
    if (init) this.items = init.slice();
  }

  clone(): SortedArrayMapModel<K, V> {
    return new SortedArrayMapModel(this.cmp, this.items);
  }

  private findIdx(k: K): number {
    let lo = 0;
    let hi = this.items.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const c = this.cmp(k, this.items[mid][0]);
      if (c === 0) return mid;
      if (c < 0) hi = mid - 1;
      else lo = mid + 1;
    }
    return ~lo;
  }

  size(): number {
    return this.items.length;
  }

  isEmpty(): boolean {
    return this.items.length === 0;
  }

  get(k: K): V | undefined {
    const idx = this.findIdx(k);
    return idx >= 0 ? this.items[idx][1] : undefined;
  }

  contains(k: K): boolean {
    return this.findIdx(k) >= 0;
  }

  insert(k: K, v: V): SortedArrayMapModel<K, V> {
    const next = this.clone();
    const idx = next.findIdx(k);
    if (idx >= 0) {
      next.items[idx] = [k, v];
    } else {
      next.items.splice(~idx, 0, [k, v]);
    }
    return next;
  }

  remove(k: K): SortedArrayMapModel<K, V> {
    const next = this.clone();
    const idx = next.findIdx(k);
    if (idx >= 0) next.items.splice(idx, 1);
    return next;
  }

  keys(): K[] {
    return this.items.map(([k]) => k);
  }

  values(): V[] {
    return this.items.map(([, v]) => v);
  }

  entries(): Array<[K, V]> {
    return this.items.slice();
  }

  minEntry(): [K, V] | undefined {
    return this.items.length > 0 ? this.items[0] : undefined;
  }

  maxEntry(): [K, V] | undefined {
    return this.items.length > 0 ? this.items[this.items.length - 1] : undefined;
  }

  filter(pred: (k: K, v: V) => boolean): SortedArrayMapModel<K, V> {
    return new SortedArrayMapModel(
      this.cmp,
      this.items.filter(([k, v]) => pred(k, v)),
    );
  }

  mapValues<V2>(f: (k: K, v: V) => V2): SortedArrayMapModel<K, V2> {
    return new SortedArrayMapModel(
      this.cmp,
      this.items.map(([k, v]) => [k, f(k, v)]),
    );
  }

  unionWith(other: SortedArrayMapModel<K, V>, combine: (lv: V, rv: V) => V): SortedArrayMapModel<K, V> {
    let acc = this.clone();
    for (const [k, rv] of other.items) {
      const lv = acc.get(k);
      if (lv !== undefined) {
        acc = acc.insert(k, combine(lv, rv));
      } else {
        acc = acc.insert(k, rv);
      }
    }
    return acc;
  }
}

/** Verifies Hirai-Yamamoto (delta=3, gamma=2) weight balance, exact sizes, and strict BST ordering on raw JS tree. */
function checkMapTreeInvariant<K>(
  node: any,
  cmp: (a: K, b: K) => number,
  lo: K | null,
  hi: K | null,
): { size: number; height: number } {
  if (node._tag === 0) {
    return { size: 0, height: 0 };
  }
  check(node._tag === 1, `expected Map.Bin (_tag=1), got ${JSON.stringify(node)}`);
  const k = node.key as K;
  if (lo !== null) check(cmp(lo, k) < 0, `BST invariant violated: lo=${String(lo)} not < key=${String(k)}`);
  if (hi !== null) check(cmp(k, hi) < 0, `BST invariant violated: key=${String(k)} not < hi=${String(hi)}`);
  const l = checkMapTreeInvariant(node.left, cmp, lo, k);
  const r = checkMapTreeInvariant(node.right, cmp, k, hi);
  const expectedSize = 1 + l.size + r.size;
  check(node.size === expectedSize, `size invariant violated at key=${String(k)}: stored=${node.size} expected=${expectedSize}`);
  check(
    l.size + 1 <= 3 * (r.size + 1) && r.size + 1 <= 3 * (l.size + 1),
    `weight-balance invariant violated at key=${String(k)}: sl=${l.size}, sr=${r.size}`,
  );
  return { size: expectedSize, height: 1 + Math.max(l.height, r.height) };
}

async function main(): Promise<void> {
  const bin = parseBin();
  console.log(`=== Phase 6B Track 1 Pure .tt Core Collections Suite (${runtimeLabel}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  try {
    const rootTmp = mkTmp("taut_p6b_collections_");
    const stdPinned = preparePinnedStdDir(rootTmp);

    const runTautc = (args: string[], input?: string): CmdResult =>
      runCmd(bin, ["--std-dir", stdPinned, ...args], input);

    const runInterp = (projDir: string, qfn: string, taggedArgs: unknown[] = []): unknown => {
      const r = runTautc(["run", projDir, "--fn", qfn, "--args", JSON.stringify(taggedArgs), "--json"]);
      check(r.status === 0, `tautc run ${qfn} failed: ${r.stdout}\n${r.stderr}`);
      const parsed = JSON.parse(r.stdout.trim()) as { status: string; value?: unknown };
      check(parsed.status === "ok", `tautc run ${qfn} not ok: ${r.stdout}`);
      return fromTagged(parsed.value);
    };

    // =========================================================================
    // §0. `tautc fmt --check` directly on all 4 canonical `std/Core/*.tt` files
    // =========================================================================
    {
      for (const rel of ["Core/Option.tt", "Core/Outcome.tt", "Core/Map.tt", "Core/Set.tt"]) {
        const abs = join(STD_DIR, rel);
        check(existsSync(abs), `§0 missing ${abs}`);
        const fr = runCmd(bin, ["fmt", "--check", abs]);
        check(fr.status === 0, `§0 tautc fmt --check failed for ${rel}: ${fr.stdout}\n${fr.stderr}`);
      }
      console.log(`  [§0] tautc fmt --check on std/Core/{Option,Outcome,Map,Set}.tt (${runtimeLabel}): OK`);
    }

    // =========================================================================
    // §1. `Core.Option` — Pure, Sync Cap, Fallible, Async Rejection, JS/Interp/C99 Parity & L3 Z3 Proofs
    // =========================================================================
    {
      const proj = join(rootTmp, "opt_proj");
      stageStdCollections(proj, ["Option", "Outcome"]);
      writeProjFile(
        proj,
        "src/App/OptTest.tt",
        `module App.OptTest
level L1
realm server

import Std.Core.Option
import Std.Core.Outcome

pub error Boom = | BadVal

pub cap Clock in realm server {
  pub fn now() -> Int
}

pub layer FixedClock provides { Clock } = provide {
  Clock: {
    now: fn() => 500,
  },
}

pub export fn opt_basics(flag: Bool, x: Int) -> (Bool, Bool, Int, Int, Outcome(Int, Int)) = {
  let o: Option.Option(Int) = if flag { Option.Option.Some(x) } else { Option.Option.None }
  (
    Option.is_some(o),
    Option.is_none(o),
    Option.with_default(o, default: 99),
    Option.unwrap_or_else(o, fallback: fn() => x + 77),
    Option.to_outcome(o, err: -1),
  )
}

pub export fn opt_pure_chain(x: Int) -> (Option.Option(Int), Option.Option(Int), Option.Option(Int)) = {
  let s = Option.Option.Some(x)
  let m = Option.map(s, f: fn(v) => v * 3)
  let flt = Option.filter(m, pred: fn(v) => v > 10)
  let at = Option.and_then(flt, f: fn(v) => if v % 2 == 0 { Option.Option.Some(v + 1) } else { Option.Option.None })
  (m, flt, at)
}

pub export fn opt_none_short_circuit() -> (Option.Option(Int), Option.Option(Int), Option.Option(Int)) = {
  let n: Option.Option(Int) = Option.Option.None
  (
    Option.map(n, f: fn(v) => v + 1),
    Option.filter(n, pred: fn(v) => v > 0),
    Option.and_then(n, f: fn(v) => Option.Option.Some(v + 2)),
  )
}

pub export fn opt_sync_cap(flag: Bool, x: Int) -> (Option.Option(Int), Int) = with_layer(
  FixedClock,
  fn() => {
    let o: Option.Option(Int) = if flag { Option.Option.Some(x) } else { Option.Option.None }
    let m = Option.map(o, f: fn(v) => v + Clock.now())
    let u = Option.unwrap_or_else(o, fallback: fn() => Clock.now() + 9)
    (m, u)
  },
)

pub export fn opt_fallible(x: Int) -> (Int, Int, Int) = {
  let r1 = try {
    match Option.map(Option.Option.Some(x), f: fn(v) => if v == 0 { fail BadVal } else { v + 10 })? {
      Option.Option.None => -99,
      Option.Option.Some(v) => v,
    }
  } catch {
    BadVal => -1,
  }
  let r2 = try {
    match Option.filter(Option.Option.Some(x), pred: fn(v) => if v < 0 { fail BadVal } else { v > 5 })? {
      Option.Option.None => 0,
      Option.Option.Some(v) => v,
    }
  } catch {
    BadVal => -2,
  }
  let r3 = try {
    Option.unwrap_or_else(Option.Option.None, fallback: fn() => if x == 0 { fail BadVal } else { x + 50 })?
  } catch {
    BadVal => -3,
  }
  (r1, r2, r3)
}
`,
      );

      const jsOut = join(rootTmp, "opt_js");
      const bJs = runTautc(["build", "--js", "--no-cache", proj, "--out", jsOut, "--json"]);
      check(bJs.status === 0, `§1 Option build --js failed:\n${bJs.stdout}\n${bJs.stderr}`);
      const jsMod = await import(pathToFileURL(join(jsOut, "App.OptTest.mjs")).href + `?t=${Date.now()}`);

      for (const [flag, x] of [[true, 12], [false, 12]] as const) {
        const j = normVal(unwrapJs(jsMod.opt_basics(flag, x), "opt_basics"));
        const i = normVal(runInterp(proj, "App.OptTest.opt_basics", [{ k: "Bool", v: flag }, { k: "Int", v: String(x) }]));
        check(JSON.stringify(j) === JSON.stringify(i), `§1 opt_basics(${flag},${x}) JS!=interp: ${JSON.stringify(j)} vs ${JSON.stringify(i)}`);
      }
      for (const x of [2, 4, 5]) {
        const j = normVal(unwrapJs(jsMod.opt_pure_chain(x), "opt_pure_chain"));
        const i = normVal(runInterp(proj, "App.OptTest.opt_pure_chain", [{ k: "Int", v: String(x) }]));
        check(JSON.stringify(j) === JSON.stringify(i), `§1 opt_pure_chain(${x}) JS!=interp`);
      }
      {
        const j = normVal(unwrapJs(jsMod.opt_none_short_circuit(), "opt_none_short_circuit"));
        const i = normVal(runInterp(proj, "App.OptTest.opt_none_short_circuit"));
        check(JSON.stringify(j) === JSON.stringify(i), `§1 opt_none_short_circuit JS!=interp`);
      }
      for (const [flag, x] of [[true, 7], [false, 7]] as const) {
        const j = normVal(unwrapJs(jsMod.opt_sync_cap(flag, x), "opt_sync_cap"));
        const i = normVal(runInterp(proj, "App.OptTest.opt_sync_cap", [{ k: "Bool", v: flag }, { k: "Int", v: String(x) }]));
        check(JSON.stringify(j) === JSON.stringify(i), `§1 opt_sync_cap(${flag},${x}) JS!=interp`);
        if (flag) check(JSON.stringify(j) === JSON.stringify([{ tag: "Some", values: [507] }, 7]), `§1 opt_sync_cap true wrong: ${JSON.stringify(j)}`);
        else check(JSON.stringify(j) === JSON.stringify([{ tag: "None" }, 509]), `§1 opt_sync_cap false wrong: ${JSON.stringify(j)}`);
      }
      for (const x of [0, -5, 3, 9]) {
        const j = normVal(unwrapJs(jsMod.opt_fallible(x), "opt_fallible"));
        const i = normVal(runInterp(proj, "App.OptTest.opt_fallible", [{ k: "Int", v: String(x) }]));
        check(JSON.stringify(j) === JSON.stringify(i), `§1 opt_fallible(${x}) JS!=interp`);
      }
      check(JSON.stringify(unwrapJs(jsMod.opt_fallible(0), "opt_fallible(0)")) === JSON.stringify([-1, 0, -3]), `§1 opt_fallible(0) mismatch`);
      check(JSON.stringify(unwrapJs(jsMod.opt_fallible(-5), "opt_fallible(-5)")) === JSON.stringify([5, -2, 45]), `§1 opt_fallible(-5) mismatch`);
      check(JSON.stringify(unwrapJs(jsMod.opt_fallible(9), "opt_fallible(9)")) === JSON.stringify([19, 9, 59]), `§1 opt_fallible(9) mismatch`);

      // Negative: Async callback rejected in `uses sync e`
      const negProj = join(rootTmp, "opt_async_neg");
      stageStdCollections(negProj, ["Option"]);
      writeProjFile(
        negProj,
        "src/App/BadAsync.tt",
        `module App.BadAsync
level L1
realm server
import Std.Core.Option
fn tick(x: Int) -> Int uses { Async } = x + 1
pub fn bad(o: Option.Option(Int)) -> Option.Option(Int) uses { Async } =
  Option.map(o, f: tick)
`,
      );
      const negR = runTautc(["check", "--json", negProj]);
      check(
        negR.status !== 0 && negR.stdout.includes("AsyncCallbackForbiddenInSyncRow"),
        `§1 Option.map must reject Async callback with AsyncCallbackForbiddenInSyncRow: ${negR.stdout}`,
      );

      // L3 `@transparent` Z3 verification (`verify --ci`) on Core.Option + positive & negative callers
      const vProj = join(rootTmp, "opt_verify");
      stageStdCollections(vProj, ["Option"]);
      writeProjFile(
        vProj,
        "src/App/OptL3.tt",
        `module App.OptL3
level L3
realm shared

import Std.Core.Option

pub fn opt_pipeline(o: Option.Option(Int)) -> Int
  requires match o {
    Option.Option.None => true,
    Option.Option.Some(v) => v >= 0 && v < 1000,
  }
  ensures match o {
    Option.Option.None => outcome == Ok(42),
    Option.Option.Some(v) => if v > 0 { outcome == Ok(v + 1) } else { outcome == Ok(42) },
  }
= {
  let f1 = Option.filter(o, pred: fn(x) => x > 0)
  let m1 = Option.map(f1, f: fn(x) => x + 1)
  Option.unwrap_or_else(m1, fallback: fn() => 42)
}

pub fn opt_and_then_ok(o: Option.Option(Int)) -> Option.Option(Int)
  requires match o {
    Option.Option.None => true,
    Option.Option.Some(v) => v >= 0 && v < 500,
  }
  ensures match o {
    Option.Option.None => outcome == Ok(Option.Option.None),
    Option.Option.Some(v) => if v == 0 {
      outcome == Ok(Option.Option.None)
    } else {
      outcome == Ok(Option.Option.Some(v * 2))
    },
  }
= Option.and_then(o, f: fn(x) => if x == 0 { Option.Option.None } else { Option.Option.Some(x * 2) })

pub fn opt_pred_props(o: Option.Option(Int)) -> Bool
  ensures outcome == Ok(true)
= Option.is_some(o) != Option.is_none(o)

pub fn opt_bad_div(o: Option.Option(Int)) -> Option.Option(Int)
  ensures true
= Option.map(o, f: fn(x) => 100 / x)
`,
      );
      const vr = runTautc(["verify", "--ci", "--json", vProj]);
      const vRep = JSON.parse(vr.stdout.trim()) as {
        modules: Array<{ module: string; functions: Array<{ fnName: string; status: string }> }>;
      };
      const optModRep = vRep.modules.find((m) => m.module === "Std.Core.Option");
      check(optModRep !== undefined, `§1 missing Std.Core.Option verify report`);
      for (const fnName of ["is_some", "is_none", "with_default", "to_outcome"]) {
        const st = optModRep!.functions.find((f) => f.fnName === fnName)?.status;
        check(st === "Proved", `§1 Std.Core.Option.${fnName} expected Proved, got ${st}`);
      }
      const l3ModRep = vRep.modules.find((m) => m.module === "App.OptL3");
      check(l3ModRep !== undefined, `§1 missing App.OptL3 verify report`);
      for (const [fnName, want] of [
        ["opt_pipeline", "Proved"],
        ["opt_and_then_ok", "Proved"],
        ["opt_pred_props", "Proved"],
        ["opt_bad_div", "Refuted"],
      ] as const) {
        const st = l3ModRep!.functions.find((f) => f.fnName === fnName)?.status;
        check(st === want, `§1 App.OptL3.${fnName} expected ${want}, got ${st}`);
      }

      // C99 parity for non-HOF Core.Option functions
      const cProj = join(rootTmp, "opt_c_proj");
      stageStdCollections(cProj, ["Option"]);
      writeProjFile(
        cProj,
        "src/App/OptC.tt",
        `module App.OptC
level L1
realm shared
import Std.Core.Option

pub export fn opt_c_demo(flag: Bool, x: Int) -> (Bool, Bool, Int, Outcome(Int, Int)) = {
  let o: Option.Option(Int) = if flag { Option.Option.Some(x) } else { Option.Option.None }
  (Option.is_some(o), Option.is_none(o), Option.with_default(o, default: 77), Option.to_outcome(o, err: -1))
}
`,
      );
      const cOut = join(rootTmp, "opt_c_out");
      const bC = runTautc(["build", "--native", "--no-cache", cProj, "--out", cOut, "--json"]);
      check(bC.status === 0, `§1 Option build --native failed:\n${bC.stdout}\n${bC.stderr}`);
      const cBins = compileC99(cOut, "opt_c");
      const cT = runNativeJson(cBins.san, "App.OptC.opt_c_demo", "[true,42]");
      const cF = runNativeJson(cBins.san, "App.OptC.opt_c_demo", "[false,42]");
      check(JSON.stringify(normVal(cT.out?.value)) === JSON.stringify([true, false, 42, { tag: "Ok", values: [42] }]), `§1 C99 opt_c_demo(true) mismatch: ${cT.rawOut}`);
      check(JSON.stringify(normVal(cF.out?.value)) === JSON.stringify([false, true, 77, { tag: "Fail", values: [-1] }]), `§1 C99 opt_c_demo(false) mismatch: ${cF.rawOut}`);
      assertNoLeak(cT, "§1 opt_c_demo(true)");
      assertNoLeak(cF, "§1 opt_c_demo(false)");

      console.log(`  [§1] Core.Option (all 8 fns, sync cap, fallible, Async ban, L3 @transparent Z3, JS/interp/C99, ${runtimeLabel}): OK`);
    }

    // =========================================================================
    // §2. `Core.Outcome` — Pure, Sync Cap, Fallible, `all`, L3 Z3 Proofs, JS/Interp/C99 Parity
    // =========================================================================
    {
      const proj = join(rootTmp, "out_proj");
      stageStdCollections(proj, ["Outcome"]);
      writeProjFile(
        proj,
        "src/App/OutTest.tt",
        `module App.OutTest
level L1
realm server

import Std.Core.Outcome

pub error Boom = | Bad

pub cap Clock in realm server {
  pub fn now() -> Int
}

pub layer FixedClock provides { Clock } = provide {
  Clock: {
    now: fn() => 300,
  },
}

pub export fn out_basics(ok_flag: Bool, x: Int) -> (Bool, Bool, Int, Int) = {
  let r: Outcome(Int, Int) = if ok_flag { Ok(x) } else { Fail(-7) }
  (
    Outcome.is_ok(r),
    Outcome.is_fail(r),
    Outcome.with_default(r, default: 55),
    Outcome.recover(r, f: fn(e) => e * 10),
  )
}

pub export fn out_hofs(ok_flag: Bool, x: Int) -> (Outcome(Int, Int), Outcome(Int, Int), Outcome(Int, Int)) = {
  let r: Outcome(Int, Int) = if ok_flag { Ok(x) } else { Fail(9) }
  let m = Outcome.map(r, f: fn(v) => v + 100)
  let me = Outcome.map_error(r, f: fn(e) => e * 2)
  let at = Outcome.and_then(r, f: fn(v) => if v == 0 { Fail(404) } else { Ok(v * 5) })
  (m, me, at)
}

pub export fn out_sync_cap(ok_flag: Bool, x: Int) -> (Outcome(Int, Int), Int) = with_layer(
  FixedClock,
  fn() => {
    let r: Outcome(Int, Int) = if ok_flag { Ok(x) } else { Fail(4) }
    let m = Outcome.map(r, f: fn(v) => v + Clock.now())
    let rec = Outcome.recover(r, f: fn(e) => Clock.now() + e)
    (m, rec)
  },
)

pub export fn out_fallible(ok_flag: Bool, x: Int) -> (Int, Int) = {
  let r: Outcome(Int, Int) = if ok_flag { Ok(x) } else { Fail(x) }
  let a = try {
    match Outcome.map(r, f: fn(v) => if v == 0 { fail Bad } else { v + 1 })? {
      Ok(v) => v,
      Fail(e) => -100 - e,
    }
  } catch {
    Bad => -1,
  }
  let b = try {
    Outcome.recover(r, f: fn(e) => if e == 0 { fail Bad } else { e + 10 })?
  } catch {
    Bad => -2,
  }
  (a, b)
}

pub export fn out_all_cases() -> (Outcome(Array(Int), Int), Outcome(Array(Int), Int), Outcome(Array(Int), Int)) = {
  let empty_arr: Array(Outcome(Int, Int)) = []
  let ok_arr: Array(Outcome(Int, Int)) = [Ok(10), Ok(20), Ok(30)]
  let fail_arr: Array(Outcome(Int, Int)) = [Ok(10), Fail(42), Fail(99), Ok(40)]
  (Outcome.all(empty_arr), Outcome.all(ok_arr), Outcome.all(fail_arr))
}
`,
      );

      const jsOut = join(rootTmp, "out_js");
      const bJs = runTautc(["build", "--js", "--no-cache", proj, "--out", jsOut, "--json"]);
      check(bJs.status === 0, `§2 Outcome build --js failed:\n${bJs.stdout}\n${bJs.stderr}`);
      const jsMod = await import(pathToFileURL(join(jsOut, "App.OutTest.mjs")).href + `?t=${Date.now()}`);

      for (const [okFlag, x] of [[true, 11], [false, 11], [true, 0]] as const) {
        const jb = normVal(unwrapJs(jsMod.out_basics(okFlag, x), "out_basics"));
        const ib = normVal(runInterp(proj, "App.OutTest.out_basics", [{ k: "Bool", v: okFlag }, { k: "Int", v: String(x) }]));
        check(JSON.stringify(jb) === JSON.stringify(ib), `§2 out_basics(${okFlag},${x}) JS!=interp`);

        const jh = normVal(unwrapJs(jsMod.out_hofs(okFlag, x), "out_hofs"));
        const ih = normVal(runInterp(proj, "App.OutTest.out_hofs", [{ k: "Bool", v: okFlag }, { k: "Int", v: String(x) }]));
        check(JSON.stringify(jh) === JSON.stringify(ih), `§2 out_hofs(${okFlag},${x}) JS!=interp`);

        const jc = normVal(unwrapJs(jsMod.out_sync_cap(okFlag, x), "out_sync_cap"));
        const ic = normVal(runInterp(proj, "App.OutTest.out_sync_cap", [{ k: "Bool", v: okFlag }, { k: "Int", v: String(x) }]));
        check(JSON.stringify(jc) === JSON.stringify(ic), `§2 out_sync_cap(${okFlag},${x}) JS!=interp`);

        const jf = normVal(unwrapJs(jsMod.out_fallible(okFlag, x), "out_fallible"));
        const ifl = normVal(runInterp(proj, "App.OutTest.out_fallible", [{ k: "Bool", v: okFlag }, { k: "Int", v: String(x) }]));
        check(JSON.stringify(jf) === JSON.stringify(ifl), `§2 out_fallible(${okFlag},${x}) JS!=interp`);
      }

      const jAll = normVal(unwrapJs(jsMod.out_all_cases(), "out_all_cases"));
      const iAll = normVal(runInterp(proj, "App.OutTest.out_all_cases"));
      check(JSON.stringify(jAll) === JSON.stringify(iAll), `§2 out_all_cases JS!=interp`);
      check(
        JSON.stringify(jAll) === JSON.stringify([
          { tag: "Ok", values: [[]] },
          { tag: "Ok", values: [[10, 20, 30]] },
          { tag: "Fail", values: [42] },
        ]),
        `§2 out_all_cases unexpected: ${JSON.stringify(jAll)}`,
      );

      // L3 Z3 verification on Core.Outcome (`all`, `is_ok`, `is_fail`, `with_default` Proved + `@transparent` `recover` Proved + negative div Refuted)
      const vProj = join(rootTmp, "out_verify");
      stageStdCollections(vProj, ["Outcome"]);
      writeProjFile(
        vProj,
        "src/App/OutL3.tt",
        `module App.OutL3
level L3
realm shared

import Std.Core.Outcome

pub fn out_pred(r: Outcome(Int, Int)) -> Bool
  ensures outcome == Ok(true)
= Outcome.is_ok(r) != Outcome.is_fail(r)

pub fn out_recover_ok(r: Outcome(Int, Int)) -> Int
  requires match r {
    Ok(_) => true,
    Fail(e) => e < 1000 && e > -1000,
  }
  ensures match r {
    Ok(v) => outcome == Ok(v),
    Fail(e) => outcome == Ok(e + 10),
  }
= Outcome.recover(r, f: fn(e) => e + 10)

pub fn out_recover_bad_div(r: Outcome(Int, Int)) -> Int
  ensures true
= Outcome.recover(r, f: fn(e) => 100 / e)
`,
      );
      const vr = runTautc(["verify", "--ci", "--json", vProj]);
      const vRep = JSON.parse(vr.stdout.trim()) as {
        modules: Array<{ module: string; functions: Array<{ fnName: string; status: string }> }>;
      };
      const outModRep = vRep.modules.find((m) => m.module === "Std.Core.Outcome");
      check(outModRep !== undefined, `§2 missing Std.Core.Outcome verify report`);
      for (const fnName of ["is_ok", "is_fail", "with_default", "all"]) {
        const st = outModRep!.functions.find((f) => f.fnName === fnName)?.status;
        check(st === "Proved", `§2 Std.Core.Outcome.${fnName} expected Proved, got ${st}`);
      }
      const l3ModRep = vRep.modules.find((m) => m.module === "App.OutL3");
      check(l3ModRep !== undefined, `§2 missing App.OutL3 verify report`);
      check(l3ModRep!.functions.find((f) => f.fnName === "out_pred")?.status === "Proved", `§2 out_pred must be Proved`);
      check(l3ModRep!.functions.find((f) => f.fnName === "out_recover_ok")?.status === "Proved", `§2 out_recover_ok must be Proved`);
      check(l3ModRep!.functions.find((f) => f.fnName === "out_recover_bad_div")?.status === "Refuted", `§2 out_recover_bad_div must be Refuted`);

      // C99 parity for non-HOF Core.Outcome functions (`is_ok`, `is_fail`, `with_default`, `all`)
      const cProj = join(rootTmp, "out_c_proj");
      stageStdCollections(cProj, ["Outcome"]);
      writeProjFile(
        cProj,
        "src/App/OutC.tt",
        `module App.OutC
level L1
realm shared
import Std.Core.Outcome

pub export fn out_c_demo() -> (Bool, Bool, Int, Outcome(Array(Int), Int), Outcome(Array(Int), Int)) = {
  let okv: Outcome(Int, Int) = Ok(7)
  let fv: Outcome(Int, Int) = Fail(9)
  let a1: Array(Outcome(Int, Int)) = [Ok(1), Ok(2), Ok(3)]
  let a2: Array(Outcome(Int, Int)) = [Ok(1), Fail(88), Fail(99)]
  (Outcome.is_ok(okv), Outcome.is_fail(fv), Outcome.with_default(fv, default: 42), Outcome.all(a1), Outcome.all(a2))
}
`,
      );
      const cOut = join(rootTmp, "out_c_out");
      const bC = runTautc(["build", "--native", "--no-cache", cProj, "--out", cOut, "--json"]);
      check(bC.status === 0, `§2 Outcome build --native failed:\n${bC.stdout}\n${bC.stderr}`);
      const cBins = compileC99(cOut, "out_c");
      const cRes = runNativeJson(cBins.san, "App.OutC.out_c_demo", "[]");
      check(
        JSON.stringify(normVal(cRes.out?.value)) === JSON.stringify([
          true,
          true,
          42,
          { tag: "Ok", values: [[1, 2, 3]] },
          { tag: "Fail", values: [88] },
        ]),
        `§2 C99 out_c_demo mismatch: ${cRes.rawOut}`,
      );
      assertNoLeak(cRes, "§2 out_c_demo");

      // Negative: Async callback rejected in `uses sync e` for Outcome.map
      const negOutProj = join(rootTmp, "out_async_neg");
      stageStdCollections(negOutProj, ["Outcome"]);
      writeProjFile(
        negOutProj,
        "src/App/BadOutAsync.tt",
        `module App.BadOutAsync
level L1
realm server
import Std.Core.Outcome
fn tick(x: Int) -> Int uses { Async } = x + 1
pub fn bad(r: Outcome(Int, Int)) -> Outcome(Int, Int) uses { Async } =
  Outcome.map(r, f: tick)
`,
      );
      const negOutR = runTautc(["check", "--json", negOutProj]);
      check(
        negOutR.status !== 0 && negOutR.stdout.includes("AsyncCallbackForbiddenInSyncRow"),
        `§2 Outcome.map must reject Async callback: ${negOutR.stdout}`,
      );

      console.log(`  [§2] Core.Outcome (all 8 fns, all short-circuit, sync cap, fallible, L3 Z3, JS/interp/C99, ${runtimeLabel}): OK`);
    }

    // =========================================================================
    // §3. `Core.Map` — Complete API + >= 10,000 Randomized Differential Property Checks
    //     (Map(Int, Text), Map(Text, Int), Map(KeyId, StructVal), Map(Int, Int))
    // =========================================================================
    {
      const proj = join(rootTmp, "map_proj");
      stageStdCollections(proj, ["Option", "Map"]);
      writeProjFile(
        proj,
        "src/App/MapHarness.tt",
        `module App.MapHarness
level L1
realm server

import Core.Array
import Std.Core.Option
import Std.Core.Map

pub domain KeyId = Int in 0..=1_000_000

pub struct StructVal {
  label: Text,
  score: Int,
}

pub error Boom = | Bad

pub cap Clock in realm server {
  pub fn now() -> Int
}

pub layer FixedClock provides { Clock } = provide {
  Clock: {
    now: fn() => 1000,
  },
}

fn txt(_ s: Text) -> Text = s

-- Exposed raw monomorphic operations for high-speed >= 10,000-op JS differential driver!
pub fn map_it_empty() -> Map.Map(Int, Text) = Map.empty()
pub fn map_it_singleton(k: Int, v: Text) -> Map.Map(Int, Text) = Map.singleton(key: k, value: v)
pub fn map_it_is_empty(m: Map.Map(Int, Text)) -> Bool = Map.is_empty(m)
pub fn map_it_size(m: Map.Map(Int, Text)) -> Int = Map.size(m)
pub fn map_it_height(m: Map.Map(Int, Text)) -> Int = Map.height(m)
pub fn map_it_get(m: Map.Map(Int, Text), k: Int) -> Option.Option(Text) = Map.get(m, key: k)
pub fn map_it_contains(m: Map.Map(Int, Text), k: Int) -> Bool = Map.contains(m, key: k)
pub fn map_it_insert(m: Map.Map(Int, Text), k: Int, v: Text) -> Map.Map(Int, Text) = Map.insert(m, key: k, value: v)
pub fn map_it_remove(m: Map.Map(Int, Text), k: Int) -> Map.Map(Int, Text) = Map.remove(m, key: k)
pub fn map_it_update_append(m: Map.Map(Int, Text), k: Int, v: Text) -> Map.Map(Int, Text) =
  Map.update(m, key: k, f: fn(cur) => match cur {
    Option.Option.None => Option.Option.Some(v),
    Option.Option.Some(old) => if old == v { Option.Option.None } else { Option.Option.Some(old ++ ":" ++ v) },
  })
pub fn map_it_keys(m: Map.Map(Int, Text)) -> Array(Int) = Map.keys(m)
pub fn map_it_values(m: Map.Map(Int, Text)) -> Array(Text) = Map.values(m)
pub fn map_it_entries(m: Map.Map(Int, Text)) -> Array((Int, Text)) = Map.entries(m)
pub fn map_it_min(m: Map.Map(Int, Text)) -> Option.Option((Int, Text)) = Map.min_entry(m)
pub fn map_it_max(m: Map.Map(Int, Text)) -> Option.Option((Int, Text)) = Map.max_entry(m)
pub fn map_it_filter_even(m: Map.Map(Int, Text)) -> Map.Map(Int, Text) =
  Map.filter(m, pred: fn(k, _) => k % 2 == 0)
pub fn map_it_map_vals(m: Map.Map(Int, Text)) -> Map.Map(Int, Text) =
  Map.map_values(m, f: fn(_, v) => v ++ "!")
pub fn map_it_union(a: Map.Map(Int, Text), b: Map.Map(Int, Text)) -> Map.Map(Int, Text) =
  Map.union_with(a, right: b, combine: fn(lv, rv) => lv ++ "+" ++ rv)
pub fn map_it_fold_keys_sum(m: Map.Map(Int, Text)) -> Int =
  Map.fold(m, init: 0, step: fn(acc, k, _) => acc + k)

-- Text -> Int
pub fn map_ti_empty() -> Map.Map(Text, Int) = Map.empty()
pub fn map_ti_insert(m: Map.Map(Text, Int), k: Text, v: Int) -> Map.Map(Text, Int) = Map.insert(m, key: k, value: v)
pub fn map_ti_remove(m: Map.Map(Text, Int), k: Text) -> Map.Map(Text, Int) = Map.remove(m, key: k)
pub fn map_ti_get(m: Map.Map(Text, Int), k: Text) -> Option.Option(Int) = Map.get(m, key: k)
pub fn map_ti_entries(m: Map.Map(Text, Int)) -> Array((Text, Int)) = Map.entries(m)
pub fn map_ti_union_sum(a: Map.Map(Text, Int), b: Map.Map(Text, Int)) -> Map.Map(Text, Int) =
  Map.union_with(a, right: b, combine: fn(lv, rv) => lv + rv)
pub fn map_ti_filter_pos(m: Map.Map(Text, Int)) -> Map.Map(Text, Int) =
  Map.filter(m, pred: fn(_, v) => v > 0)
pub fn map_ti_update_add(m: Map.Map(Text, Int), k: Text, delta: Int) -> Map.Map(Text, Int) =
  Map.update(m, key: k, f: fn(cur) => match cur {
    Option.Option.None => if delta > 0 { Option.Option.Some(delta) } else { Option.Option.None },
    Option.Option.Some(old) => if old + delta <= 0 { Option.Option.None } else { Option.Option.Some(old + delta) },
  })

-- KeyId (Domain Ord) -> StructVal
pub fn map_ks_empty() -> Map.Map(KeyId, StructVal) = Map.empty()
pub fn map_ks_insert(m: Map.Map(KeyId, StructVal), k: KeyId, label: Text, score: Int) -> Map.Map(KeyId, StructVal) =
  Map.insert(m, key: k, value: StructVal { label: label, score: score })
pub fn map_ks_remove(m: Map.Map(KeyId, StructVal), k: KeyId) -> Map.Map(KeyId, StructVal) =
  Map.remove(m, key: k)
pub fn map_ks_get(m: Map.Map(KeyId, StructVal), k: KeyId) -> Option.Option(StructVal) =
  Map.get(m, key: k)
pub fn map_ks_entries(m: Map.Map(KeyId, StructVal)) -> Array((KeyId, StructVal)) =
  Map.entries(m)
pub fn map_ks_union_max(a: Map.Map(KeyId, StructVal), b: Map.Map(KeyId, StructVal)) -> Map.Map(KeyId, StructVal) =
  Map.union_with(a, right: b, combine: fn(lv, rv) => if lv.score >= rv.score { lv } else { rv })

-- Interpreter / JS parity entrypoints
pub export fn map_parity_suite() -> (
  Int,
  Bool,
  Array((Int, Text)),
  Option.Option((Int, Text)),
  Option.Option((Int, Text)),
  Int,
  Array((Int, Int)),
  Array((Int, Int)),
) = {
  let m = Map.from_entries([
    (5, txt("five")),
    (2, txt("two")),
    (8, txt("eight")),
    (2, txt("TWO")),
    (1, txt("one")),
    (9, txt("nine")),
  ])
  let m_uniq_ok = try {
    Map.size(Map.from_unique_entries([(1, txt("a")), (2, txt("b")), (3, txt("c"))])?)
  } catch {
    Map.DuplicateKey.DuplicateKey => -1,
  }
  let m_uniq_dup = try {
    Map.size(Map.from_unique_entries([(1, txt("a")), (2, txt("b")), (1, txt("dup"))])?)
  } catch {
    Map.DuplicateKey.DuplicateKey => -77,
  }
  let mi1 = Map.from_entries([(1, 10), (2, 20), (3, 30)])
  let mi2 = Map.from_entries([(2, 5), (3, 7), (4, 40)])
  let mu = Map.union_with(mi1, right: mi2, combine: fn(a, b) => a + b)
  let mf = Map.filter(Map.map_values(mu, f: fn(k, v) => k * 100 + v), pred: fn(_, v) => v >= 200)
  (
    m_uniq_ok * 1000 + m_uniq_dup,
    Map.contains(m, key: 2) && !Map.contains(m, key: 7),
    Map.entries(m),
    Map.min_entry(m),
    Map.max_entry(m),
    Map.fold(mf, init: 0, step: fn(acc, _, v) => acc + v),
    Map.entries(mu),
    Map.entries(mf),
  )
}

pub export fn map_hof_effects() -> (Array((Int, Int)), Int, Int) = {
  let m = Map.from_entries([(3, 30), (1, 10), (2, 20)])
  let with_cap = with_layer(
    FixedClock,
    fn() => Map.entries(Map.map_values(m, f: fn(k, v) => Clock.now() + k + v)),
  )
  -- Verify strict ascending key evaluation order on fallible fold: fails at key 2!
  let fail_at = try {
    Map.fold(m, init: 0, step: fn(acc, k, v) => if k == 2 { fail Bad } else { acc + v })?
  } catch {
    Bad => -2,
  }
  let fail_upd = try {
    let _ = Map.update(m, key: 2, f: fn(cur) => match cur {
      Option.Option.Some(_) => fail Bad,
      Option.Option.None => Option.Option.None,
    })?
    0
  } catch {
    Bad => -3,
  }
  (with_cap, fail_at, fail_upd)
}
`,
      );

      const jsOut = join(rootTmp, "map_js");
      const bJs = runTautc(["build", "--js", "--no-cache", proj, "--out", jsOut, "--json"]);
      check(bJs.status === 0, `§3 Map build --js failed:\n${bJs.stdout}\n${bJs.stderr}`);
      const pubMod = await import(pathToFileURL(join(jsOut, "App.MapHarness.mjs")).href + `?t=${Date.now()}`);
      const intMod = await import(pathToFileURL(join(jsOut, "_internal/App.MapHarness.mjs")).href + `?t=${Date.now()}`);

      // Parity vs taut_interp
      {
        const j1 = normVal(unwrapJs(pubMod.map_parity_suite(), "map_parity_suite"));
        const i1 = normVal(runInterp(proj, "App.MapHarness.map_parity_suite"));
        check(JSON.stringify(j1) === JSON.stringify(i1), `§3 map_parity_suite JS!=interp:\nJS=${JSON.stringify(j1)}\nIN=${JSON.stringify(i1)}`);

        const j2 = normVal(unwrapJs(pubMod.map_hof_effects(), "map_hof_effects"));
        const i2 = normVal(runInterp(proj, "App.MapHarness.map_hof_effects"));
        check(JSON.stringify(j2) === JSON.stringify(i2), `§3 map_hof_effects JS!=interp`);
        check(
          JSON.stringify(j2) === JSON.stringify([[[1, 1011], [2, 1022], [3, 1033]], -2, -3]),
          `§3 map_hof_effects unexpected: ${JSON.stringify(j2)}`,
        );
      }

      // 3A. >= 10,000 randomized differential operations against SortedArrayMapModel!
      //     - 5,000 ops on Map(Int, Text)
      //     - 4,000 ops on Map(Text, Int) (incl. Unicode keys!)
      //     - 3,000 ops on Map(KeyId, StructVal)
      //     = 12,000 randomized ops total!
      const rng = makeRng(0x6b202601);
      const cmpInt = (a: number, b: number) => (a < b ? -1 : a > b ? 1 : 0);

      // (a) 5,000 randomized ops on Map(Int, Text)
      let opsTotal = 0;
      {
        let m = intMod._fn$App_DMapHarness$map_it_empty$raw();
        let ref = new SortedArrayMapModel<number, string>(cmpInt);
        let altM = intMod._fn$App_DMapHarness$map_it_empty$raw();
        let altRef = new SortedArrayMapModel<number, string>(cmpInt);
        const keySpace = 120;

        for (let step = 0; step < 5000; step++) {
          opsTotal++;
          const op = rng() % 10;
          const k = (rng() % keySpace) - 40;
          const v = `v${step % 17}`;
          if (op <= 3) {
            const prevM = m;
            const prevSize = ref.size();
            m = intMod._fn$App_DMapHarness$map_it_insert$raw(m, k, v);
            ref = ref.insert(k, v);
            // Persistence check: prevM unchanged
            if (step % 50 === 0) {
              check(intMod._fn$App_DMapHarness$map_it_size$raw(prevM) === prevSize, `§3a persistence violated at step ${step}`);
            }
          } else if (op <= 5) {
            m = intMod._fn$App_DMapHarness$map_it_remove$raw(m, k);
            ref = ref.remove(k);
          } else if (op === 6) {
            m = intMod._fn$App_DMapHarness$map_it_update_append$raw(m, k, v);
            const cur = ref.get(k);
            if (cur === undefined) ref = ref.insert(k, v);
            else if (cur === v) ref = ref.remove(k);
            else ref = ref.insert(k, `${cur}:${v}`);
          } else if (op === 7) {
            const got = intMod._fn$App_DMapHarness$map_it_get$raw(m, k);
            const want = ref.get(k);
            if (want === undefined) {
              check(got._tag === 0, `§3a get(${k}) expected None`);
            } else {
              check(got._tag === 1 && got._0 === want, `§3a get(${k}) expected Some(${want}), got ${JSON.stringify(got)}`);
            }
            check(intMod._fn$App_DMapHarness$map_it_contains$raw(m, k) === ref.contains(k), `§3a contains(${k}) mismatch`);
          } else if (op === 8) {
            // Snapshot into alt and test union_with / filter / map_values / fold
            if (step % 3 === 0) {
              altM = intMod._fn$App_DMapHarness$map_it_insert$raw(altM, k, `a${step % 7}`);
              altRef = altRef.insert(k, `a${step % 7}`);
            } else if (step % 3 === 1) {
              const uM = intMod._fn$App_DMapHarness$map_it_union$raw(m, altM);
              const uRef = ref.unionWith(altRef, (lv, rv) => `${lv}+${rv}`);
              checkMapTreeInvariant(uM, cmpInt, null, null);
              check(
                JSON.stringify(intMod._fn$App_DMapHarness$map_it_entries$raw(uM)) === JSON.stringify(uRef.entries()),
                `§3a union_with entries mismatch at step ${step}`,
              );
            } else {
              const fM = intMod._fn$App_DMapHarness$map_it_filter_even$raw(m);
              const fRef = ref.filter((kk) => kk % 2 === 0);
              checkMapTreeInvariant(fM, cmpInt, null, null);
              check(
                JSON.stringify(intMod._fn$App_DMapHarness$map_it_entries$raw(fM)) === JSON.stringify(fRef.entries()),
                `§3a filter entries mismatch at step ${step}`,
              );
            }
          } else {
            const mvM = intMod._fn$App_DMapHarness$map_it_map_vals$raw(m);
            const mvRef = ref.mapValues((_k, vv) => `${vv}!`);
            check(
              JSON.stringify(intMod._fn$App_DMapHarness$map_it_entries$raw(mvM)) === JSON.stringify(mvRef.entries()),
              `§3a map_values mismatch at step ${step}`,
            );
            const foldSum = intMod._fn$App_DMapHarness$map_it_fold_keys_sum$raw(m);
            const refSum = ref.keys().reduce((a, b) => a + b, 0);
            check(foldSum === refSum, `§3a fold sum mismatch at step ${step}`);
          }

          // Check size / is_empty every step, and full structural + entries check every 25 steps
          check(intMod._fn$App_DMapHarness$map_it_size$raw(m) === ref.size(), `§3a size mismatch at step ${step}`);
          check(intMod._fn$App_DMapHarness$map_it_is_empty$raw(m) === ref.isEmpty(), `§3a is_empty mismatch at step ${step}`);
          if (step % 25 === 0 || step === 4999) {
            checkMapTreeInvariant(m, cmpInt, null, null);
            check(JSON.stringify(intMod._fn$App_DMapHarness$map_it_keys$raw(m)) === JSON.stringify(ref.keys()), `§3a keys mismatch at step ${step}`);
            check(JSON.stringify(intMod._fn$App_DMapHarness$map_it_values$raw(m)) === JSON.stringify(ref.values()), `§3a values mismatch at step ${step}`);
            check(JSON.stringify(intMod._fn$App_DMapHarness$map_it_entries$raw(m)) === JSON.stringify(ref.entries()), `§3a entries mismatch at step ${step}`);
            const mn = intMod._fn$App_DMapHarness$map_it_min$raw(m);
            const mx = intMod._fn$App_DMapHarness$map_it_max$raw(m);
            const rmn = ref.minEntry();
            const rmx = ref.maxEntry();
            check(rmn === undefined ? mn._tag === 0 : mn._tag === 1 && JSON.stringify(mn._0) === JSON.stringify(rmn), `§3a min_entry mismatch`);
            check(rmx === undefined ? mx._tag === 0 : mx._tag === 1 && JSON.stringify(mx._0) === JSON.stringify(rmx), `§3a max_entry mismatch`);
          }
        }
      }

      // (b) 4,000 randomized ops on Map(Text, Int) including Unicode scalar keys!
      {
        const textKeys = [
          "", "a", "aa", "ab", "b", "Z", "0", "9", "alpha", "beta", "gamma", "delta",
          "é", "λ", "π", "日本語", "😀", "🚀", "あ", "a\u0000b", "a\u0001b",
        ];
        for (let i = 0; i < 60; i++) textKeys.push(`k_${String(i).padStart(3, "0")}`);
        let m = intMod._fn$App_DMapHarness$map_ti_empty$raw();
        let ref = new SortedArrayMapModel<string, number>(compareScalar);
        let altM = intMod._fn$App_DMapHarness$map_ti_empty$raw();
        let altRef = new SortedArrayMapModel<string, number>(compareScalar);

        for (let step = 0; step < 4000; step++) {
          opsTotal++;
          const op = rng() % 8;
          const k = textKeys[rng() % textKeys.length];
          const v = (rng() % 200) - 50;
          if (op <= 2) {
            m = intMod._fn$App_DMapHarness$map_ti_insert$raw(m, k, v);
            ref = ref.insert(k, v);
          } else if (op <= 4) {
            m = intMod._fn$App_DMapHarness$map_ti_remove$raw(m, k);
            ref = ref.remove(k);
          } else if (op === 5) {
            m = intMod._fn$App_DMapHarness$map_ti_update_add$raw(m, k, v);
            const cur = ref.get(k);
            if (cur === undefined) {
              if (v > 0) ref = ref.insert(k, v);
            } else if (cur + v <= 0) {
              ref = ref.remove(k);
            } else {
              ref = ref.insert(k, cur + v);
            }
          } else if (op === 6) {
            const got = intMod._fn$App_DMapHarness$map_ti_get$raw(m, k);
            const want = ref.get(k);
            check(want === undefined ? got._tag === 0 : got._tag === 1 && got._0 === want, `§3b Text get(${k}) mismatch`);
          } else {
            altM = intMod._fn$App_DMapHarness$map_ti_insert$raw(altM, k, v);
            altRef = altRef.insert(k, v);
            if (step % 20 === 0) {
              const uM = intMod._fn$App_DMapHarness$map_ti_union_sum$raw(m, altM);
              const uRef = ref.unionWith(altRef, (a, b) => a + b);
              checkMapTreeInvariant(uM, compareScalar, null, null);
              check(
                JSON.stringify(intMod._fn$App_DMapHarness$map_ti_entries$raw(uM)) === JSON.stringify(uRef.entries()),
                `§3b Text union_with mismatch`,
              );
              const fM = intMod._fn$App_DMapHarness$map_ti_filter_pos$raw(m);
              const fRef = ref.filter((_k, vv) => vv > 0);
              checkMapTreeInvariant(fM, compareScalar, null, null);
              check(
                JSON.stringify(intMod._fn$App_DMapHarness$map_ti_entries$raw(fM)) === JSON.stringify(fRef.entries()),
                `§3b Text filter mismatch`,
              );
            }
          }
          if (step % 40 === 0 || step === 3999) {
            checkMapTreeInvariant(m, compareScalar, null, null);
            check(
              JSON.stringify(intMod._fn$App_DMapHarness$map_ti_entries$raw(m)) === JSON.stringify(ref.entries()),
              `§3b Text entries mismatch at step ${step}`,
            );
          }
        }
      }

      // (c) 3,000 randomized ops on Map(KeyId, StructVal)
      {
        let m = intMod._fn$App_DMapHarness$map_ks_empty$raw();
        let ref = new SortedArrayMapModel<number, { label: string; score: number }>(cmpInt);
        let altM = intMod._fn$App_DMapHarness$map_ks_empty$raw();
        let altRef = new SortedArrayMapModel<number, { label: string; score: number }>(cmpInt);

        for (let step = 0; step < 3000; step++) {
          opsTotal++;
          const op = rng() % 6;
          const k = rng() % 90;
          const lbl = `s${step % 13}`;
          const sc = rng() % 1000;
          if (op <= 2) {
            m = intMod._fn$App_DMapHarness$map_ks_insert$raw(m, k, lbl, sc);
            ref = ref.insert(k, { label: lbl, score: sc });
          } else if (op <= 4) {
            m = intMod._fn$App_DMapHarness$map_ks_remove$raw(m, k);
            ref = ref.remove(k);
          } else {
            const got = intMod._fn$App_DMapHarness$map_ks_get$raw(m, k);
            const want = ref.get(k);
            if (want === undefined) check(got._tag === 0, `§3c KeyId get(${k}) expected None`);
            else check(got._tag === 1 && got._0.label === want.label && got._0.score === want.score, `§3c KeyId get(${k}) mismatch`);
            altM = intMod._fn$App_DMapHarness$map_ks_insert$raw(altM, k, lbl, sc);
            altRef = altRef.insert(k, { label: lbl, score: sc });
          }
          if (step % 50 === 0 || step === 2999) {
            checkMapTreeInvariant(m, cmpInt, null, null);
            const uM = intMod._fn$App_DMapHarness$map_ks_union_max$raw(m, altM);
            const uRef = ref.unionWith(altRef, (a, b) => (a.score >= b.score ? a : b));
            checkMapTreeInvariant(uM, cmpInt, null, null);
            const gotEntries = (intMod._fn$App_DMapHarness$map_ks_entries$raw(uM) as Array<[number, { label: string; score: number }]>).map(
              ([kk, vv]) => [kk, { label: vv.label, score: vv.score }],
            );
            check(JSON.stringify(gotEntries) === JSON.stringify(uRef.entries()), `§3c KeyId union mismatch at step ${step}`);
          }
        }
      }
      check(opsTotal >= 12000, `§3 expected >= 10,000 randomized ops, ran ${opsTotal}`);

      // 3B. Sorted-order, reverse-sorted, and zig-zag balance & O(log n) height checks!
      {
        const N = 2000;
        const maxAllowedH = Math.ceil(3.48 * Math.log2(N + 1)); // <= 39 (actual <= 20!)

        // Ascending insert 0..N-1 then delete evens
        let mAsc = intMod._fn$App_DMapHarness$map_it_empty$raw();
        for (let i = 0; i < N; i++) mAsc = intMod._fn$App_DMapHarness$map_it_insert$raw(mAsc, i, `a${i}`);
        const stAsc = checkMapTreeInvariant(mAsc, cmpInt, null, null);
        check(stAsc.size === N && stAsc.height <= maxAllowedH && stAsc.height <= 20, `§3B sorted insert height=${stAsc.height}`);
        for (let i = 0; i < N; i += 2) mAsc = intMod._fn$App_DMapHarness$map_it_remove$raw(mAsc, i);
        const stAscDel = checkMapTreeInvariant(mAsc, cmpInt, null, null);
        check(stAscDel.size === N / 2 && stAscDel.height <= 20, `§3B sorted delete height=${stAscDel.height}`);

        // Descending insert N-1..0 then delete from front
        let mDesc = intMod._fn$App_DMapHarness$map_it_empty$raw();
        for (let i = N - 1; i >= 0; i--) mDesc = intMod._fn$App_DMapHarness$map_it_insert$raw(mDesc, i, `d${i}`);
        const stDesc = checkMapTreeInvariant(mDesc, cmpInt, null, null);
        check(stDesc.size === N && stDesc.height <= maxAllowedH && stDesc.height <= 20, `§3B reverse insert height=${stDesc.height}`);
        for (let i = 0; i < N / 2; i++) mDesc = intMod._fn$App_DMapHarness$map_it_remove$raw(mDesc, i);
        const stDescDel = checkMapTreeInvariant(mDesc, cmpInt, null, null);
        check(stDescDel.size === N / 2 && stDescDel.height <= 20, `§3B reverse delete height=${stDescDel.height}`);

        // Zig-zag insert (0, N-1, 1, N-2, ...)
        let mZig = intMod._fn$App_DMapHarness$map_it_empty$raw();
        for (let i = 0; i < N / 2; i++) {
          mZig = intMod._fn$App_DMapHarness$map_it_insert$raw(mZig, i, `l${i}`);
          mZig = intMod._fn$App_DMapHarness$map_it_insert$raw(mZig, N - 1 - i, `r${i}`);
        }
        const stZig = checkMapTreeInvariant(mZig, cmpInt, null, null);
        check(stZig.size === N && stZig.height <= 20, `§3B zig-zag insert height=${stZig.height}`);
      }

      // 3C. Negative typecheck: Non-Ord keys (`Float64`, plain `struct`) rejected with `NonOrdType`
      for (const [label, keyDecl, keyType, keyExpr] of [
        ["Float64", "", "Float64", "1.5"],
        ["PlainStruct", "pub struct BadKey { x: Int }", "BadKey", "BadKey { x: 1 }"],
      ] as const) {
        const negProj = join(rootTmp, `map_nonord_${label}`);
        stageStdCollections(negProj, ["Option", "Map"]);
        writeProjFile(
          negProj,
          "src/App/BadKey.tt",
          `module App.BadKey
level L1
realm shared
import Std.Core.Map
${keyDecl}
pub fn bad() -> Map.Map(${keyType}, Int) = Map.insert(Map.empty(), key: ${keyExpr}, value: 1)
`,
        );
        const nr = runTautc(["check", "--json", negProj]);
        check(nr.status !== 0 && nr.stdout.includes("NonOrdType"), `§3C ${label} key must fail with NonOrdType: ${nr.stdout}`);
      }

      console.log(`  [§3] Core.Map (all 20+ fns, ${opsTotal} randomized model checks across Int/Text/Domain+Struct, balance invariant, NonOrdType, JS/interp parity, ${runtimeLabel}): OK`);
    }

    // =========================================================================
    // §4. `Core.Set` — Complete API + Algebraic Laws + Sync Cap / Fallible HOFs + JS/Interp/C99 Parity
    // =========================================================================
    {
      const proj = join(rootTmp, "set_proj");
      stageStdCollections(proj, ["Option", "Map", "Set"]);
      writeProjFile(
        proj,
        "src/App/SetHarness.tt",
        `module App.SetHarness
level L1
realm server

import Std.Core.Set

pub error Boom = | Bad

pub cap Clock in realm server {
  pub fn now() -> Int
}

pub layer FixedClock provides { Clock } = provide {
  Clock: {
    now: fn() => 700,
  },
}

pub fn set_i_empty() -> Set.Set(Int) = Set.empty()
pub fn set_i_singleton(x: Int) -> Set.Set(Int) = Set.singleton(x)
pub fn set_i_is_empty(s: Set.Set(Int)) -> Bool = Set.is_empty(s)
pub fn set_i_size(s: Set.Set(Int)) -> Int = Set.size(s)
pub fn set_i_contains(s: Set.Set(Int), x: Int) -> Bool = Set.contains(s, value: x)
pub fn set_i_insert(s: Set.Set(Int), x: Int) -> Set.Set(Int) = Set.insert(s, value: x)
pub fn set_i_remove(s: Set.Set(Int), x: Int) -> Set.Set(Int) = Set.remove(s, value: x)
pub fn set_i_from_array(xs: Array(Int)) -> Set.Set(Int) = Set.from_array(xs)
pub fn set_i_to_array(s: Set.Set(Int)) -> Array(Int) = Set.to_array(s)
pub fn set_i_union(a: Set.Set(Int), b: Set.Set(Int)) -> Set.Set(Int) = Set.union(a, other: b)
pub fn set_i_inter(a: Set.Set(Int), b: Set.Set(Int)) -> Set.Set(Int) = Set.intersection(a, other: b)
pub fn set_i_diff(a: Set.Set(Int), b: Set.Set(Int)) -> Set.Set(Int) = Set.difference(a, other: b)
pub fn set_i_subset(a: Set.Set(Int), b: Set.Set(Int)) -> Bool = Set.is_subset(a, of: b)
pub fn set_i_filter_even(s: Set.Set(Int)) -> Set.Set(Int) = Set.filter(s, pred: fn(x) => x % 2 == 0)
pub fn set_i_map_double(s: Set.Set(Int)) -> Set.Set(Int) = Set.map(s, f: fn(x) => x * 2)
pub fn set_i_fold_sum(s: Set.Set(Int)) -> Int = Set.fold(s, init: 0, step: fn(acc, x) => acc + x)

pub fn set_t_from_array(xs: Array(Text)) -> Set.Set(Text) = Set.from_array(xs)
pub fn set_t_to_array(s: Set.Set(Text)) -> Array(Text) = Set.to_array(s)
pub fn set_t_union(a: Set.Set(Text), b: Set.Set(Text)) -> Set.Set(Text) = Set.union(a, other: b)
pub fn set_t_inter(a: Set.Set(Text), b: Set.Set(Text)) -> Set.Set(Text) = Set.intersection(a, other: b)
pub fn set_t_diff(a: Set.Set(Text), b: Set.Set(Text)) -> Set.Set(Text) = Set.difference(a, other: b)
pub fn set_t_subset(a: Set.Set(Text), b: Set.Set(Text)) -> Bool = Set.is_subset(a, of: b)

pub export fn set_hof_parity() -> (Array(Int), Array(Int), Int, Int) = {
  let s = Set.from_array([5, 2, 8, 2, 1, 9, 4])
  let evens = Set.filter(s, pred: fn(x) => x % 2 == 0)
  let shifted = with_layer(
    FixedClock,
    fn() => Set.to_array(Set.map(evens, f: fn(x) => x + Clock.now())),
  )
  let sum = Set.fold(s, init: 0, step: fn(acc, x) => acc + x)
  let fail_fold = try {
    Set.fold(s, init: 0, step: fn(acc, x) => if x == 5 { fail Bad } else { acc + x })?
  } catch {
    Bad => -55,
  }
  (Set.to_array(evens), shifted, sum, fail_fold)
}
`,
      );

      const jsOut = join(rootTmp, "set_js");
      const bJs = runTautc(["build", "--js", "--no-cache", proj, "--out", jsOut, "--json"]);
      check(bJs.status === 0, `§4 Set build --js failed:\n${bJs.stdout}\n${bJs.stderr}`);
      const pubMod = await import(pathToFileURL(join(jsOut, "App.SetHarness.mjs")).href + `?t=${Date.now()}`);
      const intMod = await import(pathToFileURL(join(jsOut, "_internal/App.SetHarness.mjs")).href + `?t=${Date.now()}`);

      // JS == interp for Set HOFs (pure + sync cap + fallible)
      {
        const j = normVal(unwrapJs(pubMod.set_hof_parity(), "set_hof_parity"));
        const i = normVal(runInterp(proj, "App.SetHarness.set_hof_parity"));
        check(JSON.stringify(j) === JSON.stringify(i), `§4 set_hof_parity JS!=interp`);
        check(
          JSON.stringify(j) === JSON.stringify([[2, 4, 8], [702, 704, 708], 29, -55]),
          `§4 set_hof_parity unexpected: ${JSON.stringify(j)}`,
        );
      }

      // 200 randomized algebraic law trials on Set(Int)
      const rng = makeRng(0x5e71a001);
      const eqSet = (s1: unknown, s2: unknown) =>
        JSON.stringify(intMod._fn$App_DSetHarness$set_i_to_array$raw(s1)) ===
        JSON.stringify(intMod._fn$App_DSetHarness$set_i_to_array$raw(s2));
      const emptyI = intMod._fn$App_DSetHarness$set_i_empty$raw();
      const U = intMod._fn$App_DSetHarness$set_i_union$raw;
      const I = intMod._fn$App_DSetHarness$set_i_inter$raw;
      const D = intMod._fn$App_DSetHarness$set_i_diff$raw;
      const SUB = intMod._fn$App_DSetHarness$set_i_subset$raw;

      for (let t = 0; t < 200; t++) {
        const mkArr = () => {
          const len = rng() % 18;
          const out: number[] = [];
          for (let j = 0; j < len; j++) out.push((rng() % 24) - 6);
          return out;
        };
        const aArr = mkArr();
        const bArr = mkArr();
        const cArr = mkArr();
        const A = intMod._fn$App_DSetHarness$set_i_from_array$raw(aArr);
        const B = intMod._fn$App_DSetHarness$set_i_from_array$raw(bArr);
        const C = intMod._fn$App_DSetHarness$set_i_from_array$raw(cArr);
        const Univ = U(U(A, B), C);

        // Commutativity
        check(eqSet(U(A, B), U(B, A)), `§4 union commutativity failed at trial ${t}`);
        check(eqSet(I(A, B), I(B, A)), `§4 intersection commutativity failed at trial ${t}`);
        // Associativity
        check(eqSet(U(U(A, B), C), U(A, U(B, C))), `§4 union associativity failed at trial ${t}`);
        check(eqSet(I(I(A, B), C), I(A, I(B, C))), `§4 intersection associativity failed at trial ${t}`);
        // Distributivity
        check(eqSet(I(A, U(B, C)), U(I(A, B), I(A, C))), `§4 inter-over-union distributivity failed at trial ${t}`);
        check(eqSet(U(A, I(B, C)), I(U(A, B), U(A, C))), `§4 union-over-inter distributivity failed at trial ${t}`);
        // De Morgan relative to Universe
        check(eqSet(D(Univ, U(A, B)), I(D(Univ, A), D(Univ, B))), `§4 De Morgan #1 failed at trial ${t}`);
        check(eqSet(D(Univ, I(A, B)), U(D(Univ, A), D(Univ, B))), `§4 De Morgan #2 failed at trial ${t}`);
        // Absorption, Idempotence, Identity
        check(eqSet(U(A, I(A, B)), A), `§4 absorption #1 failed at trial ${t}`);
        check(eqSet(I(A, U(A, B)), A), `§4 absorption #2 failed at trial ${t}`);
        check(eqSet(U(A, A), A) && eqSet(I(A, A), A) && eqSet(D(A, A), emptyI), `§4 idempotence failed at trial ${t}`);
        check(eqSet(U(A, emptyI), A) && eqSet(I(A, emptyI), emptyI) && eqSet(D(A, emptyI), A), `§4 identity failed at trial ${t}`);
        // Subset laws
        check(SUB(A, A) === true, `§4 subset reflexivity failed`);
        check(SUB(emptyI, A) === true, `§4 empty subset failed`);
        check(SUB(A, U(A, B)) === true && SUB(I(A, B), A) === true && SUB(D(A, B), A) === true, `§4 subset monotonicity failed`);
        check((SUB(A, B) && SUB(B, A)) === eqSet(A, B), `§4 subset antisymmetry failed`);
        // Size + HOF consistency
        const uniqA = Array.from(new Set(aArr)).sort((x, y) => x - y);
        check(intMod._fn$App_DSetHarness$set_i_size$raw(A) === uniqA.length, `§4 size mismatch`);
        check(intMod._fn$App_DSetHarness$set_i_is_empty$raw(A) === (uniqA.length === 0), `§4 is_empty mismatch`);
        check(
          JSON.stringify(intMod._fn$App_DSetHarness$set_i_to_array$raw(intMod._fn$App_DSetHarness$set_i_filter_even$raw(A))) ===
            JSON.stringify(uniqA.filter((x) => x % 2 === 0)),
          `§4 Set.filter mismatch`,
        );
        check(
          JSON.stringify(intMod._fn$App_DSetHarness$set_i_to_array$raw(intMod._fn$App_DSetHarness$set_i_map_double$raw(A))) ===
            JSON.stringify(uniqA.map((x) => x * 2)),
          `§4 Set.map mismatch`,
        );
        check(
          intMod._fn$App_DSetHarness$set_i_fold_sum$raw(A) === uniqA.reduce((a, b) => a + b, 0),
          `§4 Set.fold mismatch`,
        );
      }

      // Text Set algebraic laws (50 trials with Unicode strings)
      const tWords = ["a", "b", "c", "alpha", "beta", "λ", "😀", "🚀", "", "Z", "0"];
      const eqSetT = (s1: unknown, s2: unknown) =>
        JSON.stringify(intMod._fn$App_DSetHarness$set_t_to_array$raw(s1)) ===
        JSON.stringify(intMod._fn$App_DSetHarness$set_t_to_array$raw(s2));
      for (let t = 0; t < 50; t++) {
        const mkT = () => {
          const out: string[] = [];
          const len = rng() % 8;
          for (let j = 0; j < len; j++) out.push(tWords[rng() % tWords.length]);
          return out;
        };
        const A = intMod._fn$App_DSetHarness$set_t_from_array$raw(mkT());
        const B = intMod._fn$App_DSetHarness$set_t_from_array$raw(mkT());
        const C = intMod._fn$App_DSetHarness$set_t_from_array$raw(mkT());
        const UT = intMod._fn$App_DSetHarness$set_t_union$raw;
        const IT = intMod._fn$App_DSetHarness$set_t_inter$raw;
        const DT = intMod._fn$App_DSetHarness$set_t_diff$raw;
        const UnivT = UT(UT(A, B), C);
        check(eqSetT(UT(A, B), UT(B, A)), `§4 Text union comm failed`);
        check(eqSetT(DT(UnivT, UT(A, B)), IT(DT(UnivT, A), DT(UnivT, B))), `§4 Text De Morgan failed`);
        check(intMod._fn$App_DSetHarness$set_t_subset$raw(IT(A, B), A) === true, `§4 Text subset failed`);
      }

      // Explicit Set.singleton / insert / remove / contains / duplicate-collapsing Set.map + Async rejection
      {
        const s0 = intMod._fn$App_DSetHarness$set_i_singleton$raw(10);
        check(intMod._fn$App_DSetHarness$set_i_size$raw(s0) === 1 && intMod._fn$App_DSetHarness$set_i_contains$raw(s0, 10) === true && intMod._fn$App_DSetHarness$set_i_contains$raw(s0, 99) === false, `§4 singleton/contains mismatch`);
        const s1 = intMod._fn$App_DSetHarness$set_i_insert$raw(intMod._fn$App_DSetHarness$set_i_insert$raw(s0, 5), 10);
        check(JSON.stringify(intMod._fn$App_DSetHarness$set_i_to_array$raw(s1)) === JSON.stringify([5, 10]), `§4 insert dedup mismatch`);
        const s2 = intMod._fn$App_DSetHarness$set_i_remove$raw(s1, 10);
        check(JSON.stringify(intMod._fn$App_DSetHarness$set_i_to_array$raw(s2)) === JSON.stringify([5]), `§4 remove mismatch`);
        const s3 = intMod._fn$App_DSetHarness$set_i_remove$raw(s2, 5);
        check(intMod._fn$App_DSetHarness$set_i_is_empty$raw(s3) === true, `§4 remove last -> is_empty`);

        // Async callback rejected on Map.fold & Set.map
        const negColProj = join(rootTmp, "col_async_neg");
        stageStdCollections(negColProj, ["Option", "Map", "Set"]);
        writeProjFile(
          negColProj,
          "src/App/BadColAsync.tt",
          `module App.BadColAsync
level L1
realm server
import Std.Core.Map
import Std.Core.Set
fn step_a(acc: Int, k: Int, v: Int) -> Int uses { Async } = acc + k + v
fn f_a(x: Int) -> Int uses { Async } = x + 1
pub fn bad_map(m: Map.Map(Int, Int)) -> Int uses { Async } = Map.fold(m, init: 0, step: step_a)
pub fn bad_set(s: Set.Set(Int)) -> Set.Set(Int) uses { Async } = Set.map(s, f: f_a)
`,
        );
        const negColR = runTautc(["check", "--json", negColProj]);
        check(
          negColR.status !== 0 && negColR.stdout.includes("AsyncCallbackForbiddenInSyncRow"),
          `§4 Map.fold / Set.map must reject Async callbacks: ${negColR.stdout}`,
        );
      }

      console.log(`  [§4] Core.Set (all 16 fns, 250 algebraic law trials Int/Text, sync cap/fallible HOFs, JS/interp parity, ${runtimeLabel}): OK`);
    }

    // =========================================================================
    // §5. Native C99 ASan/UBSan Stress Test: >= 100,000-entry Core.Map build & drop!
    // =========================================================================
    {
      const cProj = join(rootTmp, "c99_stress_proj");
      stageStdCollections(cProj, ["Option", "Map", "Set"]);
      writeProjFile(
        cProj,
        "src/App/C99Stress.tt",
        `module App.C99Stress
level L1
realm shared

import Std.Core.Option
import Std.Core.Map
import Std.Core.Set

fn txt(_ s: Text) -> Text = s

fn build_sorted_int(i: Int, n: Int, acc: Map.Map(Int, Int)) -> Map.Map(Int, Int) =
  if i >= n { acc }
  else { build_sorted_int(i: i + 1, n: n, acc: Map.insert(acc, key: i, value: i * 3 + 1)) }

fn build_reverse_int(i: Int, acc: Map.Map(Int, Int)) -> Map.Map(Int, Int) =
  if i < 0 { acc }
  else { build_reverse_int(i: i - 1, acc: Map.insert(acc, key: i, value: i * 2)) }

fn remove_evens(i: Int, n: Int, acc: Map.Map(Int, Int)) -> Map.Map(Int, Int) =
  if i >= n { acc }
  else { remove_evens(i: i + 2, n: n, acc: Map.remove(acc, key: i)) }

fn build_random_text(i: Int, n: Int, acc: Map.Map(Int, Text)) -> Map.Map(Int, Text) =
  if i >= n { acc }
  else {
    -- Bijective permutation mod n when gcd(step, n) == 1 (100003 is prime, or use 37337 coprime to 100000)
    let k = (i * 37337 + 19) % n
    let v = if i % 2 == 0 { txt("even_payload") } else { txt("odd_payload") }
    build_random_text(i: i + 1, n: n, acc: Map.insert(acc, key: k, value: v))
  }

fn build_set_range(i: Int, stop: Int, acc: Set.Set(Int)) -> Set.Set(Int) =
  if i >= stop { acc }
  else { build_set_range(i: i + 1, stop: stop, acc: Set.insert(acc, value: i)) }

pub export fn stress_100k_sorted(n: Int) -> (Int, Int, Int, Int) = {
  let m = build_sorted_int(i: 0, n: n, acc: Map.empty())
  let mid_val = Option.with_default(Map.get(m, key: n / 2), default: -1)
  let max_k = match Map.max_entry(m) {
    Option.Option.None => -1,
    Option.Option.Some(p) => p.0,
  }
  (Map.size(m), Map.height(m), mid_val, max_k)
}

pub export fn stress_100k_reverse_and_delete(n: Int) -> (Int, Int, Bool, Bool) = {
  let m0 = build_reverse_int(i: n - 1, acc: Map.empty())
  let m1 = remove_evens(i: 0, n: n, acc: m0)
  (Map.size(m1), Map.height(m1), Map.contains(m1, key: 0), Map.contains(m1, key: 1))
}

pub export fn stress_100k_random_text(n: Int) -> (Int, Int, Option.Option(Text)) = {
  let m = build_random_text(i: 0, n: n, acc: Map.empty())
  (Map.size(m), Map.height(m), Map.get(m, key: 19))
}

pub export fn stress_20k_set_algebra(n: Int) -> (Int, Int, Int, Bool) = {
  let a = build_set_range(i: 0, stop: n, acc: Set.empty())
  let b = build_set_range(i: n / 2, stop: n + n / 2, acc: Set.empty())
  let u = Set.union(a, other: b)
  let inter = Set.intersection(a, other: b)
  let diff = Set.difference(a, other: b)
  (Set.size(u), Set.size(inter), Set.size(diff), Set.is_subset(inter, of: a) && Set.is_subset(diff, of: a))
}

pub export fn c99_text_map_and_set_demo() -> (Int, Array((Text, Int)), Array(Int)) = {
  let m = Map.from_entries([(txt("delta"), 4), (txt("alpha"), 1), (txt("gamma"), 3), (txt("beta"), 2), (txt("alpha"), 10)])
  let s = Set.from_array([9, 3, 7, 3, 1, 5])
  (Map.size(m), Map.entries(m), Set.to_array(s))
}
`,
      );

      const cOut = join(rootTmp, "c99_stress_out");
      const bC = runTautc(["build", "--native", "--no-cache", cProj, "--out", cOut, "--json"]);
      check(bC.status === 0, `§5 C99 build --native failed:\n${bC.stdout}\n${bC.stderr}`);
      const bins = compileC99(cOut, "c99_stress");

      // 1. 100,000 sorted Map(Int, Int) under ASan/UBSan + O2
      const rSortSan = runNativeJson(bins.san, "App.C99Stress.stress_100k_sorted", "[100000]");
      check(
        rSortSan.exit === 0 && rSortSan.out?.ok === true,
        `§5 100k sorted ASan/UBSan failed: exit=${rSortSan.exit} sig=${rSortSan.signal} out=${rSortSan.rawOut} err=${rSortSan.stderr}`,
      );
      const vSort = rSortSan.out!.value as [number, number, number, number];
      check(vSort[0] === 100000 && vSort[1] <= 30 && vSort[2] === 150001 && vSort[3] === 99999, `§5 100k sorted bad result: ${JSON.stringify(vSort)}`);
      assertNoLeak(rSortSan, "§5 100k sorted Map(Int,Int)");

      const rSortO2 = runNativeJson(bins.w2, "App.C99Stress.stress_100k_sorted", "[100000]");
      check(rSortO2.exit === 0 && JSON.stringify(rSortO2.out?.value) === JSON.stringify(vSort), `§5 100k sorted -O2 mismatch`);

      // 2. 100,000 reverse-sorted build + 50,000 removals under ASan/UBSan
      const rRevSan = runNativeJson(bins.san, "App.C99Stress.stress_100k_reverse_and_delete", "[100000]");
      check(rRevSan.exit === 0 && rRevSan.out?.ok === true, `§5 100k reverse+del ASan/UBSan failed: ${rRevSan.rawOut} ${rRevSan.stderr}`);
      const vRev = rRevSan.out!.value as [number, number, boolean, boolean];
      check(vRev[0] === 50000 && vRev[1] <= 30 && vRev[2] === false && vRev[3] === true, `§5 100k reverse+del bad result: ${JSON.stringify(vRev)}`);
      assertNoLeak(rRevSan, "§5 100k reverse+delete Map(Int,Int)");

      // 3. 100,000 pseudo-random Map(Int, Text) (heap TautStr* values inside recursive RC nodes!) under ASan/UBSan
      const rTxtSan = runNativeJson(bins.san, "App.C99Stress.stress_100k_random_text", "[100000]");
      check(rTxtSan.exit === 0 && rTxtSan.out?.ok === true, `§5 100k random Map(Int,Text) ASan/UBSan failed: ${rTxtSan.rawOut} ${rTxtSan.stderr}`);
      const vTxt = rTxtSan.out!.value as [number, number, unknown];
      check(vTxt[0] === 100000 && vTxt[1] <= 30 && JSON.stringify(normVal(vTxt[2])) === JSON.stringify({ tag: "Some", values: ["even_payload"] }), `§5 100k random Text bad result: ${JSON.stringify(vTxt)}`);
      assertNoLeak(rTxtSan, "§5 100k random Map(Int,Text)");

      // 4. 20,000-entry Set(Int) algebra under ASan/UBSan
      const rSetSan = runNativeJson(bins.san, "App.C99Stress.stress_20k_set_algebra", "[20000]");
      check(rSetSan.exit === 0 && JSON.stringify(rSetSan.out?.value) === JSON.stringify([30000, 10000, 10000, true]), `§5 20k Set algebra failed: ${rSetSan.rawOut}`);
      assertNoLeak(rSetSan, "§5 20k Set(Int) algebra");

      // 5. Map(Text, Int) from_entries + Set(Int) from_array/to_array C99 == interp parity under ASan/UBSan
      const rTextDemo = runNativeJson(bins.san, "App.C99Stress.c99_text_map_and_set_demo", "[]");
      const iTextDemo = runInterp(cProj, "App.C99Stress.c99_text_map_and_set_demo");
      check(
        rTextDemo.exit === 0 && JSON.stringify(normVal(rTextDemo.out?.value)) === JSON.stringify(normVal(iTextDemo)),
        `§5 c99_text_map_and_set_demo C99!=interp: ${rTextDemo.rawOut} vs ${JSON.stringify(iTextDemo)}`,
      );
      check(
        JSON.stringify(rTextDemo.out?.value) === JSON.stringify([4, [["alpha", 10], ["beta", 2], ["delta", 4], ["gamma", 3]], [1, 3, 5, 7, 9]]),
        `§5 c99_text_map_and_set_demo unexpected: ${rTextDemo.rawOut}`,
      );
      assertNoLeak(rTextDemo, "§5 c99_text_map_and_set_demo");

      console.log(
        `  [§5] C99 ASan/UBSan 100k Map(Int,Int) sorted (h=${vSort[1]}, allocs=${rSortSan.rc!.allocs}), 100k rev+50k del (h=${vRev[1]}), 100k Map(Int,Text) (h=${vTxt[1]}), 20k Set algebra — 0 leaks, 0 stack overflow (${runtimeLabel}): OK`,
      );
    }

    console.log(`\nALL PASS (${runtimeLabel}): ${checks} checks passed!`);
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }
}

await main();
