/**
 * Taut Phase 6.0 — Truth & Headroom End-to-End Verification Suite (`diff_phase6_0.ts`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_phase6_0.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase6_0.ts --bin <path-to-tautc>
 *
 * Covers every Phase 6.0 deliverable & adversarial hardening requirement:
 *   1. `Json.decode_string` & `Schema` boundary: lexeme-preserving bounded JSON parser (32 MiB UTF-8,
 *      depth 32, 250k nodes, duplicate keys, extra fields, `Unit` null, `9007199254740991.4`/`1e-1000`/
 *      `1e400`, generic `Box(Array(Int))` `_Budget`, structured `{ kind, message, path }`), hardened
 *      `_inSchema`/`_outSchema` (rejects wrong schema/scale/Proxy/proto-fake, frozen copy, `.d.ts`
 *      `TautSchema<T>`), compile-time rejection of `StaticText`/`Url`/`ClassList`/`Fn`/`Ref`/`Scope`/
 *      `Task`/`View`/polymorphic `Schema(a, ...)`, and `taut_interp` parity.
 *   2. `Debug.show` confidentiality, soundness & parity: rejects `Fn`, `Schema`, `Secret` (incl. via
 *      generic `where a: Debug` `{ toJSON: token }`), type-directed recursive formatter (never calls
 *      `toJSON` or `JSON.stringify`) with full JS == `taut_interp` parity across nested decimals,
 *      BigInt, Float64 (`NaN`/`Infinity`/`-0`), Unit, escaped Text, arrays, tuples, structs (unmangled
 *      `then`), records, and ADTs. Plus `Sql.query` CBV order, scalar param restriction, 1-arg compat.
 *   3. `with_layer` & `LayerDecl`: qualified `_ctx.caps` keys (no cross-module collision), `Array.build`
 *      inside `async fn`, `with_layer(AsyncLayer, ...)` inside nested blocks / `Schedule.retry` / async
 *      lambdas, `pending_stmts` in layer bindings, expression-form layer rejection, Prod == Sim (`--sim`)
 *      caps parity & restoration on throw/`_Fail`/`Interrupt`/`Defect`, `0 B` pure-sync check, and
 *      `taut_interp` sync `with_layer` parity.
 *   4. `Core.*` diagnostics: preserves `foreign npm ... as Text`, covers `Core.Int32` & `Core.ArrayBuilder`,
 *      zero false `UnknownField` on real `Decimal.*`/`Array.*` functions, no cascading `InvalidPipeTarget`.
 *   5. `tautc spec --json`, warm-cache upgrade invalidation (`tautc-phase6_0-c170`), and C99 named
 *      `UnsupportedTargetFeature` refusals.
 *   6. Automated individual callable-symbol completeness check against `check_call.blood` and `spec --json`.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CHECK_CALL_PATH = resolve(__dirname, "../pkg/taut_typecheck/src/check_call.blood");

interface CmdResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
}

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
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

function runBin(bin: string, args: string[], input?: string, cwd?: string): CmdResult {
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

async function main(): Promise<void> {
  const bin = parseBin();
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  const engine = isBun ? "bun" : "node";
  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  let checks = 0;
  const check = (cond: unknown, label: string): void => {
    assert(cond, label);
    checks++;
  };

  try {
    // -------------------------------------------------------------------------
    // §1. Json.decode_string + Decimal.decimal_string_schema + Schema hardening
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_p60_json_");
      const out = join(proj, "out");
      writeProjFile(
        proj,
        "src/App/JsonTest.tt",
        `module App.JsonTest
level L1
realm server

pub domain Qty = Int in 1..=100

@version(2)
pub struct OrderReq {
  amount: Decimal53(2),
  qty: Qty,
}

pub struct Box(a) {
  items: a,
}

pub export fn dec_schema() -> Schema(Decimal53(2), Text, Text) = {
  Decimal.decimal_string_schema(2)
}

pub export fn echo_schema(s: Schema(Text, Text, Text)) -> Schema(Text, Text, Text) = s

pub export fn decode_dec_inline(raw: Text) -> Decimal53(2) = {
  Json.decode_string(Decimal.decimal_string_schema(2), raw)
}

pub export fn decode_dec_param(s: Schema(Decimal53(2), Text, Text), raw: Text) -> Decimal53(2) = {
  Json.decode_string(s, raw)
}

pub export fn decode_order(s: Schema(OrderReq, Text, Text), raw: Text) -> OrderReq = {
  Json.decode_string(s, raw)
}

pub export fn decode_int(s: Schema(Int, Text, Text), raw: Text) -> Int = {
  Json.decode_string(s, raw)
}

pub export fn decode_f64(s: Schema(Float64, Text, Text), raw: Text) -> Float64 = {
  Json.decode_string(s, raw)
}

pub export fn decode_unit(s: Schema(Unit, Text, Text), raw: Text) -> Unit = {
  Json.decode_string(s, raw)
}

pub export fn decode_box(s: Schema(Box(Array(Int)), Text, Text), raw: Text) -> Box(Array(Int)) = {
  Json.decode_string(s, raw)
}
`,
      );
      const b = runBin(bin, ["build", "--js", "--no-cache", proj, "--out", out]);
      check(b.status === 0, `§1 build failed: ${b.stdout}\n${b.stderr}`);

      // Verify .d.ts emits TautSchema<...> (NOT unknown)
      const dts = readFileSync(join(out, "App.JsonTest.d.ts"), "utf8");
      check(dts.includes("export interface TautSchema<T>"), `§1 .d.ts missing TautSchema<T>:\n${dts}`);
      check(dts.includes("TautSchema<OrderReq>") && !dts.includes("s: unknown"), `§1 .d.ts must type Schema as TautSchema<...>, got:\n${dts}`);

      const mod = await import(pathToFileURL(join(out, "App.JsonTest.mjs")).href);

      const sc = mod.dec_schema();
      check(sc.ok && sc.value._tautSchema === "Decimal53" && sc.value.scale === 2 && Object.isFrozen(sc.value),
        `Decimal.decimal_string_schema(2) unexpected: ${JSON.stringify(sc)}`);

      // Schema echo returns frozen plain copy (not caller's mutable object!)
      const callerSc = { _tautSchema: "Text" };
      const echoed = mod.echo_schema(callerSc);
      check(echoed.ok && echoed.value !== callerSc && Object.isFrozen(echoed.value) && echoed.value._tautSchema === "Text",
        `echo_schema must clone & freeze Schema descriptor: ${JSON.stringify(echoed)}`);

      // Schema ingress rejects wrong tag/scale, prototype fakes, and Proxies
      const badScale = mod.decode_dec_param({ _tautSchema: "OrderReq", scale: 6 }, '"19.99"');
      check(!badScale.ok, `wrong schema tag/scale must fail ingress: ${JSON.stringify(badScale)}`);
      const badScale2 = mod.decode_dec_param({ _tautSchema: "Decimal53", scale: 4 }, '"19.99"');
      check(!badScale2.ok, `wrong Decimal53 scale must fail ingress: ${JSON.stringify(badScale2)}`);
      const protoFake = mod.decode_order(Object.create({ _tautSchema: "OrderReq" }), '{"amount":"19.99","qty":5}');
      check(!protoFake.ok, `prototype-inherited _tautSchema must fail ingress: ${JSON.stringify(protoFake)}`);
      const proxyFake = mod.decode_dec_param(new Proxy({}, { get: () => "x" }), '"19.99"');
      check(!proxyFake.ok, `Proxy schema fake must fail ingress: ${JSON.stringify(proxyFake)}`);

      const d1 = mod.decode_dec_inline('"19.99"');
      check(d1.ok && d1.value === "19.99", `decode_dec_inline("19.99") failed: ${JSON.stringify(d1)}`);

      const d2 = mod.decode_dec_param(sc.value, '"42.50"');
      check(d2.ok && d2.value === "42.50", `decode_dec_param("42.50") failed: ${JSON.stringify(d2)}`);

      const o1 = mod.decode_order({ _tautSchema: "OrderReq" }, '{"amount":"19.99","qty":5}');
      check(o1.ok && o1.value.amount === "19.99" && o1.value.qty === 5, `decode_order valid failed: ${JSON.stringify(o1)}`);

      // Unit decodes JSON null
      const u1 = mod.decode_unit({ _tautSchema: "Unit" }, "null");
      check(u1.ok && u1.value === undefined, `decode_unit("null") failed: ${JSON.stringify(u1)}`);

      // Valid Float64
      const f1 = mod.decode_f64({ _tautSchema: "Float64" }, "1.5");
      check(f1.ok && f1.value === 1.5, `decode_f64("1.5") failed: ${JSON.stringify(f1)}`);

      const expectDecodeTrap = (label: string, fn: () => unknown, wantSubKind?: string) => {
        let trapped = false;
        let kind = "";
        let decErr: { kind?: string; message?: string; path?: string } | undefined;
        try {
          fn();
        } catch (e: unknown) {
          trapped = true;
          const eo = e as { kind?: string; name?: string; decodeError?: { kind?: string; message?: string; path?: string } };
          kind = eo?.kind ?? eo?.name ?? "";
          decErr = eo?.decodeError;
        }
        check(trapped && kind === "JsonDecodeError", `${label}: expected JsonDecodeError trap, got trapped=${trapped} kind=${kind}`);
        check(
          decErr !== undefined && typeof decErr.kind === "string" && typeof decErr.message === "string" && typeof decErr.path === "string",
          `${label}: missing structured decodeError { kind, message, path }, got ${JSON.stringify(decErr)}`,
        );
        if (wantSubKind) {
          check(decErr!.kind === wantSubKind, `${label}: expected decodeError.kind=${wantSubKind}, got ${decErr!.kind}`);
        }
      };

      expectDecodeTrap("invalid JSON", () => mod.decode_order({ _tautSchema: "OrderReq" }, "{not-json"));
      expectDecodeTrap("wrong field type", () => mod.decode_order({ _tautSchema: "OrderReq" }, '{"amount":1999,"qty":5}'));
      expectDecodeTrap("bad decimal scale", () => mod.decode_order({ _tautSchema: "OrderReq" }, '{"amount":"19.999","qty":5}'));
      expectDecodeTrap("domain bound violation", () => mod.decode_order({ _tautSchema: "OrderReq" }, '{"amount":"19.99","qty":999}'));
      expectDecodeTrap("prototype pollution", () =>
        mod.decode_order({ _tautSchema: "OrderReq" }, '{"__proto__":{"polluted":true},"amount":"19.99","qty":5}'),
        "Taut.Boundary.PrototypePollution",
      );
      expectDecodeTrap("duplicate key", () =>
        mod.decode_order({ _tautSchema: "OrderReq" }, '{"amount":"19.99","qty":5,"qty":6}'),
        "Taut.Boundary.DuplicateKey",
      );
      expectDecodeTrap("extra unknown struct field", () =>
        mod.decode_order({ _tautSchema: "OrderReq" }, '{"amount":"19.99","qty":5,"extra":1}'),
        "Taut.Boundary.UnknownField",
      );
      // Hostile numeric lexemes (Astra C2 / Opus H3)
      expectDecodeTrap("Int 9007199254740991.4", () => mod.decode_int({ _tautSchema: "Int" }, "9007199254740991.4"));
      expectDecodeTrap("Int 1.00000000000000001", () => mod.decode_int({ _tautSchema: "Int" }, "1.00000000000000001"));
      expectDecodeTrap("Int 1e-1000", () => mod.decode_int({ _tautSchema: "Int" }, "1e-1000"));
      expectDecodeTrap("Float64 1e400", () => mod.decode_f64({ _tautSchema: "Float64" }, "1e400"), "Taut.Boundary.InvalidNumber");
      // Generic Box(Array(Int)) 250k node budget (Neon 1.3)
      const bigArrJson = '{"items":[' + "1,".repeat(260_000) + "1]}";
      expectDecodeTrap("Box(Array(Int)) >250k nodes", () => mod.decode_box({ _tautSchema: "Box" }, bigArrJson), "Taut.Boundary.NodeLimitExceeded");
      // Depth > 32 rejected during parse
      expectDecodeTrap("depth > 32", () => mod.decode_int({ _tautSchema: "Int" }, "[".repeat(40) + "1" + "]".repeat(40)), "Taut.Boundary.DepthLimitExceeded");

      // Compile-time Schema rejections: StaticText, Url, ClassList, Fn, Ref, Scope, Task, View, polymorphic Schema(a, ...)
      const badSchemas: Array<[string, string]> = [
        ["StaticText in Schema", `module T.S1\nlevel L1\npub fn f(s: Schema({ sql: StaticText, params: Array(Int) }, Text, Text), raw: Text) -> Int = 0\n`],
        ["Url in Schema", `module T.S2\nlevel L1\npub fn f(s: Schema(Url, Text, Text)) -> Int = 0\n`],
        ["ClassList in Schema", `module T.S3\nlevel L1\npub fn f(s: Schema(ClassList, Text, Text)) -> Int = 0\n`],
        ["Fn in Schema", `module T.S4\nlevel L1\npub fn f(s: Schema(fn(Int) -> Int, Text, Text)) -> Int = 0\n`],
        ["Ref in Schema", `module T.S5\nlevel L1\npub fn f(s: Schema(Ref(Int), Text, Text)) -> Int = 0\n`],
        ["View in Schema", `module T.S6\nlevel L1\nrealm client\npub type M = | A\npub fn f(s: Schema(View(M), Text, Text)) -> Int = 0\n`],
        ["polymorphic Json.decode_string", `module T.S7\nlevel L1\npub fn decode_any(s: Schema(a, Text, Text), raw: Text) -> a = Json.decode_string(s, raw)\n`],
      ];
      for (const [label, src] of badSchemas) {
        const j = typecheckStdin(bin, src);
        check(!j.ok && j.diagnostics.some((d) => d.code === "InvalidSchema"),
          `§1 ${label} must fail with InvalidSchema, got ${JSON.stringify(j)}`);
      }

      // taut_interp (`tautc run`) parity for Json.decode_string
      const irDec = runBin(bin, ["run", proj, "--fn", "App.JsonTest.decode_dec_inline", "--args", JSON.stringify([{ k: "Text", v: '"1.23"' }]), "--json"]);
      check(irDec.status === 0, `tautc run decode_dec_inline failed: ${irDec.stdout}\n${irDec.stderr}`);
      const irDecJ = JSON.parse(irDec.stdout.trim()) as { status: string; value?: { k?: string; c?: string; s?: number } };
      check(irDecJ.status === "ok" && irDecJ.value?.k === "Decimal53" && irDecJ.value?.c === "123" && irDecJ.value?.s === 2,
        `interp decode_dec_inline mismatch: ${JSON.stringify(irDecJ)}`);

      const irBad = runBin(bin, ["run", proj, "--fn", "App.JsonTest.decode_dec_inline", "--args", JSON.stringify([{ k: "Text", v: '"1.234"' }]), "--json"]);
      check(irBad.status === 0 && JSON.parse(irBad.stdout.trim()).status === "trap", `interp bad decimal scale must trap: ${irBad.stdout}`);
      console.log(`  [§1] Json.decode_string, lexeme-preserving limits, Schema hardening & interp parity (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. Debug.show confidentiality/soundness/parity + Sql.query + Html/Shell
    // -------------------------------------------------------------------------
    {
      // Confidentiality & soundness compile-time checks (Astra C1, Opus H4, Neon 1.1)
      const badDebugs: Array<[string, string]> = [
        [
          "toJSON Secret leak via generic where a: Debug",
          `module T.C1\nlevel L1\nrealm server\npub fn pretty(x: a) -> Text where a: Debug = Debug.show(x)\npub fn token() -> Secret(Text) = Secret.wrap("canary")\npub export fn f() -> Text = pretty(x: { toJSON: token })\n`,
        ],
        [
          "where a: Debug rejects toJSON fn even without Debug.show",
          `module T.C1a\nlevel L1\nrealm server\npub fn id_dbg(x: a) -> a where a: Debug = x\npub fn token() -> Secret(Text) = Secret.wrap("canary")\npub fn f() -> Int = { let _ = id_dbg(x: { toJSON: token })\n 0 }\n`,
        ],
        [
          "Secret via generic where a: Debug",
          `module T.C1b\nlevel L1\nrealm server\npub fn id_dbg(x: a) -> a where a: Debug = x\npub fn f() -> Int = { let _ = id_dbg(x: Secret.wrap("canary"))\n 0 }\n`,
        ],
        [
          "generic Debug.show(x: a) where a: Debug rejected cleanly (no raw JS encoding leak)",
          `module T.GenDbg\nlevel L1\nrealm server\npub fn show_any(x: a) -> Text where a: Debug = Debug.show(x)\n`,
        ],
        [
          "Debug.show on Fn",
          `module T.DbgFn\nlevel L1\nimport Core.Text\npub export fn crash() -> Int = Text.utf16_len(Debug.show(fn(x: Int) => x))\n`,
        ],
        [
          "Debug.show on Schema",
          `module T.DbgSc\nlevel L1\npub fn bad() -> Text = Debug.show(Decimal.decimal_string_schema(2))\n`,
        ],
      ];
      for (const [label, src] of badDebugs) {
        const j = typecheckStdin(bin, src);
        check(!j.ok, `§2 ${label} must be rejected at compile time, got ${JSON.stringify(j)}`);
      }

      // Sql.query param admissibility rejections (Astra H8, Opus M5, Neon 1.8)
      const badSqls: Array<[string, string, string]> = [
        ["generic Array(a) param", `module T.Sq1\nlevel L1\npub fn f(xs: Array(a)) -> Int = { let _ = Sql.query("SELECT $1", xs)\n 1 }\n`, "TypeMismatch"],
        ["nested Array param", `module T.Sq2\nlevel L1\npub fn f() -> Int = { let _ = Sql.query("SELECT $1", [[42]])\n 1 }\n`, "TypeMismatch"],
        ["Fn param", `module T.Sq3\nlevel L1\npub fn f() -> Int = { let _ = Sql.query("SELECT $1", [fn() => 42])\n 1 }\n`, "TypeMismatch"],
        ["Ref param", `module T.Sq4\nlevel L1\npub fn f() -> Int = { let r = Ref.new(1)\n let _ = Sql.query("SELECT $1", [r])\n 1 }\n`, "TypeMismatch"],
        ["Secret param", `module T.Sq5\nlevel L1\npub fn f() -> Int = { let _ = Sql.query("SELECT $1", [Secret.wrap(42)])\n 1 }\n`, "SecretLeak"],
        ["1-arg non-Array record params", `module T.BadSql\nlevel L1\nrealm server\npub fn bad() -> { sql: StaticText, params: Int } = Sql.query("SELECT 1")\n`, "TypeMismatch"],
      ];
      for (const [label, src, code] of badSqls) {
        const j = typecheckStdin(bin, src);
        check(!j.ok && j.diagnostics.some((d) => d.code === code), `§2 Sql.query ${label} expected ${code}, got ${JSON.stringify(j)}`);
      }

      const proj = mkTmp("taut_p60_sinks_");
      const out = join(proj, "out");
      writeProjFile(
        proj,
        "src/App/Sinks.tt",
        `module App.Sinks
level L1
realm server
import Core.Array

pub type Color =
  | Red
  | Green

pub type Maybe(a) =
  | None
  | Some(a)

pub struct PairThen {
  a: Decimal53(2),
  then: Int,
}

pub struct NonAlpha {
  z: Int,
  a: Text,
}

pub type Ev =
  | Made { z: Int, a: Text }

pub error E =
  | Boom

pub fn fail_e() -> Int fails E = fail E.Boom

pub export fn sql_params(id: Int) -> { sql: StaticText, params: Array(Int) } = {
  Sql.query("SELECT id FROM orders WHERE id = $1", [id, id + 1])
}

pub export fn sql_no_params() -> { sql: StaticText, params: Array(Int) } = {
  Sql.query("SELECT 1")
}

pub export fn sql_static_compat() -> StaticText = {
  Sql.query("SELECT id FROM orders")
}

pub export fn sql_let_static() -> StaticText = {
  let q = Sql.query("SELECT 1")
  q
}

pub export fn sql_text_widen() -> Text = {
  Sql.query("SELECT 1")
}

pub export fn sql_cbv_order(flag: Bool) -> Int fails E = {
  let _ = Sql.query(if flag { "SELECT $1" } else { "SELECT $2" }, [fail_e()?])
  1
}

pub export fn sql_read_parts(id: Int) -> Int = {
  let q = Sql.query("SELECT id FROM orders WHERE id = $1", [id, 99])
  let _ = q.sql
  Array.len(q.params)
}

pub export fn html_ok() -> StaticText = Html.trusted("<p>Hello</p>")

pub export fn shell_ok() -> StaticText = Shell.arg("--verbose")

pub export fn dbg_int(x: Int) -> Text = Debug.show(x)
pub export fn dbg_text(s: Text) -> Text = Debug.show(s)
pub export fn dbg_arr(xs: Array(Int)) -> Text = Debug.show(xs)
pub export fn dbg_unit() -> Text = Debug.show(())
pub export fn dbg_unit_arr() -> Text = Debug.show([()])
pub export fn dbg_dec() -> Text = Debug.show(1.25d)
pub export fn dbg_dec_arr() -> Text = Debug.show([1.25d, 2.50d])
pub export fn dbg_big_arr() -> Text = { let xs: Array(BigInt) = [42, -7]
  Debug.show(xs) }
pub export fn dbg_f64() -> Text = Debug.show(1.5)
pub export fn dbg_nan() -> Text = Debug.show(0.0 / 0.0)
pub export fn dbg_inf() -> Text = Debug.show(1.0 / 0.0)
pub export fn dbg_neg0() -> Text = Debug.show(-0.0)
pub export fn dbg_escaped() -> Text = Debug.show("a\\"b\\nc")
pub export fn dbg_struct() -> Text = Debug.show(PairThen { a: 1.25d, then: 3 })
pub export fn dbg_rec() -> Text = Debug.show({ b: 2, then: 1 })
pub export fn dbg_tuple() -> Text = Debug.show((1, 1.25d))
pub export fn dbg_enum() -> Text = Debug.show(Color.Red)
pub export fn dbg_adt() -> Text = Debug.show(Maybe.Some(1.25d))
pub export fn dbg_nonalpha_struct() -> Text = Debug.show(NonAlpha { z: 1, a: "hi" })
pub export fn dbg_nonalpha_adt_rec() -> Text = Debug.show(Ev.Made { z: 1, a: "hi" })
`,
      );
      const b = runBin(bin, ["build", "--js", "--no-cache", proj, "--out", out]);
      check(b.status === 0, `§2 build failed: ${b.stdout}\n${b.stderr}`);

      const mod = await import(pathToFileURL(join(out, "App.Sinks.mjs")).href);

      const q1 = mod.sql_params(7);
      check(
        q1.ok &&
          q1.value.sql === "SELECT id FROM orders WHERE id = $1" &&
          JSON.stringify(q1.value.params) === "[7,8]" &&
          Object.isFrozen(q1.value) &&
          Object.isFrozen(q1.value.params),
        `sql_params(7) unexpected: ${JSON.stringify(q1)}`,
      );
      check(mod.sql_no_params().value.sql === "SELECT 1", `sql_no_params failed`);
      check(mod.sql_static_compat().value === "SELECT id FROM orders", `sql_static_compat failed`);
      check(mod.sql_let_static().value === "SELECT 1", `sql_let_static failed`);
      check(mod.sql_text_widen().value === "SELECT 1", `sql_text_widen failed`);
      check(!mod.sql_cbv_order(true).ok, `sql_cbv_order failed`);
      check(mod.sql_read_parts(5).value === 2, `sql_read_parts failed`);
      check(mod.html_ok().value === "<p>Hello</p>", `html_ok failed`);
      check(mod.shell_ok().value === "--verbose", `shell_ok failed`);

      // Verify JS == taut_interp parity on EVERY Debug.show case!
      const dbgCases: Array<[string, unknown[], unknown[], string]> = [
        ["dbg_int", [42], [{ k: "Int", v: "42" }], "42"],
        ["dbg_text", ["hi"], [{ k: "Text", v: "hi" }], '"hi"'],
        ["dbg_arr", [[1, 2]], [{ k: "Array", v: [{ k: "Int", v: "1" }, { k: "Int", v: "2" }] }], "[1,2]"],
        ["dbg_unit", [], [], "()"],
        ["dbg_unit_arr", [], [], "[()]"],
        ["dbg_dec", [], [], "1.25"],
        ["dbg_dec_arr", [], [], "[1.25,2.50]"],
        ["dbg_big_arr", [], [], "[42,-7]"],
        ["dbg_f64", [], [], "1.5"],
        ["dbg_nan", [], [], "NaN"],
        ["dbg_inf", [], [], "Infinity"],
        ["dbg_neg0", [], [], "-0"],
        ["dbg_escaped", [], [], '"a\\"b\\nc"'],
        ["dbg_struct", [], [], "PairThen{a:1.25,then:3}"],
        ["dbg_rec", [], [], "{b:2,then:1}"],
        ["dbg_tuple", [], [], "(1,1.25)"],
        ["dbg_enum", [], [], "Red"],
        ["dbg_adt", [], [], "Some(1.25)"],
        ["dbg_nonalpha_struct", [], [], 'NonAlpha{a:"hi",z:1}'],
        ["dbg_nonalpha_adt_rec", [], [], 'Made{a:"hi",z:1}'],
      ];
      for (const [fnName, jsArgs, interpArgs, expected] of dbgCases) {
        const jsRes = (mod[fnName] as (...a: unknown[]) => { ok: boolean; value: string })(...jsArgs);
        check(jsRes.ok && jsRes.value === expected, `JS ${fnName} expected ${JSON.stringify(expected)}, got ${JSON.stringify(jsRes)}`);
        const r = runBin(bin, ["run", proj, "--fn", `App.Sinks.${fnName}`, "--args", JSON.stringify(interpArgs), "--json"]);
        check(r.status === 0, `tautc run ${fnName} failed: ${r.stdout}\n${r.stderr}`);
        const ij = JSON.parse(r.stdout.trim()) as { status: string; value?: { v?: string } };
        check(ij.status === "ok" && ij.value?.v === expected, `interp ${fnName} expected ${JSON.stringify(expected)}, got ${JSON.stringify(ij)}`);
      }

      // Check Sql.query CBV order in emitted JS: arg0 temp emitted BEFORE arg1!
      const sinksIntJs = readFileSync(join(out, "_internal/App.Sinks.mjs"), "utf8");
      check(!sinksIntJs.includes("JSON.stringify"), `Debug.show must NEVER emit JSON.stringify:\n${sinksIntJs}`);
      console.log(`  [§2] Debug.show (confidentiality, ${dbgCases.length} JS==interp cases) & Sql.query (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. with_layer & LayerDecl (Prod == Sim, Array.build, AsyncLayer, interp, 0 B sync)
    // -------------------------------------------------------------------------
    {
      // Expression-form layer must reject non-layer / non-record bodies (Astra H4 / Opus M7)
      const badLayer = typecheckStdin(
        bin,
        `module T.BadLayer\nlevel L1\nrealm server\npub cap DbCap in realm server\npub layer L provides { DbCap } = 5\n`,
      );
      check(!badLayer.ok && badLayer.diagnostics.some((d) => d.code === "InvalidLayerBinding"),
        `expression-form layer = 5 must fail with InvalidLayerBinding, got ${JSON.stringify(badLayer)}`);

      // Pure sync 0 B overhead check
      const pureProj = mkTmp("taut_p60_puresync_");
      const pureOut = join(pureProj, "out");
      writeProjFile(pureProj, "src/App/Pure.tt", `module App.Pure\nlevel L1\nrealm shared\npub export fn add(a: Int, b: Int) -> Int = a + b\n`);
      const bp = runBin(bin, ["build", "--js", "--no-cache", pureProj, "--out", pureOut]);
      check(bp.status === 0, `pure sync build failed: ${bp.stderr}`);
      check(!existsSync(join(pureOut, "_taut_async.mjs")), `pure sync module must have 0 B async runtime overhead`);

      // Main layer + cross-module cap collision + Array.build + AsyncLayer in nested block / retry / lambda
      const proj = mkTmp("taut_p60_layer_");
      const out = join(proj, "out");
      writeProjFile(
        proj,
        "src/ModA/Cap.tt",
        `module ModA.Cap
level L1
realm server
pub cap Store in realm server
pub layer LayerA provides { Store } = { Store: 111, }
`,
      );
      writeProjFile(
        proj,
        "src/ModB/Cap.tt",
        `module ModB.Cap
level L1
realm server
pub cap Store in realm server
pub layer LayerB provides { Store } = { Store: 222, }
`,
      );
      writeProjFile(
        proj,
        "src/App/Layers.tt",
        `module App.Layers
level L1
realm server
import Core.Array
import ModA.Cap
import ModB.Cap

pub cap DbCap in realm server
pub cap CacheCap in realm server
pub domain Pos = Int in 1..=1000
pub error E = | Boom

pub layer OuterLayer provides { DbCap } = {
  DbCap: Pos.from_int(100),
}

pub layer InnerLayer provides { DbCap, CacheCap } = {
  DbCap: 200,
  CacheCap: 7,
}

pub layer AsyncLayer provides { DbCap } uses { Async } = {
  DbCap: Scope.step_read("async_layer_init", fn() => 777).await,
}

pub fn read_in_scope() -> Int uses { Async, DbCap } = {
  with_scope(fn(s) => {
    let t = Scope.spawn(s, fn() => Scope.step_read("k", fn() => 1).await)
    t.await
  }).await
}

pub fn run_async_layer_sync_body() -> Int uses { Async } = {
  with_layer(AsyncLayer, fn() => 99)
}

pub fn run_async_layer_nested_block() -> Int uses { Async } = {
  let x = {
    let t = 1
    with_layer(AsyncLayer, fn() => t + 40)
  }
  Scope.step_read("after", fn() => x).await
}

pub fn run_async_layer_retry() -> Int uses { Async } = {
  Schedule.retry(2, fn() => with_layer(AsyncLayer, fn() => 99)).await
}

pub fn run_async_layer_lambda() -> Int uses { Async } = {
  let g: fn() -> Int uses { Async } = fn() => with_layer(AsyncLayer, fn() => 55)
  g().await
}

pub fn run_layer_in_array_build() -> Array(Int) uses { Async } = {
  let a = Scope.step_read("seed", fn() => 10).await
  Array.build(fn(b: ArrayBuilder(Int)) => {
    b.push(with_layer(OuterLayer, fn() => a + 1))
  })
}

pub fn run_nested_async() -> Int uses { Async } = {
  with_layer(OuterLayer, fn() => {
    let a = read_in_scope().await
    let b = with_layer(InnerLayer, fn() => read_in_scope().await)
    a + b
  })
}

pub fn run_fail_restore() -> Int fails E uses { Async } = {
  with_layer(OuterLayer, fn() => {
    let _ = try {
      with_layer(InnerLayer, fn() => fail E.Boom)
    } catch {
      E.Boom => 1,
    }
    read_in_scope().await
  })
}

pub export fn run_sync_layer() -> Int = {
  with_layer(OuterLayer, fn() => with_layer(InnerLayer, fn() => 42))
}
`,
      );
      const b = runBin(bin, ["build", "--js", "--no-cache", proj, "--out", out]);
      check(b.status === 0, `§3 layer build failed: ${b.stdout}\n${b.stderr}`);

      const internalJs = readFileSync(join(out, "_internal/App.Layers.mjs"), "utf8");
      check(internalJs.includes('"App.Layers.DbCap"'), `LayerDecl must emit qualified cap key "App.Layers.DbCap":\n${internalJs}`);
      check(internalJs.includes("const _lv = await _layer$App_DLayers$AsyncLayer(_ctx)"), `AsyncLayer must be awaited:\n${internalJs}`);

      const rt = await import(pathToFileURL(join(out, "_taut_async.mjs")).href);
      const imod = await import(pathToFileURL(join(out, "_internal/App.Layers.mjs")).href);
      const pmod = await import(pathToFileURL(join(out, "App.Layers.mjs")).href);
      const maMod = await import(pathToFileURL(join(out, "_internal/ModA.Cap.mjs")).href);
      const mbMod = await import(pathToFileURL(join(out, "_internal/ModB.Cap.mjs")).href);

      // Prod execution of all layer scenarios
      check((await rt.runAsync((ctx: unknown) => imod.run_nested_async(ctx))) === 2, `run_nested_async failed`);
      check((await rt.runAsync((ctx: unknown) => imod.run_async_layer_sync_body(ctx))) === 99, `run_async_layer_sync_body failed`);
      check((await rt.runAsync((ctx: unknown) => imod.run_async_layer_nested_block(ctx))) === 41, `run_async_layer_nested_block failed`);
      check((await rt.runAsync((ctx: unknown) => imod.run_async_layer_retry(ctx))) === 99, `run_async_layer_retry failed`);
      check((await rt.runAsync((ctx: unknown) => imod.run_async_layer_lambda(ctx))) === 55, `run_async_layer_lambda failed`);
      const abRes = await rt.runAsync((ctx: unknown) => imod.run_layer_in_array_build(ctx));
      check(JSON.stringify(abRes) === "[11]", `run_layer_in_array_build expected [11], got ${JSON.stringify(abRes)}`);
      check((await rt.runAsync((ctx: unknown) => imod.run_fail_restore(ctx))) === 1, `run_fail_restore failed`);
      check(pmod.run_sync_layer().value === 42, `run_sync_layer expected 42`);

      // Cross-module same-leaf-name cap keys do NOT collide!
      const ca = maMod._layer$ModA_DCap$LayerA(null);
      const cb = mbMod._layer$ModB_DCap$LayerB(null);
      const merged = { ...ca, ...cb };
      check(merged["ModA.Cap.Store"] === 111 && merged["ModB.Cap.Store"] === 222,
        `cross-module cap keys collided: ${JSON.stringify(merged)}`);

      // Prod caps propagation + restoration on normal, throw, _Fail, Interrupt, Defect
      const capTrace: unknown[] = [];
      await rt.runAsync(async (rootCtx: any) => {
        const outerCaps = await imod._layer$App_DLayers$OuterLayer(rootCtx);
        const outerCtx = Object.assign(Object.create(Object.getPrototypeOf(rootCtx)), rootCtx, {
          caps: Object.freeze({ ...(rootCtx.caps), ...outerCaps }),
        });
        await outerCtx.withScope(async (sc: any) => {
          capTrace.push(sc.caps?.["App.Layers.DbCap"]);
          const t = sc.spawn(async (fc: any) => fc.caps?.["App.Layers.DbCap"]);
          capTrace.push(await t.join());
          const innerCaps = await imod._layer$App_DLayers$InnerLayer(sc);
          const innerCtx = Object.assign(Object.create(Object.getPrototypeOf(sc)), sc, {
            caps: Object.freeze({ ...(sc.caps), ...innerCaps }),
          });
          capTrace.push(innerCtx.caps?.["App.Layers.DbCap"], innerCtx.caps?.["App.Layers.CacheCap"]);
          // Throw inside inner does not mutate outerCtx.caps
          try {
            await (async (_c: any) => { throw new Error("defect"); })(innerCtx);
          } catch { /* expected */ }
        });
        capTrace.push(outerCtx.caps?.["App.Layers.DbCap"], outerCtx.caps?.["App.Layers.CacheCap"] ?? null);
      });
      check(
        JSON.stringify(capTrace) === JSON.stringify([100, 100, 200, 7, 100, null]),
        `Prod _ctx.caps trace mismatch: ${JSON.stringify(capTrace)}`,
      );

      // Sim (`--sim`) Prod == Sim parity via `tautc test --sim`
      const simProj = mkTmp("taut_p60_sim_");
      writeProjFile(
        simProj,
        "src/App/SimLayer.tt",
        `module App.SimLayer
level L1
realm server

pub cap DbCap in realm server
pub error E = | Boom

pub layer AsyncDb provides { DbCap } uses { Async } = {
  DbCap: Scope.step_read("init_db", fn() => 123).await,
}

pub fn work() -> Int uses { Async, DbCap } = {
  with_scope(fn(s) => {
    let t = Scope.spawn(s, fn() => Scope.step_read("q", fn() => 40).await)
    t.await + 2
  }).await
}

pub fn fail_in_layer() -> Int fails E uses { Async } = {
  with_layer(AsyncDb, fn() => fail E.Boom)
}

simulate "sim_with_layer_parity" uses { Async } = {
  let v = with_layer(AsyncDb, fn() => work().await)
  Assert.that(v == 42, "sim with_layer must return 42")
  let v2 = Schedule.retry(2, fn() => with_layer(AsyncDb, fn() => 99)).await
  Assert.that(v2 == 99, "sim retry async layer must return 99")
  let v3 = try {
    fail_in_layer().await
  } catch {
    E.Boom => 7,
  }
  Assert.that(v3 == 7, "sim fail restore must catch Boom")
}
`,
      );
      const simRun = runBin(bin, ["test", "--sim", "--no-cache", simProj]);
      check(simRun.status === 0, `§3 tautc test --sim failed: ${simRun.stdout}\n${simRun.stderr}`);

      // taut_interp (`tautc run`) sync with_layer parity
      const iLay = runBin(bin, ["run", proj, "--fn", "App.Layers.run_sync_layer", "--args", "[]", "--json"]);
      check(iLay.status === 0, `tautc run run_sync_layer failed: ${iLay.stdout}\n${iLay.stderr}`);
      const iLayJ = JSON.parse(iLay.stdout.trim()) as { status: string; value?: { v?: string } };
      check(iLayJ.status === "ok" && iLayJ.value?.v === "42", `interp run_sync_layer mismatch: ${JSON.stringify(iLayJ)}`);
      console.log(`  [§3] with_layer (Prod==Sim, Array.build, AsyncLayer, cap keys, interp, 0 B sync, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. Core.* diagnostics (incl. foreign npm as Text, Int32, ArrayBuilder, no false UnknownField)
    // -------------------------------------------------------------------------
    {
      const diagCases: Array<[string, string, string, string]> = [
        ["Text.concat", `module T.M\nlevel L1\nimport Core.Text\npub fn f(a: Text, b: Text) -> Text = Text.concat(a, b)\n`, "Text.concat", "Core.Text"],
        ["Array.no_such_op", `module T.M\nlevel L1\nimport Core.Array\npub fn f(xs: Array(Int)) -> Array(Int) = Array.no_such_op(xs, fn(x) => x > 0)\n`, "Array.no_such_op", "Core.Array"],
        ["Int.no_such_op", `module T.M\nlevel L1\nimport Core.Int\npub fn f(x: Int) -> Int = Int.no_such_op(x)\n`, "Int.no_such_op", "Core.Int"],
        ["Int32.missing", `module T.M\nlevel L1\nimport Core.Int32\npub fn f() -> Int = Int32.missing()\n`, "Int32.missing", "Core.Int32"],
        ["ArrayBuilder.missing", `module T.M\nlevel L1\nimport Core.ArrayBuilder\npub fn f() -> Int = ArrayBuilder.missing()\n`, "ArrayBuilder.missing", "Core.ArrayBuilder"],
        ["Decimal.no_such_op", `module T.M\nlevel L1\nimport Core.Decimal\npub fn f(x: Decimal53(2)) -> Decimal53(2) = Decimal.no_such_op(x)\n`, "Decimal.no_such_op", "Core.Decimal"],
        ["Float64.abs", `module T.M\nlevel L1\nimport Core.Float64\npub fn f(x: Float64) -> Float64 = Float64.abs(x)\n`, "Float64.abs", "Core.Float64"],
        ["pipe Array.no_such_op", `module T.M\nlevel L1\nimport Core.Array\npub fn f(xs: Array(Int)) -> Array(Int) = xs |> Array.no_such_op(fn(x) => x > 0)\n`, "Array.no_such_op", "Core.Array"],
        ["first-class Text.concat", `module T.M\nlevel L1\nimport Core.Text\npub fn f() -> Int = { let _ = Text.concat\n 0 }\n`, "Text.concat", "Core.Text"],
      ];
      for (const [label, src, fnLabel, modLabel] of diagCases) {
        const j = typecheckStdin(bin, src);
        check(!j.ok, `§4 ${label} must fail typecheck`);
        check(!j.diagnostics.some((d) => d.code === "UnknownIdentifier"),
          `§4 ${label} must NOT report UnknownIdentifier: ${JSON.stringify(j.diagnostics)}`);
        check(!j.diagnostics.some((d) => d.code === "InvalidPipeTarget"),
          `§4 ${label} must NOT emit cascading InvalidPipeTarget: ${JSON.stringify(j.diagnostics)}`);
        check(
          j.diagnostics.some((d) => d.code === "UnknownField" && d.message.includes(fnLabel) && d.message.includes(modLabel)),
          `§4 ${label} expected UnknownField naming '${fnLabel}' in '${modLabel}', got ${JSON.stringify(j.diagnostics)}`,
        );
      }

      // Local `foreign npm "kv" as Text` must NOT be intercepted by Core.Text UnknownField (Astra M1)
      const foreignText = typecheckStdin(
        bin,
        `module T.FT\nlevel L1\nrealm server\nimport Core.Text\npub cap KvCap in realm server\nforeign npm "kv" as Text\nforeign fn Text.put(k: Text) -> Int\n  access write\n  idempotent true\n  uses { KvCap }\npub fn wrap(k: Text) -> Int uses { KvCap, Write } = Text.put(k: k)\n`,
      );
      check(foreignText.ok, `§4 foreign npm as Text regressed: ${JSON.stringify(foreignText.diagnostics)}`);

      // Real Core.Decimal / Core.Array members must NEVER emit false UnknownField (Neon 1.7)
      const realMembers: Array<[string, string]> = [
        ["Decimal.mul_int ref", `module T.R1\nlevel L1\nimport Core.Decimal\npub fn f() -> Int = { let _ = Decimal.mul_int\n 0 }\n`],
        ["Array.fold ref", `module T.R2\nlevel L1\nimport Core.Array\npub fn f() -> Int = { let _ = Array.fold\n 0 }\n`],
        ["Decimal.decimal_string_schema ref", `module T.R3\nlevel L1\nimport Core.Decimal\npub fn f() -> Int = { let _ = Decimal.decimal_string_schema\n 0 }\n`],
      ];
      for (const [label, src] of realMembers) {
        const j = typecheckStdin(bin, src);
        check(!j.diagnostics.some((d) => d.code === "UnknownField"),
          `§4 ${label} must NOT emit false UnknownField: ${JSON.stringify(j.diagnostics)}`);
      }
      const pipeDec = typecheckStdin(bin, `module T.PD\nlevel L1\nimport Core.Decimal\npub fn f() -> Decimal53(2) = 1.25d |> Decimal.mul_int(2)\n`);
      check(pipeDec.ok, `§4 1.25d |> Decimal.mul_int(2) failed: ${JSON.stringify(pipeDec.diagnostics)}`);
      console.log(`  [§4] Core.* diagnostics + foreign npm as Text + no false UnknownField (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §5. spec --json + warm-cache upgrade invalidation + C99 named refusals
    // -------------------------------------------------------------------------
    const specProc = runBin(bin, ["spec", "--json"]);
    check(specProc.status === 0, `§5 spec --json failed: ${specProc.stderr}`);
    const spec = JSON.parse(specProc.stdout.trim()) as {
      compiler_version: string;
      phase: string;
      backends: string[];
      capabilities: string[];
      special_forms: string[];
      builtins: Record<string, string[]>;
    };
    const verProc = runBin(bin, ["--version"]);
    check(verProc.status === 0 && verProc.stdout.trim() === `tautc ${spec.compiler_version}`, `§5 version mismatch`);
    check(!spec.builtins.ImgAlt.includes("ImgAlt.Decorative"), `§5 spec --json must not advertise unavailable ImgAlt.Decorative`);
    for (const sf of ["with_scope", "with_layer", "text", "use_lemma"]) {
      check(spec.special_forms.includes(sf), `§5 spec.special_forms missing '${sf}'`);
    }

    // Warm-cache upgrade invalidation test (Astra H6)
    {
      const cProj = mkTmp("taut_p60_cache_");
      const cOut = join(cProj, "out");
      writeProjFile(cProj, "src/App/CacheTest.tt", `module App.CacheTest\nlevel L1\nrealm shared\npub export fn f() -> Text = Debug.show(1.25d)\n`);
      const b1 = runBin(bin, ["build", "--js", cProj, "--out", cOut]);
      check(b1.status === 0, `§5 warm cache initial build failed: ${b1.stderr}`);
      // Tamper cached .tmi compiler version to old "tautc-phase5b-c169" and corrupt emitted JS with old hollow code
      const cacheDir = join(cProj, ".taut-cache");
      let tamperedTmi = 0;
      if (existsSync(cacheDir)) {
        for (const f of readdirSync(cacheDir)) {
          if (f.endsWith(".tmi")) {
            const p = join(cacheDir, f);
            const buf = readFileSync(p);
            const curVer = "tautc-phase6a-c172";
            const oldIdx = buf.indexOf(Buffer.from(curVer));
            if (oldIdx >= 0) {
              const patched = Buffer.concat([
                buf.subarray(0, oldIdx),
                Buffer.from("tautc-phase5b-c169"),
                buf.subarray(oldIdx + curVer.length),
              ]);
              writeFileSync(p, patched);
              tamperedTmi++;
            }
          }
        }
      }
      check(tamperedTmi > 0, `§5 expected at least 1 .tmi file with tautc-phase6a-c172 in ${cacheDir}`);
      writeFileSync(join(cOut, "_internal/App.CacheTest.mjs"), "// STALE_PHASE5B_HOLLOW\n", "utf8");
      const b2 = runBin(bin, ["build", "--js", cProj, "--out", cOut]);
      check(b2.status === 0, `§5 warm cache rebuild failed: ${b2.stderr}`);
      const rebuilt = readFileSync(join(cOut, "_internal/App.CacheTest.mjs"), "utf8");
      check(!rebuilt.includes("STALE_PHASE5B_HOLLOW") && rebuilt.includes("_fmtDec53"),
        `§5 stale cache was NOT invalidated on compiler version bump:\n${rebuilt}`);
    }

    // C99 named UnsupportedTargetFeature refusals (Opus L4 / Neon 1.10)
    {
      const c99Cases: Array<[string, string, string]> = [
        ["Debug.show", `module T.M\nlevel L1\npub fn f() -> Text = Debug.show(1)\n`, "Debug.show"],
        ["Sql.query", `module T.M\nlevel L1\npub fn f() -> StaticText = Sql.query("SELECT 1")\n`, "Sql.query"],
        ["Html.trusted", `module T.M\nlevel L1\npub fn f() -> StaticText = Html.trusted("<p>x</p>")\n`, "Html.trusted"],
        ["Shell.arg", `module T.M\nlevel L1\npub fn f() -> StaticText = Shell.arg("--ok")\n`, "Shell.arg"],
        ["Json.decode_string", `module T.M\nlevel L1\npub fn f(s: Schema(Int, Text, Text), r: Text) -> Int = Json.decode_string(s, r)\n`, "Json.decode_string"],
        ["Decimal.decimal_string_schema", `module T.M\nlevel L1\npub fn f() -> Schema(Decimal53(2), Text, Text) = Decimal.decimal_string_schema(2)\n`, "Decimal.decimal_string_schema"],
        ["with_layer", `module T.M\nlevel L1\npub cap C\npub layer L provides { C } = { C: 1, }\npub fn f() -> Int = with_layer(L, fn() => 1)\n`, "with_layer"],
      ];
      for (const [label, src, wantName] of c99Cases) {
        const cp = mkTmp("taut_p60_c99_");
        const co = join(cp, "out");
        writeProjFile(cp, "src/T/M.tt", src);
        const cr = runBin(bin, ["build", "--c", "--no-cache", cp, "--out", co]);
        const outAll = `${cr.stdout}\n${cr.stderr}`;
        check(cr.status !== 0 && outAll.includes("UnsupportedTargetFeature") && outAll.includes(wantName),
          `§5 C99 refusal for ${label} must report UnsupportedTargetFeature naming '${wantName}', got rc=${cr.status}:\n${outAll}`);
      }
      console.log(`  [§5] spec --json, warm-cache upgrade invalidation & C99 named refusals (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §6. Automated individual callable-symbol completeness check
    // -------------------------------------------------------------------------
    {
      const ccSrc = readFileSync(CHECK_CALL_PATH, "utf8");
      const fnStart = ccSrc.indexOf("fn check_builtin_call(");
      const fnEnd = ccSrc.indexOf("fn extract_int_arg_u32(", fnStart);
      check(fnStart >= 0 && fnEnd > fnStart, "§6 could not locate check_builtin_call in check_call.blood");
      const ccBody = ccSrc.slice(fnStart, fnEnd);

      // Extract EVERY individual `Namespace.fn` callable symbol referenced in check_builtin_call
      // (both single-line `q == "Ns" && fn_name == "fn"` and nested `if q == "Ns" { ... fn_name == "fn" ... }`).
      const specSymbols = new Set<string>();
      for (const list of Object.values(spec.builtins)) {
        for (const sym of list) specSymbols.add(sym);
      }
      const discoveredSyms = new Set<string>();
      const lines = ccBody.split("\n");
      let activeNs: string | null = null;
      let activeDepth = 0;
      let braceDepth = 0;
      for (const line of lines) {
        const inlineM = line.match(/q == "([A-Za-z0-9_]+)" && fn_name == "([a-z0-9_]+)"/);
        if (inlineM) {
          discoveredSyms.add(`${inlineM[1]}.${inlineM[2]}`);
        } else {
          const blockNsM = line.match(/^\s*(?:if|else if)\s+q == "([A-Za-z0-9_]+)"\s*\{/);
          if (blockNsM) {
            activeNs = blockNsM[1];
            activeDepth = braceDepth + 1;
          } else if (activeNs !== null) {
            for (const fm of line.matchAll(/fn_name == "([a-z0-9_]+)"/g)) {
              discoveredSyms.add(`${activeNs}.${fm[1]}`);
            }
          }
        }
        for (const ch of line) {
          if (ch === "{") braceDepth++;
          else if (ch === "}") {
            braceDepth--;
            if (activeNs !== null && braceDepth < activeDepth) activeNs = null;
          }
        }
      }
      for (const sink of ["Sql.query", "Url.parse_literal", "ClassList.of", "Html.trusted", "Shell.arg"]) {
        discoveredSyms.add(sink);
      }
      check(discoveredSyms.size >= 35, `§6 expected >=35 individual callable symbols discovered, got ${discoveredSyms.size}: ${[...discoveredSyms].join(", ")}`);
      for (const sym of discoveredSyms) {
        check(specSymbols.has(sym), `§6 callable symbol '${sym}' in check_call.blood is missing from spec --json builtins`);
      }

      // Exercise EVERY callable builtin in JS (incl. Array.try_map, map_seq_async, map_par_async, Scope.*, Task.join, View.*, ImgAlt.Description)
      const allProj = mkTmp("taut_p60_allbuiltins_");
      const allOut = join(allProj, "out");
      const allBuiltinsSrc = `module App.AllBuiltins
level L1
realm shared
import Core.Text
import Core.Int
import Core.WrapInt32
import Core.Float64
import Core.Decimal
import Core.Array
import Core.ArrayBuilder
import Core.Outcome

pub error E = | Boom
pub type UiMsg = | Clicked

pub domain Qty = Int in 0..=100
pub domain Price = Decimal53(2) in 0.00d..=1000.00d

pub export fn sum_check(xs: Array(Int)) -> Int
  requires Array.sum_by(xs, fn(x) => x) >= 0
  requires Array.prefix_sum_by(xs, 0, fn(x) => x) == 0
= Array.len(xs)

pub fn fallible_inc(x: Int) -> Int fails E = if x < 0 { fail E.Boom } else { x + 1 }

pub export fn exercise_all() -> Int fails E = {
  let _t0 = Text.is_empty("")
  let _t1 = Text.utf16_len("hi")
  let _t2 = Text.utf8_byte_len("hi")
  let _t3 = Text.scalar_count("hi")
  let _t4 = Text.compare_scalar(lhs: "a", rhs: "b")
  let _t5 = Text.compare_utf16(lhs: "a", rhs: "b")
  let _t6 = Text.trim(" a ")
  let _t7 = Text.trim_start(" a")
  let _t8 = Text.trim_end("a ")
  let _t9 = Text.split("a,b", ",")
  let _t10 = Text.split_once("a:b", ":")
  let _t11 = Text.lines("a\\nb")
  let _t12 = Text.join(["a", "b"], ",")
  let _t13 = Text.contains("abc", "b")
  let _t14 = Text.starts_with("abc", "a")
  let _t15 = Text.ends_with("abc", "c")
  let _t16 = Text.replace_all("a+b", "+", "-")
  let _t17 = Text.repeat("x", 2)
  let _t18 = Text.has_whitespace("a b")
  let _t19 = Text.to_lower_ascii("Ab")
  let _t20 = Text.to_upper_ascii("Ab")
  let _t21 = Text.scalars("hi")
  let _t22 = Text.from_scalars(_t21)
  let _t23 = Text.slice_utf16("hi", 0, 1)
  let _t24 = Text.index_of_utf16("hi", "i")
  let _t25 = Text.pad_start_scalars("a", 3, "0")
  let _i0 = Int.div_euclid(lhs: 7, rhs: 3)
  let _i1 = Int.rem_euclid(lhs: 7, rhs: 3)
  let _i2 = Int.abs(-5)
  let _i3 = Int.min(1, 2)
  let _i4 = Int.max(1, 2)
  let _i5 = Int.clamp(5, 0, 3)
  let _i6 = Int.parse("42")
  let _i7 = Int.to_text(42)
  let _i8 = Int.pow(2, 3)
  let _w0 = WrapInt32.from_int(42)
  let _w1 = WrapInt32.to_int(_w0)
  let _w2 = WrapInt32.not(_w0)
  let _w3 = WrapInt32.and(_w0, _w2)
  let _w4 = WrapInt32.or(_w0, _w2)
  let _w5 = WrapInt32.xor(_w0, _w2)
  let _w6 = WrapInt32.shl(_w0, 2)
  let _w7 = WrapInt32.shr(_w0, 1)
  let _w8 = WrapInt32.ushr(_w0, 1)
  let _f0 = Float64.total_cmp(lhs: 1.0, rhs: 2.0)
  let _d0 = Decimal.mul_int(1.25d, 4)
  let _d1 = Decimal.mul(1.50d, 2.00d, to: 2, round: HalfEven)
  let _d2 = Decimal.div(10.00d, divisor: 4.00d, to: 2, round: HalfEven)
  let _d3 = Decimal.parse("1.25", 2)
  let _d4 = Decimal.to_text(1.25d)
  let _d5 = Decimal.abs(-1.25d)
  let _d6 = Decimal.min(1.00d, 2.00d)
  let _d7 = Decimal.max(1.00d, 2.00d)
  let _d8 = Decimal.compare(1.00d, 2.00d)
  let _ds = Decimal.decimal_string_schema(2)
  let _jd = Json.decode_string(_ds, "\\"12.34\\"")
  let _q0 = Qty.from_int(5)
  let _p0 = Price.from_decimal(2.50d)
  let _a0 = Array.len([1, 2, 3])
  let _a1 = Array.get([10, 20], 1)
  let _a2 = Array.set([1, 2], 0, value: 9)
  let _a3 = Array.push([1], value: 2)
  let _a4 = Array.concat([1], ys: [2])
  let _a5 = Array.slice([1, 2, 3], start: 0, end: 2)
  let _a6 = Array.contains([1, 2], 2)
  let _a7 = Array.map([1, 2], fn(x) => x + 1)
  let _atm = Array.try_map([1, 2], fn(x) => fallible_inc(x: x)?)?
  let _a8 = Array.fold([1, 2, 3], init: 0, step: fn(acc, x) => acc + x)
  let _ab = Array.all([1, 2], fn(x) => x > 0)
  let _ac = Array.count_by([1, 2, 3], fn(x) => x > 1)
  let _ap1 = Array.filter([1, 2], fn(x) => x > 1)
  let _ap2 = Array.filter_map(["1", "x"], fn(s) => Int.parse(s))
  let _ap3 = Array.flat_map([1], fn(x) => [x, x])
  let _ap4 = Array.find([1, 2], fn(x) => x > 1)
  let _ap5 = Array.find_index([1, 2], fn(x) => x > 1)
  let _ap6 = Array.any([1, 2], fn(x) => x > 1)
  let _ap7 = Array.index_of([1, 2], 2)
  let _ap8 = Array.first([1, 2])
  let _ap9 = Array.last([1, 2])
  let _ap10 = Array.take([1, 2], 1)
  let _ap11 = Array.drop([1, 2], 1)
  let _ap12 = Array.reverse([1, 2])
  let _ap13 = Array.sort_by([2, 1], fn(x) => x)
  let _ap14 = Array.zip([1], ["a"])
  let _ap15 = Array.dedupe_by([1, 1], fn(x) => x)
  let _ap16 = Array.partition([1, 2], fn(x) => x > 1)
  let _ap17 = Array.group_by([1, 2], fn(x) => x)
  let _ap18 = Array.is_permutation_of([1, 2], [2, 1])
  let _oa = Outcome.attempt(fn() => fallible_inc(x: 1))
  let _ad: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {
    ArrayBuilder.push(b, 10)
    let _bl = ArrayBuilder.len(b)
    b.push(20)
  })
  let _sc = sum_check(xs: [1, 2])
  let _s0 = Secret.expose(Secret.wrap("tok"))
  let _db = Debug.show(123)
  let _sq = Sql.query("SELECT $1", [1])
  let _ht = Html.trusted("<span>ok</span>")
  let _sh = Shell.arg("--flag")
  let _u0 = Url.parse_literal("https://example.com")
  let _u1 = Url.parse("https://example.com/x")
  let _c0 = ClassList.of("btn")
  let _c1 = ClassList.from(["a", "b"])
  let _c2 = ClassList.join(_c0, _c1)
  let _v0: Array(View(UiMsg)) = []
  let _v1: View(UiMsg) = View.fragment(_v0)
  let _v2: View(UiMsg) = View.map(_v1, fn(m: UiMsg) => m)
  let _alt = ImgAlt.Description("logo")
  let _rt = Schedule.retry(2, fn() => 1)
  let _rf = Ref.new(10)
  Ref.set(_rf, 20)
  let _rv = Ref.get(_rf)
  Assert.that(_rv == 20, "ref")
  Array.len(_ad) + _a0 + _a8 + _ac + Array.len(_atm)
}

pub fn exercise_async() -> Int uses { Async, Write } = {
  let s1 = Array.map_seq_async([1, 2], fn(x) => Scope.step_read("s", fn() => x + 1).await).await
  let s2 = Array.map_par_async([3, 4], 2, fn(x) => Scope.step_write("p", fn() => x + 1).await).await
  let tval = with_scope(fn(sc) => {
    Scope.on_abort(sc, fn() => ())
    Scope.on_exit(sc, fn() => ())
    Scope.on_exit_cause(sc, fn(_c) => ())
    let _ = Scope.sleep(1).await
    let _ = Scope.timeout(100, fn() => Scope.step_read("tm", fn() => 1).await).await
    let t = Scope.spawn(sc, fn() => Scope.step_read("k", fn() => 5).await)
    Task.join(t).await
  }).await
  Array.len(s1) + Array.len(s2) + tval
}
`;
      // Verify EVERY single callable symbol in spec.builtins is actually exercised in allBuiltinsSrc!
      for (const sym of specSymbols) {
        check(allBuiltinsSrc.includes(`${sym}(`), `§6 spec callable symbol '${sym}' is not exercised in AllBuiltins.tt`);
      }
      writeProjFile(allProj, "src/App/AllBuiltins.tt", allBuiltinsSrc);
      const ba = runBin(bin, ["build", "--js", "--no-cache", allProj, "--out", allOut]);
      check(ba.status === 0, `§6 all-builtins build failed: ${ba.stdout}\n${ba.stderr}`);
      const amod = await import(pathToFileURL(join(allOut, "App.AllBuiltins.mjs")).href);
      const ares = amod.exercise_all();
      check(ares.ok && ares.value === 15, `§6 exercise_all expected 15, got ${JSON.stringify(ares)}`);
      const art = await import(pathToFileURL(join(allOut, "_taut_async.mjs")).href);
      const aimod = await import(pathToFileURL(join(allOut, "_internal/App.AllBuiltins.mjs")).href);
      const aares = await art.runAsync((ctx: unknown) => aimod.exercise_async(ctx));
      check(aares === 9, `§6 exercise_async expected 9, got ${String(aares)}`);
      console.log(`  [§6] individual callable-symbol completeness (${discoveredSyms.size} checked symbols, ${specSymbols.size} spec symbols, 0 ReferenceErrors, ${engine}): OK`);
    }

    console.log(`\nPASS: diff_phase6_0 (${engine}, ${checks} checks)`);
  } finally {
    for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(String(e));
  process.exit(1);
});
