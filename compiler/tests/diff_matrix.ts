/**
 * Taut Phase 1 — Permanent Generated Matrix Suite (`diff_matrix.ts`)
 *
 * Cross-runtime safe on BOTH Bun 1.4.5 (JSC) and Node v26.15.1 (V8).
 *
 * Exhaustively cross-checks **Phase 0A == `taut_interp` == `taut_js` (default & specs)**
 * across three deterministic generated matrices:
 *   1. Matrix 1 (Context × Shape Runtime Parity, ~560 programs, depth 0–2)
 *   2. Matrix 2 (Opaque Type Conversion Matrix, ~160+ programs, both `Pos -> Int` & `Int -> Pos`)
 *   3. Matrix 3 (`ArrayBuilder` Closure & Alias Soundness Matrix, ~60+ programs, vs Phase 0A)
 *
 * Usage:
 *   bun run compiler/tests/diff_matrix.ts <path-to-tautc> [--filter <substr>]
 *   node compiler/tests/diff_matrix.ts <path-to-tautc> [--filter <substr>]
 *   bun run compiler/tests/diff_matrix.ts --tautc <path-to-tautc>
 */

import { oracleInput, tautInput } from "./oracleInput.ts";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { TautTrap } from "../../phase0/0a-kernel/src/errors.ts";
import { type TautValue, runModuleFn, vInt } from "../../phase0/0a-kernel/src/interpreter.ts";
import { parseModule } from "../../phase0/0a-kernel/src/parser.ts";
import { typecheckModule } from "../../phase0/0a-kernel/src/typecheck.ts";

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

type EvalOutcome =
  | { status: "ok"; value: unknown }
  | { status: "trap"; kind: string; message?: string };

function oracleToTagged(v: TautValue): unknown {
  switch (v.kind) {
    case "Int":
      return { k: "Int", v: String(v.value) };
    case "Bool":
      return { k: "Bool", v: v.value };
    case "Text":
      return { k: "Text", v: v.value };
    default:
      return v;
  }
}

function isTrapKindCompat(ora: string, got: string): boolean {
  if (ora === got) return true;
  if (ora === "DivByZero" && got === "DivisionByZero") return true;
  if (ora === "DivisionByZero" && got === "DivByZero") return true;
  return false;
}

function runTautcAsync(bin: string, args: string[], stdin?: string): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => { stdout += c.toString("utf8"); });
    child.stderr.on("data", (c: Buffer) => { stderr += c.toString("utf8"); });
    child.on("close", (code) => resolve({ status: code ?? -1, stdout, stderr }));
    child.on("error", (err) => resolve({ status: -1, stdout, stderr: String(err) }));
    if (stdin !== undefined) {
      child.stdin.write(tautInput(stdin));
    }
    child.stdin.end();
  });
}

function runTautcSync(bin: string, args: string[], stdin?: string): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(bin, args, {
      input: stdin === undefined ? undefined : tautInput(stdin),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
    return { status: 0, stdout, stderr: "" };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? -1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, idx: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}

interface MatrixFn {
  id: string;
  fnName: string;
  arg: number;
  srcBody: string;
  nativeExpectInt?: number;
  nativeExpectTrap?: string;
  nativeExpectReject?: boolean;
}

interface MatrixModule {
  modName: string;
  header: string;
  fns: MatrixFn[];
  extraDecls?: string;
}

interface Failure {
  id: string;
  detail: string;
}

const CONCURRENCY = 8;

const RUNTIME_MATRIX_ALLOW_ACCEPT = new Set<string>([]);

async function runRuntimeMatrix(
  bin: string,
  matrixName: string,
  mods: MatrixModule[],
  filter: string | null,
): Promise<{ total: number; failures: Failure[]; oracleRejected: number }> {
  const filteredMods = mods
    .map((m) => ({
      ...m,
      fns: m.fns.filter((f) => !filter || f.id.includes(filter)),
    }))
    .filter((m) => m.fns.length > 0);

  const failures: Failure[] = [];
  let total = 0;
  let oracleRejected = 0;

  await mapLimit(filteredMods, 4, async (mod) => {
    // 1. Validate each fn individually with Phase 0A; assert rejection parity for oracle-rejected fns!
    const validFns: Array<{ fn: MatrixFn; oracleDefault: EvalOutcome; oracleSpecs: EvalOutcome }> = [];
    const nativeOnlyFns: Array<{ fn: MatrixFn; oracleDefault: EvalOutcome; oracleSpecs: EvalOutcome }> = [];
    const rejectedFns: Array<{ fn: MatrixFn; singleSrc: string; oraErr: string }> = [];
    for (const fn of mod.fns) {
      if (fn.nativeExpectInt !== undefined) {
        const okOut: EvalOutcome = { status: "ok", value: { k: "Int", v: String(fn.nativeExpectInt) } };
        nativeOnlyFns.push({ fn, oracleDefault: okOut, oracleSpecs: okOut });
        continue;
      }
      if (fn.nativeExpectReject) {
        const singleSrc = `module ${mod.modName}\n${mod.header}\n${mod.extraDecls ?? ""}\n${fn.srcBody}\n`;
        rejectedFns.push({ fn, singleSrc, oraErr: "native-only reject (StaticText)" });
        continue;
      }
      if (fn.nativeExpectTrap !== undefined) {
        const trapOut: EvalOutcome = { status: "trap", kind: fn.nativeExpectTrap };
        nativeOnlyFns.push({ fn, oracleDefault: trapOut, oracleSpecs: trapOut });
        continue;
      }
      const singleSrc = `module ${mod.modName}\n${mod.header}\n${mod.extraDecls ?? ""}\n${fn.srcBody}\n`;
      let checked: ReturnType<typeof typecheckModule>;
      try {
        checked = typecheckModule(parseModule(oracleInput(singleSrc)));
      } catch (err) {
        oracleRejected++;
        rejectedFns.push({ fn, singleSrc, oraErr: err instanceof Error ? err.message : String(err) });
        continue;
      }
      const runOra = (checkContracts: boolean): EvalOutcome => {
        try {
          const res = runModuleFn(checked, fn.fnName, [vInt(fn.arg)], { checkContracts }) as unknown as
            | { ok: true; value: TautValue }
            | { ok: false; error: unknown };
          if (res && typeof res === "object" && "ok" in res) {
            return res.ok
              ? { status: "ok", value: oracleToTagged(res.value) }
              : { status: "trap", kind: "Err", message: JSON.stringify(res.error) };
          }
          return { status: "ok", value: oracleToTagged(res as unknown as TautValue) };
        } catch (err) {
          if (err instanceof TautTrap) {
            return { status: "trap", kind: err.kind, message: err.message };
          }
          const e = err as { kind?: string; name?: string; message?: string };
          return { status: "trap", kind: e.kind ?? e.name ?? "Error", message: e.message };
        }
      };
      validFns.push({ fn, oracleDefault: runOra(false), oracleSpecs: runOra(true) });
    }
    if (rejectedFns.length > 0) {
      await mapLimit(rejectedFns, CONCURRENCY, async ({ fn, singleSrc, oraErr }) => {
        total++;
        const nat = await runTautcAsync(bin, ["__diff-typecheck", "--stdin"], singleSrc);
        if (nat.status !== 0) {
          failures.push({ id: `${fn.id}-reject`, detail: `__diff-typecheck exit ${nat.status}: ${(nat.stderr || nat.stdout).slice(0, 140)}` });
          return;
        }
        let natOk = false;
        try {
          const j = JSON.parse(nat.stdout.trim()) as { ok?: boolean };
          natOk = Boolean(j.ok);
        } catch {
          failures.push({ id: `${fn.id}-reject`, detail: `bad JSON from __diff-typecheck: ${nat.stdout.slice(0, 120)}` });
          return;
        }
        if (natOk && !RUNTIME_MATRIX_ALLOW_ACCEPT.has(fn.id)) {
          failures.push({ id: `${fn.id}-reject`, detail: `UNSOUND ACCEPT: oracle=ERR(${oraErr.slice(0, 90)}) vs tautc=OK` });
        }
      });
    }
    if (nativeOnlyFns.length > 0) {
      await mapLimit(nativeOnlyFns, CONCURRENCY, async ({ fn, oracleDefault, oracleSpecs }) => {
        const singleSrc = `module ${mod.modName}\n${mod.header}\n${mod.extraDecls ?? ""}\n${fn.srcBody}\n`;
        for (const specs of [false, true]) {
          total++;
          const tag = specs ? "specs" : "default";
          const expected = specs ? oracleSpecs : oracleDefault;
          const evArgs = ["__diff-eval", "--stdin", "--fn", `${mod.modName}.${fn.fnName}`, "--args", JSON.stringify([oracleToTagged(vInt(fn.arg))])];
          if (!specs) evArgs.push("--no-contracts");
          const ev = await runTautcAsync(bin, evArgs, singleSrc);
          if (ev.status !== 0) {
            failures.push({ id: `${fn.id}-${tag}`, detail: `interp exit ${ev.status}: ${(ev.stderr || ev.stdout).trim().slice(0, 180)}` });
            continue;
          }
          const nat = JSON.parse(ev.stdout.trim()) as EvalOutcome;
          if (!outcomesMatch(expected, nat)) {
            failures.push({ id: `${fn.id}-${tag}`, detail: `interp mismatch: expected=${fmtOut(expected)} vs interp=${fmtOut(nat)}` });
          }
          const outDir = makeTempDir(`dm-${fn.fnName}-${tag}-`);
          const bArgs = ["build", "--js", "--no-cache", "--stdin", "--out", outDir];
          if (specs) bArgs.push("--runtime-check-specs");
          const br = runTautcSync(bin, bArgs, singleSrc);
          if (br.status !== 0) {
            failures.push({ id: `${fn.id}-${tag}`, detail: `js build failed: ${(br.stderr || br.stdout).trim().slice(0, 180)}` });
            continue;
          }
          const jm = (await import(pathToFileURL(join(outDir, `${mod.modName}.mjs`)).href)) as Record<string, (...a: unknown[]) => unknown>;
          const jsOut = callJsExport(jm[fn.fnName]!, fn.arg);
          if (!outcomesMatch(expected, jsOut)) {
            failures.push({ id: `${fn.id}-${tag}`, detail: `JS mismatch: expected=${fmtOut(expected)} vs js=${fmtOut(jsOut)}` });
          }
        }
      });
    }
    if (validFns.length === 0) return;

    // 2. Assemble one combined module for fast `taut_js` compilation + `taut_interp` evaluation.
    const combinedSrc =
      `module ${mod.modName}\n${mod.header}\n${mod.extraDecls ?? ""}\n` +
      validFns.map((x) => x.fn.srcBody).join("\n") +
      "\n";

    // Confirm combined module also typechecks in Phase 0A; fall back to per-fn if needed.
    let combinedOk = true;
    try {
      typecheckModule(parseModule(oracleInput(combinedSrc)));
    } catch {
      combinedOk = false;
    }

    if (!combinedOk) {
      // Fall back to per-fn verification so one bad interaction never hides others.
      await mapLimit(validFns, CONCURRENCY, async ({ fn, oracleDefault, oracleSpecs }) => {
        total++;
        const singleSrc = `module ${mod.modName}\n${mod.header}\n${mod.extraDecls ?? ""}\n${fn.srcBody}\n`;
        for (const specs of [false, true]) {
          const tag = specs ? "specs" : "default";
          const oracle = specs ? oracleSpecs : oracleDefault;
          const evArgs = ["__diff-eval", "--stdin", "--fn", `${mod.modName}.${fn.fnName}`, "--args", JSON.stringify([oracleToTagged(vInt(fn.arg))])];
          if (!specs) evArgs.push("--no-contracts");
          const ev = await runTautcAsync(bin, evArgs, singleSrc);
          if (ev.status !== 0) {
            failures.push({ id: `${fn.id}-${tag}`, detail: `interp exit ${ev.status}: ${(ev.stderr || ev.stdout).trim().slice(0, 180)}` });
            continue;
          }
          const nat = JSON.parse(ev.stdout.trim()) as EvalOutcome;
          if (!outcomesMatch(oracle, nat)) {
            failures.push({ id: `${fn.id}-${tag}`, detail: `interp mismatch: oracle=${fmtOut(oracle)} vs interp=${fmtOut(nat)}` });
          }
          const outDir = makeTempDir(`dm-${fn.fnName}-${tag}-`);
          const bArgs = ["build", "--js", "--no-cache", "--stdin", "--out", outDir];
          if (specs) bArgs.push("--runtime-check-specs");
          const br = runTautcSync(bin, bArgs, singleSrc);
          if (br.status !== 0) {
            failures.push({ id: `${fn.id}-${tag}`, detail: `js build failed: ${(br.stderr || br.stdout).trim().slice(0, 180)}` });
            continue;
          }
          const jm = (await import(pathToFileURL(join(outDir, `${mod.modName}.mjs`)).href)) as Record<string, (...a: unknown[]) => unknown>;
          const jsOut = callJsExport(jm[fn.fnName]!, fn.arg);
          if (!outcomesMatch(oracle, jsOut)) {
            failures.push({ id: `${fn.id}-${tag}`, detail: `JS mismatch: oracle=${fmtOut(oracle)} vs js=${fmtOut(jsOut)}` });
          }
        }
      });
      return;
    }

    // 3. Build JS (`default` & `specs`) ONCE for the whole batch module!
    const jsMods: Array<{ specs: boolean; exports: Record<string, (...a: unknown[]) => unknown> | null; err?: string }> = [];
    for (const specs of [false, true]) {
      const outDir = makeTempDir(`dm-${mod.modName}-${specs ? "s" : "d"}-`);
      const bArgs = ["build", "--js", "--no-cache", "--stdin", "--out", outDir];
      if (specs) bArgs.push("--runtime-check-specs");
      const br = await runTautcAsync(bin, bArgs, combinedSrc);
      if (br.status !== 0) {
        jsMods.push({ specs, exports: null, err: (br.stderr || br.stdout).trim().slice(0, 220) });
      } else {
        try {
          const jm = (await import(pathToFileURL(join(outDir, `${mod.modName}.mjs`)).href)) as Record<string, (...a: unknown[]) => unknown>;
          jsMods.push({ specs, exports: jm });
        } catch (err) {
          jsMods.push({ specs, exports: null, err: String(err).slice(0, 220) });
        }
      }
    }

    // 4. Write combined module once to a temp file for fast `__diff-eval` without piping huge stdin each time.
    const evalDir = makeTempDir(`dm-ev-${mod.modName}-`);
    writeFileSync(join(evalDir, "taut.toml"), `[project]\nname = "dm"\n`);
    mkdirSync(join(evalDir, "src"), { recursive: true });
    writeFileSync(join(evalDir, "src", `${mod.modName}.tt`), tautInput(combinedSrc));

    // 5. Execute all functions in `taut_interp` (default & specs) and `taut_js` (default & specs).
    await mapLimit(validFns, CONCURRENCY, async ({ fn, oracleDefault, oracleSpecs }) => {
      for (const jm of jsMods) {
        const tag = jm.specs ? "specs" : "default";
        const oracle = jm.specs ? oracleSpecs : oracleDefault;
        total++;
        // Check `taut_interp`.
        const evArgs = ["__diff-eval", evalDir, "--fn", `${mod.modName}.${fn.fnName}`, "--args", JSON.stringify([oracleToTagged(vInt(fn.arg))])];
        if (!jm.specs) evArgs.push("--no-contracts");
        const ev = await runTautcAsync(bin, evArgs);
        if (ev.status !== 0) {
          failures.push({ id: `${fn.id}-${tag}`, detail: `interp exit ${ev.status}: ${(ev.stderr || ev.stdout).trim().slice(0, 180)}` });
        } else {
          const nat = JSON.parse(ev.stdout.trim()) as EvalOutcome;
          if (!outcomesMatch(oracle, nat)) {
            failures.push({ id: `${fn.id}-${tag}`, detail: `interp mismatch: oracle=${fmtOut(oracle)} vs interp=${fmtOut(nat)}` });
          }
        }
        // Check `taut_js`.
        if (!jm.exports) {
          failures.push({ id: `${fn.id}-${tag}`, detail: `JS module build/load failed: ${jm.err}` });
        } else {
          const jsFn = jm.exports[fn.fnName];
          if (!jsFn) {
            failures.push({ id: `${fn.id}-${tag}`, detail: `JS export ${fn.fnName} missing` });
          } else {
            const jsOut = callJsExport(jsFn, fn.arg);
            if (!outcomesMatch(oracle, jsOut)) {
              failures.push({ id: `${fn.id}-${tag}`, detail: `JS mismatch: oracle=${fmtOut(oracle)} vs js=${fmtOut(jsOut)}` });
            }
          }
        }
      }
    });
  });

  if (failures.length > 0) {
    console.error(`[${matrixName}] ${failures.length} failure(s) out of ${total}:`);
    for (const f of failures.slice(0, 25)) {
      console.error(`  FAIL [${f.id}]: ${f.detail}`);
    }
    if (failures.length > 25) console.error(`  ... and ${failures.length - 25} more`);
  }
  return { total, failures, oracleRejected };
}

function callJsExport(fn: (...a: unknown[]) => unknown, arg: number): EvalOutcome {
  try {
    const r = fn(arg) as { ok?: boolean; value?: unknown; error?: unknown };
    if (r && typeof r === "object" && "ok" in r) {
      if (r.ok) return { status: "ok", value: { k: "Int", v: String(r.value) } };
      return { status: "trap", kind: "Err", message: JSON.stringify(r.error) };
    }
    return { status: "ok", value: { k: "Int", v: String(r) } };
  } catch (err) {
    const e = err as { kind?: string; name?: string; message?: string };
    return { status: "trap", kind: e.kind ?? e.name ?? "Error", message: e.message };
  }
}

function outcomesMatch(ora: EvalOutcome, got: EvalOutcome): boolean {
  if (ora.status !== got.status) return false;
  if (ora.status === "ok" && got.status === "ok") {
    return JSON.stringify(ora.value) === JSON.stringify(got.value);
  }
  if (ora.status === "trap" && got.status === "trap") {
    return isTrapKindCompat(ora.kind, got.kind);
  }
  return false;
}

function fmtOut(o: EvalOutcome): string {
  return o.status === "ok" ? `ok(${JSON.stringify(o.value)})` : `trap(${o.kind})`;
}

// =========================================================================
// Matrix 1: Context × Shape Runtime Parity (depth 0–2)
// =========================================================================
function buildContextShapeMatrix(): MatrixModule[] {
  const HDR = [
    `realm shared`,
    `import Core.Array`,
    `import Core.ArrayBuilder`,
    `pub domain D = Int in 0..=10`,
    `pub struct RC { v: (D, Int) }`,
    `pub struct Box(a) { val: a }`,
    `pub type W(a) = | W(a)`,
    `pub type WR(a) = | WR { f: a }`,
    `pub type WrapR(a) = | WR { f: a }`,
    `pub error E = | Boom`,
    `fn may(n: Int) -> Int fails { E } = { if n == 6 { fail E.Boom } else { n } }`,
    `fn id(v: a) -> a = v`,
    `fn sink(x: a) -> Int = 7`,
    `fn tk(v: D) -> Int = 7`,
  ].join("\n");

  interface Shape {
    name: string;
    ty: string;
    expr: string;
    base: string;
    setup: string;
  }

  const shapes: Shape[] = [
    { name: "rc-lit", ty: "RC", expr: "RC { v: (q + q, 1 / (n - n)) }", base: "RC { v: (q, 1) }", setup: "" },
    { name: "rc-spread", ty: "RC", expr: "RC { ..rc, v: (q + q, 1 / (n - n)) }", base: "rc", setup: "let rc = RC { v: (q, 1) }\n  " },
    { name: "rec-spread", ty: "{ a: D, b: Int }", expr: "{ ..r, a: q + q }", base: "r", setup: "let r = { a: q, b: 1 }\n  " },
    { name: "rec-spread-z", ty: "{ a: D, b: Int }", expr: "{ ..r, a: q + q, b: 1 / (n - n) }", base: "r", setup: "let r = { a: q, b: 1 }\n  " },
    { name: "tup-dom-z", ty: "(D, Int)", expr: "(q + q, 1 / (n - n))", base: "(q, 1)", setup: "" },
    { name: "rec-tup-z", ty: "{ p: (D, Int) }", expr: "{ p: (q + q, 1 / (n - n)) }", base: "{ p: (q, 1) }", setup: "" },
    { name: "box-tup-z", ty: "Box((D, Int))", expr: "Box { val: (q + q, 1 / (n - n)) }", base: "Box { val: (q, 1) }", setup: "" },
    { name: "box-spread", ty: "Box((D, Int))", expr: "Box { ..bx, val: (q + q, 1 / (n - n)) }", base: "bx", setup: "let bx = Box { val: (q, 1) }\n  " },
    { name: "adt-w-tup", ty: "W((D, Int))", expr: "W((q + q, 1 / (n - n)))", base: "W((q, 1))", setup: "" },
    { name: "adt-wr-sp", ty: "WR({ a: D, b: Int })", expr: "WR { f: { ..r, a: q + q } }", base: "WR { f: r }", setup: "let r = { a: q, b: 1 }\n  " },
    { name: "adt-qwr-sp", ty: "WrapR({ a: D, b: Int })", expr: "WrapR.WR { f: { ..r, a: q + q } }", base: "WrapR.WR { f: r }", setup: "let r = { a: q, b: 1 }\n  " },
    { name: "arr-dom-z", ty: "Array(D)", expr: "[q + q, D.from_int(1 / (n - n))]", base: "[q]", setup: "" },
    { name: "arr-get-sp", ty: "{ a: D, b: Int }", expr: "Array.get([{ ..r, a: q + q }, r], 1)", base: "r", setup: "let r = { a: q, b: 1 }\n  " },
    { name: "arr-get-rc", ty: "RC", expr: "Array.get([RC { v: (q + q, 1 / (n - n)) }], 0)", base: "RC { v: (q, 1) }", setup: "" },
  ];

  interface Ctx {
    name: string;
    build: (s: Shape, fnName: string) => string;
  }

  const contexts: Ctx[] = [
    { name: "let-unann", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = ${s.expr}\n  7\n}` },
    { name: "let-ann", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x: ${s.ty} = ${s.expr}\n  7\n}` },
    { name: "ret-ann", build: (s, fn) => `fn h_${fn}(q: D, n: Int) -> ${s.ty} = {\n  ${s.setup}${s.expr}\n}\npub export fn ${fn}(n: Int) -> Int = {\n  let _x = h_${fn}(q: D.from_int(n), n: n)\n  7\n}` },
    { name: "tup-left", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = (${s.expr}, 1)\n  7\n}` },
    { name: "tup-ann", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x: (${s.ty}, Int) = (${s.expr}, 1)\n  7\n}` },
    { name: "arr1-unann", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = [${s.expr}]\n  7\n}` },
    { name: "arr1-ann", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x: Array(${s.ty}) = [${s.expr}]\n  7\n}` },
    { name: "arr2-unann", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = [${s.base}, ${s.expr}]\n  7\n}` },
    { name: "rec-unann", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = { p: ${s.expr}, k: 1 }\n  7\n}` },
    { name: "if1-unann", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = if n > 0 { ${s.expr} } else { ${s.base} }\n  7\n}` },
    { name: "if2-unann", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = if n == 0 { ${s.base} } else { ${s.expr} }\n  7\n}` },
    { name: "match1-unann", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = match n { 6 => ${s.expr}, _ => ${s.base}, }\n  7\n}` },
    { name: "match2-unann", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = match n { 0 => ${s.base}, _ => ${s.expr}, }\n  7\n}` },
    { name: "try-body", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = try { let _ = may(n: n + 1)?\n    ${s.expr} } catch { Boom => ${s.base}, }\n  7\n}` },
    { name: "catch-arm", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = try { let _ = may(n: n)?\n    ${s.base} } catch { Boom => ${s.expr}, }\n  7\n}` },
    { name: "id-call", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = id(v: ${s.expr})\n  7\n}` },
    { name: "id-id-call", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = id(v: id(v: ${s.expr}))\n  7\n}` },
    { name: "sink-call", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}sink(x: ${s.expr})\n}` },
    { name: "pipe-id", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = ${s.expr} |> id()\n  7\n}` },
    { name: "arr-get-dir", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = Array.get([${s.expr}, ${s.base}], 1)\n  7\n}` },
    { name: "arr-get-pipe", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = [${s.expr}, ${s.base}] |> Array.get(1)\n  7\n}` },
    { name: "arr-slice-dir", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = Array.slice([${s.expr}, ${s.base}], start: 1, end: 2)\n  7\n}` },
    { name: "arr-slice-pipe", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = [${s.expr}, ${s.base}] |> Array.slice(start: 1, end: 2)\n  7\n}` },
    { name: "arr-map-dir", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = Array.map([n], fn(i) => ${s.expr})\n  7\n}` },
    { name: "arr-map-pipe", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = [n] |> Array.map(fn(i) => ${s.expr})\n  7\n}` },
    { name: "arr-map-tup", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = (Array.map([n], fn(i) => ${s.expr}), 1)\n  7\n}` },
    { name: "arr-map-if", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = if n > 0 { Array.map([n], fn(i) => ${s.expr}) } else { [${s.base}] }\n  7\n}` },
    { name: "arr-map-id", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = id(v: Array.map([n], fn(i) => ${s.expr}))\n  7\n}` },
    { name: "arr-map-nested", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = Array.map([1], fn(j) => Array.map([n], fn(i) => ${s.expr}))\n  7\n}` },
    { name: "arr-fold-init-dir", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = Array.fold([1], init: ${s.expr}, step: fn(acc, x) => acc)\n  7\n}` },
    { name: "arr-fold-init-pipe", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = [1] |> Array.fold(init: ${s.expr}, step: fn(acc, x) => acc)\n  7\n}` },
    { name: "arr-fold-step-dir", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = Array.fold([1], init: ${s.base}, step: fn(acc, x) => ${s.expr})\n  7\n}` },
    { name: "arr-fold-step-pipe", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _x = [1] |> Array.fold(init: ${s.base}, step: fn(acc, x) => ${s.expr})\n  7\n}` },
    { name: "ab-push-unann", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _xs = Array.build(fn(k) => ArrayBuilder.push(k, ${s.expr}))\n  7\n}` },
    { name: "ab-dot-push-unann", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _xs = Array.build(fn(k) => k.push(${s.expr}))\n  7\n}` },
    { name: "ab-rec-push-unann", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _xs = Array.build(fn(k) => { let rb = { b: k }\n    (rb.b).push(${s.expr}) })\n  7\n}` },
    { name: "ab-push-ann", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _xs: Array(${s.ty}) = Array.build(fn(k) => ArrayBuilder.push(k, ${s.expr}))\n  7\n}` },
    { name: "ab-dot-push-ann", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _xs: Array(${s.ty}) = Array.build(fn(k) => k.push(${s.expr}))\n  7\n}` },
    { name: "ab-rec-push-ann", build: (s, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${s.setup}let _xs: Array(${s.ty}) = Array.build(fn(k) => { let rb = { b: k }\n    (rb.b).push(${s.expr}) })\n  7\n}` },
  ];

  // Pack 2 contexts per module (~28 fns per module -> ~20 modules total).
  const mods: MatrixModule[] = [];
  let modIdx = 0;
  for (let ci = 0; ci < contexts.length; ci += 2) {
    modIdx++;
    const modName = `DM1_${String(modIdx).padStart(2, "0")}`;
    const fns: MatrixFn[] = [];
    for (let k = ci; k < Math.min(ci + 2, contexts.length); k++) {
      const ctx = contexts[k]!;
      for (const sh of shapes) {
        const fnName = `f_${k}_${sh.name.replace(/-/g, "_")}`;
        fns.push({
          id: `m1/${ctx.name}/${sh.name}`,
          fnName,
          arg: 6,
          srcBody: ctx.build(sh, fnName),
        });
      }
    }
    mods.push({ modName, header: HDR, fns });
  }

  // Focused extra shapes: `Array.slice`, `Array.fold` in `tk`, nested `Array.map`, `reset`.
  const extras: MatrixFn[] = [
    {
      id: "m1/special/fold-init-tk",
      fnName: "f_sp_01",
      arg: 6,
      srcBody: `pub export fn f_sp_01(n: Int) -> Int = {\n  let q = D.from_int(n)\n  tk(v: Array.fold([1], init: q + q, step: fn(acc, x) => q))\n}`,
    },
    {
      id: "m1/special/pipe-fold-init-tk",
      fnName: "f_sp_02",
      arg: 6,
      srcBody: `pub export fn f_sp_02(n: Int) -> Int = {\n  let q = D.from_int(n)\n  tk(v: [1] |> Array.fold(init: q + q, step: fn(acc, x) => q))\n}`,
    },
    {
      id: "m1/special/slice-dir-oob",
      fnName: "f_sp_03",
      arg: 6,
      srcBody: `pub export fn f_sp_03(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x: Array(D) = Array.slice([q + q, q], start: 1, end: 2)\n  7\n}`,
    },
    {
      id: "m1/special/slice-pipe-oob",
      fnName: "f_sp_04",
      arg: 6,
      srcBody: `pub export fn f_sp_04(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x: Array(D) = [q + q, q] |> Array.slice(start: 1, end: 2)\n  7\n}`,
    },
    {
      id: "m1/special/slice-start-div0-oob",
      fnName: "f_sp_05",
      arg: 6,
      srcBody: `pub export fn f_sp_05(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x: Array(D) = Array.slice([q + q, q], start: 1 / (n - n), end: 2)\n  7\n}`,
    },
    {
      id: "m1/special/map-if-id-div0",
      fnName: "f_sp_06",
      arg: 6,
      srcBody: `pub export fn f_sp_06(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _z: Array(D) = id(v: if n > 0 { Array.map([n, 0], fn(i) => if i == 0 { q / (q - q) } else { q + q }) } else { [q] })\n  7\n}`,
    },
    {
      id: "m1/special/map-nested-id-div0",
      fnName: "f_sp_07",
      arg: 6,
      srcBody: `pub export fn f_sp_07(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _z: Array(Array(D)) = id(v: Array.map([1], fn(_) => Array.map([n, 0], fn(i) => if i == 0 { q / (q - q) } else { q + q })))\n  7\n}`,
    },
    {
      id: "m1/special/map-ret-tup",
      fnName: "f_sp_08",
      arg: 6,
      srcBody: `fn ret_sp08(q: D, n: Int) -> Array((D, Int)) = Array.map([1], fn(k) => (q + q, 1 / (n - n)))\npub export fn f_sp_08(n: Int) -> Int = {\n  let _z = ret_sp08(q: D.from_int(n), n: n)\n  7\n}`,
    },
    {
      id: "m1/special/rec-spread-reset",
      fnName: "f_sp_09",
      arg: 6,
      srcBody: `fn reset_sp09(r: { x: D }) -> { x: Int } = { { ..r, x: 99 } }\npub export fn f_sp_09(n: Int) -> Int = {\n  reset_sp09(r: { x: D.from_int(n) }).x\n}`,
    },
    {
      id: "m1/special/arr-slice-rc-pipe",
      fnName: "f_sp_10",
      arg: 6,
      srcBody: `pub export fn f_sp_10(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x: Array(RC) = [RC { v: (q + q, 1 / (n - n)) }] |> Array.slice(start: 0, end: 1)\n  7\n}`,
    },
    {
      id: "m1/special/fold-step-tup-in-tup",
      fnName: "f_sp_11",
      arg: 6,
      srcBody: `pub export fn f_sp_11(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let p = (Array.fold([1], init: (q, 1), step: fn(acc, x) => (q + q, 1 / (n - n))), 1)\n  p.1\n}`,
    },
    {
      id: "m1/special/recvar-if-b",
      fnName: "f_sp_12",
      arg: 6,
      srcBody: `pub type A_sp = | R { x: Int } | Z\npub type B_sp = | R { x: Int } | Z\npub export fn f_sp_12(n: Int) -> Int = {\n  let y = if n > 9 { B_sp.Z } else { R { x: n } }\n  match y { B_sp.R { x } => x, B_sp.Z => 0, }\n}`,
    },
  ];
  mods.push({ modName: "DM1_SP", header: HDR, fns: extras });
  return mods;
}

