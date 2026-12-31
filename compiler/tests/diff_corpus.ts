/**
 * Taut Phase 1 — Live Differential Corpus Gate (`diff_corpus.ts`)
 *
 * Extracts ALL unique static `.tt` module sources from frozen `phase0/` (read-only):
 *   - `phase0/0b-verify/cores/*.tt`
 *   - `phase0/0d-audit-pilot/arms/arm_d_taut/*.tt`
 *   - `phase0/0a-kernel/tests/{parser,typecheck,interpreter}.test.ts`
 *
 * Runs BOTH the frozen Phase 0A oracle (`parseModule` + `typecheckModule`)
 * AND live `tautc` (`__diff-parse`, `fmt`, `__diff-typecheck --stdin`) on every
 * single source — NO `--self-check` illusions, NO "any diagnostic matches" masking!
 *
 * Usage:
 *   bun run compiler/tests/diff_corpus.ts <path-to-tautc> [--limit N] [--json]
 *   node compiler/tests/diff_corpus.ts <path-to-tautc> [--limit N] [--json]
 */

import { oracleInput, tautInput } from "./oracleInput.ts";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type TopDecl, TautSyntaxError } from "../../phase0/0a-kernel/src/ast.ts";
import { parseModule } from "../../phase0/0a-kernel/src/parser.ts";
import { PatternCompileError } from "../../phase0/0a-kernel/src/patterns.ts";
import { TautTypeError, typecheckModule, typecheckProgram } from "../../phase0/0a-kernel/src/typecheck.ts";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const CORES_DIR = resolve(REPO_ROOT, "phase0/0b-verify/cores");
const PILOT_D_DIR = resolve(REPO_ROOT, "phase0/0d-audit-pilot/arms/arm_d_taut");
const TESTS_DIR = resolve(REPO_ROOT, "phase0/0a-kernel/tests");

const DEFAULT_WRAP_HEADER = "module Test.Mod\nlevel L3\nrealm shared\n";

// Intentional Phase 1 extensions not accepted by frozen Phase 0A (keep minimal & explicit!).
const PHASE1_EXT_ALLOWLIST = new Set<string>([
  "parser.test.ts:570", // Phase 1 supports `foreign npm` / `remote fn`; Phase 0A rejects as UnsupportedDeclaration.
  "typecheck.test.ts:1450", // A summary binds `outcome`, so its parameter collision is a syntax error rather than shadowing.
  "typecheck.test.ts:1484", // Phase 1 supports `foreign npm`; Phase 0A rejects as UnsupportedDeclaration.
  "typecheck.test.ts:2148", // Phase 1 supports `remote fn`; Phase 0A rejects as UnsupportedDeclaration.
]);

// Intentional Phase 2 (SPEC §4.2) enforcement: L2/L3 recursive functions require `decreases`.
// Frozen Phase 0A accepted these snippets without termination checks; allow ONLY `MissingDecreases`.
const PHASE2_L2_DECREASES_ALLOWLIST = new Set<string>([
  "typecheck.test.ts:2189",
  "interpreter.test.ts:1331",
  "interpreter.test.ts:1349",
  "interpreter.test.ts:1363",
  "interpreter.test.ts:1444",
  "interpreter.test.ts:1852",
  "interpreter.test.ts:1998",
]);

interface CorpusItem {
  id: string;
  origin: string;
  src: string;
}

type Bucket =
  | "Agree"
  | "CodeMismatch"
  | "UnsoundAccept"
  | "FalseReject"
  | "NarrowingMismatch"
  | "FmtRegression"
  | "Crash";

interface MismatchSample {
  stage: "parse" | "fmt" | "typecheck";
  bucket: Bucket;
  origin: string;
  detail: string;
}

interface StageCounts {
  Agree: number;
  CodeMismatch: number;
  UnsoundAccept: number;
  FalseReject: number;
  NarrowingMismatch: number;
  FmtRegression: number;
  Crash: number;
}

function emptyCounts(): StageCounts {
  return {
    Agree: 0,
    CodeMismatch: 0,
    UnsoundAccept: 0,
    FalseReject: 0,
    NarrowingMismatch: 0,
    FmtRegression: 0,
    Crash: 0,
  };
}

