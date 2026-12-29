/**
 * Taut Gate 5 Track 1 — Direct Standalone `.wasm` Binary Emitter,
 * Zero-Dependency ESM Loader (`.wasm.mjs`), and Freestanding `wasm32` C99 (`.wasm.c`)
 * Differential Parity & Real Headless Chromium CDP Suite (`diff_gate5_wasm.ts`)
 *
 * Runs identically on BOTH Bun (1.4.5) and Node (v26.15.1) + Real Headless Chromium CDP:
 *   §1 Pure L3 Proved pricing/domain compute (`Decimal53` HalfEven/Floor/Ceil/Trunc, 128-bit mul/div, domain bounds)
 *   §2 Iterative math (`Int`, `Int32`, `WrapInt32`, `Bool`, `Float64`, `match`, tail loops, short-circuit, traps)
 *   §3 Linear-memory array compute (`i64`/`i32`/`Decimal53`/`f64` sum, dot-product, cart pricing, `Array.map`, OOB trap)
 *   §4 Single-file CLI & default `./dist-wasm` output directory
 *   §5 Fail-closed `UnsupportedTargetFeature` refusals (`uses { Clock }`, `Async`, `View`, `Machine`, `app`, `widget`, `auth`, `remote fn`)
 *   §6 Real Headless Chromium CDP execution via HTTP `fetch` + `WebAssembly.instantiate` (`0` errors, `0` orphan Chromium)
 *
 * Usage:
 *   bun run compiler/tests/diff_gate5_wasm.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gate5_wasm.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CdpBrowser, startTestServer } from "./helpers/browser_cdp.ts";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");

function parseArg(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  return null;
}

const RAW_BIN = parseArg("--bin") ?? process.env.TAUTC_BIN ?? "";
const BIN = RAW_BIN ? resolve(RAW_BIN) : "";
if (!BIN || !existsSync(BIN)) {
  console.error("Usage: diff_gate5_wasm.ts --bin <path-to-tautc>");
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

function runBin(bin: string, args: string[], opts?: { cwd?: string; input?: string }) {
  return spawnSync(bin, args, {
    encoding: "utf8",
    cwd: opts?.cwd,
    input: opts?.input,
    maxBuffer: 32 * 1024 * 1024,
  });
}

function checkClangWasm32(cPath: string, label: string): void {
  const cSrc = readFileSync(cPath, "utf8");
  check(!cSrc.includes("#include"), `${label}: freestanding wasm.c must have zero #include directives`);
  check(cSrc.includes("export_name"), `${label}: freestanding wasm.c must use __attribute__((export_name(...)))`);
  const objPath = `${cPath}.o`;
  const r = spawnSync(
    "clang",
    ["--target=wasm32", "-c", "-O2", "-Wall", "-Wextra", "-Werror", cPath, "-o", objPath],
    { encoding: "utf8" },
  );
  check(r.status === 0, `${label}: clang --target=wasm32 -c -O2 failed:\n${r.stderr}`);
  check(existsSync(objPath), `${label}: expected wasm32 object file ${objPath}`);
  const objBytes = readFileSync(objPath);
  check(
    objBytes.length >= 8 && objBytes[0] === 0x00 && objBytes[1] === 0x61 && objBytes[2] === 0x73 && objBytes[3] === 0x6d,
    `${label}: clang wasm32 output must have valid \\0asm header`,
  );
}

function fromTagged(t: any): any {
  if (!t || typeof t !== "object") return t;
  if (t.k === "Int" || t.k === "Int32" || t.k === "WrapInt32") return Number(t.v);
  if (t.k === "Decimal53") return Number(t.c);
  if (t.k === "Float64" || t.k === "FiniteFloat") return Number(t.v);
  if (t.k === "Bool") return t.v;
  if (t.k === "Array") return (t.v as any[]).map(fromTagged);
  return t;
}

function runInterp(projDir: string, qfn: string, taggedArgs: any[]): any {
  const r = runBin(BIN, ["run", projDir, "--fn", qfn, "--args", JSON.stringify(taggedArgs), "--json"]);
  check(r.status === 0, `tautc run ${qfn} failed: ${r.stdout}\n${r.stderr}`);
  const parsed = JSON.parse(r.stdout.trim());
  check(parsed.status === "ok", `tautc run ${qfn} not ok: ${r.stdout}`);
  return fromTagged(parsed.value);
}

async function importJsMod(projDir: string, jsOut: string, relMjs: string): Promise<any> {
  const b = runBin(BIN, ["build", "--js", "--no-cache", projDir, "--out", jsOut, "--json"]);
  check(b.status === 0, `tautc build --js failed:\n${b.stdout}\n${b.stderr}`);
  return await import(pathToFileURL(join(jsOut, relMjs)).href + `?t=${Date.now()}`);
}

function unwrapJs(r: any, label: string): any {
  if (r && typeof r === "object" && "ok" in r) {
    check(r.ok === true, `${label}: JS facade returned not ok: ${JSON.stringify(r)}`);
    return r.value;
  }
  return r;
}

function expectWasmTrap(fn: () => unknown, label: string): void {
  let threw = false;
  let errObj: unknown = null;
  try {
    fn();
  } catch (e) {
    threw = true;
    errObj = e;
  }
  check(threw, `${label}: expected WebAssembly.RuntimeError trap, but succeeded`);
  check(
    errObj instanceof WebAssembly.RuntimeError,
    `${label}: expected WebAssembly.RuntimeError, got ${String(errObj)}`,
  );
}

async function runSuite(): Promise<void> {
  let browser: CdpBrowser | null = null;
  let server: Awaited<ReturnType<typeof startTestServer>> | null = null;
  try {
    const tmp = makeTmp("taut_diff5_wasm_");

    // =========================================================================
    // §1. Pure L3 Proved Pricing & Domain Compute (Decimal53 + 128-bit rounding)
    // =========================================================================
    const pricingDir = join(tmp, "pricing");
    const pricingWasmOut = join(tmp, "pricing_wasm");
    {
      writeProjFile(
        pricingDir,
        "src/Pricing.tt",
        `module Pricing
level L3
realm shared
import Core.Decimal

pub domain Qty = Int in 1..=10000
pub domain Usd = Decimal53(2) in 0.00d..=1000000.00d
pub domain SignedUsd = Decimal53(2) in -1000000.00d..=1000000.00d
pub domain Rate = Decimal53(4) in 0.0000d..=1.0000d

pub export fn line_subtotal(unit_price: Usd, qty: Qty) -> Decimal53(2)
  ensures match outcome {
    Ok(v) => v >= 0.00d,
    Fail(_) => false,
  }
= Decimal.mul_int(unit_price, qty)

pub export fn calc_tax_half_even(subtotal: Usd, tax_rate: Rate) -> Decimal53(2)
  ensures match outcome {
    Ok(v) => v >= 0.00d,
    Fail(_) => false,
  }
= Decimal.mul(subtotal, tax_rate, to: 2, round: HalfEven)

pub export fn calc_tax_floor(subtotal: Usd, tax_rate: Rate) -> Decimal53(2)
  ensures match outcome {
    Ok(v) => v >= 0.00d,
    Fail(_) => false,
  }
= Decimal.mul(subtotal, tax_rate, to: 2, round: Floor)

pub export fn calc_tax_ceil(subtotal: Usd, tax_rate: Rate) -> Decimal53(2)
  ensures match outcome {
    Ok(v) => v >= 0.00d,
    Fail(_) => false,
  }
= Decimal.mul(subtotal, tax_rate, to: 2, round: Ceil)

pub export fn total_with_tax(unit_price: Usd, qty: Qty, tax_rate: Rate) -> Decimal53(2)
  ensures match outcome {
    Ok(v) => v >= 0.00d,
    Fail(_) => false,
  }
= {
  let sub = Decimal.mul_int(unit_price, qty)
  let tax = Decimal.mul(sub, tax_rate, to: 2, round: HalfEven)
  sub + tax
}

pub export fn split_even(amount: Usd, denom: Usd) -> Decimal53(2)
  requires denom >= 0.01d
= Decimal.div(amount, divisor: denom, to: 2, round: HalfEven)

pub export fn round_neg_mul(a: SignedUsd, r: Rate, mode_idx: Int) -> Decimal53(2) =
  if mode_idx == 0 {
    Decimal.mul(a, r, to: 2, round: HalfEven)
  } else if mode_idx == 1 {
    Decimal.mul(a, r, to: 2, round: Floor)
  } else if mode_idx == 2 {
    Decimal.mul(a, r, to: 2, round: Ceil)
  } else {
    Decimal.mul(a, r, to: 2, round: Trunc)
  }
`,
      );

      const bW = runBin(BIN, ["build", "--wasm", "--verified", "--opt", "--no-cache", pricingDir, "--out", pricingWasmOut, "--json"]);
      check(bW.status === 0, `§1 build --wasm --verified --opt failed:\n${bW.stdout}\n${bW.stderr}`);
      const meta = JSON.parse(bW.stdout.trim());
      check(meta.ok === true && meta.backend === "wasm" && meta.module === "Pricing", `§1 bad JSON: ${bW.stdout}`);
      check(meta.wasm_file === "Pricing.wasm" && meta.loader_file === "Pricing.wasm.mjs" && meta.c_file === "Pricing.wasm.c", `§1 files mismatch: ${bW.stdout}`);
      check(meta.wasm_bytes > 100, `§1 wasm_bytes too small: ${meta.wasm_bytes}`);
      check(existsSync(join(pricingWasmOut, "Pricing.wasm")), "§1 Pricing.wasm missing");
      check(existsSync(join(pricingWasmOut, "Pricing.wasm.mjs")), "§1 Pricing.wasm.mjs missing");
      check(existsSync(join(pricingWasmOut, "Pricing.wasm.c")), "§1 Pricing.wasm.c missing");

      // Check freestanding wasm32 C99 compiles with stock Apple Clang!
      checkClangWasm32(join(pricingWasmOut, "Pricing.wasm.c"), "§1 Pricing.wasm.c");

      // Instantiate emitted .wasm via .wasm.mjs (default URL AND raw bytes!)
      const loaderMod = await import(pathToFileURL(join(pricingWasmOut, "Pricing.wasm.mjs")).href + `?t=${Date.now()}`);
      const wasm = await loaderMod.loadWasm();
      const wasmFromBytes = await loaderMod.loadWasm(readFileSync(join(pricingWasmOut, "Pricing.wasm")));
      const jsMod = await importJsMod(pricingDir, join(tmp, "pricing_js"), "Pricing.mjs");

      // Parity tests (including HalfEven ties: 2 * $0.05 @ 10% = $0.11, 0.05 * 0.5000 = 0.02, 0.07 * 0.5000 = 0.04, large 128-bit products!)
      const cases: Array<[string, number, string]> = [
        ["19.99", 3, "0.0825"],
        ["0.05", 2, "0.1000"],
        ["0.05", 1, "0.5000"],
        ["0.07", 1, "0.5000"],
        ["999999.99", 1, "0.1234"],
      ];
      for (const [price, qty, rate] of cases) {
        const wTot = wasm.total_with_tax(price, qty, rate);
        const wTotBytes = wasmFromBytes.total_with_tax(price, qty, rate);
        check(wTot === wTotBytes, `§1 bytes vs URL mismatch for ${price}`);
        const wFmt = wasm.formatDecimal(wTot, 2);
        const jFmt = unwrapJs(jsMod.total_with_tax(price, qty, rate), `§1 JS total_with_tax(${price})`);
        const iCoeff = runInterp(pricingDir, "Pricing.total_with_tax", [
          { k: "Decimal53", s: 2, c: String(wasm.parseDecimal(price, 2)) },
          { k: "Int", v: String(qty) },
          { k: "Decimal53", s: 4, c: String(wasm.parseDecimal(rate, 4)) },
        ]);
        check(wFmt === jFmt, `§1 Pricing.total_with_tax(${price},${qty},${rate}): wasm=${wFmt} != js=${jFmt}`);
        check(wTot === iCoeff, `§1 Pricing.total_with_tax(${price},${qty},${rate}): wasm=${wTot} != interp=${iCoeff}`);
      }

      // Floor / Ceil / Trunc / negative HalfEven parity
      for (const modeIdx of [0, 1, 2, 3]) {
        for (const [a, r] of [["-0.05", "0.5000"], ["-0.07", "0.5000"], ["0.05", "0.5000"], ["-12.35", "0.1000"]] as const) {
          const wv = wasm.round_neg_mul(a, r, modeIdx);
          const jv = unwrapJs(jsMod.round_neg_mul(a, r, modeIdx), `§1 round_neg_mul(${a},${r},${modeIdx})`);
          check(wasm.formatDecimal(wv, 2) === jv, `§1 round_neg_mul(${a},${r},${modeIdx}): wasm=${wasm.formatDecimal(wv, 2)} != js=${jv}`);
        }
      }

      // Decimal.div HalfEven + div-by-zero trap
      const divRes = wasm.split_even("100.00", "3.00");
      check(wasm.formatDecimal(divRes, 2) === unwrapJs(jsMod.split_even("100.00", "3.00"), "§1 split_even"), "§1 split_even mismatch");
      expectWasmTrap(() => wasm.split_even("10.00", "0.00"), "§1 Decimal.div by zero");

      // Domain bound traps at exported boundary
      expectWasmTrap(() => wasm.line_subtotal("10.00", 0), "§1 Qty domain min=1 trap");
      expectWasmTrap(() => wasm.line_subtotal("10.00", 10001), "§1 Qty domain max=10000 trap");
      expectWasmTrap(() => wasm.line_subtotal("-0.01", 1), "§1 Usd domain min=0.00 trap");

      console.log(`  [§1] L3 Proved Pricing/Domain + 128-bit Decimal53 + clang wasm32 (${meta.wasm_bytes} B, ${runtimeLabel}): OK`);
    }

    // =========================================================================
    // §2. Iterative Math, Int/Int32/WrapInt32/Bool/Float64, match, Helper Calls & Traps
    // =========================================================================
    const mathDir = join(tmp, "math_core");
    const mathWasmOut = join(tmp, "math_wasm");
    {
      writeProjFile(
        mathDir,
        "src/MathCore.tt",
        `module MathCore
level L1
realm shared
import Core.Int

fn fib_loop(n: Int, a: Int, b: Int) -> Int =
  if n <= 0 { a } else { fib_loop(n: n - 1, a: b, b: a + b) }

fn sum_to_loop(n: Int, acc: Int) -> Int =
  if n <= 0 { acc } else { sum_to_loop(n: n - 1, acc: acc + n) }

fn gcd_loop(a: Int, b: Int) -> Int =
  if b == 0 { a } else { gcd_loop(a: b, b: a % b) }

fn double_it(x: Int) -> Int = x + x

pub export fn fib(n: Int) -> Int = fib_loop(n: n, a: 0, b: 1)
pub export fn sum_to(n: Int) -> Int = sum_to_loop(n: n, acc: 0)
pub export fn gcd(a: Int, b: Int) -> Int = gcd_loop(a: Int.abs(a), b: Int.abs(b))
pub export fn helper_chain(x: Int) -> Int = {
  let y = double_it(x: x + 3)
  let z = Int.clamp(y, 0, 100)
  Int.min(z, Int.max(x, 10))
}
pub export fn classify(n: Int) -> Int = match n {
  0 => 100,
  1 | 2 => 200,
  3 => 300,
  other => other * 10,
}
pub export fn safe_short_circuit(flag: Bool, x: Int) -> Bool =
  flag && (100 / x > 2)
pub export fn int_div(a: Int, b: Int) -> Int = a / b
pub export fn int_rem(a: Int, b: Int) -> Int = a % b
pub export fn int_add(a: Int, b: Int) -> Int = a + b
pub export fn int_mul(a: Int, b: Int) -> Int = a * b
pub export fn int_pow(a: Int, e: Int) -> Int = Int.pow(a, e)
pub export fn int_euclid_div(a: Int, b: Int) -> Int = Int.div_euclid(lhs: a, rhs: b)
pub export fn int_euclid_rem(a: Int, b: Int) -> Int = Int.rem_euclid(lhs: a, rhs: b)
pub export fn i32_arith(a: Int32, b: Int32) -> Int32 = (a + b) * (a - b)
pub export fn i32_div(a: Int32, b: Int32) -> Int32 = a / b
pub export fn w32_mix(a: WrapInt32, b: WrapInt32) -> WrapInt32 = (a + b) * a
pub export fn f64_poly(x: Float64, y: Float64) -> Float64 = (x * x + y * y) / (x + 1.0)
`,
      );

      const bW = runBin(BIN, ["build", "--wasm", "--no-cache", mathDir, "--out", mathWasmOut, "--json"]);
      check(bW.status === 0, `§2 build --wasm failed:\n${bW.stdout}\n${bW.stderr}`);
      const meta = JSON.parse(bW.stdout.trim());
      checkClangWasm32(join(mathWasmOut, "MathCore.wasm.c"), "§2 MathCore.wasm.c");

      const loaderMod = await import(pathToFileURL(join(mathWasmOut, "MathCore.wasm.mjs")).href + `?t=${Date.now()}`);
      const wasm = await loaderMod.loadWasm();
      const jsMod = await importJsMod(mathDir, join(tmp, "math_js"), "MathCore.mjs");

      check(wasm.fib(40) === unwrapJs(jsMod.fib(40), "§2 fib(40)"), "§2 fib(40) mismatch");
      check(wasm.fib(40) === runInterp(mathDir, "MathCore.fib", [{ k: "Int", v: "40" }]), "§2 fib(40) interp mismatch");
      // 100,000-iteration tail-recursive loop -> tests Wasm `loop` TCO (zero stack overflow!)
      check(wasm.sum_to(100000) === 5000050000, `§2 sum_to(100000) expected 5000050000, got ${wasm.sum_to(100000)}`);
      check(wasm.gcd(-462, 1071) === 21 && wasm.gcd(-462, 1071) === unwrapJs(jsMod.gcd(-462, 1071), "§2 gcd"), "§2 gcd mismatch");

      for (const x of [-5, 0, 1, 2, 3, 7, 60]) {
        check(wasm.helper_chain(x) === unwrapJs(jsMod.helper_chain(x), `§2 helper_chain(${x})`), `§2 helper_chain(${x}) mismatch`);
        check(wasm.classify(x) === unwrapJs(jsMod.classify(x), `§2 classify(${x})`), `§2 classify(${x}) mismatch`);
      }
      // Short-circuit && must NOT divide by zero when flag == false!
      check(wasm.safe_short_circuit(false, 0) === false, "§2 short-circuit false && div0 failed");
      check(wasm.safe_short_circuit(true, 10) === true, "§2 short-circuit true && 100/10>2 failed");
      expectWasmTrap(() => wasm.safe_short_circuit(true, 0), "§2 short-circuit true && div0 trap");

      check(wasm.int_pow(2, 30) === 1073741824, "§2 int_pow(2,30)");
      check(wasm.int_euclid_div(-7, 3) === -3 && wasm.int_euclid_rem(-7, 3) === 2, "§2 euclid div/rem");
      check(wasm.i32_arith(10, 4) === 84, "§2 i32_arith");
      check(wasm.w32_mix(2147483647, 1) === unwrapJs(jsMod.w32_mix(2147483647, 1), "§2 w32_mix"), "§2 w32_mix wrap mismatch");
      check(wasm.f64_poly(3.5, 2.25) === unwrapJs(jsMod.f64_poly(3.5, 2.25), "§2 f64_poly"), "§2 f64_poly bit-for-bit mismatch");

      // Overflow & div-by-zero traps -> WebAssembly.RuntimeError
      expectWasmTrap(() => wasm.int_div(42, 0), "§2 Int div by zero");
      expectWasmTrap(() => wasm.int_rem(42, 0), "§2 Int rem by zero");
      expectWasmTrap(() => wasm.int_add(9007199254740991, 1), "§2 Int53 add overflow");
      expectWasmTrap(() => wasm.int_mul(9007199254740991, 2), "§2 Int53 mul overflow");
      expectWasmTrap(() => wasm.i32_div(10, 0), "§2 Int32 div by zero");
      expectWasmTrap(() => wasm.i32_div(-2147483648, -1), "§2 Int32 MIN/-1 overflow");
      expectWasmTrap(() => wasm.f64_poly(-1.0, 2.0), "§2 Float64 div by zero");

      console.log(`  [§2] Iterative math, TCO 100k loop, Int/Int32/Wrap32/Float64, traps (${meta.wasm_bytes} B, ${runtimeLabel}): OK`);
    }

    // =========================================================================
    // §3. Linear-Memory Array Compute (sum, dot-product, pricing loops, map, OOB trap)
    // =========================================================================
    const arrDir = join(tmp, "arr_core");
    const arrWasmOut = join(tmp, "arr_wasm");
    {
      writeProjFile(
        arrDir,
        "src/ArrayCore.tt",
        `module ArrayCore
level L1
realm shared
import Core.Array
import Core.Decimal

pub domain Usd = Decimal53(2) in 0.00d..=1000000.00d
pub domain Rate = Decimal53(4) in 0.0000d..=1.0000d

fn dot_i64_loop(a: Array(Int), b: Array(Int), i: Int, n: Int, acc: Int) -> Int =
  if i >= n { acc } else { dot_i64_loop(a: a, b: b, i: i + 1, n: n, acc: acc + a[i] * b[i]) }

fn dot_f64_loop(a: Array(Float64), b: Array(Float64), i: Int, n: Int, acc: Float64) -> Float64 =
  if i >= n { acc } else { dot_f64_loop(a: a, b: b, i: i + 1, n: n, acc: acc + a[i] * b[i]) }

fn cart_sub_loop(prices: Array(Usd), qtys: Array(Int), i: Int, n: Int, acc: Decimal53(2)) -> Decimal53(2) =
  if i >= n {
    acc
  } else {
    cart_sub_loop(prices: prices, qtys: qtys, i: i + 1, n: n, acc: acc + Decimal.mul_int(prices[i], qtys[i]))
  }

pub export fn sum_i64(xs: Array(Int)) -> Int =
  Array.fold(xs, init: 0, step: fn(acc, x) => acc + x)

pub export fn sum_i32(xs: Array(Int32)) -> Int32 =
  Array.fold(xs, init: 0, step: fn(acc, x) => acc + x)

pub export fn dot_i64(a: Array(Int), b: Array(Int)) -> Int =
  dot_i64_loop(a: a, b: b, i: 0, n: Array.len(a), acc: 0)

pub export fn dot_f64(a: Array(Float64), b: Array(Float64)) -> Float64 =
  dot_f64_loop(a: a, b: b, i: 0, n: Array.len(a), acc: 0.0)

pub export fn cart_total(prices: Array(Usd), qtys: Array(Int), tax_rate: Rate) -> Decimal53(2) = {
  let sub = cart_sub_loop(prices: prices, qtys: qtys, i: 0, n: Array.len(prices), acc: 0.00d)
  let tax = Decimal.mul(sub, tax_rate, to: 2, round: HalfEven)
  sub + tax
}

pub export fn scale_i64(xs: Array(Int), factor: Int) -> Array(Int) =
  Array.map(xs, fn(x) => x * factor)

pub export fn count_pos(xs: Array(Int)) -> Int =
  Array.count_by(xs, fn(x) => x > 0)

pub export fn all_pos(xs: Array(Int)) -> Bool =
  Array.all(xs, fn(x) => x > 0)

pub export fn any_neg(xs: Array(Int)) -> Bool =
  Array.any(xs, fn(x) => x < 0)

pub export fn get_at(xs: Array(Int), idx: Int) -> Int = xs[idx]
`,
      );

      const bW = runBin(BIN, ["build", "--wasm", "--no-cache", arrDir, "--out", arrWasmOut, "--json"]);
      check(bW.status === 0, `§3 build --wasm failed:\n${bW.stdout}\n${bW.stderr}`);
      const meta = JSON.parse(bW.stdout.trim());
      checkClangWasm32(join(arrWasmOut, "ArrayCore.wasm.c"), "§3 ArrayCore.wasm.c");

      const loaderMod = await import(pathToFileURL(join(arrWasmOut, "ArrayCore.wasm.mjs")).href + `?t=${Date.now()}`);
      const wasm = await loaderMod.loadWasm();
      const jsMod = await importJsMod(arrDir, join(tmp, "arr_js"), "ArrayCore.mjs");

      const xs = [10, -3, 25, 4, 100];
      const ys = [2, 5, -1, 8, 3];
      check(wasm.sum_i64(xs) === 136 && wasm.sum_i64(xs) === unwrapJs(jsMod.sum_i64(xs), "§3 sum_i64"), "§3 sum_i64 mismatch");
      check(wasm.sum_i64(xs) === runInterp(arrDir, "ArrayCore.sum_i64", [{ k: "Array", v: xs.map((v) => ({ k: "Int", v: String(v) })) }]), "§3 sum_i64 interp mismatch");
      check(wasm.sum_i32([100, -40, 17, 23]) === 100, "§3 sum_i32 mismatch");
      check(wasm.dot_i64(xs, ys) === 312 && wasm.dot_i64(xs, ys) === unwrapJs(jsMod.dot_i64(xs, ys), "§3 dot_i64"), "§3 dot_i64 mismatch");
      check(wasm.dot_f64([1.5, 2.5, -0.5], [4.0, 2.0, 6.0]) === 8.0, "§3 dot_f64 mismatch");

      const prices = ["19.99", "4.50", "12.25"];
      const qtys = [2, 3, 1];
      const wCart = wasm.cart_total(prices, qtys, "0.0825");
      const jCart = unwrapJs(jsMod.cart_total(prices, qtys, "0.0825"), "§3 cart_total JS");
      check(wasm.formatDecimal(wCart, 2) === jCart, `§3 cart_total: wasm=${wasm.formatDecimal(wCart, 2)} != js=${jCart}`);

      const scaled = wasm.scale_i64([1, 2, 3, 4], 7);
      check(JSON.stringify(scaled) === "[7,14,21,28]", `§3 scale_i64 mismatch: ${JSON.stringify(scaled)}`);
      check(wasm.count_pos(xs) === 4, "§3 count_pos");
      check(wasm.all_pos([1, 2, 3]) === true && wasm.all_pos(xs) === false, "§3 all_pos");
      check(wasm.any_neg(xs) === true && wasm.any_neg([1, 2, 3]) === false, "§3 any_neg");

      // Out-of-bounds array index traps cleanly as WebAssembly.RuntimeError
      expectWasmTrap(() => wasm.get_at(xs, 5), "§3 Array OOB upper trap");
      expectWasmTrap(() => wasm.get_at(xs, -1), "§3 Array OOB negative trap");

      // Repeated calls (500x) must restore heap pointer with zero memory growth/leak
      const pagesBefore = wasm.memory.buffer.byteLength;
      for (let i = 0; i < 500; i++) {
        check(wasm.dot_i64(xs, ys) === 312, "§3 repeated dot_i64");
      }
      check(wasm.memory.buffer.byteLength === pagesBefore, "§3 linear memory leaked across calls");

      console.log(`  [§3] Linear-memory Array compute (sum/dot/cart/map/OOB/no-leak, ${meta.wasm_bytes} B, ${runtimeLabel}): OK`);
    }

    // =========================================================================
    // §4. Single-File CLI & Default `--out` (`./dist-wasm`)
    // =========================================================================
    {
      const sfDir = join(tmp, "single_file");
      mkdirSync(sfDir, { recursive: true });
      const ttPath = join(sfDir, "Quick.tt");
      writeFileSync(
        ttPath,
        `module Quick
level L3
realm shared

pub export fn square(x: Int) -> Int = x * x
`,
        "utf8",
      );
      const r = runBin(BIN, ["build", "--wasm", "--no-cache", ttPath, "--json"], { cwd: sfDir });
      check(r.status === 0, `§4 single-file default out failed:\n${r.stdout}\n${r.stderr}`);
      const m = JSON.parse(r.stdout.trim());
      check(m.ok === true && m.out_dir === "./dist-wasm" && m.module === "Quick", `§4 unexpected JSON: ${r.stdout}`);
      check(existsSync(join(sfDir, "dist-wasm/Quick.wasm")), "§4 default ./dist-wasm/Quick.wasm missing");
      const lm = await import(pathToFileURL(join(sfDir, "dist-wasm/Quick.wasm.mjs")).href + `?t=${Date.now()}`);
      const w = await lm.loadWasm();
      check(w.square(12) === 144, "§4 Quick.square(12) != 144");
      console.log(`  [§4] Single-file CLI + default ./dist-wasm (${runtimeLabel}): OK`);
    }

    // =========================================================================
    // §5. Fail-Closed Negative Tests (`UnsupportedTargetFeature`)
    // =========================================================================
    {
      const negCases: Array<[string, string, string, string]> = [
        [
          "effect_clock",
          "NegClock",
          `module NegClock
level L1
realm server
pub cap Clock { fn now() -> Int }
pub fn tick() -> Int uses { Clock } = 1
`,
          "Clock",
        ],
        [
          "effect_async",
          "NegAsync",
          `module NegAsync
level L1
realm server
pub fn work() -> Int uses { Async } = 1
`,
          "Async",
        ],
        [
          "view_decl",
          "NegView",
          `module NegView
level L1
realm client
pub type Msg = | Tap
pub view page(n: Int) -> View(Msg) content { Flow, Phrasing } = {
  div() { text("hi") }
}
`,
          "View",
        ],
        [
          "machine_decl",
          "NegMach",
          `module NegMach
level L1
realm shared
pub type Msg = | Inc
pub fn step(s: Int, m: Msg) -> (Int, Array(Never)) = match m { Inc => (s + 1, []) }
pub machine Counter {
  state: Int,
  ui_msg: Msg,
  server_msg: Never,
  cmd: Never,
  init: 0,
  on_ui: step,
}
`,
          "Machine",
        ],
        [
          "app_and_widget",
          "NegAppWidget",
          `module NegAppWidget
level L1
realm client
pub type Msg = | Inc
pub fn step(s: Int, m: Msg) -> (Int, Array(Never)) = match m { Inc => (s + 1, []) }
pub fn on_def(e: Text) -> Never = unreachable
pub machine Counter {
  state: Int,
  ui_msg: Msg,
  server_msg: Never,
  cmd: Never,
  init: 0,
  on_ui: step,
}
pub view render(s: Int) -> View(Msg) content { Flow, Phrasing } = {
  div() { text("ok") }
}
pub export app MyApp {
  machine: Counter,
  view: render,
  on_defect: on_def,
}
pub export widget MyWidget {
  tag: "taut-my-widget",
  app: MyApp,
}
`,
          "widget",
        ],
        [
          "auth_decl",
          "NegAuth",
          `module NegAuth
level L1
realm shared
pub struct User { id: Int }
pub error Unauthorized = | Missing
pub auth Customer -> User fails Unauthorized
pub fn ok(x: Int) -> Int = x
`,
          "auth 'Customer'",
        ],
        [
          "remote_fn",
          "NegRemote",
          `module NegRemote
level L1
realm server
pub remote fn ping(x: Int) -> Int
  uses { Async }
  http GET "/api/ping"
  auth public
= x + 1
`,
          "remote fn 'ping'",
        ],
      ];

      for (const [tag, modName, src, expectToken] of negCases) {
        const ndir = join(tmp, `neg_${tag}`);
        writeProjFile(ndir, `src/${modName}.tt`, src);
        const r = runBin(BIN, ["build", "--wasm", "--no-cache", ndir, "--out", join(tmp, `neg_out_${tag}`), "--json"]);
        check(r.status !== 0, `§5 ${tag} MUST be rejected by --wasm, got exit 0:\n${r.stdout}`);
        const j = JSON.parse(r.stdout.trim());
        check(j.ok === false && j.backend === "wasm", `§5 ${tag}: expected ok=false JSON: ${r.stdout}`);
        const hasUtf = (j.diagnostics as any[]).some(
          (d) => d.code === "UnsupportedTargetFeature" && String(d.message).includes("not supported in --wasm"),
        );
        const hasTok = (j.diagnostics as any[]).some((d) => String(d.message).includes(expectToken));
        check(hasUtf && hasTok, `§5 ${tag}: expected UnsupportedTargetFeature mentioning '${expectToken}': ${r.stdout}`);
        if (tag === "app_and_widget") {
          check((j.diagnostics as any[]).some((d) => String(d.message).includes("app 'MyApp'")), `§5 expected app refusal: ${r.stdout}`);
        }
      }
      console.log(`  [§5] Fail-closed UnsupportedTargetFeature refusals (Clock, Async, View, Machine, auth, remote fn, ${runtimeLabel}): OK`);
    }

    // =========================================================================
    // §6. Real Headless Chromium CDP Execution (HTTP fetch + WebAssembly.instantiate)
    // =========================================================================
    {
      server = await startTestServer(
        {
          "/pricing/": pricingWasmOut,
          "/math/": mathWasmOut,
          "/arr/": arrWasmOut,
        },
        (req, res) => {
          const u = new URL(req.url || "/", "http://127.0.0.1").pathname;
          if (!u.endsWith(".wasm")) return false;
          const map: Record<string, string> = {
            "/pricing/Pricing.wasm": join(pricingWasmOut, "Pricing.wasm"),
            "/math/MathCore.wasm": join(mathWasmOut, "MathCore.wasm"),
            "/arr/ArrayCore.wasm": join(arrWasmOut, "ArrayCore.wasm"),
          };
          const full = map[u];
          if (!full || !existsSync(full)) return false;
          res.writeHead(200, { "content-type": "application/wasm", "cache-control": "no-store" });
          res.end(readFileSync(full));
          return true;
        },
      );
      browser = await CdpBrowser.launch();
      await browser.navigate(`${server.url}/`);

      const cdpRes = await browser.evaluate<any>(`(async () => {
        const pMod = await import("/pricing/Pricing.wasm.mjs");
        const mMod = await import("/math/MathCore.wasm.mjs");
        const aMod = await import("/arr/ArrayCore.wasm.mjs");
        const p = await pMod.loadWasm();
        const m = await mMod.loadWasm();
        const a = await aMod.loadWasm();
        let divTrapped = false;
        try { m.int_div(10, 0); } catch (e) { divTrapped = e instanceof WebAssembly.RuntimeError; }
        let oobTrapped = false;
        try { a.get_at([1, 2, 3], 5); } catch (e) { oobTrapped = e instanceof WebAssembly.RuntimeError; }
        const tot = p.total_with_tax("19.99", 3, "0.0825");
        const cart = a.cart_total(["19.99", "4.50", "12.25"], [2, 3, 1], "0.0825");
        return {
          totFmt: p.formatDecimal(tot, 2),
          fib40: m.fib(40),
          sum100k: m.sum_to(100000),
          dot64: a.dot_i64([10, -3, 25, 4, 100], [2, 5, -1, 8, 3]),
          cartFmt: a.formatDecimal(cart, 2),
          scaled: a.scale_i64([1, 2, 3, 4], 7),
          divTrapped,
          oobTrapped,
        };
      })()`);

      check(cdpRes.totFmt === "64.92", `§6 Chromium totFmt expected 64.92, got ${cdpRes.totFmt}`);
      check(cdpRes.fib40 === 102334155, `§6 Chromium fib(40) mismatch: ${cdpRes.fib40}`);
      check(cdpRes.sum100k === 5000050000, `§6 Chromium sum_to(100000) mismatch: ${cdpRes.sum100k}`);
      check(cdpRes.dot64 === 312, `§6 Chromium dot_i64 mismatch: ${cdpRes.dot64}`);
      check(cdpRes.cartFmt === "71.15", `§6 Chromium cartFmt expected 71.15, got ${cdpRes.cartFmt}`);
      check(JSON.stringify(cdpRes.scaled) === "[7,14,21,28]", `§6 Chromium scaled mismatch: ${JSON.stringify(cdpRes.scaled)}`);
      check(cdpRes.divTrapped === true, "§6 Chromium div-by-zero did not trap as WebAssembly.RuntimeError");
      check(cdpRes.oobTrapped === true, "§6 Chromium array OOB did not trap as WebAssembly.RuntimeError");
      check(browser.consoleErrors.length === 0, `§6 Chromium console errors: ${browser.consoleErrors.join("; ")}`);
      check(browser.pageErrors.length === 0, `§6 Chromium page errors: ${browser.pageErrors.join("; ")}`);

      console.log(`  [§6] Real Headless Chromium CDP WebAssembly.instantiate + traps (${runtimeLabel}): OK`);
    }

    console.log(`PASS diff_gate5_wasm (${runtimeLabel}): ${checks} assertions passed.`);
  } finally {
    if (browser) await browser.close();
    if (server) await server.close();
    for (const d of tempDirs) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {}
    }
  }
}

runSuite().catch((err) => {
  console.error(err);
  process.exit(1);
});