// =========================================================================
// Matrix 2: Opaque Type Conversion Matrix (`Pos -> Int` & `Int -> Pos`)
// =========================================================================
function buildOpaqueMatrix(): MatrixModule[] {
  const HDR = [
    `realm shared`,
    `import Core.Array`,
    `pub opaque type Pos = Int`,
    `  invariant self > 0`,
    `pub error OE = | Boom`,
    `fn mk_p(x: Int) -> Pos = x`,
    `fn may_o(n: Int) -> Int fails { OE } = { if n == 6 { fail OE.Boom } else { n } }`,
    `fn id(v: a) -> a = v`,
  ].join("\n");

  const dirs: Array<{ name: string; srcTy: string; dstTy: string; val: string; alt: string }> = [
    { name: "p2i", srcTy: "Pos", dstTy: "Int", val: "p", alt: "n" },
    { name: "i2p", srcTy: "Int", dstTy: "Pos", val: "n", alt: "p" },
  ];

  const shapes: Array<{ name: string; wrap: (e: string, a: string) => string; ty: (t: string) => string }> = [
    { name: "scalar", wrap: (e) => e, ty: (t) => t },
    { name: "tuple", wrap: (e, a) => `(${e}, ${a})`, ty: (t) => `(${t}, ${t})` },
    { name: "record", wrap: (e) => `{ x: ${e} }`, ty: (t) => `{ x: ${t} }` },
    { name: "array", wrap: (e, a) => `[${e}, ${a}]`, ty: (t) => `Array(${t})` },
  ];

  const contexts: Array<{ name: string; build: (sh: typeof shapes[number], d: typeof dirs[number], fn: string) => string }> = [
    { name: "let", build: (sh, d, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let p = mk_p(x: n)\n  let _z: ${sh.ty(d.dstTy)} = ${sh.wrap(d.val, d.alt)}\n  7\n}` },
    { name: "if", build: (sh, d, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let p = mk_p(x: n)\n  let _z: ${sh.ty(d.dstTy)} = if n > 0 { ${sh.wrap(d.val, d.alt)} } else { ${sh.wrap(d.alt, d.val)} }\n  7\n}` },
    { name: "elseif", build: (sh, d, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let p = mk_p(x: n)\n  let _z: ${sh.ty(d.dstTy)} = if n == 0 { ${sh.wrap(d.alt, d.alt)} } else if n > 0 { ${sh.wrap(d.val, d.alt)} } else { ${sh.wrap(d.alt, d.val)} }\n  7\n}` },
    { name: "match", build: (sh, d, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let p = mk_p(x: n)\n  let _z: ${sh.ty(d.dstTy)} = match n { 0 => ${sh.wrap(d.alt, d.alt)}, _ => ${sh.wrap(d.val, d.alt)}, }\n  7\n}` },
    { name: "id", build: (sh, d, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let p = mk_p(x: n)\n  let _z: ${sh.ty(d.dstTy)} = id(v: ${sh.wrap(d.val, d.alt)})\n  7\n}` },
    { name: "id-if", build: (sh, d, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let p = mk_p(x: n)\n  let _z: ${sh.ty(d.dstTy)} = id(v: if n > 0 { ${sh.wrap(d.val, d.alt)} } else { ${sh.wrap(d.alt, d.val)} })\n  7\n}` },
    { name: "map-dir", build: (sh, d, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let p = mk_p(x: n)\n  let _z: Array(${sh.ty(d.dstTy)}) = Array.map([n], fn(i) => if n > 0 { ${sh.wrap(d.val, d.alt)} } else { ${sh.wrap(d.alt, d.val)} })\n  7\n}` },
    { name: "map-pipe", build: (sh, d, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let p = mk_p(x: n)\n  let _z: Array(${sh.ty(d.dstTy)}) = [n] |> Array.map(fn(i) => if n > 0 { ${sh.wrap(d.val, d.alt)} } else { ${sh.wrap(d.alt, d.val)} })\n  7\n}` },
    { name: "id-map-dir", build: (sh, d, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let p = mk_p(x: n)\n  let _z: Array(${sh.ty(d.dstTy)}) = id(v: Array.map([n], fn(i) => if n > 0 { ${sh.wrap(d.val, d.alt)} } else { ${sh.wrap(d.alt, d.val)} }))\n  7\n}` },
    { name: "id-map-pipe", build: (sh, d, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let p = mk_p(x: n)\n  let _z: Array(${sh.ty(d.dstTy)}) = id(v: [n] |> Array.map(fn(i) => if n > 0 { ${sh.wrap(d.val, d.alt)} } else { ${sh.wrap(d.alt, d.val)} }))\n  7\n}` },
    { name: "arrget-dir", build: (sh, d, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let p = mk_p(x: n)\n  let _z: ${sh.ty(d.dstTy)} = Array.get([${sh.wrap(d.val, d.alt)}, ${sh.wrap(d.alt, d.val)}], 0)\n  7\n}` },
    { name: "arrget-pipe", build: (sh, d, fn) => `pub export fn ${fn}(n: Int) -> Int = {\n  let p = mk_p(x: n)\n  let _z: ${sh.ty(d.dstTy)} = [${sh.wrap(d.val, d.alt)}, ${sh.wrap(d.alt, d.val)}] |> Array.get(0)\n  7\n}` },
  ];

  // 2 directions × 4 shapes × 12 contexts = 96 combinations × 2 modes = 192 runtime checks.
  const mods: MatrixModule[] = [];
  for (let di = 0; di < dirs.length; di++) {
    const d = dirs[di]!;
    for (let si = 0; si < shapes.length; si++) {
      const sh = shapes[si]!;
      const modName = `DM2_${d.name}_${sh.name}`;
      const fns: MatrixFn[] = contexts.map((ctx, ci) => {
        const fnName = `o_${ci}`;
        return {
          id: `m2/${d.name}/${sh.name}/${ctx.name}`,
          fnName,
          arg: 6,
          srcBody: ctx.build(sh, d, fnName),
        };
      });
      mods.push({ modName, header: HDR, fns });
    }
  }
  // Commit 88 (Opus): `try`/`catch` opaque conversions (`Int -> Pos` & `Pos -> Int`).
  mods.push({
    modName: "DM2_TRY_OP",
    header: HDR,
    fns: [
      {
        id: "m2/try/i2p-scalar",
        fnName: "ot_0",
        arg: 6,
        srcBody: `pub export fn ot_0(n: Int) -> Int = {\n  let _p: Pos = try { let _ = may_o(n: n)?\n    mk_p(x: 1) } catch { Boom => 5, }\n  7\n}`,
      },
      {
        id: "m2/try/p2i-scalar",
        fnName: "ot_1",
        arg: 6,
        srcBody: `pub export fn ot_1(n: Int) -> Int = {\n  let _x: Int = try { let _ = may_o(n: n)?\n    5 } catch { Boom => mk_p(x: 1), }\n  7\n}`,
      },
      {
        id: "m2/try/i2p-rec",
        fnName: "ot_2",
        arg: 6,
        srcBody: `pub export fn ot_2(n: Int) -> Int = {\n  let _p: { x: Pos } = try { let _ = may_o(n: n)?\n    { x: mk_p(x: 1) } } catch { Boom => { x: 5 }, }\n  7\n}`,
      },
      {
        id: "m2/try/p2i-rec",
        fnName: "ot_3",
        arg: 6,
        srcBody: `pub export fn ot_3(n: Int) -> Int = {\n  let _x: { x: Int } = try { let _ = may_o(n: n)?\n    { x: 5 } } catch { Boom => { x: mk_p(x: 1) }, }\n  7\n}`,
      },
    ],
  });
  return mods;
}

// =========================================================================
// Matrix 3: `ArrayBuilder` Closure & Alias Soundness Matrix (vs Phase 0A)
// =========================================================================
async function runBuilderAliasMatrix(
  bin: string,
  filter: string | null,
): Promise<{ total: number; failures: Failure[] }> {
  const HDR = [
    `realm shared`,
    `import Core.Array`,
    `import Core.ArrayBuilder`,
    `pub struct H(a) { b: ArrayBuilder(a) }`,
    `pub struct Cf(a) { f: fn(a) -> () }`,
    `pub struct H2(a, c) { x: ArrayBuilder(a), y: ArrayBuilder(c) }`,
    `pub type GB(a) = | GB(ArrayBuilder(a))`,
    `pub type G(a) = | G(a)`,
    `pub type W(a) = | W { p: (ArrayBuilder(a), Int) }`,
    `pub opaque type OWrap(a) = a`,
    `fn mkf(b: ArrayBuilder(a)) -> fn(a) -> () = fn(x) => ArrayBuilder.push(b, x)`,
    `fn apply(f: fn(a) -> (), v: a) -> () = f(v)`,
  ].join("\n");

  const cases: Array<[string, string]> = [
    // Closure alias unsound & sound
    ["mkf-bad", `let _xs = Array.build(fn(b) => {\n  let tmp = mkf(b: b)\n  let w: fn(Text) -> () = tmp\n  w("boo")\n  ArrayBuilder.push(b, 1)\n})`],
    ["mkf-ok", `let _xs = Array.build(fn(b) => {\n  let tmp = mkf(b: b)\n  let w: fn(Int) -> () = tmp\n  w(1)\n  ArrayBuilder.push(b, 2)\n})`],
    ["mkf-rev-bad", `let _xs = Array.build(fn(b) => {\n  let tmp = mkf(b: b)\n  ArrayBuilder.push(b, 1)\n  let w: fn(Text) -> () = tmp\n  w("boo")\n})`],
    ["ret-b-bad", `let _xs = Array.build(fn(b) => {\n  let tmp = fn() => b\n  let w: fn() -> ArrayBuilder(Text) = tmp\n  ArrayBuilder.push(w(), "boo")\n  ArrayBuilder.push(b, 1)\n})`],
    ["ret-b-ok", `let _xs = Array.build(fn(b) => {\n  let tmp = fn() => b\n  let w: fn() -> ArrayBuilder(Int) = tmp\n  ArrayBuilder.push(w(), 1)\n  ArrayBuilder.push(b, 2)\n})`],
    ["ret-b-rev-bad", `let _xs = Array.build(fn(b) => {\n  let tmp = fn() => b\n  ArrayBuilder.push(b, 1)\n  let w: fn() -> ArrayBuilder(Text) = tmp\n  ArrayBuilder.push(w(), "boo")\n})`],
    ["cf-struct-bad", `let _xs = Array.build(fn(b) => {\n  let c = Cf { f: fn(x) => ArrayBuilder.push(b, x) }\n  let w: Cf(Text) = c\n  (w.f)("boo")\n  ArrayBuilder.push(b, 1)\n})`],
    ["cf-struct-ok", `let _xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {\n  let c = Cf { f: fn(x: Int) => ArrayBuilder.push(b, x) }\n  let w: Cf(Int) = c\n  (w.f)(1)\n  ArrayBuilder.push(b, 2)\n})`],
    ["tup-fn-bad", `let _xs = Array.build(fn(b) => {\n  let t = (fn(x) => ArrayBuilder.push(b, x), 1)\n  let w: (fn(Text) -> (), Int) = t\n  (w.0)("boo")\n  ArrayBuilder.push(b, 1)\n})`],
    ["tup-fn-ok", `let _xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {\n  let t = (fn(x: Int) => ArrayBuilder.push(b, x), 1)\n  let w: (fn(Int) -> (), Int) = t\n  (w.0)(1)\n  ArrayBuilder.push(b, 2)\n})`],
    ["rec-fn-bad", `let _xs = Array.build(fn(b) => {\n  let r = { f: fn(x) => ArrayBuilder.push(b, x) }\n  let w: { f: fn(Text) -> () } = r\n  (w.f)("boo")\n  ArrayBuilder.push(b, 1)\n})`],
    ["rec-fn-ok", `let _xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {\n  let r = { f: fn(x: Int) => ArrayBuilder.push(b, x) }\n  let w: { f: fn(Int) -> () } = r\n  (w.f)(1)\n  ArrayBuilder.push(b, 2)\n})`],
    ["apply-bad", `let _xs = Array.build(fn(b) => {\n  apply(f: fn(x) => ArrayBuilder.push(b, x), v: "boo")\n  ArrayBuilder.push(b, 1)\n})`],
    ["apply-ok", `let _xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {\n  apply(f: fn(x: Int) => ArrayBuilder.push(b, x), v: 1)\n  ArrayBuilder.push(b, 2)\n})`],
    ["two-arg-bad", `let _xs = Array.build(fn(b) => Array.build(fn(o) => {\n  let g = fn(x, y) => { ArrayBuilder.push(b, x)\n    ArrayBuilder.push(o, y) }\n  let w: fn(Text, Int) -> () = g\n  w("boo", 1)\n  ArrayBuilder.push(b, 2)\n}))`],
    ["two-arg-ok", `let _xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {\n  let _ys: Array(Text) = Array.build(fn(o: ArrayBuilder(Text)) => {\n    let g = fn(x: Int, y: Text) => { ArrayBuilder.push(b, x)\n      ArrayBuilder.push(o, y) }\n    let w: fn(Int, Text) -> () = g\n    w(1, "ok")\n    ArrayBuilder.push(b, 2)\n  })\n  ()\n})`],
    // Container aliases
    ["h-bad", `let _xs = Array.build(fn(b) => {\n  let h = H { b: b }\n  let w: H(Text) = h\n  ArrayBuilder.push(w.b, "boo")\n  ArrayBuilder.push(b, 1)\n})`],
    ["h-ok", `let _xs = Array.build(fn(b) => {\n  let h = H { b: b }\n  let w: H(Int) = h\n  ArrayBuilder.push(w.b, 1)\n  ArrayBuilder.push(b, 2)\n})`],
    ["gb-bad", `let _xs = Array.build(fn(b) => {\n  let g = GB(b)\n  let w: GB(Text) = g\n  match w { GB(x) => ArrayBuilder.push(x, "boo"), }\n  ArrayBuilder.push(b, 1)\n})`],
    ["gb-ok", `let _xs = Array.build(fn(b) => {\n  let g = GB(b)\n  let w: GB(Int) = g\n  match w { GB(x) => ArrayBuilder.push(x, 1), }\n  ArrayBuilder.push(b, 2)\n})`],
    ["gh-bad", `let _xs = Array.build(fn(b) => {\n  let g = G(H { b: b })\n  let w: G(H(Text)) = g\n  match w { G(h) => ArrayBuilder.push(h.b, "boo"), }\n  ArrayBuilder.push(b, 1)\n})`],
    ["w-bad", `let _xs = Array.build(fn(b) => {\n  let w0 = W { p: (b, 1) }\n  let w: W(Text) = w0\n  match w { W { p } => ArrayBuilder.push(p.0, "boo"), }\n  ArrayBuilder.push(b, 1)\n})`],
    ["h2-bad", `let _xs = Array.build(fn(b) => Array.build(fn(o) => {\n  let h = H2 { x: b, y: o }\n  let w: H2(Text, Int) = h\n  ArrayBuilder.push(w.x, "boo")\n  ArrayBuilder.push(b, 1)\n}))`],
    ["owrap-bad", `let _xs = Array.build(fn(b) => {\n  let ow: OWrap(ArrayBuilder(Int)) = b\n  let ow2: OWrap(ArrayBuilder(Text)) = ow\n  let _ = ow2\n  ArrayBuilder.push(b, 1)\n})`],
    // Commit 87 (`D2` / `Opus B4`): opaque-wrapped builders (local non-escaping vs escaping).
    ["oneb-bad", `let _xs = Array.build(fn(b) => {\n  let _o: OWrap(ArrayBuilder(Int)) = b\n  ()\n})`],
    ["os-local-ok", `let _xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {\n  let h = H { b: b }\n  ArrayBuilder.push(h.b, 1)\n})`],
    ["of-escape-bad", `let _xs = Array.build(fn(outer) => {\n  let _ys = Array.build(fn(inner) => {\n    let w = Cf { f: fn(x) => ArrayBuilder.push(inner, x) }\n    ArrayBuilder.push(outer, w)\n  })\n  ()\n})`],
    // Region joins across if / match / array
    ["if-join-bad", `let _xs = Array.build(fn(b) => Array.build(fn(o) => {\n  let _j = if true { b } else { o }\n  ArrayBuilder.push(b, 1)\n}))`],
    ["match-join-bad", `let _xs = Array.build(fn(b) => Array.build(fn(o) => {\n  let _j = match 1 { 0 => b, _ => o, }\n  ArrayBuilder.push(b, 1)\n}))`],
    ["arr-join-bad", `let _xs = Array.build(fn(b) => Array.build(fn(o) => {\n  let _j = [b, o]\n  ArrayBuilder.push(b, 1)\n}))`],
    ["owrap-join-bad", `let _xs = Array.build(fn(b) => Array.build(fn(o) => {\n  let ab: OWrap(ArrayBuilder(Int)) = b\n  let ao: OWrap(ArrayBuilder(Int)) = o\n  let _j = if true { ab } else { ao }\n  ArrayBuilder.push(b, 1)\n}))`],
    // Explicit annotation & method syntax
    ["ann-b-bad", `let _xs = Array.build(fn(b: ArrayBuilder(Int)) => ArrayBuilder.push(b, true))`],
    ["ann-b-ok", `let _xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => ArrayBuilder.push(b, 1))`],
    ["dot-push-bad", `let _xs = Array.build(fn(b) => {\n  b.push(1)\n  b.push("boo")\n})`],
    ["dot-push-ok", `let _xs = Array.build(fn(b) => {\n  b.push(1)\n  b.push(2)\n})`],
    ["rec-dot-push-bad", `let _xs = Array.build(fn(b) => {\n  let r = { b: b }\n  (r.b).push(1)\n  (r.b).push("boo")\n})`],
    ["rec-dot-push-ok", `let _xs = Array.build(fn(b) => {\n  let r = { b: b }\n  (r.b).push(1)\n  (r.b).push(2)\n})`],
    ["h-dot-push-bad", `let _xs = Array.build(fn(b) => {\n  let h = H { b: b }\n  h.b.push(1)\n  h.b.push("boo")\n})`],
    ["h-dot-push-ok", `let _xs = Array.build(fn(b) => {\n  let h = H { b: b }\n  h.b.push(1)\n  h.b.push(2)\n})`],
    ["b-len-ok", `let _xs = Array.build(fn(b) => {\n  b.push(1)\n  let _n: Int = b.len\n  ()\n})`],
    ["rb-len-ok", `let _xs = Array.build(fn(b) => {\n  let r = { b: b }\n  (r.b).push(1)\n  let _n: Int = (r.b).len\n  ()\n})`],
    ["ab-len-int-bad", `let _n = ArrayBuilder.len(42)`],
    ["ab-push-lbl-bad", `let _xs = Array.build(fn(b) => ArrayBuilder.push(b, item: 1))`],
    ["ret-inner-escape-bad", `let _xs = Array.build(fn(outer) => {\n  let _ys = Array.build(fn(inner) => ArrayBuilder.push(outer, inner))\n  ()\n})`],
    ["ret-inner-ok", `let _xs = Array.build(fn(outer) => {\n  let ys = Array.build(fn(inner) => ArrayBuilder.push(inner, 1))\n  ArrayBuilder.push(outer, ys)\n})`],
    ["closure-local-b-ok", `let _xs = Array.build(fn(b) => {\n  let _f = fn() => b\n  let _g: fn() -> ArrayBuilder(Int) = _f\n  ArrayBuilder.push(b, 1)\n})`],
    ["nested-escape-fn-bad", `let _xs = Array.build(fn(outer) => {\n  let _ys = Array.build(fn(inner) => {\n    let f = fn() => inner\n    ArrayBuilder.push(outer, f)\n  })\n  ()\n})`],
    ["nested-escape-h-bad", `let _xs = Array.build(fn(outer) => {\n  let _ys = Array.build(fn(inner) => ArrayBuilder.push(outer, H { b: inner }))\n  ()\n})`],
    ["dot-push-var-bad", `let _xs = Array.build(fn(b) => {\n  let t = 1\n  b.push(t)\n  let s = "x"\n  b.push(s)\n})`],
    ["dot-push-if-ok", `let _xs = Array.build(fn(b) => {\n  if true { b.push(1) } else { b.push(2) }\n})`],
    ["dot-push-if-bad", `let _xs = Array.build(fn(b) => {\n  if true { b.push(1) } else { b.push("x") }\n})`],
    ["mkf-pipe-bad", `let _xs = Array.build(fn(b) => {\n  let tmp = b |> mkf()\n  let w: fn(Text) -> () = tmp\n  w("x")\n  ArrayBuilder.push(b, 1)\n})`],
    ["mkf-pipe-ok", `let _xs = Array.build(fn(b) => {\n  let tmp = b |> mkf()\n  let w: fn(Int) -> () = tmp\n  w(1)\n  ArrayBuilder.push(b, 2)\n})`],
    ["fn-alias-chain-bad", `let _xs = Array.build(fn(b) => {\n  let f1 = mkf(b: b)\n  let f2 = f1\n  let w: fn(Text) -> () = f2\n  w("x")\n  ArrayBuilder.push(b, 1)\n})`],
    ["fn-alias-chain-ok", `let _xs = Array.build(fn(b) => {\n  let f1 = mkf(b: b)\n  let f2 = f1\n  let w: fn(Int) -> () = f2\n  w(1)\n  ArrayBuilder.push(b, 2)\n})`],
    ["h-alias-chain-bad", `let _xs = Array.build(fn(b) => {\n  let h1 = H { b: b }\n  let h2 = h1\n  let w: H(Text) = h2\n  ArrayBuilder.push(w.b, "x")\n  ArrayBuilder.push(b, 1)\n})`],
    ["rec-alias-chain-bad", `let _xs = Array.build(fn(b) => {\n  let r1 = { b: b }\n  let r2 = r1\n  let w: { b: ArrayBuilder(Text) } = r2\n  ArrayBuilder.push(w.b, "x")\n  ArrayBuilder.push(b, 1)\n})`],
    ["tup-alias-chain-bad", `let _xs = Array.build(fn(b) => {\n  let t1 = (b, 1)\n  let t2 = t1\n  let w: (ArrayBuilder(Text), Int) = t2\n  ArrayBuilder.push(w.0, "x")\n  ArrayBuilder.push(b, 1)\n})`],
    ["ab-push-in-rec-bad", `let _xs = Array.build(fn(b) => {\n  let r = { b: b }\n  ArrayBuilder.push(r.b, 1)\n  ArrayBuilder.push(r.b, "x")\n})`],
  ];

  // Sound Phase 1 accepts where frozen Phase 0A fails to unify unannotated `Array.build`
  // `ArrayBuilder(?a#1)` with generic `?a#2` / `Int` (confirmed in #1268).
  const PHASE1_ALLOW_ACCEPT = new Set<string>([
    "mkf-ok",
    "ret-b-ok",
    "h-ok",
    "gb-ok",
    "h-dot-push-ok",
    "closure-local-b-ok",
    "mkf-pipe-ok",
    "fn-alias-chain-ok",
  ]);

  const active = cases.filter(([name]) => !filter || `m3/${name}`.includes(filter));
  const failures: Failure[] = [];

  await mapLimit(active, CONCURRENCY, async ([name, body], idx) => {
    const src = `module DM3_${idx}\n${HDR}\npub fn main() -> Int = {\n  ${body}\n  7\n}\n`;
    let oraOk = true;
    let oraErr = "";
    try {
      typecheckModule(parseModule(oracleInput(src)));
    } catch (err) {
      oraOk = false;
      oraErr = err instanceof Error ? err.message : String(err);
    }
    const nat = await runTautcAsync(bin, ["__diff-typecheck", "--stdin"], src);
    let natOk = false;
    let natErr = "";
    if (nat.status === 0) {
      try {
        const j = JSON.parse(nat.stdout.trim()) as { ok?: boolean; diags?: Array<{ code?: string; message?: string }> };
        natOk = Boolean(j.ok);
        natErr = (j.diags ?? []).map((d) => `${d.code}:${d.message}`).join("; ");
      } catch {
        failures.push({ id: `m3/${name}`, detail: `bad JSON from __diff-typecheck: ${nat.stdout.slice(0, 120)}` });
        return;
      }
    } else {
      failures.push({ id: `m3/${name}`, detail: `__diff-typecheck exit ${nat.status}: ${(nat.stderr || nat.stdout).slice(0, 160)}` });
      return;
    }
    const expOk = name.endsWith("-ok") ? true : name.endsWith("-bad") ? false : null;
    if (expOk === null) {
      failures.push({ id: `m3/${name}`, detail: `case name must end with -ok or -bad` });
      return;
    }
    const wantOk = PHASE1_ALLOW_ACCEPT.has(name) ? true : oraOk;
    if (wantOk !== expOk) {
      failures.push({
        id: `m3/${name}`,
        detail: `expected ${expOk ? "ACCEPT" : "REJECT"}, oracle=${oraOk ? "OK" : `ERR(${oraErr.slice(0, 80)})`}`,
      });
      return;
    }
    if (natOk !== expOk) {
      failures.push({
        id: `m3/${name}`,
        detail: `expected ${expOk ? "ACCEPT" : "REJECT"}, tautc=${natOk ? "OK" : `ERR(${natErr.slice(0, 80)})`}`,
      });
    }
  });

  if (failures.length > 0) {
    console.error(`[matrix3/builder-alias] ${failures.length} failure(s) out of ${active.length}:`);
    for (const f of failures.slice(0, 25)) {
      console.error(`  FAIL [${f.id}]: ${f.detail}`);
    }
  }
  return { total: active.length, failures };
}

