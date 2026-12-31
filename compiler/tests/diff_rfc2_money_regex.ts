/**
 * Taut RFC-0002 Tier-2 First-Party Packages — `taut-money` & `taut-regex`
 * Verification, Dual-Engine Functional/Property, Adversarial ReDoS, and JS/C99/Wasm Parity Suite
 * (`diff_rfc2_money_regex.ts`)
 *
 * Verifies on BOTH Bun (1.4.5) and Node (v26.15.1):
 *   §1. `tautc fmt --check` & `tautc check` on `packages/taut-money` and `packages/taut-regex`,
 *       plus `tautc verify --ci --no-cache --json` on `packages/taut-money` (100% bare `Proved`,
 *       0 unproven, 0 `ProvedModulo`) and `packages/taut-regex/src/Regex/Limits.tt` (100% bare `Proved`).
 *   §2. Genuine consumer Taut project importing BOTH `taut-money` and `taut-regex` via
 *       `taut.toml [dependencies]` passes `tautc check`, `tautc verify --ci --no-cache` on its
 *       proof consumer module, and compiles + runs end-to-end on Bun & Node.
 *   §3. `taut-money` functional & property suite (`Money.Allocate` even/bps/percent/Hamilton
 *       conservation, fairness, deterministic tie-breaking, HalfEven tax, capped discounts;
 *       `Money.Ledger` double-entry balance, zero-delta conservation, overflow checks).
 *   §4. `taut-money` native C99 (`tautc build --native`, `-std=c99 -Wall -Wextra -Werror` +
 *       ASan/UBSan + Perceus `allocs == frees`) AND standalone WebAssembly 1.0 MVP
 *       (`tautc build --wasm --verified --opt` + `clang --target=wasm32 -Werror`) 3-way parity!
 *   §5. `taut-regex` 100% pure `.tt` Thompson two-list NFA suite: RE2 feature matrix, `BitSet512`
 *       (> 50 states), leftmost-longest `find_first`, safety-cap & forbidden-feature `RegexError`s,
 *       adversarial ReDoS `(a+)+$` on `"a".repeat(100_000) + "!"` (`< 50 ms` on BOTH Bun & Node!),
 *       and JS vs native C99 (ASan/UBSan, 0 RC leaks) differential parity.
 *   §6. Process hygiene: `zombieZ3 === 0`.
 *
 * Usage:
 *   bun run compiler/tests/diff_rfc2_money_regex.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_rfc2_money_regex.ts [--bin <path-to-tautc>]
 */

import { lockedModule } from "./rulesV1.ts";
import { countTestZ3 as countLiveZ3 } from "./helpers/process_leaks.ts";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const STD_DIR = resolve(REPO_ROOT, "std");

const PKG_MONEY = resolve(REPO_ROOT, "packages/taut-money");
const PKG_REGEX = resolve(REPO_ROOT, "packages/taut-regex");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const ENGINE = isBun
  ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}`
  : `Node ${process.version}`;

let passed = 0;
let failed = 0;
const temps: string[] = [];

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL (${ENGINE}): ${msg}`);
  }
}

function mkTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
}

