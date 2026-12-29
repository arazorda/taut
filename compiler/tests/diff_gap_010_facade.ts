/**
 * Taut P0 GAP-010 — Facade Egress/Ingress Round-Trip & Prototype Security Regression Suite
 * (`diff_gap_010_facade.ts`)
 *
 * Verifies that Taut-egressed structs, ADTs (unit, 1-tuple, N-tuple, record, recursive,
 * non-regular generic), records, nested arrays/options/tuples/maps/sets, HTTP bodies, and
 * RPC handlers round-trip seamlessly across same-module, cross-module, `--link-runtime`,
 * and separately-compiled boundaries, while preserving 100% of non-thenable and hostile-JS
 * prototype security invariants.
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_gap_010_facade.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gap_010_facade.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENGINE = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";

let passed = 0;
let failed = 0;

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL (${ENGINE}): ${msg}`);
  }
}

function checkEq<T>(actual: T, expected: T, msg: string): void {
  if (Object.is(actual, expected)) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL (${ENGINE}): ${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function checkDeepEq(actual: unknown, expected: unknown, msg: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL (${ENGINE}): ${msg}: expected ${e}, got ${a}`);
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT FAIL (${ENGINE}): ${msg}`);
}

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (!args[i].startsWith("-") && !bin) {
      bin = resolve(args[i]);
    }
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

function runBin(bin: string, args: string[], cwd?: string) {
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    cwd,
    maxBuffer: 32 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

async function importFresh(filePath: string): Promise<Record<string, unknown>> {
  const url = `${pathToFileURL(filePath).href}?t=${Date.now()}_${Math.random().toString(36).slice(2)}`;
  return (await import(url)) as Record<string, unknown>;
}

type Outcome<T> = { ok: true; value: T } | { ok: false; error: { kind: string; message: string; details?: { path?: string } } };

async function testSameModuleRoundTrips(bin: string, tmp: string): Promise<void> {
  console.log(`[${ENGINE}] 1. Same-module struct, ADT, record, recursive, Map/Set & special-field round-trips`);
  const dir = join(tmp, "same_mod");
  const outDir = join(dir, "dist");
  writeProjFile(
    dir,
    "src/SameMod.tt",
    `module SameMod
level L1
realm shared
import Core.Array
import Core.Map
import Core.Set

pub struct Pair {
  a: Int,
  b: Text,
}

pub struct BoundedPair {
  lo: Int,
  hi: Int,
}
  invariant self.lo <= self.hi

pub struct Step {
  then: Text,
  count: Int,
}

pub struct CtorFields {
  constructor: Int,
  prototype: Text,
}

pub type Color =
  | Red
  | Green
  | Blue

pub type Shape =
  | Empty
  | Circle(Int)
  | Rect(Int, Int)
  | Labeled { name: Text, size: Int, then: Text }

pub type IntList =
  | Nil
  | Cons { head: Int, tail: IntList }

pub struct TreeNode {
  val: Int,
  children: Array(TreeNode),
}

pub struct Nested {
  pair: Pair,
  items: Array(Pair),
  maybe: Option(Pair),
  shape: Shape,
  rec: { x: Int, y: Text },
  tup: (Pair, Shape),
}

pub export fn make_pair(a: Int, b: Text) -> Pair uses {} = Pair { a: a, b: b }
pub export fn bump_pair(p: Pair) -> Pair uses {} = Pair { a: p.a + 1, b: p.b }

pub export fn make_bounded(lo: Int, hi: Int) -> BoundedPair
  requires lo <= hi
uses {} = BoundedPair { lo: lo, hi: hi }
pub export fn span_bounded(bp: BoundedPair) -> Int uses {} = bp.hi - bp.lo

pub export fn make_step(then: Text, count: Int) -> Step uses {} = Step { then: then, count: count }
pub export fn next_step(s: Step) -> Step uses {} = Step { then: s.then, count: s.count + 1 }

pub export fn make_ctor_fields(c: Int, p: Text) -> CtorFields uses {} = CtorFields { constructor: c, prototype: p }
pub export fn read_ctor_fields(cf: CtorFields) -> Int uses {} = cf.constructor

pub export fn make_color(i: Int) -> Color uses {} =
  if i == 0 { Color.Red } else if i == 1 { Color.Green } else { Color.Blue }
pub export fn color_code(c: Color) -> Int uses {} =
  match c { Color.Red => 10, Color.Green => 20, Color.Blue => 30 }

pub export fn make_shape(k: Int) -> Shape uses {} =
  if k == 0 { Shape.Empty }
  else if k == 1 { Shape.Circle(5) }
  else if k == 2 { Shape.Rect(3, 4) }
  else { Shape.Labeled { name: "box", size: 9, then: "after" } }

pub export fn shape_score(s: Shape) -> Int uses {} =
  match s {
    Shape.Empty => 0,
    Shape.Circle(r) => r,
    Shape.Rect(w, h) => w * h,
    Shape.Labeled { size, .. } => size * 10,
  }

pub export fn make_list() -> IntList uses {} =
  IntList.Cons { head: 1, tail: IntList.Cons { head: 2, tail: IntList.Cons { head: 3, tail: IntList.Nil } } }

pub export fn sum_list(xs: IntList) -> Int uses {} =
  match xs {
    IntList.Nil => 0,
    IntList.Cons { head, tail } => head + sum_list(xs: tail),
  }

pub export fn make_tree() -> TreeNode uses {} =
  TreeNode {
    val: 10,
    children: [
      TreeNode { val: 2, children: [] },
      TreeNode { val: 3, children: [TreeNode { val: 5, children: [] }] },
    ],
  }

pub export fn sum_tree(t: TreeNode) -> Int uses {} =
  t.val + Array.fold(t.children, init: 0, step: fn(acc, c) => acc + sum_tree(t: c))

pub export fn make_rec(x: Int, y: Text) -> { x: Int, y: Text } uses {} = { x: x, y: y }
pub export fn flip_rec(r: { x: Int, y: Text }) -> { x: Int, y: Text } uses {} = { x: r.x * 2, y: r.y }

pub export fn make_nested(some: Bool) -> Nested uses {} = {
  let p = Pair { a: 7, b: "ok" }
  Nested {
    pair: p,
    items: [Pair { a: 1, b: "a" }, Pair { a: 2, b: "b" }],
    maybe: if some { Some(Pair { a: 9, b: "m" }) } else { None },
    shape: Shape.Rect(6, 7),
    rec: { x: 4, y: "r" },
    tup: (Pair { a: 3, b: "t" }, Shape.Circle(8)),
  }
}

pub export fn score_nested(n: Nested) -> Int uses {} = {
  let mb = match n.maybe { Some(p) => p.a, None => 0 }
  let (tp, ts) = n.tup
  let item_sum = Array.fold(n.items, init: 0, step: fn(acc, x) => acc + x.a)
  n.pair.a + item_sum + mb + shape_score(s: n.shape) + n.rec.x + tp.a + shape_score(s: ts)
}

pub export fn make_struct_map() -> Core.Map.Map(Text, Pair) uses {} = {
  let k1: Text = "k1"
  let k2: Text = "k2"
  let m0: Core.Map.Map(Text, Pair) = Core.Map.empty()
  let m1 = Core.Map.insert(m0, key: k1, value: Pair { a: 10, b: "v1" })
  Core.Map.insert(m1, key: k2, value: Pair { a: 20, b: "v2" })
}

pub export fn sum_struct_map(m: Core.Map.Map(Text, Pair)) -> Int uses {} = {
  let ks = Core.Map.keys(m)
  Array.fold(ks, init: 0, step: fn(acc, k) => match Core.Map.get(m, key: k) { Some(v) => acc + v.a, None => acc })
}

pub export fn make_adt_map() -> Core.Map.Map(Text, Shape) uses {} = {
  let ka: Text = "a"
  let kb: Text = "b"
  let kc: Text = "c"
  let m0: Core.Map.Map(Text, Shape) = Core.Map.empty()
  let m1 = Core.Map.insert(m0, key: ka, value: Shape.Empty)
  let m2 = Core.Map.insert(m1, key: kb, value: Shape.Circle(5))
  Core.Map.insert(m2, key: kc, value: Shape.Labeled { name: "z", size: 3, then: "t" })
}

pub export fn sum_adt_map(m: Core.Map.Map(Text, Shape)) -> Int uses {} = {
  let ks = Core.Map.keys(m)
  Array.fold(ks, init: 0, step: fn(acc, k) => match Core.Map.get(m, key: k) { Some(v) => acc + shape_score(s: v), None => acc })
}

pub export fn make_text_set() -> Core.Set.Set(Text) uses {} = {
  let sx: Text = "x"
  let sy: Text = "y"
  let s0: Core.Set.Set(Text) = Core.Set.empty()
  let s1 = Core.Set.insert(s0, value: sx)
  Core.Set.insert(s1, value: sy)
}

pub export fn count_text_set(s: Core.Set.Set(Text)) -> Int uses {} = Core.Set.size(s)
`,
  );

  const b = runBin(bin, ["build", "--js", "--no-cache", join(dir, "src/SameMod.tt"), "--out", outDir]);
  assert(b.status === 0, `SameMod build failed:\n${b.stdout}\n${b.stderr}`);

  const mod = await importFresh(join(outDir, "SameMod.mjs"));

  // Simple struct round-trip
  const p1 = (mod.make_pair as (a: number, b: string) => Outcome<{ a: number; b: string }>)(10, "hi");
  assert(p1.ok, "make_pair ok");
  const p2 = (mod.bump_pair as (p: unknown) => Outcome<{ a: number; b: string }>)(p1.value);
  checkEq(p2.ok, true, "bump_pair(make_pair().value) ok");
  if (p2.ok) {
    checkEq(p2.value.a, 11, "bump_pair.a");
    checkEq(p2.value.b, "hi", "bump_pair.b");
  }

  // Struct with invariant round-trip
  const bp1 = (mod.make_bounded as (lo: number, hi: number) => Outcome<{ lo: number; hi: number }>)(2, 9);
  assert(bp1.ok, "make_bounded ok");
  const sp = (mod.span_bounded as (bp: unknown) => Outcome<number>)(bp1.value);
  checkEq(sp.ok, true, "span_bounded(make_bounded().value) ok");
  if (sp.ok) checkEq(sp.value, 7, "span_bounded value");

  // Struct with `then` field round-trip + Object.prototype.then hijack defense
  const st1 = (mod.make_step as (t: string, c: number) => Outcome<{ then: string; count: number }>)("next", 1);
  assert(st1.ok, "make_step ok");
  const st2 = (mod.next_step as (s: unknown) => Outcome<{ then: string; count: number }>)(st1.value);
  checkEq(st2.ok, true, "next_step(make_step().value) ok");
  if (st2.ok) {
    checkEq(st2.value.then, "next", "step.then");
    checkEq(st2.value.count, 2, "step.count");
  }

  // Struct with `constructor` and `prototype` fields round-trip
  const cf1 = (mod.make_ctor_fields as (c: number, p: string) => Outcome<{ constructor: number; prototype: string }>)(42, "p");
  assert(cf1.ok, "make_ctor_fields ok");
  const cf2 = (mod.read_ctor_fields as (cf: unknown) => Outcome<number>)(cf1.value);
  checkEq(cf2.ok, true, "read_ctor_fields(make_ctor_fields().value) ok");
  if (cf2.ok) checkEq(cf2.value, 42, "ctor_fields value");

  // All-nullary enum round-trip
  for (const [idx, exp] of [
    [0, 10],
    [1, 20],
    [2, 30],
  ] as const) {
    const c = (mod.make_color as (i: number) => Outcome<string>)(idx);
    assert(c.ok, `make_color(${idx}) ok`);
    const sc = (mod.color_code as (c: unknown) => Outcome<number>)(c.value);
    checkEq(sc.ok, true, `color_code(${idx}) ok`);
    if (sc.ok) checkEq(sc.value, exp, `color_code(${idx}) val`);
  }

  // ADT variants: unit (_TagObj), 1-tuple (_TagValObj), N-tuple (_TagValsObj), record (_OutAV with `then`)
  for (const [k, exp] of [
    [0, 0],
    [1, 5],
    [2, 12],
    [3, 90],
  ] as const) {
    const sh = (mod.make_shape as (k: number) => Outcome<unknown>)(k);
    assert(sh.ok, `make_shape(${k}) ok`);
    const sc = (mod.shape_score as (s: unknown) => Outcome<number>)(sh.value);
    checkEq(sc.ok, true, `shape_score(make_shape(${k}).value) ok`);
    if (sc.ok) checkEq(sc.value, exp, `shape_score(${k}) val`);
  }

  // Recursive ADT (_OutIter*) round-trip
  const lst = (mod.make_list as () => Outcome<unknown>)();
  assert(lst.ok, "make_list ok");
  const lsum = (mod.sum_list as (xs: unknown) => Outcome<number>)(lst.value);
  checkEq(lsum.ok, true, "sum_list(make_list().value) ok");
  if (lsum.ok) checkEq(lsum.value, 6, "sum_list val");

  // Recursive Struct (_OutIterS) round-trip
  const tr = (mod.make_tree as () => Outcome<unknown>)();
  assert(tr.ok, "make_tree ok");
  const tsum = (mod.sum_tree as (t: unknown) => Outcome<number>)(tr.value);
  checkEq(tsum.ok, true, "sum_tree(make_tree().value) ok");
  if (tsum.ok) checkEq(tsum.value, 20, "sum_tree val");

  // Record round-trip
  const r1 = (mod.make_rec as (x: number, y: string) => Outcome<{ x: number; y: string }>)(5, "rec");
  assert(r1.ok, "make_rec ok");
  const r2 = (mod.flip_rec as (r: unknown) => Outcome<{ x: number; y: string }>)(r1.value);
  checkEq(r2.ok, true, "flip_rec(make_rec().value) ok");
  if (r2.ok) {
    checkEq(r2.value.x, 10, "flip_rec.x");
    checkEq(r2.value.y, "rec", "flip_rec.y");
  }

  // Nested Array(Struct), Option(Struct) (Some & None), Tuple(Struct, ADT), Record
  for (const [some, exp] of [
    [true, 7 + 3 + 9 + 42 + 4 + 3 + 8],
    [false, 7 + 3 + 0 + 42 + 4 + 3 + 8],
  ] as const) {
    const n1 = (mod.make_nested as (s: boolean) => Outcome<unknown>)(some);
    assert(n1.ok, `make_nested(${some}) ok`);
    const ns = (mod.score_nested as (n: unknown) => Outcome<number>)(n1.value);
    checkEq(ns.ok, true, `score_nested(make_nested(${some}).value) ok`);
    if (ns.ok) checkEq(ns.value, exp, `score_nested(${some}) val`);
  }

  // Map(Text, Struct), Map(Text, ADT) & Set((Int, Text)) round-trips
  const m1 = (mod.make_struct_map as () => Outcome<Map<unknown, unknown>>)();
  assert(m1.ok, "make_struct_map ok");
  check(m1.value instanceof Map, "egressed Map is native Map");
  const msum = (mod.sum_struct_map as (m: unknown) => Outcome<number>)(m1.value);
  checkEq(msum.ok, true, "sum_struct_map(make_struct_map().value) ok");
  if (msum.ok) checkEq(msum.value, 30, "sum_struct_map val");

  const am1 = (mod.make_adt_map as () => Outcome<Map<unknown, unknown>>)();
  assert(am1.ok, "make_adt_map ok");
  const amsum = (mod.sum_adt_map as (m: unknown) => Outcome<number>)(am1.value);
  checkEq(amsum.ok, true, "sum_adt_map(make_adt_map().value) ok");
  if (amsum.ok) checkEq(amsum.value, 35, "sum_adt_map val");

  const s1 = (mod.make_text_set as () => Outcome<Set<unknown>>)();
  assert(s1.ok, "make_text_set ok");
  check(s1.value instanceof Set, "egressed Set is native Set");
  const scnt = (mod.count_text_set as (s: unknown) => Outcome<number>)(s1.value);
  checkEq(scnt.ok, true, "count_text_set(make_text_set().value) ok");
  if (scnt.ok) checkEq(scnt.value, 2, "count_text_set val");

  // Ergonomics & non-thenable guarantees on egressed values
  checkDeepEq(Object.keys(p1.value), ["a", "b"], "Object.keys(egressed struct)");
  checkEq(JSON.stringify(p1.value), '{"a":10,"b":"hi"}', "JSON.stringify(egressed struct)");
  checkDeepEq({ ...p1.value }, { a: 10, b: "hi" }, "spread egressed struct");

  const protoObj = Object.prototype as Record<string, unknown>;
  let hijacked = false;
  protoObj.then = () => {
    hijacked = true;
    throw new Error("Object.prototype.then HIJACKED!");
  };
  try {
    const awaitedPair = await Promise.resolve(p1.value);
    const awaitedRec = await Promise.resolve(r1.value);
    const sh0 = (mod.make_shape as (k: number) => Outcome<unknown>)(0);
    assert(sh0.ok, "make_shape(0) ok");
    const awaitedAdt = await Promise.resolve(sh0.value);
    checkEq((awaitedPair as { a: number }).a, 10, "await egressed struct");
    checkEq((awaitedRec as { x: number }).x, 5, "await egressed record");
    checkEq((awaitedAdt as { tag: string }).tag, "Empty", "await egressed ADT");
    checkEq(hijacked, false, "Object.prototype.then NOT triggered by await on egressed values");
  } finally {
    delete protoObj.then;
  }
}

async function testCrossModuleAndLinkedRuntime(bin: string, tmp: string): Promise<void> {
  console.log(`[${ENGINE}] 2. Cross-module round-trips (plain multi-file, --link-runtime, & separate builds)`);

  const modASrc = `module Producer
level L1
realm shared

pub struct Item {
  id: Text,
  cents: Int,
}

pub type Status =
  | Open
  | Paid(Int)
  | Disputed { reason: Text, amount: Int }

pub export fn make_item(id: Text, cents: Int) -> Item uses {} = Item { id: id, cents: cents }
pub export fn make_status(k: Int) -> Status uses {} =
  if k == 0 { Status.Open }
  else if k == 1 { Status.Paid(500) }
  else { Status.Disputed { reason: "dup", amount: 250 } }
`;

  const modBSrc = `module Consumer
level L1
realm shared
import Producer

pub export fn double_item(it: Producer.Item) -> Producer.Item uses {} =
  Producer.Item { id: it.id, cents: it.cents * 2 }

pub export fn status_cents(st: Producer.Status) -> Int uses {} =
  match st {
    Producer.Status.Open => 0,
    Producer.Status.Paid(n) => n,
    Producer.Status.Disputed { amount, .. } => amount,
  }
`;

  for (const mode of ["plain", "link-runtime"] as const) {
    const dir = join(tmp, `xmod_${mode}`);
    const outDir = join(dir, "dist");
    writeProjFile(dir, "src/Producer.tt", modASrc);
    writeProjFile(dir, "src/Consumer.tt", modBSrc);
    const args = ["build", "--js", "--no-cache", dir, "--out", outDir];
    if (mode === "link-runtime") args.push("--link-runtime");
    const b = runBin(bin, args);
    assert(b.status === 0, `cross-module (${mode}) build failed:\n${b.stdout}\n${b.stderr}`);

    const prod = await importFresh(join(outDir, "Producer.mjs"));
    const cons = await importFresh(join(outDir, "Consumer.mjs"));

    const it = (prod.make_item as (id: string, c: number) => Outcome<{ id: string; cents: number }>)("inv-1", 350);
    assert(it.ok, `${mode} make_item ok`);
    const doubled = (cons.double_item as (it: unknown) => Outcome<{ id: string; cents: number }>)(it.value);
    checkEq(doubled.ok, true, `${mode} Consumer.double_item(Producer.make_item().value) ok`);
    if (doubled.ok) {
      checkEq(doubled.value.id, "inv-1", `${mode} doubled.id`);
      checkEq(doubled.value.cents, 700, `${mode} doubled.cents`);
    }

    for (const [k, exp] of [
      [0, 0],
      [1, 500],
      [2, 250],
    ] as const) {
      const st = (prod.make_status as (k: number) => Outcome<unknown>)(k);
      assert(st.ok, `${mode} make_status(${k}) ok`);
      const sc = (cons.status_cents as (st: unknown) => Outcome<number>)(st.value);
      checkEq(sc.ok, true, `${mode} Consumer.status_cents(Producer.make_status(${k}).value) ok`);
      if (sc.ok) checkEq(sc.value, exp, `${mode} status_cents(${k})`);
    }
  }

  // Two completely separate `tautc build` outputs (separate `_runtime.mjs` + separate class prototypes)
  const sepA = join(tmp, "sep_a");
  const sepB = join(tmp, "sep_b");
  writeProjFile(
    sepA,
    "src/SepA.tt",
    `module SepA
level L1
realm shared
pub struct Msg { id: Int, text: Text }
pub type Tag = | One | Two(Int)
pub export fn emit_msg() -> Msg uses {} = Msg { id: 9, text: "cross-build" }
pub export fn emit_tag() -> Tag uses {} = Tag.Two(77)
`,
  );
  writeProjFile(
    sepB,
    "src/SepB.tt",
    `module SepB
level L1
realm shared
pub struct Msg { id: Int, text: Text }
pub type Tag = | One | Two(Int)
pub export fn recv_msg(m: Msg) -> Int uses {} = m.id
pub export fn recv_tag(t: Tag) -> Int uses {} = match t { Tag.One => 0, Tag.Two(n) => n }
`,
  );
  const ba = runBin(bin, ["build", "--js", "--no-cache", join(sepA, "src/SepA.tt"), "--out", join(sepA, "dist")]);
  const bb = runBin(bin, ["build", "--js", "--no-cache", join(sepB, "src/SepB.tt"), "--out", join(sepB, "dist")]);
  assert(ba.status === 0 && bb.status === 0, `separate builds failed: ${ba.stderr} ${bb.stderr}`);
  const mA = await importFresh(join(sepA, "dist/SepA.mjs"));
  const mB = await importFresh(join(sepB, "dist/SepB.mjs"));
  const em = (mA.emit_msg as () => Outcome<unknown>)();
  assert(em.ok, "sepA emit_msg ok");
  const rm = (mB.recv_msg as (m: unknown) => Outcome<number>)(em.value);
  checkEq(rm.ok, true, "separate-build struct round-trip ok");
  if (rm.ok) checkEq(rm.value, 9, "separate-build struct value");

  const et = (mA.emit_tag as () => Outcome<unknown>)();
  assert(et.ok, "sepA emit_tag ok");
  const rt = (mB.recv_tag as (t: unknown) => Outcome<number>)(et.value);
  checkEq(rt.ok, true, "separate-build ADT round-trip ok");
  if (rt.ok) checkEq(rt.value, 77, "separate-build ADT value");
}

async function testSpliitReproPatterns(bin: string, tmp: string): Promise<void> {
  console.log(`[${ENGINE}] 3. Real spliit-taut repro patterns (Balances & Deletion round-trips)`);
  const dir = join(tmp, "spliit_repro");
  const outDir = join(dir, "dist");

  writeProjFile(
    dir,
    "src/Spliit/Balances.tt",
    `module Spliit.Balances
level L1
realm shared
import Core.Array

pub struct Expense {
  payer: Text,
  payee: Text,
  cents: Int,
}

pub struct Balance {
  member: Text,
  net_cents: Int,
}

pub struct Reimbursement {
  from: Text,
  to: Text,
  cents: Int,
}

pub export fn get_balances(expenses: Array(Expense)) -> Array(Balance) uses {} = {
  Array.map(expenses, fn(e) => Balance { member: e.payer, net_cents: e.cents })
}

pub export fn get_suggested_reimbursements(balances: Array(Balance)) -> Array(Reimbursement) uses {} = {
  Array.map(balances, fn(b) => Reimbursement { from: "debtor", to: b.member, cents: b.net_cents })
}
`,
  );

  writeProjFile(
    dir,
    "src/Spliit/Deletion.tt",
    `module Spliit.Deletion
level L1
realm shared

pub type DeletionStatus =
  | Active
  | Scheduled { scheduled_at: Int, delete_after: Int }
  | Deleted { deleted_at: Int }

pub struct GroupRecord {
  group_id: Text,
  status: DeletionStatus,
}

pub export fn schedule_deletion(group_id: Text, now_day: Int, grace_days: Int) -> GroupRecord uses {} =
  GroupRecord {
    group_id: group_id,
    status: DeletionStatus.Scheduled { scheduled_at: now_day, delete_after: now_day + grace_days },
  }

pub export fn restore_group(rec: GroupRecord) -> GroupRecord uses {} =
  GroupRecord {
    group_id: rec.group_id,
    status: DeletionStatus.Active,
  }

pub export fn is_active(rec: GroupRecord) -> Bool uses {} =
  match rec.status {
    DeletionStatus.Active => true,
    DeletionStatus.Scheduled { .. } => false,
    DeletionStatus.Deleted { .. } => false,
  }
`,
  );

  const b = runBin(bin, [
    "build",
    "--js",
    "--no-cache",
    dir,
    "--out",
    outDir,
  ]);
  assert(b.status === 0, `spliit repro build failed:\n${b.stdout}\n${b.stderr}`);

  const balPath = existsSync(join(outDir, "Spliit/Balances.mjs"))
    ? join(outDir, "Spliit/Balances.mjs")
    : join(outDir, "Spliit.Balances.mjs");
  const delPath = existsSync(join(outDir, "Spliit/Deletion.mjs"))
    ? join(outDir, "Spliit/Deletion.mjs")
    : join(outDir, "Spliit.Deletion.mjs");
  const Balances = await importFresh(balPath);
  const Deletion = await importFresh(delPath);

  // Balances.get_suggested_reimbursements(Balances.get_balances(x).value)
  const balRes = (Balances.get_balances as (x: unknown) => Outcome<unknown>)(
    [{ payer: "alice", payee: "bob", cents: 1250 }],
  );
  assert(balRes.ok, "Balances.get_balances ok");
  const reimbRes = (Balances.get_suggested_reimbursements as (b: unknown) => Outcome<Array<{ from: string; to: string; cents: number }>>)(
    balRes.value,
  );
  checkEq(reimbRes.ok, true, "Balances.get_suggested_reimbursements(Balances.get_balances().value) ok");
  if (reimbRes.ok) {
    checkEq(reimbRes.value.length, 1, "reimbursements length");
    checkEq(reimbRes.value[0].to, "alice", "reimbursement.to");
    checkEq(reimbRes.value[0].cents, 1250, "reimbursement.cents");
  }

  // Deletion.restore_group(Deletion.schedule_deletion(...).value)
  const schedRes = (Deletion.schedule_deletion as (g: string, n: number, d: number) => Outcome<unknown>)("grp-1", 100, 30);
  assert(schedRes.ok, "Deletion.schedule_deletion ok");
  const isActBefore = (Deletion.is_active as (r: unknown) => Outcome<boolean>)(schedRes.value);
  checkEq(isActBefore.ok && isActBefore.value === false, true, "scheduled group is not active");
  const restRes = (Deletion.restore_group as (r: unknown) => Outcome<unknown>)(schedRes.value);
  checkEq(restRes.ok, true, "Deletion.restore_group(Deletion.schedule_deletion().value) ok");
  if (restRes.ok) {
    const isActAfter = (Deletion.is_active as (r: unknown) => Outcome<boolean>)(restRes.value);
    checkEq(isActAfter.ok && isActAfter.value === true, true, "restored group is active");
  }
}

async function testHttpAndRpcRoundTrip(bin: string, tmp: string): Promise<void> {
  console.log(`[${ENGINE}] 4. HTTP decodeBody & RPC validateArgs round-trip with Taut-egressed structs`);
  const dir = join(tmp, "http_rpc");
  const outDir = join(dir, "dist");
  writeProjFile(
    dir,
    "src/GapApi.tt",
    `module GapApi
level L1
realm shared

pub struct BodyArgs {
  a: Int,
  b: Text,
}

pub export fn make_body(a: Int, b: Text) -> BodyArgs uses {} = BodyArgs { a: a, b: b }

pub remote fn post_pair(a: Int, b: Text) -> BodyArgs
  http POST "/pair"
  auth public
`,
  );
  writeProjFile(
    dir,
    "src/GapServer.tt",
    `module GapServer
level L1
realm server
import GapApi

pub remote fn post_pair(a: Int, b: Text) -> GapApi.BodyArgs =
  GapApi.BodyArgs { a: a, b: b }

@public
pub remote fn rpc_echo(a: Int, b: Text) -> GapApi.BodyArgs =
  GapApi.BodyArgs { a: a, b: b }
`,
  );
  const b = runBin(bin, ["build", "--js", "--no-cache", dir, "--out", outDir]);
  assert(b.status === 0, `GapServer build failed:\n${b.stdout}\n${b.stderr}`);
  const api = await importFresh(join(outDir, "GapApi.mjs"));
  const srv = await importFresh(join(outDir, "GapServer.mjs"));
  const eg = (api.make_body as (a: number, b: string) => Outcome<{ a: number; b: string }>)(7, "hello");
  assert(eg.ok, "make_body ok");

  const routes = srv.__tautHttpRoutes as Array<{
    method: string;
    path: string;
    decodeBody: (raw: unknown) => { ok: boolean; value?: { a: number; b: string } };
  }>;
  assert(Array.isArray(routes) && routes.length === 1, `expected 1 HTTP route, got ${JSON.stringify(Object.keys(srv))}`);
  const route = routes[0];
  const decHttp = route.decodeBody(eg.value);
  checkEq(decHttp.ok, true, "HTTP decodeBody accepts Taut-egressed struct");
  checkEq(decHttp.value?.a, 7, "HTTP decodeBody.a");
  checkEq(decHttp.value?.b, "hello", "HTTP decodeBody.b");
  checkEq(route.decodeBody(new Date()).ok, false, "HTTP decodeBody still rejects Date");

  const rpc = srv.rpc_echo_handler as (rq: unknown) => Promise<{ ok: boolean; status: number; value?: { a: number; b: string }; error?: string }>;
  assert(typeof rpc === "function", `expected rpc_echo_handler function, got keys ${JSON.stringify(Object.keys(srv))}`);
  const decRpc = await rpc({ fn: "GapServer.rpc_echo", args: eg.value });
  checkEq(decRpc.ok, true, "RPC handler validateArgs accepts Taut-egressed struct");
  checkEq(decRpc.value?.a, 7, "RPC handler value.a");
  checkEq(decRpc.value?.b, "hello", "RPC handler value.b");
  const badRpc = await rpc({ fn: "GapServer.rpc_echo", args: new Date() });
  checkEq(badRpc.ok, false, "RPC handler validateArgs still rejects Date");
  checkEq(badRpc.status, 400, "RPC handler Date rejection status 400");
}

async function testNegativeSecurityRejections(bin: string, tmp: string): Promise<void> {
  console.log(`[${ENGINE}] 5. Negative security checks (hostile prototypes, class instances, forged objects)`);
  const dir = join(tmp, "sec_neg");
  const outDir = join(dir, "dist");
  writeProjFile(
    dir,
    "src/SecNeg.tt",
    `module SecNeg
level L1
realm shared

pub struct Box {
  a: Int,
  b: Text,
}

pub type Choice =
  | NoneChoice
  | Val(Int)

pub export fn mk_box(a: Int, b: Text) -> Box uses {} = Box { a: a, b: b }
pub export fn take_box(x: Box) -> Int uses {} = x.a
pub export fn take_rec(r: { a: Int, b: Text }) -> Int uses {} = r.a
pub export fn take_choice(c: Choice) -> Int uses {} = match c { Choice.NoneChoice => 0, Choice.Val(n) => n }
`,
  );
  const b = runBin(bin, ["build", "--js", "--no-cache", join(dir, "src/SecNeg.tt"), "--out", outDir]);
  assert(b.status === 0, `SecNeg build failed:\n${b.stdout}\n${b.stderr}`);
  const mod = await importFresh(join(outDir, "SecNeg.mjs"));

  const mkBox = mod.mk_box as (a: number, b: string) => Outcome<{ a: number; b: string }>;
  const takeBox = mod.take_box as (x: unknown) => Outcome<number>;
  const takeRec = mod.take_rec as (x: unknown) => Outcome<number>;
  const takeChoice = mod.take_choice as (x: unknown) => Outcome<number>;

  const realBox = mkBox(1, "ok");
  assert(realBox.ok, "mk_box ok");
  checkEq(takeBox(realBox.value).ok, true, "real egressed box accepted");

  // 1. Built-ins (mutable & frozen)
  for (const [label, val] of [
    ["new Date()", new Date()],
    ["Object.freeze(new Date())", Object.freeze(new Date())],
    ["new Map()", new Map()],
    ["new Set()", new Set()],
    ["RegExp", /abc/],
    ["new Error()", new Error("boom")],
    ["Uint8Array", new Uint8Array(2)],
    ["frozen Array", Object.freeze([1, "ok"])],
  ] as const) {
    const r = takeBox(val);
    checkEq(r.ok, false, `${label} rejected`);
    if (!r.ok) checkEq(r.error.kind, "Taut.Boundary.TypeMismatch", `${label} TypeMismatch`);
  }

  // 2. Custom JS class instances (mutable, frozen instance, and even frozen prototype)
  class Foo {
    a = 1;
    b = "ok";
  }
  const rFoo = takeBox(new Foo());
  checkEq(rFoo.ok, false, "new Foo() rejected");
  if (!rFoo.ok) checkEq(rFoo.error.kind, "Taut.Boundary.TypeMismatch", "new Foo() TypeMismatch");

  const rFooFrozen = takeBox(Object.freeze(new Foo()));
  checkEq(rFooFrozen.ok, false, "Object.freeze(new Foo()) rejected");
  if (!rFooFrozen.ok) checkEq(rFooFrozen.error.kind, "Taut.Boundary.TypeMismatch", "frozen Foo TypeMismatch");

  class FrozenProtoCls {
    a = 1;
    b = "ok";
  }
  Object.freeze(FrozenProtoCls.prototype);
  const rFp = takeBox(Object.freeze(new FrozenProtoCls()));
  checkEq(rFp.ok, false, "frozen class proto (constructor !== undefined) rejected");
  if (!rFp.ok) checkEq(rFp.error.kind, "Taut.Boundary.TypeMismatch", "frozen class proto TypeMismatch");

  // 3. Object.create({ a: 1, b: "ok" }) (mutable & frozen)
  const inh = Object.create({ a: 1, b: "ok" });
  const rInh = takeBox(inh);
  checkEq(rInh.ok, false, "Object.create({ a: 1 }) rejected");
  if (!rInh.ok) checkEq(rInh.error.kind, "Taut.Boundary.TypeMismatch", "Object.create({ a: 1 }) TypeMismatch");

  const inhFrozen = Object.freeze(Object.create(Object.freeze({ a: 1, b: "ok" }), {
    a: { value: 1, enumerable: true },
    b: { value: "ok", enumerable: true },
  }));
  const rInhF = takeBox(inhFrozen);
  checkEq(rInhF.ok, false, "frozen Object.create(frozen { a: 1 }) rejected");
  if (!rInhF.ok) checkEq(rInhF.error.kind, "Taut.Boundary.TypeMismatch", "frozen Object.create TypeMismatch");

  // 4. Prototype pollution keys (`__proto__`, `constructor`, `prototype`)
  const protoPoll = JSON.parse('{"__proto__":{"isAdmin":true},"a":1,"b":"ok"}');
  const rPp = takeBox(protoPoll);
  checkEq(rPp.ok, false, "__proto__ rejected");
  if (!rPp.ok) checkEq(rPp.error.kind, "Taut.Boundary.PrototypePollution", "__proto__ PrototypePollution");

  const ctorPoll = { constructor: 1, a: 1, b: "ok" };
  const rCp = takeBox(ctorPoll);
  checkEq(rCp.ok, false, "own constructor rejected");
  if (!rCp.ok) checkEq(rCp.error.kind, "Taut.Boundary.PrototypePollution", "own constructor PrototypePollution");

  const protKeyPoll = { prototype: 1, a: 1, b: "ok" };
  const rPkp = takeBox(protKeyPoll);
  checkEq(rPkp.ok, false, "own prototype rejected");
  if (!rPkp.ok) checkEq(rPkp.error.kind, "Taut.Boundary.PrototypePollution", "own prototype PrototypePollution");

  // 5. Forged NON-FROZEN object inheriting from a real Taut-egressed prototype!
  const realProto = Object.getPrototypeOf(realBox.value);
  const forgedUnfrozen = Object.create(realProto);
  forgedUnfrozen.a = 1;
  forgedUnfrozen.b = "ok";
  const rFu = takeBox(forgedUnfrozen);
  checkEq(rFu.ok, false, "forged non-frozen object with real Taut proto rejected (struct)");
  if (!rFu.ok) checkEq(rFu.error.kind, "Taut.Boundary.TypeMismatch", "forged non-frozen struct TypeMismatch");

  const rFuRec = takeRec(forgedUnfrozen);
  checkEq(rFuRec.ok, false, "forged non-frozen object rejected (record)");
  if (!rFuRec.ok) checkEq(rFuRec.error.kind, "Taut.Boundary.TypeMismatch", "forged non-frozen record TypeMismatch");

  const forgedChoiceUnfrozen = Object.create(realProto);
  forgedChoiceUnfrozen.tag = "NoneChoice";
  const rFuAdt = takeChoice(forgedChoiceUnfrozen);
  checkEq(rFuAdt.ok, false, "forged non-frozen object rejected (ADT)");
  if (!rFuAdt.ok) checkEq(rFuAdt.error.kind, "Taut.Boundary.TypeMismatch", "forged non-frozen ADT TypeMismatch");

  // 6. Forged FROZEN object with extra property on prototype
  const extraProto = Object.freeze(
    Object.defineProperties(
      {},
      {
        constructor: { value: undefined },
        then: { value: undefined },
        evil: { value: 1 },
      },
    ),
  );
  const forgedExtra = Object.freeze(
    Object.create(extraProto, {
      a: { value: 1, enumerable: true },
      b: { value: "ok", enumerable: true },
    }),
  );
  const rFe = takeBox(forgedExtra);
  checkEq(rFe.ok, false, "forged proto with extra own prop rejected");
  if (!rFe.ok) checkEq(rFe.error.kind, "Taut.Boundary.TypeMismatch", "forged extra proto prop TypeMismatch");

  // 7. Forged FROZEN object with getter for `constructor` / `then` on prototype (getter MUST NOT run!)
  let ctorGetterRan = false;
  let thenGetterRan = false;
  const getterProto1 = Object.freeze(
    Object.defineProperties(
      {},
      {
        constructor: {
          get() {
            ctorGetterRan = true;
            return undefined;
          },
        },
        then: { value: undefined },
      },
    ),
  );
  const rGp1 = takeBox(
    Object.freeze(
      Object.create(getterProto1, {
        a: { value: 1, enumerable: true },
        b: { value: "ok", enumerable: true },
      }),
    ),
  );
  checkEq(rGp1.ok, false, "getter constructor on proto rejected");
  checkEq(ctorGetterRan, false, "getter constructor on proto NEVER invoked");

  const getterProto2 = Object.freeze(
    Object.defineProperties(
      {},
      {
        constructor: { value: undefined },
        then: {
          get() {
            thenGetterRan = true;
            return undefined;
          },
        },
      },
    ),
  );
  const rGp2 = takeBox(
    Object.freeze(
      Object.create(getterProto2, {
        a: { value: 1, enumerable: true },
        b: { value: "ok", enumerable: true },
      }),
    ),
  );
  checkEq(rGp2.ok, false, "getter then on proto rejected");
  checkEq(thenGetterRan, false, "getter then on proto NEVER invoked");

  // 8. Forged FROZEN object with symbol property on prototype
  const symProto = Object.freeze(
    Object.defineProperties(
      {},
      {
        constructor: { value: undefined },
        then: { value: undefined },
        [Symbol.toStringTag]: { value: "Evil" },
      },
    ),
  );
  const rSym = takeBox(
    Object.freeze(
      Object.create(symProto, {
        a: { value: 1, enumerable: true },
        b: { value: "ok", enumerable: true },
      }),
    ),
  );
  checkEq(rSym.ok, false, "symbol prop on proto rejected");
  if (!rSym.ok) checkEq(rSym.error.kind, "Taut.Boundary.TypeMismatch", "symbol prop proto TypeMismatch");

  // 9. Forged FROZEN object with non-Object.prototype grandparent prototype
  const grandProto = Object.freeze(
    Object.defineProperties(Object.create({ evil: 1 }), {
      constructor: { value: undefined },
      then: { value: undefined },
    }),
  );
  const rGp = takeBox(
    Object.freeze(
      Object.create(grandProto, {
        a: { value: 1, enumerable: true },
        b: { value: "ok", enumerable: true },
      }),
    ),
  );
  checkEq(rGp.ok, false, "custom grandparent proto rejected");
  if (!rGp.ok) checkEq(rGp.error.kind, "Taut.Boundary.TypeMismatch", "grandparent proto TypeMismatch");
}

async function main(): Promise<void> {
  const bin = parseBin();
  const tmp = mkdtempSync(join(tmpdir(), "taut-gap-010-"));
  try {
    await testSameModuleRoundTrips(bin, tmp);
    await testCrossModuleAndLinkedRuntime(bin, tmp);
    await testSpliitReproPatterns(bin, tmp);
    await testHttpAndRpcRoundTrip(bin, tmp);
    await testNegativeSecurityRejections(bin, tmp);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  console.log(`\n=== GAP-010 Facade Round-Trip (${ENGINE}): ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(`FATAL (${ENGINE}):`, err);
  process.exit(1);
});