// =========================================================================
// Matrix 4: Commit 86 Runtime Matrix (builder methods, R1/R2/R4/R5, 2-field records)
// =========================================================================
function buildCommit86Matrix(): MatrixModule[] {
  const HDR = [
    `realm shared`,
    `import Core.Array`,
    `import Core.ArrayBuilder`,
    `pub domain D = Int in 0..=10`,
    `pub error E = | Boom`,
    `fn id(v: a) -> a = v`,
    `fn mk(n: Int) -> { a: Int, b: Int } fails { E } = { if n > 0 { fail E.Boom } else { { a: 1, b: 2 } } }`,
    `fn h_ret_rec2(q: D, n: Int) -> { g: (D, Int), h: Int } = { g: (q + q, 1 / (n - n)), h: 1 }`,
  ].join("\n");

  const fns: MatrixFn[] = [
    // Astra P0 #2: builder `b.len` property, first-class `b.push`, piped `b.push()`.
    { id: "m4/builder/b-len-prop", fnName: "c_01", arg: 6, srcBody: `pub export fn c_01(n: Int) -> Int = {\n  let xs = Array.build(fn(b) => {\n    b.push(b.len)\n  })\n  Array.get(xs, 0)\n}` },
    { id: "m4/builder/rb-len-prop", fnName: "c_02", arg: 6, srcBody: `pub export fn c_02(n: Int) -> Int = {\n  let xs = Array.build(fn(b) => {\n    let r = { b: b }\n    (r.b).push((r.b).len)\n  })\n  Array.get(xs, 0)\n}` },
    { id: "m4/builder/let-put-b-push", fnName: "c_03", arg: 6, srcBody: `pub export fn c_03(n: Int) -> Int = {\n  let xs: Array(Int) = Array.build(fn(b) => {\n    let put = b.push\n    put(n)\n  })\n  Array.get(xs, 0)\n}` },
    { id: "m4/builder/let-put-dom-oob", fnName: "c_04", arg: 6, srcBody: `pub export fn c_04(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _xs: Array(D) = Array.build(fn(b) => {\n    let put = b.push\n    put(q + q)\n  })\n  7\n}` },
    { id: "m4/builder/pipe-b-push", fnName: "c_05", arg: 6, srcBody: `pub export fn c_05(n: Int) -> Int = {\n  let xs: Array(Int) = Array.build(fn(b) => {\n    n |> b.push()\n  })\n  Array.get(xs, 0)\n}` },
    { id: "m4/builder/pipe-b-push-dom-oob", fnName: "c_06", arg: 6, srcBody: `pub export fn c_06(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _xs: Array(D) = Array.build(fn(b) => {\n    (q + q) |> b.push()\n  })\n  7\n}` },
    // Opus R4: field-widening record spread inside `k.push`/`ArrayBuilder.push` with `if`/`match`.
    { id: "m4/r4/k-push-if-widen", fnName: "c_07", arg: 6, srcBody: `pub export fn c_07(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let y: Array({ a: Int, b: Int }) = Array.build(fn(k) => k.push(if n > 0 { { ..r, a: 99 } } else { { a: 1, b: 2 } }))\n  Array.get(y, 0).a\n}` },
    { id: "m4/r4/k-push-match-widen", fnName: "c_08", arg: 6, srcBody: `pub export fn c_08(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let y: Array({ a: Int, b: Int }) = Array.build(fn(k) => k.push(match n { 0 => { a: 1, b: 2 }, _ => { ..r, a: 99 }, }))\n  Array.get(y, 0).a\n}` },
    { id: "m4/r4/ab-push-if-widen", fnName: "c_09", arg: 6, srcBody: `pub export fn c_09(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let y: Array({ a: Int, b: Int }) = Array.build(fn(k) => ArrayBuilder.push(k, if n > 0 { { ..r, a: 99 } } else { { a: 1, b: 2 } }))\n  Array.get(y, 0).a\n}` },
    // Opus R5: field-widening record spread inside `try/catch` in 2-field records & arrays.
    { id: "m4/r5/rec-try-catch-widen", fnName: "c_10", arg: 6, srcBody: `pub export fn c_10(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let y: { g: { a: Int, b: Int }, h: Int } = { g: try { mk(n: n)? } catch { Boom => { ..r, a: 99 }, }, h: 1 }\n  y.g.a\n}` },
    { id: "m4/r5/arr-rec-try-catch-widen", fnName: "c_11", arg: 6, srcBody: `pub export fn c_11(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let ys: Array({ g: { a: Int, b: Int }, h: Int }) = [{ g: try { mk(n: n)? } catch { Boom => { ..r, a: 99 }, }, h: 1 }]\n  Array.get(ys, 0).g.a\n}` },
    // Opus Small Gap #1: 2-field non-spread records `{ g: (q + q, Z), h: 1 }`.
    { id: "m4/gap1/rec2-let", fnName: "c_12", arg: 6, srcBody: `pub export fn c_12(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x: { g: (D, Int), h: Int } = { g: (q + q, 1 / (n - n)), h: 1 }\n  7\n}` },
    { id: "m4/gap1/rec2-tup", fnName: "c_13", arg: 6, srcBody: `pub export fn c_13(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x: ({ g: (D, Int), h: Int }, Int) = ({ g: (q + q, 1 / (n - n)), h: 1 }, 2)\n  7\n}` },
    { id: "m4/gap1/rec2-arr", fnName: "c_14", arg: 6, srcBody: `pub export fn c_14(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x: Array({ g: (D, Int), h: Int }) = [{ g: (q + q, 1 / (n - n)), h: 1 }]\n  7\n}` },
    { id: "m4/gap1/rec2-if", fnName: "c_15", arg: 6, srcBody: `pub export fn c_15(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x: { g: (D, Int), h: Int } = if n > 0 { { g: (q + q, 1 / (n - n)), h: 1 } } else { { g: (q, 0), h: 2 } }\n  7\n}` },
    { id: "m4/gap1/rec2-match", fnName: "c_16", arg: 6, srcBody: `pub export fn c_16(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x: { g: (D, Int), h: Int } = match n { 0 => { g: (q, 0), h: 2 }, _ => { g: (q + q, 1 / (n - n)), h: 1 }, }\n  7\n}` },
    { id: "m4/gap1/rec2-ret", fnName: "c_17", arg: 6, srcBody: `pub export fn c_17(n: Int) -> Int = {\n  let _x = h_ret_rec2(q: D.from_int(n), n: n)\n  7\n}` },
    // Opus R1 & R2: `Array.fold` under `id`, `if`, and `match` (direct & piped).
    { id: "m4/r1/id-fold-dir", fnName: "c_18", arg: 6, srcBody: `pub export fn c_18(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _d: D = id(v: Array.fold([1, 2], init: q + q, step: fn(ac, x) => q))\n  61\n}` },
    { id: "m4/r1/id-fold-pipe", fnName: "c_19", arg: 6, srcBody: `pub export fn c_19(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _d: D = id(v: [1, 2] |> Array.fold(init: q + q, step: fn(ac, x) => q))\n  61\n}` },
    { id: "m4/r2/match-pipe-fold-spread", fnName: "c_20", arg: 6, srcBody: `pub export fn c_20(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let _y = match n { 0 => r, _ => [1] |> Array.fold(init: { ..r, a: q + q }, step: fn(ac, x) => r), }\n  6\n}` },
    { id: "m4/r2/if-pipe-fold-widen", fnName: "c_21", arg: 6, srcBody: `pub export fn c_21(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let _y = if n < 0 { { a: 1, b: 2 } } else { [1] |> Array.fold(init: { ..r, a: 99 }, step: fn(ac, x) => { a: 1, b: 2 }) }\n  6\n}` },
    { id: "m4/r2/match-dir-fold-spread", fnName: "c_22", arg: 6, srcBody: `pub export fn c_22(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let _y = match n { 0 => r, _ => Array.fold([1], init: { ..r, a: q + q }, step: fn(ac, x) => r), }\n  6\n}` },
  ];
  return [{ modName: "DM4_C86", header: HDR, fns }];
}

// =========================================================================
// Matrix 5: Equality Narrowing & Constructor Disambiguation (`Astra P0 #1`)
// =========================================================================
function buildEqualityMatrix(): MatrixModule[] {
  const HDR = [
    `realm shared`,
    `import Core.Array`,
    `pub domain D = Int in 0..=10`,
    `pub type A = | Mk(Int) | Z`,
    `pub type B = | Mk(Int) | Z`,
    `fn id(v: a) -> a = v`,
  ].join("\n");

  const pairs: Array<[string, string, string]> = [
    ["arr-qq", "[q]", "[q + q]"],
    ["arr-id-qq", "[q]", "id(v: [q + q])"],
    ["arr-arrget-qq", "[q]", "Array.get([[q + q]], 0)"],
    ["arr-if-qq", "[q]", "if n > 0 { [q + q] } else { [q] }"],
    ["tup-qq", "(q, n)", "(q + q, n)"],
    ["tup-id-qq", "(q, n)", "id(v: (q + q, n))"],
    ["tup-arrget-qq", "(q, n)", "Array.get([(q + q, n)], 0)"],
    ["rec-qq", "{ a: q }", "{ a: q + q }"],
    ["rec-id-qq", "{ a: q }", "id(v: { a: q + q })"],
    ["rec-spread-qq", "{ a: q, b: 1 }", "{ ..r, a: q + q }"],
    ["rec-id-spread-qq", "{ a: q, b: 1 }", "id(v: { ..r, a: q + q })"],
    ["adt-mk", "B.Mk(n)", "Mk(n)"],
    ["adt-z", "B.Z", "Z"],
    ["arr-adt-z", "[B.Z]", "[Z]"],
    ["tup-adt-z", "(B.Z, 1)", "(Z, 1)"],
    ["rec-adt-mk", "{ a: B.Mk(n) }", "{ a: Mk(n) }"],
    ["rec-adt-z", "{ a: B.Z }", "{ a: Z }"],
  ];

  const fns: MatrixFn[] = [];
  let idx = 0;
  for (const op of ["==", "!="]) {
    const opTag = op === "==" ? "eq" : "neq";
    for (const [name, lhs, rhs] of pairs) {
      idx++;
      const fnName = `e_${idx}`;
      fns.push({
        id: `m5/${opTag}/${name}`,
        fnName,
        arg: 6,
        srcBody: `pub export fn ${fnName}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  if (${lhs} ${op} ${rhs}) { 1 } else { 7 }\n}`,
      });
    }
  }
  return [{ modName: "DM5_EQ", header: HDR, fns }];
}