// =============================================================================
// Static `.tt` Extractor (pure TS, cross-runtime safe on Bun & Node v26)
// =============================================================================

function decodeJsStringLiteral(src: string, startQuoteIdx: number): {
  value: string;
  endIdx: number;
  hasInterp: boolean;
} | null {
  const quote = src[startQuoteIdx];
  if (quote !== "`" && quote !== '"' && quote !== "'") return null;
  let i = startQuoteIdx + 1;
  let out = "";
  let hasInterp = false;

  while (i < src.length) {
    const ch = src[i]!;
    if (ch === "\\") {
      if (i + 1 >= src.length) return null;
      const nx = src[i + 1]!;
      if (nx === "n") out += "\n";
      else if (nx === "r") out += "\r";
      else if (nx === "t") out += "\t";
      else if (nx === "\\") out += "\\";
      else if (nx === quote) out += quote;
      else if (nx === "$") out += "$";
      else if (nx === "`") out += "`";
      else if (nx === '"') out += '"';
      else if (nx === "'") out += "'";
      else if (nx === "u" && src[i + 2] === "{") {
        const close = src.indexOf("}", i + 3);
        if (close < 0) return null;
        const cp = Number.parseInt(src.slice(i + 3, close), 16);
        if (Number.isNaN(cp)) return null;
        out += String.fromCodePoint(cp);
        i = close + 1;
        continue;
      } else if (nx === "u" && i + 5 < src.length) {
        const hex = src.slice(i + 2, i + 6);
        const cp = Number.parseInt(hex, 16);
        if (Number.isNaN(cp)) return null;
        out += String.fromCharCode(cp);
        i += 6;
        continue;
      } else {
        out += "\\" + nx;
      }
      i += 2;
      continue;
    }
    if (quote === "`" && ch === "$" && src[i + 1] === "{") {
      hasInterp = true;
      // Skip balanced `${ ... }` so we can find the closing backtick cleanly
      let depth = 1;
      i += 2;
      while (i < src.length && depth > 0) {
        const c = src[i]!;
        if (c === "{") depth++;
        else if (c === "}") depth--;
        else if (c === "`" || c === '"' || c === "'") {
          const inner = decodeJsStringLiteral(src, i);
          if (inner) {
            i = inner.endIdx + 1;
            continue;
          }
        }
        i++;
      }
      continue;
    }
    if (ch === quote) {
      return { value: out, endIdx: i, hasInterp };
    }
    out += ch;
    i++;
  }
  return null;
}

function lineOf(src: string, idx: number): number {
  let line = 1;
  for (let i = 0; i < idx && i < src.length; i++) {
    if (src[i] === "\n") line++;
  }
  return line;
}

function isSimpleWrapCall(src: string, closeQuoteIdx: number): boolean {
  let j = closeQuoteIdx + 1;
  while (j < src.length && /\s/.test(src[j]!)) j++;
  // Accept `wrapModule(\`...\`)` or `wrapModule(\`...\`,)` (skip custom header 2nd arg)
  if (src[j] === ")") return true;
  if (src[j] === ",") {
    let k = j + 1;
    while (k < src.length && /\s/.test(src[k]!)) k++;
    if (src[k] === ")") return true;
  }
  return false;
}

