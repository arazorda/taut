/**
 * Taut GAP-003 (`WrapInt32.*`) & GAP-002 (`Core.Time.days_from_civil` monotonicity)
 * Dual-Runtime Differential & Z3 Verification Regression Suite
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_gap_wrap32_time.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gap_wrap32_time.ts --bin <path-to-tautc>
 */

import { countTestZ3 } from "./helpers/process_leaks.ts";
import { lockContracts } from "./rulesV1.ts";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");
const BUILD_MANIFEST_SCRIPT = resolve(STD_DIR, "build_manifest.ts");

function parseBin(): string {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) return resolve(args[i + 1]);
  }
  const c1 = resolve(__dirname, "../tautc");
  if (existsSync(c1)) return c1;
  throw new Error("Pass --bin <path-to-tautc>");
}

function runCmd(cmd: string, args: string[], cwd?: string) {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  return {
    status: r.status ?? -1,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

function fnv1a32Js(s: string): number {
  let h = 2166136261 | 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    h = Math.imul(h ^ (cp | 0), 16777619);
  }
  return h | 0;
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

  let passed = 0;
  const check = (cond: unknown, label: string): void => {
    if (!cond) throw new Error(`FAIL [${engine}]: ${label}`);
    passed++;
  };

  const z3Before = countTestZ3();

  try {
    // Prepare a temp std dir with freshly regenerated manifest so this suite works both
    // pre-repin (using --std-dir + --allow-unpinned-std) and post-repin seamlessly.
    const stdCheck = runCmd(process.execPath, [BUILD_MANIFEST_SCRIPT, "--check"]);
    let stdFlags: string[] = [];
    let verifyCiFlags: string[] = ["--ci"];
    if (stdCheck.status !== 0) {
      const tmpStd = mkTmp("taut_gap_std_");
      cpSync(STD_DIR, tmpStd, { recursive: true });
      const gen = runCmd(process.execPath, [BUILD_MANIFEST_SCRIPT, "--dir", tmpStd]);
      check(gen.status === 0, `build_manifest --dir failed: ${gen.stdout}\n${gen.stderr}`);
      stdFlags = ["--std-dir", tmpStd, "--allow-unpinned-std"];
      verifyCiFlags = []; // --allow-unpinned-std is forbidden under --ci by design
    }

    const runBin = (args: string[], cwd?: string) => runCmd(bin, [...stdFlags, ...args], cwd);

    // -------------------------------------------------------------------------
    // §1. `tautc spec --json` WrapInt32 registry & `tautc fmt --check`
    // -------------------------------------------------------------------------
    {
      const specProc = runCmd(bin, ["spec", "--json"]);
      check(specProc.status === 0, `§1 spec --json failed: ${specProc.stderr}`);
      const spec = JSON.parse(specProc.stdout.trim()) as {
        builtins: Record<string, string[]>;
      };
      const w32 = spec.builtins.WrapInt32 ?? [];
      const expectedW32 = [
        "WrapInt32.from_int",
        "WrapInt32.to_int",
        "WrapInt32.not",
        "WrapInt32.and",
        "WrapInt32.or",
        "WrapInt32.xor",
        "WrapInt32.shl",
        "WrapInt32.shr",
        "WrapInt32.ushr",
      ];
      for (const fnName of expectedW32) {
        check(w32.includes(fnName), `§1 spec.builtins.WrapInt32 missing '${fnName}': ${JSON.stringify(w32)}`);
      }
      check(w32.length === expectedW32.length, `§1 expected ${expectedW32.length} WrapInt32 builtins, got ${w32.length}`);

      const fmtTime = runCmd(bin, ["fmt", "--check", join(STD_DIR, "Core/Time.tt")]);
      check(fmtTime.status === 0, `§1 tautc fmt --check std/Core/Time.tt failed: ${fmtTime.stdout}\n${fmtTime.stderr}`);
      const fmtW32 = runCmd(bin, ["fmt", "--check", join(STD_DIR, "Core/WrapInt32.tt")]);
      check(fmtW32.status === 0, `§1 tautc fmt --check std/Core/WrapInt32.tt failed: ${fmtW32.stdout}\n${fmtW32.stderr}`);
      console.log(`  [§1] spec --json WrapInt32 (${w32.length} ops) & fmt --check Core/{Time,WrapInt32}.tt (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. GAP-003: WrapInt32 Ops, Constants, Shift Masking, & 32-bit FNV-1a
    //     Differential Parity (JS + JS --runtime-check-specs + tautc run + C99)
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_gap_w32_");
      const outJs = join(proj, "out_js");
      const outSpecJs = join(proj, "out_spec_js");
      const outC = join(proj, "out_c");
      writeProjFile(proj, "taut.toml", `[package]\nname = "gap_w32"\nversion = "0.1.0"\n`);
      writeProjFile(
        proj,
        "src/App/WrapHash.tt",
        `module App.WrapHash
realm shared
import Core.WrapInt32
import Core.Text
import Core.Array

pub export fn w32_constants() -> Array(Int) = [
  WrapInt32.to_int(WrapInt32.MIN),
  WrapInt32.to_int(WrapInt32.MAX),
  WrapInt32.to_int(Core.WrapInt32.MIN),
  WrapInt32.to_int(Core.WrapInt32.MAX),
  WrapInt32.to_int(WrapInt32.MIN - WrapInt32.from_int(1)),
  WrapInt32.to_int(WrapInt32.MAX + WrapInt32.from_int(1)),
]

pub export fn w32_from_int_roundtrip(n: Int) -> Int =
  WrapInt32.to_int(WrapInt32.from_int(n))

pub export fn w32_bitops(a: Int, b: Int) -> Array(Int) = {
  let wa = WrapInt32.from_int(a)
  let wb = WrapInt32.from_int(b)
  [
    WrapInt32.to_int(WrapInt32.not(wa)),
    WrapInt32.to_int(WrapInt32.and(wa, wb)),
    WrapInt32.to_int(WrapInt32.or(lhs: wa, rhs: wb)),
    WrapInt32.to_int(WrapInt32.xor(wa, wb)),
    WrapInt32.to_int(a |> WrapInt32.from_int |> WrapInt32.xor(wb) |> WrapInt32.not),
  ]
}

pub export fn w32_shifts_int(a: Int, s: Int) -> Array(Int) = {
  let wa = WrapInt32.from_int(a)
  [
    WrapInt32.to_int(WrapInt32.shl(wa, s)),
    WrapInt32.to_int(WrapInt32.shr(wa, s)),
    WrapInt32.to_int(WrapInt32.ushr(wa, s)),
  ]
}

pub export fn w32_shifts_wrap(a: Int, s: Int) -> Array(Int) = {
  let wa = WrapInt32.from_int(a)
  let ws = WrapInt32.from_int(s)
  [
    WrapInt32.to_int(WrapInt32.shl(wa, ws)),
    WrapInt32.to_int(WrapInt32.shr(wa, ws)),
    WrapInt32.to_int(WrapInt32.ushr(wa, ws)),
  ]
}

pub export fn fnv1a_32(input: Text) -> Int = {
  let cps = Text.scalars(input)
  let offset = WrapInt32.from_int(2166136261)
  let prime = WrapInt32.from_int(16777619)
  let h = Array.fold(cps, init: offset, step: fn(acc: WrapInt32, cp: Int) => {
    let x = WrapInt32.xor(acc, WrapInt32.from_int(cp))
    x * prime
  })
  WrapInt32.to_int(h)
}

pub export fn fnv1a_32_unsigned(input: Text) -> Int = {
  let signed = fnv1a_32(input: input)
  if signed < 0 { signed + 4294967296 } else { signed }
}

pub export fn fnv1a_32_contract_check(x: Int) -> Int
= WrapInt32.to_int(WrapInt32.xor(WrapInt32.from_int(x), WrapInt32.from_int(255)))

summary rule "fnv1a 32 contract check" for fnv1a_32_contract_check {
  result == WrapInt32.to_int(WrapInt32.xor(WrapInt32.from_int(x), WrapInt32.from_int(255)))
}
`,
      );

      // Build JS (standard) & JS (--runtime-check-specs)
      const bJs = runBin(["build", "--js", "--no-cache", proj, "--out", outJs]);
      check(bJs.status === 0, `§2 JS build failed: ${bJs.stdout}\n${bJs.stderr}`);
      const bSpecJs = runBin(["build", "--js", "--no-cache", "--runtime-check-specs", proj, "--out", outSpecJs]);
      check(bSpecJs.status === 0, `§2 JS --runtime-check-specs build failed: ${bSpecJs.stdout}\n${bSpecJs.stderr}`);

      const jsMod = await import(pathToFileURL(join(outJs, "App.WrapHash.mjs")).href);
      const specJsMod = await import(pathToFileURL(join(outSpecJs, "App.WrapHash.mjs")).href);

      const toTagged = (v: unknown): unknown => {
        if (typeof v === "number") return { k: "Int", v: String(v) };
        if (typeof v === "boolean") return { k: "Bool", v };
        if (typeof v === "string") return { k: "Text", v };
        if (Array.isArray(v)) return { k: "Array", v: v.map(toTagged) };
        throw new Error(`Unsupported interp arg: ${JSON.stringify(v)}`);
      };
      const runInterp = (fnName: string, args: unknown[]): unknown => {
        const tagged = args.map(toTagged);
        const r = runBin(["run", proj, "--fn", `App.WrapHash.${fnName}`, "--args", JSON.stringify(tagged), "--json"]);
        check(r.status === 0, `§2 tautc run ${fnName}(${JSON.stringify(args)}) failed: ${r.stdout}\n${r.stderr}`);
        const j = JSON.parse(r.stdout.trim()) as { status: string; value: unknown };
        check(j.status === "ok", `§2 tautc run ${fnName} non-ok: ${r.stdout}`);
        const unwrap = (v: any): unknown => {
          if (v && typeof v === "object") {
            if (v.k === "Int" || v.k === "Int53" || v.k === "WrapInt32" || v.k === "Int32") return Number(v.v);
            if (v.k === "Bool") return Boolean(v.v);
            if (v.k === "Array" && Array.isArray(v.v)) return v.v.map(unwrap);
          }
          return v;
        };
        return unwrap(j.value);
      };

      // Build C99 native binary (strict -Wall -Wextra -Werror + ASan/UBSan) for 3-way parity!
      const bC = runBin(["build", "--native", "--no-cache", proj, "--out", outC]);
      check(bC.status === 0, `§2 C99 native build failed: ${bC.stdout}\n${bC.stderr}`);
      const cPath = join(outC, "taut_module.c");
      check(existsSync(cPath), `§2 expected emitted C99 file ${cPath}`);
      const cBin = join(outC, "wrap_hash_san");
      const ccCheck = runCmd("cc", ["-std=c99", "-Wall", "-Wextra", "-Werror", "-O1", "-g", "-fsanitize=address,undefined", "-o", cBin, cPath]);
      check(ccCheck.status === 0, `§2 C99 ASan/UBSan compile failed: ${ccCheck.stderr}`);

      const runC99 = (fnName: string, args: unknown[]): unknown => {
        const r = runCmd(cBin, [fnName, JSON.stringify(args)]);
        check(r.status === 0, `§2 C99 ${fnName}(${JSON.stringify(args)}) failed: ${r.stdout}\n${r.stderr}`);
        const j = JSON.parse(r.stdout.trim()) as { ok?: boolean; value?: unknown };
        return "value" in j ? j.value : j;
      };

      // 2a. Constants & wraparound boundaries
      const cWant = [-2147483648, 2147483647, -2147483648, 2147483647, 2147483647, -2147483648];
      const cJs = jsMod.w32_constants();
      const cSpec = specJsMod.w32_constants();
      const cInterp = runInterp("w32_constants", []);
      const cNative = runC99("App.WrapHash.w32_constants", []);
      check(cJs.ok && JSON.stringify(cJs.value) === JSON.stringify(cWant), `§2a JS constants mismatch: ${JSON.stringify(cJs)}`);
      check(cSpec.ok && JSON.stringify(cSpec.value) === JSON.stringify(cWant), `§2a spec-JS constants mismatch`);
      check(JSON.stringify(cInterp) === JSON.stringify(cWant), `§2a interp constants mismatch: ${JSON.stringify(cInterp)}`);
      check(JSON.stringify(cNative) === JSON.stringify(cWant), `§2a C99 constants mismatch: ${JSON.stringify(cNative)}`);

      // 2b. from_int boundary round-trips (Int53 -> WrapInt32 -> Int)
      const fromCases: Array<[number, number]> = [
        [0, 0],
        [1, 1],
        [-1, -1],
        [2147483647, 2147483647],
        [-2147483648, -2147483648],
        [2147483648, -2147483648],
        [-2147483649, 2147483647],
        [2166136261, -2128831035],
        [4294967295, -1],
        [4294967296, 0],
        [9007199254740991, -1],
        [-9007199254740991, 1],
      ];
      for (const [inp, want] of fromCases) {
        const rJs = jsMod.w32_from_int_roundtrip(inp);
        const rSpec = specJsMod.w32_from_int_roundtrip(inp);
        const rInterp = runInterp("w32_from_int_roundtrip", [inp]);
        const rC = runC99("App.WrapHash.w32_from_int_roundtrip", [inp]);
        check(rJs.ok && rJs.value === want, `§2b JS from_int(${inp}) expected ${want}, got ${JSON.stringify(rJs)}`);
        check(rSpec.ok && rSpec.value === want, `§2b spec-JS from_int(${inp}) expected ${want}`);
        check(rInterp === want, `§2b interp from_int(${inp}) expected ${want}, got ${String(rInterp)}`);
        check(rC === want, `§2b C99 from_int(${inp}) expected ${want}, got ${String(rC)}`);
      }

      // 2c. Bitwise ops (`not`, `and`, `or`, `xor`, pipe)
      const bitPairs: Array<[number, number]> = [
        [0, 0],
        [-1, 0x12345678],
        [-2147483648, 2147483647],
        [0x55555555, -1431655766],
      ];
      for (const [a, b] of bitPairs) {
        const want = [~a | 0, (a & b) | 0, (a | b) | 0, (a ^ b) | 0, ~(a ^ b) | 0];
        const rJs = jsMod.w32_bitops(a, b);
        const rSpec = specJsMod.w32_bitops(a, b);
        const rInterp = runInterp("w32_bitops", [a, b]);
        const rC = runC99("App.WrapHash.w32_bitops", [a, b]);
        check(rJs.ok && JSON.stringify(rJs.value) === JSON.stringify(want), `§2c JS bitops(${a},${b}) mismatch`);
        check(rSpec.ok && JSON.stringify(rSpec.value) === JSON.stringify(want), `§2c spec-JS bitops(${a},${b}) mismatch`);
        check(JSON.stringify(rInterp) === JSON.stringify(want), `§2c interp bitops(${a},${b}) mismatch: ${JSON.stringify(rInterp)}`);
        check(JSON.stringify(rC) === JSON.stringify(want), `§2c C99 bitops(${a},${b}) mismatch: ${JSON.stringify(rC)}`);
      }

      // 2d. Shifts masked by `& 31` for BOTH `Int` and `WrapInt32` shift counts!
      const shiftValues = [0, 1, -1, -2147483648, 2147483647, 0x12345678];
      const shiftCounts = [0, 1, 7, 16, 31, 32, 33, -1, 63, 64];
      for (const a of shiftValues) {
        for (const s of shiftCounts) {
          const want = [(a << (s & 31)) | 0, (a >> (s & 31)) | 0, (a >>> (s & 31)) | 0];
          const rJsI = jsMod.w32_shifts_int(a, s);
          const rJsW = jsMod.w32_shifts_wrap(a, s);
          const rSpecI = specJsMod.w32_shifts_int(a, s);
          check(rJsI.ok && JSON.stringify(rJsI.value) === JSON.stringify(want), `§2d JS sh_int(${a},${s}) mismatch`);
          check(rJsW.ok && JSON.stringify(rJsW.value) === JSON.stringify(want), `§2d JS sh_wrap(${a},${s}) mismatch`);
          check(rSpecI.ok && JSON.stringify(rSpecI.value) === JSON.stringify(want), `§2d spec-JS sh_int(${a},${s}) mismatch`);
          if (a === -2147483648 || a === 0x12345678) {
            const rInterpI = runInterp("w32_shifts_int", [a, s]);
            const rInterpW = runInterp("w32_shifts_wrap", [a, s]);
            const rCI = runC99("App.WrapHash.w32_shifts_int", [a, s]);
            const rCW = runC99("App.WrapHash.w32_shifts_wrap", [a, s]);
            check(JSON.stringify(rInterpI) === JSON.stringify(want), `§2d interp sh_int(${a},${s}) mismatch: ${JSON.stringify(rInterpI)}`);
            check(JSON.stringify(rInterpW) === JSON.stringify(want), `§2d interp sh_wrap(${a},${s}) mismatch: ${JSON.stringify(rInterpW)}`);
            check(JSON.stringify(rCI) === JSON.stringify(want), `§2d C99 sh_int(${a},${s}) mismatch: ${JSON.stringify(rCI)}`);
            check(JSON.stringify(rCW) === JSON.stringify(want), `§2d C99 sh_wrap(${a},${s}) mismatch: ${JSON.stringify(rCW)}`);
          }
        }
      }

      // 2e. Real 32-bit FNV-1a hash vectors (standard RFC/Fowler-Noll-Vo + Spliit-like strings)
      const fnvVectors: Array<[string, number]> = [
        ["", 0x811c9dc5],
        ["a", 0xe40c292c],
        ["foobar", 0xbf9cf968],
        ["alice-expense-001", fnv1a32Js("alice-expense-001") >>> 0],
        ["group:weekend-trip-2026", fnv1a32Js("group:weekend-trip-2026") >>> 0],
        ["participant_12345", fnv1a32Js("participant_12345") >>> 0],
      ];
      for (const [text, wantUnsigned] of fnvVectors) {
        const wantSigned = wantUnsigned | 0;
        check(fnv1a32Js(text) === wantSigned, `§2e JS ref FNV-1a sanity for '${text}'`);
        const rJs = jsMod.fnv1a_32(text);
        const rJsU = jsMod.fnv1a_32_unsigned(text);
        const rSpec = specJsMod.fnv1a_32(text);
        const rInterp = runInterp("fnv1a_32", [text]);
        const rInterpU = runInterp("fnv1a_32_unsigned", [text]);
        const rC = runC99("App.WrapHash.fnv1a_32", [text]);
        const rCU = runC99("App.WrapHash.fnv1a_32_unsigned", [text]);
        check(rJs.ok && rJs.value === wantSigned, `§2e JS fnv1a_32('${text}') expected ${wantSigned}, got ${JSON.stringify(rJs)}`);
        check(rJsU.ok && rJsU.value === wantUnsigned, `§2e JS fnv1a_32_unsigned('${text}') expected ${wantUnsigned}, got ${JSON.stringify(rJsU)}`);
        check(rSpec.ok && rSpec.value === wantSigned, `§2e spec-JS fnv1a_32('${text}') expected ${wantSigned}`);
        check(rInterp === wantSigned, `§2e interp fnv1a_32('${text}') expected ${wantSigned}, got ${String(rInterp)}`);
        check(rInterpU === wantUnsigned, `§2e interp fnv1a_32_unsigned('${text}') expected ${wantUnsigned}, got ${String(rInterpU)}`);
        check(rC === wantSigned, `§2e C99 fnv1a_32('${text}') expected ${wantSigned}, got ${String(rC)}`);
        check(rCU === wantUnsigned, `§2e C99 fnv1a_32_unsigned('${text}') expected ${wantUnsigned}, got ${String(rCU)}`);
      }

      // 2f. Contract-mode WrapInt32 evaluation (`--runtime-check-specs` + `tautc run`)
      for (const x of [0, 42, -1, 2147483647, -2147483648, 2166136261]) {
        const want = ((x | 0) ^ 255) | 0;
        const rSpec = specJsMod.fnv1a_32_contract_check(x);
        const rInterp = runInterp("fnv1a_32_contract_check", [x]);
        check(rSpec.ok && rSpec.value === want, `§2f spec-JS contract_check(${x}) expected ${want}, got ${JSON.stringify(rSpec)}`);
        check(rInterp === want, `§2f interp contract_check(${x}) expected ${want}, got ${String(rInterp)}`);
      }

      console.log(`  [§2] WrapInt32 ops, constants, & 31 shifts, & FNV-1a 3-way parity (JS + spec-JS + interp + C99, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. GAP-003 Negative Typecheck Checks
    // -------------------------------------------------------------------------
    {
      const negCases: Array<[string, string, string]> = [
        [
          "Core.WrapInt32 without import",
          `module App.Neg\nrealm shared\npub fn f(n: Int) -> WrapInt32 = Core.WrapInt32.from_int(n)\n`,
          "UnknownConstructor",
        ],
        [
          "Unknown WrapInt32 member",
          `module App.Neg\nrealm shared\nimport Core.WrapInt32\npub fn f(x: WrapInt32) -> WrapInt32 = WrapInt32.bogus(x)\n`,
          "UnknownField",
        ],
        [
          "WrapInt32.shl non-numeric shift",
          `module App.Neg\nrealm shared\nimport Core.WrapInt32\npub fn f(x: WrapInt32) -> WrapInt32 = WrapInt32.shl(x, "3")\n`,
          "TypeMismatch",
        ],
        [
          "WrapInt32.from_int rejects WrapInt32",
          `module App.Neg\nrealm shared\nimport Core.WrapInt32\npub fn f(x: WrapInt32) -> WrapInt32 = WrapInt32.from_int(x)\n`,
          "TypeMismatch",
        ],
      ];
      for (const [label, src, code] of negCases) {
        const np = mkTmp("taut_gap_w32_neg_");
        writeProjFile(np, "taut.toml", `[package]\nname = "neg"\nversion = "0.1.0"\n`);
        writeProjFile(np, "src/App/Neg.tt", src);
        const r = runBin(["check", "--json", np]);
        check(r.status !== 0, `§3 ${label}: expected check failure`);
        check(r.stdout.includes(code), `§3 ${label}: expected '${code}', got ${r.stdout}`);
      }
      console.log(`  [§3] WrapInt32 negative typecheck checks (${negCases.length} cases, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. GAP-002: Core.Time.days_from_civil Monotonicity Lemma (Z3 + Runtime)
    // -------------------------------------------------------------------------
    {
      const timeRaw = readFileSync(join(STD_DIR, "Core/Time.tt"), "utf8");
      const timeRenamed = timeRaw.replace(/^module Core\.Time$/m, "module Verify.CoreTime");

      // 4a. Pure L3 calendar slice of Core.Time: 100% bare Z3 Proved, 0 unproven, 0 ProvedModulo!
      const pureMarker = "-- Pure Deterministic ISO-8601 UTC Formatting & Parsing";
      check(timeRenamed.includes(pureMarker), `§4a expected formatting marker in Core/Time.tt`);
      const pureSlice = timeRenamed.slice(0, timeRenamed.indexOf(pureMarker));
      const pureDir = mkTmp("taut_gap_time_pure_");
      writeProjFile(pureDir, "src/Verify/CoreTime.tt", pureSlice);
      lockContracts(bin, pureDir, stdFlags);
      const vPure = runBin(["verify", ...verifyCiFlags, "--no-cache", "--json", pureDir]);
      check(vPure.status === 0, `§4a pure Core.Time verify failed: ${vPure.stdout}\n${vPure.stderr}`);
      const vPureJson = JSON.parse(vPure.stdout.trim()).report as {
        allProved: boolean;
        z3Version: string;
        zombieZ3?: number;
        modules: Array<{
          functions: Array<{
            fnName: string;
            status: string;
            vcs: Array<{ passed: boolean }>;
          }>;
        }>;
      };
      check(vPureJson.z3Version.includes("Z3"), `§4a expected Z3 version, got ${vPureJson.z3Version}`);
      check(vPureJson.allProved === true, `§4a expected allProved=true`);
      check((vPureJson.zombieZ3 ?? 0) === 0, `§4a expected zombieZ3=0, got ${vPureJson.zombieZ3}`);
      const pureFns = vPureJson.modules[0]?.functions ?? [];
      check(pureFns.length >= 25, `§4a expected >= 25 proved functions in pure Core.Time slice, got ${pureFns.length}`);
      for (const f of pureFns) {
        check(f.status === "Proved", `§4a Core.Time.${f.fnName} must be bare Proved (0 ProvedModulo/Unknown), got ${f.status}`);
        check(f.vcs.every((v) => v.passed), `§4a Core.Time.${f.fnName} has failed VC`);
      }
      const pureNames = new Set(pureFns.map((f) => f.fnName));
      for (const reqFn of [
        "days_in_month",
        "days_from_civil_spec",
        "days_from_civil",
        "civil_date_lt",
        "civil_date_le",
        "lemma_days_from_civil_monotone",
        "to_utc_parts",
        "from_utc_parts",
      ]) {
        check(pureNames.has(reqFn), `§4a missing proved function '${reqFn}' in Core.Time`);
      }

      // 4b. Cross-module L3 caller proving calendar date ordering via `use_lemma(..., lemma_days_from_civil_monotone)`
      const xmodProj = mkTmp("taut_gap_time_xmod_");
      writeProjFile(xmodProj, "taut.toml", `[package]\nname = "time_xmod"\nversion = "0.1.0"\n`);
      const calTimeSrc = pureSlice.replace(/^module Verify\.CoreTime$/m, "module Cal.Time");
      writeProjFile(xmodProj, "src/Cal/Time.tt", calTimeSrc);
      writeProjFile(
        xmodProj,
        "src/App/DateOrder.tt",
        `module App.DateOrder
realm shared
import Cal.Time

pub export fn prove_strict_lt(
  y1: Int,
  m1: Int,
  d1: Int,
  y2: Int,
  m2: Int,
  d2: Int,
) -> Bool
  requires y1 >= 0 && y1 <= 9999 && m1 >= 1 && m1 <= 12 && d1 >= 1 && d1 <= Cal.Time.days_in_month(year: y1, month: m1)
  requires y2 >= 0 && y2 <= 9999 && m2 >= 1 && m2 <= 12 && d2 >= 1 && d2 <= Cal.Time.days_in_month(year: y2, month: m2)
  requires Cal.Time.civil_date_lt(y1: y1, m1: m1, d1: d1, y2: y2, m2: m2, d2: d2)
= {
  use_lemma(Cal.Time.lemma_days_from_civil_monotone, y1: y1, m1: m1, d1: d1, y2: y2, m2: m2, d2: d2)
  Cal.Time.days_from_civil(year: y1, month: m1, day: d1) < Cal.Time.days_from_civil(year: y2, month: m2, day: d2)
}

pub export fn prove_le(
  y1: Int,
  m1: Int,
  d1: Int,
  y2: Int,
  m2: Int,
  d2: Int,
) -> Bool
  requires y1 >= 0 && y1 <= 9999 && m1 >= 1 && m1 <= 12 && d1 >= 1 && d1 <= Cal.Time.days_in_month(year: y1, month: m1)
  requires y2 >= 0 && y2 <= 9999 && m2 >= 1 && m2 <= 12 && d2 >= 1 && d2 <= Cal.Time.days_in_month(year: y2, month: m2)
  requires Cal.Time.civil_date_le(y1: y1, m1: m1, d1: d1, y2: y2, m2: m2, d2: d2)
= {
  use_lemma(Cal.Time.lemma_days_from_civil_monotone(y1: y1, m1: m1, d1: d1, y2: y2, m2: m2, d2: d2))
  Cal.Time.days_from_civil(year: y1, month: m1, day: d1) <= Cal.Time.days_from_civil(year: y2, month: m2, day: d2)
}

pub export fn prove_next_day_gt(
  y: Int,
  m: Int,
  d: Int,
) -> Bool
  requires y >= 0 && y <= 9999 && m >= 1 && m <= 12 && d >= 1 && d < Cal.Time.days_in_month(year: y, month: m)
= {
  use_lemma(Cal.Time.lemma_days_from_civil_monotone(y1: y, m1: m, d1: d, y2: y, m2: m, d2: d + 1))
  Cal.Time.days_from_civil(year: y, month: m, day: d) < Cal.Time.days_from_civil(year: y, month: m, day: d + 1)
}

pub export fn prove_year_rollover(y: Int) -> Bool
  requires y >= 0 && y < 9999
= {
  use_lemma(Cal.Time.lemma_days_from_civil_monotone(y1: y, m1: 12, d1: 31, y2: y + 1, m2: 1, d2: 1))
  Cal.Time.days_from_civil(year: y, month: 12, day: 31) < Cal.Time.days_from_civil(year: y + 1, month: 1, day: 1)
}

pub export fn prove_feb_leap_rollover(y: Int) -> Bool
  requires y >= 0 && y <= 9999
  requires Cal.Time.is_leap_year(year: y)
= {
  use_lemma(Cal.Time.lemma_days_from_civil_monotone(y1: y, m1: 2, d1: 28, y2: y, m2: 2, d2: 29))
  use_lemma(Cal.Time.lemma_days_from_civil_monotone(y1: y, m1: 2, d1: 29, y2: y, m2: 3, d2: 1))
  Cal.Time.days_from_civil(year: y, month: 2, day: 28) < Cal.Time.days_from_civil(year: y, month: 2, day: 29) && Cal.Time.days_from_civil(year: y, month: 2, day: 29) < Cal.Time.days_from_civil(year: y, month: 3, day: 1)
}

summary rule "prove strict lt" for prove_strict_lt {
  result == true
}

summary rule "prove le" for prove_le {
  result == true
}

summary rule "prove next day gt" for prove_next_day_gt {
  result == true
}

summary rule "prove year rollover" for prove_year_rollover {
  result == true
}

summary rule "prove feb leap rollover" for prove_feb_leap_rollover {
  result == true
}
`,
      );
      lockContracts(bin, xmodProj, stdFlags);
      const vXmod = runBin(["verify", ...verifyCiFlags, "--no-cache", "--json", xmodProj]);
      check(vXmod.status === 0, `§4b cross-module DateOrder verify failed: ${vXmod.stdout}\n${vXmod.stderr}`);
      const vXmodJson = JSON.parse(vXmod.stdout.trim()).report as {
        allProved: boolean;
        zombieZ3?: number;
        modules: Array<{ module: string; functions: Array<{ fnName: string; status: string }> }>;
      };
      check(vXmodJson.allProved === true, `§4b cross-module DateOrder allProved must be true`);
      check((vXmodJson.zombieZ3 ?? 0) === 0, `§4b expected zombieZ3=0, got ${vXmodJson.zombieZ3}`);
      for (const m of vXmodJson.modules) {
        for (const f of m.functions) {
          check(f.status === "Proved", `§4b ${m.module}.${f.fnName} must be bare Proved, got ${f.status}`);
        }
      }

      // 4c. Runtime execution of `Core.Time.{civil_date_lt, civil_date_le, days_from_civil}` via JS & `tautc run`
      const rtProj = mkTmp("taut_gap_time_rt_");
      const rtOut = join(rtProj, "out");
      writeProjFile(rtProj, "taut.toml", `[package]\nname = "time_rt"\nversion = "0.1.0"\n`);
      writeProjFile(
        rtProj,
        "src/App/TimeRt.tt",
        `module App.TimeRt
realm shared
import Core.Time

pub export fn check_pair(y1: Int, m1: Int, d1: Int, y2: Int, m2: Int, d2: Int) -> Array(Bool) = [
  Core.Time.civil_date_lt(y1: y1, m1: m1, d1: d1, y2: y2, m2: m2, d2: d2),
  Core.Time.civil_date_le(y1: y1, m1: m1, d1: d1, y2: y2, m2: m2, d2: d2),
  Core.Time.days_from_civil(year: y1, month: m1, day: d1) < Core.Time.days_from_civil(year: y2, month: m2, day: d2),
  Core.Time.days_from_civil(year: y1, month: m1, day: d1) <= Core.Time.days_from_civil(year: y2, month: m2, day: d2),
]
`,
      );
      const bRt = runBin(["build", "--js", "--no-cache", rtProj, "--out", rtOut]);
      check(bRt.status === 0, `§4c TimeRt JS build failed: ${bRt.stdout}\n${bRt.stderr}`);
      const rtMod = await import(pathToFileURL(join(rtOut, "App.TimeRt.mjs")).href);
      const datePairs: Array<[number, number, number, number, number, number, boolean, boolean]> = [
        [0, 1, 1, 0, 1, 1, false, true],
        [0, 1, 1, 9999, 12, 31, true, true],
        [1900, 2, 28, 1900, 3, 1, true, true],
        [2000, 2, 28, 2000, 2, 29, true, true],
        [2000, 2, 29, 2000, 3, 1, true, true],
        [2024, 12, 31, 2025, 1, 1, true, true],
        [2025, 1, 1, 2024, 12, 31, false, false],
      ];
      for (const [y1, m1, d1, y2, m2, d2, wantLt, wantLe] of datePairs) {
        const res = rtMod.check_pair(y1, m1, d1, y2, m2, d2);
        const want = [wantLt, wantLe, wantLt, wantLe];
        check(res.ok && JSON.stringify(res.value) === JSON.stringify(want), `§4c JS check_pair(${y1}-${m1}-${d1}, ${y2}-${m2}-${d2}) mismatch: ${JSON.stringify(res)}`);
      }
      console.log(`  [§4] Core.Time.lemma_days_from_civil_monotone bare Z3 Proved (${pureFns.length} pure fns + 5 cross-mod callers, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §5. Post-Merge Integrated L3 Z3 Verification:
    //     5a. Real `Core.WrapInt32` (`from_int,to_int,xor,and,or,not,shl,shr,ushr,MIN,MAX`)
    //         32-bit FNV-1a step + bitwise identities (100% bare Proved) + Refuted false ensures
    //     5b. Cross-module L3 caller using `use_lemma(Core.Time.lemma_days_from_civil_monotone, ...)`
    //         directly against PINNED `Core.Time` (bare Proved, NOT Unknown, 0 unverifiedDeps)
    // -------------------------------------------------------------------------
    {
      // 5a. Positive L3 Core.WrapInt32 Z3 proofs (no --allow-unpinned-std!)
      const w32L3Proj = mkTmp("taut_gap_w32_l3_");
      writeProjFile(w32L3Proj, "taut.toml", `[package]\nname = "w32_l3_verify"\nversion = "0.1.0"\n`);
      writeProjFile(
        w32L3Proj,
        "src/App/WrapL3.tt",
        `module App.WrapL3
realm shared
import Core.WrapInt32

pub export fn fnv1a_step(acc: WrapInt32, cp: Int) -> WrapInt32
  uses {}
= WrapInt32.xor(acc, WrapInt32.from_int(cp)) * WrapInt32.from_int(16777619)

pub export fn fnv1a_step_a() -> Int
  uses {}
= WrapInt32.to_int(fnv1a_step(acc: WrapInt32.from_int(2166136261), cp: 97))

pub export fn to_int_in_min_max(x: WrapInt32) -> Int
  uses {}
= WrapInt32.to_int(x)

pub export fn bitwise_identities(a: WrapInt32, b: WrapInt32) -> Bool
  uses {}
= {
  let neg1: WrapInt32 = -1
  let xor_zero = WrapInt32.xor(a, a) == WrapInt32.from_int(0)
  let de_morgan = WrapInt32.not(WrapInt32.and(a, b)) == WrapInt32.or(WrapInt32.not(a), WrapInt32.not(b))
  let shl_mask = WrapInt32.shl(WrapInt32.from_int(1), 33) == WrapInt32.from_int(2)
  let ushr_min = WrapInt32.to_int(WrapInt32.ushr(WrapInt32.MIN, 31)) == 1
  let shr_min = WrapInt32.to_int(WrapInt32.shr(WrapInt32.MIN, 31)) == -1
  let bounds = WrapInt32.to_int(WrapInt32.MIN) == -2147483648 && WrapInt32.to_int(WrapInt32.MAX) == 2147483647 && WrapInt32.to_int(neg1) == -1
  xor_zero && de_morgan && shl_mask && ushr_min && shr_min && bounds
}

summary rule "fnv1a step" for fnv1a_step {
  result == WrapInt32.xor(acc, WrapInt32.from_int(cp)) * WrapInt32.from_int(16777619)
}

summary rule "fnv1a step a" for fnv1a_step_a {
  result == -468965076
}

summary rule "to int in min max" for to_int_in_min_max {
  result >= WrapInt32.to_int(WrapInt32.MIN) && result <= WrapInt32.to_int(WrapInt32.MAX)
}

summary rule "bitwise identities" for bitwise_identities {
  result == true
}
`,
      );
      lockContracts(bin, w32L3Proj, ["--std-dir", STD_DIR]);
      const vW32 = runCmd(bin, ["--std-dir", STD_DIR, "verify", "--ci", "--no-cache", "--json", w32L3Proj]);
      check(vW32.status === 0, `§5a WrapL3 verify --ci failed: ${vW32.stdout}\n${vW32.stderr}`);
      const vW32Json = JSON.parse(vW32.stdout.trim()).report as {
        allProved: boolean;
        zombieZ3?: number;
        modules: Array<{
          module: string;
          functions: Array<{
            fnName: string;
            status: string;
            unverifiedDeps?: string[];
            vcs: Array<{ passed: boolean }>;
          }>;
        }>;
      };
      check(vW32Json.allProved === true, `§5a WrapL3 allProved must be true`);
      check((vW32Json.zombieZ3 ?? 0) === 0, `§5a expected zombieZ3=0, got ${vW32Json.zombieZ3}`);
      const w32Mod = vW32Json.modules.find((m) => m.module === "App.WrapL3");
      check(w32Mod !== undefined && w32Mod.functions.length === 4, `§5a expected 4 functions in App.WrapL3`);
      for (const f of w32Mod?.functions ?? []) {
        check(f.status === "Proved", `§5a App.WrapL3.${f.fnName} must be bare Proved (0 ProvedModulo/Unknown), got ${f.status}`);
        check((f.unverifiedDeps ?? []).length === 0, `§5a App.WrapL3.${f.fnName} expected 0 unverifiedDeps, got ${JSON.stringify(f.unverifiedDeps)}`);
        check(f.vcs.every((v) => v.passed), `§5a App.WrapL3.${f.fnName} has failed VC`);
      }

      // 5a-neg. Refutes false WrapInt32 postconditions (incl. MIN/negative-literal soundness checks)
      const w32BadProj = mkTmp("taut_gap_w32_l3_bad_");
      writeProjFile(w32BadProj, "taut.toml", `[package]\nname = "w32_l3_bad"\nversion = "0.1.0"\n`);
      writeProjFile(
        w32BadProj,
        "src/App/WrapBad.tt",
        `module App.WrapBad
realm shared
import Core.WrapInt32

pub export fn bad_ushr_eq_shr(x: WrapInt32) -> Bool
  uses {}
= WrapInt32.ushr(x, 1) == WrapInt32.shr(x, 1)

pub export fn bad_fnv_const() -> Int
  uses {}
= WrapInt32.to_int(WrapInt32.xor(WrapInt32.from_int(2166136261), WrapInt32.from_int(97)) * WrapInt32.from_int(16777619))

pub export fn bad_min_is_zero() -> Bool
  uses {}
= WrapInt32.to_int(WrapInt32.MIN) == 0

pub export fn bad_neg_lit_is_zero() -> Bool
  uses {}
= {
  let x: WrapInt32 = -1
  WrapInt32.to_int(x) == 0
}

summary rule "bad ushr eq shr" for bad_ushr_eq_shr {
  result == true
}

summary rule "bad fnv const" for bad_fnv_const {
  result == 0
}

summary rule "bad min is zero" for bad_min_is_zero {
  result == true
}

summary rule "bad neg lit is zero" for bad_neg_lit_is_zero {
  result == true
}
`,
      );
      lockContracts(bin, w32BadProj, ["--std-dir", STD_DIR]);
      const vW32Bad = runCmd(bin, ["--std-dir", STD_DIR, "verify", "--ci", "--no-cache", "--json", w32BadProj]);
      check(vW32Bad.status !== 0, `§5a-neg false WrapInt32 postcondition must fail verify --ci`);
      const vW32BadJson = JSON.parse(vW32Bad.stdout.trim()).report as {
        allProved: boolean;
        modules: Array<{ module: string; functions: Array<{ fnName: string; status: string }> }>;
      };
      check(vW32BadJson.allProved === false, `§5a-neg allProved must be false`);
      const badMod = vW32BadJson.modules.find((m) => m.module === "App.WrapBad");
      for (const fnName of ["bad_ushr_eq_shr", "bad_fnv_const", "bad_min_is_zero", "bad_neg_lit_is_zero"]) {
        const f = badMod?.functions.find((x) => x.fnName === fnName);
        check(f?.status === "Refuted", `§5a-neg App.WrapBad.${fnName} must be Refuted, got ${f?.status}`);
      }

      // 5b. Cross-module L3 caller using `use_lemma(Core.Time.lemma_days_from_civil_monotone, ...)`
      //     directly against pinned `Core.Time` (must be bare Proved with unverifiedDeps: [])!
      const pinnedTimeProj = mkTmp("taut_gap_pinned_time_");
      writeProjFile(pinnedTimeProj, "taut.toml", `[package]\nname = "pinned_time_caller"\nversion = "0.1.0"\n`);
      writeProjFile(
        pinnedTimeProj,
        "src/App/PinnedTimeOrder.tt",
        `module App.PinnedTimeOrder
realm shared
import Core.Time

pub export fn pinned_strict_lt(
  y1: Int,
  m1: Int,
  d1: Int,
  y2: Int,
  m2: Int,
  d2: Int,
) -> Bool
  uses {}
  requires y1 >= 0 && y1 <= 9999 && m1 >= 1 && m1 <= 12 && d1 >= 1 && d1 <= Core.Time.days_in_month(year: y1, month: m1)
  requires y2 >= 0 && y2 <= 9999 && m2 >= 1 && m2 <= 12 && d2 >= 1 && d2 <= Core.Time.days_in_month(year: y2, month: m2)
  requires Core.Time.civil_date_lt(y1: y1, m1: m1, d1: d1, y2: y2, m2: m2, d2: d2)
= {
  use_lemma(Core.Time.lemma_days_from_civil_monotone, y1: y1, m1: m1, d1: d1, y2: y2, m2: m2, d2: d2)
  Core.Time.days_from_civil(year: y1, month: m1, day: d1) < Core.Time.days_from_civil(year: y2, month: m2, day: d2)
}

pub export fn pinned_le(
  y1: Int,
  m1: Int,
  d1: Int,
  y2: Int,
  m2: Int,
  d2: Int,
) -> Bool
  uses {}
  requires y1 >= 0 && y1 <= 9999 && m1 >= 1 && m1 <= 12 && d1 >= 1 && d1 <= Core.Time.days_in_month(year: y1, month: m1)
  requires y2 >= 0 && y2 <= 9999 && m2 >= 1 && m2 <= 12 && d2 >= 1 && d2 <= Core.Time.days_in_month(year: y2, month: m2)
  requires Core.Time.civil_date_le(y1: y1, m1: m1, d1: d1, y2: y2, m2: m2, d2: d2)
= {
  use_lemma(Core.Time.lemma_days_from_civil_monotone(y1: y1, m1: m1, d1: d1, y2: y2, m2: m2, d2: d2))
  Core.Time.days_from_civil(year: y1, month: m1, day: d1) <= Core.Time.days_from_civil(year: y2, month: m2, day: d2)
}

pub export fn pinned_next_day(y: Int, m: Int, d: Int) -> Bool
  uses {}
  requires y >= 0 && y <= 9999 && m >= 1 && m <= 12 && d >= 1 && d < Core.Time.days_in_month(year: y, month: m)
= {
  use_lemma(Core.Time.lemma_days_from_civil_monotone(y1: y, m1: m, d1: d, y2: y, m2: m, d2: d + 1))
  Core.Time.days_from_civil(year: y, month: m, day: d) < Core.Time.days_from_civil(year: y, month: m, day: d + 1)
}

summary rule "pinned strict lt" for pinned_strict_lt {
  result == true
}

summary rule "pinned le" for pinned_le {
  result == true
}

summary rule "pinned next day" for pinned_next_day {
  result == true
}
`,
      );
      lockContracts(bin, pinnedTimeProj, ["--std-dir", STD_DIR]);
      const vPinned = runCmd(bin, ["--std-dir", STD_DIR, "verify", "--ci", "--no-cache", "--json", pinnedTimeProj]);
      check(vPinned.status === 0, `§5b PinnedTimeOrder verify --ci failed: ${vPinned.stdout}\n${vPinned.stderr}`);
      const vPinnedJson = JSON.parse(vPinned.stdout.trim()).report as {
        allProved: boolean;
        zombieZ3?: number;
        modules: Array<{
          module: string;
          functions: Array<{
            fnName: string;
            status: string;
            unverifiedDeps?: string[];
            vcs: Array<{ passed: boolean }>;
          }>;
        }>;
      };
      check(vPinnedJson.allProved === true, `§5b PinnedTimeOrder allProved must be true`);
      check((vPinnedJson.zombieZ3 ?? 0) === 0, `§5b expected zombieZ3=0, got ${vPinnedJson.zombieZ3}`);
      const pMod = vPinnedJson.modules.find((m) => m.module === "App.PinnedTimeOrder");
      check(pMod !== undefined && pMod.functions.length === 3, `§5b expected 3 functions in App.PinnedTimeOrder`);
      for (const f of pMod?.functions ?? []) {
        check(f.status === "Proved", `§5b App.PinnedTimeOrder.${f.fnName} must be bare Proved (NOT Unknown), got ${f.status}`);
        check(
          Array.isArray(f.unverifiedDeps) ? f.unverifiedDeps.length === 0 : true,
          `§5b App.PinnedTimeOrder.${f.fnName} expected unverifiedDeps: [], got ${JSON.stringify(f.unverifiedDeps)}`,
        );
        check(f.vcs.every((v) => v.passed), `§5b App.PinnedTimeOrder.${f.fnName} has failed VC`);
      }
      console.log(`  [§5] Post-merge integrated L3 Core.WrapInt32 (Proved + Refuted) & pinned Core.Time use_lemma (Proved, 0 unverifiedDeps, ${engine}): OK`);
    }

    const z3After = countTestZ3();
    const zombieZ3 = Math.max(0, z3After - z3Before);
    check(zombieZ3 === 0, `Expected zombieZ3=0, found ${zombieZ3}`);
    console.log(`PASS diff_gap_wrap32_time (${passed} checks, zombieZ3=${zombieZ3}, ${engine})`);
  } finally {
    for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