// =========================================================================
// Matrix 6: Commit 87 (`#1315`) Symmetric Eq, Scalars, Structs, `Array.contains`,
//           Piped Builder Push (`Opus B3`), Nullary-First Joins (`Opus B5`)
// =========================================================================
function buildCommit87Matrix(): MatrixModule[] {
  const HDR = [
    `realm shared`,
    `import Core.Array`,
    `import Core.ArrayBuilder`,
    `import Core.Decimal`,
    `pub domain D = Int in 0..=10`,
    `pub domain DN = Int in -20..=10`,
    `pub struct SD97 { v: D }`,
    `pub type Box97 = | Wrap97(D) | Empty97`,
    `pub opaque type SmallD98 = D`,
    `  invariant self < 5`,
    `pub opaque type Even98 = D`,
    `  invariant self % 2 == 0`,
    `pub struct Box99(a) { a: a }`,
    `pub type Opt99(a) = | Some99(a) | None99`,
    `pub opaque type Even100 = Int`,
    `  invariant self % 2 == 0`,
    `pub opaque type EvenDec100 = Decimal53(2)`,
    `  invariant self != 0.01d`,
    `pub error E100 = | EA | EB`,
    `pub struct B100(a) { val: a, k: Int }`,
    `pub type Color101 = | Red101 | Blue101`,
    `pub struct Acc101 { c: Color101, k: Int }`,
    `pub error E101A = | BadA(Color101)`,
    `pub error E101B = | BadB(Color101)`,
    `pub type Dis101A = | Same101`,
    `pub type Dis101B = | Same101`,
    `pub struct S102 { n: Int, c: Color101 }`,
    `pub type W102 = | W({ c: Color101, x: Int })`,
    `pub domain DecDom102 = Decimal53(2) in 0.00d..=1.00d`,
    `pub struct Row65 { ${Array.from({ length: 65 }, (_, i) => `c${i}: Int`).join(", ")}, status: Color101 }`,
    `pub struct Bx { v: Int }`,
    `pub struct BxD { v: (D, Int) }`,
    `pub struct Pair { a: D, b: D }`,
    `pub struct GP(x, y) { a: x, b: y }`,
    `pub struct W(a) { v: a, w: Int }`,
    `pub struct R95 { x: Int }`,
    `pub struct P96 { a: Int, b: Int }`,
    `pub struct S96b { a: D, b: Int }`,
    `pub type Box96 = | Wrap96 { a: Int, b: Int } | Pair96(Int, Int) | Empty96`,
    `pub type TV95 = | TV { x: Int }`,
    `pub type V(x, y) = | V(x, y)`,
    `pub type O(a) = | S(a) | N`,
    `pub error E = | Boom`,
    `pub opaque type Pos = Int`,
    `  invariant self > 0`,
    `pub opaque type Ev = Int`,
    `  invariant Array.contains([2, 4, 6], self)`,
    `pub opaque type NoZ = Array(Int)`,
    `  invariant !Array.contains(self, 0)`,
    `pub opaque type OB = Bool`,
    `pub opaque type OT = Text`,
    `pub opaque type OW = WrapInt32`,
    `fn mk_p(n: Int) -> Pos = n`,
    `fn mk_ev(x: Int) -> Ev = x`,
    `fn mk_noz(xs: Array(Int)) -> NoZ = xs`,
    `fn first(a: x, b: Int) -> x = a`,
    `fn first_d(x: a, y: D) -> a = x`,
    `fn fst_ab(x: a, y: b) -> a = x`,
    `fn hd(xs: Array(a)) -> a = Array.get(xs, 0)`,
    `fn first_f(a: x, n: Int) -> x fails { E } = { let _ = may(n: n)?\n  a }`,
    `fn stop_arr(x: a) -> a fails { E } = { fail E.Boom }`,
    `fn may_tup(n: Int) -> ((D, Int), Int) fails { E } = { if n > 0 { fail E.Boom } else { ((D.from_int(0), 1), 2) } }`,
    `fn h_nontail(n: Int) -> Int fails { E } = { let _x: Int = fail E.Boom\n  42 }`,
    `fn h_nontail_w(n: Int) -> Int = try { h_nontail(n: n) } catch { Boom => 99, }`,
    `fn h_spread(n: Int) -> Int = try { let _ = R95 { ..R95 { x: 0 }, x: may(n: n)? }\n  1 } catch { Boom => 2, }`,
    `fn h_struct(n: Int) -> Int = try { let _ = R95 { x: may(n: n)? }\n  1 } catch { Boom => 2, }`,
    `fn h_rec(n: Int) -> Int = try { let _ = { x: may(n: n)? }\n  1 } catch { Boom => 2, }`,
    `fn h_tup(n: Int) -> Int = try { let _ = (may(n: n)?, 1)\n  1 } catch { Boom => 2, }`,
    `fn h_adt(n: Int) -> Int = try { let _ = TV { x: may(n: n)? }\n  1 } catch { Boom => 2, }`,
    `fn h_may_tup(n: Int) -> Int = try { let _ = may_tup(n: n)\n  42 } catch { Boom => 99, }`,
    `fn h_stop_push(n: Int) -> Int = try { let p = mk_p(n: 1)\n  let _ = stop_arr(x: (Array.push)([1], p)) == [1]\n  1 } catch { Boom => 2, }`,
    `fn req_h_spread(n: Int) -> Int\n  requires h_spread(n: n) == 1\n  = 42`,
    `fn req_h_struct(n: Int) -> Int\n  requires h_struct(n: n) == 1\n  = 42`,
    `fn req_h_rec(n: Int) -> Int\n  requires h_rec(n: n) == 1\n  = 42`,
    `fn req_h_tup(n: Int) -> Int\n  requires h_tup(n: n) == 1\n  = 42`,
    `fn req_h_adt(n: Int) -> Int\n  requires h_adt(n: n) == 1\n  = 42`,
    `fn req_h_nontail(n: Int) -> Int\n  requires h_nontail_w(n: n) == 42\n  = 42`,
    `fn req_h_may_tup(n: Int) -> Int\n  requires h_may_tup(n: n) == 99\n  = 1`,
    `fn req_h_stop_push(n: Int) -> Int\n  requires h_stop_push(n: n) == 1\n  = 42`,
    `fn div_first(v: a, n: Int) -> a = { let _ = 1 / n\n  v }`,
    `fn f_dom(x: D) -> D = x`,
    `fn boom_p(n: Int) -> Int fails { E } = { if n > 0 { fail E.Boom } else { n } }`,
    `fn helper_boom(n: Int) -> Int = try { let _y = boom_p(n: n)\n  42 } catch { Boom => 99, }`,
    `fn req_c93_b2(n: Int) -> Int`,
    `  requires helper_boom(n: n) == 42`,
    `  = n`,
    `fn push_and(b: ArrayBuilder(Int), v: Int, r: x) -> x = { b.push(v)\n  r }`,
    `fn first_op(x: a, y: a) -> a = x`,
    `fn pick(c: Bool, a: x, b: x) -> x = if c { a } else { b }`,
    `fn wrap_w(v: a, w: Int) -> W(a) = W { v: v, w: w }`,
    `fn wrap_rec(x: a) -> { v: a } = { v: x }`,
    `fn wrap_tup(x: a) -> (a, Int) = (x, 0)`,
    `fn wrap_arr(x: a) -> Array(a) = [x]`,
    `fn wrap_s(x: a) -> O(a) = S(x)`,
    `fn has_pos(ps: Array(Pos), n: Int) -> Bool = Array.contains(ps, n)`,
    `fn has_pos_par(ps: Array(Pos), n: Int) -> Bool = (Array.contains)(ps, n)`,
    `fn has_pos_pipe(ps: Array(Pos), n: Int) -> Bool = ps |> Array.contains(n)`,
    `fn has_ob(bs: Array(OB), b: Bool) -> Bool = Array.contains(bs, b)`,
    `fn has_ot(ts: Array(OT), t: Text) -> Bool = Array.contains(ts, t)`,
    `fn h_no_leak(n: Int) -> Int = { let q = D.from_int(n)\n  let _x = (q, q)\n  0 }`,
    `fn req_in(n: Int) -> Int`,
    `  requires Array.contains([1, 6], n)`,
    `  = n`,
    `fn req_arith(xs: Array(Int), n: Int) -> Int`,
    `  requires Array.contains(xs, n * 2)`,
    `  = n`,
    `fn req_t2d(n: Int) -> Int`,
    `  requires { let b: OB = true\n    Array.contains([true], b) }`,
    `  = n`,
    `fn req_t2e(n: Int) -> Int`,
    `  requires { let b: OB = true\n    Array.contains([b], true) }`,
    `  = n`,
    `fn req_w32(n: Int) -> Int`,
    `  requires { let w: OW = 1\n    let xs: Array(WrapInt32) = [1]\n    !Array.contains(xs, w) }`,
    `  = n`,
    `fn req_rec_ord1(n: Int) -> Int`,
    `  requires { let p: Pos = 1\n    !(Array.contains)([{ x: 1, y: 0 }], { x: p, y: 2 }) }`,
    `  = n`,
    `fn req_rec_ord2(n: Int) -> Int`,
    `  requires { let p: Pos = 1\n    !(Array.contains)([{ a: 0, x: 1 }], { a: 2, x: p }) }`,
    `  = n`,
    `fn req_rev_id(n: Int) -> Int`,
    `  requires { let p: Pos = 1\n    !Array.contains([p], id(v: 1)) }`,
    `  = n`,
    `fn req_rev_if(n: Int) -> Int`,
    `  requires { let b: OB = true\n    !(Array.contains)([b], if n > 0 { true } else { b }) }`,
    `  = n`,
    `fn req_p02_set(n: Int) -> Int`,
    `  requires { let p: Pos = 1\n    (Array.set)([1], 0, p) == [1] }`,
    `  = n`,
    `fn req_p02_push(n: Int) -> Int`,
    `  requires { let p: Pos = 1\n    (Array.push)([1], p) == [1, 1] }`,
    `  = n`,
    `fn req_p04_id_rec(n: Int) -> Int`,
    `  requires { let p: Pos = 1\n    Array.contains([{ x: 1 }], id(v: { x: id(v: p) })) }`,
    `  = n`,
    `fn req_p04_rev_rec(n: Int) -> Int`,
    `  requires { let p: Pos = 1\n    !(Array.contains)([{ y: 0, x: 1 }], id(v: { x: id(v: p), y: 2 })) }`,
    `  = n`,
    `fn req_p06_dec_div(n: Int) -> Int`,
    `  requires { let a: Decimal53(2) = 1000000000000.00d\n    let b: Decimal53(2) = 0.01d\n    Decimal.div(a, divisor: b, to: 2, round: HalfEven) > a }`,
    `  = n`,
    `fn req_nb2_wrap_rec(n: Int) -> Int`,
    `  requires { let p: Pos = 1\n    !Array.contains([{ v: 1 }], wrap_rec(x: p)) }`,
    `  = n`,
    `fn req_nb2_wrap_tup(n: Int) -> Int`,
    `  requires { let p: Pos = 1\n    !Array.contains([(1, 0)], wrap_tup(x: p)) }`,
    `  = n`,
    `fn req_id_p_eq(n: Int) -> Int`,
    `  requires { let p: Pos = 1\n    id(v: p) == p }`,
    `  = n`,
    `fn req_wrap_s_ctm(n: Int) -> Int`,
    `  requires { let p: Pos = 1\n    Array.contains([S(1)], wrap_s(x: p)) }`,
    `  = n`,
    `fn req_rev_push(n: Int) -> Int`,
    `  requires { let p: Pos = 1\n    (Array.push)([p], 1) == [p, p] }`,
    `  = n`,
    `fn req_p08_id_neg(n: Int) -> Int`,
    `  requires { let p: Pos = 1\n    Array.contains([p], id(v: 0 - n)) }`,
    `  = n`,
    `fn req_b3_rec_fold(n: Int) -> Int`,
    `  requires { let q = D.from_int(n)\n    (Array.contains)([{ a: q + q, b: q + q }], Array.fold([1], init: { a: q + q, b: q + q }, step: fn(ac, x) => ac)) }`,
    `  = n`,
    `fn mk1() -> Array(Int32) = (Array.push)([1], 2)`,
    `fn mk2() -> Array(Int32) = (Array.set)([1], 0, 2)`,
    `fn mk3() -> Array(Int32) = (Array.concat)([1], [2])`,
    `fn mk4() -> Array(Int32) = (Array.slice)([1], 0, 1)`,
    `fn mk5(n: Int) -> Array(D) = { let q = D.from_int(n)\n  (Array.push)([], q + q) }`,
    `fn mk_set(n: Int) -> Array(D) = { let q = D.from_int(n)\n  (Array.set)([q + q], 99, q) }`,
    `fn mk_slc(n: Int) -> Array(D) = { let q = D.from_int(n)\n  (Array.slice)([q + q], 99, 100) }`,
    `fn may(n: Int) -> Int fails { E } = { if n == 6 { fail E.Boom } else { n } }`,
    `fn boom_c96() -> Int fails { E } = fail E.Boom`,
    `fn div_c96(n: Int) -> Pos = 10 / n`,
    `fn apply_c96(x: a, f: fn(a) -> a) -> a = f(x)`,
    `fn keep_c96(x: Int, y: D) -> D = y`,
    `fn second_c96(a: a, b: b) -> b = b`,
    `fn app_c96(f: fn(Int) -> Int, y: D) -> D = y`,
    `fn valid_c96(n: Int) -> Bool = { let check: fn(Int) -> Bool fails { E } = fn(x: Int) => { let _p = P96 { a: 1, b: may(n: x)? }\n  true }\n  try { check(n)? } catch { Boom => false, } }`,
    `fn price_c96(n: Int) -> Int = { let f: fn(Int) -> Int fails { E } = fn(x: Int) => P96 { a: x, b: may(n: x)? }.b\n  try { f(n)? + 1 } catch { Boom => 0, } }`,
    `fn price_rec_c96(n: Int) -> Int = { let f: fn(Int) -> Int fails { E } = fn(x: Int) => { a: x, b: may(n: x)? }.b\n  try { f(n)? + 1 } catch { Boom => 0, } }`,
    `fn price_tup_c96(n: Int) -> Int = { let f: fn(Int) -> (Int, Int) fails { E } = fn(x: Int) => (x, may(n: x)?)\n  try { f(n)?.1 } catch { Boom => 0, } }`,
    `fn price_adtsv_c96(n: Int) -> Int = { let f: fn(Int) -> Box96 fails { E } = fn(x: Int) => Wrap96 { a: x, b: may(n: x)? }\n  try { match f(n)? { Wrap96 { b, .. } => b, Pair96(_, b) => b, Empty96 => -1, } } catch { Boom => 0, } }`,
    `fn price_adtpv_c96(n: Int) -> Int = { let f: fn(Int) -> Box96 fails { E } = fn(x: Int) => Pair96(x, may(n: x)?)\n  try { match f(n)? { Wrap96 { b, .. } => b, Pair96(_, b) => b, Empty96 => -1, } } catch { Boom => 0, } }`,
    `fn req_c96_valid(n: Int) -> Int\n  requires valid_c96(n: n)\n  = n`,
    `fn req_c96_price(n: Int) -> Int\n  requires price_c96(n: n) == 0\n  = n`,
    `fn req_c96_price_rec(n: Int) -> Int\n  requires price_rec_c96(n: n) == 0\n  = n`,
    `fn req_c96_price_tup(n: Int) -> Int\n  requires price_tup_c96(n: n) == 0\n  = n`,
    `fn req_c96_price_adtsv(n: Int) -> Int\n  requires price_adtsv_c96(n: n) == 0\n  = n`,
    `fn req_c96_price_adtpv(n: Int) -> Int\n  requires price_adtpv_c96(n: n) == 0\n  = n`,
    `fn add2_c96b(a: Int, b: Int) -> Int = a + b`,
    `fn mk_step_c96b(k: Int) -> fn(D, Int) -> D = fn(a: D, x: Int) => a`,
    `fn h_b2_spread_c96b(n: Int) -> Int = { let f: fn(Int) -> Int fails { E } = fn(x: Int) => R95 { ..R95 { x: 0 }, x: may(n: x)? }.x\n  try { f(n)? } catch { Boom => 99, } }`,
    `fn h_b2_struct_c96b(n: Int) -> Int = { let q = D.from_int(5)\n  let f: fn(Int) -> Int fails { E } = fn(x: Int) => S96b { a: q, b: may(n: x)? }.b\n  try { f(n)? } catch { Boom => 99, } }`,
    `fn req_c96b_spread(n: Int) -> Int\n  requires h_b2_spread_c96b(n: n) == 99\n  = 1`,
    `fn req_c96b_struct(n: Int) -> Int\n  requires h_b2_struct_c96b(n: n) == 99\n  = 1`,
    `fn mk_small98(k: D) -> SmallD98 = k`,
    `fn mk_even98(k: D) -> Even98 = k`,
    `fn id_d98(x: D) -> D = x`,
    `fn chk_o98_ok(o: Outcome(Text, E)) -> Int\n  ensures match o { Ok(s) => s == "hi", Fail(_) => false, }\n  = 1`,
    `fn mk_even100_tail() -> Even100 = Array.fold([1, 2], init: 0, step: fn(a: Int, _i) => a + 1)`,
    `fn mk_evendec100_tail() -> EvenDec100 = Array.fold([1, 2], init: 0.00d, step: fn(a: Decimal53(2), _i) => a + 0.01d)`,
    `fn chk_or100(o: Outcome(Int, E100)) -> Int\n  ensures match o { Ok(_) | Fail(_) => true, }\n  = 1`,
    `fn chk_ens_var100(n: Int) -> Int fails { E100 }\n  ensures match outcome { Ok(v) => v == 0, Fail(E100.EA) => true, Fail(E100.EB) => true, }\n  = { if n == 6 { fail E100.EA } else { 0 } }`,
    `fn ens_dec53_101(n: Int) -> Decimal53(2)\n  ensures match outcome { Ok(1.00d) => false, Ok(_) => true, Fail(_) => true, }\n  = 1.00d`,
    `fn es_fn101(n: Int) -> Int fails { E101A, E101B } = if n > 0 { fail E101A.BadA(Color101.Red101) } else { fail E101B.BadB(Color101.Blue101) }`,
    `fn req_rm102(m: RoundingMode) -> Int\n  requires match m { Ceil => false, HalfEven | Floor | Trunc => true, }\n  = 1`,
    `fn ens_qual_ok102(n: Int) -> Int\n  ensures match outcome { Outcome.Ok(6) => false, Ok(_) => true, Fail(_) => true, }\n  = n`,
    `fn req_w32_102(x: WrapInt32) -> Int\n  requires match x { 4294967295 => false, _ => true, }\n  = 1`,
    `fn g_ens_out103(n: Int) -> Outcome(Int, E100)\n  ensures match outcome { Ok(_) => true, Fail(_) => true, }\n  = Ok(n)`,
    `fn val(v: a) -> a fails { E } = v`,
    `fn id(v: a) -> a = v`,
  ].join("\n");

  const fns: MatrixFn[] = [
    // Opus B1: scalar `==`/`!=` against `if`/`match`.
    { id: "m6/eq/int32-if", fnName: "g_01", arg: 6, srcBody: `pub export fn g_01(n: Int) -> Int = {\n  let x: Int32 = 1\n  if x == if n > 0 { 1 } else { x } { 7 } else { 0 }\n}` },
    { id: "m6/neq/int32-if", fnName: "g_02", arg: 6, srcBody: `pub export fn g_02(n: Int) -> Int = {\n  let x: Int32 = 1\n  if x != if n > 0 { 2 } else { x } { 7 } else { 0 }\n}` },
    { id: "m6/eq/wrap32-if", fnName: "g_03", arg: 6, srcBody: `pub export fn g_03(n: Int) -> Int = {\n  let x: WrapInt32 = 1\n  if x == if n > 0 { 1 } else { x } { 7 } else { 0 }\n}` },
    { id: "m6/eq/bigint-if", fnName: "g_04", arg: 6, srcBody: `pub export fn g_04(n: Int) -> Int = {\n  let x: BigInt = 1\n  if x == if n > 0 { 1 } else { x } { 7 } else { 0 }\n}` },
    { id: "m6/eq/decbig-if", fnName: "g_05", arg: 6, srcBody: `pub export fn g_05(n: Int) -> Int = {\n  let x: DecimalBig(2) = 1.00d\n  if x == if n > 0 { 1.00d } else { x } { 7 } else { 0 }\n}` },
    { id: "m6/eq/int32-match", fnName: "g_06", arg: 6, srcBody: `pub export fn g_06(n: Int) -> Int = {\n  let x: Int32 = 1\n  if x == match n { 0 => x, _ => 1, } { 7 } else { 0 }\n}` },
    // Struct equality + symmetric LHS (`Astra P0 #4`).
    { id: "m6/eq/struct-bx", fnName: "g_07", arg: 6, srcBody: `pub export fn g_07(n: Int) -> Int = {\n  let x = Bx { v: 1 }\n  if x == Bx { v: 1 } { 7 } else { 0 }\n}` },
    { id: "m6/eq/struct-bxd-id", fnName: "g_08", arg: 6, srcBody: `pub export fn g_08(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let x = BxD { v: (q, 1) }\n  if x == id(v: BxD { v: (q + q, 1) }) { 1 } else { 7 }\n}` },
    { id: "m6/eq/sym-lhs-spread", fnName: "g_09", arg: 6, srcBody: `pub export fn g_09(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { x: q, y: 1 }\n  if ({ ..r, x: q + q }) == r { 1 } else { 7 }\n}` },
    { id: "m6/neq/sym-lhs-spread", fnName: "g_10", arg: 6, srcBody: `pub export fn g_10(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { x: q, y: 1 }\n  if ({ ..r, x: q + q }) != r { 7 } else { 1 }\n}` },
    { id: "m6/eq/sym-lhs-arr", fnName: "g_11", arg: 6, srcBody: `pub export fn g_11(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if id(v: [q + q]) == [q] { 1 } else { 7 }\n}` },
    // Neon D3: `Array.contains` at domain types (direct, piped, first-class, tuple elem).
    { id: "m6/d3/contains-dir-r", fnName: "g_12", arg: 6, srcBody: `pub export fn g_12(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([q], q + q) { 1 } else { 0 }\n}` },
    { id: "m6/d3/contains-dir-l", fnName: "g_13", arg: 6, srcBody: `pub export fn g_13(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([q + q], q) { 1 } else { 0 }\n}` },
    { id: "m6/d3/contains-pipe-r", fnName: "g_14", arg: 6, srcBody: `pub export fn g_14(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if [q] |> Array.contains(q + q) { 1 } else { 0 }\n}` },
    { id: "m6/d3/contains-pipe-l", fnName: "g_15", arg: 6, srcBody: `pub export fn g_15(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if [q + q] |> Array.contains(q) { 1 } else { 0 }\n}` },
    { id: "m6/d3/contains-fc", fnName: "g_16", arg: 6, srcBody: `pub export fn g_16(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let f: fn(Array(D), D) -> Bool = Array.contains\n  if f([q], q + q) { 1 } else { 0 }\n}` },
    { id: "m6/d3/contains-tup-elem", fnName: "g_17", arg: 6, srcBody: `pub export fn g_17(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([(q, 1)], (q + q, 1)) { 1 } else { 0 }\n}` },
    { id: "m6/d3/fc-len-dom", fnName: "g_18", arg: 6, srcBody: `pub export fn g_18(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let f: fn(Array(D)) -> Int = Array.len\n  f([q + q])\n}` },
    { id: "m6/d3/fc-slice-dom", fnName: "g_19", arg: 6, srcBody: `pub export fn g_19(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let f: fn(Array(D), Int, Int) -> Array(D) = Array.slice\n  Array.len(f([q + q], 0, 1))\n}` },
    { id: "m6/d3/fc-set-dom", fnName: "g_20", arg: 6, srcBody: `pub export fn g_20(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let f: fn(Array(D), Int, D) -> Array(D) = Array.set\n  Array.len(f([q], 0, q + q))\n}` },
    { id: "m6/d3/fc-all-dom", fnName: "g_21", arg: 6, srcBody: `pub export fn g_21(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let f: fn(Array(D), fn(D) -> Bool) -> Bool = Array.all\n  if f([q + q], fn(x) => x >= 0) { 1 } else { 0 }\n}` },
    // Opus B3: piped builder push that reads value back.
    { id: "m6/b3/pipe-k-push-if", fnName: "g_22", arg: 6, srcBody: `pub export fn g_22(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let x = if n == 0 { r } else { Array.get(Array.build(fn(k) => { ..r, a: q + q } |> k.push()), 0) }\n  if x.a > 10 { 666 } else { 5 }\n}` },
    { id: "m6/b3/dir-k-push-if", fnName: "g_23", arg: 6, srcBody: `pub export fn g_23(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let x = if n == 0 { r } else { Array.get(Array.build(fn(k) => k.push({ ..r, a: q + q })), 0) }\n  if x.a > 10 { 666 } else { 5 }\n}` },
    // Opus B5: nullary-first joins (`if`, `match`, `try`, array, `Array.map`).
    { id: "m6/b5/if-n-s", fnName: "g_24", arg: 6, srcBody: `pub export fn g_24(n: Int) -> Int = {\n  let y = if n > 9 { N } else { S(n) }\n  match y { S(v) => v + 1, N => 0, }\n}` },
    { id: "m6/b5/match-n-s", fnName: "g_25", arg: 6, srcBody: `pub export fn g_25(n: Int) -> Int = {\n  let y = match n { 9 => N, _ => S(n), }\n  match y { S(v) => v + 1, N => 0, }\n}` },
    { id: "m6/b5/try-n-s", fnName: "g_26", arg: 6, srcBody: `pub export fn g_26(n: Int) -> Int = {\n  let y = try { let _ = may(n: n + 1)?\n    N } catch { Boom => S(n), }\n  match y { S(v) => v + 1, N => 0, }\n}` },
    { id: "m6/b5/arr-n-s", fnName: "g_27", arg: 6, srcBody: `pub export fn g_27(n: Int) -> Int = {\n  let ys = [N, S(n)]\n  match Array.get(ys, 1) { S(v) => v + 1, N => 0, }\n}` },
    { id: "m6/b5/map-n-s", fnName: "g_28", arg: 6, srcBody: `pub export fn g_28(n: Int) -> Int = {\n  let ys = Array.map([n], fn(i) => if i > 9 { N } else { S(i) })\n  match Array.get(ys, 0) { S(v) => v + 1, N => 0, }\n}` },
    // Commit 88: Opus B3/B4/Small Gap + Astra P0 #1/#2/#4 + P1 #2.
    { id: "m6/b3/contains-tup-qq", fnName: "g_29", arg: 6, srcBody: `pub export fn g_29(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([(q, q + q)], (q + q, q + q)) { 1 } else { 0 }\n}` },
    { id: "m6/b3/contains-rec-qq", fnName: "g_30", arg: 6, srcBody: `pub export fn g_30(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([{ a: q, b: q - q }], { a: q + q, b: q }) { 1 } else { 0 }\n}` },
    { id: "m6/b3/contains-fold-ok", fnName: "g_31", arg: 6, srcBody: `pub export fn g_31(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([q], Array.fold([1], init: q + q, step: fn(ac, x) => q)) { 1 } else { 0 }\n}` },
    { id: "m6/b3/contains-tup-div0", fnName: "g_32", arg: 6, srcBody: `pub export fn g_32(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([(q, 1)], (q + q, 1 / (n - n))) { 1 } else { 0 }\n}` },
    { id: "m6/a-p0-2/paren-contains", fnName: "g_33", arg: 6, srcBody: `pub export fn g_33(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (Array.contains)([q + q], q) { 1 } else { 7 }\n}` },
    { id: "m6/a-p0-2/spread-contains", fnName: "g_34", arg: 6, srcBody: `pub export fn g_34(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { x: q, y: 1 }\n  if Array.contains([{ ..r, x: q + q }], { ..r, x: q + q }) { 1 } else { 0 }\n}` },
    { id: "m6/b4/eq-lhs-fold", fnName: "g_35", arg: 6, srcBody: `pub export fn g_35(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (Array.fold([1], init: q, step: fn(ac, x) => q + q), 1) == (q, 1) { 2 } else { 0 }\n}` },
    { id: "m6/b4/eq-rhs-fold", fnName: "g_36", arg: 6, srcBody: `pub export fn g_36(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (q, 1) == (Array.fold([1], init: q, step: fn(ac, x) => q + q), 1) { 2 } else { 0 }\n}` },
    { id: "m6/b4/neq-lhs-fold", fnName: "g_37", arg: 6, srcBody: `pub export fn g_37(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (Array.fold([1], init: q, step: fn(ac, x) => q + q), 1) != (q, 1) { 2 } else { 0 }\n}` },
    { id: "m6/b4/pipe-fold-eq", fnName: "g_38", arg: 6, srcBody: `pub export fn g_38(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if ([1] |> Array.fold(init: q, step: fn(ac, x) => q + q), 1) == (q, 1) { 2 } else { 0 }\n}` },
    { id: "m6/b4/arr-get-fold-oob", fnName: "g_39", arg: 6, srcBody: `pub export fn g_39(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = Array.get([{ a: q - q, b: q - q }, Array.fold([1], init: { a: q, b: q }, step: fn(ac, x) => { a: q + q, b: q })], 1)\n  if r.a > 10 { 1 } else { 0 }\n}` },
    { id: "m6/a-p0-4/tryprop-eq", fnName: "g_40", arg: 6, srcBody: `pub export fn g_40(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { x: q, y: 1 }\n  if r == (try { val(v: { ..r, x: q + q })? } catch { Boom => r, }) { 1 } else { 7 }\n}` },
    { id: "m6/a-p0-4/tryprop-neq", fnName: "g_41", arg: 6, srcBody: `pub export fn g_41(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { x: q, y: 1 }\n  if r != (try { val(v: { ..r, x: q + q })? } catch { Boom => r, }) { 7 } else { 1 }\n}` },
    { id: "m6/gap/arr-get-unannot", fnName: "g_42", arg: 6, srcBody: `pub export fn g_42(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = Array.get([{ a: q, b: S(q + q) }, { a: q + q, b: N }], 0)\n  if r.a == q { 1 } else { 0 }\n}` },
    { id: "m6/a-p0-1/nested-arr-len", fnName: "g_43", arg: 6, srcBody: `pub export fn g_43(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let f: fn(Array(D)) -> Int = Array.get(Array.map([n], fn(i) => Array.len), 0)\n  f([q + q])\n}` },
    { id: "m6/a-p0-1/arr-get-len", fnName: "g_44", arg: 6, srcBody: `pub export fn g_44(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let f: fn(Array(D)) -> Int = Array.get([Array.len], 0)\n  f([q + q])\n}` },
    { id: "m6/a-p1-2/pipe-fold-op-rhs", fnName: "g_45", arg: 6, srcBody: `pub export fn g_45(n: Int) -> Int = {\n  let p = mk_p(n: n)\n  if ({ x: n }) == ([n] |> Array.fold(init: { x: p }, step: fn(a, i) => a)) { 1 } else { 7 }\n}` },
    // Commit 90: Opus Blocker 1/3 + Neon B2/B3 contract & generic Array.contains.
    { id: "m6/c90/inv-contains-ok", fnName: "g_46", arg: 6, srcBody: `pub export fn g_46(n: Int) -> Int = {\n  let _e = mk_ev(x: 6)\n  1\n}` },
    { id: "m6/c90/inv-contains-bad", fnName: "g_47", arg: 6, srcBody: `pub export fn g_47(n: Int) -> Int = {\n  let _e = mk_ev(x: 5)\n  1\n}` },
    { id: "m6/c90/inv-not-contains-ok", fnName: "g_48", arg: 6, srcBody: `pub export fn g_48(n: Int) -> Int = {\n  let _z = mk_noz(xs: [1, 2])\n  1\n}` },
    { id: "m6/c90/inv-not-contains-bad", fnName: "g_49", arg: 6, srcBody: `pub export fn g_49(n: Int) -> Int = {\n  let _z = mk_noz(xs: [0])\n  1\n}` },
    { id: "m6/c90/req-contains-ok", fnName: "g_50", arg: 6, srcBody: `pub export fn g_50(n: Int) -> Int = req_in(n: 6)` },
    { id: "m6/c90/req-contains-bad", fnName: "g_51", arg: 6, srcBody: `pub export fn g_51(n: Int) -> Int = req_in(n: 5)` },
    { id: "m6/c90/req-contains-arith-ok", fnName: "g_52", arg: 6, srcBody: `pub export fn g_52(n: Int) -> Int = req_arith(xs: [12, 6], n: 6)` },
    { id: "m6/c90/req-t2d-opaque-false", fnName: "g_53", arg: 6, srcBody: `pub export fn g_53(n: Int) -> Int = req_t2d(n: 6)` },
    { id: "m6/c90/req-t2e-opaque-rev-false", fnName: "g_54", arg: 6, srcBody: `pub export fn g_54(n: Int) -> Int = req_t2e(n: 6)` },
    { id: "m6/c90/t2g-static-text-ot", fnName: "g_55", arg: 6, srcBody: `pub export fn g_55(n: Int) -> Int = {\n  let t: OT = "a"\n  if Array.contains(["a"], t) { 1 } else { 7 }\n}` },
    { id: "m6/c90/b3-contains-id-dir", fnName: "g_56", arg: 6, srcBody: `pub export fn g_56(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([q + q], id(v: q)) { 1 } else { 0 }\n}` },
    { id: "m6/c90/b3-contains-id-pipe", fnName: "g_57", arg: 6, srcBody: `pub export fn g_57(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if [q + q] |> Array.contains(id(v: q)) { 1 } else { 0 }\n}` },
    { id: "m6/c90/b3-pair-fold-unn", fnName: "g_58", arg: 6, srcBody: `pub export fn g_58(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (Array.contains)([Pair { a: q + q, b: q + q }], Array.fold([1], init: Pair { a: q + q, b: q + q }, step: fn(ac, x) => ac)) { 1 } else { 0 }\n}` },
    { id: "m6/c90/b3-rec-fold-unn", fnName: "g_59", arg: 6, srcBody: `pub export fn g_59(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (Array.contains)([{ a: q + q, b: q + q }], Array.fold([1], init: { a: q + q, b: q + q }, step: fn(ac, x) => ac)) { 1 } else { 0 }\n}` },
    // Commit 91: Neon B1/B3/B4, Opus B1/B2/B4, Astra P0.3/P0.4/P0.5/P0.6.
    { id: "m6/c91/b1-decbig-to19", fnName: "g_60", arg: 6, srcBody: `pub export fn g_60(n: Int) -> Int = {\n  let a: DecimalBig(2) = 1.50d\n  let b: DecimalBig(19) = Decimal.mul(a, a, to: 19, round: HalfEven)\n  let one: DecimalBig(2) = 1.00d\n  let c: DecimalBig(2) = Decimal.div(b, divisor: one, to: 2, round: HalfEven)\n  if c == 2.25d { 1 } else { 0 }\n}` },
    { id: "m6/c91/b1-decbig-to256", fnName: "g_61", arg: 6, srcBody: `pub export fn g_61(n: Int) -> Int = {\n  let a: DecimalBig(2) = 1.50d\n  let b: DecimalBig(256) = Decimal.mul(a, a, to: 256, round: HalfEven)\n  let one: DecimalBig(2) = 1.00d\n  let c: DecimalBig(2) = Decimal.div(b, divisor: one, to: 2, round: HalfEven)\n  if c == 2.25d { 1 } else { 0 }\n}` },
    { id: "m6/c91/o-b1-tryprop", fnName: "g_62", arg: 6, srcBody: `pub export fn g_62(n: Int) -> Int = {\n  let p = mk_p(n: n)\n  try { if (Array.contains)([n], if may(n: n)? == 5 { p } else { n }) { 1 } else { 0 } } catch { Boom => 9, }\n}` },
    { id: "m6/c91/o-b2-branch-dom", fnName: "g_63", arg: 6, srcBody: `pub export fn g_63(n: Int) -> Int = {\n  let p = mk_p(n: n)\n  let q = D.from_int(n)\n  if (Array.contains)([{ x: n, y: q }], if n == 6 { { x: n, y: q + q } } else { { x: p, y: q } }) { 1 } else { 0 }\n}` },
    { id: "m6/c91/p05-push-q-qq", fnName: "g_64", arg: 6, srcBody: `pub export fn g_64(n: Int) -> Int = {\n  let q = D.from_int(n)\n  Array.len((Array.push)([q], q + q))\n}` },
    { id: "m6/c91/p05-push-qq-q", fnName: "g_65", arg: 6, srcBody: `pub export fn g_65(n: Int) -> Int = {\n  let q = D.from_int(n)\n  Array.len((Array.push)([q + q], q))\n}` },
    { id: "m6/c91/p05-set-q-qq", fnName: "g_66", arg: 6, srcBody: `pub export fn g_66(n: Int) -> Int = {\n  let q = D.from_int(n)\n  Array.len((Array.set)([q], 0, q + q))\n}` },
    { id: "m6/c91/p05-set-qq-q", fnName: "g_67", arg: 6, srcBody: `pub export fn g_67(n: Int) -> Int = {\n  let q = D.from_int(n)\n  Array.len((Array.set)([q + q], 0, q))\n}` },
    { id: "m6/c91/p05-concat-qq-q", fnName: "g_68", arg: 6, srcBody: `pub export fn g_68(n: Int) -> Int = {\n  let q = D.from_int(n)\n  Array.len((Array.concat)([q + q], [q]))\n}` },
    { id: "m6/c91/req-w32-opaque", fnName: "g_69", arg: 6, srcBody: `pub export fn g_69(n: Int) -> Int = req_w32(n: 6)` },
    { id: "m6/c91/req-rec-ord1", fnName: "g_70", arg: 6, srcBody: `pub export fn g_70(n: Int) -> Int = req_rec_ord1(n: 6)` },
    { id: "m6/c91/req-rec-ord2", fnName: "g_71", arg: 6, srcBody: `pub export fn g_71(n: Int) -> Int = req_rec_ord2(n: 6)` },
    { id: "m6/c91/req-rev-id", fnName: "g_72", arg: 6, srcBody: `pub export fn g_72(n: Int) -> Int = req_rev_id(n: 6)` },
    { id: "m6/c91/req-rev-if", fnName: "g_73", arg: 6, srcBody: `pub export fn g_73(n: Int) -> Int = req_rev_if(n: 6)` },
    { id: "m6/c91/o-b4-block-stmts", fnName: "g_74", arg: 6, srcBody: `pub export fn g_74(n: Int) -> Int = {\n  let p = mk_p(n: n)\n  if (Array.contains)([1], { let x = 1\n    if n > 0 { p } else { x } }) { 1 } else { 7 }\n}` },
    { id: "m6/c91/o-b4-spread-op", fnName: "g_75", arg: 6, srcBody: `pub export fn g_75(n: Int) -> Int = {\n  let p = mk_p(n: n)\n  if (Array.contains)([{ x: n, y: 1 }], { ..{ x: p, y: 2 }, y: 1 }) { 1 } else { 0 }\n}` },
    { id: "m6/c91/p03-pipe-id", fnName: "g_76", arg: 6, srcBody: `pub export fn g_76(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  if Array.contains([1], p |> id()) { 1 } else { 7 }\n}` },
    { id: "m6/c91/p03-first-2arg", fnName: "g_77", arg: 6, srcBody: `pub export fn g_77(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  if Array.contains([1], first(a: p, b: 0)) { 1 } else { 7 }\n}` },
    { id: "m6/c91/b4-fold-inv-unn", fnName: "g_78", arg: 6, srcBody: `pub export fn g_78(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (Array.contains)([{ a: q + q, b: q + q }], Array.fold([1], init: { a: q, b: q }, invariant (i, ac) => i >= 0, step: fn(ac, x) => { a: q + q, b: q })) { 1 } else { 7 }\n}` },
    { id: "m6/c91/p06-rhs-scalar", fnName: "g_79", arg: 6, srcBody: `pub export fn g_79(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (q + q) == ([1] |> Array.fold(init: q, step: fn(ac, x) => q + q)) { 1 } else { 7 }\n}` },
    { id: "m6/c91/p06-rhs-tup", fnName: "g_80", arg: 6, srcBody: `pub export fn g_80(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (q, q) == ([1] |> Array.fold(init: (q, q + q), step: fn(a, i) => (q + q, q))) { 1 } else { 7 }\n}` },
    { id: "m6/c91/p06-rhs-rec", fnName: "g_81", arg: 6, srcBody: `pub export fn g_81(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if { a: q + q, b: q + q } == ([1] |> Array.fold(init: { a: q, b: q }, step: fn(ac, x) => { a: q + q, b: q })) { 1 } else { 7 }\n}` },
    { id: "m6/c91/p06-rhs-adt", fnName: "g_82", arg: 6, srcBody: `pub export fn g_82(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if V(q, q) == ([1] |> Array.fold(init: V(q, q + q), step: fn(a, i) => V(q + q, q))) { 1 } else { 7 }\n}` },
    { id: "m6/c91/p06-rhs-struct", fnName: "g_83", arg: 6, srcBody: `pub export fn g_83(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (GP { a: q, b: q }) == ([1] |> Array.fold(init: GP { a: q, b: q + q }, step: fn(a, i) => GP { a: q + q, b: q })) { 1 } else { 7 }\n}` },
    { id: "m6/c91/b4-no-leak", fnName: "g_84", arg: 6, srcBody: `pub export fn g_84(n: Int) -> Int = {\n  if 0 == h_no_leak(n: n) { 1 } else { 7 }\n}` },
    // Commit 92: Opus B1 (body-mode opaque Array.contains + pick), B2 (in_eq_rhs), B3 (fold traps), B4 (eager push/set).
    { id: "m6/c92/has-pos-dir", fnName: "g_85", arg: 6, srcBody: `pub export fn g_85(n: Int) -> Int = {\n  if has_pos(ps: [1, 2, 6], n: 6) { 1 } else { 0 }\n}` },
    { id: "m6/c92/has-pos-par", fnName: "g_86", arg: 6, srcBody: `pub export fn g_86(n: Int) -> Int = {\n  if has_pos_par(ps: [1, 2, 6], n: 6) { 1 } else { 0 }\n}` },
    { id: "m6/c92/has-pos-pipe", fnName: "g_87", arg: 6, srcBody: `pub export fn g_87(n: Int) -> Int = {\n  if has_pos_pipe(ps: [1, 2, 6], n: 6) { 1 } else { 0 }\n}` },
    { id: "m6/c92/has-pos-inv-bad", fnName: "g_88", arg: 6, srcBody: `pub export fn g_88(n: Int) -> Int = {\n  if has_pos(ps: [1, 2, 6], n: 0 - n) { 1 } else { 0 }\n}` },
    { id: "m6/c92/has-ob-dir", fnName: "g_89", arg: 6, srcBody: `pub export fn g_89(n: Int) -> Int = {\n  if has_ob(bs: [true, false], b: true) { 1 } else { 0 }\n}` },
    { id: "m6/c92/has-ot-dir", fnName: "g_90", arg: 6, srcBody: `pub export fn g_90(n: Int) -> Int = {\n  if has_ot(ts: ["a", "b"], t: "a") { 1 } else { 0 }\n}` },
    { id: "m6/c92/pick-match-ok", fnName: "g_91", arg: 6, srcBody: `pub export fn g_91(n: Int) -> Int = {\n  let p = mk_p(n: n)\n  if Array.contains([n], pick(c: true, a: n, b: p)) { 1 } else { 0 }\n}` },
    { id: "m6/c92/b2-closure-eq", fnName: "g_92", arg: 6, srcBody: `pub export fn g_92(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let g = fn(k: Int) => { let _r = ([1] |> Array.fold(init: q, step: fn(a, x) => q + q))\n    1 }\n  if 1 == g(1) { 1 } else { 0 }\n}` },
    { id: "m6/c92/b2-block-eq", fnName: "g_93", arg: 6, srcBody: `pub export fn g_93(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if 1 == { let _r = ([1] |> Array.fold(init: q, step: fn(a, x) => q + q))\n    1 } { 1 } else { 0 }\n}` },
    { id: "m6/c92/b3-lhs-pipe-fold", fnName: "g_94", arg: 6, srcBody: `pub export fn g_94(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if ([1] |> Array.fold(init: (q, q), step: fn(a, x) => (q + q, q))) == (q + q, q) { 1 } else { 0 }\n}` },
    { id: "m6/c92/b3-rhs-dir-fold-inv", fnName: "g_95", arg: 6, srcBody: `pub export fn g_95(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (q + q, q) == Array.fold([1], init: (q, q), invariant (i, a) => i >= 0, step: fn(a, x) => (q + q, q)) { 1 } else { 0 }\n}` },
    { id: "m6/c92/b4-push-try", fnName: "g_96", arg: 6, srcBody: `pub export fn g_96(n: Int) -> Int = {\n  let q = D.from_int(n)\n  try { Array.len((Array.push)([(q, 1)], (q + q, may(n: n)?))) } catch { Boom => 9, }\n}` },
    { id: "m6/c92/b4-push-div0", fnName: "g_97", arg: 6, srcBody: `pub export fn g_97(n: Int) -> Int = {\n  let q = D.from_int(n)\n  Array.len((Array.push)([(q, 1)], (q + q, 1 / (n - n))))\n}` },
    { id: "m6/c92/b4-set-ann-dom", fnName: "g_98", arg: 6, srcBody: `pub export fn g_98(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _z: Array(D) = (Array.set)([q + q], 0, q)\n  1\n}` },
    // Commit 92 addendum: Astra P0.2/P0.4/P0.5/P0.6 + Neon B1/B2/B3/B4.
    { id: "m6/c92/p02-set-body", fnName: "g_99", arg: 6, srcBody: `pub export fn g_99(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  if (Array.set)([1], 0, p) == [1] { 1 } else { 7 }\n}` },
    { id: "m6/c92/p02-push-body", fnName: "g_100", arg: 6, srcBody: `pub export fn g_100(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  if (Array.push)([1], p) == [1, 1] { 1 } else { 7 }\n}` },
    { id: "m6/c92/p02-set-req", fnName: "g_101", arg: 6, srcBody: `pub export fn g_101(n: Int) -> Int = req_p02_set(n: 6)` },
    { id: "m6/c92/p02-push-req", fnName: "g_102", arg: 6, srcBody: `pub export fn g_102(n: Int) -> Int = req_p02_push(n: 6)` },
    { id: "m6/c92/p04-id-rec-body", fnName: "g_103", arg: 6, srcBody: `pub export fn g_103(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  if Array.contains([{ x: 1 }], id(v: { x: id(v: p) })) { 1 } else { 7 }\n}` },
    { id: "m6/c92/p04-id-rec-req", fnName: "g_104", arg: 6, srcBody: `pub export fn g_104(n: Int) -> Int = req_p04_id_rec(n: 6)` },
    { id: "m6/c92/p04-rev-rec-req", fnName: "g_105", arg: 6, srcBody: `pub export fn g_105(n: Int) -> Int = req_p04_rev_rec(n: 6)` },
    { id: "m6/c92/p05-wrap-lhs-fold", fnName: "g_106", arg: 6, srcBody: `pub export fn g_106(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (([1] |> Array.fold(init: (q, q), step: fn(a, i) => (q + q, q))), 1) == ((q, q), 1) { 1 } else { 7 }\n}` },
    { id: "m6/c92/p06-dec-div-req", fnName: "g_107", arg: 6, srcBody: `pub export fn g_107(n: Int) -> Int = req_p06_dec_div(n: 6)` },
    { id: "m6/c92/nb1-dec-div-inv", fnName: "g_108", arg: 6, srcBody: `pub export fn g_108(n: Int) -> Int = {\n  let a: Decimal53(2) = 1000000000000.00d\n  let b: Decimal53(2) = 0.01d\n  Array.fold([1], init: 0, invariant (i, ac) => Decimal.div(a, divisor: b, to: 2, round: HalfEven) > a, step: fn(ac, x) => ac + x)\n}` },
    { id: "m6/c92/nb2-wrap-rec-body", fnName: "g_109", arg: 6, srcBody: `pub export fn g_109(n: Int) -> Int = {\n  if Array.contains([{ v: 1 }], wrap_rec(x: mk_p(n: 1))) { 1 } else { 7 }\n}` },
    { id: "m6/c92/nb2-wrap-tup-body", fnName: "g_110", arg: 6, srcBody: `pub export fn g_110(n: Int) -> Int = {\n  if Array.contains([(1, 0)], wrap_tup(x: mk_p(n: 1))) { 1 } else { 7 }\n}` },
    { id: "m6/c92/nb2-wrap-rec-req", fnName: "g_111", arg: 6, srcBody: `pub export fn g_111(n: Int) -> Int = req_nb2_wrap_rec(n: 6)` },
    { id: "m6/c92/nb2-wrap-tup-req", fnName: "g_112", arg: 6, srcBody: `pub export fn g_112(n: Int) -> Int = req_nb2_wrap_tup(n: 6)` },
    { id: "m6/c92/nb3-eq-blk-fold-inv", fnName: "g_113", arg: 6, srcBody: `pub export fn g_113(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if 0 == { let _y = [1] |> Array.fold(init: q, invariant (i, ac) => i >= 0, step: fn(a, i) => q + q)\n    0 } { 1 } else { 7 }\n}` },
    { id: "m6/c92/nb4-mk1-4", fnName: "g_114", arg: 6, srcBody: `pub export fn g_114(n: Int) -> Int = Array.len(mk1()) + Array.len(mk2()) + Array.len(mk3()) + Array.len(mk4())` },
    { id: "m6/c92/nb4-mk5", fnName: "g_115", arg: 6, srcBody: `pub export fn g_115(n: Int) -> Int = Array.len(mk5(n: n))` },
    { id: "m6/c92/nb4-mk-set", fnName: "g_116", arg: 6, srcBody: `pub export fn g_116(n: Int) -> Int = Array.len(mk_set(n: n))` },
    { id: "m6/c92/nb4-mk-slc", fnName: "g_117", arg: 6, srcBody: `pub export fn g_117(n: Int) -> Int = Array.len(mk_slc(n: n))` },
    // Commit 93: Opus Blocker 1 (in_eq_rhs pass-through), Blocker 2 (in_contains_arg leak), smaller items.
    { id: "m6/c93/eq-tup-pipe-fold", fnName: "g_118", arg: 6, srcBody: `pub export fn g_118(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (q + q, 1) == ([1] |> Array.fold(init: q, step: fn(a, x) => a + a), 1) { 1 } else { 0 }\n}` },
    { id: "m6/c93/eq-id-pipe-fold", fnName: "g_119", arg: 6, srcBody: `pub export fn g_119(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q + q == id(v: [1] |> Array.fold(init: q, step: fn(a, x) => a + a)) { 1 } else { 0 }\n}` },
    { id: "m6/c93/eq-arr-pipe-fold", fnName: "g_120", arg: 6, srcBody: `pub export fn g_120(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if [q + q] == [[1] |> Array.fold(init: q, step: fn(a, x) => a + a)] { 1 } else { 0 }\n}` },
    { id: "m6/c93/eq-rec-pipe-fold", fnName: "g_121", arg: 6, srcBody: `pub export fn g_121(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if { x: q + q } == { x: [1] |> Array.fold(init: q, step: fn(a, x) => a + a) } { 1 } else { 0 }\n}` },
    { id: "m6/c93/eq-adt-pipe-fold", fnName: "g_122", arg: 6, srcBody: `pub export fn g_122(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if S(q + q) == S([1] |> Array.fold(init: q, step: fn(a, x) => a + a)) { 1 } else { 0 }\n}` },
    { id: "m6/c93/contains-len-fold", fnName: "g_123", arg: 6, srcBody: `pub export fn g_123(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([1], Array.len([[1] |> Array.fold(init: q, step: fn(a, x) => a + a)])) { 1 } else { 0 }\n}` },
    { id: "m6/c93/contains-match-fold", fnName: "g_124", arg: 6, srcBody: `pub export fn g_124(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([1], (match ([1] |> Array.fold(init: q, step: fn(a, x) => a + a)) { 0 => 0, _ => 1, })) { 1 } else { 0 }\n}` },
    { id: "m6/c93/push-self-eq", fnName: "g_125", arg: 6, srcBody: `pub export fn g_125(n: Int) -> Int = {\n  let p = mk_p(n: n)\n  if (Array.push)([n], p) == (Array.push)([n], p) { 1 } else { 0 }\n}` },
    { id: "m6/c93/set-self-eq", fnName: "g_126", arg: 6, srcBody: `pub export fn g_126(n: Int) -> Int = {\n  let p = mk_p(n: n)\n  if (Array.set)([n], 0, p) == (Array.set)([n], 0, p) { 1 } else { 0 }\n}` },
    { id: "m6/c93/scalar-inv-fold-rhs", fnName: "g_127", arg: 6, srcBody: `pub export fn g_127(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q + q == Array.fold([1], init: q, invariant (i, a) => i >= 0, step: fn(a, x) => q + q) { 1 } else { 0 }\n}` },
    { id: "m6/c93/req-id-p-eq", fnName: "g_128", arg: 6, srcBody: `pub export fn g_128(n: Int) -> Int = req_id_p_eq(n: n)` },
    { id: "m6/c93/pick-inv-bad", fnName: "g_129", arg: 6, srcBody: `pub export fn g_129(n: Int) -> Int = {\n  let p = mk_p(n: n)\n  if Array.contains([p], pick(c: false, a: 0 - n, b: p)) { 1 } else { 0 }\n}` },
    { id: "m6/c93/push-id-p-eq", fnName: "g_130", arg: 6, srcBody: `pub export fn g_130(n: Int) -> Int = {\n  let p = mk_p(n: n)\n  if (Array.push)([1], id(v: p)) == [1, 6] { 1 } else { 0 }\n}` },
    { id: "m6/c93/req-wrap-s-ctm", fnName: "g_131", arg: 6, srcBody: `pub export fn g_131(n: Int) -> Int = req_wrap_s_ctm(n: n)` },
    // Commit 93 addendum: Astra P0.1–P0.6/P0.8 + Neon C92-B2/B4/B5/B6.
    { id: "m6/c93/p01-push-once", fnName: "g_132", arg: 6, srcBody: `pub export fn g_132(n: Int) -> Int = {\n  let p = mk_p(n: n)\n  let xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {\n    let a = (Array.push)([1], { b.push(n)\n      p })\n    let _ = a == [1, n]\n    ()\n  })\n  Array.len(xs)\n}` },
    { id: "m6/c93/p01-set-once", fnName: "g_133", arg: 6, srcBody: `pub export fn g_133(n: Int) -> Int = {\n  let p = mk_p(n: n)\n  let xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {\n    let a = (Array.set)([1], 0, { b.push(n)\n      p })\n    let _ = a == [n]\n    ()\n  })\n  Array.len(xs)\n}` },
    { id: "m6/c93/p02-pipe-first", fnName: "g_134", arg: 6, srcBody: `pub export fn g_134(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  if Array.contains([1], p |> first(b: 1)) { 1 } else { 7 }\n}` },
    { id: "m6/c93/p02-id-pick", fnName: "g_135", arg: 6, srcBody: `pub export fn g_135(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  if Array.contains([1], id(v: pick(c: true, a: p, b: 1))) { 1 } else { 7 }\n}` },
    { id: "m6/c93/p02-pipe-pick", fnName: "g_136", arg: 6, srcBody: `pub export fn g_136(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  if Array.contains([1], false |> pick(a: 1, b: p)) { 1 } else { 7 }\n}` },
    { id: "m6/c93/p05-wrap-w", fnName: "g_137", arg: 6, srcBody: `pub export fn g_137(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  if Array.contains([W { v: 1, w: 1 }], wrap_w(v: p, w: 1)) { 1 } else { 7 }\n}` },
    { id: "m6/c93/p05-wrap-rec-pick", fnName: "g_138", arg: 6, srcBody: `pub export fn g_138(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  if Array.contains([{ v: 1 }], wrap_rec(x: pick(c: true, a: p, b: 1))) { 1 } else { 7 }\n}` },
    { id: "m6/c93/p05-wrap-tup-pick", fnName: "g_139", arg: 6, srcBody: `pub export fn g_139(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  if Array.contains([(1, 0)], wrap_tup(x: pick(c: true, a: p, b: 1))) { 1 } else { 7 }\n}` },
    { id: "m6/c93/p05-wrap-arr-pick", fnName: "g_140", arg: 6, srcBody: `pub export fn g_140(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  if Array.contains([[1]], wrap_arr(x: pick(c: true, a: p, b: 1))) { 1 } else { 7 }\n}` },
    { id: "m6/c93/p05-id-rec-pick", fnName: "g_141", arg: 6, srcBody: `pub export fn g_141(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  if Array.contains([{ x: 1 }], id(v: { x: pick(c: true, a: p, b: 1) })) { 1 } else { 7 }\n}` },
    { id: "m6/c93/nb5-trycatch-op", fnName: "g_142", arg: 6, srcBody: `pub export fn g_142(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  if Array.contains([1], try { let _ = may(n: n)?\n    p } catch { Boom => p, }) { 1 } else { 7 }\n}` },
    { id: "m6/c93/p03-contains-a-p", fnName: "g_143", arg: 6, srcBody: `pub export fn g_143(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  let a = (Array.push)([1], p)\n  if Array.contains(a, p) { 1 } else { 7 }\n}` },
    { id: "m6/c93/p03-contains-set-1", fnName: "g_144", arg: 6, srcBody: `pub export fn g_144(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  if Array.contains((Array.set)([1], 0, p), 1) { 1 } else { 7 }\n}` },
    { id: "m6/c93/p03-get-a-eq-1", fnName: "g_145", arg: 6, srcBody: `pub export fn g_145(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  let a = (Array.set)([1], 0, p)\n  if Array.get(a, 0) == 1 { 1 } else { 7 }\n}` },
    { id: "m6/c93/p03-id-a-eq", fnName: "g_146", arg: 6, srcBody: `pub export fn g_146(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  let a = (Array.set)([1], 0, p)\n  if id(v: a) == [1] { 1 } else { 7 }\n}` },
    { id: "m6/c93/p03-chain-push", fnName: "g_147", arg: 6, srcBody: `pub export fn g_147(n: Int) -> Int = {\n  let p = mk_p(n: 2)\n  let a = (Array.push)([1], p)\n  let c = (Array.push)(a, 3)\n  if c == [1, 2, 3] { 1 } else { 7 }\n}` },
    { id: "m6/c93/p03-rev-push-req", fnName: "g_148", arg: 6, srcBody: `pub export fn g_148(n: Int) -> Int = req_rev_push(n: 6)` },
    { id: "m6/c93/p04-contains-vs-qq", fnName: "g_149", arg: 6, srcBody: `pub export fn g_149(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([S(q)], S(q + q)) { 1 } else { 0 }\n}` },
    { id: "m6/c93/p04-id-arr-id-p", fnName: "g_150", arg: 6, srcBody: `pub export fn g_150(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  if Array.contains([[1]], id(v: [id(v: p)])) { 1 } else { 0 }\n}` },
    { id: "m6/c93/p04-id-tup-id-p", fnName: "g_151", arg: 6, srcBody: `pub export fn g_151(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  if Array.contains([(1, 2)], id(v: (id(v: p), 2))) { 1 } else { 0 }\n}` },
    { id: "m6/c93/p06-mixed-lhs-fold", fnName: "g_152", arg: 6, srcBody: `pub export fn g_152(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (([1] |> Array.fold(init: (q, q + q), step: fn(a, i) => (q + q, q))), 1) == ((q, q), 1) { 1 } else { 7 }\n}` },
    { id: "m6/c93/p06-b3-rec-fold-req", fnName: "g_153", arg: 6, srcBody: `pub export fn g_153(n: Int) -> Int = req_b3_rec_fold(n: 6)` },
    { id: "m6/c93/nb6-pick-dom-bad", fnName: "g_154", arg: 6, srcBody: `pub export fn g_154(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([q], pick(c: true, a: q, b: q + q)) { 1 } else { 0 }\n}` },
    { id: "m6/c93/p08-first-neg-inv", fnName: "g_155", arg: 6, srcBody: `pub export fn g_155(n: Int) -> Int = {\n  let p = mk_p(n: n)\n  if Array.contains([p], first_op(x: p, y: 0 - n)) { 1 } else { 0 }\n}` },
    { id: "m6/c93/p08-req-id-neg-ctm", fnName: "g_156", arg: 6, srcBody: `pub export fn g_156(n: Int) -> Int = req_p08_id_neg(n: 6)` },
    { id: "m6/c93/nb4-slice-var-1", fnName: "g_157", arg: 6, srcBody: `pub export fn g_157(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let xs = [q + q, q]\n  let _s: Array(D) = (Array.slice)(xs, 1, 2)\n  1\n}` },
    { id: "m6/c93/nb4-slice-var-oob", fnName: "g_158", arg: 6, srcBody: `pub export fn g_158(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let xs = [q + q, q]\n  let _s: Array(D) = (Array.slice)(xs, 99, 100)\n  1\n}` },
    // Commit 94: Opus/Astra C93 regressions (dropped calls, double eval, IIFE-swallowed `?`, CBV order).
    { id: "m6/c94/div-first-eq", fnName: "g_159", arg: 6, srcBody: `pub export fn g_159(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  let a = (Array.push)([1], p)\n  if div_first(v: a, n: 0) == [1] { 1 } else { 2 }\n}` },
    { id: "m6/c94/first-try-eq", fnName: "g_160", arg: 6, srcBody: `pub export fn g_160(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  let a = (Array.push)([1], p)\n  try { if first(a: a, b: may(n: 6)?) == [1] { 1 } else { 2 } } catch { Boom => 77, }\n}` },
    { id: "m6/c94/contains-div-first", fnName: "g_161", arg: 6, srcBody: `pub export fn g_161(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  let a = (Array.push)([1], p)\n  if Array.contains(div_first(v: a, n: 0), 1) { 1 } else { 2 }\n}` },
    { id: "m6/c94/id-push-once", fnName: "g_162", arg: 6, srcBody: `pub export fn g_162(n: Int) -> Int = {\n  let p = mk_p(n: n)\n  let xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {\n    let a = id(v: (Array.push)([1], { b.push(n)\n      p }))\n    let _ = a == [1, n]\n    ()\n  })\n  Array.len(xs)\n}` },
    { id: "m6/c94/id-set-once", fnName: "g_163", arg: 6, srcBody: `pub export fn g_163(n: Int) -> Int = {\n  let p = mk_p(n: n)\n  let xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {\n    let a = id(v: (Array.set)([1], 0, { b.push(n)\n      p }))\n    let _ = a == [n]\n    ()\n  })\n  Array.len(xs)\n}` },
    { id: "m6/c94/contains-first-try", fnName: "g_164", arg: 6, srcBody: `pub export fn g_164(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  try { if Array.contains([1], first(a: p, b: may(n: 6)?)) { 1 } else { 2 } } catch { Boom => 77, }\n}` },
    { id: "m6/c94/contains-id-blk-try", fnName: "g_165", arg: 6, srcBody: `pub export fn g_165(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  try { if Array.contains([1], id(v: { let _z = may(n: n)?\n    p })) { 1 } else { 2 } } catch { Boom => 77, }\n}` },
    { id: "m6/c94/contains-wrap-try", fnName: "g_166", arg: 6, srcBody: `pub export fn g_166(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  try { if Array.contains([{ v: 1 }], wrap_rec(x: first(a: p, b: may(n: 6)?))) { 1 } else { 2 } } catch { Boom => 77, }\n}` },
    { id: "m6/c94/get-set-oob-order", fnName: "g_167", arg: 6, srcBody: `pub export fn g_167(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  try { if Array.get((Array.set)([1], 99, p), may(n: 6)?) == 1 { 1 } else { 2 } } catch { Boom => 77, }\n}` },
    // Commit 94 addendum: Neon C93-B1..B5 #4 (non-opaque fallible pipe, contract try, inv fold, == RHS, eval order).
    { id: "m6/c94/b1-pipe-fn", fnName: "g_168", arg: 6, srcBody: `pub export fn g_168(n: Int) -> Int = {\n  let f: fn(Int) -> Int fails { E } = fn(x: Int) => { fail E.Boom }\n  try { let _y = n |> f()\n    42 } catch { Boom => 99, }\n}` },
    { id: "m6/c94/b1-pipe-fn-add", fnName: "g_169", arg: 6, srcBody: `pub export fn g_169(n: Int) -> Int = {\n  let f: fn(Int) -> Int fails { E } = fn(x: Int) => { fail E.Boom }\n  try { (n |> f()) + 1 } catch { Boom => 99, }\n}` },
    { id: "m6/c94/b2-req-helper", fnName: "g_170", arg: 6, srcBody: `pub export fn g_170(n: Int) -> Int = req_c93_b2(n: n)` },
    { id: "m6/c94/b3-contains-inv-fold", fnName: "g_171", arg: 6, srcBody: `pub export fn g_171(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([q], Array.fold([0, 1], init: q, invariant (i, a) => i >= 0, step: fn(a, i) => if i == 0 { q + q } else { q })) { 1 } else { 0 }\n}` },
    { id: "m6/c94/b4-fdom-rhs", fnName: "g_172", arg: 6, srcBody: `pub export fn g_172(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q == f_dom(x: [0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })) { 1 } else { 0 }\n}` },
    { id: "m6/c94/b4-wrap-tup-rhs", fnName: "g_173", arg: 6, srcBody: `pub export fn g_173(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (q + q, 0) == wrap_tup(x: [1] |> Array.fold(init: q, step: fn(a, x) => a + a)) { 1 } else { 0 }\n}` },
    { id: "m6/c94/b5-pipe-pick-order", fnName: "g_174", arg: 6, srcBody: `pub export fn g_174(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  let xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {\n    let _ = Array.contains([1], push_and(b: b, v: 1, r: false) |> pick(a: push_and(b: b, v: 2, r: 1), b: p))\n    ()\n  })\n  Array.get(xs, 0) * 10 + Array.get(xs, 1)\n}` },
    // Commit 95: contract-cloned fallible helpers, non-inline fold `?`, nested-domain crash, Astra P0.1–P0.6, Opus B2–B3.
    { id: "m6/c95/req-spread", fnName: "g_175", arg: 6, srcBody: `pub export fn g_175(n: Int) -> Int = req_h_spread(n: n)` },
    { id: "m6/c95/req-struct", fnName: "g_176", arg: 6, srcBody: `pub export fn g_176(n: Int) -> Int = req_h_struct(n: n)` },
    { id: "m6/c95/req-rec", fnName: "g_177", arg: 6, srcBody: `pub export fn g_177(n: Int) -> Int = req_h_rec(n: n)` },
    { id: "m6/c95/req-tup", fnName: "g_178", arg: 6, srcBody: `pub export fn g_178(n: Int) -> Int = req_h_tup(n: n)` },
    { id: "m6/c95/req-adt", fnName: "g_179", arg: 6, srcBody: `pub export fn g_179(n: Int) -> Int = req_h_adt(n: n)` },
    { id: "m6/c95/req-nontail", fnName: "g_180", arg: 6, srcBody: `pub export fn g_180(n: Int) -> Int = req_h_nontail(n: n)` },
    { id: "m6/c95/req-may-tup", fnName: "g_181", arg: 6, srcBody: `pub export fn g_181(n: Int) -> Int = req_h_may_tup(n: n)` },
    { id: "m6/c95/req-stop-push", fnName: "g_182", arg: 6, srcBody: `pub export fn g_182(n: Int) -> Int = req_h_stop_push(n: n)` },
    { id: "m6/c95/fold-noninline-q", fnName: "g_183", arg: 6, srcBody: `pub export fn g_183(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let f: fn(D, Int) -> D = fn(a: D, x: Int) => a\n  try { let r = Array.fold([may(n: n)?], init: q, step: f)\n    if r > 0 { 1 } else { 0 } } catch { Boom => 77, }\n}` },
    { id: "m6/c95/ftup-catch", fnName: "g_184", arg: 6, srcBody: `pub export fn g_184(n: Int) -> Int = {\n  let f: fn(Int) -> ((D, Int), Int) fails { E } = fn(x: Int) => if x > 0 { fail E.Boom } else { ((D.from_int(0), 1), 2) }\n  try { let _y = f(n)\n    42 } catch { Boom => 99, }\n}` },
    { id: "m6/c95/pipe-get-fold", fnName: "g_185", arg: 6, srcBody: `pub export fn g_185(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q == ([[1] |> Array.fold(init: q, step: fn(a, i) => a + a)] |> Array.get(0)) { 1 } else { 0 }\n}` },
    { id: "m6/c95/paren-get-fold", fnName: "g_186", arg: 6, srcBody: `pub export fn g_186(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q == (Array.get)([[1] |> Array.fold(init: q, step: fn(a, i) => a + a)], 0) { 1 } else { 0 }\n}` },
    { id: "m6/c95/first-d-F", fnName: "g_187", arg: 6, srcBody: `pub export fn g_187(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q == first_d(x: q, y: [0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })) { 1 } else { 0 }\n}` },
    { id: "m6/c95/fst-ab-F", fnName: "g_188", arg: 6, srcBody: `pub export fn g_188(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q == fst_ab(x: q, y: [0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })) { 1 } else { 0 }\n}` },
    { id: "m6/c95/q-eq-F-pipe-id", fnName: "g_189", arg: 6, srcBody: `pub export fn g_189(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q == (([0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })) |> id()) { 1 } else { 0 }\n}` },
    { id: "m6/c95/paren-contains-F", fnName: "g_190", arg: 6, srcBody: `pub export fn g_190(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (Array.contains)([q], [0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })) { 1 } else { 0 }\n}` },
    { id: "m6/c95/contains-id-G", fnName: "g_191", arg: 6, srcBody: `pub export fn g_191(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([q], id(v: Array.fold([0, 1], init: q, step: fn(a, i) => if i == 0 { q + q } else { q }))) { 1 } else { 0 }\n}` },
    { id: "m6/c95/contains-tup-G", fnName: "g_192", arg: 6, srcBody: `pub export fn g_192(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([(q, 1)], (Array.fold([0, 1], init: q, step: fn(a, i) => if i == 0 { q + q } else { q }), 1)) { 1 } else { 0 }\n}` },
    { id: "m6/c95/contains-get-F", fnName: "g_193", arg: 6, srcBody: `pub export fn g_193(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([q], Array.get([[0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })], 0)) { 1 } else { 0 }\n}` },
    { id: "m6/c95/contains-wrap-hd-Ginv", fnName: "g_194", arg: 6, srcBody: `pub export fn g_194(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([(q, 0)], wrap_tup(x: hd(xs: [Array.fold([0, 1], init: q, invariant (i, a) => i >= 0, step: fn(a, i) => if i == 0 { q + q } else { q })]))) { 1 } else { 0 }\n}` },
    { id: "m6/c95/contains-first-f", fnName: "g_195", arg: 6, srcBody: `pub export fn g_195(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  try { if Array.contains([1], first_f(a: p, n: n)) { 1 } else { 2 } } catch { Boom => 77, }\n}` },
    { id: "m6/c95/set-div0-before-try", fnName: "g_196", arg: 6, srcBody: `pub export fn g_196(n: Int) -> Int = {\n  let p = mk_p(n: 1)\n  try { let _a = (Array.set)([1], 1 / (n - n), { let _ = may(n: n)?\n      p })\n    1 } catch { Boom => 2, }\n}` },
    { id: "m6/c95/fold-cb-blk-try", fnName: "g_197", arg: 6, srcBody: `pub export fn g_197(n: Int) -> Int = {\n  try { Array.fold([1], init: 0, step: { let _ = may(n: n)?\n    fn(a: Int, i: Int) => a + i }) } catch { Boom => 2, }\n}` },
    // Commit 96: Opus B1 fallible closures in contracts, Astra P0.3–P0.5, SSOT Array.fold parity (Astra P0.1/P0.2/P0.6 + Opus B2).
    { id: "m6/c96/req-b1-valid", fnName: "g_198", arg: 6, srcBody: `pub export fn g_198(n: Int) -> Int = req_c96_valid(n: n)` },
    { id: "m6/c96/req-b1-price", fnName: "g_199", arg: 6, srcBody: `pub export fn g_199(n: Int) -> Int = req_c96_price(n: n)` },
    { id: "m6/c96/req-b1-price-rec", fnName: "g_200", arg: 6, srcBody: `pub export fn g_200(n: Int) -> Int = req_c96_price_rec(n: n)` },
    { id: "m6/c96/req-b1-price-tup", fnName: "g_201", arg: 6, srcBody: `pub export fn g_201(n: Int) -> Int = req_c96_price_tup(n: n)` },
    { id: "m6/c96/req-b1-price-adtsv", fnName: "g_202", arg: 6, srcBody: `pub export fn g_202(n: Int) -> Int = req_c96_price_adtsv(n: n)` },
    { id: "m6/c96/req-b1-price-adtpv", fnName: "g_203", arg: 6, srcBody: `pub export fn g_203(n: Int) -> Int = req_c96_price_adtpv(n: n)` },
    { id: "m6/c96/p03-contains-direct", fnName: "g_204", arg: 6, srcBody: `pub export fn g_204(n: Int) -> Int = {\n  try { let _ = Array.contains([div_c96(n: n - n)], boom_c96()?)\n    1 } catch { Boom => 2, }\n}` },
    { id: "m6/c96/p03-contains-paren", fnName: "g_205", arg: 6, srcBody: `pub export fn g_205(n: Int) -> Int = {\n  try { let _ = (Array.contains)([div_c96(n: n - n)], boom_c96()?)\n    1 } catch { Boom => 2, }\n}` },
    { id: "m6/c96/p03-contains-pipe", fnName: "g_206", arg: 6, srcBody: `pub export fn g_206(n: Int) -> Int = {\n  try { let _ = [div_c96(n: n - n)] |> Array.contains(boom_c96()?)\n    1 } catch { Boom => 2, }\n}` },
    { id: "m6/c96/p03-contains-implicit", fnName: "g_207", arg: 6, srcBody: `pub export fn g_207(n: Int) -> Int = {\n  try { let _ = Array.contains([div_c96(n: n - n)], boom_c96())\n    1 } catch { Boom => 2, }\n}` },
    { id: "m6/c96/p04-apply-lam-d", fnName: "g_208", arg: 6, srcBody: `pub export fn g_208(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q == apply_c96(x: q, f: fn(x: D) => x) { 1 } else { 0 }\n}` },
    { id: "m6/c96/p05-fold-blk-lam-d", fnName: "g_209", arg: 6, srcBody: `pub export fn g_209(n: Int) -> Int = {\n  let q = D.from_int(n)\n  try { let _ = Array.fold([1], init: q - q, step: { let _ = boom_c96()?\n      fn(a: D, i: Int) => a })\n    1 } catch { Boom => 2, }\n}` },
    { id: "m6/c96/ssot-fold-sub-q", fnName: "g_210", arg: 6, srcBody: `pub export fn g_210(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q == ([1] |> Array.fold(init: q, step: fn(a, i) => a + a)) - q { 1 } else { 0 }\n}` },
    { id: "m6/c96/ssot-paren-contains-id-F", fnName: "g_211", arg: 6, srcBody: `pub export fn g_211(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (Array.contains)([q], id(v: [0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q }))) { 1 } else { 0 }\n}` },
    { id: "m6/c96/ssot-q-eq-keep-F", fnName: "g_212", arg: 6, srcBody: `pub export fn g_212(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q == keep_c96(x: n, y: [0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })) { 1 } else { 0 }\n}` },
    { id: "m6/c96/ssot-first-q-F-eq-q", fnName: "g_213", arg: 6, srcBody: `pub export fn g_213(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if first_d(x: q, y: [0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })) == q { 1 } else { 0 }\n}` },
    { id: "m6/c96/ssot-contains-fst-q-F", fnName: "g_214", arg: 6, srcBody: `pub export fn g_214(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([q], fst_ab(x: q, y: [0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q }))) { 1 } else { 0 }\n}` },
    { id: "m6/c96/ssot-contains-F-pipe-id", fnName: "g_215", arg: 6, srcBody: `pub export fn g_215(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([q], ([0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })) |> id()) { 1 } else { 0 }\n}` },
    { id: "m6/c96/ssot-contains-arr-F-q", fnName: "g_216", arg: 6, srcBody: `pub export fn g_216(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([[0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })], q) { 1 } else { 0 }\n}` },
    { id: "m6/c96/ssot-arr-q-eq-map-F", fnName: "g_217", arg: 6, srcBody: `pub export fn g_217(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if [q] == Array.map([[0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })], fn(x) => x) { 1 } else { 0 }\n}` },
    { id: "m6/c96/ssot-arr-q-eq-set-F", fnName: "g_218", arg: 6, srcBody: `pub export fn g_218(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if [q] == Array.set([[0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })], 0, value: q) { 1 } else { 0 }\n}` },
    { id: "m6/c96/ssot-arr-q-eq-push-F", fnName: "g_219", arg: 6, srcBody: `pub export fn g_219(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if [q] == Array.push([[0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })], value: q) { 1 } else { 0 }\n}` },
    { id: "m6/c96/ssot-arr-q-eq-concat-F", fnName: "g_220", arg: 6, srcBody: `pub export fn g_220(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if [q] == Array.concat([[0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })], ys: [q]) { 1 } else { 0 }\n}` },
    { id: "m6/c96/ssot-q-eq-paren-id-T", fnName: "g_221", arg: 6, srcBody: `pub export fn g_221(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q == (id)(Array.fold([0, 1], init: q, step: fn(a, i) => if i == 0 { q + q } else { q })) { 1 } else { 0 }\n}` },
    { id: "m6/c96/ssot-contains-q-pipe-second-F", fnName: "g_222", arg: 6, srcBody: `pub export fn g_222(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([q], q |> second_c96(b: [0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q }))) { 1 } else { 0 }\n}` },
    { id: "m6/c96/ssot-q-eq-app-F", fnName: "g_223", arg: 6, srcBody: `pub export fn g_223(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q == app_c96(f: fn(x: Int) => x, y: [0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })) { 1 } else { 0 }\n}` },
    { id: "m6/c96/ssot-contains-q-second-F-q", fnName: "g_224", arg: 6, srcBody: `pub export fn g_224(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([q], second_c96(a: [0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q }), b: q)) { 1 } else { 0 }\n}` },
    { id: "m6/c96/ssot-q-eq-paren-get-Finv", fnName: "g_225", arg: 6, srcBody: `pub export fn g_225(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q == (Array.get)([[0, 1] |> Array.fold(init: q, invariant (i, a) => i >= 0, step: fn(a, i) => if i == 0 { q + q } else { q })], 0) { 1 } else { 0 }\n}` },
    // Commit 96 addendum (Neon C95-B1, C95-B2, C95-B3).
    { id: "m6/c96b/b1-pipe-all-fail", fnName: "g_226", arg: 6, srcBody: `pub export fn g_226(n: Int) -> Int = {\n  if ([1] |> Array.all(fn(x) => { fail E.Boom })) { 1 } else { 0 }\n}` },
    { id: "m6/c96b/b1-pipe-all-try-q", fnName: "g_227", arg: 6, srcBody: `pub export fn g_227(n: Int) -> Int = {\n  try { if ([1] |> Array.all(fn(x) => { let _ = may(n: n)?\n      true })) { 1 } else { 0 } } catch { Boom => 99, }\n}` },
    { id: "m6/c96b/b1-pipe-countby-fail", fnName: "g_228", arg: 6, srcBody: `pub export fn g_228(n: Int) -> Int = [1] |> Array.count_by(fn(x) => { fail E.Boom })` },
    { id: "m6/c96b/b1-pipe-countby-try-q", fnName: "g_229", arg: 6, srcBody: `pub export fn g_229(n: Int) -> Int = {\n  try { [1] |> Array.count_by(fn(x) => { let _ = may(n: n)?\n      true }) } catch { Boom => 99, }\n}` },
    { id: "m6/c96b/b2-lam-fail-let", fnName: "g_230", arg: 6, srcBody: `pub export fn g_230(n: Int) -> Int = {\n  let f: fn(Int) -> Int fails { E } = fn(x: Int) => { let _y: Int = fail E.Boom\n    42 }\n  try { f(n)? } catch { Boom => 99, }\n}` },
    { id: "m6/c96b/b2-lam-fail-compound", fnName: "g_231", arg: 6, srcBody: `pub export fn g_231(n: Int) -> Int = {\n  let f_if: fn(Int) -> Int fails { E } = fn(x: Int) => if (fail E.Boom) { 1 } else { 2 }\n  let f_st: fn(Int) -> Int fails { E } = fn(x: Int) => R95 { x: fail E.Boom }.x\n  let f_tp: fn(Int) -> Int fails { E } = fn(x: Int) => (1, fail E.Boom).1\n  let f_rc: fn(Int) -> Int fails { E } = fn(x: Int) => { a: fail E.Boom }.a\n  let f_cl: fn(Int) -> Int fails { E } = fn(x: Int) => add2_c96b(a: 1, b: fail E.Boom)\n  let r1 = try { f_if(n)? } catch { Boom => 1, }\n  let r2 = try { f_st(n)? } catch { Boom => 2, }\n  let r3 = try { f_tp(n)? } catch { Boom => 4, }\n  let r4 = try { f_rc(n)? } catch { Boom => 8, }\n  let r5 = try { f_cl(n)? } catch { Boom => 16, }\n  r1 + r2 + r3 + r4 + r5\n}` },
    { id: "m6/c96b/b2-req-lam-spread", fnName: "g_232", arg: 6, srcBody: `pub export fn g_232(n: Int) -> Int = req_c96b_spread(n: n)` },
    { id: "m6/c96b/b2-req-lam-struct", fnName: "g_233", arg: 6, srcBody: `pub export fn g_233(n: Int) -> Int = req_c96b_struct(n: n)` },
    { id: "m6/c96b/b2-trymap-direct-fail", fnName: "g_234", arg: 6, nativeExpectInt: 15, srcBody: `pub export fn g_234(n: Int) -> Int = {\n  let a = try { let _ = Array.try_map([1], fn(x) => { let _y: Int = fail E.Boom\n      x + 1 })?\n    0 } catch { Boom => 1, }\n  let b = try { let _ = Array.try_map([1], fn(x) => if (fail E.Boom) { 1 } else { 2 })?\n    0 } catch { Boom => 2, }\n  let c = try { let _ = Array.try_map([1], fn(x) => R95 { x: fail E.Boom }.x)?\n    0 } catch { Boom => 4, }\n  let d = try { let _ = Array.try_map([1], fn(x) => add2_c96b(a: 1, b: fail E.Boom))?\n    0 } catch { Boom => 8, }\n  a + b + c + d\n}` },
    { id: "m6/c96b/b2-trymap-pipe-fail", fnName: "g_235", arg: 6, nativeExpectInt: 99, srcBody: `pub export fn g_235(n: Int) -> Int = {\n  try { let _ = [1] |> Array.try_map(fn(x) => { let _y: Int = fail E.Boom\n      x + 1 })?\n    0 } catch { Boom => 99, }\n}` },
    { id: "m6/c96b/b3-fold-order-fail-dir-inv", fnName: "g_236", arg: 6, srcBody: `pub export fn g_236(n: Int) -> Int = {\n  let q = D.from_int(n)\n  try { let res: D = Array.fold([1], init: q + q, invariant (i, a) => i >= 0, step: { let _ = may(n: n)?\n      fn(a: D, x: Int) => a })\n    if res == q { 1 } else { 0 } } catch { Boom => 99, }\n}` },
    { id: "m6/c96b/b3-fold-order-fail-dir", fnName: "g_237", arg: 6, srcBody: `pub export fn g_237(n: Int) -> Int = {\n  let q = D.from_int(n)\n  try { let res: D = Array.fold([1], init: q + q, step: { let _ = may(n: n)?\n      fn(a: D, x: Int) => a })\n    if res == q { 1 } else { 0 } } catch { Boom => 99, }\n}` },
    { id: "m6/c96b/b3-fold-order-fail-pipe-inv", fnName: "g_238", arg: 6, srcBody: `pub export fn g_238(n: Int) -> Int = {\n  let q = D.from_int(n)\n  try { let res: D = [1] |> Array.fold(init: q + q, invariant (i, a) => i >= 0, step: { let _ = may(n: n)?\n      fn(a: D, x: Int) => a })\n    if res == q { 1 } else { 0 } } catch { Boom => 99, }\n}` },
    { id: "m6/c96b/b3-fold-order-fail-pipe", fnName: "g_239", arg: 6, srcBody: `pub export fn g_239(n: Int) -> Int = {\n  let q = D.from_int(n)\n  try { let res: D = [1] |> Array.fold(init: q + q, step: { let _ = may(n: n)?\n      fn(a: D, x: Int) => a })\n    if res == q { 1 } else { 0 } } catch { Boom => 99, }\n}` },
    { id: "m6/c96b/b3-fold-order-div0-dir", fnName: "g_240", arg: 6, srcBody: `pub export fn g_240(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let res: D = Array.fold([1], init: q + q, step: mk_step_c96b(k: 1 / (n - n)))\n  if res == q { 1 } else { 0 }\n}` },
    { id: "m6/c96b/b3-fold-order-div0-pipe", fnName: "g_241", arg: 6, srcBody: `pub export fn g_241(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let res: D = [1] |> Array.fold(init: q + q, step: mk_step_c96b(k: 1 / (n - n)))\n  if res == q { 1 } else { 0 }\n}` },
    // Commit 97: cmp/arith/unary/call fold contexts, HOF x compound param annotations, explicit lambda returns, block-tail folds, apply.
    { id: "m6/c97/q-lt-paren-T", fnName: "g_242", arg: 6, srcBody: `pub export fn g_242(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q < (Array.fold([0, 1], init: q, step: fn(a, i) => if i == 0 { q + q } else { q })) { 1 } else { 0 }\n}` },
    { id: "m6/c97/q-sub-T", fnName: "g_243", arg: 6, srcBody: `pub export fn g_243(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = q - Array.fold([0, 1], init: q, step: fn(a, i) => if i == 0 { q + q } else { q })\n  if r == 0 { 1 } else { 0 }\n}` },
    { id: "m6/c97/chain-T-sub-q-sub-q-add-q", fnName: "g_244", arg: 6, srcBody: `pub export fn g_244(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r: D = Array.fold([0, 1], init: q, step: fn(a, i) => if i == 0 { q + q } else { q }) - q - q + q\n  if r == 0 { 1 } else { 0 }\n}` },
    { id: "m6/c97/chain-q-add-q-sub-T", fnName: "g_245", arg: 6, srcBody: `pub export fn g_245(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r: D = q + q - Array.fold([0, 1], init: q, step: fn(a, i) => if i == 0 { q + q } else { q })\n  if r == 0 { 1 } else { 0 }\n}` },
    { id: "m6/c97/unary-neg-dir", fnName: "g_246", arg: 6, srcBody: `pub export fn g_246(n: Int) -> Int = {\n  let qn = DN.from_int(n)\n  let r: DN = -(Array.fold([1], init: qn + qn, step: fn(a, i) => a))\n  if r == DN.from_int(-12) { 1 } else { 0 }\n}` },
    { id: "m6/c97/unary-neg-pipe", fnName: "g_247", arg: 6, srcBody: `pub export fn g_247(n: Int) -> Int = {\n  let qn = DN.from_int(n)\n  let r: DN = -([1] |> Array.fold(init: qn, step: fn(a, i) => a + a))\n  if r == DN.from_int(-12) { 1 } else { 0 }\n}` },
    { id: "m6/c97/q-eq-paren-id-F", fnName: "g_248", arg: 6, srcBody: `pub export fn g_248(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q == (id)([0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })) { 1 } else { 0 }\n}` },
    { id: "m6/c97/contains-q-paren-id-F", fnName: "g_249", arg: 6, srcBody: `pub export fn g_249(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([q], (id)([0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q }))) { 1 } else { 0 }\n}` },
    { id: "m6/c97/arr-q-eq-set-val-F", fnName: "g_250", arg: 6, srcBody: `pub export fn g_250(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if [q] == Array.set([q], 0, value: [0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })) { 1 } else { 0 }\n}` },
    { id: "m6/c97/arr-q-eq-push-val-F", fnName: "g_251", arg: 6, srcBody: `pub export fn g_251(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if [q] == Array.push([q], value: [0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })) { 1 } else { 0 }\n}` },
    { id: "m6/c97/arr-q-eq-concat-ys-F", fnName: "g_252", arg: 6, srcBody: `pub export fn g_252(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if [q] == Array.concat([q], ys: [[0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })]) { 1 } else { 0 }\n}` },
    { id: "m6/c97/ret-map-d-eq", fnName: "g_253", arg: 6, srcBody: `pub export fn g_253(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.map([q], fn(z: D) -> D => z + z) == [q] { 1 } else { 0 }\n}` },
    { id: "m6/c97/ret-fold-d-dir", fnName: "g_254", arg: 6, srcBody: `pub export fn g_254(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = Array.fold([1], init: q - q, step: fn(a, i) -> D => q + q)\n  if r == q { 1 } else { 0 }\n}` },
    { id: "m6/c97/ret-fold-d-pipe", fnName: "g_255", arg: 6, srcBody: `pub export fn g_255(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = [1] |> Array.fold(init: q - q, step: fn(a, i) -> D => q + q)\n  if r == q { 1 } else { 0 }\n}` },
    { id: "m6/c97/ret-fold-pos-dir", fnName: "g_256", arg: 6, srcBody: `pub export fn g_256(n: Int) -> Int = {\n  let _r = Array.fold([1], init: n - 8, step: fn(z: Int, _w) -> Pos => z)\n  1\n}` },
    { id: "m6/c97/ret-fold-pos-pipe", fnName: "g_257", arg: 6, srcBody: `pub export fn g_257(n: Int) -> Int = {\n  let _r = [1] |> Array.fold(init: n - 8, step: fn(z: Int, _w) -> Pos => z)\n  1\n}` },
    { id: "m6/c97/blk-fold-empty-dir", fnName: "g_258", arg: 6, nativeExpectTrap: "DomainBoundViolation", srcBody: `pub export fn g_258(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let es: Array(Int) = []\n  let _r = Array.fold(es, init: q + q, step: { fn(a: D, i: Int) => a })\n  1\n}` },
    { id: "m6/c97/blk-fold-empty-pipe", fnName: "g_259", arg: 6, nativeExpectTrap: "DomainBoundViolation", srcBody: `pub export fn g_259(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let es: Array(Int) = []\n  let _r = es |> Array.fold(init: q + q, step: { fn(a: D, i: Int) => a })\n  1\n}` },
    { id: "m6/c97/blk-fold-nonempty-dir", fnName: "g_260", arg: 6, nativeExpectTrap: "DomainBoundViolation", srcBody: `pub export fn g_260(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _r = Array.fold([1], init: q - q, step: { fn(a: D, i: Int) => q + q })\n  1\n}` },
    { id: "m6/c97/blk-fold-nonempty-pipe", fnName: "g_261", arg: 6, nativeExpectTrap: "DomainBoundViolation", srcBody: `pub export fn g_261(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _r = [1] |> Array.fold(init: q - q, step: { fn(a: D, i: Int) => q + q })\n  1\n}` },
    { id: "m6/c97/blk-fold-inv-dir", fnName: "g_262", arg: 6, nativeExpectTrap: "DomainBoundViolation", srcBody: `pub export fn g_262(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _r = Array.fold([1], init: q - q, invariant (i, a) => a >= 0 && a <= 10, step: { fn(a: D, i: Int) => q + q })\n  1\n}` },
    { id: "m6/c97/blk-fold-inv-pipe", fnName: "g_263", arg: 6, nativeExpectTrap: "DomainBoundViolation", srcBody: `pub export fn g_263(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _r = [1] |> Array.fold(init: q - q, invariant (i, a) => a >= 0 && a <= 10, step: { fn(a: D, i: Int) => q + q })\n  1\n}` },
    { id: "m6/c97/apply-dir-ann-add", fnName: "g_264", arg: 6, srcBody: `pub export fn g_264(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q == apply_c96(x: q, f: fn(x: D) => x + q) { 1 } else { 0 }\n}` },
    { id: "m6/c97/apply-pipe-ann-add", fnName: "g_265", arg: 6, srcBody: `pub export fn g_265(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q == (q |> apply_c96(f: fn(x: D) => x + q)) { 1 } else { 0 }\n}` },
    { id: "m6/c97/apply-dir-unann-add", fnName: "g_266", arg: 6, srcBody: `pub export fn g_266(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q == apply_c96(x: q, f: fn(x) => x + q) { 1 } else { 0 }\n}` },
    { id: "m6/c97/apply-pipe-unann-add", fnName: "g_267", arg: 6, srcBody: `pub export fn g_267(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q == (q |> apply_c96(f: fn(x) => x + q)) { 1 } else { 0 }\n}` },
    { id: "m6/c97/apply-pipe-ann-id", fnName: "g_268", arg: 6, srcBody: `pub export fn g_268(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q == (q |> apply_c96(f: fn(x: D) => x)) { 1 } else { 0 }\n}` },
  ];
  let nextG = 269;
  const fDir = `Array.fold([0, 1], init: q, step: fn(a, i) => if i == 0 { q + q } else { q })`;
  const fPipe = `[0, 1] |> Array.fold(init: q, step: fn(a, i) => if i == 0 { q + q } else { q })`;
  const cmpOps: Array<[string, string]> = [["eq", "=="], ["neq", "!="], ["lt", "<"], ["le", "<="], ["gt", ">"], ["ge", ">="]];
  for (const [on, op] of cmpOps) {
    for (const [sn, fe] of [["dir", fDir], ["pipe", fPipe]] as const) {
      fns.push({ id: `m6/c97/cmp-${on}-${sn}-rhs`, fnName: `g_${nextG++}`, arg: 6, srcBody: `pub export fn g_${nextG - 1}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if q ${op} (${fe}) { 1 } else { 0 }\n}` });
      fns.push({ id: `m6/c97/cmp-${on}-${sn}-lhs`, fnName: `g_${nextG++}`, arg: 6, srcBody: `pub export fn g_${nextG - 1}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (${fe}) ${op} q { 1 } else { 0 }\n}` });
    }
  }
  const shapes: Array<{ name: string; arr: string; ty: string; pred: string; iexpr: string }> = [
    { name: "d", arr: `[q + q]`, ty: `D`, pred: `z > D.max`, iexpr: `if z > D.max { 99 } else { 1 }` },
    { name: "tup", arr: `[(q, q + q)]`, ty: `(D, D)`, pred: `z.1 > D.max`, iexpr: `if z.1 > D.max { 99 } else { 1 }` },
    { name: "arr", arr: `[[q + q]]`, ty: `Array(D)`, pred: `Array.get(z, 0) > D.max`, iexpr: `if Array.get(z, 0) > D.max { 99 } else { 1 }` },
    { name: "rec", arr: `[{ x: q + q }]`, ty: `{ x: D }`, pred: `z.x > D.max`, iexpr: `if z.x > D.max { 99 } else { 1 }` },
    { name: "struct", arr: `[SD97 { v: q + q }]`, ty: `SD97`, pred: `z.v > D.max`, iexpr: `if z.v > D.max { 99 } else { 1 }` },
    { name: "adt", arr: `[Wrap97(q + q)]`, ty: `Box97`, pred: `match z { Wrap97(v) => v > D.max, Empty97 => false, }`, iexpr: `match z { Wrap97(v) => if v > D.max { 99 } else { 1 }, Empty97 => 0, }` },
  ];
  for (const s of shapes) {
    const fnNameBase = (id: string, body: string, nativeTrap?: string) => {
      const fnName = `g_${nextG++}`;
      const entry: MatrixFn = { id, fnName, arg: 6, srcBody: `pub export fn ${fnName}(n: Int) -> Int = {\n  let q = D.from_int(n)\n  ${body}\n}` };
      if (nativeTrap) entry.nativeExpectTrap = nativeTrap;
      fns.push(entry);
    };
    const isScalar = s.name === "d";
    fnNameBase(`m6/c97/hof-fold-${s.name}-dir`, `Array.fold(${s.arr}, init: 0, step: fn(a, z: ${s.ty}) => a + (${s.iexpr}))`, isScalar ? "DomainBoundViolation" : undefined);
    fnNameBase(`m6/c97/hof-fold-${s.name}-pipe`, `${s.arr} |> Array.fold(init: 0, step: fn(a, z: ${s.ty}) => a + (${s.iexpr}))`, isScalar ? "DomainBoundViolation" : undefined);
    fnNameBase(`m6/c97/hof-map-${s.name}-dir`, `Array.get(Array.map(${s.arr}, fn(z: ${s.ty}) => ${s.iexpr}), 0)`, isScalar ? "DomainBoundViolation" : undefined);
    fnNameBase(`m6/c97/hof-map-${s.name}-pipe`, `Array.get(${s.arr} |> Array.map(fn(z: ${s.ty}) => ${s.iexpr}), 0)`, isScalar ? "DomainBoundViolation" : undefined);
    fnNameBase(`m6/c97/hof-all-${s.name}-dir`, `if Array.all(${s.arr}, fn(z: ${s.ty}) => ${s.pred}) { 1 } else { 0 }`, isScalar ? "DomainBoundViolation" : undefined);
    fnNameBase(`m6/c97/hof-all-${s.name}-pipe`, `if (${s.arr} |> Array.all(fn(z: ${s.ty}) => ${s.pred})) { 1 } else { 0 }`, isScalar ? "DomainBoundViolation" : undefined);
    fnNameBase(`m6/c97/hof-countby-${s.name}-dir`, `Array.count_by(${s.arr}, fn(z: ${s.ty}) => ${s.pred})`, isScalar ? "DomainBoundViolation" : undefined);
    fnNameBase(`m6/c97/hof-countby-${s.name}-pipe`, `${s.arr} |> Array.count_by(fn(z: ${s.ty}) => ${s.pred})`, isScalar ? "DomainBoundViolation" : undefined);
    fnNameBase(`m6/c97/hof-trymap-${s.name}-dir`, `Array.get(Array.try_map(${s.arr}, fn(z: ${s.ty}) => ${s.iexpr}), 0)`, "DomainBoundViolation");
    fnNameBase(`m6/c97/hof-trymap-${s.name}-pipe`, `Array.get(${s.arr} |> Array.try_map(fn(z: ${s.ty}) => ${s.iexpr}), 0)`, "DomainBoundViolation");
  }
  // Commit 98: Opus B1, Neon C97-B1..B3, Astra C97 regression.
  const pushC98 = (id: string, body: string, opts?: { trap?: string; int?: number; rawFn?: boolean }) => {
    const fnName = `g_${nextG++}`;
    const srcBody = opts?.rawFn ? body.replaceAll("FN", fnName) : `pub export fn ${fnName}(n: Int) -> Int = {\n  ${body}\n}`;
    const entry: MatrixFn = { id, fnName, arg: 6, srcBody };
    if (opts?.trap) entry.nativeExpectTrap = opts.trap;
    if (opts?.int !== undefined) entry.nativeExpectInt = opts.int;
    fns.push(entry);
  };
  // 1. Opus B1: differing accumulator vs explicit return annotation in Array.fold.
  for (const [sn, mk] of [["dir", (inv: string, st: string) => `Array.fold([1], init: mk_small98(k: D.from_int(3)),${inv} step: ${st})`], ["pipe", (inv: string, st: string) => `[1] |> Array.fold(init: mk_small98(k: D.from_int(3)),${inv} step: ${st})`]] as const) {
    pushC98(`m6/c98/b1-smalld-let-${sn}`, `let q = D.from_int(n)\n  let z = ${mk("", "fn(a, _i) -> D => q")}\n  let d: D = z\n  if d > 5 { 99 } else { 1 }`);
    pushC98(`m6/c98/b1-smalld-expr-${sn}`, `let q = D.from_int(n)\n  if id_d98(x: ${mk("", "fn(a, _i) -> D => q")}) > 5 { 99 } else { 1 }`);
    pushC98(`m6/c98/b1-smalld-inv-${sn}`, `let q = D.from_int(n)\n  if id_d98(x: ${mk(" invariant (i, a) => i >= 0,", "fn(a: SmallD98, _i) -> D => q")}) > 5 { 99 } else { 1 }`, { trap: "InvariantViolation" });
    pushC98(`m6/c98/b1-smalld-unann-inv-${sn}`, `let q = D.from_int(n)\n  let z = ${mk(" invariant (i, a) => i >= 0,", "fn(a, _i) -> D => q")}\n  let d: D = z\n  if d > 5 { 99 } else { 1 }`);
  }
  for (const [sn, fe] of [["dir", `Array.fold([1], init: mk_even98(k: D.from_int(2)), step: fn(a, _i) -> D => D.from_int(5))`], ["pipe", `[1] |> Array.fold(init: mk_even98(k: D.from_int(2)), step: fn(a, _i) -> D => D.from_int(5))`]] as const) {
    pushC98(`m6/c98/b1-even-pos-${sn}`, `let _z: Even98 = ${fe}\n  1`);
  }
  // 2. Neon C97-B1: block-tail fold lambdas with `?`/`fail` and `1/(n-n)`.
  for (const [sn, mk] of [["dir", (arr: string, inv: string, st: string) => `Array.fold(${arr}, init: q + q,${inv} step: ${st})`], ["pipe", (arr: string, inv: string, st: string) => `${arr} |> Array.fold(init: q + q,${inv} step: ${st})`]] as const) {
    pushC98(`m6/c98/b1-boom-nonempty-${sn}`, `let q = D.from_int(n)\n  try { let _r = ${mk("[1]", "", "{ let _ = boom_c96()?\n    fn(a: D, i: Int) => a }")}\n    1 } catch { Boom => 99, }`);
    pushC98(`m6/c98/b1-boom-empty-${sn}`, `let q = D.from_int(n)\n  let es: Array(Int) = []\n  try { let _r = ${mk("es", "", "{ let _ = boom_c96()?\n    fn(a: D, i: Int) => a }")}\n    1 } catch { Boom => 99, }`);
    pushC98(`m6/c98/b1-boom-inv-${sn}`, `let q = D.from_int(n)\n  try { let _r = ${mk("[1]", " invariant (i, a) => i >= 0,", "{ let _ = boom_c96()?\n    fn(a: D, i: Int) => a }")}\n    1 } catch { Boom => 99, }`);
    pushC98(`m6/c98/b1-boom-expr-${sn}`, `let q = D.from_int(n)\n  try { if (${mk("[1]", "", "{ let _ = boom_c96()?\n    fn(a: D, i: Int) => a }")}) == q { 1 } else { 2 } } catch { Boom => 99, }`);
    pushC98(`m6/c98/b1-div0-nonempty-${sn}`, `let q = D.from_int(n)\n  let _r = ${mk("[1]", "", "{ let _ = 1 / (n - n)\n    fn(a: D, i: Int) => a }")}\n  1`);
    pushC98(`m6/c98/b1-div0-empty-${sn}`, `let q = D.from_int(n)\n  let es: Array(Int) = []\n  let _r = ${mk("es", "", "{ let _ = 1 / (n - n)\n    fn(a: D, i: Int) => a }")}\n  1`);
    pushC98(`m6/c98/b1-div0-inv-${sn}`, `let q = D.from_int(n)\n  let _r = ${mk("[1]", " invariant (i, a) => i >= 0,", "{ let _ = 1 / (n - n)\n    fn(a: D, i: Int) => a }")}\n  1`);
    pushC98(`m6/c98/b1-div0-expr-${sn}`, `let q = D.from_int(n)\n  if (${mk("[1]", "", "{ let _ = 1 / (n - n)\n    fn(a: D, i: Int) => a }")}) == q { 1 } else { 2 }`);
  }
  // 3. Neon C97-B2: callback explicit param annotations (reject & accept parity).
  pushC98(`m6/c98/b2-rej-pos-map`, `Array.get(Array.map([n], fn(z: Pos) => z + 1), 0)`);
  pushC98(`m6/c98/b2-rej-pos-fold-acc`, `Array.fold([1], init: n, step: fn(a: Pos, i) => a + 1)`);
  pushC98(`m6/c98/b2-rej-pos-fold-el`, `Array.fold([n], init: 0, step: fn(a, z: Pos) => a + z)`);
  pushC98(`m6/c98/b2-acc-pos-as-int-map`, `let p: Pos = n\n  Array.get(Array.map([p], fn(z: Int) => z + 1), 0)`);
  pushC98(`m6/c98/b2-acc-d-closure-map`, `let q = D.from_int(n)\n  let fs = Array.map([q - q], fn(z: D) => fn() => z)\n  let f: fn() -> D = Array.get(fs, 0)\n  if f() == 0 { 1 } else { 0 }`, { int: 1 });
  // 4. Neon C97-B3: `ensures match` on `Outcome(Text, E)` param.
  pushC98(`m6/c98/b3-rej-ensures-outcome-arith`, `pub export fn FN(o: Outcome(Text, E)) -> Int\n  ensures match o { Ok(s) => s + 1 == 2, Fail(_) => false, }\n  = 1`, { rawFn: true });
  pushC98(`m6/c98/b3-acc-ensures-outcome-eq`, `let s: Text = "hi"\n  chk_o98_ok(o: Ok(s))`);
  // 5. Astra C97 regression: reject parity on `(id)(12)` vs `D`.
  pushC98(`m6/c98/astra-rej-lt-paren-id`, `if D.from_int(n) < (id)(12) { 1 } else { 0 }`);
  pushC98(`m6/c98/astra-rej-paren-id-lt`, `if (id)(12) < D.from_int(n) { 1 } else { 0 }`);
  pushC98(`m6/c98/astra-rej-eq-paren-id`, `if D.from_int(n) == (id)(12) { 1 } else { 0 }`);
  // Commit 99: Opus B1/Astra P0.1 (StaticText), Astra P0.2/Neon C98-B2 (nested let), Astra P0.3 (inline fold closures), Opus B2/Astra P0.4 (wider cb anns), Neon C98-B1 (compound init CBV order).
  // 2. Astra P0.2 / Neon C98-B2: nested refutable `let` patterns (reject parity).
  pushC98(`m6/c99/let-rej-rec-ok`, `let o: Outcome(Int, E) = Ok(n)\n  let { x: Ok(v) } = { x: o }\n  v`);
  pushC98(`m6/c99/let-rej-struct-ok`, `let o: Outcome(Int, E) = Ok(n)\n  let Box99 { a: Ok(v) } = Box99 { a: o }\n  v`);
  pushC98(`m6/c99/let-rej-rec-opt`, `let opt: Opt99(Int) = Some99(n)\n  let { a: Some99(x) } = { a: opt }\n  x`);
  pushC98(`m6/c99/let-rej-rec-int`, `let { a: 1 } = { a: n }\n  1`);
  pushC98(`m6/c99/let-rej-rec-or`, `let { a: 1 | 2 } = { a: n }\n  1`);
  // 3. Astra P0.3: inline JS fold closures capturing immutable accumulator snapshot.
  pushC98(`m6/c99/p03-tup-dir`, `let r = Array.fold([1], init: (n, fn() => n), step: fn(a, i) => (a.0 + i, fn() => a.0))\n  r.1()`);
  pushC98(`m6/c99/p03-tup-pipe`, `let r = [1] |> Array.fold(init: (n, fn() => n), step: fn(a, i) => (a.0 + i, fn() => a.0))\n  r.1()`);
  pushC98(`m6/c99/p03-fn-dir`, `let r = Array.fold([1, 2], init: fn() => n, step: fn(a, i) => fn() => a() + i)\n  r()`);
  pushC98(`m6/c99/p03-fn-pipe`, `let r = [1, 2] |> Array.fold(init: fn() => n, step: fn(a, i) => fn() => a() + i)\n  r()`);
  pushC98(`m6/c99/p03-rec-dir`, `let r = Array.fold([1], init: { v: n, f: fn() => n }, step: fn(a, i) => { v: a.v + i, f: fn() => a.v })\n  r.f()`);
  pushC98(`m6/c99/p03-rec-pipe`, `let r = [1] |> Array.fold(init: { v: n, f: fn() => n }, step: fn(a, i) => { v: a.v + i, f: fn() => a.v })\n  r.f()`);
  pushC98(`m6/c99/p03-nested-inv-dir`, `let r = Array.fold([1, 2], init: (n, fn() => fn() => n), invariant (i, a) => i >= 0, step: fn(a, i) => (a.0 + i, fn() => fn() => a.0))\n  let g = r.1()\n  g()`);
  pushC98(`m6/c99/p03-nested-inv-pipe`, `let r = [1, 2] |> Array.fold(init: (n, fn() => fn() => n), invariant (i, a) => i >= 0, step: fn(a, i) => (a.0 + i, fn() => fn() => a.0))\n  let g = r.1()\n  g()`);
  // 4. Opus B2 / Astra P0.4: wider callback annotations & differing opaque/domain annotations (direct & piped, with & without invariant).
  for (const [sn, mk] of [["dir", (arr: string, init: string, inv: string, st: string) => `Array.fold(${arr}, init: ${init},${inv} step: ${st})`], ["pipe", (arr: string, init: string, inv: string, st: string) => `${arr} |> Array.fold(init: ${init},${inv} step: ${st})`]] as const) {
    for (const [ivn, iv] of [["noinv", ""], ["inv", " invariant (i, a) => i >= 0,"]] as const) {
      pushC98(`m6/c99/b2-small-p0d-${sn}-${ivn}`, `let z: SmallD98 = ${mk("[0]", "D.from_int(n)", iv, "fn(a: D, i) => D.from_int(2)")}\n  let d: D = z\n  if d > 5 { 99 } else { 1 }`, { trap: "InvariantViolation" });
      pushC98(`m6/c99/b2-small-retd-${sn}-${ivn}`, `let q = D.from_int(n)\n  let z = ${mk("[1]", "mk_small98(k: D.from_int(3))", iv, "fn(a: D, _i) -> D => q")}\n  let d: D = z\n  if d > 5 { 99 } else { 1 }`, { trap: "InvariantViolation" });
      pushC98(`m6/c99/b2-pos-p0int-${sn}-${ivn}`, `let z = ${mk("[1]", "mk_p(n: 2)", iv, "fn(a: Int, _i) => a - 5")}\n  let _p: Pos = z\n  1`, { trap: "InvariantViolation" });
      pushC98(`m6/c99/b2-pos-retint-${sn}-${ivn}`, `let z: Pos = ${mk("[0, 1]", "n", iv, "fn(a: Int, i) -> Int => if i == 0 { 0 } else { n }")}\n  1`, { trap: "InvariantViolation" });
      pushC98(`m6/c99/b2-even-small-${sn}-${ivn}`, `let q = D.from_int(n)\n  let z = ${mk("[1]", "D.from_int(2)", iv, "fn(a: Even98, _i) -> SmallD98 => q")}\n  let d: D = z\n  if d > 5 { 99 } else { 1 }`, { trap: "InvariantViolation" });
    }
  }
  // 5. Neon C98-B1: compound `init` CBV eval order in block-tail `Array.fold`.
  for (const [sn, mk] of [["dir", (init: string, inv: string, st: string) => `Array.fold([1], init: ${init},${inv} step: ${st})`], ["pipe", (init: string, inv: string, st: string) => `[1] |> Array.fold(init: ${init},${inv} step: ${st})`]] as const) {
    for (const [ivn, iv] of [["noinv", ""], ["inv", " invariant (i, a) => i >= 0,"]] as const) {
      pushC98(`m6/c99/c98b1-tup-boom-${sn}-${ivn}`, `let q = D.from_int(n)\n  try { let _r = ${mk("(q + q, q + q)", iv, "{ let _ = boom_c96()?\n    fn(a: (D, D), i: Int) => a }")}\n    1 } catch { Boom => 99, }`, { int: 99 });
      pushC98(`m6/c99/c98b1-tup-div0-${sn}-${ivn}`, `let q = D.from_int(n)\n  let _r = ${mk("(q + q, q + q)", iv, "{ let _ = 1 / (n - n)\n    fn(a: (D, D), i: Int) => a }")}\n  1`, { trap: "DivByZero" });
      pushC98(`m6/c99/c98b1-rec-boom-${sn}-${ivn}`, `let q = D.from_int(n)\n  try { let _r = ${mk("{ x: q + q, y: q + q }", iv, "{ let _ = boom_c96()?\n    fn(a: { x: D, y: D }, i: Int) => a }")}\n    1 } catch { Boom => 99, }`, { int: 99 });
      pushC98(`m6/c99/c98b1-rec-div0-${sn}-${ivn}`, `let q = D.from_int(n)\n  let _r = ${mk("{ x: q + q, y: q + q }", iv, "{ let _ = 1 / (n - n)\n    fn(a: { x: D, y: D }, i: Int) => a }")}\n  1`, { trap: "DivByZero" });
    }
  }
  const staticTextMod: MatrixModule = {
    modName: "DM6_C98_ST",
    header: [`realm shared`, `import Core.Array`, `fn sql_c98(q: StaticText) -> Int = 1`, `fn sql_len100(q: StaticText) -> Int = 8`, `fn step_st99(a: StaticText, s: Text) -> Text = s`, `fn g_text100(a: Text, v: Text) -> Text = a ++ v`, `fn g_st101(a: Text, v: Text) -> StaticText = "x"`].join("\n"),
    fns: [
      {
        id: "m6/c98/b2-rej-statictext-map",
        fnName: "g_st",
        arg: 6,
        nativeExpectReject: true,
        srcBody: `pub export fn g_st(n: Int) -> Int = Array.get(Array.map(["hello"], fn(s: Text) => sql_c98(q: s)), 0)`,
      },
      // 1. Opus B1 / Astra P0.1: `StaticText` fold widening safety.
      {
        id: "m6/c99/st-rej-unann-sink",
        fnName: "g_st1",
        arg: 6,
        nativeExpectReject: true,
        srcBody: `pub export fn g_st1(n: Int) -> Int = { let u: Text = "u"\n  let _r = Array.fold([u, u], init: "SELECT 1", step: fn(a, s) => if sql_c98(q: a) == 666 { "X" } else { s })\n  1 }`,
      },
      {
        id: "m6/c99/st-rej-ann-dir",
        fnName: "g_st2",
        arg: 6,
        nativeExpectReject: true,
        srcBody: `pub export fn g_st2(n: Int) -> Int = { let s: Text = "u"\n  let _r = Array.fold([0, 1], init: "a", step: fn(a: StaticText, i) => if i == 0 { s } else { let _ = sql_c98(q: a)\n    "b" })\n  1 }`,
      },
      {
        id: "m6/c99/st-rej-ann-pipe",
        fnName: "g_st3",
        arg: 6,
        nativeExpectReject: true,
        srcBody: `pub export fn g_st3(n: Int) -> Int = { let s: Text = "u"\n  let _r = [0, 1] |> Array.fold(init: "a", step: fn(a: StaticText, i) => if i == 0 { s } else { let _ = sql_c98(q: a)\n    "b" })\n  1 }`,
      },
      {
        id: "m6/c99/st-rej-ret-text-sink",
        fnName: "g_st4",
        arg: 6,
        nativeExpectReject: true,
        srcBody: `pub export fn g_st4(n: Int) -> Int = { let u: Text = "u"\n  let _r = Array.fold([u, u], init: "SELECT 1", step: fn(a, s) -> Text => if sql_c98(q: a) == 666 { "X" } else { s })\n  1 }`,
      },
      {
        id: "m6/c99/st-rej-named-dir",
        fnName: "g_st5",
        arg: 6,
        nativeExpectReject: true,
        srcBody: `pub export fn g_st5(n: Int) -> Int = { let u: Text = "u"\n  let _r = Array.fold([u], init: "a", step: step_st99)\n  1 }`,
      },
      {
        id: "m6/c99/st-rej-named-pipe",
        fnName: "g_st6",
        arg: 6,
        nativeExpectReject: true,
        srcBody: `pub export fn g_st6(n: Int) -> Int = { let u: Text = "u"\n  let _r = [u] |> Array.fold(init: "a", step: step_st99)\n  1 }`,
      },
      {
        id: "m6/c99/st-acc-text-concat",
        fnName: "g_st7",
        arg: 6,
        nativeExpectInt: 1,
        srcBody: `pub export fn g_st7(n: Int) -> Int = { let u: Text = "x"\n  if Array.fold([u], init: "a", step: fn(a: Text, s) => a ++ s) == "ax" { 1 } else { 0 } }`,
      },
      // Commit 100: StaticText fold invariant + named Text step.
      {
        id: "m6/c100/st-rej-inv-dir",
        fnName: "g_st8",
        arg: 6,
        nativeExpectReject: true,
        srcBody: `pub export fn g_st8(n: Int) -> Int = { let u: Text = "u"\n  let _r = Array.fold([u], init: "SELECT 1", invariant (i, acc) => sql_len100(q: acc) == 8, step: fn(a: Text, s) => s)\n  1 }`,
      },
      {
        id: "m6/c100/st-rej-inv-pipe",
        fnName: "g_st9",
        arg: 6,
        nativeExpectReject: true,
        srcBody: `pub export fn g_st9(n: Int) -> Int = { let u: Text = "u"\n  let _r = [u] |> Array.fold(init: "SELECT 1", invariant (i, acc) => sql_len100(q: acc) == 8, step: fn(a: Text, s) => s)\n  1 }`,
      },
      {
        id: "m6/c100/st-acc-named-dir",
        fnName: "g_st10",
        arg: 6,
        nativeExpectInt: 1,
        srcBody: `pub export fn g_st10(n: Int) -> Int = { let s: Text = "x"\n  if Array.fold([s], init: "a", step: g_text100) == "ax" { 1 } else { 0 } }`,
      },
      {
        id: "m6/c100/st-acc-named-pipe",
        fnName: "g_st11",
        arg: 6,
        nativeExpectInt: 1,
        srcBody: `pub export fn g_st11(n: Int) -> Int = { let s: Text = "x"\n  if ([s] |> Array.fold(init: "a", step: g_text100)) == "ax" { 1 } else { 0 } }`,
      },
      // Commit 101: named -> StaticText fold step + block-tail Text fold step.
      {
        id: "m6/c101/st-acc-ret-st-dir",
        fnName: "g_st12",
        arg: 6,
        nativeExpectInt: 1,
        srcBody: `pub export fn g_st12(n: Int) -> Int = { let s: Text = "u"\n  let r: StaticText = Array.fold([s], init: "a", step: g_st101)\n  if sql_c98(q: r) == 1 { 1 } else { 0 } }`,
      },
      {
        id: "m6/c101/st-acc-ret-st-pipe",
        fnName: "g_st13",
        arg: 6,
        nativeExpectInt: 1,
        srcBody: `pub export fn g_st13(n: Int) -> Int = { let s: Text = "u"\n  let r: StaticText = [s] |> Array.fold(init: "a", step: g_st101)\n  if sql_c98(q: r) == 1 { 1 } else { 0 } }`,
      },
      {
        id: "m6/c101/st-acc-blk-tail-dir",
        fnName: "g_st14",
        arg: 6,
        nativeExpectInt: 1,
        srcBody: `pub export fn g_st14(n: Int) -> Int = { let s: Text = "x"\n  if Array.fold([s], init: "a", step: { fn(a: Text, v) => a ++ v }) == "ax" { 1 } else { 0 } }`,
      },
      {
        id: "m6/c101/st-acc-blk-tail-pipe",
        fnName: "g_st15",
        arg: 6,
        nativeExpectInt: 1,
        srcBody: `pub export fn g_st15(n: Int) -> Int = { let s: Text = "x"\n  if ([s] |> Array.fold(init: "a", step: { fn(a: Text, v) => a ++ v })) == "ax" { 1 } else { 0 } }`,
      },
    ],
  };
  // Commit 100 (non-StaticText): fast_add_rhs Opaque guard, double-discard invariant, CovPat.Record, generic struct pats, Outcome Or/variants.
  pushC98(`m6/c100/even-int-dir`, `let e: Even100 = Array.fold([1, 2], init: 0, step: fn(a: Int, _i) => a + 1)\n  let _x: Even100 = e\n  n`);
  pushC98(`m6/c100/even-int-pipe`, `let e: Even100 = [1, 2] |> Array.fold(init: 0, step: fn(a: Int, _i) => a + 1)\n  let _x: Even100 = e\n  n`);
  pushC98(`m6/c100/even-int-tail`, `let _e = mk_even100_tail()\n  n`);
  pushC98(`m6/c100/even-dec-dir`, `let _e: EvenDec100 = Array.fold([1, 2], init: 0.00d, step: fn(a: Decimal53(2), _i) => a + 0.01d)\n  n`);
  pushC98(`m6/c100/even-dec-pipe`, `let _e: EvenDec100 = [1, 2] |> Array.fold(init: 0.00d, step: fn(a: Decimal53(2), _i) => a + 0.01d)\n  n`);
  pushC98(`m6/c100/even-dec-tail`, `let _e = mk_evendec100_tail()\n  n`);
  pushC98(`m6/c100/discard-inv-dir`, `Array.fold([1, 2], init: n, invariant (_, _) => true, step: fn(acc, i) => acc + i)`);
  pushC98(`m6/c100/discard-inv-pipe`, `[1, 2] |> Array.fold(init: n, invariant (_, _) => true, step: fn(acc, i) => acc + i)`);
  pushC98(`m6/c100/discard-inv-expr`, `(Array.fold([1, 2], init: n, invariant (_, _) => true, step: fn(acc, i) => acc + i)) + 1`);
  pushC98(`m6/c100/discard-inv-nested`, `let c = Array.fold([1], init: n, invariant (_, _) => true, step: fn(acc, i) => Array.fold([i], init: acc, invariant (_, _) => true, step: fn(x, y) => x + y))\n  let f: fn(Int, Int) -> Int = fn(_, _) => c\n  f(1, 2)`);
  pushC98(`m6/c100/cov-rej-some-rec`, `let opt: Opt99({ x: Int }) = Some99({ x: n })\n  match opt { Some99({ x: 1 }) => 1, None99 => 2, }`);
  pushC98(`m6/c100/cov-rej-tup-rec`, `match ({ x: n }, 1) { ({ x: 1 }, _) => 1, }`);
  pushC98(`m6/c100/cov-rej-tup-rec-bool`, `match ({ x: n }, n > 1) { ({ x: 1 }, true) => 1, ({ x: 2 }, false) => 2, }`);
  pushC98(`m6/c100/cov-rej-nested-rec`, `match (1, { a: { b: n } }) { (_, { a: { b: 1 } }) => 1, }`);
  pushC98(`m6/c100/cov-acc-some-rec`, `let opt: Opt99({ x: Int }) = Some99({ x: n })\n  match opt { Some99({ x: 1 }) => 1, Some99({ x: v }) => v, None99 => 2, }`);
  pushC98(`m6/c100/cov-acc-top-rec`, `match { x: n } { { x: 1 } => 1, _ => 7, }`);
  pushC98(`m6/c100/genstruct-rej-rest`, `let b: B100(E100) = B100 { val: E100.EA, k: n }\n  match b { B100 { k, .. } => k, }`);
  pushC98(`m6/c100/genstruct-rej-wild`, `let b: B100(E100) = B100 { val: E100.EA, k: n }\n  match b { B100 { val: _, k } => k, }`);
  pushC98(`m6/c100/genstruct-acc-let`, `let Box99 { a } = Box99 { a: n }\n  a + 1`);
  pushC98(`m6/c100/genstruct-acc-match-err`, `let b: B100(E100) = B100 { val: E100.EA, k: n }\n  match b { B100 { val: E100.EA, .. } => 1, B100 { val: E100.EB, .. } => 2, }`);
  pushC98(`m6/c100/outcome-acc-or`, `let o: Outcome(Int, E100) = Ok(n)\n  chk_or100(o: o)`);
  pushC98(`m6/c100/outcome-acc-ens-var`, `try { chk_ens_var100(n: n)? } catch { EA => 1, EB => 2, }`);
  pushC98(`m6/c100/outcome-acc-exec-match`, `let o: Outcome(Int, E100) = Ok(n)\n  match o { Ok(v) => v, Fail(E100.EA) => 1, Fail(E100.EB) => 2, }`);
  pushC98(`m6/c100/outcome-rej-missing-eb`, `let o: Outcome(Int, E100) = Ok(n)\n  match o { Ok(v) => v, Fail(E100.EA) => 1, }`);
  // Commit 101: per-instantiation generic struct/ADT, Record real types & .., DecLit scale & contract-mode DecLit, ErrorSet payloads, fold inv traps.
  pushC98(`m6/c101/gen-box-box-int-bool`, `let x: (Box99(Box99(Int)), Bool) = (Box99 { a: Box99 { a: n } }, true)\n  match x { (Box99 { a: Box99 { a: v } }, true) => v, _ => 0, }`);
  pushC98(`m6/c101/gen-box-box-color`, `let b: Box99(Box99(Color101)) = Box99 { a: Box99 { a: Color101.Red101 } }\n  match b { Box99 { a: Box99 { a: Color101.Red101 } } => 1, Box99 { a: Box99 { a: Color101.Blue101 } } => 2, }`);
  pushC98(`m6/c101/gen-box-int-color`, `let x: (Box99(Int), Box99(Color101)) = (Box99 { a: n }, Box99 { a: Color101.Blue101 })\n  match x { (Box99 { a: v }, Box99 { a: Color101.Red101 }) => v, (Box99 { a: v }, Box99 { a: Color101.Blue101 }) => v + 1, }`);
  pushC98(`m6/c101/gen-box-color-int`, `let x: (Box99(Color101), Box99(Int)) = (Box99 { a: Color101.Red101 }, Box99 { a: n })\n  match x { (Box99 { a: Color101.Red101 }, Box99 { a: v }) => v, (Box99 { a: Color101.Blue101 }, Box99 { a: v }) => v + 1, }`);
  pushC98(`m6/c101/gen-let-acc-wild`, `let Acc101 { c: _, k } = Acc101 { c: Color101.Red101, k: n }\n  k`);
  pushC98(`m6/c101/gen-rej-or-mismatch`, `let x: (Bool, Box99(Int), Box99(Text)) = (true, Box99 { a: n }, Box99 { a: "abc" })\n  match x { (true, Box99 { a: v }, _) | (false, _, Box99 { a: v }) => v, _ => 0, }`);
  pushC98(`m6/c101/gen-rej-closed-adt-single-arm`, `let b: Box99(Color101) = Box99 { a: Color101.Red101 }\n  match b { Box99 { a: x } => 1, }`);
  pushC98(`m6/c101/rec-rej-or-mismatch`, `let r: { b: Bool, x: Int, y: Text } = { b: true, x: n, y: "abc" }\n  match r { { b: true, x: v, .. } | { b: false, y: v, .. } => v, }`);
  pushC98(`m6/c101/rec-rej-dec-as-int`, `let p: Decimal53(2) = 0.05d\n  match { price: p } { { price: 5 } => 1, _ => 2, }`);
  pushC98(`m6/c101/rec-rej-int-as-dec`, `match { a: n } { { a: 0.02d } => 1, _ => 2, }`);
  pushC98(`m6/c101/rec-rej-closed-rest`, `let r = { c: Color101.Red101, k: n }\n  match r { { k: 1, .. } => 1, _ => 2, }`);
  pushC98(`m6/c101/rec-rej-unknown-or-alt2`, `match { x: n } { { x: 1 } | { nope: 2 } => 1, _ => 2, }`);
  pushC98(`m6/c101/rec-acc-tup-in-rec`, `match { p: (1, n) } { { p: (1, b) } => b, _ => 0, }`);
  pushC98(`m6/c101/rec-acc-disambig`, `match { a: Dis101A.Same101, b: Dis101B.Same101 } { { a: Same101, b: Same101 } => 1, }`);
  pushC98(`m6/c101/rec-acc-bigint`, `let b: BigInt = 100\n  match { b: b } { { b: 100 } => 1, _ => 2, }`);
  pushC98(`m6/c101/rec-acc-decbig`, `let d: DecimalBig(2) = 1.25d\n  match { d: d } { { d: 1.25d } => 1, _ => 2, }`);
  pushC98(`m6/c101/dec-rej-scale`, `let p: Decimal53(2) = 0.50d\n  match p { 0.5d => 1, _ => 0, }`);
  pushC98(`m6/c101/dec-ens-ok-dec53-trap`, `if ens_dec53_101(n: n) == 1.00d { 1 } else { 0 }`);
  pushC98(`m6/c101/errset-payload`, `try { es_fn101(n: n)? } catch { BadA(Color101.Red101) => 1, BadA(Color101.Blue101) => 2, BadB(Color101.Red101) => 3, BadB(Color101.Blue101) => 4, }`);
  pushC98(`m6/c101/inv-div0-dir`, `Array.fold([1, 2], init: n, invariant (i, _a) => 1 / (i - i) == 0, step: fn(a, i) => a + i)`);
  pushC98(`m6/c101/inv-oob-pipe`, `let xs = [10]\n  xs |> Array.fold(init: n, invariant (i, _a) => Array.get(xs, 99) == 0, step: fn(a, i) => a + i)`);
  // Commit 102: Or alt2+, R1/C101-NB1, width vs depth > 64, cross-column ctor, RoundingMode & nested Outcome, WrapInt32, 01, decimal bounds & -0.00d, struct unreach.
  pushC98(`m6/c102/or-rej-int-rec`, `match n { 1 | { a: { b: 2 } } => 10, _ => 0, }`);
  pushC98(`m6/c102/or-rej-tup-rec-rhs`, `match (true, n) { (true, v) | (false, { x: v }) => v, _ => 0, }`);
  pushC98(`m6/c102/or-rej-rec-closed-rest`, `match { b: true, c: Color101.Red101 } { { b: true, c: Color101.Red101 } | { b: false, .. } => 1, _ => 0, }`);
  pushC98(`m6/c102/or-rej-struct-closed-rest`, `let s = S102 { n: 1, c: Color101.Red101 }\n  match s { S102 { n: 1, c: Color101.Red101 } | S102 { n: 2, .. } => 10, _ => 0, }`);
  pushC98(`m6/c102/or-rej-rec-missing-field`, `match { n: 1, m: 2 } { { n: 1, m: 2 } | { n: 2 } => 10, _ => 0, }`);
  pushC98(`m6/c102/r1-adt-rec-rest`, `let t: W102 = W102.W({ c: Color101.Red101, x: n })\n  match t { W({ x, .. }) => x, }`);
  pushC98(`m6/c102/nb1-let-rec-wild`, `let r = { n: n, c: Color101.Red101 }\n  let { n: v, c: _ } = r\n  v`);
  pushC98(`m6/c102/nb1-let-struct-rest`, `let s = S102 { n: n, c: Color101.Red101 }\n  let S102 { n: v, .. } = s\n  v`);
  pushC98(`m6/c102/depth-row65`, `let r = Row65 { ${Array.from({ length: 65 }, (_, i) => `c${i}: 0`).join(", ")}, status: Color101.Blue101 }\n  match r { Row65 { status: Color101.Red101, .. } => 1, Row65 { status: Color101.Blue101, .. } => 2, }`);
  pushC98(`m6/c102/xcol-rej-ctor`, `match (Color101.Blue101, n) { (Blue101, Red101) => 3, (Red101, _) => 4, (Blue101, _) => 5, }`);
  pushC98(`m6/c102/rm-unq-match`, `let m: RoundingMode = Ceil\n  match m { HalfEven => 1, Floor => 2, Ceil => 3, Trunc => 4, }`);
  pushC98(`m6/c102/rm-core-match`, `let m: RoundingMode = Ceil\n  match m { Core.RoundingMode.HalfEven => 1, Core.RoundingMode.Floor => 2, Core.RoundingMode.Ceil => 3, Core.RoundingMode.Trunc => 4, }`, { int: 3 });
  pushC98(`m6/c102/rm-requires-trap`, `req_rm102(m: Ceil)`);
  pushC98(`m6/c102/rm-nested-tup`, `match (Floor, n) { (HalfEven, _) => 1, (Floor, v) => v, (Ceil, _) => 3, (Trunc, _) => 4, }`);
  pushC98(`m6/c102/outcome-nested-tup`, `let o: Outcome(Int, E100) = Ok(n)\n  match (o, 1) { (Ok(v), _) => v, (Fail(E100.EA) | Fail(E100.EB), _) => 0, }`);
  pushC98(`m6/c102/outcome-ens-qual-ok`, `ens_qual_ok102(n: n)`);
  pushC98(`m6/c102/outcome-exec-qual`, `let o: Outcome(Int, E100) = Ok(n)\n  match o { Outcome.Ok(x) => x, Core.Outcome.Fail(E100.EA) | Core.Outcome.Fail(E100.EB) => 0, }`);
  pushC98(`m6/c102/wrap32-exec`, `let x: WrapInt32 = -1\n  match x { 4294967295 => 1, _ => 2, }`);
  pushC98(`m6/c102/wrap32-requires-trap`, `let x: WrapInt32 = -1\n  req_w32_102(x: x)`);
  pushC98(`m6/c102/leading-zero-01`, `match 1 { 01 => 1, _ => 2, }`);
  pushC98(`m6/c102/dec-rej-dom-oob`, `let x: DecDom102 = 0.50d\n  match x { 2.00d => 1, _ => 2, }`);
  pushC98(`m6/c102/dec-rej-dec53-oob`, `let x: Decimal53(2) = 0.50d\n  match x { 90071992547409.92d => 1, _ => 2, }`);
  pushC98(`m6/c102/dec-rej-negzero-or`, `let x: Decimal53(2) = 0.00d\n  match x { 0.00d | -0.00d => 1, _ => 2, }`);
  pushC98(`m6/c102/dec-rej-negzero-unreach`, `let x: Decimal53(2) = 0.00d\n  match x { 0.00d => 1, -0.00d => 2, _ => 3, }`);
  pushC98(`m6/c102/struct-rej-unreach`, `let b: Box99(Bool) = Box99 { a: true }\n  match b { Box99 { a: true } => 1, Box99 { a: false } => 2, _ => 3, }`);
  // Commit 103: RoundingMode qualifier/owner filter, nested Outcome, dec_pat_fits_bounds (P~ & leading zeros), Outcome Ok({ x, .. }).
  pushC98(`m6/c103/outcome-ens-returns-outcome`, `match g_ens_out103(n: n) { Ok(v) => v, Fail(E100.EA) => 1, Fail(E100.EB) => 2, }`);
  pushC98(`m6/c103/outcome-nested-match`, `let inner: Outcome(Int, E100) = Ok(n)\n  let o: Outcome(Outcome(Int, E100), E100) = Ok(inner)\n  match o { Ok(Ok(x)) => x, Ok(Fail(E100.EA) | Fail(E100.EB)) => 1, Fail(E100.EA) | Fail(E100.EB) => 2, }`);
  pushC98(`m6/c103/dec-unnarrowed-p-tilde`, `let x: DecDom102 = 0.75d\n  match x + x { 1.50d => 1, _ => 2, }`);
  pushC98(`m6/c103/dec-leading-01`, `let d: Decimal53(2) = 1.00d\n  match d { 01.00d => 1, _ => 2, }`);
  pushC98(`m6/c103/dec-leading-0050`, `let d: Decimal53(2) = 0.50d\n  match d { 00.50d => 1, _ => 2, }`);
  pushC98(`m6/c103/dec-leading-neg01`, `let d: Decimal53(2) = -1.00d\n  match d { -01.00d => 1, _ => 2, }`);
  pushC98(`m6/c103/dec-leading-0_1`, `let d: Decimal53(2) = 1.00d\n  match d { 0_1.00d => 1, _ => 2, }`);
  pushC98(`m6/c103/outcome-ok-rec-rest`, `let o: Outcome({ x: Int, c: Color101 }, E100) = Ok({ x: n, c: Color101.Red101 })\n  match o { Ok({ x, .. }) => x, Fail(E100.EA) | Fail(E100.EB) => 0, }`);
  pushC98(`m6/c103/outcome-ok-struct-rest`, `let os: Outcome(S102, E100) = Ok(S102 { n: n, c: Color101.Red101 })\n  match os { Ok(S102 { n: x, .. }) => x, Fail(E100.EA) | Fail(E100.EB) => 0, }`);
  const c103RmMod: MatrixModule = {
    modName: "DM6_C103_RM",
    header: [`realm shared`, `pub type Dir = | Floor(Int) | Ceil`].join("\n"),
    fns: [
      { id: "m6/c103/rm-rej-bogus-ceil", fnName: "rm_b", arg: 6, srcBody: `pub export fn rm_b(n: Int) -> Int = { let m: RoundingMode = Ceil\n  match m { Bogus.Ceil => 3, HalfEven => 1, Floor => 2, Trunc => 4, } }` },
      { id: "m6/c103/rm-rej-dir-floor-payload", fnName: "rm_d", arg: 6, srcBody: `pub export fn rm_d(n: Int) -> Int = { let m: RoundingMode = Ceil\n  match (Dir.Ceil, m) { (Ceil, Floor(1)) => 99, (Ceil, HalfEven) => 1, (Ceil, Floor) => 2, (Ceil, Ceil) => 3, (Ceil, Trunc) => 4, (Floor(_), _) => 5, } }` },
      { id: "m6/c103/rm-acc-dir-floor-and-rm", fnName: "rm_ok", arg: 6, srcBody: `pub export fn rm_ok(n: Int) -> Int = { let m: RoundingMode = Floor\n  match (Dir.Floor(n), m) { (Floor(k), Floor) => k + 1, (Floor(k), HalfEven | Ceil | Trunc) => k, (Ceil, HalfEven | Floor | Ceil | Trunc) => 0, } }` },
    ],
  };
  // Isolated modules for bare Ok/Fail/Ceil/Floor on user ADT & error types.
  const c101HealthMod: MatrixModule = {
    modName: "DM6_C101_H",
    header: [`realm shared`, `pub type Health = | Ok | Down`, `pub type Dir = | Ceil | Floor`].join("\n"),
    fns: [
      { id: "m6/c101/user-health-ok", fnName: "h_ok", arg: 6, srcBody: `pub export fn h_ok(n: Int) -> Int = { let h: Health = Ok\n  match h { Ok => 200, Down => 503, } }` },
      { id: "m6/c101/user-ceil-floor", fnName: "h_cf", arg: 6, srcBody: `pub export fn h_cf(n: Int) -> Int = { let d: Dir = Ceil\n  match d { Ceil => 11, Floor => 22, } }` },
      { id: "m6/c102/rm-shadow-ceil", fnName: "h_rm", arg: 6, srcBody: `pub export fn h_rm(n: Int) -> Int = { let m: RoundingMode = Ceil\n  match m { HalfEven => 1, Floor => 2, Ceil => 3, Trunc => 4, } }` },
    ],
  };
  const c101ResMod: MatrixModule = {
    modName: "DM6_C101_R",
    header: [`realm shared`, `pub type Res = | Ok(Int) | Err(Int)`].join("\n"),
    fns: [
      { id: "m6/c101/user-res-ok-payload", fnName: "r_ok", arg: 6, srcBody: `pub export fn r_ok(n: Int) -> Int = match Res.Ok(42) { Ok(x) => x + 1, Err(y) => y, }` },
    ],
  };
  const c101ErrMod: MatrixModule = {
    modName: "DM6_C101_E",
    header: [
      `realm shared`,
      `pub error UE = | Boom | Ok`,
      `pub error UE2 = | Boom2 | Ok2(Int)`,
      `fn ens_fail_ok(n: Int) -> Int fails { UE }\n  ensures match outcome { Ok(_) => true, Fail(Ok) => false, Fail(_) => true, }\n  = fail UE.Ok`,
      `fn mk_ue_ok(n: Int) -> Int fails { UE } = fail UE.Ok`,
    ].join("\n"),
    fns: [
      { id: "m6/c101/user-err-ok-nullary", fnName: "e_ok", arg: 6, srcBody: `pub export fn e_ok(n: Int) -> Int = try { fail UE.Ok } catch { Boom => 100, Ok => 200, }` },
      { id: "m6/c101/user-err-ok-payload", fnName: "e_ok2", arg: 6, srcBody: `pub export fn e_ok2(n: Int) -> Int = try { fail UE2.Ok2(42) } catch { Boom2 => 0, Ok2(v) => v, }` },
      { id: "m6/c101/user-match-o-fail-ok", fnName: "e_mo", arg: 6, srcBody: `pub export fn e_mo(n: Int) -> Int = { let o: Outcome(Int, UE) = Fail(UE.Ok)\n  match o { Ok(v) => v, Fail(Boom) => 10, Fail(Ok) => 20, } }` },
      { id: "m6/c101/user-ens-fail-ok-trap", fnName: "e_ens", arg: 6, srcBody: `pub export fn e_ens(n: Int) -> Int = try { ens_fail_ok(n: n)? } catch { Boom => 10, Ok => 20, }` },
    ],
  };
  return [{ modName: "DM6_C87", header: HDR, fns }, staticTextMod, c101HealthMod, c101ResMod, c101ErrMod, c103RmMod];
}