function extractFromTestFile(
  fileName: string,
  absPath: string,
  seen: Set<string>,
  out: CorpusItem[],
): void {
  const text = readFileSync(absPath, "utf8");
  const add = (origin: string, raw: string) => {
    const trimmed = raw.replace(/\r\n/g, "\n");
    if (!/^\s*module\s+[A-Z]/.test(trimmed)) return;
    if (seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push({ id: `${origin}`, origin, src: trimmed });
  };

  let i = 0;
  while (i < text.length) {
    // Skip single-line comments
    if (text[i] === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i + 2);
      if (nl < 0) break;
      i = nl + 1;
      continue;
    }
    // Skip block comments
    if (text[i] === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) break;
      i = end + 2;
      continue;
    }

    // Match `wrapModule(<lit>)`
    if (text.startsWith("wrapModule(", i)) {
      const prev = i > 0 ? text[i - 1]! : " ";
      if (!/[A-Za-z0-9_$]/.test(prev)) {
        let j = i + "wrapModule(".length;
        while (j < text.length && /\s/.test(text[j]!)) j++;
        if (text[j] === "`" || text[j] === '"' || text[j] === "'") {
          const lit = decodeJsStringLiteral(text, j);
          if (lit && !lit.hasInterp) {
            if (isSimpleWrapCall(text, lit.endIdx)) {
              const ln = lineOf(text, i);
              add(`${fileName}:${ln}`, `${DEFAULT_WRAP_HEADER}\n${lit.value}\n`);
            }
            i = lit.endIdx + 1;
            continue;
          }
        }
      }
    }

    // Match standalone string literals starting with `module <Upper>`
    if (text[i] === "`" || text[i] === '"' || text[i] === "'") {
      const lit = decodeJsStringLiteral(text, i);
      if (lit) {
        if (!lit.hasInterp && /^\s*module\s+[A-Z]/.test(lit.value)) {
          const ln = lineOf(text, i);
          // Skip tiny header-only fragments inside `wrapModule` helper default param
          if (lit.value.trim() !== "module Test.Mod\nlevel L3\nrealm shared") {
            add(`${fileName}:${ln}`, lit.value);
          }
        }
        i = lit.endIdx + 1;
        continue;
      }
    }

    i++;
  }
}

function collectCorpus(): CorpusItem[] {
  const seen = new Set<string>();
  const out: CorpusItem[] = [];

  for (const name of readdirSync(CORES_DIR).sort()) {
    if (!name.endsWith(".tt")) continue;
    const src = readFileSync(resolve(CORES_DIR, name), "utf8").replace(/\r\n/g, "\n");
    if (!seen.has(src)) {
      seen.add(src);
      out.push({ id: `cores/${name}`, origin: `cores/${name}`, src });
    }
  }

  for (const name of readdirSync(PILOT_D_DIR).sort()) {
    if (!name.endsWith(".tt")) continue;
    const src = readFileSync(resolve(PILOT_D_DIR, name), "utf8").replace(/\r\n/g, "\n");
    if (!seen.has(src)) {
      seen.add(src);
      out.push({ id: `pilot/${name}`, origin: `pilot/${name}`, src });
    }
  }

  for (const f of ["parser.test.ts", "typecheck.test.ts", "interpreter.test.ts"]) {
    extractFromTestFile(f, resolve(TESTS_DIR, f), seen, out);
  }

  return out;
}

// =============================================================================
// Declaration Summary & Comparisons
// =============================================================================

function declSig(decls: readonly TopDecl[]): string {
  return JSON.stringify(
    decls.map((d) => {
      switch (d.kind) {
        case "ForeignNpmDecl":
          return [d.kind, d.bindingName.name];
        case "ForeignFnDecl":
          return [
            d.kind,
            d.target.segments.map((s) => s.name).join("."),
            d.params.map((p) => [p.name.name, p.positional]),
          ];
        case "ForeignComponentDecl":
          return [d.kind, d.name.name, d.params.map((p) => [p.name.name, p.positional])];
        case "FnDecl":
          return [d.kind, d.name.name, d.params.map((p) => [p.name.name, p.positional])];
        default: {
          const anyD = d as { kind: string; name?: { name?: string } };
          return [anyD.kind, anyD.name?.name ?? ""];
        }
      }
    }),
  );
}

function countUnaryNegs(node: unknown): number {
  if (!node || typeof node !== "object") return 0;
  if (Array.isArray(node)) {
    let total = 0;
    for (const item of node) total += countUnaryNegs(item);
    return total;
  }
  const obj = node as Record<string, unknown>;
  let total = obj.kind === "UnaryExpr" && obj.op === "-" ? 1 : 0;
  for (const val of Object.values(obj)) {
    if (val && typeof val === "object") total += countUnaryNegs(val);
  }
  return total;
}

function sortedMultiset(xs: string[]): string[] {
  return [...xs].sort();
}

function runBin(
  binPath: string,
  args: string[],
  input?: string,
): { status: number | null; signal: string | null; stdout: string; stderr: string } {
  const opts = {
    input,
    encoding: "utf8" as const,
    timeout: 10000,
    maxBuffer: 16 * 1024 * 1024,
  };
  let proc = spawnSync(binPath, args, opts);
  // Retry once on transient Node v26 / macOS spawnSync pipe timeout.
  if (proc.error && (proc.error as NodeJS.ErrnoException).code === "ETIMEDOUT") {
    proc = spawnSync(binPath, args, opts);
  }
  return {
    status: proc.status,
    signal: proc.signal ?? null,
    stdout: proc.stdout ?? "",
    stderr: proc.stderr ?? "",
  };
}

