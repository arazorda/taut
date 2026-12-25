/**
 * Taut Phase 1 — Commit 43 Integration Test Suite (`taut_core` Resolver & Fail-Closed `realm` DAG).
 *
 * Cross-runtime safe on both Bun and Node v26.
 *
 * Usage:
 *   bun run compiler/tests/diff_resolve.ts <path-to-tautc> [--strict-code]
 *   node compiler/tests/diff_resolve.ts <path-to-tautc> [--strict-code]
 *   bun run compiler/tests/diff_resolve.ts --self-check
 *
 * Invokes `tautc __diff-resolve <project-root>` and validates the JSON envelope (`#284`):
 *   {
 *     "ok": true | false,
 *     "modules": [{ "name": "...", "path": "...", "level": "...", "realm": "...", "explicit_realm": true, "imports": [...], "exports": [...] }],
 *     "topo_order": [...],
 *     "diagnostics": [{ "code": "...", "file": "...", "line": 1, "col": 1, "message": "..." }]
 *   }
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const CORES_DIR = resolve(REPO_ROOT, "phase0/0b-verify/cores");

interface ResolveModule {
  name: string;
  path: string;
  level: string;
  realm: string;
  explicit_realm: boolean;
  imports: string[];
  exports: string[];
}

interface ResolveDiag {
  code: string;
  file: string;
  line: number;
  col: number;
  message: string;
}

interface ResolveOutput {
  ok: boolean;
  modules: ResolveModule[];
  topo_order: string[];
  diagnostics: ResolveDiag[];
}

interface ProjectCase {
  id: string;
  files: Record<string, string>;
  expectOk: boolean;
  expectedErrorCode?: string;
  check?: (out: ResolveOutput) => string | null;
}

function writeProject(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "taut-resolve-"));
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(root, relPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  return root;
}

function findMod(out: ResolveOutput, name: string): ResolveModule | undefined {
  return out.modules.find((m) => m.name === name);
}

function indexOf(arr: string[], item: string): number {
  return arr.indexOf(item);
}

function buildCases(): ProjectCase[] {
  const ledger = readFileSync(resolve(CORES_DIR, "ledger.tt"), "utf8");
  const inventory = readFileSync(resolve(CORES_DIR, "inventory.tt"), "utf8");
  const invoice = readFileSync(resolve(CORES_DIR, "invoice.tt"), "utf8");

  return [
    // =========================================================================
    // Positive Cases
    // =========================================================================
    {
      id: "pos/3-cores-project",
      files: {
        "src/Billing/Ledger.tt": ledger,
        "src/Inventory/Reserve.tt": inventory,
        "src/Billing/Invoice.tt": invoice,
      },
      expectOk: true,
      check: (out) => {
        if (out.modules.length !== 3) return `expected 3 modules, got ${out.modules.length}`;
        const expectedTopo = ["Billing.Invoice", "Billing.Ledger", "Inventory.Reserve"];
        if (JSON.stringify(out.topo_order) !== JSON.stringify(expectedTopo)) {
          return `topo_order: expected ${JSON.stringify(expectedTopo)}, got ${JSON.stringify(out.topo_order)}`;
        }
        const led = findMod(out, "Billing.Ledger");
        if (!led) return "missing Billing.Ledger";
        if (led.realm !== "shared" || !led.explicit_realm) return `bad Ledger realm: ${JSON.stringify(led)}`;
        if (!led.exports.includes("transfer") || !led.exports.includes("Usd")) {
          return `missing Ledger exports: ${JSON.stringify(led.exports)}`;
        }
        if (out.diagnostics.length !== 0) return `unexpected diagnostics: ${JSON.stringify(out.diagnostics)}`;
        return null;
      },
    },
    {
      id: "pos/realm-dag-legal-and-topo",
      files: {
        "src/Shared/Base.tt": "module Shared.Base\nlevel L1\nrealm shared\n\npub fn one() -> Int = { 1 }\nfn secret_helper() -> Int = { 2 }\n",
        "src/Shared/Types.tt": "module Shared.Types\nlevel L1\nrealm shared\n\nimport Shared.Base\n\npub fn two() -> Int = { Shared.Base.one() + 1 }\n",
        "src/Client/Ui.tt": "module Client.Ui\nlevel L1\nrealm client\n\nimport Shared.Types\n\npub fn render() -> Int = { Shared.Types.two() }\n",
        "src/Server/Api.tt": "module Server.Api\nlevel L1\nrealm server\n\nimport Shared.Types\n\npub fn handle() -> Int = { Shared.Types.two() }\n",
      },
      expectOk: true,
      check: (out) => {
        const base = findMod(out, "Shared.Base");
        if (!base) return "missing Shared.Base";
        if (!base.exports.includes("one")) return `missing pub export 'one': ${JSON.stringify(base.exports)}`;
        if (base.exports.includes("secret_helper")) return `private 'secret_helper' leaked into exports: ${JSON.stringify(base.exports)}`;
        const t = out.topo_order;
        if (indexOf(t, "Shared.Base") >= indexOf(t, "Shared.Types")) return `topo violated Base < Types: ${JSON.stringify(t)}`;
        if (indexOf(t, "Shared.Types") >= indexOf(t, "Client.Ui")) return `topo violated Types < Client: ${JSON.stringify(t)}`;
        if (indexOf(t, "Shared.Types") >= indexOf(t, "Server.Api")) return `topo violated Types < Server: ${JSON.stringify(t)}`;
        return null;
      },
    },
    {
      id: "pos/leaf-collision-full-path",
      files: {
        "src/A/User.tt": "module A.User\nlevel L1\nrealm shared\n\npub fn id() -> Int = { 1 }\n",
        "src/B/User.tt": "module B.User\nlevel L1\nrealm shared\n\npub fn id() -> Int = { 2 }\n",
        "src/App/Main.tt": "module App.Main\nlevel L1\nrealm shared\n\nimport A.User\nimport B.User\n\npub fn total() -> Int = { A.User.id() + B.User.id() }\n",
      },
      expectOk: true,
      check: (out) => {
        const t = out.topo_order;
        if (indexOf(t, "A.User") >= indexOf(t, "App.Main") || indexOf(t, "B.User") >= indexOf(t, "App.Main")) {
          return `topo order invalid: ${JSON.stringify(t)}`;
        }
        return null;
      },
    },
    {
      id: "pos/omitted-realm-is-server-importable-by-server",
      files: {
        "src/Internal/Secret.tt": "module Internal.Secret\nlevel L1\n\npub fn key() -> Int = { 7 }\n",
        "src/Server/Boot.tt": "module Server.Boot\nlevel L1\nrealm server\n\nimport Internal.Secret\n\npub fn run() -> Int = { Internal.Secret.key() }\n",
      },
      expectOk: true,
      check: (out) => {
        const sec = findMod(out, "Internal.Secret");
        if (!sec) return "missing Internal.Secret";
        if (sec.explicit_realm !== false) return `expected explicit_realm=false, got ${JSON.stringify(sec)}`;
        if (sec.realm !== "server") return `omitted realm must fail closed to 'server', got ${sec.realm}`;
        return null;
      },
    },
    {
      id: "pos/cap-realm-compatible",
      files: {
        "src/Shared/Caps.tt": "module Shared.Caps\nlevel L1\nrealm shared\n\npub cap Clock in realm shared\n",
        "src/Server/Db.tt": "module Server.Db\nlevel L1\nrealm server\n\nimport Shared.Caps\n\npub cap OrdersDb in realm server\npub fn read() -> Int uses { OrdersDb } = { 1 }\n",
        "src/Client/Intl.tt": "module Client.Intl\nlevel L1\nrealm client\n\nimport Shared.Caps\n\npub cap HostIntl in realm client\npub fn fmt() -> Int uses { HostIntl } = { 1 }\n",
      },
      expectOk: true,
    },
    {
      id: "pos/core-builtin-imports",
      files: {
        "src/Demo/CoreUse.tt": "module Demo.CoreUse\nlevel L1\nrealm shared\n\nimport Core.Text\nimport Core.Array\nimport Core.Decimal\n\npub fn ok() -> Int = { 0 }\n",
      },
      expectOk: true,
    },

    // =========================================================================
    // Negative Cases
    // =========================================================================
    {
      id: "neg/module-path-mismatch",
      files: {
        "src/Billing/Wrong.tt": "module Billing.Ledger\nlevel L1\nrealm shared\n\npub fn x() -> Int = { 1 }\n",
      },
      expectOk: false,
      expectedErrorCode: "ModulePathMismatch",
    },
    {
      id: "neg/module-not-found",
      files: {
        "src/App/Main.tt": "module App.Main\nlevel L1\nrealm shared\n\nimport Missing.Dep\n\npub fn x() -> Int = { 1 }\n",
      },
      expectOk: false,
      expectedErrorCode: "ModuleNotFound",
    },
    {
      id: "neg/cycle-2-node",
      files: {
        "src/A.tt": "module A\nlevel L1\nrealm shared\n\nimport B\n\npub fn a() -> Int = { 1 }\n",
        "src/B.tt": "module B\nlevel L1\nrealm shared\n\nimport A\n\npub fn b() -> Int = { 2 }\n",
      },
      expectOk: false,
      expectedErrorCode: "ImportCycle",
      check: (out) => {
        const d = out.diagnostics.find((x) => x.code === "ImportCycle");
        if (!d) return "missing ImportCycle diagnostic";
        if (!d.message.includes("A") || !d.message.includes("B")) {
          return `cycle diagnostic should trace A and B: ${d.message}`;
        }
        return null;
      },
    },
    {
      id: "neg/cycle-3-node",
      files: {
        "src/A.tt": "module A\nlevel L1\nrealm shared\n\nimport B\n\npub fn a() -> Int = { 1 }\n",
        "src/B.tt": "module B\nlevel L1\nrealm shared\n\nimport C\n\npub fn b() -> Int = { 2 }\n",
        "src/C.tt": "module C\nlevel L1\nrealm shared\n\nimport A\n\npub fn c() -> Int = { 3 }\n",
      },
      expectOk: false,
      expectedErrorCode: "ImportCycle",
      check: (out) => {
        const d = out.diagnostics.find((x) => x.code === "ImportCycle");
        if (!d) return "missing ImportCycle diagnostic";
        if (!d.message.includes("A") || !d.message.includes("B") || !d.message.includes("C")) {
          return `cycle diagnostic should trace A, B, and C: ${d.message}`;
        }
        return null;
      },
    },
    {
      id: "neg/realm-shared-to-server",
      files: {
        "src/Srv.tt": "module Srv\nlevel L1\nrealm server\n\npub fn s() -> Int = { 1 }\n",
        "src/Shd.tt": "module Shd\nlevel L1\nrealm shared\n\nimport Srv\n\npub fn x() -> Int = { 2 }\n",
      },
      expectOk: false,
      expectedErrorCode: "RealmViolation",
    },
    {
      id: "neg/realm-shared-to-client",
      files: {
        "src/Cli.tt": "module Cli\nlevel L1\nrealm client\n\npub fn c() -> Int = { 1 }\n",
        "src/Shd.tt": "module Shd\nlevel L1\nrealm shared\n\nimport Cli\n\npub fn x() -> Int = { 2 }\n",
      },
      expectOk: false,
      expectedErrorCode: "RealmViolation",
    },
    {
      id: "neg/realm-client-to-server",
      files: {
        "src/Srv.tt": "module Srv\nlevel L1\nrealm server\n\npub fn s() -> Int = { 1 }\n",
        "src/Cli.tt": "module Cli\nlevel L1\nrealm client\n\nimport Srv\n\npub fn x() -> Int = { 2 }\n",
      },
      expectOk: false,
      expectedErrorCode: "RealmViolation",
    },
    {
      id: "neg/realm-client-to-omitted",
      files: {
        "src/Internal.tt": "module Internal\nlevel L1\n\npub fn secret() -> Int = { 1 }\n",
        "src/Cli.tt": "module Cli\nlevel L1\nrealm client\n\nimport Internal\n\npub fn x() -> Int = { 2 }\n",
      },
      expectOk: false,
      expectedErrorCode: "RealmViolation",
    },
    {
      id: "neg/realm-shared-to-omitted",
      files: {
        "src/Internal.tt": "module Internal\nlevel L1\n\npub fn secret() -> Int = { 1 }\n",
        "src/Shd.tt": "module Shd\nlevel L1\nrealm shared\n\nimport Internal\n\npub fn x() -> Int = { 2 }\n",
      },
      expectOk: false,
      expectedErrorCode: "RealmViolation",
    },
    {
      id: "neg/realm-server-to-client",
      files: {
        "src/Cli.tt": "module Cli\nlevel L1\nrealm client\n\npub fn c() -> Int = { 1 }\n",
        "src/Srv.tt": "module Srv\nlevel L1\nrealm server\n\nimport Cli\n\npub fn x() -> Int = { 2 }\n",
      },
      expectOk: false,
      expectedErrorCode: "RealmViolation",
    },
    {
      id: "neg/duplicate-declaration",
      files: {
        "src/Dup.tt": "module Dup\nlevel L1\nrealm shared\n\npub fn foo() -> Int = { 1 }\npub fn foo() -> Int = { 2 }\n",
      },
      expectOk: false,
      expectedErrorCode: "DuplicateDeclaration",
    },
    {
      id: "neg/cap-server-in-client",
      files: {
        "src/Cli.tt": "module Cli\nlevel L1\nrealm client\n\npub cap Db in realm server\n",
      },
      expectOk: false,
      expectedErrorCode: "RealmViolation",
    },
    {
      id: "neg/cap-server-in-shared",
      files: {
        "src/Shd.tt": "module Shd\nlevel L1\nrealm shared\n\npub cap Db in realm server\n",
      },
      expectOk: false,
      expectedErrorCode: "RealmViolation",
    },
    {
      id: "neg/cap-client-in-server",
      files: {
        "src/Srv.tt": "module Srv\nlevel L1\nrealm server\n\npub cap Dom in realm client\n",
      },
      expectOk: false,
      expectedErrorCode: "RealmViolation",
    },
    {
      id: "neg/ambiguous-leaf-qualifier",
      files: {
        "src/A/User.tt": "module A.User\nlevel L1\nrealm shared\n\npub fn id() -> Int = { 1 }\n",
        "src/B/User.tt": "module B.User\nlevel L1\nrealm shared\n\npub fn id() -> Int = { 2 }\n",
        "src/App/Main.tt": "module App.Main\nlevel L1\nrealm shared\n\nimport A.User\nimport B.User\n\npub fn bad() -> Int = { User.id() }\n",
      },
      expectOk: false,
      expectedErrorCode: "AmbiguousModuleQualifier",
    },
    {
      id: "neg/private-symbol-access",
      files: {
        "src/Other.tt": "module Other\nlevel L1\nrealm shared\n\nfn secret() -> Int = { 42 }\npub fn ok() -> Int = { 1 }\n",
        "src/App/Main.tt": "module App.Main\nlevel L1\nrealm shared\n\nimport Other\n\npub fn bad() -> Int = { Other.secret() }\n",
      },
      expectOk: false,
      expectedErrorCode: "PrivateSymbolAccess",
    },
    {
      id: "neg/private-foreign-fn-access",
      files: {
        "src/Other.tt": "module Other\nlevel L1\nrealm server\n\nforeign npm \"pg\" as Pg\nforeign fn Pg.query(x: Int) -> Int\n",
        "src/App.tt": "module App\nlevel L1\nrealm server\n\nimport Other\n\npub fn go() -> Int = { Other.Pg.query(x: 1) }\n",
      },
      expectOk: false,
      expectedErrorCode: "PrivateSymbolAccess",
    },
    {
      id: "pos/overlapping-module-prefix",
      files: {
        "src/A.tt": "module A\nlevel L1\nrealm shared\n\ntype B = | Bx\n",
        "src/A/B.tt": "module A.B\nlevel L1\nrealm shared\n\npub fn foo() -> Int = { 1 }\n",
        "src/App.tt": "module App\nlevel L1\nrealm shared\n\nimport A\nimport A.B\n\npub fn go() -> Int = { A.B.foo() }\n",
      },
      expectOk: true,
    },
    {
      id: "pos/cap-multi-realm-client-server",
      files: {
        "src/Cli.tt": "module Cli\nlevel L1\nrealm client\n\npub cap HostIntl in realm client | server\n",
        "src/Srv.tt": "module Srv\nlevel L1\nrealm server\n\npub cap HostIntl in realm client | server\n",
      },
      expectOk: true,
    },
    {
      id: "neg/cap-multi-realm-in-shared",
      files: {
        "src/Shd.tt": "module Shd\nlevel L1\nrealm shared\n\npub cap HostIntl in realm client | server\n",
      },
      expectOk: false,
      expectedErrorCode: "RealmViolation",
    },
  ];
}

function runResolve(
  binPath: string,
  projectRoot: string,
): { ok: true; out: ResolveOutput } | { ok: false; err: string } {
  const p = spawnSync(binPath, ["__diff-resolve", projectRoot], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (p.error) return { ok: false, err: `spawn error: ${p.error.message}` };
  if (p.status !== 0) return { ok: false, err: `exit ${p.status}: ${p.stderr.trim()}` };
  try {
    return { ok: true, out: JSON.parse(p.stdout.trim()) as ResolveOutput };
  } catch (e) {
    return { ok: false, err: `invalid JSON: ${p.stdout.slice(0, 300)} (${String(e)})` };
  }
}

function main(): void {
  const args = process.argv.slice(2);
  let selfCheck = false;
  let strictCode = false;
  let binPath: string | null = null;

  for (const a of args) {
    if (a === "--self-check") selfCheck = true;
    else if (a === "--strict-code") strictCode = true;
    else if (!binPath) binPath = a;
    else throw new Error(`Unexpected argument: ${a}`);
  }

  const cases = buildCases();
  const posCount = cases.filter((c) => c.expectOk).length;
  const negCount = cases.filter((c) => !c.expectOk).length;

  if (selfCheck) {
    // Verify temp project materialization + cleanup
    const root = writeProject(cases[0]!.files);
    rmSync(root, { recursive: true, force: true });
    console.log(JSON.stringify({ status: "SELF_CHECK_OK", totalCases: cases.length, posCount, negCount }, null, 2));
    return;
  }

  if (!binPath) {
    console.error("Usage: bun run compiler/tests/diff_resolve.ts <path-to-tautc> [--strict-code]");
    console.error("       bun run compiler/tests/diff_resolve.ts --self-check");
    process.exit(2);
  }

  const started = performance.now();
  let failures = 0;

  for (const tc of cases) {
    const root = writeProject(tc.files);
    try {
      const r = runResolve(binPath, root);
      if (!r.ok) {
        console.error(`RUN FAIL [${tc.id}]: ${r.err}`);
        failures++;
        continue;
      }
      const out = r.out;
      if (out.ok !== tc.expectOk) {
        console.error(`OK MISMATCH [${tc.id}]: expected ok=${tc.expectOk}, got ${JSON.stringify(out)}`);
        failures++;
        continue;
      }
      if (!tc.expectOk) {
        if (out.diagnostics.length === 0) {
          console.error(`NO DIAG [${tc.id}]: expected ${tc.expectedErrorCode}, got empty diagnostics`);
          failures++;
          continue;
        }
        if (strictCode && tc.expectedErrorCode) {
          const hasCode = out.diagnostics.some((d) => d.code === tc.expectedErrorCode);
          if (!hasCode) {
            console.error(
              `CODE MISMATCH [${tc.id}]: expected ${tc.expectedErrorCode}, got ${JSON.stringify(out.diagnostics)}`,
            );
            failures++;
            continue;
          }
        }
      }
      if (tc.check) {
        const msg = tc.check(out);
        if (msg !== null) {
          console.error(`ASSERT FAIL [${tc.id}]: ${msg}`);
          failures++;
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  const elapsedMs = performance.now() - started;
  if (failures > 0) {
    console.error(`FAIL: ${failures}/${cases.length} cases failed (${elapsedMs.toFixed(1)} ms)`);
    process.exit(1);
  }
  console.log(
    JSON.stringify(
      {
        status: "PASS",
        totalCases: cases.length,
        posCount,
        negCount,
        strictCode,
        elapsedMs: Number(elapsedMs.toFixed(1)),
      },
      null,
      2,
    ),
  );
}

main();