function resolveBin(): string {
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
  ]) {
    if (existsSync(cand)) return cand;
  }
  const out = resolve(COMPILER_DIR, ".blood/bin/tautc");
  mkdirSync(dirname(out), { recursive: true });
  const br = spawnSync(
    "blood",
    ["build", "--release", "--opt", "3", "--lto", "thin", "taut_driver.main", "-o", out],
    { cwd: COMPILER_DIR, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (br.status !== 0 || !existsSync(out)) {
    throw new Error(`blood build failed: ${br.stdout}\n${br.stderr}`);
  }
  return out;
}

/**
 * Returns `STD_DIR` directly when all files match `std/manifest.json`.
 * If running mid-Stage-0 while another branch temporarily updated `std/Std/*` ahead of
 * manifest re-pinning, materializes a temp pinned `std` directory from git history so
 * strict `--ci` verification runs with zero `--allow-unpinned-std` bypasses.
 */
function resolvePinnedStd(baseTmp: string): string {
  const manifestPath = join(STD_DIR, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    files: Array<{ path: string; sha256: string }>;
  };
  let allMatch = true;
  for (const entry of manifest.files) {
    const p = join(STD_DIR, entry.path);
    if (!existsSync(p)) {
      allMatch = false;
      break;
    }
    const h = createHash("sha256").update(readFileSync(p)).digest("hex");
    if (h !== entry.sha256) {
      allMatch = false;
      break;
    }
  }
  if (allMatch) return STD_DIR;

  const pinStd = join(baseTmp, "pin_std");
  mkdirSync(pinStd, { recursive: true });
  cpSync(manifestPath, join(pinStd, "manifest.json"));
  for (const entry of manifest.files) {
    const dst = join(pinStd, entry.path);
    mkdirSync(dirname(dst), { recursive: true });
    const livePath = join(STD_DIR, entry.path);
    const liveBuf = existsSync(livePath) ? readFileSync(livePath) : null;
    if (liveBuf && createHash("sha256").update(liveBuf).digest("hex") === entry.sha256) {
      writeFileSync(dst, liveBuf);
      continue;
    }
    const revList = spawnSync("git", ["rev-list", "-n", "20", "HEAD", "--", `std/${entry.path}`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    const commits = revList.status === 0 ? revList.stdout.trim().split(/\s+/).filter(Boolean) : [];
    let matched: Buffer | null = null;
    for (const sha of commits) {
      const blob = spawnSync("git", ["show", `${sha}:std/${entry.path}`], {
        cwd: REPO_ROOT,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (blob.status === 0 && blob.stdout) {
        if (createHash("sha256").update(blob.stdout).digest("hex") === entry.sha256) {
          matched = blob.stdout;
          break;
        }
      }
    }
    if (!matched) {
      throw new Error(`Could not resolve pinned std file ${entry.path} (${entry.sha256})`);
    }
    writeFileSync(dst, matched);
  }
  return pinStd;
}

function runTautc(bin: string, stdDir: string, args: string[], cwd?: string) {
  const fullArgs = args[0] === "fmt" ? args : ["--std-dir", stdDir, ...args];
  const r = spawnSync(bin, fullArgs, {
    cwd: cwd ?? REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, signal: r.signal, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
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
  const rW2 = spawnSync("cc", ["-std=c99", "-Wall", "-Wextra", "-Werror", "-O2", "-o", w2, cPath], {
    encoding: "utf8",
  });
  check(rW2.status === 0, `${name}: cc -std=c99 -Wall -Wextra -Werror -O2 failed:\n${rW2.stderr}`);
  const rSan = spawnSync(
    "cc",
    [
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
    ],
    { encoding: "utf8" },
  );
  check(rSan.status === 0, `${name}: cc ASan/UBSan failed:\n${rSan.stderr}`);
  return { w2, san };
}

function runNative(exe: string, fnName: string, args: unknown[]) {
  const r = spawnSync(exe, [fnName, JSON.stringify(args)], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (r.error) throw r.error;
  const trimmed = (r.stdout ?? "").trim();
  const parsed = trimmed.length > 0 ? JSON.parse(trimmed) : null;
  const rc = parseRcStats(r.stderr ?? "");
  return { exit: r.status ?? -1, signal: r.signal, out: parsed, stderr: r.stderr ?? "", rc };
}

function assertNoRcLeak(res: ReturnType<typeof runNative>, label: string): void {
  check(res.signal === null, `${label}: crashed with signal=${res.signal}\n${res.stderr}`);
  check(res.rc !== null, `${label}: missing TAUT_RC_STATS\n${res.stderr}`);
  if (res.rc) {
    check(
      res.rc.allocs === res.rc.frees,
      `${label}: Perceus RC leak allocs=${res.rc.allocs} != frees=${res.rc.frees}`,
    );
  }
}

function unwrapOk<T>(res: any, label: string): T {
  check(res && res.ok === true, `${label}: expected ok=true, got ${JSON.stringify(res)}`);
  return res.value as T;
}

function toPlain<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

interface VerifyJson {
  allProved: boolean;
  modules: Array<{
    module: string;
    allProved: boolean;
    functions: Array<{
      fnName: string;
      status: string;
      vcs: Array<{ id: string; passed: boolean }>;
    }>;
  }>;
}

function summarizeVerify(rep: VerifyJson): {
  modules: number;
  fns: number;
  vcs: number;
  unproven: number;
  provedModulo: number;
} {
  let fns = 0;
  let vcs = 0;
  let unproven = 0;
  let provedModulo = 0;
  for (const m of rep.modules) {
    for (const f of m.functions) {
      fns++;
      vcs += f.vcs.length;
      if (f.status === "ProvedModulo") provedModulo++;
      else if (f.status !== "Proved") unproven++;
      for (const v of f.vcs) {
        if (!v.passed) unproven++;
      }
    }
  }
  return { modules: rep.modules.length, fns, vcs, unproven, provedModulo };
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const rootTmp = mkTmp("taut_rfc2_money_regex_");
  const stdDir = resolvePinnedStd(rootTmp);
  const z3Before = countLiveZ3();
  console.log(`=== RFC-0002 Tier-2 Packages Suite: taut-money & taut-regex (${ENGINE}, bin=${bin}) ===`);

  // ===========================================================================
  // §1. `tautc fmt --check`, `tautc check`, & `tautc verify --ci --no-cache`
  // ===========================================================================
  {
    for (const [name, dir] of [
      ["taut-money", PKG_MONEY],
      ["taut-regex", PKG_REGEX],
    ] as const) {
      const fmtRes = runTautc(bin, stdDir, ["fmt", "--check", dir]);
      check(fmtRes.status === 0, `§1 ${name} fmt --check failed:\n${fmtRes.stdout}\n${fmtRes.stderr}`);

      const chkRes = runTautc(bin, stdDir, ["check", dir]);
      check(chkRes.status === 0, `§1 ${name} check failed:\n${chkRes.stdout}\n${chkRes.stderr}`);
    }

    // Verify all 3 modules in `packages/taut-money`
    const verMoney = runTautc(bin, stdDir, ["verify", "--ci", "--no-cache", "--json", PKG_MONEY]);
    check(verMoney.status === 0, `§1 taut-money verify --ci failed:\n${verMoney.stdout}\n${verMoney.stderr}`);
    const repMoney = JSON.parse(verMoney.stdout.trim()).report as VerifyJson;
    const sumMoney = summarizeVerify(repMoney);
    check(repMoney.allProved === true, `§1 taut-money allProved must be true`);
    check(sumMoney.unproven === 0, `§1 taut-money unproven must be 0, got ${sumMoney.unproven}`);
    check(sumMoney.provedModulo === 0, `§1 taut-money ProvedModulo must be 0, got ${sumMoney.provedModulo}`);
    check(
      JSON.stringify(repMoney.modules.map((m) => m.module).sort()) ===
        JSON.stringify(["Money.Allocate", "Money.Kernel", "Money.Ledger"]),
      `§1 taut-money modules mismatch: ${JSON.stringify(repMoney.modules.map((m) => m.module))}`,
    );

    // Mutant rejection regression: replacing `allocate_weighted`'s body with `= []`
    // MUST be refuted by Z3 (proves `allocate_weighted`'s postcondition is non-trivial!).
    {
      const mutDir = join(rootTmp, "money_mutant");
      mkdirSync(join(mutDir, "src/Money"), { recursive: true });
      const origAlloc = readFileSync(join(PKG_MONEY, "src/Money/Allocate.tt"), "utf8");
      const marker = "pub export fn allocate_weighted(";
      const idxStart = origAlloc.indexOf(marker);
      check(idxStart >= 0, "§1 mutant: could not locate allocate_weighted in Allocate.tt");
      const eqIdx = origAlloc.indexOf("\n= {", idxStart);
      const nextFnIdx = origAlloc.indexOf("\n}\n", eqIdx) + 2;
      check(eqIdx > idxStart && nextFnIdx > eqIdx, "§1 mutant: could not locate allocate_weighted body");
      const mutated = `${origAlloc.slice(0, eqIdx)}\n= []\n${origAlloc.slice(nextFnIdx)}`;
      writeFiles(mutDir, {
        "taut.toml": readFileSync(join(PKG_MONEY, "taut.toml"), "utf8"),
        "src/Money/Allocate.tt": origAlloc,
      });
      check(runTautc(bin, stdDir, ["lock", "--contracts", mutDir]).status === 0, "§1 lock original allocation");
      writeFileSync(join(mutDir, "src/Money/Allocate.tt"), mutated, "utf8");
      const verMut = runTautc(bin, stdDir, [
        "verify",
        "--ci",
        "--no-cache",
        "--json",
        mutDir,
      ]);
      const repMut = JSON.parse(verMut.stdout.trim()).report as VerifyJson;
      const allocMut = repMut.modules[0]?.functions.find((f) => f.fnName === "allocate_weighted");
      check(
        verMut.status !== 0 && repMut.allProved === false && allocMut?.status !== "Proved",
        `§1 mutant allocate_weighted = [] MUST be rejected by Z3, got status=${verMut.status} fn=${JSON.stringify(allocMut)}`,
      );
    }

    // Verify `Regex.Limits` in `packages/taut-regex`
    const limitsDir = lockedModule(bin, readFileSync(join(PKG_REGEX, "src/Regex/Limits.tt"), "utf8"), join(rootTmp, "limits"), stdDir);
    const verRegexLim = runTautc(bin, stdDir, [
      "verify",
      "--ci",
      "--no-cache",
      "--json",
      limitsDir,
    ]);
    check(verRegexLim.status === 0, `§1 Regex.Limits verify --ci failed:\n${verRegexLim.stdout}\n${verRegexLim.stderr}`);
    const repRegexLim = JSON.parse(verRegexLim.stdout.trim()).report as VerifyJson;
    const sumRegexLim = summarizeVerify(repRegexLim);
    check(repRegexLim.allProved === true, `§1 Regex.Limits allProved must be true`);
    check(sumRegexLim.unproven === 0 && sumRegexLim.provedModulo === 0, `§1 Regex.Limits must be 100% bare Proved`);

    console.log(
      `  [§1] fmt/check/verify --ci: taut-money=${sumMoney.modules} mods/${sumMoney.fns} fns/${sumMoney.vcs} VCs (100% bare Proved), Regex.Limits=${sumRegexLim.fns} fns/${sumRegexLim.vcs} VCs (100% bare Proved)`,
    );
  }

  // ===========================================================================
  // §2. Genuine Consumer Project Importing BOTH Packages via `taut.toml [dependencies]`
  // ===========================================================================
  {
    const proofDir = join(rootTmp, "consumer_proof");
    const consumerAppDir = join(rootTmp, "consumer_app");
    const consumerJsOut = join(rootTmp, "consumer_js");
    mkdirSync(proofDir, { recursive: true });
    mkdirSync(consumerAppDir, { recursive: true });

    const relMoneyProof = relative(proofDir, PKG_MONEY).split("\\").join("/");
    const relMoneyApp = relative(consumerAppDir, PKG_MONEY).split("\\").join("/");
    const relRegexApp = relative(consumerAppDir, PKG_REGEX).split("\\").join("/");

    // proof consumer verified via `tautc verify --ci --no-cache` importing `taut-money`
    writeFiles(proofDir, {
      "taut.toml": `[package]
name = "billing_consumer_proof"
version = "0.1.0"
edition = "2026"

[dependencies]
taut-money = { path = "${relMoneyProof}", version = "0.1.0" }
`,
      "src/App/Billing.tt": `module App.Billing
realm shared

import Core.Array
import Core.Text
import Money.Allocate
import Money.Ledger

pub export fn split_invoice_3way(
  total_cents: Int,
) -> Array(Int)
  uses {}
  requires 0 <= total_cents && total_cents <= 100_000_000_000
= Money.Allocate.split_bps_3(total: total_cents, bps0: 5_000, bps1: 3_000, bps2: 2_000)

pub export fn build_and_check_transfer(
  entry_id: Text,
  amount: Int,
) -> Bool
  uses {}
  requires !Text.is_empty(entry_id) && 0 <= amount && amount <= 100_000_000_000
= {
  let e = Money.Ledger.make_transfer_entry(entry_id: entry_id, from_account: "cash", to_account: "escrow", amount: amount)
  Money.Ledger.is_balanced(e)
}

summary rule "split invoice 3way" for split_invoice_3way {
  Array.len(result) == 3 && result[0] + result[1] + result[2] == total_cents
}

summary rule "build and check transfer" for build_and_check_transfer {
  result == true
}
`,
    });

    for (const mode of ["--deps", "--contracts"]) {
      const lock = runTautc(bin, stdDir, ["lock", mode, proofDir]);
      check(lock.status === 0, `§2 lock ${mode} failed: ${lock.stderr}`);
    }
    const verCons = runTautc(bin, stdDir, ["verify", "--ci", "--no-cache", "--json", proofDir]);
    check(verCons.status === 0, `§2 proof consumer verify --ci failed:\n${verCons.stdout}\n${verCons.stderr}`);
    const repCons = JSON.parse(verCons.stdout.trim()).report as VerifyJson;
    const sumCons = summarizeVerify(repCons);
    // The unused dependency module Money.Kernel is outside this proof.
    const billing = repCons.modules.find((m) => m.module === "App.Billing");
    check(billing?.allProved === true && billing.functions.length === 2 && sumCons.unproven === 0,
      "§2 both consumer functions and every checked dependency must be proved");

    // Full consumer project importing BOTH `taut-money` and `taut-regex`
    writeFiles(consumerAppDir, {
      "taut.toml": `[package]
name = "billing_consumer_app"
version = "0.1.0"
edition = "2026"

[dependencies]
taut-money = { path = "${relMoneyApp}", version = "0.1.0" }
taut-regex = { path = "${relRegexApp}", version = "0.1.0" }
`,
      "src/App/Checkout.tt": `module App.Checkout
realm shared

import Core.Option
import Money.Allocate
import Money.Ledger
import Regex.Limits
import Regex.Nfa

pub export fn validate_acct_and_split(
  acct: Text,
  total: Int,
  parts: Int,
) -> Array(Int)
  fails Regex.Limits.RegexError
  uses {}
  requires 0 <= total && total <= 100_000_000_000
  requires 1 <= parts && parts <= 10_000
= {
  let re = Regex.Nfa.compile(pattern: "^acct_[a-z0-9]{4,12}$")?
  if Regex.Nfa.is_match(re, input: acct) {
    Money.Allocate.split_even(total: total, parts: parts)
  } else {
    []
  }
}

pub export fn extract_and_transfer(
  memo: Text,
  amount: Int,
) -> Bool
  fails Regex.Limits.RegexError
  uses {}
  requires 0 <= amount && amount <= 100_000_000_000
= {
  let re = Regex.Nfa.compile(pattern: "TX-[0-9]{4}")?
  match Regex.Nfa.find_first(re, input: memo) {
    Core.Option.Option.Some(span) => {
      let e = Money.Ledger.make_transfer_entry(entry_id: span.text, from_account: "checking", to_account: "merchant", amount: amount)
      Money.Ledger.is_balanced(e) && Money.Ledger.net_balance_delta(e) == 0
    },
    Core.Option.Option.None => false,
  }
}
`,
    });

    const chkApp = runTautc(bin, stdDir, ["check", consumerAppDir]);
    check(chkApp.status === 0, `§2 consumer app check failed:\n${chkApp.stdout}\n${chkApp.stderr}`);
    const bldApp = runTautc(bin, stdDir, ["build", "--js", "--no-cache", consumerAppDir, "--out", consumerJsOut]);
    check(bldApp.status === 0, `§2 consumer app build --js failed:\n${bldApp.stdout}\n${bldApp.stderr}`);

    const appMod = await import(pathToFileURL(join(consumerJsOut, "App.Checkout.mjs")).href + `?t=${Date.now()}`);
    const spGood = unwrapOk<number[]>(appMod.validate_acct_and_split("acct_ab12cd", 100, 3), "§2 valid acct split");
    check(JSON.stringify(spGood) === "[34,33,33]", `§2 expected [34,33,33], got ${JSON.stringify(spGood)}`);
    const spBad = unwrapOk<number[]>(appMod.validate_acct_and_split("bad acct!", 100, 3), "§2 invalid acct split");
    check(JSON.stringify(spBad) === "[]", `§2 expected [], got ${JSON.stringify(spBad)}`);
    check(
      unwrapOk<boolean>(appMod.extract_and_transfer("Invoice TX-4829 settled", 2500), "§2 extract_and_transfer match") === true,
      "§2 extract_and_transfer match must be true",
    );
    check(
      unwrapOk<boolean>(appMod.extract_and_transfer("No tx id here", 2500), "§2 extract_and_transfer miss") === false,
      "§2 extract_and_transfer miss must be false",
    );
    console.log(`  [§2] Multi-package [dependencies] consumer: verify (${sumCons.fns} fns, ${sumCons.vcs} VCs) + E2E OK`);
  }

  // ===========================================================================
  // §3. `taut-money` Functional + Property Tests (JS on Bun & Node)
  // ===========================================================================
  const moneyJsOut = join(rootTmp, "money_js");
  {
    const bld = runTautc(bin, stdDir, ["build", "--js", "--verified", "--no-cache", PKG_MONEY, "--out", moneyJsOut]);
    check(bld.status === 0, `§3 taut-money build --js --verified failed:\n${bld.stdout}\n${bld.stderr}`);

    const Alloc = await import(pathToFileURL(join(moneyJsOut, "Money.Allocate.mjs")).href + `?t=${Date.now()}`);
    const Ledger = await import(pathToFileURL(join(moneyJsOut, "Money.Ledger.mjs")).href + `?t=${Date.now()}`);

    // The public rule proves the distribution for all inputs. Exercise
    // the emitted JS facade, including its largest legal array and amount.
    for (const [total, parts, expected] of [[0, 1, [0]], [2, 3, [1, 1, 0]], [11, 3, [4, 4, 3]]] as const) {
      const shares = unwrapOk<number[]>(Alloc.split_even(total, parts), "split even");
      check(JSON.stringify(shares) === JSON.stringify(expected), `§3 split_even(${total}, ${parts})`);
    }
    const largest = unwrapOk<number[]>(Alloc.split_even(100_000_000_000, 10_000), "maximum split");
    check(largest.length === 10_000 && largest.every(x => x === 10_000_000), "§3 maximum split");

    // 3b. Fixed-denominator weighted splits (`split_bps_2`, `split_bps_3`, `split_percent_2`)
    check(JSON.stringify(unwrapOk(Alloc.split_bps_2(1, 5000, 5000), "bps2 tie")) === "[1,0]", "§3 bps2 tie -> [1,0]");
    check(JSON.stringify(unwrapOk(Alloc.split_bps_2(100, 3333, 6667), "bps2 3333/6667")) === "[33,67]", "§3 bps2 -> [33,67]");
    check(JSON.stringify(unwrapOk(Alloc.split_bps_3(100, 3333, 3333, 3334), "bps3 100")) === "[33,33,34]", "§3 bps3 -> [33,33,34]");
    check(JSON.stringify(unwrapOk(Alloc.split_bps_3(1, 3334, 3333, 3333), "bps3 tie")) === "[1,0,0]", "§3 bps3 -> [1,0,0]");
    check(JSON.stringify(unwrapOk(Alloc.split_bps_3(2, 3333, 3333, 3334), "bps3 2")) === "[1,0,1]", "§3 bps3 2 -> [1,0,1]");
    check(JSON.stringify(unwrapOk(Alloc.split_percent_2(101, 50), "pct2 tie")) === "[51,50]", "§3 pct2 -> [51,50]");

    // 3c. General N-way Hamilton largest-remainder `allocate_weighted`
    const hamiltonCases: Array<{ total: number; weights: number[]; expected?: number[] }> = [
      { total: 100, weights: [1, 1, 1], expected: [34, 33, 33] },
      { total: 2, weights: [1, 2, 1], expected: [1, 1, 0] }, // tie at rem=0.5 goes to index 0
      { total: 5, weights: [1, 1, 1, 1], expected: [2, 1, 1, 1] },
      { total: 1000, weights: [1, 2, 3, 4], expected: [100, 200, 300, 400] },
      { total: 100, weights: [3, 3, 3, 1], expected: [30, 30, 30, 10] },
      { total: 101, weights: [3, 3, 3, 1], expected: [31, 30, 30, 10] },
      { total: 0, weights: [5, 10, 15], expected: [0, 0, 0] },
      { total: 1, weights: [10, 10, 10, 10, 10], expected: [1, 0, 0, 0, 0] },
      { total: 100_000_000_000, weights: [3333, 3333, 3334] },
      { total: 98_765_432_101, weights: [17, 23, 31, 41, 53, 67, 79, 97] },
    ];
    for (const tc of hamiltonCases) {
      const got = unwrapOk<number[]>(Alloc.allocate_weighted(tc.total, tc.weights), `§3 hamilton(${tc.total})`);
      check(got.length === tc.weights.length, `§3 hamilton len mismatch`);
      const sum = got.reduce((a, b) => a + b, 0);
      check(sum === tc.total, `§3 hamilton conservation failed: sum=${sum}, expected=${tc.total}`);
      check(got.every((x) => x >= 0), `§3 hamilton non-negative failed`);
      if (tc.expected) {
        check(
          JSON.stringify(got) === JSON.stringify(tc.expected),
          `§3 hamilton mismatch for total=${tc.total} w=${JSON.stringify(tc.weights)}: got=${JSON.stringify(got)} exp=${JSON.stringify(tc.expected)}`,
        );
      }
    }

    // 3d. Tax HalfEven (banker's rounding) & Discount capped
    check(unwrapOk(Alloc.tax_half_even("0.05", "0.5000"), "tax tie even 0.02") === "0.02", "§3 HalfEven 0.025 -> 0.02");
    check(unwrapOk(Alloc.tax_half_even("0.07", "0.5000"), "tax tie even 0.04") === "0.04", "§3 HalfEven 0.035 -> 0.04");
    check(unwrapOk(Alloc.tax_half_even("19.99", "0.0825"), "tax 19.99*8.25%") === "1.65", "§3 tax 19.99@8.25% -> 1.65");
    check(unwrapOk(Alloc.discount_capped("50.00", "20.00", "15.00"), "disc cap max") === "35.00", "§3 discount capped by max");
    check(unwrapOk(Alloc.discount_capped("10.00", "20.00", "15.00"), "disc cap amt") === "0.00", "§3 discount capped by amount");
    check(unwrapOk(Alloc.discount_rate_capped("100.00", "0.2500", "20.00"), "disc rate cap") === "80.00", "§3 discount_rate_capped -> 80.00");
    check(unwrapOk(Alloc.minor_to_cents(12345), "minor_to_cents") === "123.45", "§3 minor_to_cents -> 123.45");

    // 3e. Double-entry Ledger (`Money.Ledger`)
    const entry = toPlain(
      unwrapOk<any>(Ledger.make_transfer_entry("je-1", "cash", "revenue", 5000), "§3 make_transfer_entry"),
    );
    check(unwrapOk<boolean>(Ledger.is_balanced(entry), "§3 is_balanced") === true, "§3 transfer entry must be balanced");
    check(unwrapOk<number>(Ledger.total_debits(entry), "§3 total_debits") === 5000, "§3 total_debits == 5000");
    check(unwrapOk<number>(Ledger.total_credits(entry), "§3 total_credits") === 5000, "§3 total_credits == 5000");
    check(unwrapOk<number>(Ledger.net_balance_delta(entry), "§3 net_balance_delta") === 0, "§3 net_balance_delta == 0");
    check(unwrapOk<number>(Ledger.account_delta(entry, "revenue"), "§3 acct delta rev") === 5000, "§3 revenue delta == +5000");
    check(unwrapOk<number>(Ledger.account_delta(entry, "cash"), "§3 acct delta cash") === -5000, "§3 cash delta == -5000");

    const receipt = unwrapOk<any>(Ledger.validate_balanced(entry), "§3 validate_balanced ok");
    check(receipt.total_debits === 5000 && receipt.total_credits === 5000 && receipt.posting_count === 2, "§3 receipt fields");

    // Unbalanced & empty entries fail with typed `LedgerError`
    const emptyEntry = { entry_id: "je-empty", postings: [] };
    const rEmpty = Ledger.validate_balanced(emptyEntry);
    check(rEmpty.ok === false && rEmpty.error.kind === "Money.Ledger.LedgerError.EmptyEntry", `§3 empty entry error: ${JSON.stringify(rEmpty)}`);

    const unbalEntry = {
      entry_id: "je-unbal",
      postings: [
        { account_id: "a", side: "Debit", amount: 100 },
        { account_id: "b", side: "Credit", amount: 99 },
      ],
    };
    check(unwrapOk<boolean>(Ledger.is_balanced(unbalEntry), "§3 unbal is_balanced") === false, "§3 unbalanced -> false");
    check(unwrapOk<number>(Ledger.net_balance_delta(unbalEntry), "§3 unbal delta") === 1, "§3 unbalanced delta == 1");
    const rUnbal = Ledger.validate_balanced(unbalEntry);
    check(
      rUnbal.ok === false && rUnbal.error.kind === "Money.Ledger.LedgerError.UnbalancedEntry",
      `§3 unbalanced error: ${JSON.stringify(rUnbal)}`,
    );

    // Checked transfer conservation + overflow refusal
    const txOk = unwrapOk<[any, any]>(
      Ledger.apply_transfer_checked({ account_id: "alice", balance: 1000 }, { account_id: "bob", balance: 250 }, 400),
      "§3 apply_transfer_checked ok",
    );
    check(txOk[0].balance === 600 && txOk[1].balance === 650 && txOk[0].balance + txOk[1].balance === 1250, "§3 transfer conservation");

    const txOvf = Ledger.apply_transfer_checked(
      { account_id: "alice", balance: 0 },
      { account_id: "bob", balance: 1_000_000_000_000 },
      1,
    );
    check(
      txOvf.ok === false && txOvf.error.kind === "Money.Ledger.LedgerError.BalanceOverflow",
      `§3 overflow must return BalanceOverflow: ${JSON.stringify(txOvf)}`,
    );

    console.log(`  [§3] taut-money JS functional + property + ledger suite: OK`);
  }

  // ===========================================================================
  // §4. `taut-money` Native C99 (`--native`, `-Werror` + ASan/UBSan) & Standalone Wasm Parity
  // ===========================================================================
  {
    const moneyCOut = join(rootTmp, "money_c");
    const moneyWasmOut = join(rootTmp, "money_wasm");

    const bldC = runTautc(bin, stdDir, ["build", "--native", "--no-cache", PKG_MONEY, "--out", moneyCOut, "--json"]);
    check(bldC.status === 0, `§4 taut-money build --native failed:\n${bldC.stdout}\n${bldC.stderr}`);
    const { san: moneySan } = compileC99(moneyCOut, "money");

    const kernelDir = lockedModule(bin, readFileSync(join(PKG_MONEY, "src/Money/Kernel.tt"), "utf8"), join(rootTmp, "kernel"), stdDir);
    const bldWasm = runTautc(bin, stdDir, [
      "build",
      "--wasm",
      "--verified",
      "--opt",
      "--no-cache",
      kernelDir,
      "--out",
      moneyWasmOut,
      "--json",
    ]);
    check(bldWasm.status === 0, `§4 Money.Kernel build --wasm --verified --opt failed:\n${bldWasm.stdout}\n${bldWasm.stderr}`);
    const wMeta = JSON.parse(bldWasm.stdout.trim());
    check(wMeta.ok === true && wMeta.backend === "wasm" && wMeta.wasm_bytes > 100, `§4 bad wasm meta: ${bldWasm.stdout}`);
    check(!readFileSync(join(moneyWasmOut, "Money.Kernel.wasm.c"), "utf8").includes("erased"), "§4 rule evidence must not erase executable guards");

    // Verify freestanding wasm32 C99 compiles cleanly with clang -Werror
    const clangWasm = spawnSync(
      "clang",
      [
        "--target=wasm32",
        "-c",
        "-O2",
        "-Wall",
        "-Wextra",
        "-Werror",
        join(moneyWasmOut, "Money.Kernel.wasm.c"),
        "-o",
        join(moneyWasmOut, "Money.Kernel.wasm.o"),
      ],
      { encoding: "utf8" },
    );
    check(clangWasm.status === 0, `§4 clang --target=wasm32 failed:\n${clangWasm.stderr}`);

    // Load JS + Wasm modules
    const KernelJs = await import(pathToFileURL(join(moneyJsOut, "Money.Kernel.mjs")).href + `?t=${Date.now()}`);
    const AllocJs = await import(pathToFileURL(join(moneyJsOut, "Money.Allocate.mjs")).href + `?t=${Date.now()}`);
    const wasmLoader = await import(pathToFileURL(join(moneyWasmOut, "Money.Kernel.wasm.mjs")).href + `?t=${Date.now()}`);
    const wasmMod = await wasmLoader.loadWasm(readFileSync(join(moneyWasmOut, "Money.Kernel.wasm")));

    // 3-way parity: JS == C99 (ASan/UBSan + 0 RC leaks) == Standalone Wasm
    for (const [total, parts, idx] of [
      [100, 3, 0],
      [100, 3, 1],
      [100, 3, 2],
      [999_999_999, 7, 3],
      [0, 5, 0],
    ]) {
      const jsV = unwrapOk<number>(KernelJs.split_even_share(total, parts, idx), "§4 js share");
      const wV = wasmMod.split_even_share(total, parts, idx);
      const cRes = runNative(moneySan, "Money.Kernel.split_even_share", [total, parts, idx]);
      assertNoRcLeak(cRes, `§4 c99 split_even_share(${total},${parts},${idx})`);
      check(jsV === wV && jsV === cRes.out.value, `§4 3-way share parity mismatch: js=${jsV} wasm=${wV} c=${cRes.out.value}`);
    }

    for (const [sub, rate] of [
      ["19.99", "0.0825"],
      ["0.05", "0.5000"],
      ["0.07", "0.5000"],
      ["123456.78", "0.1750"],
    ]) {
      const jsTax = unwrapOk<string>(KernelJs.tax_half_even(sub, rate), "§4 js tax");
      const wTax = wasmMod.formatDecimal(wasmMod.tax_half_even(sub, rate), 2);
      const cTax = runNative(moneySan, "Money.Kernel.tax_half_even", [sub, rate]);
      assertNoRcLeak(cTax, `§4 c99 tax(${sub},${rate})`);
      const cTaxStr = typeof cTax.out.value === "number" ? cTax.out.value.toFixed(2) : String(cTax.out.value);
      check(
        jsTax === wTax && jsTax === cTaxStr,
        `§4 3-way tax parity mismatch: js=${JSON.stringify(jsTax)} wasm=${JSON.stringify(wTax)} c=${JSON.stringify(cTax.out.value)}`,
      );

      const jsTot = unwrapOk<string>(KernelJs.total_with_tax(sub, rate), "§4 js total");
      const wTot = wasmMod.formatDecimal(wasmMod.total_with_tax(sub, rate), 2);
      const cTot = runNative(moneySan, "Money.Kernel.total_with_tax", [sub, rate]);
      assertNoRcLeak(cTot, `§4 c99 total(${sub},${rate})`);
      const cTotStr = typeof cTot.out.value === "number" ? cTot.out.value.toFixed(2) : String(cTot.out.value);
      check(
        jsTot === wTot && jsTot === cTotStr,
        `§4 3-way total parity mismatch: js=${JSON.stringify(jsTot)} wasm=${JSON.stringify(wTot)} c=${JSON.stringify(cTot.out.value)}`,
      );
    }

    const sumArr = [100, 250, 350, 99999, 1];
    const jsSum = unwrapOk<number>(KernelJs.sum_minor(sumArr), "§4 js sum_minor");
    const wSum = wasmMod.sum_minor(sumArr);
    const cSum = runNative(moneySan, "Money.Kernel.sum_minor", [sumArr]);
    assertNoRcLeak(cSum, "§4 c99 sum_minor");
    check(jsSum === wSum && jsSum === cSum.out.value && jsSum === 100700, `§4 3-way sum_minor mismatch`);

    // C99 vs JS parity on `Money.Allocate` & `Money.Ledger`
    for (const [fn, args] of [
      ["Money.Allocate.split_even", [100, 3]],
      ["Money.Allocate.split_bps_3", [100, 3333, 3333, 3334]],
      ["Money.Allocate.allocate_weighted", [101, [3, 3, 3, 1]]],
      ["Money.Allocate.allocate_weighted", [2, [1, 2, 1]]],
    ] as Array<[string, unknown[]]>) {
      const shortFn = fn.split(".").pop()!;
      const jsOut = unwrapOk(AllocJs[shortFn](...args), `§4 js ${fn}`);
      const cOut = runNative(moneySan, fn, args);
      assertNoRcLeak(cOut, `§4 c99 ${fn}`);
      check(JSON.stringify(jsOut) === JSON.stringify(cOut.out.value), `§4 JS vs C99 mismatch on ${fn}`);
    }

    const cTx = runNative(moneySan, "Money.Ledger.make_transfer_entry", ["je-c99", "acct-a", "acct-b", 4200]);
    assertNoRcLeak(cTx, "§4 c99 make_transfer_entry");
    check(cTx.out.ok === true && cTx.out.value.postings.length === 2, "§4 c99 make_transfer_entry ok");

    console.log(`  [§4] taut-money 3-way JS / C99(-Werror+ASan+0-leak) / Wasm (${wMeta.wasm_bytes} B) parity: OK`);
  }

  // ===========================================================================
  // §5. `taut-regex` Pure `.tt` Thompson NFA: Features, Caps, ReDoS (< 50 ms), & JS/C99 Parity
  // ===========================================================================
  {
    const regexJsOut = join(rootTmp, "regex_js");
    const regexCOut = join(rootTmp, "regex_c");

    const bldJs = runTautc(bin, stdDir, ["build", "--js", "--no-cache", PKG_REGEX, "--out", regexJsOut]);
    check(bldJs.status === 0, `§5 taut-regex build --js failed:\n${bldJs.stdout}\n${bldJs.stderr}`);
    const bldC = runTautc(bin, stdDir, ["build", "--native", "--no-cache", PKG_REGEX, "--out", regexCOut, "--json"]);
    check(bldC.status === 0, `§5 taut-regex build --native failed:\n${bldC.stdout}\n${bldC.stderr}`);
    const { san: regexSan } = compileC99(regexCOut, "regex");

    const Regex = await import(pathToFileURL(join(regexJsOut, "Regex.Nfa.mjs")).href + `?t=${Date.now()}`);

    function compileDirect(pat: string): any {
      const r = Regex.compile(pat);
      check(r.ok === true, `§5 compile(${JSON.stringify(pat)}) failed: ${JSON.stringify(r)}`);
      return r.value;
    }

    // Direct JS boundary round-trip regression (ZERO structuredClone / JSON round-trip required!)
    {
      const reA = Regex.compile("a");
      check(reA.ok === true, `§5 direct compile("a") failed: ${JSON.stringify(reA)}`);
      const dm = Regex.is_match(reA.value, "a");
      check(dm.ok === true && dm.value === true, `§5 direct is_match(compile("a").value, "a") failed: ${JSON.stringify(dm)}`);
      const df = Regex.find_first(reA.value, "bba");
      check(
        df.ok === true && df.value.tag === "Some" && df.value.value.start === 2 && df.value.value.end === 3 && df.value.value.text === "a",
        `§5 direct find_first(compile("a").value, "bba") failed: ${JSON.stringify(df)}`,
      );
      const ds = Regex.state_count(reA.value);
      check(ds.ok === true && ds.value === 2, `§5 direct state_count failed: ${JSON.stringify(ds)}`);
      const dp = Regex.pattern_text(reA.value);
      check(dp.ok === true && dp.value === "a", `§5 direct pattern_text failed: ${JSON.stringify(dp)}`);
      // Also confirm structuredClone still works
      const dmClone = Regex.is_match(structuredClone(reA.value), "a");
      check(dmClone.ok === true && dmClone.value === true, `§5 structuredClone is_match failed: ${JSON.stringify(dmClone)}`);
    }

    // 5a. RE2 Feature Matrix (`is_match` + `find_first`)
    const matchVectors: Array<{
      pat: string;
      input: string;
      expectedMatch: boolean;
      expectedSpan?: { start: number; end: number; text: string } | null;
    }> = [
      { pat: "abc", input: "xxabcyy", expectedMatch: true, expectedSpan: { start: 2, end: 5, text: "abc" } },
      { pat: "abc", input: "ab", expectedMatch: false, expectedSpan: null },
      { pat: "^abc$", input: "abc", expectedMatch: true, expectedSpan: { start: 0, end: 3, text: "abc" } },
      { pat: "^abc$", input: "xabc", expectedMatch: false, expectedSpan: null },
      { pat: "^abc$", input: "abcx", expectedMatch: false, expectedSpan: null },
      { pat: "a.c", input: "aXc", expectedMatch: true, expectedSpan: { start: 0, end: 3, text: "aXc" } },
      { pat: "a.c", input: "a\nc", expectedMatch: false, expectedSpan: null },
      { pat: "[a-z0-9_-]+", input: "  foo_bar-42! ", expectedMatch: true, expectedSpan: { start: 2, end: 12, text: "foo_bar-42" } },
      { pat: "[^0-9]+", input: "123abc456", expectedMatch: true, expectedSpan: { start: 3, end: 6, text: "abc" } },
      { pat: "^[a-z0-9_-]+@[a-z0-9-]+\\.[a-z]{2,4}$", input: "alice_99@example.com", expectedMatch: true },
      { pat: "^[a-z0-9_-]+@[a-z0-9-]+\\.[a-z]{2,4}$", input: "alice@example.toolong", expectedMatch: false },
      { pat: "colou?r", input: "color", expectedMatch: true, expectedSpan: { start: 0, end: 5, text: "color" } },
      { pat: "colou?r", input: "colour", expectedMatch: true, expectedSpan: { start: 0, end: 6, text: "colour" } },
      { pat: "a{2,4}", input: "baaaaa", expectedMatch: true, expectedSpan: { start: 1, end: 5, text: "aaaa" } },
      { pat: "^a{3}$", input: "aa", expectedMatch: false },
      { pat: "^a{3}$", input: "aaa", expectedMatch: true },
      { pat: "^a{3,}$", input: "aaaaa", expectedMatch: true },
      { pat: "(cat|dog)s?", input: "two dogs!", expectedMatch: true, expectedSpan: { start: 4, end: 8, text: "dogs" } },
      { pat: "(?:foo|bar)+", input: "xxfoobarfooyy", expectedMatch: true, expectedSpan: { start: 2, end: 11, text: "foobarfoo" } },
      { pat: "\\d{4}-\\d{2}-\\d{2}", input: "date: 2026-12-29.", expectedMatch: true, expectedSpan: { start: 6, end: 16, text: "2026-12-29" } },
      { pat: "\\w+\\s+\\W+", input: "hello   !!!", expectedMatch: true, expectedSpan: { start: 0, end: 11, text: "hello   !!!" } },
      // Leftmost-longest semantics (`a.*z|b` on `"abz"` must prefer start=0 over earlier end=2!)
      { pat: "a.*z|b", input: "abz", expectedMatch: true, expectedSpan: { start: 0, end: 3, text: "abz" } },
      { pat: "ab|a", input: "ab", expectedMatch: true, expectedSpan: { start: 0, end: 2, text: "ab" } },
      // Empty-match & epsilon-cycle termination safety
      { pat: "(a*)*", input: "bbb", expectedMatch: true, expectedSpan: { start: 0, end: 0, text: "" } },
      { pat: "^$", input: "", expectedMatch: true, expectedSpan: { start: 0, end: 0, text: "" } },
      { pat: "^$", input: "a", expectedMatch: false, expectedSpan: null },
      // Unicode scalars
      { pat: "caf[eé]+", input: "le caféé!", expectedMatch: true, expectedSpan: { start: 3, end: 8, text: "caféé" } },
      { pat: "[😀a]+", input: "🙂😀a", expectedMatch: true, expectedSpan: { start: 1, end: 3, text: "😀a" } },
      // 511 consuming states plus the accept state. Exercise class
      // expansion and range offsets right up to the state budget.
      { pat: "[\\w\\s]{64}".repeat(7) + "[a-z]{63}", input: "a".repeat(511), expectedMatch: true },
      { pat: "a".repeat(256), input: "a".repeat(256), expectedMatch: true },
      // > 50 NFA states -> exercises general `BitSet512` engine (`61` states)
      { pat: "^a{60}$", input: "a".repeat(60), expectedMatch: true, expectedSpan: { start: 0, end: 60, text: "a".repeat(60) } },
      { pat: "^a{60}$", input: "a".repeat(59), expectedMatch: false, expectedSpan: null },
      { pat: "(ab|cd){25}", input: "x" + "abcd".repeat(12) + "ab" + "y", expectedMatch: true },
    ];

    for (const tv of matchVectors) {
      const re = compileDirect(tv.pat);
      const gotMatch = unwrapOk<boolean>(Regex.is_match(re, tv.input), `§5 is_match(${tv.pat})`);
      check(
        gotMatch === tv.expectedMatch,
        `§5 is_match(${JSON.stringify(tv.pat)}, ${JSON.stringify(tv.input.slice(0, 24))}): got=${gotMatch}, exp=${tv.expectedMatch}`,
      );
      if (tv.expectedSpan !== undefined) {
        const gotSpan = unwrapOk<any>(Regex.find_first(re, tv.input), `§5 find_first(${tv.pat})`);
        if (tv.expectedSpan === null) {
          check(gotSpan.tag === "None", `§5 find_first(${tv.pat}) expected None, got ${JSON.stringify(gotSpan)}`);
        } else {
          check(
            gotSpan.tag === "Some" &&
              gotSpan.value.start === tv.expectedSpan.start &&
              gotSpan.value.end === tv.expectedSpan.end &&
              gotSpan.value.text === tv.expectedSpan.text,
            `§5 find_first(${tv.pat}) mismatch: got=${JSON.stringify(gotSpan)}, exp=${JSON.stringify(tv.expectedSpan)}`,
          );
        }
      }
    }

    // 5b. Safety Caps & Forbidden Feature Rejection (typed `RegexError`, NEVER traps!)
    const errorVectors: Array<{ pat: string; expectedKind: string }> = [
      { pat: "a".repeat(257), expectedKind: "Regex.Limits.RegexError.PatternTooLong" },
      { pat: "a{64}".repeat(8), expectedKind: "Regex.Limits.RegexError.TooManyStates" },
      { pat: "(a{30}){20}", expectedKind: "Regex.Limits.RegexError.TooManyStates" },
      { pat: "a{65}", expectedKind: "Regex.Limits.RegexError.RepetitionTooLarge" },
      { pat: "a{1,65}", expectedKind: "Regex.Limits.RegexError.RepetitionTooLarge" },
      { pat: "a{5,3}", expectedKind: "Regex.Limits.RegexError.InvalidRepetitionBounds" },
      { pat: "(".repeat(33) + "a" + ")".repeat(33), expectedKind: "Regex.Limits.RegexError.NestingTooDeep" },
      { pat: "(a)\\1", expectedKind: "Regex.Limits.RegexError.UnsupportedFeature" },
      { pat: "\\1", expectedKind: "Regex.Limits.RegexError.UnsupportedFeature" },
      { pat: "(?=a)a", expectedKind: "Regex.Limits.RegexError.UnsupportedFeature" },
      { pat: "(?!a)b", expectedKind: "Regex.Limits.RegexError.UnsupportedFeature" },
      { pat: "(?<=a)b", expectedKind: "Regex.Limits.RegexError.UnsupportedFeature" },
      { pat: "(?<!a)b", expectedKind: "Regex.Limits.RegexError.UnsupportedFeature" },
      { pat: "(abc", expectedKind: "Regex.Limits.RegexError.UnterminatedGroup" },
      { pat: "[a-z", expectedKind: "Regex.Limits.RegexError.UnterminatedClass" },
      { pat: "[z-a]", expectedKind: "Regex.Limits.RegexError.InvalidCharRange" },
      { pat: "abc\\", expectedKind: "Regex.Limits.RegexError.TrailingEscape" },
      { pat: "*abc", expectedKind: "Regex.Limits.RegexError.EmptyQuantifierTarget" },
      { pat: "abc)", expectedKind: "Regex.Limits.RegexError.UnexpectedToken" },
    ];
    for (const ev of errorVectors) {
      const r = Regex.compile(ev.pat);
      check(
        r.ok === false && r.error.kind === ev.expectedKind,
        `§5 compile(${JSON.stringify(ev.pat.slice(0, 32))}) expected ${ev.expectedKind}, got ${JSON.stringify(r)}`,
      );
    }

    // 5c. Adversarial ReDoS Linear-Time Proof (`< 50 ms` on 100,000 chars on BOTH Bun & Node!)
    const reRedos1 = compileDirect("(a+)+$");
    check(unwrapOk<number>(Regex.state_count(reRedos1), "§5 state_count") === 5, "§5 (a+)+$ should compile to 5 states");
    const redosInput = "a".repeat(100_000) + "!";
    // Warm up JIT on tiny 32-char input (100% realistic service usage)
    for (let i = 0; i < 5; i++) Regex.is_match(reRedos1, "a".repeat(32) + "!");

    const t0 = performance.now();
    const redosMatch = unwrapOk<boolean>(Regex.is_match(reRedos1, redosInput), "§5 ReDoS is_match");
    const redosIsMatchMs = performance.now() - t0;

    const t1 = performance.now();
    const redosFind = unwrapOk<any>(Regex.find_first(reRedos1, redosInput), "§5 ReDoS find_first");
    const redosFindMs = performance.now() - t1;

    check(redosMatch === false, "§5 ReDoS (a+)+$ on 100k a + ! must be false");
    check(redosFind.tag === "None", "§5 ReDoS find_first must be None");
    check(redosIsMatchMs < 50, `§5 ReDoS is_match took ${redosIsMatchMs.toFixed(2)} ms (>= 50 ms budget!)`);
    check(redosFindMs < 50, `§5 ReDoS find_first took ${redosFindMs.toFixed(2)} ms (>= 50 ms budget!)`);

    // Second adversarial ReDoS shape: `((a+)+)+b` & `(a|aa)+$`
    const reRedos2 = compileDirect("((a+)+)+b");
    const t2 = performance.now();
    const m2 = unwrapOk<boolean>(Regex.is_match(reRedos2, redosInput), "§5 ReDoS2");
    const ms2 = performance.now() - t2;
    check(m2 === false && ms2 < 50, `§5 ReDoS2 ((a+)+)+b failed or slow: m=${m2}, ms=${ms2.toFixed(2)}`);

    const reRedos3 = compileDirect("(a|aa)+$");
    const t3 = performance.now();
    const m3 = unwrapOk<boolean>(Regex.is_match(reRedos3, "a".repeat(50_000) + "!"), "§5 ReDoS3");
    const ms3 = performance.now() - t3;
    check(m3 === false && ms3 < 50, `§5 ReDoS3 (a|aa)+$ failed or slow: m=${m3}, ms=${ms3.toFixed(2)}`);

    // 5d. JS vs Native C99 (ASan/UBSan + 0 Perceus RC leaks) Differential Parity
    const c99MatchCases: Array<[string, string]> = [
      ["(a+)+$", "a".repeat(2000) + "!"],
      ["(a+)+$", "a".repeat(200)],
      ["[a-z0-9_-]+@[a-z0-9-]+\\.[a-z]{2,4}", "contact: alice_99@example.com today"],
      ["a.*z|b", "abz"],
      ["ab|a", "ab"],
      ["^a{60}$", "a".repeat(60)],
      ["^a{60}$", "a".repeat(59)],
      ["(a*)*", "bbb"],
      ["caf[eé]+", "le caféé!"],
    ];
    for (const [pat, inp] of c99MatchCases) {
      const jsM = unwrapOk<boolean>(Regex.compile_and_is_match(pat, inp), `§5 js c99 parity is_match(${pat})`);
      const cM = runNative(regexSan, "Regex.Nfa.compile_and_is_match", [pat, inp]);
      assertNoRcLeak(cM, `§5 c99 is_match(${pat})`);
      check(cM.out.ok === true && cM.out.value === jsM, `§5 JS vs C99 is_match mismatch on ${pat}`);

      const jsF = unwrapOk<any>(Regex.compile_and_find_first(pat, inp), `§5 js c99 parity find_first(${pat})`);
      const cF = runNative(regexSan, "Regex.Nfa.compile_and_find_first", [pat, inp]);
      assertNoRcLeak(cF, `§5 c99 find_first(${pat})`);
      const cTag = cF.out.value.tag;
      check(cTag === jsF.tag, `§5 JS vs C99 find_first tag mismatch on ${pat}: js=${jsF.tag} c=${cTag}`);
      if (jsF.tag === "Some") {
        const cv = cF.out.value.values[0];
        check(
          cv.start === jsF.value.start && cv.end === jsF.value.end && cv.text === jsF.value.text,
          `§5 JS vs C99 find_first span mismatch on ${pat}: js=${JSON.stringify(jsF.value)} c=${JSON.stringify(cv)}`,
        );
      }
    }

    // Verify C99 also rejects over-budget/forbidden patterns cleanly with 0 RC leaks
    for (const badPat of ["(a)\\1", "(?=a)", "a{65}", "(a{30}){20}"]) {
      const cErr = runNative(regexSan, "Regex.Nfa.compile_and_is_match", [badPat, "aaa"]);
      assertNoRcLeak(cErr, `§5 c99 error(${badPat})`);
      check(cErr.out.ok === false, `§5 c99 must reject ${badPat} with ok=false`);
    }

    console.log(
      `  [§5] taut-regex pure .tt NFA: ReDoS (a+)+$ 100k is_match=${redosIsMatchMs.toFixed(2)}ms, find_first=${redosFindMs.toFixed(2)}ms (< 50ms!), ((a+)+)+b=${ms2.toFixed(2)}ms, JS/C99 parity & 0-leak ASan OK`,
    );
  }

  // ===========================================================================
  // §6. Process Hygiene (`zombieZ3 === 0`)
  // ===========================================================================
  const z3After = countLiveZ3();
  check(z3After <= z3Before, `§6 zombie Z3 processes detected: before=${z3Before}, after=${z3After}`);

  if (failed > 0) {
    console.error(`\nFAILED (${ENGINE}): ${passed} passed, ${failed} failed`);
    process.exit(1);
  }
  console.log(`\nALL PASS (${ENGINE}): ${passed}/${passed} checks passed (zombieZ3=${z3After})`);
}

try {
  await main();
} finally {
  for (const d of temps) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
}
