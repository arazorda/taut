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

import { parseBin, runCases, mkTmp, writeFiles, REPO_ROOT } from "./helpers/harness.ts";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const BIN = parseBin();

const CORES_DIR = resolve(REPO_ROOT, "compiler/tests/cores");

interface ResolveModule {
  name: string;
  path: string;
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
    // Positive Cases
    {
      id: "pos/cap-realm-compatible",
      files: {
        "src/Shared/Caps.tt": "module Shared.Caps\nrealm shared\n\npub cap Clock in realm shared\n",
        "src/Server/Db.tt": "module Server.Db\nrealm server\n\nimport Shared.Caps\n\npub cap OrdersDb in realm server\npub fn read() -> Int uses { OrdersDb } = { 1 }\n",
        "src/Client/Intl.tt": "module Client.Intl\nrealm client\n\nimport Shared.Caps\n\npub cap HostIntl in realm client\npub fn fmt() -> Int uses { HostIntl } = { 1 }\n",
      },
      expectOk: true,
    },

    // Negative Cases
    {
      id: "neg/module-path-mismatch",
      files: {
        "src/Billing/Wrong.tt": "module Billing.Ledger\nrealm shared\n\npub fn x() -> Int = { 1 }\n",
      },
      expectOk: false,
      expectedErrorCode: "ModulePathMismatch",
    },
    {
      id: "neg/module-not-found",
      files: {
        "src/App/Main.tt": "module App.Main\nrealm shared\n\nimport Missing.Dep\n\npub fn x() -> Int = { 1 }\n",
      },
      expectOk: false,
      expectedErrorCode: "ModuleNotFound",
    },
    {
      id: "neg/cycle-3-node",
      files: {
        "src/A.tt": "module A\nrealm shared\n\nimport B\n\npub fn a() -> Int = { 1 }\n",
        "src/B.tt": "module B\nrealm shared\n\nimport C\n\npub fn b() -> Int = { 2 }\n",
        "src/C.tt": "module C\nrealm shared\n\nimport A\n\npub fn c() -> Int = { 3 }\n",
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
      id: "neg/realm-client-to-omitted",
      files: {
        "src/Internal.tt": "module Internal\n\npub fn secret() -> Int = { 1 }\n",
        "src/Cli.tt": "module Cli\nrealm client\n\nimport Internal\n\npub fn x() -> Int = { 2 }\n",
      },
      expectOk: false,
      expectedErrorCode: "RealmViolation",
    },
    {
      id: "neg/realm-server-to-client",
      files: {
        "src/Cli.tt": "module Cli\nrealm client\n\npub fn c() -> Int = { 1 }\n",
        "src/Srv.tt": "module Srv\nrealm server\n\nimport Cli\n\npub fn x() -> Int = { 2 }\n",
      },
      expectOk: false,
      expectedErrorCode: "RealmViolation",
    },
    {
      id: "neg/duplicate-declaration",
      files: {
        "src/Dup.tt": "module Dup\nrealm shared\n\npub fn foo() -> Int = { 1 }\npub fn foo() -> Int = { 2 }\n",
      },
      expectOk: false,
      expectedErrorCode: "DuplicateDeclaration",
    },
    {
      id: "neg/cap-server-in-shared",
      files: {
        "src/Shd.tt": "module Shd\nrealm shared\n\npub cap Db in realm server\n",
      },
      expectOk: false,
      expectedErrorCode: "RealmViolation",
    },
    {
      id: "neg/private-symbol-access",
      files: {
        "src/Other.tt": "module Other\nrealm shared\n\nfn secret() -> Int = { 42 }\npub fn ok() -> Int = { 1 }\n",
        "src/App/Main.tt": "module App.Main\nrealm shared\n\nimport Other\n\npub fn bad() -> Int = { Other.secret() }\n",
      },
      expectOk: false,
      expectedErrorCode: "PrivateSymbolAccess",
    },
    {
      id: "neg/private-foreign-fn-access",
      files: {
        "src/Other.tt": "module Other\nrealm server\n\nforeign npm \"pg\" as Pg\nforeign fn Pg.query(x: Int) -> Int\n",
        "src/App.tt": "module App\nrealm server\n\nimport Other\n\npub fn go() -> Int = { Other.Pg.query(x: 1) }\n",
      },
      expectOk: false,
      expectedErrorCode: "PrivateSymbolAccess",
    },
    {
      id: "pos/overlapping-module-prefix",
      files: {
        "src/A.tt": "module A\nrealm shared\n\ntype B = | Bx\n",
        "src/A/B.tt": "module A.B\nrealm shared\n\npub fn foo() -> Int = { 1 }\n",
        "src/App.tt": "module App\nrealm shared\n\nimport A\nimport A.B\n\npub fn go() -> Int = { A.B.foo() }\n",
      },
      expectOk: true,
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

await runCases(buildCases(), (tc) => {
  const root = mkTmp();
  writeFiles(root, tc.files);
  const r = runResolve(BIN, root);
  if (!r.ok) throw new Error(r.err);
  const { out } = r;
  if (out.ok !== tc.expectOk) throw new Error(`expected ok=${tc.expectOk}, got ${JSON.stringify(out)}`);
  if (!tc.expectOk && !out.diagnostics.some((d) => !tc.expectedErrorCode || d.code === tc.expectedErrorCode)) {
    throw new Error(`expected ${tc.expectedErrorCode}, got ${JSON.stringify(out.diagnostics)}`);
  }
  const msg = tc.check?.(out) ?? null;
  if (msg !== null) throw new Error(msg);
});
