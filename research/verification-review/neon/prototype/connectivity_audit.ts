/**
 * Static Call-Graph Runtime Connectivity & Boundary-Assumption Auditor
 * (Prototype implementation of Design C's Connectivity & Boundary Integrity Pass).
 *
 * Detects four classes of verification-vs-runtime failure that Taut v3.3 misses:
 *   1. `UnwiredPolicyModule`: A pure/verified `.tt` module with 0 callers from
 *      any production entrypoint (`export`, `app`, `remote fn`, or runtime `.mjs`).
 *   2. `DisconnectedJsRuntime`: A sibling `runtime/*.mjs` file that implements
 *      runtime behavior without importing any compiled `.tt` policy module.
 *   3. `UncheckedCallerPrecondition`: An effectful/unverified caller invoking a
 *      function with an explicit `requires` clause (e.g. `Array.len(items) <= 5`)
 *      without an apparent guard or domain narrowing.
 *   4. `IgnoredWireIdentityField`: A wire-to-state-machine adapter (e.g.
 *      `wire_to_server_msg`) that receives a wire DTO carrying identity fields
 *      (`order_id`, `order_version`, `op_seq`, `amount_text`) checked by the
 *      machine's `on_server` law, yet discards them in favor of a local fallback.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";

export interface ConnectivityFinding {
  kind:
    | "UnwiredPolicyModule"
    | "DisconnectedJsRuntime"
    | "UncheckedCallerPrecondition"
    | "IgnoredWireIdentityField"
    | "TautologicalConstantProof";
  severity: "error" | "warning";
  file: string;
  symbol: string;
  detail: string;
}

function walkFiles(dir: string, exts: string[], out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const abs = join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === "node_modules" || ent.name === ".blood" || ent.name === ".taut-cache") continue;
      walkFiles(abs, exts, out);
    } else if (ent.isFile() && exts.some((e) => ent.name.endsWith(e))) {
      out.push(abs);
    }
  }
  return out;
}

export function auditProjectConnectivity(projectDir: string, repoRoot: string): ConnectivityFinding[] {
  const findings: ConnectivityFinding[] = [];
  const ttFiles = walkFiles(projectDir, [".tt"]);
  const mjsFiles = walkFiles(projectDir, [".mjs"]);

  interface ModInfo {
    rel: string;
    name: string;
    raw: string;
    imports: string[];
    hasExport: boolean;
    hasApp: boolean;
    hasRemote: boolean;
    hasView: boolean;
    requiresByFn: Map<string, string[]>;
  }

  const mods = new Map<string, ModInfo>();

  for (const abs of ttFiles) {
    const raw = readFileSync(abs, "utf8");
    const rel = relative(repoRoot, abs);
    const mMod = raw.match(/^module\s+([A-Za-z0-9_.]+)/m);
    if (!mMod) continue;
    const name = mMod[1];
    const imports = [...raw.matchAll(/^import\s+([A-Za-z0-9_.]+)/gm)].map((m) => m[1]);
    const hasExport = /^pub\s+export\s+(?:fn|machine|app|let)/m.test(raw);
    const hasApp = /^pub\s+export\s+app\s+/m.test(raw);
    const hasRemote = /^pub\s+remote\s+fn\s+/m.test(raw);
    const hasView = /^pub\s+view\s+/m.test(raw);

    const requiresByFn = new Map<string, string[]>();
    const fnRe = /^(?:@[a-zA-Z_]+\s*\n)*(?:pub\s+)?(?:export\s+)?fn\s+([a-zA-Z0-9_]+)([\s\S]*?)^=/gm;
    let fm: RegExpExecArray | null;
    while ((fm = fnRe.exec(raw)) !== null) {
      const fnName = fm[1];
      const header = fm[2];
      const reqs = [...header.matchAll(/^\s*requires\s+(.+)$/gm)].map((r) => r[1].trim());
      if (reqs.length > 0) {
        requiresByFn.set(fnName, reqs);
      }
      // Check for constant `= false` / `= true` with formal ensures (tautological constant proof)
      const afterEq = raw.slice(fm.index + fm[0].length).trimStart();
      const firstBodyLine = afterEq.split("\n")[0]?.trim() ?? "";
      if ((firstBodyLine === "false" || firstBodyLine === "true") && /\bensures\b/.test(header)) {
        findings.push({
          kind: "TautologicalConstantProof",
          severity: "warning",
          file: rel,
          symbol: `${name}.${fnName}`,
          detail: `Function returns literal \`${firstBodyLine}\` alongside a formal \`ensures\` clause; proves a constant, not runtime behavior.`,
        });
      }
    }

    mods.set(name, { rel, name, raw, imports, hasExport, hasApp, hasRemote, hasView, requiresByFn });
  }

  // Compute reverse import graph + JS runtime references
  const importedByTt = new Map<string, string[]>();
  for (const m of mods.values()) {
    for (const imp of m.imports) {
      const list = importedByTt.get(imp) ?? [];
      list.push(m.name);
      importedByTt.set(imp, list);
    }
  }

  // Check sibling runtime/*.mjs files
  const jsImportedMods = new Set<string>();
  for (const abs of mjsFiles) {
    const rel = relative(repoRoot, abs);
    const raw = readFileSync(abs, "utf8");
    const imports = [...raw.matchAll(/^\s*import\s+[^\n;]+/gm)].map((m) => m[0]);
    let linksAnyTt = false;
    for (const m of mods.values()) {
      if (imports.some((imp) => imp.includes(`${m.name}.mjs`))) {
        linksAnyTt = true;
        jsImportedMods.add(m.name);
      }
    }
    if (!linksAnyTt && mods.size > 0) {
      findings.push({
        kind: "DisconnectedJsRuntime",
        severity: "error",
        file: rel,
        symbol: basename(abs),
        detail: `Runtime JS file (${raw.split("\n").length} LOC) imports 0 compiled .tt policy modules from this package (${[...mods.keys()].join(", ")}). Verified .tt policies do NOT execute here.`,
      });
    }
  }

  // Flag unwired policy modules: no export/app/remote/view AND not imported by any module with export/app/remote/view or JS runtime
  const reachableFromEntry = new Set<string>();
  const queue: string[] = [];
  for (const m of mods.values()) {
    if (m.hasExport || m.hasApp || m.hasRemote || m.hasView || jsImportedMods.has(m.name)) {
      reachableFromEntry.add(m.name);
      queue.push(m.name);
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const mi = mods.get(cur);
    if (!mi) continue;
    for (const imp of mi.imports) {
      if (mods.has(imp) && !reachableFromEntry.has(imp)) {
        reachableFromEntry.add(imp);
        queue.push(imp);
      }
    }
  }
  for (const m of mods.values()) {
    if (!reachableFromEntry.has(m.name)) {
      findings.push({
        kind: "UnwiredPolicyModule",
        severity: "error",
        file: m.rel,
        symbol: m.name,
        detail: `Pure module has no \`export\`, \`app\`, \`remote\`, or \`view\` entrypoint and is never imported by any JS runtime or exported module (Model-Only / Dead Policy).`,
      });
    }
  }

  // Check cross-module calls to functions with `requires` from effectful/unverified callers
  for (const caller of mods.values()) {
    for (const imp of caller.imports) {
      const callee = mods.get(imp);
      if (!callee) continue;
      for (const [fnName, reqs] of callee.requiresByFn.entries()) {
        const callRe = new RegExp(`\\b${callee.name.replace(/\./g, "\\.")}\\.${fnName}\\s*\\(`, "g");
        if (callRe.test(caller.raw)) {
          // Check if caller enforces the numeric/length bound from `requires`
          for (const req of reqs) {
            const lenCap = req.match(/Array\.len\(([a-zA-Z0-9_]+)\)\s*<=\s*(\d+)/);
            if (lenCap) {
              const cap = lenCap[2];
              const hasGuard = new RegExp(`Array\\.len\\([^)]*\\)\\s*(?:<=|<|>|>=)\\s*${cap}`).test(caller.raw);
              if (!hasGuard) {
                findings.push({
                  kind: "UncheckedCallerPrecondition",
                  severity: "error",
                  file: caller.rel,
                  symbol: `${caller.name} -> ${callee.name}.${fnName}`,
                  detail: `Caller invokes \`${callee.name}.${fnName}\` (which requires \`${req}\`) without enforcing the \`<= ${cap}\` bound on loaded/persisted inputs.`,
                });
              }
            }
          }
        }
      }
    }
  }

  // Check wire adapter discarding wire DTO identity fields while constructing ServerMsg
  for (const m of mods.values()) {
    const chunks = m.raw.split(/(?=^(?:@[a-zA-Z_]+\s*\n)*(?:pub\s+)?(?:export\s+)?fn\s+)/m);
    for (const chunk of chunks) {
      const hm = chunk.match(/^(?:@[a-zA-Z_]+\s*\n)*(?:pub\s+)?(?:export\s+)?fn\s+([a-zA-Z0-9_]+)\s*\(([^)]*)\)\s*->\s*([A-Za-z0-9_.]*ServerMsg)\s*\n=\s*([\s\S]*)$/);
      if (!hm) continue;
      const fnName = hm[1];
      const params = hm[2];
      const body = hm[4];
      const wireParam = params.match(/([a-zA-Z0-9_]+)\s*:\s*[A-Za-z0-9_.]*Wire[A-Za-z0-9_]*/);
      if (!wireParam) continue;
      const wp = wireParam[1];
      const intentAssign = body.match(/intent\s*:\s*([a-zA-Z0-9_.]+)/);
      if (intentAssign && !body.includes(`${wp}.order_id`) && !body.includes(`${wp}.op_seq`)) {
        findings.push({
          kind: "IgnoredWireIdentityField",
          severity: "error",
          file: m.rel,
          symbol: `${m.name}.${fnName}`,
          detail: `Wire adapter constructs \`ServerMsg { intent: ${intentAssign[1]} }\` while ignoring \`${wp}.order_id\`, \`${wp}.order_version\`, \`${wp}.op_seq\`, and \`${wp}.amount_text\` — bypassing state-machine mismatched-intent protection on wire replies.`,
        });
      }
    }
  }

  return findings;
}
