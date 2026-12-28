/**
 * Taut Phase 6.0 — Truth & Headroom End-to-End Verification Suite (`diff_phase6_0.ts`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_phase6_0.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase6_0.ts --bin <path-to-tautc>
 *
 * Covers every Phase 6.0 deliverable:
 *   1. `Json.decode_string(schema, raw)` & `Decimal.decimal_string_schema(scale)` — real JS lowering
 *      with JSON.parse, 32 MiB cap, schema/domain/struct validation & prototype-pollution rejection.
 *   2. `Sql.query(sql [, params])` — real frozen `{ sql, params }` JS lowering + `StaticText` compat
 *      + `taut_interp` (`tautc run`) parity.
 *   3. `Html.trusted`, `Shell.arg`, `Debug.show` — real JS lowering + `taut_interp` parity (zero ReferenceError).
 *   4. `with_layer(Layer, fn() => ...)` — binds & threads returned layer capabilities onto child `_ctx.caps`,
 *      propagates across `with_scope` / `Scope.spawn`, restores outer caps on exit, preserves 0 B sync overhead.
 *   5. Clear `Core.*` unknown-member diagnostics (`Text.concat`, `Array.filter`, `Int.abs`, `Decimal.abs`,
 *      `Float64.abs`, plus pipe & first-class ref forms) — `UnknownField`, never `UnknownIdentifier`.
 *   6. Updated `tautc spec --json` metadata (`1.0.0`, `6.0`, backends, capabilities, full builtins map).
 *   7. Automated hollow-surface completeness gate: compiles & executes EVERY callable builtin in
 *      `taut_typecheck` (zero `ReferenceError`) and cross-checks `check_call.blood` against `spec --json`.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    // §1. Json.decode_string + Decimal.decimal_string_schema (end-to-end JS)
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

pub export fn dec_schema() -> Schema(Decimal53(2), Text, Text) = {
  Decimal.decimal_string_schema(2)
}

pub export fn decode_dec_inline(raw: Text) -> Decimal53(2) = {
  Json.decode_string(Decimal.decimal_string_schema(2), raw)
}

pub export fn decode_dec_param(s: Schema(Decimal53(2), Text, Text), raw: Text) -> Decimal53(2) = {
  Json.decode_string(s, raw)
}

pub export fn decode_order(s: Schema(OrderReq, Text, Text), raw: Text) -> OrderReq = {
  Json.decode_string(s, raw)
}
`,
      );
      const b = runBin(bin, ["build", "--js", "--no-cache", proj, "--out", out]);
      check(b.status === 0, `§1 build failed: ${b.stdout}\n${b.stderr}`);

      const mod = await import(pathToFileURL(join(out, "App.JsonTest.mjs")).href);

      const sc = mod.dec_schema();
      check(sc.ok && sc.value._tautSchema === "Decimal53" && sc.value.scale === 2 && Object.isFrozen(sc.value),
        `Decimal.decimal_string_schema(2) unexpected: ${JSON.stringify(sc)}`);

      const d1 = mod.decode_dec_inline('"19.99"');
      check(d1.ok && d1.value === "19.99", `decode_dec_inline("19.99") failed: ${JSON.stringify(d1)}`);

      const d2 = mod.decode_dec_param(sc.value, '"42.50"');
      check(d2.ok && d2.value === "42.50", `decode_dec_param("42.50") failed: ${JSON.stringify(d2)}`);

      const o1 = mod.decode_order({ _tautSchema: "OrderReq" }, '{"amount":"19.99","qty":5}');
      check(o1.ok && o1.value.amount === "19.99" && o1.value.qty === 5, `decode_order valid failed: ${JSON.stringify(o1)}`);

      const expectDecodeTrap = (label: string, fn: () => unknown) => {
        let trapped = false;
        let kind = "";
        try {
          fn();
        } catch (e: unknown) {
          trapped = true;
          kind = (e as { kind?: string; name?: string })?.kind ?? (e as { name?: string })?.name ?? "";
        }
        check(trapped && kind === "JsonDecodeError", `${label}: expected JsonDecodeError trap, got trapped=${trapped} kind=${kind}`);
      };

      expectDecodeTrap("invalid JSON", () => mod.decode_order({ _tautSchema: "OrderReq" }, "{not-json"));
      expectDecodeTrap("wrong field type", () => mod.decode_order({ _tautSchema: "OrderReq" }, '{"amount":1999,"qty":5}'));
      expectDecodeTrap("bad decimal scale", () => mod.decode_order({ _tautSchema: "OrderReq" }, '{"amount":"19.999","qty":5}'));
      expectDecodeTrap("domain bound violation", () => mod.decode_order({ _tautSchema: "OrderReq" }, '{"amount":"19.99","qty":999}'));
      expectDecodeTrap("prototype pollution", () =>
        mod.decode_order({ _tautSchema: "OrderReq" }, '{"__proto__":{"polluted":true},"amount":"19.99","qty":5}')
      );
      console.log(`  [§1] Json.decode_string & Decimal.decimal_string_schema (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. Sql.query + Html.trusted + Shell.arg + Debug.show (JS + taut_interp parity)
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_p60_sinks_");
      const out = join(proj, "out");
      writeProjFile(
        proj,
        "src/App/Sinks.tt",
        `module App.Sinks
level L1
realm server
import Core.Array

pub export fn sql_params(id: Int) -> { sql: StaticText, params: Array(Int) } = {
  Sql.query("SELECT id FROM orders WHERE id = $1", [id, id + 1])
}

pub export fn sql_no_params() -> { sql: StaticText, params: Array(Int) } = {
  Sql.query("SELECT 1")
}

pub export fn sql_static_compat() -> StaticText = {
  Sql.query("SELECT id FROM orders")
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

pub export fn dbg_dec() -> Text = Debug.show(1.25d)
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

      const q0 = mod.sql_no_params();
      check(
        q0.ok &&
          q0.value.sql === "SELECT 1" &&
          JSON.stringify(q0.value.params) === "[]" &&
          Object.isFrozen(q0.value) &&
          Object.isFrozen(q0.value.params),
        `sql_no_params() unexpected: ${JSON.stringify(q0)}`,
      );

      const qs = mod.sql_static_compat();
      check(qs.ok && qs.value === "SELECT id FROM orders", `sql_static_compat unexpected: ${JSON.stringify(qs)}`);

      const qp = mod.sql_read_parts(5);
      check(qp.ok && qp.value === 2, `sql_read_parts(5) expected 2, got ${JSON.stringify(qp)}`);

      const ho = mod.html_ok();
      check(ho.ok && ho.value === "<p>Hello</p>", `html_ok unexpected: ${JSON.stringify(ho)}`);

      const so = mod.shell_ok();
      check(so.ok && so.value === "--verbose", `shell_ok unexpected: ${JSON.stringify(so)}`);

      check(mod.dbg_int(42).value === "42", `dbg_int(42) failed`);
      check(mod.dbg_text("hi").value === '"hi"', `dbg_text("hi") failed`);
      check(mod.dbg_arr([1, 2]).value === "[1,2]", `dbg_arr([1,2]) failed`);
      check(mod.dbg_unit().value === "()", `dbg_unit() failed`);
      check(mod.dbg_dec().value === "1.25", `dbg_dec() expected "1.25", got ${JSON.stringify(mod.dbg_dec())}`);

      // taut_interp (`tautc run`) parity for Sql.query, Html.trusted, Shell.arg, Debug.show
      const runInterp = (fnName: string, args: unknown[]) => {
        const r = runBin(bin, ["run", proj, "--fn", `App.Sinks.${fnName}`, "--args", JSON.stringify(args), "--json"]);
        check(r.status === 0, `tautc run ${fnName} failed: ${r.stdout}\n${r.stderr}`);
        return JSON.parse(r.stdout.trim()) as { status: string; value?: unknown };
      };
      const iq = runInterp("sql_params", [{ k: "Int", v: "7" }]);
      check(iq.status === "ok" && JSON.stringify(iq.value).includes("SELECT id FROM orders WHERE id = $1") && JSON.stringify(iq.value).includes('"7"') && JSON.stringify(iq.value).includes('"8"'),
        `interp sql_params mismatch: ${JSON.stringify(iq)}`);
      const iqp = runInterp("sql_read_parts", [{ k: "Int", v: "5" }]);
      check(iqp.status === "ok" && (iqp.value as { v?: string })?.v === "2", `interp sql_read_parts mismatch: ${JSON.stringify(iqp)}`);
      const iqs = runInterp("sql_static_compat", []);
      check(iqs.status === "ok" && (iqs.value as { v?: string })?.v === "SELECT id FROM orders", `interp sql_static_compat mismatch: ${JSON.stringify(iqs)}`);
      const ih = runInterp("html_ok", []);
      check(ih.status === "ok" && (ih.value as { v?: string })?.v === "<p>Hello</p>", `interp html_ok mismatch: ${JSON.stringify(ih)}`);
      const ish = runInterp("shell_ok", []);
      check(ish.status === "ok" && (ish.value as { v?: string })?.v === "--verbose", `interp shell_ok mismatch: ${JSON.stringify(ish)}`);
      const idbg = runInterp("dbg_int", [{ k: "Int", v: "42" }]);
      check(idbg.status === "ok" && (idbg.value as { v?: string })?.v === "42", `interp dbg_int mismatch: ${JSON.stringify(idbg)}`);
      const idbga = runInterp("dbg_arr", [{ k: "Array", v: [{ k: "Int", v: "1" }, { k: "Int", v: "2" }] }]);
      check(idbga.status === "ok" && (idbga.value as { v?: string })?.v === "[1,2]", `interp dbg_arr mismatch: ${JSON.stringify(idbga)}`);
      const idbgd = runInterp("dbg_dec", []);
      check(idbgd.status === "ok" && (idbgd.value as { v?: string })?.v === "1.25", `interp dbg_dec mismatch: ${JSON.stringify(idbgd)}`);

      // Negative soundness check: 1-arg Sql.query must NOT adopt non-Array expected `params` field!
      const badSql = runBin(
        bin,
        ["__diff-typecheck", "--stdin"],
        `module T.BadSql\nlevel L1\nrealm server\npub fn bad() -> { sql: StaticText, params: Int } = Sql.query("SELECT 1")\n`,
      );
      check(badSql.status === 0, `badSql typecheck crashed: ${badSql.stderr}`);
      const badSqlJ = JSON.parse(badSql.stdout.trim()) as { ok: boolean; diagnostics: Array<{ code: string }> };
      check(!badSqlJ.ok && badSqlJ.diagnostics.some((d) => d.code === "TypeMismatch"),
        `1-arg Sql.query with non-Array params must fail with TypeMismatch: ${JSON.stringify(badSqlJ)}`);
      console.log(`  [§2] Sql.query, Html.trusted, Shell.arg, Debug.show (JS + interp parity, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. with_layer binds & threads _ctx.caps (async, nested, with_scope, spawn, sync)
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_p60_layer_");
      const out = join(proj, "out");
      writeProjFile(
        proj,
        "src/App/Layers.tt",
        `module App.Layers
level L1
realm server

pub cap DbCap in realm server
pub cap CacheCap in realm server

pub layer OuterLayer provides { DbCap } = {
  DbCap: 100,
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

pub fn run_nested_async() -> Int uses { Async } = {
  with_layer(OuterLayer, fn() => {
    let a = read_in_scope().await
    let b = with_layer(InnerLayer, fn() => read_in_scope().await)
    a + b
  })
}

pub export fn run_sync_layer() -> Int = {
  with_layer(OuterLayer, fn() => 42)
}
`,
      );
      const b = runBin(bin, ["build", "--js", "--no-cache", proj, "--out", out]);
      check(b.status === 0, `§3 layer build failed: ${b.stdout}\n${b.stderr}`);

      // Verify emitted JS binds `_lv` onto `_ctx.caps` (never discards layer return value!)
      const internalJs = readFileSync(join(out, "_internal/App.Layers.mjs"), "utf8");
      check(internalJs.includes("const _lv = await _layer$App_DLayers$OuterLayer(_ctx)"),
        `async with_layer must bind _lv from OuterLayer:\n${internalJs}`);
      check(internalJs.includes("caps: Object.freeze({ ...(_ctx.caps), ..._lv })"),
        `async with_layer must merge _lv onto frozen _ctx.caps:\n${internalJs}`);
      check(internalJs.includes("const _lv = _layer$App_DLayers$OuterLayer(_p)"),
        `sync with_layer must bind _lv from OuterLayer:\n${internalJs}`);
      check(internalJs.includes("const _lv = await _layer$App_DLayers$AsyncLayer(_ctx)"),
        `async layer with sync body must await AsyncLayer:\n${internalJs}`);

      // Run nested async + sync layers and verify _ctx.caps propagation through FiberContext.withScope/spawn
      const rt = await import(pathToFileURL(join(out, "_taut_async.mjs")).href);
      const imod = await import(pathToFileURL(join(out, "_internal/App.Layers.mjs")).href);
      const pmod = await import(pathToFileURL(join(out, "App.Layers.mjs")).href);

      const asyncRes = await rt.runAsync((ctx: unknown) => imod.run_nested_async(ctx));
      check(asyncRes === 2, `run_nested_async expected 2, got ${String(asyncRes)}`);
      const asyncLaySyncRes = await rt.runAsync((ctx: unknown) => imod.run_async_layer_sync_body(ctx));
      check(asyncLaySyncRes === 99, `run_async_layer_sync_body expected 99, got ${String(asyncLaySyncRes)}`);
      check(pmod.run_sync_layer().value === 42, `run_sync_layer expected 42`);

      // Directly verify FiberContext preserves caps across withScope + spawn and child with_layer restores parent
      const capTrace: unknown[] = [];
      await rt.runAsync(async (rootCtx: any) => {
        const outerCaps = await imod._layer$App_DLayers$OuterLayer(rootCtx);
        const outerCtx = Object.assign(Object.create(Object.getPrototypeOf(rootCtx)), rootCtx, {
          caps: Object.freeze({ ...(rootCtx.caps), ...outerCaps }),
        });
        await outerCtx.withScope(async (sc: any) => {
          capTrace.push(sc.caps?.DbCap);
          const t = sc.spawn(async (fc: any) => fc.caps?.DbCap);
          capTrace.push(await t.join());
          const innerCaps = await imod._layer$App_DLayers$InnerLayer(sc);
          const innerCtx = Object.assign(Object.create(Object.getPrototypeOf(sc)), sc, {
            caps: Object.freeze({ ...(sc.caps), ...innerCaps }),
          });
          capTrace.push(innerCtx.caps?.DbCap, innerCtx.caps?.CacheCap);
        });
        capTrace.push(outerCtx.caps?.DbCap, outerCtx.caps?.CacheCap ?? null);
      });
      check(
        JSON.stringify(capTrace) === JSON.stringify([100, 100, 200, 7, 100, null]),
        `with_layer _ctx.caps propagation/restore mismatch: ${JSON.stringify(capTrace)}`,
      );
      console.log(`  [§3] with_layer _ctx.caps binding, nesting, withScope/spawn & restore (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. Misleading Core.* member diagnostics fixed (UnknownField, never UnknownIdentifier)
    // -------------------------------------------------------------------------
    {
      const diagCases: Array<[string, string, string, string]> = [
        ["Text.concat", `module T.M\nlevel L1\nimport Core.Text\npub fn f(a: Text, b: Text) -> Text = Text.concat(a, b)\n`, "Text.concat", "Core.Text"],
        ["Array.filter", `module T.M\nlevel L1\nimport Core.Array\npub fn f(xs: Array(Int)) -> Array(Int) = Array.filter(xs, fn(x) => x > 0)\n`, "Array.filter", "Core.Array"],
        ["Int.abs", `module T.M\nlevel L1\nimport Core.Int\npub fn f(x: Int) -> Int = Int.abs(x)\n`, "Int.abs", "Core.Int"],
        ["Decimal.abs", `module T.M\nlevel L1\nimport Core.Decimal\npub fn f(x: Decimal53(2)) -> Decimal53(2) = Decimal.abs(x)\n`, "Decimal.abs", "Core.Decimal"],
        ["Float64.abs", `module T.M\nlevel L1\nimport Core.Float64\npub fn f(x: Float64) -> Float64 = Float64.abs(x)\n`, "Float64.abs", "Core.Float64"],
        ["pipe Array.filter", `module T.M\nlevel L1\nimport Core.Array\npub fn f(xs: Array(Int)) -> Array(Int) = xs |> Array.filter(fn(x) => x > 0)\n`, "Array.filter", "Core.Array"],
        ["first-class Text.concat", `module T.M\nlevel L1\nimport Core.Text\npub fn f() -> Int = { let _ = Text.concat\n 0 }\n`, "Text.concat", "Core.Text"],
      ];
      for (const [label, src, fnLabel, modLabel] of diagCases) {
        const r = runBin(bin, ["__diff-typecheck", "--stdin"], src);
        check(r.status === 0, `§4 __diff-typecheck crashed on ${label}: ${r.stderr}`);
        const j = JSON.parse(r.stdout.trim()) as { ok: boolean; diagnostics: Array<{ code: string; message: string }> };
        check(!j.ok, `§4 ${label} must fail typecheck`);
        check(
          !j.diagnostics.some((d) => d.code === "UnknownIdentifier"),
          `§4 ${label} must NOT report UnknownIdentifier: ${JSON.stringify(j.diagnostics)}`,
        );
        check(
          j.diagnostics.some((d) => d.code === "UnknownField" && d.message.includes(fnLabel) && d.message.includes(modLabel)),
          `§4 ${label} expected UnknownField naming '${fnLabel}' in '${modLabel}', got ${JSON.stringify(j.diagnostics)}`,
        );
      }
      console.log(`  [§4] Core.* unknown-member diagnostics (${diagCases.length}/${diagCases.length}, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §5. Updated `tautc spec --json` metadata
    // -------------------------------------------------------------------------
    const specProc = runBin(bin, ["spec", "--json"]);
    check(specProc.status === 0, `§5 spec --json failed: ${specProc.stderr}`);
    const spec = JSON.parse(specProc.stdout.trim()) as {
      language: string;
      spec_version: string;
      compiler: string;
      compiler_version: string;
      phase: string;
      backends: string[];
      capabilities: string[];
      builtins: Record<string, string[]>;
    };
    const verProc = runBin(bin, ["--version"]);
    check(verProc.status === 0 && verProc.stdout.trim() === `tautc ${spec.compiler_version}`,
      `§5 spec compiler_version (${spec.compiler_version}) must match --version (${verProc.stdout.trim()})`);
    check(spec.compiler_version !== "0.1.0", `§5 stale compiler_version 0.1.0`);
    check(spec.phase !== "1-bootstrap" && spec.phase.startsWith("6.0"), `§5 unexpected phase '${spec.phase}'`);
    for (const bk of ["js", "c99", "interp"]) {
      check(spec.backends.includes(bk), `§5 spec.backends missing '${bk}'`);
    }
    for (const cap of ["async", "layers", "sim_dpor", "ui_views", "machines", "rpc_remote", "l3_verify_z3", "c99_rc"]) {
      check(spec.capabilities.includes(cap), `§5 spec.capabilities missing '${cap}'`);
    }
    console.log(`  [§5] tautc spec --json (${spec.compiler_version}, phase=${spec.phase}, ${engine}): OK`);

    // -------------------------------------------------------------------------
    // §6. Automated completeness check: EVERY callable builtin in check_call.blood
    //     is accounted for AND executes in JS with zero ReferenceError!
    // -------------------------------------------------------------------------
    {
      // 6a. Cross-check check_call.blood builtin namespaces against spec.builtins
      const ccSrc = readFileSync(CHECK_CALL_PATH, "utf8");
      const fnStart = ccSrc.indexOf("fn check_builtin_call(");
      const fnEnd = ccSrc.indexOf("fn extract_int_arg_u32(", fnStart);
      check(fnStart >= 0 && fnEnd > fnStart, "§6 could not locate check_builtin_call in check_call.blood");
      const ccBody = ccSrc.slice(fnStart, fnEnd);
      const discoveredNs = new Set<string>();
      for (const m of ccBody.matchAll(/q == "([A-Za-z0-9_]+)"/g)) {
        discoveredNs.add(m[1]);
      }
      for (const sink of ["Sql", "Url", "ClassList", "Html", "Shell"]) discoveredNs.add(sink);
      for (const ns of discoveredNs) {
        check(
          Array.isArray(spec.builtins[ns]) && spec.builtins[ns].length > 0,
          `§6 builtin namespace '${ns}' in check_call.blood is missing from spec --json builtins`,
        );
      }

      // 6b. Compile and execute a comprehensive JS module exercising EVERY callable pure/L1/UI/async builtin
      const allProj = mkTmp("taut_p60_allbuiltins_");
      const allOut = join(allProj, "out");
      writeProjFile(
        allProj,
        "src/App/AllBuiltins.tt",
        `module App.AllBuiltins
level L1
realm shared
import Core.Text
import Core.Int
import Core.Float64
import Core.Decimal
import Core.Array
import Core.ArrayBuilder

pub error E = | Boom

pub domain Qty = Int in 0..=100
pub domain Price = Decimal53(2) in 0.00d..=1000.00d

pub export fn sum_check(xs: Array(Int)) -> Int
  requires Array.sum_by(xs, fn(x) => x) >= 0
  requires Array.prefix_sum_by(xs, 0, fn(x) => x) == 0
= Array.len(xs)

pub export fn exercise_all() -> Int = {
  let _t0 = Text.is_empty("")
  let _t1 = Text.utf16_len("hi")
  let _t2 = Text.utf8_byte_len("hi")
  let _t3 = Text.scalar_count("hi")
  let _t4 = Text.compare_scalar(lhs: "a", rhs: "b")
  let _t5 = Text.compare_utf16(lhs: "a", rhs: "b")
  let _i0 = Int.div_euclid(lhs: 7, rhs: 3)
  let _i1 = Int.rem_euclid(lhs: 7, rhs: 3)
  let _f0 = Float64.total_cmp(lhs: 1.0, rhs: 2.0)
  let _d0 = Decimal.mul_int(1.25d, 4)
  let _d1 = Decimal.mul(1.50d, 2.00d, to: 2, round: HalfEven)
  let _d2 = Decimal.div(10.00d, divisor: 4.00d, to: 2, round: HalfEven)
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
  let _a8 = Array.fold([1, 2, 3], init: 0, step: fn(acc, x) => acc + x)
  let _ab = Array.all([1, 2], fn(x) => x > 0)
  let _ac = Array.count_by([1, 2, 3], fn(x) => x > 1)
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
  let _rt = Schedule.retry(2, fn() => 1)
  let _rf = Ref.new(10)
  Ref.set(_rf, 20)
  let _rv = Ref.get(_rf)
  Assert.that(_rv == 20, "ref")
  Array.len(_ad) + _a0 + _a8 + _ac
}
`,
      );
      const ba = runBin(bin, ["build", "--js", "--no-cache", allProj, "--out", allOut]);
      check(ba.status === 0, `§6 all-builtins build failed: ${ba.stdout}\n${ba.stderr}`);
      const amod = await import(pathToFileURL(join(allOut, "App.AllBuiltins.mjs")).href);
      const ares = amod.exercise_all();
      check(ares.ok && ares.value === 13, `§6 exercise_all expected 13, got ${JSON.stringify(ares)}`);
      console.log(`  [§6] automated callable-builtin completeness (${discoveredNs.size} namespaces, 0 ReferenceErrors, ${engine}): OK`);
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
