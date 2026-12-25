/**
 * Taut Phase 1 — Unified `tautc` CLI & `taut_audit` End-to-End Suite (`diff_audit_cli.ts`)
 *
 * Cross-runtime safe on BOTH Bun 1.4.5 (JSC) and Node v26.15.1 (V8).
 *
 * Verifies every unified Phase 1 CLI subcommand end-to-end:
 *   1. `tautc spec --json`
 *   2. `tautc check [--fix] --json <proj>` (formats, sorts imports, private-only
 *      `uses` propagation, refuses to auto-modify `pub`/`export` signatures)
 *   3. `tautc query <pattern> --json <proj>` (file, line, signature, fails, uses,
 *      realm, level, contracts)
 *   4. `tautc run <proj> --fn <Mod.fn> --args <json>` (single-truth: executes valid
 *      modules via `taut_interp`, refuses ill-typed modules)
 *   5. `tautc test [--cache-dir <dir>] --json <proj>` (single-truth refusal on
 *      ill-typed module; pure `uses {}` tests cached by DAG hash; impure tests
 *      NEVER cached)
 *   6. `tautc audit --json <proj>` (transitive TCB inventory: `foreign npm`,
 *      `foreign fn`, `Secret.expose`, `level`/`realm`, SHA-256 contract/sig hashes)
 *   7. `tautc audit --diff <base> --json <head>` (`LevelDowngraded`, `RealmWidened`,
 *      `ExposureIncreased`, `TrustIncreased`, `SignatureChanged`, `ContractChanged`,
 *      `RestPatternAffected`, `WireIncompatible`)
 *
 * Usage:
 *   bun run compiler/tests/diff_audit_cli.ts <path-to-tautc>
 *   node compiler/tests/diff_audit_cli.ts <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const CORES_DIR = resolve(REPO_ROOT, "phase0/0b-verify/cores");

function fail(msg: string): never {
  throw new Error(msg);
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) fail(msg);
}

function assertEq<T>(actual: T, expected: T, label: string): void {
  if (!Object.is(actual, expected)) {
    fail(`${label}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
}

function runTautc(
  binPath: string,
  args: string[],
): { status: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string } {
  for (let attempt = 0; attempt < 2; attempt++) {
    const proc = spawnSync(binPath, args, {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      timeout: 30_000,
    });
    if (proc.error && (proc.error as NodeJS.ErrnoException).code === "ETIMEDOUT" && attempt === 0) {
      continue;
    }
    if (proc.error) throw proc.error;
    return {
      status: proc.status,
      signal: proc.signal,
      stdout: proc.stdout ?? "",
      stderr: proc.stderr ?? "",
    };
  }
  throw new Error("unreachable retry exhaustion");
}

function parseJsonOut<T>(stdout: string, label: string): T {
  try {
    return JSON.parse(stdout.trim()) as T;
  } catch (e) {
    fail(`${label}: invalid JSON output: ${stdout.slice(0, 400)} (${String(e)})`);
  }
}

interface TestCase {
  id: string;
  run: (binPath: string, workDir: string) => void;
}

function buildTests(): TestCase[] {
  return [
    // 1. tautc spec --json
    {
      id: "cli/spec-json",
      run: (bin) => {
        const proc = runTautc(bin, ["spec", "--json"]);
        assertEq(proc.signal, null, "spec signal");
        assertEq(proc.status, 0, "spec exit code");
        const j = parseJsonOut<Record<string, unknown>>(proc.stdout, "spec --json");
        assert(typeof j === "object" && j !== null, "spec json object");
        assert(
          "compiler" in j || "version" in j || "language" in j || "spec_version" in j,
          `spec json missing version metadata: ${Object.keys(j).join(",")}`,
        );
      },
    },

    // 2. tautc check [--fix] --json (formats, sorts imports, private-only uses propagation)
    {
      id: "cli/check-fix-private-only-uses",
      run: (bin, workDir) => {
        const proj = join(workDir, "check-fix");
        writeFiles(proj, {
          "src/App/Alpha.tt": `module App.Alpha
level L3
realm shared

pub fn alpha() -> Int = { 1 }
`,
          "src/App/Beta.tt": `module App.Beta
level L3
realm shared

pub fn beta() -> Int = { 2 }
`,
          "src/App/Main.tt": `module App.Main
level L2
realm server
import App.Beta
import App.Alpha

pub cap Log in realm server

fn emit_log() -> () uses { Log } = { () }

fn private_helper() -> Int = {
  emit_log()
  App.Alpha.alpha() + App.Beta.beta()
}

pub fn public_entry() -> Int = {
  emit_log()
  10
}
`,
        });
        const proc = runTautc(bin, ["check", "--fix", "--json", proj]);
        assertEq(proc.signal, null, "check --fix signal");
        const j = parseJsonOut<{
          ok: boolean;
          fix?: boolean;
          fixed_files?: string[];
          propagated_uses?: Array<{ file?: string; module?: string; fn: string; added: string[] }>;
          skipped_public?: Array<{ file?: string; module?: string; fn: string; missing: string[] }>;
          diagnostics?: unknown[];
        }>(proc.stdout, "check --fix --json");

        assertEq(j.fix, true, "check --fix flag echoed");
        const fixedMain = readFileSync(join(proj, "src/App/Main.tt"), "utf8");
        // Imports sorted: App.Alpha before App.Beta
        const iAlpha = fixedMain.indexOf("import App.Alpha");
        const iBeta = fixedMain.indexOf("import App.Beta");
        assert(iAlpha >= 0 && iBeta >= 0 && iAlpha < iBeta, `imports not sorted:\n${fixedMain}`);
        // Private helper propagated `uses { Log }`
        const prop = (j.propagated_uses ?? []).find((p) => p.fn === "private_helper");
        assert(prop !== undefined, `expected private_helper in propagated_uses: ${JSON.stringify(j.propagated_uses)}`);
        assert(prop.added.includes("Log"), `expected Log in added: ${JSON.stringify(prop.added)}`);
        assert(/fn private_helper\(\)\s*->\s*Int\s+uses\s*\{[^}]*Log[^}]*\}/.test(fixedMain), `private_helper missing uses { Log }:\n${fixedMain}`);
        // Public function NEVER auto-modified!
        const skipPub = (j.skipped_public ?? []).find((s) => s.fn === "public_entry");
        assert(skipPub !== undefined, `expected public_entry in skipped_public: ${JSON.stringify(j.skipped_public)}`);
        assert(!/pub fn public_entry\(\)\s*->\s*Int\s+uses/.test(fixedMain), `pub fn MUST NOT be auto-modified:\n${fixedMain}`);
      },
    },

    // 3. tautc query <pattern> --json
    {
      id: "cli/query-json",
      run: (bin, workDir) => {
        const proj = join(workDir, "query");
        writeFiles(proj, {
          "src/Billing/Ledger.tt": readFileSync(resolve(CORES_DIR, "ledger.tt"), "utf8"),
        });
        const proc = runTautc(bin, ["query", "transfer", "--json", proj]);
        assertEq(proc.signal, null, "query signal");
        assertEq(proc.status, 0, "query exit code");
        const j = parseJsonOut<{
          ok: boolean;
          pattern: string;
          matches: Array<{
            module: string;
            name: string;
            qualified: string;
            file: string;
            line: number;
            is_pub: boolean;
            is_export: boolean;
            signature: string;
            fails: string[];
            uses: string[];
            realm: string;
            level: string;
            contracts: { requires: string[]; ensures: string[]; invariants: string[] };
          }>;
        }>(proc.stdout, "query --json");
        assertEq(j.ok, true, "query ok");
        const m = j.matches.find((x) => x.name === "transfer");
        assert(m !== undefined, `expected transfer match in ${JSON.stringify(j.matches)}`);
        assertEq(m.module, "Billing.Ledger", "query module");
        assertEq(m.realm, "shared", "query realm");
        assertEq(m.level, "L3", "query level");
        assert(m.line >= 1, "query line >= 1");
        assert(m.file.includes("Ledger.tt"), `query file '${m.file}'`);
        assert(m.fails.some((f) => f.includes("TransferError")), `query fails: ${JSON.stringify(m.fails)}`);
        assert(m.contracts.requires.length >= 1, "query requires non-empty");
        assert(m.contracts.ensures.length >= 1, "query ensures non-empty");

        const noneProc = runTautc(bin, ["query", "DoesNotExistXYZ", "--json", proj]);
        assertEq(noneProc.status, 0, "empty query exit code");
        const jNone = parseJsonOut<{ ok: boolean; matches: unknown[] }>(noneProc.stdout, "empty query");
        assertEq(jNone.ok, true, "empty query ok");
        assertEq(jNone.matches.length, 0, "empty query matches len");
      },
    },

    // 4. tautc run (single-truth: runs valid via taut_interp, refuses ill-typed)
    {
      id: "cli/run-single-truth",
      run: (bin, workDir) => {
        const goodProj = join(workDir, "run-good");
        writeFiles(goodProj, {
          "src/App/Math.tt": `module App.Math
level L3
realm shared

pub fn add(a: Int, b: Int) -> Int = { a + b }
`,
        });
        const argsJson = JSON.stringify([
          { k: "Int", v: "19" },
          { k: "Int", v: "23" },
        ]);
        const okProc = runTautc(bin, ["run", goodProj, "--fn", "App.Math.add", "--args", argsJson, "--json"]);
        assertEq(okProc.signal, null, "run good signal");
        assertEq(okProc.status, 0, `run good exit code (stderr=${okProc.stderr})`);
        const okJ = parseJsonOut<{ status: string; value?: { k: string; v: string } }>(okProc.stdout, "run good json");
        assertEq(okJ.status, "ok", "run good status");
        assertEq(okJ.value?.v, "42", "run good value");

        // Ill-typed module MUST be refused!
        const badProj = join(workDir, "run-bad");
        writeFiles(badProj, {
          "src/App/Bad.tt": `module App.Bad
level L3
realm shared

pub fn broken() -> Int = { "not an int" }
`,
        });
        const badProc = runTautc(bin, ["run", badProj, "--fn", "App.Bad.broken", "--json"]);
        assert(badProc.status !== 0, `ill-typed run MUST exit non-zero (got ${badProc.status}, stdout=${badProc.stdout})`);
        assert(
          badProc.stdout.includes("typecheck") || badProc.stderr.includes("TypeMismatch") || badProc.stdout.includes("TypeMismatch"),
          `ill-typed run missing typecheck refusal: out=${badProc.stdout} err=${badProc.stderr}`,
        );
      },
    },

    // 5. tautc test (single-truth refusal + pure cached vs impure uncached)
    {
      id: "cli/test-single-truth-and-pure-caching",
      run: (bin, workDir) => {
        // Ill-typed refusal
        const badProj = join(workDir, "test-bad");
        writeFiles(badProj, {
          "src/App/BadTest.tt": `module App.BadTest
level L3
realm shared

pub fn test_bad() -> Int = { "nope" }
`,
        });
        const badProc = runTautc(bin, ["test", "--no-cache", "--json", badProj]);
        assert(badProc.status !== 0, `ill-typed test MUST exit non-zero (got ${badProc.status})`);

        // Pure cached vs impure uncached + transitive dependency body-edit invalidation
        const proj = join(workDir, "test-cache");
        const cacheDir = join(workDir, "test-cache-dir");
        writeFiles(proj, {
          "src/App/Lib.tt": `module App.Lib
level L2
realm server

pub fn calc(x: Int) -> Int = {
  x + 1
}
`,
          "src/App/Suite.tt": `module App.Suite
level L2
realm server
import App.Lib

pub fn test_pure_ok() -> Bool uses {} = {
  1 + 2 == 3
}

pub fn test_calc() -> Bool uses {} = {
  Lib.calc(x: 1) == 2
}

pub fn test_impure_ok() -> Bool uses { Async } = {
  true
}
`,
        });

        const r1 = runTautc(bin, ["test", "--cache-dir", cacheDir, "--json", proj]);
        assertEq(r1.signal, null, "test r1 signal");
        assertEq(r1.status, 0, `test r1 exit (out=${r1.stdout} err=${r1.stderr})`);
        const j1 = parseJsonOut<{
          ok: boolean;
          total: number;
          passed: number;
          failed: number;
          cache_hits: number;
          cache_misses: number;
          results: Array<{ fn: string; pure: boolean; cached: boolean; ok: boolean }>;
        }>(r1.stdout, "test r1 json");
        assertEq(j1.ok, true, "test r1 ok");
        assertEq(j1.total, 3, "test r1 total");
        assertEq(j1.passed, 3, "test r1 passed");
        assertEq(j1.failed, 0, "test r1 failed");
        assertEq(j1.cache_hits, 0, "test r1 cache_hits");

        // Second run: pure tests MUST be cached; impure test MUST NOT be cached!
        const r2 = runTautc(bin, ["test", "--cache-dir", cacheDir, "--json", proj]);
        assertEq(r2.status, 0, `test r2 exit (out=${r2.stdout} err=${r2.stderr})`);
        const j2 = parseJsonOut<typeof j1>(r2.stdout, "test r2 json");
        assertEq(j2.ok, true, "test r2 ok");
        assertEq(j2.passed, 3, "test r2 passed");
        const pureRes = j2.results.find((x) => x.fn === "test_pure_ok");
        const calcRes = j2.results.find((x) => x.fn === "test_calc");
        const impureRes = j2.results.find((x) => x.fn === "test_impure_ok");
        assert(pureRes !== undefined && pureRes.pure && pureRes.cached, `expected pure test cached: ${JSON.stringify(j2.results)}`);
        assert(calcRes !== undefined && calcRes.pure && calcRes.cached, `expected test_calc cached: ${JSON.stringify(j2.results)}`);
        assert(impureRes !== undefined && !impureRes.pure && !impureRes.cached, `expected impure test NOT cached: ${JSON.stringify(j2.results)}`);
        assertEq(j2.cache_hits, 2, "test r2 cache_hits (only pure tests)");

        // Third run: body-only edit in imported App.Lib MUST invalidate transitive pure test cache!
        writeFiles(proj, {
          "src/App/Lib.tt": `module App.Lib
level L2
realm server

pub fn calc(x: Int) -> Int = {
  x + 999
}
`,
        });
        const r3 = runTautc(bin, ["test", "--cache-dir", cacheDir, "--json", proj]);
        assertEq(r3.signal, null, "test r3 signal");
        const j3 = parseJsonOut<typeof j1>(r3.stdout, "test r3 json");
        assertEq(j3.ok, false, "test r3 must fail after App.Lib body edit");
        assertEq(j3.failed, 1, "test r3 failed count");
        const calcRes3 = j3.results.find((x) => x.fn === "test_calc");
        assert(
          calcRes3 !== undefined && !calcRes3.cached && !calcRes3.ok,
          `expected test_calc cache miss & failure after App.Lib body edit: ${JSON.stringify(j3.results)}`,
        );
      },
    },

    // 6. tautc audit --json (transitive TCB inventory)
    {
      id: "cli/audit-tcb-inventory",
      run: (bin, workDir) => {
        const proj = join(workDir, "audit-tcb");
        writeFiles(proj, {
          "src/App/Api.tt": `module App.Api
level L2
realm server

pub cap PayCap in realm server
foreign npm "left-pad" as LeftPad
foreign fn LeftPad.pad(s: Text) -> Text
  access read
  idempotent true
  uses { PayCap }

foreign npm "stripe" as Stripe
foreign fn Stripe.charge_card(cents: Int) -> Text
  access write
  idempotent false
  cancel CancelSafe
  timeout 5000
  encode strict
  decode strict
  uses { PayCap }

pub fn reveal(s: Secret(Text)) -> Text = {
  Secret.expose(s)
}

pub export fn ping(x: Int) -> Int
  uses {}
  requires x >= 0
= {
  x
}
`,
        });
        const proc = runTautc(bin, ["audit", "--json", proj]);
        assertEq(proc.signal, null, "audit signal");
        assertEq(proc.status, 0, `audit exit (out=${proc.stdout} err=${proc.stderr})`);
        const j = parseJsonOut<{
          ok: boolean;
          tcb: {
            contracts_sha256: string;
            exports_sha256: string;
            modules: Array<{
              module: string;
              level: string;
              realm: string;
              foreign_npm: Array<{ package: string; binding: string }>;
              foreign_fns: Array<{
                target: string;
                access: string;
                idempotent: string;
                cancel: string;
                timeout: string;
                encode: string;
                decode: string;
              }>;
              secret_expose_sites: Array<{ fn: string }>;
            }>;
          };
        }>(proc.stdout, "audit --json");
        assertEq(j.ok, true, "audit ok");
        assert(/^[0-9a-f]{64}$/i.test(j.tcb.contracts_sha256), `bad contracts_sha256: ${j.tcb.contracts_sha256}`);
        assert(/^[0-9a-f]{64}$/i.test(j.tcb.exports_sha256), `bad exports_sha256: ${j.tcb.exports_sha256}`);
        const mod = j.tcb.modules.find((m) => m.module === "App.Api");
        assert(mod !== undefined, `missing App.Api in tcb.modules: ${JSON.stringify(j.tcb.modules)}`);
        assertEq(mod.level, "L2", "tcb level");
        assertEq(mod.realm, "server", "tcb realm");
        assert(mod.foreign_npm.some((f) => f.package === "left-pad"), `missing left-pad: ${JSON.stringify(mod.foreign_npm)}`);
        const ff = mod.foreign_fns.find((f) => f.target.includes("charge_card"));
        assert(ff !== undefined, `missing charge_card in foreign_fns: ${JSON.stringify(mod.foreign_fns)}`);
        assert(mod.secret_expose_sites.some((s) => s.fn === "reveal"), `missing reveal in secret_expose_sites: ${JSON.stringify(mod.secret_expose_sites)}`);
      },
    },

    // 7. tautc audit --diff <base> --json <head> (all 8 AST/trust/wire diff kinds)
    {
      id: "cli/audit-diff-all-findings",
      run: (bin, workDir) => {
        const base = join(workDir, "diff-base");
        const head = join(workDir, "diff-head");

        writeFiles(base, {
          "src/App/Svc.tt": `module App.Svc
level L3
realm server

pub cap PayCap in realm server
foreign npm "pay" as Pay
foreign fn Pay.ext_pay(cents: Int) -> Text
  access write
  idempotent false
  cancel CancelSafe
  timeout 5000
  encode strict
  decode strict
  uses { PayCap }

pub domain Pct = Int in 0..=100
pub domain Price = Decimal53(2) in 0.00d..=1000.00d

pub struct User {
  id: Int,
  email: Text,
}

pub type Event =
  | Created { id: Int }
  | Deleted

pub fn check_event(e: Event) -> Int = {
  match e {
    Created { id, .. } => id,
    Deleted => 0,
  }
}

pub export fn pay(p: Price, pct: Pct) -> Price
  uses {}
  requires pct > 0
= {
  p
}
`,
        });

        writeFiles(head, {
          "src/App/Svc.tt": `module App.Svc
level L1
realm shared

pub cap PayCap in realm server
foreign npm "pay" as Pay
foreign fn Pay.ext_pay(cents: Int) -> Text
  access write
  idempotent true
  cancel CancelSafe
  timeout 5000
  encode strict
  decode strict
  uses { PayCap }

pub domain Pct = Int in 0..=50
pub domain Price = Decimal53(4) in 0.0000d..=1000.0000d

pub struct User {
  id: Int,
}

pub type Event =
  | Created { id: Int, source: Text }

pub fn check_event(e: Event) -> Int = {
  match e {
    Created { id, .. } => id,
  }
}

pub export fn pay(p: Price, pct: Pct) -> Pct
  uses {}
  requires pct >= 0
= {
  pct
}

pub export fn newly_exposed(x: Int) -> Int uses {} = { x }
`,
        });

        const proc = runTautc(bin, ["audit", "--diff", base, "--json", head]);
        assertEq(proc.signal, null, "audit --diff signal");
        assertEq(proc.status, 0, `audit --diff exit (out=${proc.stdout} err=${proc.stderr})`);
        const j = parseJsonOut<{
          ok: boolean;
          diff: Array<{
            kind: string;
            rest_sites?: Array<{ fn: string; type: string; variant: string }>;
          }>;
          wire_compat: Array<{ kind: string; symbol: string; reason: string }>;
        }>(proc.stdout, "audit --diff --json");
        const diffKinds = new Set(j.diff.map((d) => d.kind));
        const wireKinds = new Set(j.wire_compat.map((w) => w.kind));
        const requiredDiff = [
          "LevelDowngraded",
          "RealmWidened",
          "ExposureIncreased",
          "TrustIncreased",
          "SignatureChanged",
          "ContractChanged",
          "RestPatternAffected",
        ];
        for (const kind of requiredDiff) {
          assert(
            diffKinds.has(kind),
            `audit --diff missing finding '${kind}' in:\n${JSON.stringify(j, null, 2).slice(0, 1200)}`,
          );
        }
        assert(
          wireKinds.has("WireIncompatible"),
          `audit --diff missing WireIncompatible in:\n${JSON.stringify(j.wire_compat, null, 2).slice(0, 800)}`,
        );
        const restFinding = j.diff.find((d) => d.kind === "RestPatternAffected");
        assert(
          (restFinding?.rest_sites ?? []).some((s) => s.fn === "check_event"),
          `RestPatternAffected missing check_event rest_site: ${JSON.stringify(restFinding)}`,
        );
      },
    },

    // 8. Gate #3 audit --diff deep checks: uses/fails changes, deleted exported module,
    //    added required input field, dropped opaque invariant, changed spec fn body
    {
      id: "cli/audit-diff-gate3-completeness",
      run: (bin, workDir) => {
        const makeProj = (tag: string, files: Record<string, string>) => {
          const p = join(workDir, `g3-${tag}`);
          writeFiles(p, files);
          return p;
        };
        const H = "module A.M\nlevel L1\nrealm server\n\npub cap Db in realm server\npub cap Net in realm server\npub error E =\n  | X\npub error F =\n  | Y\n";
        const diffIt = (a: Record<string, string>, b: Record<string, string>, tag: string) => {
          const proc = runTautc(bin, ["audit", "--diff", makeProj(`${tag}-a`, a), "--json", makeProj(`${tag}-b`, b)]);
          assertEq(proc.status, 0, `audit --diff ${tag} exit`);
          return parseJsonOut<{
            diff: Array<{ kind: string; symbol?: string; detail?: string }>;
            wire_compat: Array<{ kind: string; symbol?: string; reason?: string }>;
          }>(proc.stdout, `audit --diff ${tag}`);
        };

        // uses { Db } -> uses { Net }
        const jUses = diffIt(
          { "src/A/M.tt": `${H}pub export fn g(n: Int) -> Int uses { Db } = { n }\n` },
          { "src/A/M.tt": `${H}pub export fn g(n: Int) -> Int uses { Net } = { n }\n` },
          "uses",
        );
        assert(jUses.diff.length > 0, `expected diff finding for uses { Db } -> uses { Net }`);

        // fails E -> fails F
        const jFails = diffIt(
          { "src/A/M.tt": `${H}pub export fn g(n: Int) -> Int fails E = { n }\n` },
          { "src/A/M.tt": `${H}pub export fn g(n: Int) -> Int fails F = { n }\n` },
          "fails",
        );
        assert(jFails.diff.length > 0, `expected diff finding for fails E -> fails F`);

        // dropped opaque invariant
        const jOpq = diffIt(
          { "src/A/M.tt": `${H}pub opaque type I = Int\n  invariant self > 0\n` },
          { "src/A/M.tt": `${H}pub opaque type I = Int\n` },
          "opq-inv",
        );
        assert(jOpq.diff.length > 0, `expected diff finding for dropped opaque invariant`);

        // changed spec fn body
        const jSpec = diffIt(
          { "src/A/M.tt": `${H}pub spec fn ok(n: Int) -> Bool = { n > 0 }\npub export fn g(n: Int) -> Int requires ok(n: n) = { n }\n` },
          { "src/A/M.tt": `${H}pub spec fn ok(n: Int) -> Bool = { true }\npub export fn g(n: Int) -> Int requires ok(n: n) = { n }\n` },
          "spec-body",
        );
        assert(jSpec.diff.length > 0, `expected diff finding for changed spec fn body`);

        // deleted exported module (both diff & wire_compat)
        const jDel = diffIt(
          {
            "src/A/M.tt": `${H}pub export fn k(n: Int) -> Int = { n }\n`,
            "src/A/Gone.tt": `module A.Gone\nlevel L1\nrealm server\npub export fn g(n: Int) -> Int = { n }\n`,
          },
          { "src/A/M.tt": `${H}pub export fn k(n: Int) -> Int = { n }\n` },
          "del-mod",
        );
        assert(jDel.diff.length > 0, `expected diff finding for deleted exported module`);
        assert(jDel.wire_compat.some((w) => w.kind === "WireIncompatible"), `expected WireIncompatible for deleted exported module: ${JSON.stringify(jDel.wire_compat)}`);

        // added required input field on exported struct
        const jAddField = diffIt(
          { "src/A/M.tt": `${H}pub struct Req { a: Int }\npub export fn h(r: Req) -> Int = { r.a }\n` },
          { "src/A/M.tt": `${H}pub struct Req { a: Int, b: Int }\npub export fn h(r: Req) -> Int = { r.a }\n` },
          "add-field",
        );
        assert(
          jAddField.wire_compat.some((w) => w.kind === "WireIncompatible"),
          `expected WireIncompatible for added required input field: ${JSON.stringify(jAddField.wire_compat)}`,
        );

        // added required field on exported record variant (Item.Line gaining `units`)
        const jAddVarField = diffIt(
          { "src/A/M.tt": `${H}pub type Item = | Line { sku: Text }\npub export fn h(it: Item) -> Int = { 1 }\n` },
          { "src/A/M.tt": `${H}pub type Item = | Line { sku: Text, units: Int }\npub export fn h(it: Item) -> Int = { 1 }\n` },
          "add-var-field",
        );
        assert(
          jAddVarField.wire_compat.some((w) => w.kind === "WireIncompatible"),
          `expected WireIncompatible for added required record-variant field: ${JSON.stringify(jAddVarField.wire_compat)}`,
        );
      },
    },

    // 9. Gate #3 check --fix preserves `--` comments
    {
      id: "cli/check-fix-preserves-comments",
      run: (bin, workDir) => {
        const proj = join(workDir, "check-comments");
        writeFiles(proj, {
          "src/App/Cmt.tt": `module App.Cmt
level L2
realm server

pub cap Log in realm server

-- IMPORTANT AUDIT COMMENT: do not delete
fn emit_log() -> () uses { Log } = { () }

-- Helper comment that must survive check --fix
fn helper() -> Int = {
  emit_log()
  42
}
`,
        });
        const proc = runTautc(bin, ["check", "--fix", "--json", proj]);
        assertEq(proc.signal, null, "check --fix comments signal");
        const content = readFileSync(join(proj, "src/App/Cmt.tt"), "utf8");
        assert(content.includes("-- IMPORTANT AUDIT COMMENT: do not delete"), `check --fix deleted comment!\n${content}`);
        assert(content.includes("-- Helper comment that must survive check --fix"), `check --fix deleted helper comment!\n${content}`);
      },
    },

    // 10. Commit 59 Neon Gate #3 Audit Soundness Regressions
    {
      id: "cli/audit-neon-p0-p1-regressions",
      run: (bin, workDir) => {
        const makeProj = (tag: string, files: Record<string, string>) => {
          const p = join(workDir, `n59-${tag}`);
          writeFiles(p, files);
          return p;
        };
        const diffIt = (a: Record<string, string>, b: Record<string, string>, tag: string) => {
          const proc = runTautc(bin, ["audit", "--diff", makeProj(`${tag}-a`, a), "--json", makeProj(`${tag}-b`, b)]);
          assertEq(proc.status, 0, `audit --diff ${tag} exit`);
          return parseJsonOut<{
            diff: Array<{ kind: string; symbol?: string; detail?: string; rest_sites?: Array<{ fn: string }> }>;
          }>(proc.stdout, `audit --diff ${tag}`);
        };

        // P0-2: gutting Billing.Ledger.transfer `ensures match outcome` -> MUST trigger ContractChanged
        const ledgerOrig = readFileSync(resolve(CORES_DIR, "ledger.tt"), "utf8");
        const ledgerGutted = ledgerOrig.replace(
          /ensures\s+match outcome\s*\{[\s\S]*?\n\s*\}/,
          "ensures true",
        );
        assert(ledgerGutted !== ledgerOrig, "failed to gut ledger ensures match outcome");
        const jGut = diffIt(
          { "src/Billing/Ledger.tt": ledgerOrig },
          { "src/Billing/Ledger.tt": ledgerGutted },
          "ledger-gut",
        );
        assert(
          jGut.diff.some((d) => d.kind === "ContractChanged"),
          `P0-2: gutting Billing.Ledger.transfer ensures match outcome missed ContractChanged: ${JSON.stringify(jGut.diff)}`,
        );

        // P0-3: omitted realm fails closed as `server`; changing to `realm shared` -> RealmWidened
        const jRealm = diffIt(
          { "src/App/R.tt": `module App.R\nlevel L1\npub fn f(x: Int) -> Int = { x }\n` },
          { "src/App/R.tt": `module App.R\nlevel L1\nrealm shared\npub fn f(x: Int) -> Int = { x }\n` },
          "omitted-realm",
        );
        assert(
          jRealm.diff.some((d) => d.kind === "RealmWidened"),
          `P0-3: omitted realm -> shared missed RealmWidened: ${JSON.stringify(jRealm.diff)}`,
        );

        // P1-2a: TopDecl.Error record variant added field -> RestPatternAffected
        const jErrRest = diffIt(
          { "src/App/E.tt": `module App.E\nlevel L1\nrealm server\npub error Bad =\n  | FailRec { code: Int }\npub fn h(x: Int) -> Int = { try { fail FailRec { code: x } } catch { FailRec { code, .. } => code, } }\n` },
          { "src/App/E.tt": `module App.E\nlevel L1\nrealm server\npub error Bad =\n  | FailRec { code: Int, detail: Text }\npub fn h(x: Int) -> Int = { try { fail FailRec { code: x, detail: "d" } } catch { FailRec { code, .. } => code, } }\n` },
          "err-rest",
        );
        assert(
          jErrRest.diff.some((d) => d.kind === "RestPatternAffected"),
          `P1-2a: TopDecl.Error record variant missed RestPatternAffected: ${JSON.stringify(jErrRest.diff)}`,
        );

        // P1-2b: Secret.expose 1 -> 1 move between functions -> detected in diff
        const jMove = diffIt(
          { "src/App/S.tt": `module App.S\nlevel L1\nrealm server\npub fn a(s: Secret(Text)) -> Text = { Secret.expose(s) }\npub fn b(x: Text) -> Text = { x }\n` },
          { "src/App/S.tt": `module App.S\nlevel L1\nrealm server\npub fn a(x: Text) -> Text = { x }\npub fn b(s: Secret(Text)) -> Text = { Secret.expose(s) }\n` },
          "secret-move",
        );
        assert(
          jMove.diff.some((d) => d.kind === "ExposureIncreased" || (d.detail ?? "").includes("Secret")),
          `P1-2b: Secret.expose 1->1 move between functions missed in diff: ${JSON.stringify(jMove.diff)}`,
        );

        // P1-2c: check --fix propagates implicit Write/NonIdempotent from foreign fn to private caller
        const fixProj = makeProj("fix-ffi", {
          "src/App/Pay.tt": `module App.Pay
level L1
realm server

pub cap StripeCap in realm server
foreign npm "stripe" as Stripe
foreign fn Stripe.charge(cents: Int) -> Int
  access write
  idempotent false
  uses { StripeCap }

fn helper(c: Int) -> Int = {
  Stripe.charge(cents: c)
}
`,
        });
        const fixProc = runTautc(bin, ["check", "--fix", "--json", fixProj]);
        assertEq(fixProc.signal, null, "check --fix ffi signal");
        const fixedPay = readFileSync(join(fixProj, "src/App/Pay.tt"), "utf8");
        assert(
          fixedPay.includes("Write") && fixedPay.includes("NonIdempotent"),
          `P1-2c: check --fix did not propagate implicit Write/NonIdempotent:\n${fixedPay}`,
        );
      },
    },

    // 11. Generic type_params on pub opaque / struct / adt MUST NOT crash tautc audit (#556)
    {
      id: "cli/audit-generic-type-params",
      run: (bin, workDir) => {
        const proj = join(workDir, "audit-gen");
        writeFiles(proj, {
          "src/App/Gen.tt": `module App.Gen
level L1
realm shared

pub opaque type Wrap(a) = a
pub struct Box(a, b) { x: a, y: b }
pub type Opt(a) =
  | None
  | Some(a)
pub type Pair(a, b) =
  | MkPair(a, b)

pub export fn id_int(n: Int) -> Int uses {} = { n }
`,
        });
        const proc = runTautc(bin, ["audit", "--json", proj]);
        assertEq(proc.signal, null, "audit generic signal");
        assertEq(proc.status, 0, `audit generic exit (out=${proc.stdout} err=${proc.stderr})`);
        const j = parseJsonOut<{ ok: boolean; tcb: { exports_sha256: string } }>(proc.stdout, "audit generic json");
        assertEq(j.ok, true, "audit generic ok");
        assert(j.tcb.exports_sha256.length === 64, "audit generic exports_sha256 sha256");
      },
    },

    // 12. check --fix with `--` comments, partial `uses { CapA }`, and multiline `requires` header (#578 P1)
    {
      id: "cli/check-fix-comment-partial-uses-multiline",
      run: (bin, workDir) => {
        const proj = join(workDir, "fix-partial-uses");
        writeFiles(proj, {
          "src/App/Mod.tt": `module App.Mod
level L1
realm server

-- preserve this comment!
pub cap CapA in realm server
pub cap CapB in realm server

fn need_a() -> Int uses { CapA } = { 1 }
fn need_b() -> Int uses { CapB } = { 2 }

-- helper with partial uses and multiline header
fn combine(x: Int) -> Int
  uses { CapA }
  requires x >= 0
= {
  need_a() + need_b() + x
}

pub export fn run(x: Int) -> Int uses { CapA, CapB } requires x >= 0 = {
  combine(x: x)
}
`,
        });
        const proc = runTautc(bin, ["check", "--fix", "--json", proj]);
        assertEq(proc.signal, null, "check --fix partial signal");
        const j = parseJsonOut<{
          ok: boolean;
          fixed_files: string[];
          propagated_uses: Array<{ fn: string; added: string[] }>;
        }>(proc.stdout, "check --fix partial json");
        assertEq(j.ok, true, `check --fix partial ok (out=${proc.stdout})`);
        assert(j.fixed_files.length === 1, `expected fixed_files length 1, got ${JSON.stringify(j.fixed_files)}`);
        assert(
          j.propagated_uses.some((p) => p.fn === "combine" && p.added.includes("CapB")),
          `expected combine +CapB in propagated_uses: ${JSON.stringify(j.propagated_uses)}`,
        );
        const after = readFileSync(join(proj, "src/App/Mod.tt"), "utf8");
        assert(after.includes("-- preserve this comment!"), "comment must be preserved");
        assert(after.includes("-- helper with partial uses and multiline header"), "helper comment must be preserved");
        assert(after.includes("uses { CapA, CapB }"), `expected updated uses { CapA, CapB }:\n${after}`);
      },
    },

    // 13. Astra fix-comments.py: inline comment, `-- } audit note`, and `fn name (` (#595)
    {
      id: "cli/check-fix-uses-inline-comment-brace-and-spaces",
      run: (bin, workDir) => {
        const cases: Array<{ name: string; fnHdr: string; usesLine: string; expectComment?: string }> = [
          {
            name: "inline",
            fnHdr: "fn combine(x: Int) -> Int",
            usesLine: "  uses { CapA, -- audit note\n  }",
            expectComment: "-- audit note",
          },
          {
            name: "brace",
            fnHdr: "fn combine(x: Int) -> Int",
            usesLine: "  uses { CapA, -- } audit note\n  }",
            expectComment: "-- } audit note",
          },
          {
            name: "spaces",
            fnHdr: "fn combine (x: Int) -> Int",
            usesLine: "  uses { CapA }",
          },
        ];
        for (const tc of cases) {
          const proj = join(workDir, `fix-cmt-${tc.name}`);
          writeFiles(proj, {
            "src/App/Mod.tt": `module App.Mod
level L1
realm server

-- preserve top comment
pub cap CapA in realm server
pub cap CapB in realm server

fn need_a() -> Int uses { CapA } = { 1 }
fn need_b() -> Int uses { CapB } = { 2 }

${tc.fnHdr}
${tc.usesLine}
  requires x >= 0
= {
  need_a() + need_b() + x
}

pub export fn run(x: Int) -> Int uses { CapA, CapB } requires x >= 0 = {
  combine(x: x)
}
`,
          });
          const proc = runTautc(bin, ["check", "--fix", "--json", proj]);
          assertEq(proc.signal, null, `${tc.name}: check --fix signal`);
          const j = parseJsonOut<{ ok: boolean; fixed_files: string[] }>(proc.stdout, `${tc.name}: check --fix json`);
          assertEq(j.ok, true, `${tc.name}: check --fix ok (out=${proc.stdout})`);
          assert(j.fixed_files.length === 1, `${tc.name}: expected fixed_files length 1`);
          const after = readFileSync(join(proj, "src/App/Mod.tt"), "utf8");
          assert(after.includes("-- preserve top comment"), `${tc.name}: top comment lost`);
          if (tc.expectComment) {
            assert(after.includes(tc.expectComment), `${tc.name}: inline comment '${tc.expectComment}' lost:\n${after}`);
          }
          assert(after.includes("CapB"), `${tc.name}: CapB missing:\n${after}`);
          // Re-checking post-fix must pass cleanly!
          const re = runTautc(bin, ["check", "--json", proj]);
          assertEq(re.status, 0, `${tc.name}: post-fix check exit (${re.stdout})`);
        }
      },
    },

    // 14. Neon B3: `>=` / `==` in `requires` before `uses { CapA }`, and `decreases` with `>=` (#609)
    {
      id: "cli/check-fix-cmp-eq-before-uses-and-decreases",
      run: (bin, workDir) => {
        const proj1 = join(workDir, "fix-req-before-uses");
        writeFiles(proj1, {
          "src/App/Mod.tt": `module App.Mod
level L1
realm server

pub cap CapA in realm server
pub cap CapB in realm server
-- preserve comment
fn need_a() -> Int uses { CapA } = { 1 }
fn need_b() -> Int uses { CapB } = { 2 }

fn combine(x: Int) -> Int
  requires x >= 0
  requires x == x
  uses { CapA }
= {
  need_a() + need_b() + x
}

pub export fn run(x: Int) -> Int uses { CapA, CapB } requires x >= 0 = {
  combine(x: x)
}
`,
        });
        const p1 = runTautc(bin, ["check", "--fix", "--json", proj1]);
        assertEq(p1.signal, null, "req-before-uses signal");
        const j1 = parseJsonOut<{ ok: boolean; fixed_files: string[] }>(p1.stdout, "req-before-uses json");
        assertEq(j1.ok, true, `req-before-uses ok (out=${p1.stdout})`);
        assert(j1.fixed_files.length === 1, "req-before-uses fixed_files length 1");
        const a1 = readFileSync(join(proj1, "src/App/Mod.tt"), "utf8");
        assert(a1.includes("uses { CapA, CapB }"), `req-before-uses expected single updated uses:\n${a1}`);
        assertEq(a1.split("uses {").length - 1, 4, `req-before-uses must not insert duplicate uses:\n${a1}`);

        const proj2 = join(workDir, "fix-decreases-ge");
        writeFiles(proj2, {
          "src/App/Mod.tt": `module App.Mod
level L1
realm server

pub cap CapB in realm server
-- preserve comment
fn need_b() -> Int uses { CapB } = { 2 }

fn countdown(x: Int) -> Int
  decreases if x >= 0 { x } else { 0 }
= {
  if x <= 0 { need_b() } else { countdown(x: x - 1) }
}

pub export fn run(x: Int) -> Int uses { CapB } = {
  countdown(x: x)
}
`,
        });
        const p2 = runTautc(bin, ["check", "--fix", "--json", proj2]);
        assertEq(p2.signal, null, "decreases-ge signal");
        const j2 = parseJsonOut<{ ok: boolean; fixed_files: string[] }>(p2.stdout, "decreases-ge json");
        assertEq(j2.ok, true, `decreases-ge ok (out=${p2.stdout})`);
        assert(j2.fixed_files.length === 1, "decreases-ge fixed_files length 1");
        const a2 = readFileSync(join(proj2, "src/App/Mod.tt"), "utf8");
        assert(a2.includes("uses { CapB }") && a2.includes("x >= 0"), `decreases-ge corrupted >=:\n${a2}`);
        assert(a2.indexOf("uses { CapB }", a2.indexOf("fn countdown")) < a2.indexOf("decreases"), `uses must appear before decreases:\n${a2}`);
      },
    },

    // 15. Astra fix-raw.py & fix-escape.py: raw multiline strings & escaped backslashes before `--` (#622)
    {
      id: "cli/check-fix-raw-string-and-escaped-backslash",
      run: (bin, workDir) => {
        // Raw multiline strings containing fake `fn combine(...)` and odd quotes
        const rawCases = [
          "fn combine(x: Int) -> Int uses { CapA } = 0",
          "he said \"hello",
          "plain text",
        ];
        for (let idx = 0; idx < rawCases.length; idx++) {
          const rawLine = `\\\\${rawCases[idx]!}`;
          const proj = join(workDir, `fix-raw-${idx}`);
          writeFiles(proj, {
            "src/App/Mod.tt": `module App.Mod
level L1
realm server

-- preserve top comment
pub cap CapA in realm server
pub cap CapB in realm server

fn need_a() -> Int uses { CapA } = { 1 }
fn need_b() -> Int uses { CapB } = { 2 }

fn example() -> Text = {
  ${rawLine}
}

fn combine(x: Int) -> Int
  uses { CapA }
  requires x >= 0
= {
  need_a() + need_b() + x
}

pub export fn run(x: Int) -> Int uses { CapA, CapB } requires x >= 0 = {
  combine(x: x)
}
`,
          });
          const proc = runTautc(bin, ["check", "--fix", "--json", proj]);
          assertEq(proc.signal, null, `fix-raw-${idx} signal`);
          const j = parseJsonOut<{ ok: boolean }>(proc.stdout, `fix-raw-${idx} json`);
          assertEq(j.ok, true, `fix-raw-${idx} ok (out=${proc.stdout})`);
          const after = readFileSync(join(proj, "src/App/Mod.tt"), "utf8");
          assert(after.includes(rawLine), `fix-raw-${idx}: raw string line was mutated:\n${after}`);
          assert(after.includes("-- preserve top comment"), `fix-raw-${idx}: comment lost`);
          const re = runTautc(bin, ["check", "--json", proj]);
          assertEq(re.status, 0, `fix-raw-${idx}: post-fix check exit (${re.stdout})`);
        }

        // Escaped trailing backslash `"dir\\"` before `--` comments
        const escCases = ['"ok"', '"dir\\\\"'];
        for (let idx = 0; idx < escCases.length; idx++) {
          const lit = escCases[idx]!;
          const proj = join(workDir, `fix-esc-${idx}`);
          writeFiles(proj, {
            "src/App/Mod.tt": `module App.Mod
level L1
realm server

fn example() -> Text = ${lit}
-- preserve this comment!
pub cap CapA in realm server
pub cap CapB in realm server

fn need_a() -> Int uses { CapA } = { 1 }
fn need_b() -> Int uses { CapB } = { 2 }

fn combine(x: Int) -> Int
  uses { CapA }
  requires x >= 0
= {
  need_a() + need_b() + x
}

pub export fn run(x: Int) -> Int uses { CapA, CapB } requires x >= 0 = {
  combine(x: x)
}
`,
          });
          const proc = runTautc(bin, ["check", "--fix", "--json", proj]);
          assertEq(proc.signal, null, `fix-esc-${idx} signal`);
          const j = parseJsonOut<{ ok: boolean }>(proc.stdout, `fix-esc-${idx} json`);
          assertEq(j.ok, true, `fix-esc-${idx} ok (out=${proc.stdout})`);
          const after = readFileSync(join(proj, "src/App/Mod.tt"), "utf8");
          assert(after.includes("-- preserve this comment!"), `fix-esc-${idx}: comment stripped:\n${after}`);
          assert(after.includes("uses { CapA, CapB }"), `fix-esc-${idx}: uses not updated:\n${after}`);
        }
      },
    },
  ];
}

function main(): void {
  const binPath = process.argv[2];
  if (!binPath) {
    console.error("Usage: bun run compiler/tests/diff_audit_cli.ts <path-to-tautc>");
    console.error("       node compiler/tests/diff_audit_cli.ts <path-to-tautc>");
    process.exit(2);
  }

  const workDir = mkdtempSync(join(tmpdir(), "taut-audit-cli-"));
  const tests = buildTests();
  const started = performance.now();
  let failures = 0;

  try {
    for (const tc of tests) {
      try {
        tc.run(binPath, workDir);
      } catch (err) {
        failures++;
        console.error(`FAIL [${tc.id}]: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  const elapsedMs = performance.now() - started;
  if (failures > 0) {
    console.error(`FAIL: ${failures}/${tests.length} diff_audit_cli tests failed (${elapsedMs.toFixed(1)} ms)`);
    process.exit(1);
  }
  console.log(
    JSON.stringify(
      {
        status: "PASS",
        runtime: typeof Bun !== "undefined" ? `bun-${Bun.version}` : `node-${process.version}`,
        totalTests: tests.length,
        elapsedMs: Number(elapsedMs.toFixed(1)),
      },
      null,
      2,
    ),
  );
}

main();
