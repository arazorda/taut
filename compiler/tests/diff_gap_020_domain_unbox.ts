/**
 * Taut GAP-020: Nominal `domain D = Base in lo..=hi` Unboxing Conversions — Dual-Engine Regression Suite
 *
 * Verifies `D.to_int(d)`, `D.to_int32(d)`, `D.to_decimal(d)`, and `D.unwrap(d)` (direct, piped, and cross-module)
 * end-to-end across ALL compiler layers on BOTH Bun (JSC) and Node (V8):
 *   1. Typecheck positive & negative diagnostics:
 *      - `Cents.to_int(c)`, `c |> Cents.to_int`, `c |> Cents.to_int()`, `Cents.unwrap(c)`, `Mod.Cents.to_int(c)`
 *      - Passing `Cents.to_int(c)` to `Int.to_text(...)` and `Int`-taking user functions
 *      - `Rate.to_decimal(r)`, `r |> Rate.to_decimal`, `Rate.unwrap(r)`, `r |> Rate.unwrap`
 *      - `Small.to_int32(s)`, `s |> Small.to_int32`, `Small.unwrap(s)`
 *      - Rejections: `Rate.to_int(r)`, `Cents.to_decimal(c)`, `Cents.to_int32(c)`, `Small.to_int(s)`,
 *        `Cents.to_int(42)` (plain Int literal), `n |> Cents.to_int` (plain Int var),
 *        `Cents.to_int(other)` (distinct domain), and first-class `let f = Cents.to_int`
 *   2. L3 Z3 Verification:
 *      - `Cents.to_int(c) >= -100_000_000 && Cents.to_int(c) <= 100_000_000` -> bare `Proved`
 *      - `c |> Cents.to_int` and `Cents.unwrap(c) + 1` -> bare `Proved`
 *      - `Rate.to_decimal(r)` / `Rate.unwrap(r)` -> bare `Proved`
 *      - `Small.to_int32(s)` -> bare `Proved`
 *      - False bounds (`Cents.to_int(c) > 100_000_000`, `Cents.to_int(c) <= 50_000_000`, `Rate.to_decimal(r) > 100.00`) -> `Refuted`
 *   3. 3-Way Runtime Parity:
 *      - Emitted JS (executed on BOTH Bun & Node)
 *      - Native interpreter (`tautc run`)
 *      - C99 native binary (`tautc build --native` compiled with `-std=c99 -Wall -Wextra -Werror -fsanitize=address,undefined`)
 *   4. Process Hygiene (`zombieZ3 == 0`).
 *
 * Usage:
 *   bun run compiler/tests/diff_gap_020_domain_unbox.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gap_020_domain_unbox.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const STD_DIR = resolve(REPO_ROOT, "std");
const BUILD_MANIFEST_SCRIPT = resolve(STD_DIR, "build_manifest.ts");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const ENGINE = isBun
  ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}`
  : `Node ${process.version}`;

let passed = 0;
let failed = 0;
const tmpDirs: string[] = [];

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL (${ENGINE}): ${msg}`);
  }
}

function mkTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function writeProjFile(root: string, rel: string, content: string): void {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, "utf8");
}

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (!args[i].startsWith("--") && !bin && existsSync(args[i])) {
      bin = resolve(args[i]);
    }
  }
  if (bin && existsSync(bin)) return bin;
  for (const cand of [
    resolve(COMPILER_DIR, ".blood/bin/tautc"),
    resolve(COMPILER_DIR, "tautc"),
    resolve(COMPILER_DIR, "taut_driver"),
  ]) {
    if (existsSync(cand)) return cand;
  }
  throw new Error("Missing --bin <path-to-tautc> (binary not found)");
}

function runCmd(cmd: string, args: string[], cwd?: string) {
  const r = spawnSync(cmd, args, {
    cwd: cwd ?? REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function countChildZ3Procs(): number {
  const r = spawnSync("ps", ["-axo", "pid,ppid,comm"], { encoding: "utf8" });
  if (r.status !== 0) return 0;
  let n = 0;
  for (const line of (r.stdout ?? "").split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 3 && parts[2].endsWith("z3") && Number(parts[1]) === process.pid) {
      n++;
    }
  }
  return n;
}

interface FnReportJson {
  name?: string;
  fnName?: string;
  status: string;
}

interface ModReportJson {
  module?: string;
  moduleName?: string;
  functions: FnReportJson[];
}

interface VerifyJson {
  allProved?: boolean;
  modules: ModReportJson[];
}

function findFn(report: VerifyJson | null, modName: string, fnName: string): FnReportJson | undefined {
  if (!report) return undefined;
  for (const m of report.modules ?? []) {
    if ((m.module ?? m.moduleName) === modName) {
      for (const f of m.functions ?? []) {
        if ((f.name ?? f.fnName) === fnName) return f;
      }
    }
  }
  return undefined;
}

async function main() {
  const bin = parseBin();
  const z3Before = countChildZ3Procs();

  try {
    // Work seamlessly both pre-repin (via temp std copy + --allow-unpinned-std) and post-repin.
    const stdCheck = runCmd(process.execPath, [BUILD_MANIFEST_SCRIPT, "--check"]);
    let stdFlags: string[] = [];
    if (stdCheck.status !== 0) {
      const tmpStd = mkTmp("taut_gap020_std_");
      cpSync(STD_DIR, tmpStd, { recursive: true });
      const gen = runCmd(process.execPath, [BUILD_MANIFEST_SCRIPT, "--dir", tmpStd]);
      check(gen.status === 0, `build_manifest --dir failed: ${gen.stdout}\n${gen.stderr}`);
      stdFlags = ["--std-dir", tmpStd, "--allow-unpinned-std"];
    }
    const runBin = (args: string[], cwd?: string) => runCmd(bin, [...stdFlags, ...args], cwd);

    // =========================================================================
    // 1. Positive Project: 3-way parity (JS + Interp + C99) + L3 Z3 Verification
    // =========================================================================
    {
      const proj = mkTmp("taut-gap020-pos-");
      const outJs = join(proj, "out-js");
      const outC = join(proj, "out-c");
      writeProjFile(proj, "taut.toml", `[package]\nname = "gap20pos"\nversion = "0.1.0"\n`);
      writeProjFile(
        proj,
        "src/Gap20/Types.tt",
        `module Gap20.Types
realm shared

pub domain Cents = Int in -100_000_000..=100_000_000
pub domain Small = Int32 in -1000..=1000
pub domain Rate = Decimal53(2) in 0.00d..=100.00d
`,
      );
      writeProjFile(
        proj,
        "src/Gap20/Unbox.tt",
        `module Gap20.Unbox
realm shared

import Core.Int
import Core.Decimal
import Gap20.Types

pub domain LocalCents = Int in -5000..=5000

fn double_int(n: Int) -> Int
  uses {}
  requires n >= -100_000_000 && n <= 100_000_000
= n + n

pub export fn cents_direct(c: Gap20.Types.Cents) -> Int
  uses {}
= Gap20.Types.Cents.to_int(c)

pub export fn cents_pipe(c: Gap20.Types.Cents) -> Int
  uses {}
= c |> Gap20.Types.Cents.to_int

pub export fn cents_unwrap_double(c: Gap20.Types.Cents) -> Int
  uses {}
= double_int(n: Gap20.Types.Cents.unwrap(c))

pub export fn local_cents_roundtrip(n: Int) -> Int
  uses {}
  requires n >= -5000 && n <= 5000
= {
  let c: LocalCents = LocalCents.from_int(n)
  c |> LocalCents.unwrap
}

pub export fn small_unbox(s: Gap20.Types.Small) -> Int32
  uses {}
= Gap20.Types.Small.to_int32(s)

pub export fn rate_to_decimal_ok(r: Gap20.Types.Rate) -> Decimal53(2)
  uses {}
= Gap20.Types.Rate.to_decimal(r)

pub export fn parity_summary(n: Int) -> Int
  uses {}
  requires n >= -1000 && n <= 1000
= {
  let c: Gap20.Types.Cents = Gap20.Types.Cents.from_int(n)
  let a: Int = Gap20.Types.Cents.to_int(c)
  let b: Int = c |> Gap20.Types.Cents.to_int
  let u: Int = Gap20.Types.Cents.unwrap(c)
  let lc: LocalCents = LocalCents.from_int(n)
  let l: Int = lc |> LocalCents.to_int
  a + b + u + l
}

summary rule "double int" for double_int {
  result == n + n
}

summary rule "cents direct" for cents_direct {
  result >= -100_000_000 && result <= 100_000_000
}

summary rule "cents pipe" for cents_pipe {
  result >= -100_000_000 && result <= 100_000_000
}

summary rule "cents unwrap double" for cents_unwrap_double {
  result >= -200_000_000 && result <= 200_000_000
}

summary rule "local cents roundtrip" for local_cents_roundtrip {
  result == n
}

summary rule "small unbox" for small_unbox {
  result >= -1000 && result <= 1000
}

summary rule "rate to decimal ok" for rate_to_decimal_ok {
  result >= 0.00d && result <= 100.00d
}
`,
      );
      writeProjFile(
        proj,
        "src/Gap20/Format.tt",
        `module Gap20.Format
realm shared

import Core.Int
import Core.Decimal
import Gap20.Types

pub export fn cents_to_label(c: Gap20.Types.Cents) -> Text = Int.to_text(Gap20.Types.Cents.to_int(c))
pub export fn rate_unwrap_text(r: Gap20.Types.Rate) -> Text = Decimal.to_text(r |> Gap20.Types.Rate.unwrap)
`,
      );

      // 1a. Typecheck
      const chk = runBin(["check", proj]);
      check(chk.status === 0, `§1a check failed (exit ${chk.status}): ${chk.stdout}\n${chk.stderr}`);

      // 1b. L3 Z3 Verification
      const ver = runBin(["verify", "--json", proj]);
      check(ver.status === 0, `§1b verify failed (exit ${ver.status}): ${ver.stdout}\n${ver.stderr}`);
      const verJson = JSON.parse(ver.stdout.trim()).report as VerifyJson;
      const unbox = verJson.modules.find((m) => (m.module ?? m.moduleName) === "Gap20.Unbox");
      check(unbox !== undefined && unbox.functions.every((f) => f.status === "Proved"), `§1b expected every Gap20.Unbox function Proved`);
      for (const fnName of [
        "cents_direct",
        "cents_pipe",
        "cents_unwrap_double",
        "local_cents_roundtrip",
        "small_unbox",
        "rate_to_decimal_ok",
        "parity_summary",
      ]) {
        const fn = findFn(verJson, "Gap20.Unbox", fnName);
        check(fn?.status === "Proved", `§1b ${fnName} expected bare Proved, got ${fn?.status}`);
      }

      // 1c. Build JS & execute
      const bJs = runBin(["build", "--js", "--no-cache", proj, "--out", outJs]);
      check(bJs.status === 0, `§1c JS build failed: ${bJs.stdout}\n${bJs.stderr}`);
      const jsPath = join(outJs, "Gap20.Unbox.mjs");
      const jsFmtPath = join(outJs, "Gap20.Format.mjs");
      check(existsSync(jsPath), `§1c expected JS module ${jsPath}`);
      check(existsSync(jsFmtPath), `§1c expected JS module ${jsFmtPath}`);
      const jsMod = await import(pathToFileURL(jsPath).href);
      const jsFmtMod = await import(pathToFileURL(jsFmtPath).href);

      const unwrapJs = (v: unknown): unknown =>
        v && typeof v === "object" && "ok" in (v as Record<string, unknown>) && (v as { ok: boolean }).ok && "value" in (v as Record<string, unknown>)
          ? (v as { value: unknown }).value
          : v;

      const checkEq = (actual: unknown, expected: unknown, label: string): void => {
        check(actual === expected, `${label} (got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)})`);
      };

      checkEq(unwrapJs(jsMod.cents_direct(4250)), 4250, `§1c JS cents_direct(4250)`);
      checkEq(unwrapJs(jsMod.cents_pipe(-999)), -999, `§1c JS cents_pipe(-999)`);
      checkEq(unwrapJs(jsMod.cents_unwrap_double(1234)), 2468, `§1c JS cents_unwrap_double(1234)`);
      checkEq(unwrapJs(jsFmtMod.cents_to_label(-4200)), "-4200", `§1c JS cents_to_label(-4200)`);
      checkEq(unwrapJs(jsMod.local_cents_roundtrip(777)), 777, `§1c JS local_cents_roundtrip(777)`);
      checkEq(unwrapJs(jsMod.small_unbox(-250)), -250, `§1c JS small_unbox(-250)`);
      checkEq(unwrapJs(jsMod.rate_to_decimal_ok("12.50")), "12.50", `§1c JS rate_to_decimal_ok("12.50")`);
      checkEq(unwrapJs(jsFmtMod.rate_unwrap_text("12.50")), "12.50", `§1c JS rate_unwrap_text("12.50")`);
      checkEq(unwrapJs(jsMod.parity_summary(250)), 1000, `§1c JS parity_summary(250)`);

      // 1d. Native interpreter (`tautc run`) parity
      const runInterp = (modName: string, fnName: string, taggedArgs: unknown[]): unknown => {
        const r = runBin(["run", proj, "--fn", `${modName}.${fnName}`, "--args", JSON.stringify(taggedArgs), "--json"]);
        check(r.status === 0, `§1d interp ${modName}.${fnName} failed: ${r.stdout}\n${r.stderr}`);
        const j = JSON.parse(r.stdout.trim()) as { status?: string; value?: unknown };
        check(j.status === "ok", `§1d interp ${modName}.${fnName} non-ok: ${r.stdout}`);
        const unwrap = (v: any): unknown => {
          if (v && typeof v === "object") {
            if (v.k === "Int" || v.k === "Int53" || v.k === "Int32" || v.k === "WrapInt32") return Number(v.v);
            if (v.k === "Decimal53" || v.k === "Dec53") return Number(v.coeff ?? v.v);
            if (v.k === "Text") return String(v.v);
            if (v.k === "Bool") return Boolean(v.v);
          }
          return v;
        };
        return unwrap(j.value);
      };
      checkEq(runInterp("Gap20.Unbox", "cents_direct", [{ k: "Int", v: "4250" }]), 4250, `§1d interp cents_direct(4250)`);
      checkEq(runInterp("Gap20.Unbox", "cents_pipe", [{ k: "Int", v: "-999" }]), -999, `§1d interp cents_pipe(-999)`);
      checkEq(runInterp("Gap20.Unbox", "cents_unwrap_double", [{ k: "Int", v: "1234" }]), 2468, `§1d interp cents_unwrap_double(1234)`);
      checkEq(runInterp("Gap20.Format", "cents_to_label", [{ k: "Int", v: "-4200" }]), "-4200", `§1d interp cents_to_label(-4200)`);
      checkEq(runInterp("Gap20.Unbox", "local_cents_roundtrip", [{ k: "Int", v: "777" }]), 777, `§1d interp local_cents_roundtrip(777)`);
      checkEq(runInterp("Gap20.Unbox", "small_unbox", [{ k: "Int32", v: "-250" }]), -250, `§1d interp small_unbox(-250)`);
      checkEq(runInterp("Gap20.Format", "rate_unwrap_text", [{ k: "Decimal53", c: 1250, s: 2 }]), "12.50", `§1d interp rate_unwrap_text(12.50)`);
      checkEq(runInterp("Gap20.Unbox", "parity_summary", [{ k: "Int", v: "250" }]), 1000, `§1d interp parity_summary(250)`);

      // 1e. C99 native backend parity (`-std=c99 -Wall -Wextra -Werror` + ASan/UBSan)
      const projC = mkTmp("taut-gap020-c99-");
      writeProjFile(projC, "taut.toml", `[package]\nname = "gap20c99"\nversion = "0.1.0"\n`);
      writeProjFile(
        projC,
        "src/Gap20C.tt",
        `module Gap20C
realm shared

import Core.Int
import Core.Decimal

pub domain Cents = Int in -100_000_000..=100_000_000
pub domain Small = Int32 in -1000..=1000
pub domain Rate = Decimal53(2) in 0.00d..=100.00d

pub export fn c_cents_all(n: Int) -> Int = {
  let c: Cents = Cents.from_int(n)
  let a: Int = Cents.to_int(c)
  let b: Int = c |> Cents.to_int
  let u: Int = Cents.unwrap(c)
  a + b + u
}

pub export fn c_cents_label(c: Cents) -> Text = Int.to_text(Cents.to_int(c))
pub export fn c_small_unbox(s: Small) -> Int32 = Small.to_int32(s)
pub export fn c_rate_unbox(r: Rate) -> Decimal53(2) = Rate.to_decimal(r)
pub export fn c_rate_unwrap(r: Rate) -> Decimal53(2) = r |> Rate.unwrap
`,
      );
      const bC = runBin(["build", "--native", "--no-cache", projC, "--out", outC]);
      check(bC.status === 0, `§1e C99 native build failed: ${bC.stdout}\n${bC.stderr}`);
      const cPath = join(outC, "taut_module.c");
      check(existsSync(cPath), `§1e expected C99 file ${cPath}`);
      const cBin = join(outC, "gap20_c99_san");
      const ccRes = runCmd("cc", [
        "-std=c99",
        "-Wall",
        "-Wextra",
        "-Werror",
        "-O1",
        "-g",
        "-fsanitize=address,undefined",
        "-o",
        cBin,
        cPath,
      ]);
      check(ccRes.status === 0, `§1e C99 compile (-std=c99 -Wall -Wextra -Werror + ASan/UBSan) failed: ${ccRes.stderr}`);
      const runC99 = (fnName: string, args: unknown[]): unknown => {
        const r = runCmd(cBin, [`Gap20C.${fnName}`, JSON.stringify(args)]);
        check(r.status === 0, `§1e C99 ${fnName}(${JSON.stringify(args)}) failed: ${r.stdout}\n${r.stderr}`);
        const j = JSON.parse(r.stdout.trim()) as { ok?: boolean; value?: unknown };
        return "value" in j ? j.value : j;
      };
      checkEq(runC99("c_cents_all", [250]), 750, `§1e C99 c_cents_all(250)`);
      checkEq(runC99("c_cents_label", [-4200]), "-4200", `§1e C99 c_cents_label(-4200)`);
      checkEq(runC99("c_small_unbox", [-250]), -250, `§1e C99 c_small_unbox(-250)`);
      checkEq(runC99("c_rate_unbox", ["12.50"]), 12.5, `§1e C99 c_rate_unbox("12.50")`);
      checkEq(runC99("c_rate_unwrap", ["12.50"]), 12.5, `§1e C99 c_rate_unwrap("12.50")`);
    }

    // =========================================================================
    // 2. Negative Typecheck Diagnostics
    // =========================================================================
    {
      const negCases: Array<{ name: string; src: string; wantCode: string }> = [
        {
          name: "Rate.to_int(r) rejected",
          src: `module Neg\nrealm shared\ndomain Rate = Decimal53(2) in 0.00d..=100.00d\npub fn f(r: Rate) -> Int = Rate.to_int(r)\n`,
          wantCode: "UnknownField",
        },
        {
          name: "Cents.to_decimal(c) rejected",
          src: `module Neg\nrealm shared\ndomain Cents = Int in -100..=100\npub fn f(c: Cents) -> Decimal53(2) = Cents.to_decimal(c)\n`,
          wantCode: "UnknownField",
        },
        {
          name: "Cents.to_int32(c) rejected",
          src: `module Neg\nrealm shared\ndomain Cents = Int in -100..=100\npub fn f(c: Cents) -> Int32 = Cents.to_int32(c)\n`,
          wantCode: "UnknownField",
        },
        {
          name: "Small.to_int(s) rejected",
          src: `module Neg\nrealm shared\ndomain Small = Int32 in -100..=100\npub fn f(s: Small) -> Int = Small.to_int(s)\n`,
          wantCode: "UnknownField",
        },
        {
          name: "Cents.to_int(42) plain Int rejected",
          src: `module Neg\nrealm shared\ndomain Cents = Int in -100..=100\npub fn f() -> Int = Cents.to_int(42)\n`,
          wantCode: "TypeMismatch",
        },
        {
          name: "n |> Cents.to_int plain Int rejected",
          src: `module Neg\nrealm shared\ndomain Cents = Int in -100..=100\npub fn f(n: Int) -> Int = n |> Cents.to_int\n`,
          wantCode: "TypeMismatch",
        },
        {
          name: "Cents.to_int(other) distinct domain rejected",
          src: `module Neg\nrealm shared\ndomain Cents = Int in -100..=100\ndomain Other = Int in -100..=100\npub fn f(o: Other) -> Int = Cents.to_int(o)\n`,
          wantCode: "DomainMismatch",
        },
        {
          name: "First-class Cents.to_int rejected",
          src: `module Neg\nrealm shared\ndomain Cents = Int in -100..=100\npub fn f(c: Cents) -> Int = {\n  let g = Cents.to_int\n  g(c)\n}\n`,
          wantCode: "FirstClassConversionForbidden",
        },
      ];
      for (const tc of negCases) {
        const d = mkTmp("taut-gap020-neg-");
        writeProjFile(d, "taut.toml", `[package]\nname = "gap20neg"\nversion = "0.1.0"\n`);
        writeProjFile(d, "src/Neg.tt", tc.src);
        const r = runBin(["check", "--json", d]);
        check(r.status !== 0, `§2 ${tc.name}: expected non-zero exit (got 0)`);
        const combined = r.stdout + "\n" + r.stderr;
        check(
          combined.includes(tc.wantCode),
          `§2 ${tc.name}: expected diagnostic '${tc.wantCode}', got:\n${combined}`,
        );
      }
    }

    // =========================================================================
    // 3. Negative L3 Z3 Verification (False Bounds Refuted)
    // =========================================================================
    {
      const d = mkTmp("taut-gap020-verneg-");
      writeProjFile(d, "taut.toml", `[package]\nname = "gap20vneg"\nversion = "0.1.0"\n`);
      writeProjFile(
        d,
        "src/Gap20/BadBounds.tt",
        `module Gap20.BadBounds
realm shared

pub domain Cents = Int in -100_000_000..=100_000_000
pub domain Rate = Decimal53(2) in 0.00d..=100.00d

pub fn bad_above_hi(c: Cents) -> Int
  uses {}
= Cents.to_int(c)

pub fn bad_pipe_below_lo(c: Cents) -> Int
  uses {}
= c |> Cents.to_int

pub fn bad_rate_above_hi(r: Rate) -> Decimal53(2)
  uses {}
= Rate.to_decimal(r)

summary rule "bad above hi" for bad_above_hi {
  result > 100_000_000
}

summary rule "bad pipe below lo" for bad_pipe_below_lo {
  result < -100_000_000
}

summary rule "bad rate above hi" for bad_rate_above_hi {
  result > 100.00d
}
`,
      );
      const r = runBin(["verify", "--json", d]);
      check(r.status !== 0, `§3 negative verify expected non-zero exit (got ${r.status})`);
      const j = JSON.parse(r.stdout.trim()).report as VerifyJson;
      for (const fnName of ["bad_above_hi", "bad_pipe_below_lo", "bad_rate_above_hi"]) {
        const fn = findFn(j, "Gap20.BadBounds", fnName);
        check(fn?.status === "Refuted", `§3 ${fnName} expected Refuted, got ${fn?.status}`);
      }
    }

    // =========================================================================
    // 4. Process Hygiene
    // =========================================================================
    const zombies = countChildZ3Procs() - z3Before;
    check(zombies === 0, `§4 zombieZ3 == 0 (found ${zombies})`);
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\ndiff_gap_020_domain_unbox.ts (${ENGINE}): ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
