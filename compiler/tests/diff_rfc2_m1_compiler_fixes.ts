/**
 * Taut RFC-0002 Milestone 1 — Compiler Soundness Fixes Verification Suite
 * (`diff_rfc2_m1_compiler_fixes.ts`)
 *
 * Verifies the 3 Milestone 1 compiler soundness defects reproduced by Opus 5.6 High
 * and Astra 6.3 XHigh:
 *   1. Opus P0-7 / Astra (`R0-4`): Module-level `Ref` ban closes closure-captured `Ref`
 *      bypasses (`let c = mk()`, `{ f: mk() }`, `Holder { f: mk() }`, `mk_holder()`,
 *      `Some(mk())`, `[mk()]`, `(1, mk())`, IIFE, block `mk_ref()`, pipe `0 |> mk_from`,
 *      block `Ref.new`) across L0–L3 while keeping pure top-level `let`s (`let X = 42`,
 *      `let F = fn(x: Int) -> Int => x + 1`, `let S = make_const_struct()`) passing 100%.
 *   2. Opus P1-7 (`R0-7`): `Json.decode_string` inside lambdas (`Array.map`) and helpers
 *      without `fails` is caught cleanly as `Schema.DecodeError` inside `try/catch` and
 *      fallible functions/lambdas (sync & async) without escaping as uncaught `_TautTrap`,
 *      while genuine traps (`DivByZero`, `IndexOutOfBounds`) are never swallowed.
 *   3. Opus P0-9: `Core.Bytes.Bytes` JS boundary ingress normalizes `{ data: [97, 98] }`
 *      and `Uint8Array` into canonical `TautBytes` so `b == Core.Bytes.from_utf8("ab")`
 *      is `true` on BOTH Bun (JSC) and Node (V8), including nested structs/arrays/options,
 *      `Json.decode_string`, and struct literals.
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_rfc2_m1_compiler_fixes.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_rfc2_m1_compiler_fixes.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");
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

function runBin(bin: string, args: string[], input?: string, cwd?: string) {
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    input,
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

function typecheckStdin(bin: string, src: string): { ok: boolean; diagnostics: Array<{ code: string; message: string }> } {
  const r = runBin(bin, ["__diff-typecheck", "--stdin"], src);
  assert(r.status === 0, `__diff-typecheck crashed: ${r.stderr}`);
  return JSON.parse(r.stdout.trim()) as { ok: boolean; diagnostics: Array<{ code: string; message: string }> };
}

function createTempUpdatedStd(baseTmp: string): string {
  const stdCopy = join(baseTmp, "std_live");
  cpSync(STD_DIR, stdCopy, { recursive: true });
  const manifestPath = join(stdCopy, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    format_version: number;
    taut_spec_version: string;
    files: Array<{ path: string; sha256: string; bytes: number }>;
  };
  const files: Array<{ path: string; sha256: string; bytes: number }> = [];
  const walk = (dir: string, relPrefix: string) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      const abs = join(dir, ent.name);
      if (ent.name.startsWith(".")) continue;
      if (ent.isDirectory()) {
        walk(abs, rel);
      } else if (ent.isFile() && rel !== "manifest.json" && (rel.endsWith(".tt") || rel.endsWith(".mjs") || rel.endsWith(".d.ts"))) {
        const buf = readFileSync(abs);
        files.push({
          path: rel,
          sha256: createHash("sha256").update(buf).digest("hex"),
          bytes: buf.length,
        });
      }
    }
  };
  walk(stdCopy, "");
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  manifest.files = files;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return stdCopy;
}

async function main(): Promise<void> {
  const bin = parseBin();
  console.log(`=== RFC-0002 M1 Compiler Soundness Fixes Suite (${ENGINE}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };
  const liveStd = createTempUpdatedStd(mkTmp("taut_m1_std_"));

  try {
    // =========================================================================
    // §1. Opus P0-7 / Astra — Module-Level `Ref` Ban Closure Bypass (L0–L3)
    // =========================================================================
    {
      const mkCounterFn = `fn mk() -> (fn() -> Int) = {
  let r = Ref.new(0)
  fn() => {
    Ref.set(r, Ref.get(r) + 1)
    Ref.get(r)
  }
}`;
      const negCases: Array<[string, string]> = [
        [
          "exact_repro_L0",
          `module M1.P07L0\nlevel L0\nrealm server\n${mkCounterFn}\nlet c = mk()\npub export fn bump() -> Int = c()\n`,
        ],
        [
          "exact_repro_L1",
          `module M1.P07L1\nlevel L1\nrealm server\n${mkCounterFn}\nlet c = mk()\npub export fn bump() -> Int = c()\n`,
        ],
        [
          "exact_repro_L2",
          `module M1.P07L2\nlevel L2\nrealm server\n${mkCounterFn}\nlet c = mk()\npub export fn bump() -> Int = c()\n`,
        ],
        [
          "exact_repro_L3",
          `module M1.P07L3\nlevel L3\nrealm server\n${mkCounterFn}\nlet c = mk()\npub export fn bump() -> Int = c()\n`,
        ],
        [
          "record_wrapped_mk",
          `module M1.P07Rec\nlevel L1\nrealm server\n${mkCounterFn}\nlet c = { f: mk() }\npub export fn bump() -> Int = c.f()\n`,
        ],
        [
          "struct_wrapped_mk",
          `module M1.P07Struct\nlevel L1\nrealm server\npub struct Box { f: fn() -> Int }\n${mkCounterFn}\nlet c = Box { f: mk() }\npub export fn bump() -> Int = c.f()\n`,
        ],
        [
          "fn_returning_struct_with_fn",
          `module M1.P07StructRet\nlevel L1\nrealm server\npub struct Box { f: fn() -> Int }\nfn mk_box() -> Box = {\n  let r = Ref.new(0)\n  Box { f: fn() => {\n    Ref.set(r, Ref.get(r) + 1)\n    Ref.get(r)\n  } }\n}\nlet c = mk_box()\npub export fn bump() -> Int = c.f()\n`,
        ],
        [
          "tuple_wrapped_mk",
          `module M1.P07Tup\nlevel L1\nrealm server\n${mkCounterFn}\nlet c = (1, mk())\npub export fn bump() -> Int = c.1()\n`,
        ],
        [
          "option_wrapped_mk",
          `module M1.P07Opt\nlevel L1\nrealm server\npub type Opt(a) = | None | Some(a)\n${mkCounterFn}\nlet c = Opt.Some(mk())\n`,
        ],
        [
          "array_wrapped_mk",
          `module M1.P07Arr\nlevel L1\nrealm server\n${mkCounterFn}\nlet c = [mk()]\n`,
        ],
        [
          "block_scoped_ref_closure",
          `module M1.P07BlkRef\nlevel L1\nrealm server\nlet c = {\n  let r = Ref.new(0)\n  fn() => {\n    Ref.set(r, Ref.get(r) + 1)\n    Ref.get(r)\n  }\n}\npub export fn bump() -> Int = c()\n`,
        ],
        [
          "iife_ref_closure",
          `module M1.P07Iife\nlevel L1\nrealm server\nlet c = (fn() => {\n  let r = Ref.new(0)\n  fn() => {\n    Ref.set(r, Ref.get(r) + 1)\n    Ref.get(r)\n  }\n})()\npub export fn bump() -> Int = c()\n`,
        ],
        [
          "block_calling_mk_ref",
          `module M1.P07BlkMkRef\nlevel L1\nrealm server\nfn mk_ref() -> Ref(Int) = Ref.new(0)\nlet c = {\n  let r = mk_ref()\n  fn() => {\n    Ref.set(r, Ref.get(r) + 1)\n    Ref.get(r)\n  }\n}\npub export fn bump() -> Int = c()\n`,
        ],
        [
          "block_wrapping_mk_call",
          `module M1.P07BlkWrapMk\nlevel L1\nrealm server\n${mkCounterFn}\nlet c = {\n  let f = mk()\n  fn() => f()\n}\npub export fn bump() -> Int = c()\n`,
        ],
        [
          "pipe_mk_counter",
          `module M1.P07Pipe\nlevel L1\nrealm server\nfn mk_from(start: Int) -> (fn() -> Int) = {\n  let r = Ref.new(start)\n  fn() => {\n    Ref.set(r, Ref.get(r) + 1)\n    Ref.get(r)\n  }\n}\nlet c = 0 |> mk_from\npub export fn bump() -> Int = c()\n`,
        ],
        [
          "lambda_body_ref_new_in_top_level_let",
          `module M1.P07LamRefNew\nlevel L1\nrealm server\nlet f = fn() -> Int => {\n  let r = Ref.new(0)\n  Ref.get(r)\n}\n`,
        ],
      ];

      for (const [name, src] of negCases) {
        const res = typecheckStdin(bin, src);
        check(
          !res.ok && res.diagnostics.some((d) => d.code === "MissingCapability"),
          `§1 '${name}' MUST be rejected with MissingCapability, got ${JSON.stringify(res.diagnostics)}`,
        );
      }

      // Positive: legitimate pure top-level constant `let`s compile AND execute cleanly!
      const posProj = mkTmp("taut_m1_pure_lets_");
      const posOut = join(posProj, "out");
      writeProjFile(
        posProj,
        "src/App/PureLets.tt",
        `module App.PureLets
level L1
realm server

pub type Opt(a) =
  | None
  | Some(a)

pub struct Point {
  x: Int,
  y: Int,
}

fn make_const_struct() -> Point = Point { x: 10, y: 20 }
fn add_two(n: Int) -> Int = n + 2

let x_val = 42
let f_inc = fn(x: Int) -> Int => x + 1
let g_ref = add_two
let s_pt = make_const_struct()
let opt_fn: Opt(fn(Int) -> Int) = Opt.Some(fn(x: Int) -> Int => x * 3)
let rec_fn = { f: fn(x: Int) -> Int => x - 5, k: 7 }

pub export fn run_pure_lets() -> Int = {
  let opt_v = match opt_fn {
    Opt.Some(h) => h(4),
    Opt.None => 0,
  }
  x_val + f_inc(1) + g_ref(3) + s_pt.x + s_pt.y + opt_v + rec_fn.f(rec_fn.k)
}
`,
      );
      const bp = runBin(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "build", "--js", "--no-cache", posProj, "--out", posOut]);
      check(bp.status === 0, `§1 positive pure top-level lets build failed: ${bp.stdout}\n${bp.stderr}`);
      if (bp.status === 0) {
        const mod = await import(pathToFileURL(join(posOut, "App.PureLets.mjs")).href);
        const r = mod.run_pure_lets();
        // 42 + 2 + 5 + 10 + 20 + 12 + 2 = 93
        check(r.ok && r.value === 93, `§1 run_pure_lets expected 93, got ${JSON.stringify(r)}`);
      }
      console.log(`  [§1] Opus P0-7 / Astra module-level Ref closure ban (${negCases.length} neg + pure lets OK, ${ENGINE}): OK`);
    }

    // =========================================================================
    // §2. Opus P1-7 (`R0-7`) — `Json.decode_string` Inside Lambdas & Helpers
    // =========================================================================
    {
      const proj = mkTmp("taut_m1_p17_jdec_");
      const out = join(proj, "out");
      writeProjFile(
        proj,
        "src/App/JsonLambdaHelper.tt",
        `module App.JsonLambdaHelper
level L1
realm server

import Core.Array

pub struct User {
  id: Int,
  name: Text,
}

pub error AppErr = | Other

fn decode_user_helper(raw: Text) -> User =
  Json.decode_string(User.schema, raw)

fn decode_batch_helper(raws: Array(Text)) -> Array(User) =
  Array.map(raws, fn(r) => decode_user_helper(raw: r))

pub export fn try_map_decode(raws: Array(Text)) -> Array(User) = {
  try {
    Array.map(raws, fn(r) => Json.decode_string(User.schema, r))
  } catch {
    _ => [],
  }
}

pub export fn try_helper_decode(raw: Text) -> Int = {
  try {
    decode_user_helper(raw: raw).id
  } catch {
    _ => -1,
  }
}

pub export fn try_nested_helper_batch(raws: Array(Text)) -> Int = {
  try {
    Array.len(decode_batch_helper(raws: raws))
  } catch {
    _ => -2,
  }
}

pub export fn try_async_map_decode(raws: Array(Text)) -> Int uses { Async } = {
  try {
    let _ = Scope.sleep(1).await
    Array.len(Array.map(raws, fn(r) => Json.decode_string(User.schema, r)))
  } catch {
    _ => -3,
  }
}

pub export fn fails_map_decode(raws: Array(Text)) -> Array(User) fails AppErr =
  Array.map(raws, fn(r) => Json.decode_string(User.schema, r))

pub export fn fails_helper_decode(raw: Text) -> User fails AppErr =
  decode_user_helper(raw: raw)

pub export fn fails_async_helper_decode(raw: Text) -> User uses { Async } fails AppErr = {
  let _ = Scope.sleep(1).await
  decode_user_helper(raw: raw)
}

pub export fn fails_fallible_lambda_helper(raws: Array(Text)) -> Int fails AppErr = {
  let cb: fn(Text) -> User fails AppErr = fn(r) => decode_user_helper(raw: r)
  let us = Array.try_map(raws, cb)?
  Array.len(us)
}

pub export fn try_does_not_swallow_div_zero(x: Int) -> Int = {
  try {
    10 / x
  } catch {
    _ => -999,
  }
}

pub export fn uncaught_raw_decode(raw: Text) -> User =
  Json.decode_string(User.schema, raw)
`,
      );
      const b = runBin(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "build", "--js", "--no-cache", proj, "--out", out]);
      check(b.status === 0, `§2 P1-7 build failed: ${b.stdout}\n${b.stderr}`);
      assert(b.status === 0, "Cannot continue without §2 build");

      const mod = await import(pathToFileURL(join(out, "App.JsonLambdaHelper.mjs")).href);
      const u1 = JSON.stringify({ id: 1, name: "Ada" });
      const u2 = JSON.stringify({ id: 2, name: "Lin" });

      // Valid paths
      const mOk = mod.try_map_decode([u1, u2]);
      check(mOk.ok && mOk.value.length === 2 && mOk.value[1].name === "Lin", `§2a valid map decode: ${JSON.stringify(mOk)}`);
      check(mod.try_helper_decode(u1).value === 1, "§2a valid helper decode");
      check(mod.try_nested_helper_batch([u1, u2]).value === 2, "§2a valid nested batch decode");
      const amOk = await mod.try_async_map_decode([u1]);
      check(amOk.ok && amOk.value === 1, `§2a valid async map decode: ${JSON.stringify(amOk)}`);

      // Invalid JSON ("zz" & schema violation) inside Array.map lambda & helpers — ZERO uncaught _TautTrap!
      for (const bad of ["zz", '{"id":"nope","name":"Ada"}', '{"id":1,"name":"Ada","extra":true}']) {
        const rm = mod.try_map_decode([u1, bad]);
        check(rm.ok && Array.isArray(rm.value) && rm.value.length === 0, `§2b try_map_decode(${bad}) caught cleanly: ${JSON.stringify(rm)}`);

        const rh = mod.try_helper_decode(bad);
        check(rh.ok && rh.value === -1, `§2b try_helper_decode(${bad}) caught cleanly: ${JSON.stringify(rh)}`);

        const rnb = mod.try_nested_helper_batch([u1, bad]);
        check(rnb.ok && rnb.value === -2, `§2b try_nested_helper_batch(${bad}) caught cleanly: ${JSON.stringify(rnb)}`);

        const ram = await mod.try_async_map_decode([u1, bad]);
        check(ram.ok && ram.value === -3, `§2b try_async_map_decode(${bad}) caught cleanly: ${JSON.stringify(ram)}`);

        const fm = mod.fails_map_decode([u1, bad]);
        check(!fm.ok && fm.error?.kind === "Schema.DecodeError", `§2b fails_map_decode(${bad}) returns Schema.DecodeError: ${JSON.stringify(fm)}`);

        const fh = mod.fails_helper_decode(bad);
        check(!fh.ok && fh.error?.kind === "Schema.DecodeError", `§2b fails_helper_decode(${bad}) returns Schema.DecodeError: ${JSON.stringify(fh)}`);

        const fah = await mod.fails_async_helper_decode(bad);
        check(!fah.ok && fah.error?.kind === "Schema.DecodeError", `§2b fails_async_helper_decode(${bad}) returns Schema.DecodeError: ${JSON.stringify(fah)}`);

        const rfl = mod.fails_fallible_lambda_helper([u1, bad]);
        check(!rfl.ok && rfl.error?.kind === "Schema.DecodeError", `§2b fails_fallible_lambda_helper(${bad}) returns Schema.DecodeError: ${JSON.stringify(rfl)}`);
      }

      // Genuine trap (DivByZero) is NEVER swallowed by try/catch!
      let divTrapped = false;
      try {
        mod.try_does_not_swallow_div_zero(0);
      } catch (e: unknown) {
        divTrapped = (e as { name?: string; kind?: string })?.name === "TautTrap" && (e as { kind?: string })?.kind === "DivByZero";
      }
      check(divTrapped, "§2c genuine DivByZero trap must NOT be swallowed by try/catch");

      // Direct non-fails, non-try/catch export still throws JsonDecodeError (frozen Phase 6A parity)
      let rawTrapped = false;
      try {
        mod.uncaught_raw_decode("zz");
      } catch (e: unknown) {
        rawTrapped = (e as { name?: string; kind?: string })?.name === "TautTrap" && (e as { kind?: string })?.kind === "JsonDecodeError";
      }
      check(rawTrapped, "§2d direct non-fails export uncaught_raw_decode still traps JsonDecodeError");

      console.log(`  [§2] Opus P1-7 catchable Json.decode_string in lambdas & helpers (${ENGINE}): OK`);
    }

    // =========================================================================
    // §3. Opus P0-9 — `Core.Bytes.Bytes` JS Boundary Ingress Normalization
    // =========================================================================
    {
      const proj = mkTmp("taut_m1_p09_bytes_");
      const out = join(proj, "out");
      writeProjFile(proj, "taut.toml", `[package]\nname = "m1_p09_bytes"\nversion = "0.1.0"\n`);
      writeProjFile(
        proj,
        "src/App/BytesEq.tt",
        `module App.BytesEq
level L1
realm server

import Core.Array
import Core.Bytes
import Core.Option

pub struct Packet {
  label: Text,
  payload: Core.Bytes.Bytes,
}

pub export fn eq_ab(b: Core.Bytes.Bytes) -> Bool =
  b == Core.Bytes.from_utf8(s: "ab")

pub export fn eq_empty(b: Core.Bytes.Bytes) -> Bool =
  b == Core.Bytes.from_utf8(s: "")

pub export fn eq_packet_ab(p: Packet) -> Bool =
  p.payload == Core.Bytes.from_utf8(s: "ab")

pub export fn eq_opt_ab(ob: Option(Core.Bytes.Bytes)) -> Bool = match ob {
  Option.Some(b) => b == Core.Bytes.from_utf8(s: "ab"),
  Option.None => false,
}

pub export fn eq_arr_ab(bs: Array(Core.Bytes.Bytes)) -> Bool =
  Array.all(bs, fn(b) => b == Core.Bytes.from_utf8(s: "ab"))

pub export fn eq_struct_lit_ab() -> Bool = {
  let b = Core.Bytes.Bytes { data: [97, 98] }
  b == Core.Bytes.from_utf8(s: "ab")
}

pub export fn eq_json_decoded_ab(raw: Text) -> Bool =
  Json.decode_string(Core.Bytes.Bytes.schema, raw) == Core.Bytes.from_utf8(s: "ab")

pub export fn echo_bytes(b: Core.Bytes.Bytes) -> Core.Bytes.Bytes = b

pub export fn bytes_len(b: Core.Bytes.Bytes) -> Int = Core.Bytes.len(b: b)
`,
      );
      const b = runBin(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "build", "--js", "--no-cache", proj, "--out", out]);
      check(b.status === 0, `§3 P0-9 build failed: ${b.stdout}\n${b.stderr}`);
      assert(b.status === 0, "Cannot continue without §3 build");
      cpSync(join(STD_DIR, "runtime/_taut_bytes.mjs"), join(out, "_taut_bytes.mjs"));

      const mod = await import(pathToFileURL(join(out, "App.BytesEq.mjs")).href);

      // Exact Opus P0-9 reproducer: `{ data: [97, 98] } == Bytes.from_utf8("ab")` MUST be `true`!
      const rEq = mod.eq_ab({ data: [97, 98] });
      check(rEq.ok && rEq.value === true, `§3a eq_ab({ data: [97, 98] }) MUST be true, got ${JSON.stringify(rEq)}`);

      const rNeq = mod.eq_ab({ data: [97, 99] });
      check(rNeq.ok && rNeq.value === false, `§3a eq_ab({ data: [97, 99] }) MUST be false, got ${JSON.stringify(rNeq)}`);

      const rEmp = mod.eq_empty({ data: [] });
      check(rEmp.ok && rEmp.value === true, `§3a eq_empty({ data: [] }) MUST be true, got ${JSON.stringify(rEmp)}`);

      // Direct Uint8Array boundary ingress also normalizes to canonical TautBytes!
      const u8 = new Uint8Array([97, 98]);
      const rU8 = mod.eq_ab(u8);
      check(rU8.ok && rU8.value === true, `§3b eq_ab(new Uint8Array([97, 98])) MUST be true, got ${JSON.stringify(rU8)}`);
      const rU8Len = mod.bytes_len(u8);
      check(rU8Len.ok && rU8Len.value === 2, `§3b bytes_len(u8) expected 2, got ${JSON.stringify(rU8Len)}`);
      const rU8Empty = mod.eq_empty(new Uint8Array(0));
      check(rU8Empty.ok && rU8Empty.value === true, `§3b eq_empty(new Uint8Array(0)) MUST be true`);

      // Nested struct, Option, and Array containing Core.Bytes.Bytes
      const rPkt = mod.eq_packet_ab({ label: "p1", payload: { data: [97, 98] } });
      check(rPkt.ok && rPkt.value === true, `§3c eq_packet_ab({ data }) MUST be true, got ${JSON.stringify(rPkt)}`);
      const rPktU8 = mod.eq_packet_ab({ label: "p2", payload: new Uint8Array([97, 98]) });
      check(rPktU8.ok && rPktU8.value === true, `§3c eq_packet_ab(Uint8Array) MUST be true, got ${JSON.stringify(rPktU8)}`);

      const rOpt = mod.eq_opt_ab({ tag: "Some", value: { data: [97, 98] } });
      check(rOpt.ok && rOpt.value === true, `§3c eq_opt_ab({ data }) MUST be true, got ${JSON.stringify(rOpt)}`);

      const rArr = mod.eq_arr_ab([{ data: [97, 98] }, new Uint8Array([97, 98])]);
      check(rArr.ok && rArr.value === true, `§3c eq_arr_ab mixed MUST be true, got ${JSON.stringify(rArr)}`);

      // Struct literal & Json.decode_string
      const rLit = mod.eq_struct_lit_ab();
      check(rLit.ok && rLit.value === true, `§3d Bytes { data: [97, 98] } == Bytes.from_utf8("ab") MUST be true`);
      const rJd = mod.eq_json_decoded_ab('{"data":[97,98]}');
      check(rJd.ok && rJd.value === true, `§3d Json.decode_string(Bytes.schema, '{"data":[97,98]}') == Bytes.from_utf8("ab") MUST be true`);

      // Egress round-trip + invalid byte rejection preserved
      const rEcho = mod.echo_bytes({ data: [97, 98] });
      check(rEcho.ok && JSON.stringify(rEcho.value.data) === "[97,98]", `§3e echo_bytes round-trip: ${JSON.stringify(rEcho)}`);
      const rBadHi = mod.eq_ab({ data: [256] });
      check(!rBadHi.ok, `§3e byte 256 must still fail boundary check: ${JSON.stringify(rBadHi)}`);
      const rBadLo = mod.eq_ab({ data: [-1] });
      check(!rBadLo.ok, `§3e byte -1 must still fail boundary check: ${JSON.stringify(rBadLo)}`);

      console.log(`  [§3] Opus P0-9 Core.Bytes boundary ingress normalization ({ data } + Uint8Array, ${ENGINE}): OK`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\nSummary (${ENGINE}): ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