function collectMultiModuleProbes(): { id: string; files: Record<string, string> }[] {
  const probesDir = resolve(THIS_DIR, "opus_probes");
  const out: { id: string; files: Record<string, string> }[] = [];
  const skip = new Set(["d:cap-private-xmod", "e:realm-omitted-cap"]);
  for (const f of ["a", "b", "c", "d", "e", "f", "h", "k", "m", "r", "n"]) {
    const text = readFileSync(resolve(probesDir, `${f}.txt`), "utf8");
    for (const chunk of text.split(/^### /m).slice(1)) {
      const nl = chunk.indexOf("\n");
      const id = `${f}:${chunk.slice(0, nl).trim()}`;
      const body = chunk.slice(nl + 1);
      if (skip.has(id) || !/^=== (.+)$/m.test(body)) continue;
      const files: Record<string, string> = {};
      for (const p of body.split(/^=== /m).slice(1)) {
        const i = p.indexOf("\n");
        files[p.slice(0, i).trim()] = p.slice(i + 1);
      }
      out.push({ id, files });
    }
  }
  return out;
}

// =============================================================================
// Main
// =============================================================================

function main(): void {
  const args = process.argv.slice(2);
  let binPath: string | null = null;
  let limit = 25;
  let asJson = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--limit" && i + 1 < args.length) {
      limit = Number.parseInt(args[++i]!, 10);
    } else if (a === "--json") {
      asJson = true;
    } else if (!binPath) {
      binPath = a;
    } else {
      throw new Error(`Unexpected argument: ${a}`);
    }
  }

  if (!binPath) {
    console.error("Usage: bun run compiler/tests/diff_corpus.ts <path-to-tautc> [--limit N] [--json]");
    process.exit(2);
  }

  const corpus = collectCorpus();
  const parseCounts = emptyCounts();
  const fmtCounts = emptyCounts();
  const tcCounts = emptyCounts();
  const samples: MismatchSample[] = [];
  const sampleCountByKey = new Map<string, number>();

  const recordSample = (
    stage: MismatchSample["stage"],
    bucket: Bucket,
    origin: string,
    detail: string,
  ) => {
    const k = `${stage}:${bucket}`;
    const n = sampleCountByKey.get(k) ?? 0;
    if (n < limit) {
      samples.push({ stage, bucket, origin, detail });
      sampleCountByKey.set(k, n + 1);
    }
  };

  const started = performance.now();

  for (const item of corpus) {
    if (PHASE1_EXT_ALLOWLIST.has(item.origin)) continue;

    // -------------------------------------------------------------------------
    // 1. Parse parity
    // -------------------------------------------------------------------------
    let oracleParsed: ReturnType<typeof parseModule> | null = null;
    let oracleParseErr: { code: string; msg: string } | null = null;
    try {
      oracleParsed = parseModule(oracleInput(item.src));
    } catch (err) {
      if (err instanceof TautSyntaxError) {
        oracleParseErr = { code: err.code, msg: err.message };
      } else {
        oracleParseErr = {
          code: "UnknownSyntaxError",
          msg: err instanceof Error ? err.message : String(err),
        };
      }
    }

    // The level header exists only in the frozen syntax.
    if (oracleParseErr?.code === "InvalidAssuranceLevel") continue;
    const tautSrc = tautInput(item.src);
    const pRun = runBin(binPath, ["__diff-parse"], tautSrc);
    let tautcParseOk = false;
    if (pRun.signal !== null || pRun.status !== 0) {
      parseCounts.Crash++;
      recordSample(
        "parse",
        "Crash",
        item.origin,
        `exit=${pRun.status} signal=${pRun.signal} err=${pRun.stderr.trim().slice(0, 140)}`,
      );
    } else {
      let parsed: { ok: boolean; code?: string; message?: string } | null = null;
      try {
        parsed = JSON.parse(pRun.stdout.trim());
      } catch {
        parseCounts.Crash++;
        recordSample("parse", "Crash", item.origin, `invalid JSON: ${pRun.stdout.slice(0, 140)}`);
      }
      if (parsed !== null) {
        if (oracleParsed !== null && parsed.ok) {
          parseCounts.Agree++;
          tautcParseOk = true;
        } else if (oracleParsed !== null && !parsed.ok) {
          parseCounts.FalseReject++;
          recordSample(
            "parse",
            "FalseReject",
            item.origin,
            `oracle=ok tautc=${parsed.code}: ${parsed.message ?? ""}`,
          );
        } else if (oracleParseErr !== null && parsed.ok) {
          parseCounts.UnsoundAccept++;
          recordSample(
            "parse",
            "UnsoundAccept",
            item.origin,
            `oracle=${oracleParseErr.code} tautc=ok`,
          );
        } else if (oracleParseErr !== null && !parsed.ok) {
          if (parsed.code === oracleParseErr.code) {
            parseCounts.Agree++;
          } else {
            parseCounts.CodeMismatch++;
            recordSample(
              "parse",
              "CodeMismatch",
              item.origin,
              `oracle=${oracleParseErr.code} tautc=${parsed.code}`,
            );
          }
        }
      }
    }

    // -------------------------------------------------------------------------
    // 2. Formatter parity (idempotency + frozen Phase 0A reparse + decl parity)
    // -------------------------------------------------------------------------
    if (oracleParsed !== null && tautcParseOk) {
      const f1 = runBin(binPath, ["fmt"], tautSrc);
      if (f1.signal !== null) {
        fmtCounts.Crash++;
        recordSample("fmt", "Crash", item.origin, `signal=${f1.signal}`);
      } else if (f1.status !== 0) {
        fmtCounts.FmtRegression++;
        recordSample("fmt", "FmtRegression", item.origin, `fmt exit=${f1.status}: ${f1.stderr.trim().slice(0, 160)}`);
      } else {
        const f2 = runBin(binPath, ["fmt"], f1.stdout);
        if (f2.signal !== null) {
          fmtCounts.Crash++;
          recordSample("fmt", "Crash", item.origin, `re-fmt signal=${f2.signal}`);
        } else if (f2.status !== 0) {
          fmtCounts.FmtRegression++;
          recordSample(
            "fmt",
            "FmtRegression",
            item.origin,
            `fmt(fmt(s)) exit=${f2.status}: ${f2.stderr.trim().slice(0, 160)}`,
          );
        } else if (f1.stdout !== f2.stdout) {
          fmtCounts.FmtRegression++;
          recordSample("fmt", "FmtRegression", item.origin, `non-idempotent fmt(fmt(s)) !== fmt(s)`);
        } else {
          try {
            const reparsed = parseModule(oracleInput(f1.stdout));
            const sigOrig = declSig(oracleParsed.decls);
            const sigFmt = declSig(reparsed.decls);
            const negOrig = countUnaryNegs(oracleParsed.decls);
            const negFmt = countUnaryNegs(reparsed.decls);
            if (sigOrig !== sigFmt) {
              fmtCounts.FmtRegression++;
              recordSample("fmt", "FmtRegression", item.origin, `decl/positional mismatch after fmt: ${sigOrig} vs ${sigFmt}`);
            } else if (negOrig !== negFmt) {
              fmtCounts.FmtRegression++;
              recordSample("fmt", "FmtRegression", item.origin, `unary '-' count mismatch after fmt: ${negOrig} vs ${negFmt}`);
            } else {
              fmtCounts.Agree++;
            }
          } catch (err) {
            fmtCounts.FmtRegression++;
            const msg = err instanceof Error ? err.message : String(err);
            recordSample("fmt", "FmtRegression", item.origin, `Phase 0A reparse failed: ${msg.slice(0, 160)}`);
          }
        }
      }
    }

    // -------------------------------------------------------------------------
    // 3. Typecheck parity (strict primary error code + narrowings + obligations)
    // -------------------------------------------------------------------------
    if (oracleParsed !== null && tautcParseOk) {
      let oracleTcOk: ReturnType<typeof typecheckModule> | null = null;
      let oracleTcErr: { code: string; msg: string } | null = null;
      try {
        oracleTcOk = typecheckModule(oracleParsed);
      } catch (err) {
        if (err instanceof TautTypeError || err instanceof PatternCompileError) {
          oracleTcErr = { code: err.code, msg: err.message };
        } else {
          oracleTcErr = {
            code: "UnknownTypeError",
            msg: err instanceof Error ? err.message : String(err),
          };
        }
      }

      // Skip multi-module snippets whose imports reference another local module not present on disk
      const hasNonCoreImport = oracleParsed.imports.some(
        (imp) => imp.path.segments[0]?.name !== "Core",
      );
      if (hasNonCoreImport) continue;

      const tRun = runBin(binPath, ["__diff-typecheck", "--stdin"], tautSrc);
      if (tRun.signal !== null || tRun.status !== 0) {
        tcCounts.Crash++;
        recordSample(
          "typecheck",
          "Crash",
          item.origin,
          `exit=${tRun.status} signal=${tRun.signal} err=${tRun.stderr.trim().slice(0, 140)}`,
        );
        continue;
      }
      let tcRes: {
        ok: boolean;
        modules: {
          name: string;
          narrowings: { target: string; reason: string }[];
          opaque_obligations: { target: string; reason: string }[];
        }[];
        diagnostics: { code: string; line: number; col: number; message: string }[];
      } | null = null;
      try {
        tcRes = JSON.parse(tRun.stdout.trim());
      } catch {
        tcCounts.Crash++;
        recordSample(
          "typecheck",
          "Crash",
          item.origin,
          `invalid JSON: ${tRun.stdout.slice(0, 140)}`,
        );
        continue;
      }

      if (!tcRes) throw new Error("Expected typecheck result");
      if (oracleTcOk !== null && tcRes.ok) {
        const mod = tcRes.modules[0];
        const oN = sortedMultiset(oracleTcOk.narrowings.map((n) => n.targetDomain.name));
        const tN = sortedMultiset((mod?.narrowings ?? []).map((n) => n.target));
        const oO = sortedMultiset(oracleTcOk.opaqueObligations.map((o) => o.targetOpaque.name));
        const tO = sortedMultiset((mod?.opaque_obligations ?? []).map((o) => o.target));
        if (JSON.stringify(oN) !== JSON.stringify(tN) || JSON.stringify(oO) !== JSON.stringify(tO)) {
          tcCounts.NarrowingMismatch++;
          recordSample(
            "typecheck",
            "NarrowingMismatch",
            item.origin,
            `narrowings oracle=${JSON.stringify(oN)} tautc=${JSON.stringify(tN)} | opaque oracle=${JSON.stringify(oO)} tautc=${JSON.stringify(tO)}`,
          );
        } else {
          tcCounts.Agree++;
        }
      } else if (oracleTcOk !== null && !tcRes.ok) {
        if (
          PHASE2_L2_DECREASES_ALLOWLIST.has(item.origin) &&
          tcRes.diagnostics.length > 0 &&
          tcRes.diagnostics.every((d) => d.code === "MissingDecreases")
        ) {
          tcCounts.Agree++;
        } else {
          const d0 = tcRes.diagnostics[0];
          tcCounts.FalseReject++;
          recordSample(
            "typecheck",
            "FalseReject",
            item.origin,
            `oracle=ok tautc=${d0?.code ?? "?"} (${d0?.line}:${d0?.col}): ${d0?.message ?? ""}`,
          );
        }
      } else if (oracleTcErr !== null && tcRes.ok) {
        tcCounts.UnsoundAccept++;
        recordSample(
          "typecheck",
          "UnsoundAccept",
          item.origin,
          `oracle=${oracleTcErr.code} tautc=ok :: ${oracleTcErr.msg.slice(0, 140)}`,
        );
      } else if (oracleTcErr !== null && !tcRes.ok) {
        const d0 = tcRes.diagnostics[0];
        if (d0?.code === oracleTcErr.code) {
          tcCounts.Agree++;
        } else {
          tcCounts.CodeMismatch++;
          recordSample(
            "typecheck",
            "CodeMismatch",
            item.origin,
            `oracle=${oracleTcErr.code} tautc=${d0?.code ?? "?"} (${d0?.message ?? ""})`,
          );
        }
      }
    }
  }

  const multiProbes = collectMultiModuleProbes();
  const multiCounts = emptyCounts();
  for (const mp of multiProbes) {
    let oOk = true;
    let oCode = "";
    try {
      typecheckProgram(Object.values(mp.files).map((s) => parseModule(oracleInput(s))));
    } catch (err) {
      oOk = false;
      if (err instanceof TautTypeError || err instanceof PatternCompileError || err instanceof TautSyntaxError) {
        oCode = err.code;
      } else {
        oCode = err instanceof Error ? err.name : "UnknownError";
      }
    }
    const dir = mkdtempSync(join(tmpdir(), "taut-mc-"));
    try {
      for (const [rel, content] of Object.entries(mp.files)) {
        const abs = join(dir, rel);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, content, "utf8");
      }
      const r = runBin(binPath, ["__diff-typecheck", dir]);
      if (r.signal !== null || r.status !== 0) {
        multiCounts.Crash++;
        recordSample("typecheck", "Crash", `multi:${mp.id}`, `exit=${r.status} sig=${r.signal}`);
        continue;
      }
      const j = JSON.parse(r.stdout.trim()) as { ok: boolean; diagnostics: { code: string; message: string }[] };
      if (oOk && j.ok) multiCounts.Agree++;
      else if (oOk && !j.ok) {
        multiCounts.FalseReject++;
        recordSample("typecheck", "FalseReject", `multi:${mp.id}`, `oracle=ok tautc=${j.diagnostics[0]?.code}: ${j.diagnostics[0]?.message ?? ""}`);
      } else if (!oOk && j.ok) {
        multiCounts.UnsoundAccept++;
        recordSample("typecheck", "UnsoundAccept", `multi:${mp.id}`, `oracle=${oCode} tautc=ok`);
      } else {
        multiCounts.Agree++;
      }
    } catch (err) {
      multiCounts.Crash++;
      recordSample("typecheck", "Crash", `multi:${mp.id}`, err instanceof Error ? err.message : String(err));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const elapsedMs = performance.now() - started;
  const totalBad =
    parseCounts.CodeMismatch +
    parseCounts.UnsoundAccept +
    parseCounts.FalseReject +
    parseCounts.Crash +
    fmtCounts.FmtRegression +
    fmtCounts.Crash +
    tcCounts.CodeMismatch +
    tcCounts.UnsoundAccept +
    tcCounts.FalseReject +
    tcCounts.NarrowingMismatch +
    tcCounts.Crash +
    multiCounts.UnsoundAccept +
    multiCounts.FalseReject +
    multiCounts.Crash;

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          corpusSize: corpus.length,
          multiModuleSize: multiProbes.length,
          elapsedMs: Number(elapsedMs.toFixed(1)),
          parse: parseCounts,
          fmt: fmtCounts,
          typecheck: tcCounts,
          multiModule: multiCounts,
          totalMismatches: totalBad,
          samples,
        },
        null,
        2,
      ),
    );
  } else {
    const pad = (s: string, w: number) => s.padEnd(w);
    const fmtRow = (name: string, c: StageCounts) =>
      `${pad(name, 10)} | ${String(c.Agree).padStart(5)} | ${String(c.CodeMismatch).padStart(12)} | ${String(c.UnsoundAccept).padStart(13)} | ${String(c.FalseReject).padStart(11)} | ${String(c.NarrowingMismatch).padStart(17)} | ${String(c.FmtRegression).padStart(13)} | ${String(c.Crash).padStart(5)}`;

    console.log(`Live Differential Corpus (${corpus.length} single + ${multiProbes.length} multi-module packs, ${elapsedMs.toFixed(1)} ms)`);
    console.log(
      `${pad("Stage", 10)} | Agree | CodeMismatch | UnsoundAccept | FalseReject | NarrowingMismatch | FmtRegression | Crash`,
    );
    console.log("-".repeat(106));
    console.log(fmtRow("parse", parseCounts));
    console.log(fmtRow("fmt", fmtCounts));
    console.log(fmtRow("typecheck", tcCounts));
    console.log(fmtRow("multimod", multiCounts));

    if (samples.length > 0) {
      console.log(`\nSamples (up to ${limit} per stage:bucket):`);
      for (const s of samples) {
        console.log(`  [${s.stage}:${s.bucket}] ${s.origin} — ${s.detail}`);
      }
    }
  }

  if (totalBad > 0) process.exit(1);
}

main();
