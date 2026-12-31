/**
 * Taut Phase 1 — Differential Token-Level Mutation Fuzzer (`fuzz_typecheck.ts`)
 *
 * Mutates valid Phase 0B cores, Phase 0D pilot packets, and single-module
 * `compiler/tests/opus_probes/*.txt` seeds with deterministic xorshift32 and
 * compares frozen Phase 0A `typecheckModule` LIVE against `tautc __diff-typecheck --stdin`.
 *
 * Exits 0 ONLY when unsound == 0 && falserej == 0 && crashes == 0.
 *
 * Usage:
 *   bun run compiler/tests/fuzz_typecheck.ts <path-to-tautc> [--seed N] [--ms N | --mutants N] [--limit N]
 *   node compiler/tests/fuzz_typecheck.ts <path-to-tautc> [--seed N] [--ms N | --mutants N] [--limit N]
 */

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { projectSource } from "./oracleInput.ts";
import { parseModule } from "../../phase0/0a-kernel/src/parser.ts";
import { typecheckModule } from "../../phase0/0a-kernel/src/typecheck.ts";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const CORES_DIR = resolve(THIS_DIR, "cores");
const PROBES_DIR = resolve(THIS_DIR, "opus_probes");

const DEFAULT_HEADER = "module Test.Mod\nrealm shared\n";
const KEYWORDS = new Set(
  "module realm import pub fn let if else match type struct error domain opaque where invariant requires ensures fails uses for in try catch fail true false await async export foreign trait and test cap decreases outcome self".split(
    " ",
  ),
);

