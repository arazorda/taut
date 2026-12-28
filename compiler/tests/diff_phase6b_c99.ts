/**
 * Taut Phase 6B-c99 — Differential Equivalence, Generic Monomorphization,
 * Recursive Perceus RC & Iterative Drop Stress Suite (`diff_phase6b_c99.ts`)
 *
 * Tests (on BOTH Bun and Node, compiling emitted C99 with both
 * `cc -std=c99 -Wall -Wextra -Werror -O2` and
 * `cc -std=c99 -Wall -Wextra -Werror -O1 -g -fsanitize=address,undefined -DTAUT_RC_STATS`):
 *   §1 Generic structs (`Pair(Int, Text)`, `Box(Array(Int))`, nested generics, generic struct invariant)
 *   §2 Generic ADTs (`Opt(Int)`, `Opt(Opt(Int))`, `Either(Int, Text)`) + generic pure fns + JSON round-trip
 *   §3 Recursive ADTs (`List(Int)`, `List(Text)`) — sum, map, length, reverse, structural `==`, shared tails
 *   §4 Balanced `Tree(k, v)` (`where k: Ord`) monomorphized at BOTH `(Int, Text)` and `(Text, Int)`
 *   §5 Deep drop stress tests:
 *        - >= 250,000-element right-leaning `List(Int)` (build, sum, iterative `==`, iterative drop, 0 stack overflow, 0 leaks)
 *        - >= 100,000-element `List(Text)` (heap strings inside recursive RC nodes, 0 leaks)
 *        - >= 50,000-node deep zig-zag `Tree(Int, Int)` (exercises multi-child worklist heap spill beyond `_sbuf[64]`, 0 stack overflow, 0 leaks)
 *   §6 `Array.set` parity (Int, Text, generic struct, recursive ADT, shared COW vs unique reuse, OOB trap)
 *   §7 Mutually recursive ADTs (`Even`/`Odd`), recursive struct w/ invariant, deep `List(Pos)` domain check (> 16 nodes)
 *   §8 Preserved `UnsupportedTargetFeature` refusals (`Async`, `Secret`, `BigInt`, `DecimalBig`, `view`, `foreign`, `remote`, `machine`)
 *
 * Usage:
 *   bun run compiler/tests/diff_phase6b_c99.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase6b_c99.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");

function parseArg(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  return null;
}

const BIN = parseArg("--bin") ?? process.env.TAUTC_BIN ?? "";
if (!BIN || !existsSync(BIN)) {
  console.error("Usage: diff_phase6b_c99.ts --bin <path-to-tautc>");
  process.exit(2);
}

const runtimeLabel = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "bun" : "node";
let checks = 0;
function check(cond: unknown, msg: string): void {
  checks++;
  if (!cond) throw new Error(`ASSERT FAIL [${checks}]: ${msg}`);
}

const tempDirs: string[] = [];
function makeTmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

function writeProjFile(root: string, rel: string, content: string): string {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
  return full;
}

function runBin(bin: string, args: string[], input?: string) {
  return spawnSync(bin, args, {
    encoding: "utf8",
    input,
    maxBuffer: 32 * 1024 * 1024,
  });
}

function parseRcStats(stderr: string): { allocs: number; frees: number; reuses: number } | null {
  const m = /TAUT_RC_STATS\s+allocs=(\d+)\s+frees=(\d+)\s+reuses=(\d+)/.exec(stderr);
  if (!m) return null;
  return { allocs: Number(m[1]), frees: Number(m[2]), reuses: Number(m[3]) };
}

function compileSan(outDir: string, name: string): { w2: string; san: string } {
  const cPath = join(outDir, "taut_module.c");
  const w2 = join(outDir, `${name}_w2`);
  const san = join(outDir, `${name}_san`);
  const rW2 = spawnSync("cc", ["-std=c99", "-Wall", "-Wextra", "-Werror", "-O2", "-o", w2, cPath], { encoding: "utf8" });
  check(rW2.status === 0, `${name}: cc -std=c99 -Wall -Wextra -Werror -O2 failed:\n${rW2.stderr}`);
  const rSan = spawnSync(
    "cc",
    ["-std=c99", "-Wall", "-Wextra", "-Werror", "-O1", "-g", "-fsanitize=address,undefined", "-DTAUT_RC_STATS", "-o", san, cPath],
    { encoding: "utf8" },
  );
  check(rSan.status === 0, `${name}: cc ASan/UBSan failed:\n${rSan.stderr}`);
  return { w2, san };
}

function runNativeJson(exe: string, fnName: string, jsonArgs: string) {
  const r = runBin(exe, [fnName, jsonArgs]);
  let parsed: any = null;
  const trimmed = r.stdout.trim();
  if (trimmed.length > 0) {
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      // leave null for defect checks
    }
  } else if (r.stderr.trim().startsWith("{")) {
    try {
      parsed = JSON.parse(r.stderr.trim().split("\n")[0]);
    } catch {
      // ignore
    }
  }
  const rc = parseRcStats(r.stderr);
  return { exit: r.status ?? -1, signal: r.signal, out: parsed, rawOut: trimmed, stderr: r.stderr, rc };
}

function assertNoLeak(res: ReturnType<typeof runNativeJson>, label: string): void {
  check(res.signal === null, `${label}: crashed with signal=${res.signal}\nstderr=${res.stderr}`);
  check(res.rc !== null, `${label}: missing TAUT_RC_STATS in stderr:\n${res.stderr}`);
  check(
    res.rc!.allocs === res.rc!.frees,
    `${label}: Perceus RC leak allocs=${res.rc!.allocs} != frees=${res.rc!.frees}\nstderr=${res.stderr}`,
  );
}

function unwrapJs(r: any, label: string): any {
  if (r && typeof r === "object" && "ok" in r) {
    check(r.ok === true, `${label}: JS facade returned not ok: ${JSON.stringify(r)}`);
    return r.value;
  }
  return r;
}
/** Normalize ADT/struct output across C99 JSON, JS facade (`{tag,value}` vs `{tag,values:[v]}`), and `tautc run`. */
function normVal(v: any): any {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(normVal);
  const out: Record<string, any> = {};
  const keys = Object.keys(v).sort();
  if (keys.length === 2 && keys[0] === "tag" && keys[1] === "value") {
    return { tag: v.tag, values: [normVal(v.value)] };
  }
  for (const k of keys) {
    out[k] = normVal(v[k]);
  }
  return out;
}

function toTagged(v: any, hint?: { kind: "Struct"; def: string } | { kind: "Variant"; owner: string }): any {
  if (typeof v === "number") return { k: "Int", v: String(v) };
  if (typeof v === "boolean") return { k: "Bool", v };
  if (typeof v === "string") return { k: "Text", v };
  if (Array.isArray(v)) return { k: "Array", v: v.map((e) => toTagged(e)) };
  if (v && typeof v === "object") {
    if ("tag" in v) {
      const owner = hint?.kind === "Variant" ? hint.owner : "";
      const keys = Object.keys(v).filter((k) => k !== "tag");
      if (keys.length === 0) return { k: "Variant", owner, tag: v.tag, payload: null };
      if (keys.length === 1 && keys[0] === "values") {
        const arr = v.values as any[];
        return { k: "Variant", owner, tag: v.tag, payload: arr.length === 1 ? toTagged(arr[0], hint) : arr.map((e) => toTagged(e, hint)) };
      }
      if (keys.length === 1 && keys[0] === "value") {
        return { k: "Variant", owner, tag: v.tag, payload: toTagged(v.value, hint) };
      }
      return {
        k: "Variant",
        owner,
        tag: v.tag,
        payload: { k: "Record", v: keys.map((k) => [k, toTagged(v[k], k === "tail" ? hint : undefined)]) },
      };
    }
    const def = hint?.kind === "Struct" ? hint.def : "";
    return { k: "Struct", def, v: Object.entries(v).map(([k, val]) => [k, toTagged(val)]) };
  }
  throw new Error(`toTagged unsupported: ${JSON.stringify(v)}`);
}

