/**
 * Taut Phase 1 — Permanent 565-Probe Adversarial Differential Suite
 * (Ported from External Review Gate #1 v2–v4 into `compiler/tests/opus_probes/`).
 *
 * Runs ALL 565 probes in `{a,b,c,d,e,f,h,k,m,r,n,z,y}.txt` LIVE against BOTH:
 *   - frozen Phase 0A oracle (`parseModule` + `typecheckModule`/`typecheckProgram`)
 *   - native `tautc __diff-typecheck`
 *
 * Usage:
 *   bun run compiler/tests/diff_opus_probes.ts <path-to-tautc> [--filter <substr>]
 *   node compiler/tests/diff_opus_probes.ts <path-to-tautc> [--filter <substr>]
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { oracleInput } from "./oracleInput.ts";
import { parseModule } from "../../phase0/0a-kernel/src/parser.ts";
import { typecheckModule, typecheckProgram } from "../../phase0/0a-kernel/src/typecheck.ts";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const PROBES_DIR = resolve(THIS_DIR, "opus_probes");
const DEFAULT_HEADER = "module Test.Mod\nrealm shared\n";
const PROBE_FILES = ["a", "b", "c", "d", "e", "f", "h", "k", "m", "r", "n", "z", "y"];

function spawnWithRetry(
  binPath: string,
  args: string[],
  input?: string,
) {
  const opts = {
    input,
    encoding: "utf8" as const,
    timeout: 10000,
    maxBuffer: 1 << 26,
  };
  let r = spawnSync(binPath, args, opts);
  if (r.error && (r.error as NodeJS.ErrnoException).code === "ETIMEDOUT") {
    r = spawnSync(binPath, args, opts);
  }
  return r;
}

// Check both sides of known differences. Phase 0A has no cap declarations
// and misses these escapes of ArrayBuilder methods and captured regions.
const expectedDiagnostics = new Map<string, [oracle: string, native: string]>([
  ["e:realm-omitted-cap", ["UnexpectedToken", "ACCEPT"]],
  ["d:cap-private-xmod", ["UnexpectedToken", "PrivateSymbolAccess"]],
  ["r:reg-pipe-into-outer-closure", ["ACCEPT", "TypeMismatch"]],
  ["y:push-self-let", ["ACCEPT", "TypeMismatch"]],
  ["y:push-self-method-inner", ["ACCEPT", "TypeMismatch"]],
  ["y:pushval-tuple-escape", ["ACCEPT", "TypeMismatch"]],
  ["y:put-pipe", ["ACCEPT", "TypeMismatch"]],
]);

function main(): void {
  const args = process.argv.slice(2);
  let binPath: string | null = null;
  let filter: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--filter" && i + 1 < args.length) filter = args[++i]!;
    else if (!binPath) binPath = a;
    else throw new Error(`Unexpected arg: ${a}`);
  }
  if (!binPath) {
    console.error("Usage: bun run compiler/tests/diff_opus_probes.ts <path-to-tautc> [--filter <substr>]");
    process.exit(2);
  }

  let total = 0;
  let same = 0;
  const checked = new Set<string>();
  let unsound = 0;
  let falserej = 0;
  let crashes = 0;
  const failures: string[] = [];
  const started = performance.now();

  for (const f of PROBE_FILES) {
    const text = readFileSync(resolve(PROBES_DIR, `${f}.txt`), "utf8");
    const cases = text
      .split(/^### /m)
      .slice(1)
      .map((s) => {
        const idx = s.indexOf("\n");
        return { id: `${f}:${s.slice(0, idx).trim()}`, body: s.slice(idx + 1) };
      });

    for (const c of cases) {
      if (filter && !c.id.includes(filter)) continue;
      total++;

      const isMulti = /^=== (.+)$/m.test(c.body);
      let files: Record<string, string> | null = null;
      let src = "";
      if (isMulti) {
        files = {};
        for (const p of c.body.split(/^=== /m).slice(1)) {
          const idx = p.indexOf("\n");
          files[p.slice(0, idx).trim()] = p.slice(idx + 1);
        }
      } else {
        src = (/^module /m.test(c.body) ? "" : DEFAULT_HEADER) + c.body;
      }

      let oracleCode = "ACCEPT";
      let oracleRes = "ACCEPT";
      try {
        if (files) typecheckProgram(Object.values(files).map((s) => parseModule(oracleInput(s))));
        else typecheckModule(parseModule(oracleInput(src)));
      } catch (err: any) {
        oracleCode = err.code ?? err.name;
        oracleRes = `reject ${oracleCode}: ${String(err.message).slice(0, 90).replace(/\n/g, " ")}`;
      }

      let r;
      if (files) {
        const d = mkdtempSync(join(tmpdir(), "taut-opus-"));
        try {
          for (const [k, v] of Object.entries(files)) {
            const abs = join(d, k);
            mkdirSync(dirname(abs), { recursive: true });
            writeFileSync(abs, v, "utf8");
          }
          r = spawnWithRetry(binPath, ["__diff-typecheck", d]);
        } finally {
          rmSync(d, { recursive: true, force: true });
        }
      } else {
        r = spawnWithRetry(binPath, ["__diff-typecheck", "--stdin"], src);
      }

      let nativeCode = "";
      let tautcRes = "";
      let isCrash = false;
      try {
        if (r.signal !== null || r.status !== 0) {
          isCrash = true;
          tautcRes = `CRASH status=${r.status} sig=${r.signal} ${(r.stderr || "").slice(0, 120).replace(/\n/g, " ")}`;
        } else {
          const j = JSON.parse(r.stdout.trim());
          nativeCode = j.ok ? "ACCEPT" : j.diagnostics[0].code;
          tautcRes = j.ok
            ? "ACCEPT"
            : `reject ${j.diagnostics
                .slice(0, 2)
                .map((d: any) => `${d.code}@${d.line}: ${String(d.message).slice(0, 70)}`)
                .join(" | ")}`;
        }
      } catch {
        isCrash = true;
        tautcRes = `CRASH bad-json status=${r.status} sig=${r.signal}`;
      }

      const oa = oracleRes === "ACCEPT";
      const ta = tautcRes === "ACCEPT";
      const expected = expectedDiagnostics.get(c.id);
      if (isCrash) {
        crashes++;
        failures.push(`CRASH [${c.id}]\n    oracle: ${oracleRes}\n    tautc : ${tautcRes}`);
      } else if (expected) {
        if (oracleCode === expected[0] && nativeCode === expected[1]) {
          checked.add(c.id);
        } else {
          failures.push(`EXPECTED [${c.id}] ${expected.join(" / ")}, got ${oracleRes} / ${tautcRes}`);
        }
      } else if (oa === ta) {
        same++;
      } else if (ta) {
        unsound++;
        failures.push(`UNSOUND [${c.id}]\n    oracle: ${oracleRes}\n    tautc : ${tautcRes}`);
      } else {
        falserej++;
        failures.push(`FALSEREJ [${c.id}]\n    oracle: ${oracleRes}\n    tautc : ${tautcRes}`);
      }
    }
  }

  for (const id of expectedDiagnostics.keys()) {
    if ((!filter || id.includes(filter)) && !checked.has(id)) failures.push(`Missing or failed probe: ${id}`);
  }
  const elapsedMs = performance.now() - started;
  console.log(
    JSON.stringify(
      {
        status: failures.length === 0 ? "PASS" : "FAIL",
        total,
        same,
        checkedDifferences: checked.size,
        unsound,
        falserej,
        crashes,
        elapsedMs: Number(elapsedMs.toFixed(1)),
      },
      null,
      2,
    ),
  );
  if (failures.length > 0) {
    console.error(failures.join("\n"));
    process.exit(1);
  }
}

main();