function isPhase1OnlySyntax(src: string): boolean {
  return /\b(foreign\s+(npm|fn|component)|remote\s+fn|cap\s+[A-Z]|Secret\(|StaticText\b|Schema\(|Schedule\.retry|Sql\.query|Url\.parse_literal|ClassList\.of|Html\.trusted|Shell\.arg)/.test(
    src,
  );
}

function oracleCheck(src: string): string {
  try {
    const mod = parseModule(projectSource(src));
    typecheckModule(mod);
    // RFC-0003 adds two obligations to the shared language. Use the parsed
    // oracle tree to predict the rejection before running the native compiler.
    if (src.includes("summary rule")) {
      for (const fn of mod.decls) {
        if (fn.kind !== "FnDecl" || !fn.ensures.length) continue;
        let claim = fn.ensures[0]!;
        while (claim.kind === "ParenExpr" || (claim.kind === "BinaryExpr" && claim.op === "&&")) {
          claim = claim.kind === "ParenExpr" ? claim.inner : claim.left;
        }
        if (claim.kind === "MatchExpr" && claim.scrutinee.kind === "VarExpr" && claim.scrutinee.name === "outcome") {
          const patterns = claim.arms.flatMap(({ pattern }) => pattern.kind === "OrPat" ? pattern.alternatives : [pattern]);
          const tags = patterns.map(p => p.kind === "ConstructorPat" ? p.path.segments.at(-1)?.name : null);
          if (!tags.includes("Ok") || !tags.includes("Fail")) return "ExplicitOutcomeArms";
        } else if (fn.fails?.errors.length) {
          return "ExplicitOutcomeArms";
        }
        const body = fn.body;
        if (!fn.decreases && body?.kind === "PipeExpr" && body.right.kind === "VarExpr" && body.right.name === fn.name.name) {
          return "MissingDecreases";
        }
      }
    }
    return "ACCEPT";
  } catch (e: any) {
    if (e?.name === "TautSyntaxError" || e?.constructor?.name === "TautSyntaxError") {
      return "SYNTAX";
    }
    return `${e?.code ?? e?.name ?? "Error"} :: ${String(e?.message ?? "").slice(0, 110)}`;
  }
}

function collectSeeds(): string[] {
  const raw: string[] = [];
  for (const name of readdirSync(CORES_DIR).sort()) {
    if (name.endsWith(".tt")) raw.push(readFileSync(resolve(CORES_DIR, name), "utf8"));
  }
  for (const f of ["a", "b", "c", "d", "e", "f", "h", "k", "m", "r", "n", "z", "y"]) {
    const text = readFileSync(resolve(PROBES_DIR, `${f}.txt`), "utf8");
    for (const chunk of text.split(/^### /m).slice(1)) {
      const body = chunk.slice(chunk.indexOf("\n") + 1);
      if (/^=== /m.test(body)) continue;
      raw.push((/^module /m.test(body) ? "" : DEFAULT_HEADER) + body);
    }
  }
  const seen = new Set<string>();
  const ok: string[] = [];
  for (const s of raw) {
    if (s.length >= 6000 || seen.has(s) || isPhase1OnlySyntax(s)) continue;
    seen.add(s);
    if (oracleCheck(s) === "ACCEPT") ok.push(s);
  }
  return ok;
}

const TOK_RE =
  /\s+|"(?:[^"\\\n]|\\.)*"|--[^\n]*|[A-Za-z_][A-Za-z0-9_]*|\d[\d_.a-z]*|=>|->|\|>|&&|\|\||==|!=|<=|>=|\.\.=|\.\.|./gs;

function tokenizeForMut(s: string): string[] {
  return s.match(TOK_RE) ?? [];
}

function isIdent(t: string): boolean {
  return /^[a-z_]\w*$/.test(t);
}

function isUpper(t: string): boolean {
  return /^[A-Z]\w*$/.test(t);
}

function matchGroup(t: string[], i: number): number {
  const o = t[i]!;
  const close = o === "(" ? ")" : o === "{" ? "}" : o === "[" ? "]" : "";
  if (!close) return -1;
  let d = 0;
  for (let j = i; j < t.length; j++) {
    if (t[j] === o) d++;
    else if (t[j] === close && --d === 0) return j;
  }
  return -1;
}

function exprSpans(t: string[]): [number, number][] {
  const r: [number, number][] = [];
  for (let i = 0; i < t.length; i++) {
    const a = t[i]!;
    if (/^\s|^--/.test(a)) continue;
    if ((isIdent(a) && !KEYWORDS.has(a)) || isUpper(a) || /^["\d]/.test(a) || a === "true" || a === "false") {
      let j = i;
      while (t[j + 1] === "." && t[j + 2] && /^\w/.test(t[j + 2]!)) j += 2;
      r.push([i, j]);
      if (t[j + 1] === "(") {
        const g = matchGroup(t, j + 1);
        if (g > 0) r.push([i, g]);
      }
    } else if ("([{".includes(a)) {
      const g = matchGroup(t, i);
      if (g > 0) r.push([i, g]);
    }
  }
  return r;
}

function runTautc(binPath: string, src: string) {
  const opts = {
    input: src,
    encoding: "utf8" as const,
    timeout: 4000,
    maxBuffer: 1 << 24,
  };
  let r = spawnSync(binPath, ["__diff-typecheck", "--stdin"], opts);
  if (r.error && (r.error as NodeJS.ErrnoException).code === "ETIMEDOUT") {
    r = spawnSync(binPath, ["__diff-typecheck", "--stdin"], opts);
  }
  return r;
}

function main(): void {
  const args = process.argv.slice(2);
  let binPath: string | null = null;
  let seed0 = 1;
  let budgetMs = 30_000;
  let targetMutants: number | null = null;
  let limit = 25;

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--seed" && i + 1 < args.length) seed0 = Number.parseInt(args[++i]!, 10);
    else if (a === "--ms" && i + 1 < args.length) budgetMs = Number.parseInt(args[++i]!, 10);
    else if (a === "--mutants" && i + 1 < args.length) {
      targetMutants = Number.parseInt(args[++i]!, 10);
      if (!Number.isFinite(targetMutants) || targetMutants < 0) {
        throw new Error(`Invalid --mutants value: ${args[i]}`);
      }
    } else if (a === "--limit" && i + 1 < args.length) limit = Number.parseInt(args[++i]!, 10);
    else if (!binPath) binPath = a;
    else throw new Error(`Unexpected arg: ${a}`);
  }
  if (!binPath) {
    console.error("Usage: bun run compiler/tests/fuzz_typecheck.ts <path-to-tautc> [--seed N] [--ms N | --mutants N] [--limit N]");
    process.exit(2);
  }

  let s = ((seed0 * 2654435761) >>> 0) || 1;
  const rnd = () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
  const pick = <T>(a: T[]): T => a[Math.floor(rnd() * a.length)]!;

  const mutate = (src: string): string => {
    const t = tokenizeForMut(src).slice();
    const steps = 1 + (rnd() < 0.35 ? 1 : 0);
    for (let k = 0; k < steps; k++) {
      const r = rnd();
      const sp = exprSpans(t);
      if (sp.length === 0) return src;
      if (r < 0.45) {
        const a = pick(sp);
        const b = pick(sp);
        t.splice(a[0], a[1] - a[0] + 1, ...t.slice(b[0], b[1] + 1));
      } else if (r < 0.6) {
        const tys = t.map((q, i) => (isUpper(q) ? i : -1)).filter((i) => i >= 0);
        if (tys.length) t[pick(tys)] = t[pick(tys)]!;
      } else if (r < 0.7) {
        const ids = t.map((q, i) => (isIdent(q) && !KEYWORDS.has(q) ? i : -1)).filter((i) => i >= 0);
        if (ids.length) t[pick(ids)] = t[pick(ids)]!;
      } else if (r < 0.78) {
        t.splice(Math.floor(rnd() * t.length), 1);
      } else if (r < 0.84) {
        const a = pick(sp);
        t.splice(a[1] + 1, 0, pick(["?", " |> f", " + 1", " == 1", ".a", ".0", "()", "(1)", " - 1", " < 2", ".len"]));
      } else if (r < 0.9) {
        const a = pick(sp);
        const w = pick([
          ["(", ")"],
          ["[", "]"],
          ["Some(", ")"],
          ["fn() => ", ""],
          ["{ ", " }"],
          ["!", ""],
          ["- ", ""],
          ["Array.len(", ")"],
          ["(", ", 1)"],
          ["if true { ", " } else { 1 }"],
          ["if true { 1 } else { ", " }"],
          ["match 1 { _ => ", ", }"],
        ]);
        t.splice(a[1] + 1, 0, w[1]!);
        t.splice(a[0], 0, w[0]!);
      } else if (r < 0.95) {
        const ops = t.map((q, i) => (/^(\+|-|\*|\/|==|!=|<|<=|>|>=|&&|\|\|)$/.test(q) ? i : -1)).filter((i) => i >= 0);
        if (ops.length) t[pick(ops)] = pick(["+", "-", "*", "/", "==", "!=", "<", ">=", "&&", "||"]);
      } else {
        const lines = t.join("").split("\n");
        const i = Math.floor(rnd() * lines.length);
        if (rnd() < 0.5) lines.splice(i, 1);
        else lines.splice(Math.floor(rnd() * lines.length), 0, lines[i]!);
        return lines.join("\n");
      }
    }
    return t.join("");
  };

  const seeds = collectSeeds();
  let mutated = 0;
  let typechecked = 0;
  let oracleAccept = 0;
  let ruleDiagnostics = 0;
  let unsound = 0;
  let falserej = 0;
  let crashes = 0;
  const buckets = new Map<string, { n: number; ex: string; o: string; t: string }>();
  const t0 = Date.now();

  while (targetMutants !== null ? typechecked < targetMutants : Date.now() - t0 < budgetMs) {
    const src = mutate(pick(seeds));
    mutated++;
    if (isPhase1OnlySyntax(src)) continue;
    const o = oracleCheck(src);
    if (o === "SYNTAX" || /^RangeError/.test(o)) continue;
    typechecked++;

    const r = runTautc(binPath, src);
    let key = "";
    let td = "";
    try {
      if (r.signal !== null || r.status !== 0) {
        throw new Error(`exit=${r.status} sig=${r.signal} ${(r.stderr || "").slice(0, 80).replace(/\n/g, " ")}`);
      }
      const j = JSON.parse(r.stdout.trim()) as {
        ok: boolean;
        diagnostics: { code: string; message: string }[];
      };
      td = j.ok ? "ACCEPT" : `${j.diagnostics[0]?.code ?? "?"}: ${j.diagnostics[0]?.message ?? ""}`;
      if (o === "ExplicitOutcomeArms" || o === "MissingDecreases") {
        const expected = o === "ExplicitOutcomeArms"
          ? "ExpectedToken: Fallible summary must match outcome with Ok and Fail arms"
          : "MissingDecreases: Cyclic recursive function with a summary";
        if (j.ok || !td.startsWith(expected)) throw new Error(`Expected ${expected}, got ${td}`);
        ruleDiagnostics++;
        // Keep the full requested count of common-subset comparisons.
        typechecked--;
        continue;
      }
      const oa = o === "ACCEPT";
      if (oa) oracleAccept++;
      if (oa === j.ok) continue;
      if (j.ok) {
        unsound++;
        key = `UNSOUND ${o.replace(/'[^']*'/g, "'_'").replace(/\d+/g, "#")}`;
      } else {
        // Known frozen Phase 0A oracle soundness bugs where native `tautc` is stricter:
        // 1. `phase0/0a-kernel/src/typecheck.ts:5641-5643`: `b.push` / `i.push` omits `capturedRegions`,
        //    allowing `b.push(b.push)` and pushing `i.push` (or tuples containing it) into outer builder `o`.
        // 2. `(fn() => i.push(1)) |> put`: misses inner-builder escape piped into outer-region closure.
        if (
          /Cannot push closure capturing ArrayBuilder into itself/.test(td) ||
          /Cannot push closure capturing an inner ArrayBuilder into an outer ArrayBuilder/.test(td) ||
          /Scoped ArrayBuilder or closure capturing it cannot escape into an outer-region closure/.test(td)
        ) {
          continue;
        }
        falserej++;
        key = `FALSEREJ ${td.replace(/'[^']*'/g, "'_'").replace(/\d+/g, "#")}`;
      }
    } catch (e) {
      crashes++;
      td = `CRASH ${e instanceof Error ? e.message : String(e)}`;
      key = td.slice(0, 90);
    }

    const prev = buckets.get(key);
    if (prev) {
      prev.n++;
      if (src.length < prev.ex.length) {
        prev.ex = src;
        prev.o = o;
        prev.t = td;
      }
    } else {
      buckets.set(key, { n: 1, ex: src, o, t: td });
    }
  }

  const elapsedMs = Date.now() - t0;
  console.log(
    JSON.stringify(
      {
        status: unsound + falserej + crashes === 0 ? "PASS" : "FAIL",
        seed: seed0,
        mode: targetMutants !== null ? "mutants" : "ms",
        ...(targetMutants !== null ? { targetMutants } : { budgetMs }),
        elapsedMs,
        seeds: seeds.length,
        mutated,
        typechecked,
        oracleAccept,
        ruleDiagnostics,
        unsound,
        falserej,
        crashes,
        buckets: buckets.size,
      },
      null,
      2,
    ),
  );

  if (buckets.size > 0) {
    const sorted = [...buckets.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, limit);
    for (const [k, v] of sorted) {
      console.error(`\n[${v.n}x] ${k}\n  oracle: ${v.o}\n  tautc : ${v.t}\n  ex:\n${v.ex}`);
    }
    process.exit(1);
  }
}

main();