function fromTagged(t: any): any {
  if (!t || typeof t !== "object") return t;
  if (t.k === "Int") return Number(t.v);
  if (t.k === "Bool" || t.k === "Text") return t.v;
  if (t.k === "Array" || t.k === "Tuple") return (t.v as any[]).map(fromTagged);
  if (t.k === "Struct" || t.k === "Record") {
    const o: Record<string, any> = {};
    for (const [k, val] of t.v as [string, any][]) o[k] = fromTagged(val);
    return o;
  }
  if (t.k === "Variant") {
    if (t.payload === null || t.payload === undefined) return { tag: t.tag };
    if (Array.isArray(t.payload)) return { tag: t.tag, values: t.payload.map(fromTagged) };
    if (t.payload.k === "Record") {
      const o: Record<string, any> = { tag: t.tag };
      for (const [k, val] of t.payload.v as [string, any][]) o[k] = fromTagged(val);
      return o;
    }
    return { tag: t.tag, values: [fromTagged(t.payload)] };
  }
  return t;
}

function runInterpJson(projDir: string, qfn: string, taggedArgs: any[]): any {
  const r = runBin(BIN, ["run", projDir, "--fn", qfn, "--args", JSON.stringify(taggedArgs), "--json"]);
  check(r.status === 0, `tautc run ${qfn} failed: ${r.stdout}\n${r.stderr}`);
  const parsed = JSON.parse(r.stdout.trim());
  check(parsed.status === "ok", `tautc run ${qfn} returned not ok: ${r.stdout}`);
  return fromTagged(parsed.value);
}

async function importJsMod(projDir: string, jsOut: string, relMjs: string): Promise<any> {
  const b = runBin(BIN, ["build", "--js", "--no-cache", projDir, "--out", jsOut, "--json"]);
  check(b.status === 0, `tautc build --js failed:\n${b.stdout}\n${b.stderr}`);
  return await import(pathToFileURL(join(jsOut, relMjs)).href + `?t=${Date.now()}`);
}