async function runOpaqueBuilderMatrix(
  bin: string,
  filter: string | null,
): Promise<{ total: number; failures: Failure[] }> {
  const HDR = [
    `realm shared`,
    `import Core.Array`,
    `import Core.ArrayBuilder`,
    `pub struct WrapF { f: fn(Int) -> () }`,
    `pub struct SB { b: ArrayBuilder(Int) }`,
    `pub type HB(a) = | HB(a) | NB`,
    `pub type MOpt(a) = | S(a) | N`,
    `pub type FV = | F(fn(Int) -> ()) | V(Int)`,
    `pub error BE = | Boom`,
    `pub opaque type OneB = ArrayBuilder(Int)`,
    `pub opaque type TwoB = (ArrayBuilder(Int), ArrayBuilder(Int))`,
    `pub opaque type OF = WrapF`,
    `pub opaque type OS = SB`,
    `pub opaque type CB = fn(Int) -> ()`,
    `pub opaque type OArrB = Array(SB)`,
    `pub opaque type OT = (WrapF, Int)`,
    `pub opaque type ORec = { w: WrapF }`,
    `pub opaque type OThunk = fn() -> Int`,
    `pub opaque type OWrap(a) = a`,
    `fn c1p_f2(x: Int) -> Int = x + 1`,
  ].join("\n");

  const cases: Array<[string, string]> = [
    ["oneb-escape-bad", `let _xs = Array.build(fn(outer) => {\n  let _ys = Array.build(fn(inner) => {\n    let w: OneB = inner\n    ArrayBuilder.push(outer, w)\n  })\n  ()\n})`],
    ["twob-escape-bad", `let _xs = Array.build(fn(outer) => {\n  let _ys = Array.build(fn(inner) => {\n    let w: TwoB = (inner, inner)\n    ArrayBuilder.push(outer, w)\n  })\n  ()\n})`],
    ["of-escape-bad", `let _xs = Array.build(fn(outer) => {\n  let _ys = Array.build(fn(inner) => {\n    let w: OF = WrapF { f: fn(x) => ArrayBuilder.push(inner, x) }\n    ArrayBuilder.push(outer, w)\n  })\n  ()\n})`],
    ["os-local-ok", `let _xs: Array(Int) = Array.build(fn(inner: ArrayBuilder(Int)) => {\n  let w: OS = SB { b: inner }\n  let _ = w\n  ArrayBuilder.push(inner, 1)\n})`],
    ["os-escape-bad", `let _xs = Array.build(fn(outer) => {\n  let _ys = Array.build(fn(inner) => {\n    let w: OS = SB { b: inner }\n    ArrayBuilder.push(outer, w)\n  })\n  ()\n})`],
    ["owrap-escape-bad", `let _xs = Array.build(fn(outer) => {\n  let _ys = Array.build(fn(inner) => {\n    let w: OWrap(ArrayBuilder(Int)) = inner\n    ArrayBuilder.push(outer, w)\n  })\n  ()\n})`],
    // Commit 88: Opus Blocker 1/2 + Neon E1/E2 escapes and valid local opaque wraps.
    ["if-escape-bad", `let n = 1\n  let _xs = Array.build(fn(outer) => {\n    let _ys = Array.build(fn(inner) => {\n      let w: HB(ArrayBuilder(Int)) = if n > 0 { HB(inner) } else { NB }\n      ArrayBuilder.push(outer, w)\n    })\n    ()\n  })`],
    ["match-escape-bad", `let n = 1\n  let _xs = Array.build(fn(outer) => {\n    let _ys = Array.build(fn(inner) => {\n      let w: MOpt(ArrayBuilder(Int)) = match n { 0 => N, _ => S(inner), }\n      ArrayBuilder.push(outer, w)\n    })\n    ()\n  })`],
    ["nested-match-escape-bad", `let _xs = Array.build(fn(outer) => {\n    let _ys = Array.build(fn(inner) => {\n      let w: MOpt(ArrayBuilder(Int)) = match S(S(inner)) { S(t) => t, N => N, }\n      ArrayBuilder.push(outer, w)\n    })\n    ()\n  })`],
    ["try-escape-bad", `let _xs = Array.build(fn(outer) => {\n    let _ys = Array.build(fn(inner) => {\n      let w: ArrayBuilder(Int) = try { inner } catch { Boom => inner, }\n      ArrayBuilder.push(outer, w)\n    })\n    ()\n  })`],
    ["exploit-b1-unwrap-bad", `let _xs = Array.build(fn(outer) => {\n    let _ys = Array.build(fn(inner) => {\n      let w: OF = WrapF { f: fn(x) => ArrayBuilder.push(inner, x) }\n      let u: WrapF = w\n      ArrayBuilder.push(outer, u)\n    })\n    ()\n  })`],
    ["exploit-a1-join-bad", `let n = 1\n  let _xs = Array.build(fn(outer) => {\n    let _ys = Array.build(fn(inner) => {\n      let e = if n > 0 { F(fn(x) => ArrayBuilder.push(inner, x)) } else { V(1) }\n      ArrayBuilder.push(outer, e)\n    })\n    ()\n  })`],
    ["local-cb-ok", `let _xs: Array(Int) = Array.build(fn(inner: ArrayBuilder(Int)) => {\n    let w: CB = fn(x: Int) => ArrayBuilder.push(inner, x)\n    let f: fn(Int) -> () = w\n    f(1)\n    ArrayBuilder.push(inner, 1)\n  })`],
    ["local-arr-sb-ok", `let _xs: Array(Int) = Array.build(fn(inner: ArrayBuilder(Int)) => {\n    let w: OArrB = [SB { b: inner }]\n    let _ = w\n    ArrayBuilder.push(inner, 1)\n  })`],
    ["local-tup-sb-ok", `let _xs: Array(Int) = Array.build(fn(inner: ArrayBuilder(Int)) => {\n    let w: (SB, Int) = (SB { b: inner }, 1)\n    let _ = w\n    ArrayBuilder.push(inner, 1)\n  })`],
    ["local-ot-ok", `let _xs: Array(Int) = Array.build(fn(inner: ArrayBuilder(Int)) => {\n    let w: OT = (WrapF { f: fn(x: Int) => ArrayBuilder.push(inner, x) }, 1)\n    let _ = w\n    ArrayBuilder.push(inner, 1)\n  })`],
    ["local-orec-ok", `let _xs: Array(Int) = Array.build(fn(inner: ArrayBuilder(Int)) => {\n    let w: ORec = { w: WrapF { f: fn(x: Int) => ArrayBuilder.push(inner, x) } }\n    let _ = w\n    ArrayBuilder.push(inner, 1)\n  })`],
    ["ot-escape-bad", `let _xs = Array.build(fn(outer) => {\n    let _ys = Array.build(fn(inner) => {\n      let w: OT = (WrapF { f: fn(x) => ArrayBuilder.push(inner, x) }, 1)\n      ArrayBuilder.push(outer, w)\n    })\n    ()\n  })`],
    ["orec-escape-bad", `let _xs = Array.build(fn(outer) => {\n    let _ys = Array.build(fn(inner) => {\n      let w: ORec = { w: WrapF { f: fn(x) => ArrayBuilder.push(inner, x) } }\n      ArrayBuilder.push(outer, w)\n    })\n    ()\n  })`],
    ["c1p-pure-ok", `let _xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {\n    let _p = WrapF { f: fn(x: Int) => b.push(x) }\n    b.push(1)\n  })\n  let _ = c1p_f2(x: 1)`],
    // Opus Blocker 1 & Blocker 2: opaque conversion & Array.build element region escapes.
    ["tup-cb-escape-bad", `let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let t: (CB, Int) = (fn(k: Int) => ArrayBuilder.push(i, k), 1)\n      ArrayBuilder.push(o, t.0)\n    })\n    ()\n  })`],
    ["rec-cb-escape-bad", `let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let r: { c: CB } = { c: fn(k: Int) => ArrayBuilder.push(i, k) }\n      ArrayBuilder.push(o, r.c)\n    })\n    ()\n  })`],
    ["map-cb-escape-bad", `let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let ws: Array(CB) = Array.map([1], fn(z: Int) => fn(k: Int) => ArrayBuilder.push(i, k))\n      ArrayBuilder.push(o, Array.get(ws, 0))\n    })\n    ()\n  })`],
    ["arr-get-cb-escape-bad", `let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let cs: Array(CB) = [fn(k: Int) => ArrayBuilder.push(i, k)]\n      let c: CB = Array.get(cs, 0)\n      ArrayBuilder.push(o, c)\n    })\n    ()\n  })`],
    ["arr-get-pipe-cb-escape-bad", `let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let cs: Array(CB) = [fn(k: Int) => ArrayBuilder.push(i, k)]\n      let c: CB = cs |> Array.get(0)\n      ArrayBuilder.push(o, c)\n    })\n    ()\n  })`],
    ["arr-set-cb-escape-bad", `let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let base: Array(CB) = [fn(k: Int) => ()]\n      let ws: Array(CB) = Array.set(base, 0, value: fn(k: Int) => ArrayBuilder.push(i, k))\n      ArrayBuilder.push(o, Array.get(ws, 0))\n    })\n    ()\n  })`],
    ["arr-push-cb-escape-bad", `let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let base: Array(CB) = [fn(k: Int) => ()]\n      let ws: Array(CB) = Array.push(base, value: fn(k: Int) => ArrayBuilder.push(i, k))\n      ArrayBuilder.push(o, Array.get(ws, 1))\n    })\n    ()\n  })`],
    ["arr-concat-cb-escape-bad", `let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let a: Array(CB) = [fn(k: Int) => ()]\n      let b: Array(CB) = [fn(k: Int) => ArrayBuilder.push(i, k)]\n      let ws: Array(CB) = Array.concat(a, ys: b)\n      ArrayBuilder.push(o, Array.get(ws, 1))\n    })\n    ()\n  })`],
    ["a1-build-escape-bad", `let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let ws: Array(fn(Int) -> ()) = Array.build(fn(b: ArrayBuilder(fn(Int) -> ())) => ArrayBuilder.push(b, fn(k: Int) => ArrayBuilder.push(i, k)))\n      ArrayBuilder.push(o, Array.get(ws, 0))\n    })\n    ()\n  })`],
    ["a2-build-second-push-escape-bad", `let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let ws: Array(WrapF) = Array.build(fn(b: ArrayBuilder(WrapF)) => {\n        b.push(WrapF { f: fn(k: Int) => () })\n        b.push(WrapF { f: fn(k: Int) => ArrayBuilder.push(i, k) })\n      })\n      ArrayBuilder.push(o, Array.get(ws, 1))\n    })\n    ()\n  })`],
    // Neon F1 & F2: record/tuple wrap/unwrap/spread, Array.push/set/concat, and non-poisoning guards.
    ["f1-rec-wrap-bad", `let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let r: { x: OF } = { x: WrapF { f: fn(k: Int) => ArrayBuilder.push(i, k) } }\n      ArrayBuilder.push(o, r.x)\n    })\n    ()\n  })`],
    ["f1-rec-unwrap-bad", `let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let w: OF = WrapF { f: fn(k: Int) => ArrayBuilder.push(i, k) }\n      let r: { x: WrapF } = { x: w }\n      ArrayBuilder.push(o, r.x)\n    })\n    ()\n  })`],
    ["f1-rec-spread-wrap-bad", `let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let base: { x: OF, y: Int } = { x: WrapF { f: fn(k: Int) => () }, y: 1 }\n      let r: { x: OF, y: Int } = { ..base, x: WrapF { f: fn(k: Int) => ArrayBuilder.push(i, k) } }\n      ArrayBuilder.push(o, r.x)\n    })\n    ()\n  })`],
    ["f1-tup-wrap-bad", `let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let t: (OF, Int) = (WrapF { f: fn(k: Int) => ArrayBuilder.push(i, k) }, 1)\n      ArrayBuilder.push(o, t.0)\n    })\n    ()\n  })`],
    ["f1-tup-unwrap-bad", `let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let w: OF = WrapF { f: fn(k: Int) => ArrayBuilder.push(i, k) }\n      let t: (WrapF, Int) = (w, 1)\n      ArrayBuilder.push(o, t.0)\n    })\n    ()\n  })`],
    ["f2-push-wf-bad", `let empty: Array(WrapF) = []\n  let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let xs = Array.push(empty, value: WrapF { f: fn(k: Int) => ArrayBuilder.push(i, k) })\n      ArrayBuilder.push(o, Array.get(xs, 0))\n    })\n    ()\n  })`],
    ["f2-push-mixed-of-bad", `let empty: Array(WrapF) = []\n  let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let w: OF = WrapF { f: fn(k: Int) => ArrayBuilder.push(i, k) }\n      let xs: Array(WrapF) = Array.push(empty, value: w)\n      ArrayBuilder.push(o, Array.get(xs, 0))\n    })\n    ()\n  })`],
    ["f2-pipe-push-wf-bad", `let empty: Array(WrapF) = []\n  let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let xs = empty |> Array.push(value: WrapF { f: fn(k: Int) => ArrayBuilder.push(i, k) })\n      ArrayBuilder.push(o, Array.get(xs, 0))\n    })\n    ()\n  })`],
    ["f2-set-wf-bad", `let base: Array(WrapF) = [WrapF { f: fn(k: Int) => () }]\n  let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let xs = Array.set(base, 0, value: WrapF { f: fn(k: Int) => ArrayBuilder.push(i, k) })\n      ArrayBuilder.push(o, Array.get(xs, 0))\n    })\n    ()\n  })`],
    ["f2-pipe-set-wf-bad", `let base: Array(WrapF) = [WrapF { f: fn(k: Int) => () }]\n  let _xs = Array.build(fn(o) => {\n    let _ys = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let xs = base |> Array.set(0, value: WrapF { f: fn(k: Int) => ArrayBuilder.push(i, k) })\n      ArrayBuilder.push(o, Array.get(xs, 0))\n    })\n    ()\n  })`],
    ["f2-no-poison-push-ok", `let empty: Array(WrapF) = []\n  let _xs: Array(Array(WrapF)) = Array.build(fn(o: ArrayBuilder(Array(WrapF))) => {\n    let _ys: Array(Int) = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let _zs = Array.push(empty, value: WrapF { f: fn(k: Int) => ArrayBuilder.push(i, k) })\n      ArrayBuilder.push(i, 1)\n    })\n    ArrayBuilder.push(o, empty)\n  })`],
    ["f2-no-poison-concat-ok", `let empty: Array(WrapF) = []\n  let _xs: Array(Array(WrapF)) = Array.build(fn(o: ArrayBuilder(Array(WrapF))) => {\n    let _ys: Array(Int) = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let cap: Array(WrapF) = [WrapF { f: fn(k: Int) => ArrayBuilder.push(i, k) }]\n      let _zs = Array.concat(empty, ys: cap)\n      ArrayBuilder.push(i, 1)\n    })\n    ArrayBuilder.push(o, empty)\n  })`],
    // Astra P0.1: nested `Array.map`/`Array.build` closures returning `b.len`.
    ["astra-p0-1-map-opaque-bad", `let n = 1\n  let _xs: Array(OThunk) = Array.build(fn(b: ArrayBuilder(OThunk)) => {\n    let w: OThunk = Array.get(Array.map([n], fn(i: Int) => fn() => b.len), 0)\n    b.push(w)\n  })`],
    ["astra-p0-1-nested-build-bad", `let _xs: Array(fn() -> Int) = Array.build(fn(b: ArrayBuilder(fn() -> Int)) => {\n    let z: fn() -> Int = Array.get(Array.build(fn(a: ArrayBuilder(fn() -> Int)) => a.push(fn() => b.len)), 0)\n    b.push(z)\n  })`],
    // Commit 90: Opus safe callback on ArrayBuilder(Int) & Neon B4 P6f opaque ArrayBuilder(OF) sink.
    ["safe-map-int-ok", `let _xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {\n    let p = fn(c: fn() -> Int) => { b.push(c()) }\n    let _ys = Array.map([fn() => 1], p)\n    ()\n  })`],
    ["p6f-of-sink-bad", `let _xs = Array.build(fn(o) => {\n    let _ys: Array(Int) = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let ws: Array(OF) = Array.build(fn(b: ArrayBuilder(OF)) => {\n        b.push(WrapF { f: fn(k: Int) => () })\n        let f = fn(w: WrapF) => b.push(w)\n        f(WrapF { f: fn(k: Int) => i.push(k) })\n      })\n      ArrayBuilder.push(o, Array.get(ws, 0))\n    })\n    ()\n  })`],
    // Commit 91: Neon B2 safe direct & piped callbacks on ArrayBuilder(Int) + F2a WrapF sink escape.
    ["safe-dir-p-ok", `let _xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {\n    let p = fn(c: fn() -> Int) => { b.push(c()) }\n    let _ys: Array(Int) = Array.build(fn(i: ArrayBuilder(Int)) => {\n      p(fn() => i.len)\n      i.push(1)\n    })\n    ()\n  })`],
    ["safe-pipe-p-ok", `let _xs: Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => {\n    let p = fn(c: fn() -> Int) => { b.push(c()) }\n    let _ys: Array(Int) = Array.build(fn(i: ArrayBuilder(Int)) => {\n      (fn() => i.len) |> p\n      i.push(1)\n    })\n    ()\n  })`],
    ["f2a-wrapf-sink-bad", `let _xs = Array.build(fn(o) => {\n    let _ys: Array(Int) = Array.build(fn(i: ArrayBuilder(Int)) => {\n      let ws: Array(WrapF) = Array.build(fn(b: ArrayBuilder(WrapF)) => {\n        b.push(WrapF { f: fn(k: Int) => () })\n        let f = fn(g: fn(Int) -> ()) => b.push(WrapF { f: g })\n        f(fn(k: Int) => i.push(k))\n      })\n      ArrayBuilder.push(o, Array.get(ws, 0))\n    })\n    ()\n  })`],
  ];

  // Phase 1 strict soundness rejects where frozen Phase 0A misses a nested opaque/wrapped sink escape.
  const PHASE1_ALLOW_REJECT = new Set<string>(["p6f-of-sink-bad", "f2a-wrapf-sink-bad"]);

  const active = cases.filter(([name]) => !filter || `m7/${name}`.includes(filter));
  const failures: Failure[] = [];
  await mapLimit(active, CONCURRENCY, async ([name, body], idx) => {
    const src = `module DM7_${idx}\n${HDR}\npub fn main() -> Int = {\n  ${body}\n  7\n}\n`;
    let oraOk = true;
    let oraErr = "";
    try {
      typecheckModule(parseModule(oracleInput(src)));
    } catch (err) {
      oraOk = false;
      oraErr = err instanceof Error ? err.message : String(err);
    }
    const nat = await runTautcAsync(bin, ["__diff-typecheck", "--stdin"], src);
    let natOk = false;
    let natErr = "";
    if (nat.status === 0) {
      try {
        const j = JSON.parse(nat.stdout.trim()) as { ok?: boolean; diags?: Array<{ code?: string; message?: string }> };
        natOk = Boolean(j.ok);
        natErr = (j.diags ?? []).map((d) => `${d.code}:${d.message}`).join("; ");
      } catch {
        failures.push({ id: `m7/${name}`, detail: `bad JSON from __diff-typecheck` });
        return;
      }
    } else {
      failures.push({ id: `m7/${name}`, detail: `__diff-typecheck exit ${nat.status}` });
      return;
    }
    const expOk = name.endsWith("-ok") ? true : name.endsWith("-bad") ? false : null;
    if (expOk === null) {
      failures.push({ id: `m7/${name}`, detail: `case name must end with -ok or -bad` });
      return;
    }
    const wantOraOk = PHASE1_ALLOW_REJECT.has(name) ? oraOk : expOk;
    if (oraOk !== wantOraOk || natOk !== expOk) {
      failures.push({
        id: `m7/${name}`,
        detail: `expected=${expOk ? "OK" : "ERR"} oracle=${oraOk ? "OK" : `ERR(${oraErr.slice(0, 70)})`} tautc=${natOk ? "OK" : `ERR(${natErr.slice(0, 70)})`}`,
      });
    }
  });
  if (failures.length > 0) {
    console.error(`[matrix7/opaque-builders] ${failures.length} failure(s) out of ${active.length}:`);
    for (const f of failures) console.error(`  FAIL [${f.id}]: ${f.detail}`);
  }
  return { total: active.length, failures };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let binPath: string | null = null;
  let filter: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--tautc" && i + 1 < args.length) binPath = args[++i]!;
    else if (a === "--filter" && i + 1 < args.length) filter = args[++i]!;
    else if (!binPath) binPath = a;
    else throw new Error(`Unexpected arg: ${a}`);
  }
  if (!binPath) {
    console.error("Usage: bun run compiler/tests/diff_matrix.ts <path-to-tautc> [--filter <substr>]");
    console.error("       node compiler/tests/diff_matrix.ts <path-to-tautc> [--filter <substr>]");
    process.exit(2);
  }

  const started = performance.now();
  try {
    const m1 = await runRuntimeMatrix(binPath, "matrix1/ctx-shape", buildContextShapeMatrix(), filter);
    const m2 = await runRuntimeMatrix(binPath, "matrix2/opaque", buildOpaqueMatrix(), filter);
    const m3 = await runBuilderAliasMatrix(binPath, filter);
    const m4 = await runRuntimeMatrix(binPath, "matrix4/c86-runtime", buildCommit86Matrix(), filter);
    const m5 = await runRuntimeMatrix(binPath, "matrix5/equality", buildEqualityMatrix(), filter);
    const m6 = await runRuntimeMatrix(binPath, "matrix6/c87-runtime", buildCommit87Matrix(), filter);
    const m7 = await runOpaqueBuilderMatrix(binPath, filter);

    const elapsedMs = Number((performance.now() - started).toFixed(1));
    const totalFailures = m1.failures.length + m2.failures.length + m3.failures.length + m4.failures.length + m5.failures.length + m6.failures.length + m7.failures.length;
    const summary = {
      status: totalFailures === 0 ? "PASS" : "FAIL",
      runtime: typeof Bun !== "undefined" ? `bun-${Bun.version}` : `node-${process.version}`,
      matrix1: { checks: m1.total, oracleRejected: m1.oracleRejected, failures: m1.failures.length },
      matrix2: { checks: m2.total, oracleRejected: m2.oracleRejected, failures: m2.failures.length },
      matrix3: { checks: m3.total, failures: m3.failures.length },
      matrix4: { checks: m4.total, oracleRejected: m4.oracleRejected, failures: m4.failures.length },
      matrix5: { checks: m5.total, oracleRejected: m5.oracleRejected, failures: m5.failures.length },
      matrix6: { checks: m6.total, oracleRejected: m6.oracleRejected, failures: m6.failures.length },
      matrix7: { checks: m7.total, failures: m7.failures.length },
      totalChecks: m1.total + m2.total + m3.total + m4.total + m5.total + m6.total + m7.total,
      totalFailures,
      elapsedMs,
    };
    console.log(JSON.stringify(summary, null, 2));
    if (totalFailures > 0) process.exit(1);
  } finally {
    for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
  }
}

void main();