async function runSuite(): Promise<void> {
  try {
    const tmp = makeTmp("taut_diff6b_c99_");

    // =========================================================================
    // §1. Generic Structs + Generic Struct Invariants + Nested Generics
    // =========================================================================
    {
      const dir = join(tmp, "gen_structs");
      writeProjFile(
        dir,
        "src/GenStructs.tt",
        `module GenStructs
level L1
realm shared
import Core.Array

pub struct Pair(a, b) { first: a, second: b }
pub struct Box(t) { value: t }
pub struct NonEmptyBox(t) { label: Text, items: Array(t) }
  invariant Array.len(self.items) > 0

fn swap(p: Pair(a, b)) -> Pair(b, a) = Pair { first: p.second, second: p.first }
fn unbox(b: Box(t)) -> t = b.value

pub export fn swap_it(p: Pair(Int, Text)) -> Pair(Text, Int) = swap(p: p)
pub export fn box_arr_sum(b: Box(Array(Int))) -> Int =
  Array.fold(unbox(b: b), init: 0, step: fn(acc, x) => acc + x)
pub export fn nested_make(n: Int, s: Text) -> Pair(Box(Array(Int)), Pair(Text, Int)) =
  Pair {
    first: Box { value: [n, n + 1, n + 2] },
    second: Pair { first: s ++ "!", second: n * 10 },
  }
pub export fn pair_eq(a: Pair(Int, Text), b: Pair(Int, Text)) -> Bool = a == b
pub export fn pair_spread(p: Pair(Int, Text), s: Text) -> Pair(Int, Text) = Pair { ..p, second: s }
pub export fn check_nonempty_int(b: NonEmptyBox(Int)) -> Int = Array.len(b.items)
pub export fn check_nonempty_text(b: NonEmptyBox(Text)) -> Int = Array.len(b.items)
`,
      );
      const outC = join(tmp, "gen_structs_c");
      const bC = runBin(BIN, ["build", "--native", "--no-cache", dir, "--out", outC, "--json"]);
      check(bC.status === 0, `§1 build --native failed:\n${bC.stdout}\n${bC.stderr}`);
      const bins = compileSan(outC, "gen_structs");
      const jsMod = await importJsMod(dir, join(tmp, "gen_structs_js"), "GenStructs.mjs");

      // Differential checks vs JS & taut_interp
      const r1 = runNativeJson(bins.san, "GenStructs.swap_it", '[{"first":42,"second":"hello"}]');
      check(r1.exit === 0 && r1.out?.ok === true, `§1 swap_it failed: ${r1.rawOut} ${r1.stderr}`);
      assertNoLeak(r1, "§1 swap_it");
      const j1 = unwrapJs(jsMod.swap_it({ first: 42, second: "hello" }), "§1 swap_it JS");
      const i1 = runInterpJson(dir, "GenStructs.swap_it", [toTagged({ first: 42, second: "hello" }, { kind: "Struct", def: "GenStructs.Pair" })]);
      check(JSON.stringify(normVal(r1.out.value)) === JSON.stringify(normVal(j1)), `§1 swap_it C99!=JS: c99=${JSON.stringify(r1.out.value)} js=${JSON.stringify(j1)}`);
      check(JSON.stringify(normVal(r1.out.value)) === JSON.stringify(normVal(i1)), `§1 swap_it C99!=interp: c99=${JSON.stringify(r1.out.value)} interp=${JSON.stringify(i1)}`);

      const r2 = runNativeJson(bins.san, "GenStructs.box_arr_sum", '[{"value":[10,20,30,40]}]');
      check(r2.exit === 0 && r2.out?.value === 100, `§1 box_arr_sum expected 100: ${r2.rawOut}`);
      assertNoLeak(r2, "§1 box_arr_sum");
      check(unwrapJs(jsMod.box_arr_sum({ value: [10, 20, 30, 40] }), "§1 box_arr_sum JS") === 100, "§1 box_arr_sum JS");
      check(runInterpJson(dir, "GenStructs.box_arr_sum", [toTagged({ value: [10, 20, 30, 40] }, { kind: "Struct", def: "GenStructs.Box" })]) === 100, "§1 box_arr_sum interp");

      const r3 = runNativeJson(bins.san, "GenStructs.nested_make", '[5,"taut"]');
      check(r3.exit === 0 && r3.out?.ok === true, `§1 nested_make failed: ${r3.rawOut}`);
      assertNoLeak(r3, "§1 nested_make");
      const j3 = unwrapJs(jsMod.nested_make(5, "taut"), "§1 nested_make JS");
      const i3 = runInterpJson(dir, "GenStructs.nested_make", [toTagged(5), toTagged("taut")]);
      check(JSON.stringify(normVal(r3.out.value)) === JSON.stringify(normVal(j3)), `§1 nested_make C99!=JS`);
      check(JSON.stringify(normVal(r3.out.value)) === JSON.stringify(normVal(i3)), `§1 nested_make C99!=interp`);

      const r4a = runNativeJson(bins.san, "GenStructs.pair_eq", '[{"first":7,"second":"a"},{"first":7,"second":"a"}]');
      const r4b = runNativeJson(bins.san, "GenStructs.pair_eq", '[{"first":7,"second":"a"},{"first":7,"second":"b"}]');
      check(r4a.out?.value === true && r4b.out?.value === false, `§1 pair_eq mismatch`);
      assertNoLeak(r4a, "§1 pair_eq true");
      assertNoLeak(r4b, "§1 pair_eq false");

      const r5 = runNativeJson(bins.san, "GenStructs.pair_spread", '[{"first":3,"second":"old"},"new"]');
      check(r5.exit === 0 && r5.out?.value?.first === 3 && r5.out?.value?.second === "new", `§1 pair_spread mismatch: ${r5.rawOut}`);
      assertNoLeak(r5, "§1 pair_spread");

      // Generic struct invariants on TWO distinct instantiations: NonEmptyBox(Int) & NonEmptyBox(Text)!
      const r6ok = runNativeJson(bins.san, "GenStructs.check_nonempty_int", '[{"label":"nums","items":[1,2]}]');
      check(r6ok.exit === 0 && r6ok.out?.value === 2, `§1 check_nonempty_int ok failed: ${r6ok.rawOut}`);
      assertNoLeak(r6ok, "§1 check_nonempty_int ok");
      const r6bad = runNativeJson(bins.w2, "GenStructs.check_nonempty_int", '[{"label":"nums","items":[]}]');
      check(r6bad.exit !== 0 && r6bad.stderr.includes("StructInvariant"), `§1 check_nonempty_int empty must trap StructInvariant: ${r6bad.stderr}`);

      const r7ok = runNativeJson(bins.san, "GenStructs.check_nonempty_text", '[{"label":"strs","items":["a","b","c"]}]');
      check(r7ok.exit === 0 && r7ok.out?.value === 3, `§1 check_nonempty_text ok failed: ${r7ok.rawOut}`);
      assertNoLeak(r7ok, "§1 check_nonempty_text ok");
      const r7bad = runNativeJson(bins.w2, "GenStructs.check_nonempty_text", '[{"label":"strs","items":[]}]');
      check(r7bad.exit !== 0 && r7bad.stderr.includes("StructInvariant"), `§1 check_nonempty_text empty must trap StructInvariant: ${r7bad.stderr}`);

      console.log(`  [§1] Generic structs, nested generics, invariants, spread, ==, JS/interp parity (${runtimeLabel}): OK`);
    }

    // =========================================================================
    // §2. Generic ADTs (`Opt(Int)`, `Opt(Opt(Int))`, `Either(Int, Text)`)
    // =========================================================================
    {
      const dir = join(tmp, "gen_adts");
      writeProjFile(
        dir,
        "src/GenAdts.tt",
        `module GenAdts
level L1
realm shared

pub type Opt(a) = | None | Some(a)
pub type Either(l, r) = | Left(l) | Right(r)

fn opt_unwrap_or(o: Opt(a), fallback: a) -> a = match o {
  None => fallback,
  Some(x) => x,
}

fn either_flip(e: Either(l, r)) -> Either(r, l) = match e {
  Left(x) => Either.Right(x),
  Right(y) => Either.Left(y),
}

pub export fn opt_int_or(o: Opt(Int), d: Int) -> Int = opt_unwrap_or(o: o, fallback: d)
pub export fn opt_text_or(o: Opt(Text), d: Text) -> Text = opt_unwrap_or(o: o, fallback: d)
pub export fn nested_opt_read(x: Opt(Opt(Int))) -> Int = match x {
  None => -1,
  Some(None) => 0,
  Some(Some(n)) => n,
}
pub export fn nested_opt_make(mode: Int, n: Int) -> Opt(Opt(Int)) =
  if mode == 0 { Opt.None }
  else if mode == 1 { Opt.Some(Opt.None) }
  else { Opt.Some(Opt.Some(n)) }
pub export fn flip_it(e: Either(Int, Text)) -> Either(Text, Int) = either_flip(e: e)
pub export fn opt_eq(a: Opt(Opt(Text)), b: Opt(Opt(Text))) -> Bool = a == b
`,
      );
      const outC = join(tmp, "gen_adts_c");
      const bC = runBin(BIN, ["build", "--native", "--no-cache", dir, "--out", outC, "--json"]);
      check(bC.status === 0, `§2 build --native failed:\n${bC.stdout}\n${bC.stderr}`);
      const bins = compileSan(outC, "gen_adts");
      const jsMod = await importJsMod(dir, join(tmp, "gen_adts_js"), "GenAdts.mjs");

      // Both {"tag":"Some","values":[42]} AND {"value":42,"tag":"Some"} (key-order independent!)
      const o1 = runNativeJson(bins.san, "GenAdts.opt_int_or", '[{"tag":"Some","values":[42]},9]');
      const o2 = runNativeJson(bins.san, "GenAdts.opt_int_or", '[{"value":42,"tag":"Some"},9]');
      const o3 = runNativeJson(bins.san, "GenAdts.opt_int_or", '[{"tag":"None"},9]');
      check(o1.out?.value === 42 && o2.out?.value === 42 && o3.out?.value === 9, `§2 opt_int_or mismatch`);
      assertNoLeak(o1, "§2 opt_int_or some");
      assertNoLeak(o2, "§2 opt_int_or key-order");
      assertNoLeak(o3, "§2 opt_int_or none");

      const ot1 = runNativeJson(bins.san, "GenAdts.opt_text_or", '[{"tag":"Some","values":["hi"]},"def"]');
      const ot2 = runNativeJson(bins.san, "GenAdts.opt_text_or", '[{"tag":"None"},"def"]');
      check(ot1.out?.value === "hi" && ot2.out?.value === "def", `§2 opt_text_or mismatch`);
      assertNoLeak(ot1, "§2 opt_text_or some");
      assertNoLeak(ot2, "§2 opt_text_or none");

      for (const [mode, n, want] of [[0, 7, -1], [1, 7, 0], [2, 99, 99]] as const) {
        const mk = runNativeJson(bins.san, "GenAdts.nested_opt_make", `[${mode},${n}]`);
        assertNoLeak(mk, `§2 nested_opt_make(${mode})`);
        const jMk = unwrapJs(jsMod.nested_opt_make(mode, n), `§2 nested_opt_make(${mode}) JS`);
        check(JSON.stringify(normVal(mk.out.value)) === JSON.stringify(normVal(jMk)), `§2 nested_opt_make(${mode}) C99!=JS`);
        const rd = runNativeJson(bins.san, "GenAdts.nested_opt_read", `[${JSON.stringify(mk.out.value)}]`);
        check(rd.out?.value === want, `§2 nested_opt_read(${mode}) expected ${want}: ${rd.rawOut}`);
        assertNoLeak(rd, `§2 nested_opt_read(${mode})`);
      }

      const fl1 = runNativeJson(bins.san, "GenAdts.flip_it", '[{"tag":"Left","values":[7]}]');
      const fl2 = runNativeJson(bins.san, "GenAdts.flip_it", '[{"tag":"Right","values":["ok"]}]');
      check(JSON.stringify(normVal(fl1.out.value)) === JSON.stringify(normVal(unwrapJs(jsMod.flip_it({ tag: "Left", value: 7 }), "§2 flip_it Left JS"))), `§2 flip_it Left C99!=JS`);
      check(JSON.stringify(normVal(fl2.out.value)) === JSON.stringify(normVal(unwrapJs(jsMod.flip_it({ tag: "Right", value: "ok" }), "§2 flip_it Right JS"))), `§2 flip_it Right C99!=JS`);
      assertNoLeak(fl1, "§2 flip_it Left");
      assertNoLeak(fl2, "§2 flip_it Right");

      const oeq1 = runNativeJson(bins.san, "GenAdts.opt_eq", '[{"tag":"Some","values":[{"tag":"Some","values":["x"]}]},{"tag":"Some","values":[{"tag":"Some","values":["x"]}]}]');
      const oeq2 = runNativeJson(bins.san, "GenAdts.opt_eq", '[{"tag":"Some","values":[{"tag":"Some","values":["x"]}]},{"tag":"Some","values":[{"tag":"None"}]}]');
      check(oeq1.out?.value === true && oeq2.out?.value === false, `§2 opt_eq mismatch`);
      assertNoLeak(oeq1, "§2 opt_eq true");
      assertNoLeak(oeq2, "§2 opt_eq false");

      console.log(`  [§2] Generic ADTs (Opt, Opt(Opt), Either), generic fns, JSON round-trip, == (${runtimeLabel}): OK`);
    }

    // =========================================================================
    // §3. Recursive ADTs (`List(Int)` & `List(Text)`) — sum, map, length, reverse, ==
    // =========================================================================
    {
      const dir = join(tmp, "rec_list");
      writeProjFile(
        dir,
        "src/RecList.tt",
        `module RecList
level L1
realm shared

pub type List(a) =
  | Nil
  | Cons { head: a, tail: List(a) }

fn len_acc(xs: List(a), acc: Int) -> Int = match xs {
  Nil => acc,
  Cons { head: _, tail } => len_acc(xs: tail, acc: acc + 1),
}

fn rev_acc(xs: List(a), acc: List(a)) -> List(a) = match xs {
  Nil => acc,
  Cons { head, tail } => rev_acc(xs: tail, acc: List.Cons { head: head, tail: acc }),
}

fn sum_acc(xs: List(Int), acc: Int) -> Int = match xs {
  Nil => acc,
  Cons { head, tail } => sum_acc(xs: tail, acc: acc + head),
}

fn map_add_acc(xs: List(Int), k: Int, acc: List(Int)) -> List(Int) = match xs {
  Nil => rev_acc(xs: acc, acc: List.Nil),
  Cons { head, tail } => map_add_acc(xs: tail, k: k, acc: List.Cons { head: head + k, tail: acc }),
}

fn build_int_acc(n: Int, acc: List(Int)) -> List(Int) =
  if n <= 0 { acc } else { build_int_acc(n: n - 1, acc: List.Cons { head: n, tail: acc }) }

fn build_text_acc(n: Int, s: Text, acc: List(Text)) -> List(Text) =
  if n <= 0 { acc } else { build_text_acc(n: n - 1, s: s, acc: List.Cons { head: s ++ "!", tail: acc }) }

pub export fn list_len_int(xs: List(Int)) -> Int = len_acc(xs: xs, acc: 0)
pub export fn list_len_text(xs: List(Text)) -> Int = len_acc(xs: xs, acc: 0)
pub export fn list_sum(xs: List(Int)) -> Int = sum_acc(xs: xs, acc: 0)
pub export fn list_map_add(xs: List(Int), k: Int) -> List(Int) = map_add_acc(xs: xs, k: k, acc: List.Nil)
pub export fn list_eq_int(a: List(Int), b: List(Int)) -> Bool = a == b
pub export fn list_eq_text(a: List(Text), b: List(Text)) -> Bool = a == b
pub export fn build_and_sum(n: Int) -> Int = {
  let xs = build_int_acc(n: n, acc: List.Nil)
  let ys = build_int_acc(n: n, acc: List.Nil)
  let same = xs == ys
  let total = sum_acc(xs: xs, acc: 0)
  if same { total } else { -1 }
}
pub export fn build_text_and_len(n: Int, s: Text) -> Int = {
  let xs = build_text_acc(n: n, s: s, acc: List.Nil)
  len_acc(xs: xs, acc: 0)
}
pub export fn shared_tail_sum(n: Int) -> Int = {
  let tail = build_int_acc(n: n, acc: List.Nil)
  let a = List.Cons { head: 100, tail: tail }
  let b = List.Cons { head: 200, tail: tail }
  sum_acc(xs: a, acc: 0) + sum_acc(xs: b, acc: 0)
}
`,
      );
      const outC = join(tmp, "rec_list_c");
      const bC = runBin(BIN, ["build", "--native", "--no-cache", dir, "--out", outC, "--json"]);
      check(bC.status === 0, `§3 build --native failed:\n${bC.stdout}\n${bC.stderr}`);
      const bins = compileSan(outC, "rec_list");
      const jsMod = await importJsMod(dir, join(tmp, "rec_list_js"), "RecList.mjs");

      const list123 = '{"tag":"Cons","head":1,"tail":{"tag":"Cons","head":2,"tail":{"tag":"Cons","head":3,"tail":{"tag":"Nil"}}}}';
      const listStr = '{"tag":"Cons","head":"a","tail":{"tag":"Cons","head":"bc","tail":{"tag":"Nil"}}}';

      const rLen = runNativeJson(bins.san, "RecList.list_len_int", `[${list123}]`);
      const rLenT = runNativeJson(bins.san, "RecList.list_len_text", `[${listStr}]`);
      const rSum = runNativeJson(bins.san, "RecList.list_sum", `[${list123}]`);
      const rMap = runNativeJson(bins.san, "RecList.list_map_add", `[${list123},10]`);
      check(rLen.out?.value === 3 && rLenT.out?.value === 2 && rSum.out?.value === 6, `§3 list ops mismatch`);
      assertNoLeak(rLen, "§3 list_len_int");
      assertNoLeak(rLenT, "§3 list_len_text");
      assertNoLeak(rSum, "§3 list_sum");
      assertNoLeak(rMap, "§3 list_map_add");

      // Differential parity vs JS and interp!
      const jsList123 = JSON.parse(list123);
      check(JSON.stringify(normVal(rMap.out.value)) === JSON.stringify(normVal(unwrapJs(jsMod.list_map_add(jsList123, 10), "§3 list_map_add JS"))), `§3 list_map_add C99!=JS`);
      check(JSON.stringify(normVal(rMap.out.value)) === JSON.stringify(normVal(runInterpJson(dir, "RecList.list_map_add", [toTagged(jsList123, { kind: "Variant", owner: "RecList.List" }), toTagged(10)]))), `§3 list_map_add C99!=interp`);

      const rEq1 = runNativeJson(bins.san, "RecList.list_eq_int", `[${list123},${list123}]`);
      const rEq2 = runNativeJson(bins.san, "RecList.list_eq_int", `[${list123},{"tag":"Nil"}]`);
      const rEqT = runNativeJson(bins.san, "RecList.list_eq_text", `[${listStr},${listStr}]`);
      check(rEq1.out?.value === true && rEq2.out?.value === false && rEqT.out?.value === true, `§3 list_eq mismatch`);
      assertNoLeak(rEq1, "§3 list_eq_int true");
      assertNoLeak(rEq2, "§3 list_eq_int false");
      assertNoLeak(rEqT, "§3 list_eq_text true");

      const rSh = runNativeJson(bins.san, "RecList.shared_tail_sum", "[10]");
      // 2 * (1..10 = 55) + 100 + 200 = 410
      check(rSh.out?.value === 410 && unwrapJs(jsMod.shared_tail_sum(10), "§3 shared_tail_sum JS") === 410, `§3 shared_tail_sum expected 410: ${rSh.rawOut}`);
      assertNoLeak(rSh, "§3 shared_tail_sum");

      console.log(`  [§3] Recursive ADTs (List(Int) & List(Text), generic fns, shared DAG, ==, JS/interp parity, ${runtimeLabel}): OK`);

      // =======================================================================
      // §5a. DEEP DROP STRESS TEST: 250,000-element List(Int) + 100,000-element List(Text)!
      // =======================================================================
      // 250,000 elements built, iteratively compared with ==, summed, and iteratively dropped under ASan/UBSan!
      const r250kSan = runNativeJson(bins.san, "RecList.build_and_sum", "[250000]");
      const expectedSum250k = (250000 * 250001) / 2; // 31250125000
      check(r250kSan.exit === 0 && r250kSan.out?.ok === true && r250kSan.out.value === expectedSum250k, `§5a 250k List(Int) ASan/UBSan failed: exit=${r250kSan.exit} sig=${r250kSan.signal} out=${r250kSan.rawOut} err=${r250kSan.stderr}`);
      assertNoLeak(r250kSan, "§5a 250k List(Int)");
      check(r250kSan.rc!.allocs === 500000 && r250kSan.rc!.frees === 500000, `§5a expected 500,000 allocs/frees for 2x250k lists: ${JSON.stringify(r250kSan.rc)}`);

      const r250kO2 = runNativeJson(bins.w2, "RecList.build_and_sum", "[300000]");
      check(r250kO2.exit === 0 && r250kO2.out?.value === (300000 * 300001) / 2, `§5a 300k List(Int) -O2 failed: ${r250kO2.rawOut} ${r250kO2.stderr}`);

      const r100kTxt = runNativeJson(bins.san, "RecList.build_text_and_len", '[100000,"item"]');
      check(r100kTxt.exit === 0 && r100kTxt.out?.value === 100000, `§5a 100k List(Text) ASan/UBSan failed: ${r100kTxt.rawOut} ${r100kTxt.stderr}`);
      assertNoLeak(r100kTxt, "§5a 100k List(Text)");

      console.log(`  [§5a] Deep drop stress (250k List(Int) ASan/UBSan + 300k -O2 + 100k List(Text) ASan/UBSan, 0 stack overflow, 0 leaks, ${runtimeLabel}): OK`);
    }

    // =========================================================================
    // §4 + §5b. Balanced `Tree(k, v)` (`where k: Ord`) at (Int, Text) & (Text, Int)
    //           + Deep Multi-Child Tree Iterative Drop Stress (worklist spill > 64!)
    // =========================================================================
    {
      const dir = join(tmp, "rec_tree");
      writeProjFile(
        dir,
        "src/RecTree.tt",
        `module RecTree
level L1
realm shared

pub type Opt(a) = | None | Some(a)
pub type Tree(k, v) =
  | Leaf
  | Node { key: k, val: v, left: Tree(k, v), right: Tree(k, v), size: Int }

fn t_size(t: Tree(k, v)) -> Int = match t {
  Leaf => 0,
  Node { size, .. } => size,
}

fn mk_node(k: k, v: v, l: Tree(k, v), r: Tree(k, v)) -> Tree(k, v) =
  Tree.Node { key: k, val: v, left: l, right: r, size: 1 + t_size(t: l) + t_size(t: r) }

fn rot_left(k: k, v: v, l: Tree(k, v), r: Tree(k, v)) -> Tree(k, v) = match r {
  Leaf => mk_node(k: k, v: v, l: l, r: r),
  Node { key: rk, val: rv, left: rl, right: rr, size: _ } =>
    mk_node(k: rk, v: rv, l: mk_node(k: k, v: v, l: l, r: rl), r: rr),
}

fn rot_right(k: k, v: v, l: Tree(k, v), r: Tree(k, v)) -> Tree(k, v) = match l {
  Leaf => mk_node(k: k, v: v, l: l, r: r),
  Node { key: lk, val: lv, left: ll, right: lr, size: _ } =>
    mk_node(k: lk, v: lv, l: ll, r: mk_node(k: k, v: v, l: lr, r: r)),
}

fn balance(k: k, v: v, l: Tree(k, v), r: Tree(k, v)) -> Tree(k, v) = {
  let sl = t_size(t: l)
  let sr = t_size(t: r)
  if sl + sr <= 1 {
    mk_node(k: k, v: v, l: l, r: r)
  } else if sr > 3 * sl + 1 {
    rot_left(k: k, v: v, l: l, r: r)
  } else if sl > 3 * sr + 1 {
    rot_right(k: k, v: v, l: l, r: r)
  } else {
    mk_node(k: k, v: v, l: l, r: r)
  }
}

fn tree_insert(t: Tree(k, v), key: k, val: v) -> Tree(k, v) where k: Ord = match t {
  Leaf => Tree.Node { key: key, val: val, left: Tree.Leaf, right: Tree.Leaf, size: 1 },
  Node { key: nk, val: nv, left, right, size: _ } =>
    if key < nk {
      balance(k: nk, v: nv, l: tree_insert(t: left, key: key, val: val), r: right)
    } else if key > nk {
      balance(k: nk, v: nv, l: left, r: tree_insert(t: right, key: key, val: val))
    } else {
      mk_node(k: key, v: val, l: left, r: right)
    },
}

fn tree_lookup(t: Tree(k, v), key: k) -> Opt(v) where k: Ord = match t {
  Leaf => Opt.None,
  Node { key: nk, val: nv, left, right, size: _ } =>
    if key < nk { tree_lookup(t: left, key: key) }
    else if key > nk { tree_lookup(t: right, key: key) }
    else { Opt.Some(nv) },
}

fn txt(s: Text) -> Text = s

fn build_balanced_loop(i: Int, n: Int, acc: Tree(Int, Text)) -> Tree(Int, Text) =
  if i >= n { acc }
  else {
    let key = (i * 37 + 13) % n
    let val: Text = if i % 2 == 0 { "even" } else { "odd" }
    build_balanced_loop(i: i + 1, n: n, acc: tree_insert(t: acc, key: key, val: val))
  }

fn build_zigzag_tree(n: Int, acc: Tree(Int, Int)) -> Tree(Int, Int) =
  if n <= 0 { acc }
  else {
    let leaf_node = Tree.Node { key: n, val: n, left: Tree.Leaf, right: Tree.Leaf, size: 1 }
    let next = if n % 2 == 0 {
      Tree.Node { key: n, val: n, left: acc, right: leaf_node, size: 2 + t_size(t: acc) }
    } else {
      Tree.Node { key: n, val: n, left: leaf_node, right: acc, size: 2 + t_size(t: acc) }
    }
    build_zigzag_tree(n: n - 1, acc: next)
  }

pub export fn int_tree_demo(q: Int) -> (Int, Opt(Text)) = {
  let t0: Tree(Int, Text) = Tree.Leaf
  let t1 = tree_insert(t: t0, key: 5, val: txt(s: "five"))
  let t2 = tree_insert(t: t1, key: 2, val: txt(s: "two"))
  let t3 = tree_insert(t: t2, key: 8, val: txt(s: "eight"))
  let t4 = tree_insert(t: t3, key: 2, val: txt(s: "TWO"))
  let t5 = tree_insert(t: t4, key: 1, val: txt(s: "one"))
  let t6 = tree_insert(t: t5, key: 9, val: txt(s: "nine"))
  (t_size(t: t6), tree_lookup(t: t6, key: q))
}

pub export fn text_tree_demo(q: Text) -> (Int, Opt(Int)) = {
  let t0: Tree(Text, Int) = Tree.Leaf
  let t1 = tree_insert(t: t0, key: txt(s: "delta"), val: 4)
  let t2 = tree_insert(t: t1, key: txt(s: "alpha"), val: 1)
  let t3 = tree_insert(t: t2, key: txt(s: "gamma"), val: 3)
  let t4 = tree_insert(t: t3, key: txt(s: "beta"), val: 2)
  (t_size(t: t4), tree_lookup(t: t4, key: q))
}

pub export fn tree_eq_demo(flag: Bool) -> Bool = {
  let a = tree_insert(t: tree_insert(t: Tree.Leaf, key: 1, val: txt(s: "a")), key: 2, val: txt(s: "b"))
  let b = tree_insert(t: tree_insert(t: Tree.Leaf, key: 1, val: txt(s: "a")), key: 2, val: if flag { txt(s: "b") } else { txt(s: "c") })
  a == b
}

pub export fn stress_balanced_tree(n: Int) -> Int = {
  let t = build_balanced_loop(i: 0, n: n, acc: Tree.Leaf)
  t_size(t: t)
}

pub export fn stress_zigzag_tree(n: Int) -> Int = {
  let t1 = build_zigzag_tree(n: n, acc: Tree.Leaf)
  let t2 = build_zigzag_tree(n: n, acc: Tree.Leaf)
  let same = t1 == t2
  if same { t_size(t: t1) } else { -1 }
}
`,
      );
      const outC = join(tmp, "rec_tree_c");
      const bC = runBin(BIN, ["build", "--native", "--no-cache", dir, "--out", outC, "--json"]);
      check(bC.status === 0, `§4 build --native failed:\n${bC.stdout}\n${bC.stderr}`);
      const bins = compileSan(outC, "rec_tree");
      const jsMod = await importJsMod(dir, join(tmp, "rec_tree_js"), "RecTree.mjs");

      for (const q of [2, 8, 99]) {
        const r = runNativeJson(bins.san, "RecTree.int_tree_demo", `[${q}]`);
        assertNoLeak(r, `§4 int_tree_demo(${q})`);
        const j = unwrapJs(jsMod.int_tree_demo(q), `§4 int_tree_demo(${q}) JS`);
        const i = runInterpJson(dir, "RecTree.int_tree_demo", [toTagged(q)]);
        check(JSON.stringify(normVal(r.out.value)) === JSON.stringify(normVal(j)), `§4 int_tree_demo(${q}) C99!=JS`);
        check(JSON.stringify(normVal(r.out.value)) === JSON.stringify(normVal(i)), `§4 int_tree_demo(${q}) C99!=interp`);
      }

      for (const q of ["alpha", "gamma", "omega"]) {
        const r = runNativeJson(bins.san, "RecTree.text_tree_demo", `[${JSON.stringify(q)}]`);
        assertNoLeak(r, `§4 text_tree_demo(${q})`);
        const j = unwrapJs(jsMod.text_tree_demo(q), `§4 text_tree_demo(${q}) JS`);
        const i = runInterpJson(dir, "RecTree.text_tree_demo", [toTagged(q)]);
        check(JSON.stringify(normVal(r.out.value)) === JSON.stringify(normVal(j)), `§4 text_tree_demo(${q}) C99!=JS`);
        check(JSON.stringify(normVal(r.out.value)) === JSON.stringify(normVal(i)), `§4 text_tree_demo(${q}) C99!=interp`);
      }

      const eqT = runNativeJson(bins.san, "RecTree.tree_eq_demo", "[true]");
      const eqF = runNativeJson(bins.san, "RecTree.tree_eq_demo", "[false]");
      check(eqT.out?.value === true && eqF.out?.value === false, `§4 tree_eq_demo mismatch`);
      assertNoLeak(eqT, "§4 tree_eq_demo true");
      assertNoLeak(eqF, "§4 tree_eq_demo false");

      // §5b Stress balanced tree (2,000 inserts) + deep 50,000-level zig-zag tree (100,000 nodes -> spills worklist beyond 64!)
      const rBal = runNativeJson(bins.san, "RecTree.stress_balanced_tree", "[2000]");
      check(rBal.exit === 0 && rBal.out?.value === 2000, `§5b stress_balanced_tree(2000) failed: ${rBal.rawOut} ${rBal.stderr}`);
      assertNoLeak(rBal, "§5b stress_balanced_tree(2000)");

      const rZig = runNativeJson(bins.san, "RecTree.stress_zigzag_tree", "[50000]");
      check(rZig.exit === 0 && rZig.out?.value === 100000, `§5b stress_zigzag_tree(50000) failed: exit=${rZig.exit} sig=${rZig.signal} out=${rZig.rawOut} err=${rZig.stderr}`);
      assertNoLeak(rZig, "§5b stress_zigzag_tree(50000)");

      console.log(`  [§4+§5b] Balanced Tree(Int,Text) & Tree(Text,Int) + 100k-node zig-zag tree iterative drop/eq worklist spill (0 leaks, ${runtimeLabel}): OK`);
    }

    // =========================================================================
    // §6. `Array.set` Parity + Shared COW vs Unique Perceus Reuse + OOB Trap
    // =========================================================================
    {
      const dir = join(tmp, "arr_set");
      writeProjFile(
        dir,
        "src/ArrSet.tt",
        `module ArrSet
level L1
realm shared
import Core.Array

pub struct Pair(a, b) { first: a, second: b }
pub type List(a) = | Nil | Cons { head: a, tail: List(a) }

pub export fn set_int(xs: Array(Int), idx: Int, v: Int) -> Array(Int) =
  Array.set(xs, idx, value: v)

pub export fn set_text_pipe(xs: Array(Text), idx: Int, v: Text) -> Array(Text) =
  xs |> Array.set(idx, value: v ++ "!")

pub export fn set_cow_preserves_orig(xs: Array(Text), idx: Int, v: Text) -> (Array(Text), Array(Text)) = {
  let ys = Array.set(xs, idx, value: v)
  (xs, ys)
}

pub export fn set_unique_reuse(n: Int) -> Array(Int) = {
  let a0 = [1, 2, 3]
  let a1 = Array.set(a0, 1, value: n)
  Array.set(a1, 2, value: n + 1)
}

pub export fn set_generic_struct(xs: Array(Pair(Int, Text)), idx: Int, v: Pair(Int, Text)) -> Array(Pair(Int, Text)) =
  Array.set(xs, idx, value: v)

pub export fn set_rec_list(xs: Array(List(Int)), idx: Int, h: Int) -> Array(List(Int)) =
  Array.set(xs, idx, value: List.Cons { head: h, tail: List.Nil })
`,
      );
      const outC = join(tmp, "arr_set_c");
      const bC = runBin(BIN, ["build", "--native", "--no-cache", dir, "--out", outC, "--json"]);
      check(bC.status === 0, `§6 build --native failed:\n${bC.stdout}\n${bC.stderr}`);
      const bins = compileSan(outC, "arr_set");
      const jsMod = await importJsMod(dir, join(tmp, "arr_set_js"), "ArrSet.mjs");

      const s1 = runNativeJson(bins.san, "ArrSet.set_int", "[[10,20,30],1,99]");
      check(JSON.stringify(s1.out?.value) === "[10,99,30]", `§6 set_int mismatch: ${s1.rawOut}`);
      check(JSON.stringify(unwrapJs(jsMod.set_int([10, 20, 30], 1, 99), "§6 set_int JS")) === "[10,99,30]", "§6 set_int JS");
      check(JSON.stringify(runInterpJson(dir, "ArrSet.set_int", [toTagged([10, 20, 30]), toTagged(1), toTagged(99)])) === "[10,99,30]", "§6 set_int interp");
      assertNoLeak(s1, "§6 set_int");

      const s2 = runNativeJson(bins.san, "ArrSet.set_text_pipe", '[["a","b","c"],2,"z"]');
      check(JSON.stringify(s2.out?.value) === '["a","b","z!"]', `§6 set_text_pipe mismatch: ${s2.rawOut}`);
      check(JSON.stringify(unwrapJs(jsMod.set_text_pipe(["a", "b", "c"], 2, "z"), "§6 set_text_pipe JS")) === '["a","b","z!"]', "§6 set_text_pipe JS");
      assertNoLeak(s2, "§6 set_text_pipe");

      const s3 = runNativeJson(bins.san, "ArrSet.set_cow_preserves_orig", '[["a","b"],0,"X"]');
      check(JSON.stringify(s3.out?.value) === '[["a","b"],["X","b"]]', `§6 set_cow_preserves_orig mismatch: ${s3.rawOut}`);
      assertNoLeak(s3, "§6 set_cow_preserves_orig");

      const s4 = runNativeJson(bins.san, "ArrSet.set_unique_reuse", "[50]");
      check(JSON.stringify(s4.out?.value) === "[1,50,51]", `§6 set_unique_reuse mismatch: ${s4.rawOut}`);
      assertNoLeak(s4, "§6 set_unique_reuse");
      check(s4.rc!.reuses > 0, `§6 set_unique_reuse expected Perceus reuses > 0: ${JSON.stringify(s4.rc)}`);

      const s5 = runNativeJson(bins.san, "ArrSet.set_generic_struct", '[[{"first":1,"second":"a"},{"first":2,"second":"b"}],0,{"first":9,"second":"z"}]');
      check(s5.exit === 0 && s5.out?.value?.[0]?.first === 9 && s5.out?.value?.[1]?.second === "b", `§6 set_generic_struct mismatch: ${s5.rawOut}`);
      assertNoLeak(s5, "§6 set_generic_struct");

      const s6 = runNativeJson(bins.san, "ArrSet.set_rec_list", '[[{"tag":"Nil"}],0,77]');
      check(s6.exit === 0 && s6.out?.value?.[0]?.head === 77, `§6 set_rec_list mismatch: ${s6.rawOut}`);
      assertNoLeak(s6, "§6 set_rec_list");

      // Out-of-bounds traps ArrayBounds
      const sOob = runNativeJson(bins.w2, "ArrSet.set_int", "[[1,2],5,9]");
      check(sOob.exit !== 0 && sOob.stderr.includes("ArrayBounds"), `§6 set_int OOB must trap ArrayBounds: ${sOob.stderr}`);

      console.log(`  [§6] Array.set parity (Int, Text pipe, COW, Perceus reuse, generic struct, rec list, OOB trap, ${runtimeLabel}): OK`);
    }

    // =========================================================================
    // §7. Mutually Recursive ADTs + Recursive Struct w/ Invariant + Deep List(Pos) Domain Check
    // =========================================================================
    {
      const dir = join(tmp, "mut_rec");
      writeProjFile(
        dir,
        "src/MutRec.tt",
        `module MutRec
level L1
realm shared
import Core.Array

pub domain Pos = Int in 1..=1000
pub type List(a) = | Nil | Cons { head: a, tail: List(a) }
pub type Even = | EZero | ESucc(Odd)
pub type Odd = | OSucc(Even)
pub struct Rose { label: Text, kids: Array(Rose) }
  invariant Array.len(self.kids) <= 4

fn even_to_int(e: Even) -> Int = match e {
  EZero => 0,
  ESucc(o) => 1 + odd_to_int(o: o),
}

fn odd_to_int(o: Odd) -> Int = match o {
  OSucc(e) => 1 + even_to_int(e: e),
}

pub export fn eval_even(e: Even) -> Int = even_to_int(e: e)
pub export fn mk_four() -> Even = Even.ESucc(Odd.OSucc(Even.ESucc(Odd.OSucc(Even.EZero))))
pub export fn rose_count(r: Rose) -> Int =
  1 + Array.fold(r.kids, init: 0, step: fn(acc, k) => acc + rose_count(r: k))
pub export fn sum_pos_list(xs: List(Pos)) -> Int = match xs {
  Nil => 0,
  Cons { head: _, tail } => 1 + sum_pos_list(xs: tail),
}
`,
      );
      const outC = join(tmp, "mut_rec_c");
      const bC = runBin(BIN, ["build", "--native", "--no-cache", dir, "--out", outC, "--json"]);
      check(bC.status === 0, `§7 build --native failed:\n${bC.stdout}\n${bC.stderr}`);
      const bins = compileSan(outC, "mut_rec");

      const r4 = runNativeJson(bins.san, "MutRec.mk_four", "[]");
      assertNoLeak(r4, "§7 mk_four");
      const ev4 = runNativeJson(bins.san, "MutRec.eval_even", `[${JSON.stringify(r4.out.value)}]`);
      check(ev4.exit === 0 && ev4.out?.value === 4, `§7 eval_even(mk_four()) expected 4: ${ev4.rawOut}`);
      assertNoLeak(ev4, "§7 eval_even");

      const rcOk = runNativeJson(bins.san, "MutRec.rose_count", '[{"label":"r","kids":[{"label":"a","kids":[]},{"label":"b","kids":[{"label":"c","kids":[]}]}]}]');
      check(rcOk.exit === 0 && rcOk.out?.value === 4, `§7 rose_count expected 4: ${rcOk.rawOut}`);
      assertNoLeak(rcOk, "§7 rose_count");

      // Hostile Rose invariant violation (5 kids > 4) must trap StructInvariant!
      const rcBad = runNativeJson(bins.w2, "MutRec.rose_count", '[{"label":"r","kids":[{"label":"1","kids":[]},{"label":"2","kids":[]},{"label":"3","kids":[]},{"label":"4","kids":[]},{"label":"5","kids":[]}]}]');
      check(rcBad.exit !== 0 && rcBad.stderr.includes("StructInvariant"), `§7 rose_count 5 kids must trap StructInvariant: ${rcBad.stderr}`);

      // Deep List(Pos) with bad element at depth 25 (> 16!) must STILL trap DomainBound via iterative taut_bc_!
      let deepGood: any = { tag: "Nil" };
      let deepBad: any = { tag: "Cons", head: 0, tail: { tag: "Nil" } };
      for (let i = 0; i < 25; i++) {
        deepGood = { tag: "Cons", head: 2, tail: deepGood };
        deepBad = { tag: "Cons", head: 2, tail: deepBad };
      }
      const lpOk = runNativeJson(bins.san, "MutRec.sum_pos_list", `[${JSON.stringify(deepGood)}]`);
      check(lpOk.exit === 0 && lpOk.out?.value === 25, `§7 sum_pos_list deep good expected 25: ${lpOk.rawOut}`);
      assertNoLeak(lpOk, "§7 sum_pos_list deep good");

      const lpBad = runNativeJson(bins.w2, "MutRec.sum_pos_list", `[${JSON.stringify(deepBad)}]`);
      check(lpBad.exit !== 0 && lpBad.stderr.includes("DomainBound"), `§7 sum_pos_list bad element at depth 25 must trap DomainBound: ${lpBad.stderr}`);

      console.log(`  [§7] Mutually recursive ADTs (Even/Odd), recursive struct invariant, deep List(Pos) domain check (${runtimeLabel}): OK`);
    }

    // =========================================================================
    // §7b. Deep Indirect/Mutual/Container-Mediated Recursive Drop Stress (ASan/UBSan)
    //      1. Mutually recursive Even <-> Odd (>= 100,000 nodes)
    //      2. Option-mediated recursive struct Node { v: Int, next: Opt(Node) } (>= 200,000 nodes)
    //      3. Array-mediated recursive ADT T = | L(Int) | N(Array(T)) (>= 50,000 depth)
    // =========================================================================
    {
      const dir = join(tmp, "deep_indirect_drop");
      writeProjFile(
        dir,
        "src/DeepIndirect.tt",
        `module DeepIndirect
level L1
realm shared

pub type Opt(a) = | None | Some(a)
pub type Even = | EZero | ESucc(Int, Odd)
pub type Odd = | OSucc(Int, Even)
pub struct OptNode { v: Int, next: Opt(OptNode) }
pub type ArrTree = | L(Int) | N(Array(ArrTree))

fn build_even_loop(pairs: Int, acc: Even) -> Even =
  if pairs <= 0 { acc }
  else {
    let o = Odd.OSucc(pairs * 2 - 1, acc)
    let e = Even.ESucc(pairs * 2, o)
    build_even_loop(pairs: pairs - 1, acc: e)
  }

fn build_opt_node_loop(n: Int, acc: Opt(OptNode)) -> Opt(OptNode) =
  if n <= 0 { acc }
  else {
    let nd = OptNode { v: n, next: acc }
    build_opt_node_loop(n: n - 1, acc: Opt.Some(nd))
  }

fn build_arr_tree_loop(n: Int, acc: ArrTree) -> ArrTree =
  if n <= 0 { acc }
  else {
    build_arr_tree_loop(n: n - 1, acc: ArrTree.N([acc]))
  }

pub export fn drop_mutual_even_odd(pairs: Int) -> Int = {
  let e = build_even_loop(pairs: pairs, acc: Even.EZero)
  match e {
    EZero => 0,
    ESucc(v, o) => {
      let _ = o
      v
    },
  }
}

pub export fn drop_opt_node(n: Int) -> Int = {
  let o = build_opt_node_loop(n: n, acc: Opt.None)
  match o {
    None => 0,
    Some(nd) => nd.v,
  }
}

pub export fn drop_arr_tree(n: Int) -> Int = {
  let t = build_arr_tree_loop(n: n, acc: ArrTree.L(7))
  match t {
    L(v) => v,
    N(_) => n,
  }
}
`,
      );
      const outC = join(tmp, "deep_indirect_c");
      const bC = runBin(BIN, ["build", "--native", "--no-cache", dir, "--out", outC, "--json"]);
      check(bC.status === 0, `§7b build --native failed:\n${bC.stdout}\n${bC.stderr}`);
      const bins = compileSan(outC, "deep_indirect");

      // 1. 60,000 Even/Odd pairs = 120,000 mutually recursive heap nodes under ASan/UBSan!
      const rMut = runNativeJson(bins.san, "DeepIndirect.drop_mutual_even_odd", "[60000]");
      check(rMut.exit === 0 && rMut.out?.value === 2, `§7b 120k mutual Even/Odd drop failed: exit=${rMut.exit} sig=${rMut.signal} out=${rMut.rawOut} err=${rMut.stderr}`);
      assertNoLeak(rMut, "§7b 120k mutual Even/Odd");
      check(rMut.rc!.allocs === 120000 && rMut.rc!.frees === 120000, `§7b expected 120k allocs/frees: ${JSON.stringify(rMut.rc)}`);

      // 2. 250,000 Option-mediated recursive struct nodes under ASan/UBSan!
      const rOpt = runNativeJson(bins.san, "DeepIndirect.drop_opt_node", "[250000]");
      check(rOpt.exit === 0 && rOpt.out?.value === 1, `§7b 250k OptNode drop failed: exit=${rOpt.exit} sig=${rOpt.signal} out=${rOpt.rawOut} err=${rOpt.stderr}`);
      assertNoLeak(rOpt, "§7b 250k OptNode");
      check(rOpt.rc!.allocs === 250000 && rOpt.rc!.frees === 250000, `§7b expected 250k allocs/frees: ${JSON.stringify(rOpt.rc)}`);

      // 3. 60,000-deep Array-mediated recursive ADT N([N([...])]) under ASan/UBSan!
      const rArr = runNativeJson(bins.san, "DeepIndirect.drop_arr_tree", "[60000]");
      check(rArr.exit === 0 && rArr.out?.value === 60000, `§7b 60k ArrTree drop failed: exit=${rArr.exit} sig=${rArr.signal} out=${rArr.rawOut} err=${rArr.stderr}`);
      assertNoLeak(rArr, "§7b 60k ArrTree");

      console.log(`  [§7b] Deep indirect/mutual/container-mediated drop (120k Even/Odd + 250k OptNode + 60k ArrTree, ASan/UBSan 0 stack overflow, 0 leaks, ${runtimeLabel}): OK`);
    }

    // =========================================================================
    // §8. Preserved `UnsupportedTargetFeature` Refusals
    // =========================================================================
    {
      const refusals = [
        { name: "async", src: `module RefAsync\nlevel L1\nrealm server\npub fn f() -> Int uses { Async } = 1\n` },
        { name: "secret", src: `module RefSec\nlevel L1\nrealm shared\npub export fn f(s: Secret(Text)) -> Int = 0\n` },
        { name: "bigint", src: `module RefBig\nlevel L1\nrealm shared\npub export fn f(x: BigInt) -> BigInt = x\n` },
        { name: "decbig", src: `module RefDecB\nlevel L1\nrealm shared\npub export fn f(x: DecimalBig(2)) -> DecimalBig(2) = x\n` },
        { name: "view", src: `module RefView\nlevel L1\nrealm shared\npub type M = | Go\npub view h() -> View(M) content { Flow } = { div() { "hi" } }\n` },
        { name: "foreign", src: `module RefFor\nlevel L1\nrealm server\npub foreign fn Ext.ping() -> Int\n  via Sync\n` },
        { name: "remote", src: `module RefRem\nlevel L1\nrealm server\npub remote fn ping() -> Int = 1\n` },
        { name: "machine", src: `module RefMac\nlevel L1\nrealm client\npub fn init() -> (Int, Array(Int)) = (0, [])\npub fn update(s: Int, m: Int) -> (Int, Array(Int)) = (s, [])\npub export machine M { state: Int, msg: Int, cmd: Int, init: init, update: update }\n` },
      ];
      for (const rf of refusals) {
        const rd = join(tmp, `ref_${rf.name}`);
        const modName = /^module\s+(\S+)/m.exec(rf.src)![1]!;
        writeProjFile(rd, `src/${modName}.tt`, rf.src);
        const r = runBin(BIN, ["build", "--c", "--no-cache", rd, "--out", join(tmp, `ref_${rf.name}_out`), "--json"]);
        check(
          r.status !== 0 && r.signal === null && r.stdout.includes("UnsupportedTargetFeature"),
          `§8 ${rf.name} must refuse with UnsupportedTargetFeature: status=${r.status} sig=${r.signal} out=${r.stdout}`,
        );
      }
      console.log(`  [§8] Preserved UnsupportedTargetFeature refusals (${refusals.length} cases, ${runtimeLabel}): OK`);
    }

    console.log(`\nPASS: diff_phase6b_c99 (${runtimeLabel}, ${checks} checks)`);
  } finally {
    for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
  }
}

runSuite().catch((err) => {
  console.error(err);
  process.exit(1);
});
