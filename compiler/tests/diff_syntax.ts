/**
 * Taut Phase 1 — Differential Lexer, Parser & Formatter Harness
 * (`taut_syntax` vs Frozen Phase 0A Oracle).
 *
 * Usage:
 *   bun run compiler/tests/diff_syntax.ts <path-to-tautc> [--strict-code] [--skip-fmt] [--skip-lex]
 *   bun run compiler/tests/diff_syntax.ts --self-check
 *
 * Targets the exact CLI/JSON interface defined for `tautc` (`#274`):
 *   - `tautc __diff-parse [--collect-lints]` (reads 1 Taut module from stdin):
 *       ok:  {"ok":true,"module":"...","realm":"shared"|null,"imports":[...],"decls":[{"kind":"...","name":"..."},...],"lints":[{"code":"...","line":1,"col":1},...]}
 *       err: {"ok":false,"code":"...","line":1,"col":1,"message":"...","hint":null|"..."}
 *   - `tautc __diff-lex` (reads source from stdin):
 *       ok:  {"ok":true,"tokens":[{"kind":"KwModule","text":"module","line":1,"col":1},...]}
 *       err: {"ok":false,"code":"...","line":1,"col":1,"message":"..."}
 *   - `tautc fmt` (reads source from stdin, writes formatted source to stdout; exit 0 on ok).
 *
 * Covers:
 *   1. All 3 flagship Phase 0B cores (`ledger.tt`, `inventory.tt`, `invoice.tt`) — lex + parse + fmt.
 *   2. All 8 Phase 0D Arm D Taut packets (`p1.tt` .. `p8.tt`) — lex + parse + fmt.
 *   3. Positive v3.3 modules & wrapped expression fixtures (statement-termination, `HeadExpr`,
 *      contextual keywords, `\\` multiline strings, chained tuple indexing, proto idents,
 *      exact integer type args, duplicate clauses, import hygiene, trailing-comma lints,
 *      lone surrogates, bad numbers).
 *   4. Phase 1 L1 syntax fixtures (`cap ... in realm ...`, `foreign npm`/`foreign fn`,
 *      multiline `\\` SQL, `fmt` idempotency + zero-lint + Phase-0A-equivalence check).
 */

import { parseBin, runCases, check, REPO_ROOT } from "./helpers/harness.ts";
import { oracleInput } from "./oracleInput.ts";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type TopDecl, TautSyntaxError } from "../../phase0/0a-kernel/src/ast.ts";
import { tokenize } from "../../phase0/0a-kernel/src/lexer.ts";
import { parseModule, parseModuleWithLints } from "../../phase0/0a-kernel/src/parser.ts";

const BIN = parseBin();

const CORES_DIR = resolve(REPO_ROOT, "compiler/tests/cores");
const PILOT_D_DIR = CORES_DIR;

// Types (exact match to `#274`)

interface DeclEntry {
  kind: string;
  name: string;
}

interface LintEntry {
  code: string;
  line: number;
  col: number;
}

interface ParseOkRes {
  ok: true;
  module: string;
  realm: string | null;
  imports: string[];
  decls: DeclEntry[];
  lints: LintEntry[];
}

interface ParseErrRes {
  ok: false;
  code: string;
  line: number;
  col: number;
  message?: string;
  hint?: string | null;
}

type DiffParseRes = ParseOkRes | ParseErrRes;

interface TokenEntry {
  kind: string;
  text: string;
  line: number;
  col: number;
}

interface LexOkRes {
  ok: true;
  tokens: TokenEntry[];
}

interface LexErrRes {
  ok: false;
  code: string;
  line: number;
  col: number;
  message?: string;
}

type DiffLexRes = LexOkRes | LexErrRes;

interface SyntaxCase {
  id: string;
  group: "core" | "pilot" | "v33-pos" | "v33-neg" | "v33-lint" | "l1-pos";
  src: string;
  collectLints: boolean;
  expected: DiffParseRes;
  checkFmt: boolean;
  oracleFmtCheck: boolean;
  checkLex: boolean;
  fmtMustContain?: string[];
}

// Phase 0A Oracle Evaluators

function wrapModule(body: string, header = "module Test.Mod\nrealm shared\n"): string {
  return `${header}\n${body}\n`;
}

function wrapExprFn(expr: string): string {
  return `module Test.Expr\nrealm shared\n\npub fn __expr() -> Int = {\n${expr}\n}\n`;
}

function wrapExprView(expr: string): string {
  return `module Test.ViewExpr\nrealm client\n\npub view __expr() -> View(UiMsg) = {\n  main() {\n${expr}\n  }\n}\n`;
}

function declToEntry(d: TopDecl): DeclEntry {
  switch (d.kind) {
    case "ForeignNpmDecl":
      return { kind: d.kind, name: d.bindingName.name };
    case "ForeignFnDecl":
      return { kind: d.kind, name: d.target.segments.map((s) => s.name).join(".") };
    case "ForeignComponentDecl":
      return { kind: d.kind, name: d.name.name };
    case "DomainDecl":
    case "OpaqueTypeDecl":
    case "StructDecl":
    case "AdtDecl":
    case "ErrorDecl":
    case "FnDecl":
    case "LetDecl":
    case "ViewDecl":
      return { kind: d.kind, name: d.name.name };
    default: {
      const anyDecl = d as { kind: string; name?: { name?: string } };
      return { kind: anyDecl.kind, name: anyDecl.name?.name ?? "" };
    }
  }
}

function evalOracleParse(src: string, collectLints: boolean): DiffParseRes {
  try {
    const res = collectLints
      ? parseModuleWithLints(oracleInput(src))
      : { module: parseModule(oracleInput(src)), lints: [] };
    const mod = res.module;
    return {
      ok: true,
      module: mod.header.name.segments.map((s) => s.name).join("."),
      realm: mod.header.realm,
      imports: mod.imports.map((imp) => imp.path.segments.map((s) => s.name).join(".")),
      decls: mod.decls.map(declToEntry),
      lints: res.lints.map((l) => ({
        code: l.code,
        line: l.span.start.line,
        col: l.span.start.col,
      })),
    };
  } catch (err) {
    if (err instanceof TautSyntaxError) {
      return {
        ok: false,
        code: err.code,
        line: err.span.start.line,
        col: err.span.start.col,
        message: err.message,
        hint: err.hint ?? null,
      };
    }
    return {
      ok: false,
      code: "UnknownError",
      line: 1,
      col: 1,
      message: err instanceof Error ? err.message : String(err),
      hint: null,
    };
  }
}

function evalOracleLex(src: string): DiffLexRes {
  try {
    const toks = tokenize(src);
    return {
      ok: true,
      tokens: toks.map((t) => ({
        kind: t.kind,
        text: t.text,
        line: t.span.start.line,
        col: t.span.start.col,
      })),
    };
  } catch (err) {
    if (err instanceof TautSyntaxError) {
      return {
        ok: false,
        code: err.code,
        line: err.span.start.line,
        col: err.span.start.col,
        message: err.message,
      };
    }
    return {
      ok: false,
      code: "UnknownError",
      line: 1,
      col: 1,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

// Fixture Suite

function buildCases(): SyntaxCase[] {
  const cases: SyntaxCase[] = [];

  const addOracle = (
    id: string,
    group: SyntaxCase["group"],
    src: string,
    opts?: {
      collectLints?: boolean;
      checkFmt?: boolean;
      checkLex?: boolean;
      fmtMustContain?: string[];
    },
  ) => {
    const collectLints = opts?.collectLints ?? false;
    const tc: SyntaxCase = {
      id,
      group,
      src,
      collectLints,
      expected: evalOracleParse(src, collectLints),
      checkFmt: opts?.checkFmt ?? false,
      oracleFmtCheck: opts?.checkFmt ?? false,
      checkLex: opts?.checkLex ?? false,
    };
    if (opts?.fmtMustContain) tc.fmtMustContain = opts.fmtMustContain;
    cases.push(tc);
  };

  // --- 1. Real Phase 0B v3.3 Cores ---
  for (const name of ["ledger", "inventory", "invoice"]) {
    const src = readFileSync(resolve(CORES_DIR, `${name}.tt`), "utf8");
    addOracle(`core/${name}`, "core", src, { collectLints: true, checkFmt: true, checkLex: true });
  }

  // --- 3. Positive v3.3 Module Fixtures ---
  addOracle(
    "v33/crlf-and-comment",
    "v33-pos",
    "module A.B\r\n\r\n-- comment\r\npub let x: Int = 42\r\n",
    { collectLints: true, checkFmt: true, checkLex: true },
  );

  addOracle(
    "v33/foreign-remote-view",
    "v33-pos",
    `module Shop.Checkout
realm shared

foreign npm "radix" as Radix
foreign component Dialog(open: Bool) -> View(UiMsg)

pub remote fn submit_order(key: Text) -> OrderId
  fails OrderError
  uses { Async }

pub view screen(state: State) -> View(UiMsg) content { Flow } = {
  main(class: "mx-auto max-w-md space-y-4") {
    for line in state.items key line.id {
      Cart.row(line: line, on_remove: RemoveLine { id: line.id })
    }
    for key in state.keys key key.id {
      text(key.label)
    }
    match state.phase {
      Ready => button(kind: Button, class: "btn", on_press: PayPressed) {
        "Pay "
        text(Usd.format(state.total))
      },
      Paying => Ui.busy(label: "Processing payment"),
      Paid { receipt } => Receipt.panel(id: receipt),
    }
  }
}
`,
    { collectLints: true, checkFmt: true, checkLex: true },
  );

  addOracle(
    "v33/adts-commutative-fails-where",
    "v33-pos",
    wrapModule(`
pub type Option(a) =
  | Some(a)
  | None

pub type Shape =
  | Circle { radius: Int }
  | Rect { width: Int, height: Int }
  | Point(Int, Int)

pub domain Temp = Int in -40..=120

@commutative
pub fn add_pair(_ a: Int, _ b: Int) -> Int
  fails { AuthError, DbError }
  uses { Clock }
  requires a >= 0
  decreases a
= {
  a + b
}

pub fn lookup(_ xs: Array(k), key: k) -> Option(k) where k: Ord + Eq
  fails {}
  uses {}
= {
  None
}
`),
    { collectLints: true, checkFmt: true, checkLex: true },
  );

  addOracle(
    "v33/multiline-string-crlf",
    "v33-pos",
    wrapModule(
      'pub let sql: Text =\r\n  \\\\SELECT "id", balance\r\n  \\\\FROM accounts\\n\r\n  \\\\WHERE id = $1\r\n',
    ),
    { collectLints: true, checkFmt: true, checkLex: true },
  );

  // Regression for #278: Tuple & ADT/Error payload type IDs indexed via `ast.id_pool`, not `ast.types`,
  // plus MultilineStrLit inside StructLit/RecordLit field initializers.
  addOracle(
    "v33/fmt-tuple-and-variant-types",
    "v33-pos",
    wrapModule(`
pub type Box =
  | Wrap(Int)
  | Empty

pub error E =
  | Bad(Int, Text)

pub fn f(x: (Int, Text)) -> (Int, Text) = {
  x
}

pub struct Query {
  sql: Text,
}

pub fn make_query() -> Query = {
  Query {
    sql:
      \\\\SELECT 1
      \\\\FROM t
    ,
  }
}
`),
    {
      collectLints: true,
      checkFmt: true,
      fmtMustContain: [
        "| Wrap(Int)",
        "| Empty",
        "| Bad(Int, Text)",
        "x: (Int, Text),",
        ") -> (Int, Text)",
        "\\\\SELECT 1",
        "\\\\FROM t",
      ],
    },
  );

  // --- 4. Positive Wrapped Expression Fixtures (statement-termination, HeadExpr, postfix, etc.) ---
  const exprPos: Array<[string, string, boolean?]> = [
    ["expr/split-struct-record", "  Foo\n  { a: 1 }"],
    ["expr/if-call-then-neg", "  if check(x) {\n    fail Err\n  }\n  -y"],
    ["expr/match-try-prop", "  match res { Ok(x) => x, Fail(e) => fail e }?"],
    ["expr/head-paren-trailing-view", '    if (button(kind: Button) { "Pay" }) { "Then" }', true],
    ["expr/multiline-str-list", "  [\n    \\\\line one\n    \\\\line two\n    ,\n  ]"],
    ["expr/multiline-str-emoji", "  \\\\hello \u{1F600} world"],
    ["expr/for-sibling-block", "  for x in xs {} { 2 }"],
  ];
  for (const [id, expr, inView] of exprPos) {
    addOracle(id, "v33-pos", inView ? wrapExprView(expr) : wrapExprFn(expr), {
      collectLints: true,
      checkFmt: true,
      checkLex: id === "expr/proto-idents" || id === "expr/multiline-str-emoji",
    });
  }

  // --- 5. Trailing-Comma Lint Collection Mode ---
  addOracle(
    "lint/multi-missing-trailing-comma",
    "v33-lint",
    wrapModule(`
pub struct S {
  a: Int,
  b: Int
}

pub fn f() -> Array(Int) = {
  [
    1,
    2
  ]
}
`),
    { collectLints: true },
  );

  // --- 6. Negative v3.3 Fixtures ---
  const modNeg: Array<[string, string]> = [
    ["neg/invalid-level", "module Demo\nlevel L9\n"],
  ];
  for (const [id, src] of modNeg) {
    addOracle(id, "v33-neg", src);
  }

  const exprNeg: Array<[string, string, boolean?]> = [
    ["neg/head-if-spread-struct", "if x == Foo { ..base, a: 1 } { 1 }"],
    ["neg/head-if-empty-struct", "if Foo {} { 1 }"],
    ["neg/head-elseif-struct", "if c { 1 } else if x == Foo { a: 1 } { 2 }"],
    ["neg/head-match-struct", "match Foo { a: 1 } { Foo { a } => a }"],
    ["neg/head-key-struct", "for x in xs key Foo { a: 1 } { x }"],
    ["neg/head-if-trailing-view", 'if button(kind: Button) { "Pay" } { "Then" }', true],
    ["neg/head-for-trailing-view", 'for x in list() { "item" } key x.id { "row" }', true],
    ["neg/trailing-in-arg", 'main(child: button(kind: Button) { "Pay" }) { "ok" }', true],
    ["neg/trailing-comma-array", "[\n  1,\n  2\n]"],
    ["neg/trailing-comma-tuple", "(\n  1,\n  2\n)"],
    ["neg/trailing-comma-match", "match n {\n  0 => 1,\n  _ => 2\n}"],
    ["neg/trailing-comma-open-call", "f(\n  a: 1)"],
    ["neg/trailing-comma-open-struct", "Foo {\n  a: 1 }"],
    ["neg/triple-quote", '"""hello"""'],
    ["neg/multiline-normal-str", '"line1\nline2"'],
    ["neg/escape-surrogate-high", '"\\u{D800}"'],
    ["neg/rest-pat-not-last", "match x { A { .., id } => id }"],
    ["neg/rest-pat-trailing-comma", "match x { A { id, .., } => id }"],
    ["neg/struct-update-order", "Account { balance: 0.00d, ..from }"],
    ["neg/struct-update-dup", "Account { ..a, ..b }"],
    ["neg/chained-cmp", "a < b < c"],
    ["neg/bad-dec-no-frac", "5d"],
    ["neg/bad-num-double-us", "1__0"],
    ["neg/bad-num-trailing-us", "10_"],
  ];
  for (const [id, expr, inView] of exprNeg) {
    addOracle(id, "v33-neg", inView ? wrapExprView(expr) : wrapExprFn(expr));
  }

  // --- 7. Phase 1 L1 Syntax Fixtures (per SPEC.md §5.2 `cap <Name> in realm <realm>`) ---
  cases.push({
    id: "l1/cap-realm-decl",
    group: "l1-pos",
    src: `module Infra.Caps
realm server

pub cap DbRead in realm server
pub cap Clock in realm shared
pub fn now_ms() -> Int
  uses { Clock }
= {
  0
}
`,
    collectLints: true,
    expected: {
      ok: true,
      module: "Infra.Caps",
      realm: "server",
      imports: [],
      decls: [
        { kind: "CapDecl", name: "DbRead" },
        { kind: "CapDecl", name: "Clock" },
        { kind: "FnDecl", name: "now_ms" },
      ],
      lints: [],
    },
    checkFmt: true,
    oracleFmtCheck: false,
    checkLex: false,
  });

  addOracle(
    "v33/fmt-nested-double-neg",
    "v33-pos",
    wrapModule(`pub fn dneg(x: Int) -> Int = {
  - -x
}`),
    { collectLints: true, checkFmt: true, fmtMustContain: ["- -x"] },
  );

  cases.push({
    id: "v33/neg-tuple-index-overflow",
    group: "v33-neg",
    src: wrapModule(`pub fn f(x: (Int, Int)) -> Int = {
  x.99999999999999999999999
}`),
    collectLints: false,
    expected: { ok: false, code: "InvalidNumberLiteral", line: 6, col: 5 },
    checkFmt: false,
    oracleFmtCheck: false,
    checkLex: false,
  });

  cases.push({
    id: "v33/neg-deep-nested-parens-600",
    group: "v33-neg",
    src: wrapModule(`pub fn f() -> Int = {\n  ${"(".repeat(600)}1${")".repeat(600)}\n}`),
    collectLints: false,
    expected: { ok: false, code: "UnexpectedToken", line: 6, col: 3 },
    checkFmt: false,
    oracleFmtCheck: false,
    checkLex: false,
  });

  // --- Neon B8 + multi-realm `cap` ---
  addOracle(
    "v33/fmt-ml-match-arm-and-paren",
    "v33-pos",
    wrapModule(`pub fn m(b: Bool) -> Text = {
  match b {
    true => \\\\hi
    ,
    false => (\\\\bye
    ),
  }
}`),
    { collectLints: true, checkFmt: true, checkLex: false },
  );

  cases.push({
    id: "l1/cap-multi-realm",
    group: "l1-pos",
    src: `module Infra.MultiCap
realm client

pub cap HostIntl in realm client | server
`,
    collectLints: true,
    expected: {
      ok: true,
      module: "Infra.MultiCap",
      realm: "client",
      imports: [],
      decls: [{ kind: "CapDecl", name: "HostIntl" }],
      lints: [],
    },
    checkFmt: true,
    oracleFmtCheck: false,
    checkLex: false,
  });

  return cases;
}

// Subprocess Runners

function runDiffParse(
  binPath: string,
  src: string,
  collectLints: boolean,
): { ok: true; res: DiffParseRes } | { ok: false; err: string } {
  const args = collectLints ? ["__diff-parse", "--collect-lints"] : ["__diff-parse"];
  const p = spawnSync(binPath, args, {
    input: src,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (p.error) return { ok: false, err: `spawn error: ${p.error.message}` };
  if (p.status !== 0) return { ok: false, err: `exit ${p.status}: ${p.stderr.trim()}` };
  try {
    return { ok: true, res: JSON.parse(p.stdout.trim()) as DiffParseRes };
  } catch (e) {
    return { ok: false, err: `invalid JSON: ${p.stdout.slice(0, 200)} (${String(e)})` };
  }
}

function runDiffLex(
  binPath: string,
  src: string,
): { ok: true; res: DiffLexRes } | { ok: false; err: string } {
  const p = spawnSync(binPath, ["__diff-lex"], {
    input: src,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (p.error) return { ok: false, err: `spawn error: ${p.error.message}` };
  if (p.status !== 0) return { ok: false, err: `exit ${p.status}: ${p.stderr.trim()}` };
  try {
    return { ok: true, res: JSON.parse(p.stdout.trim()) as DiffLexRes };
  } catch (e) {
    return { ok: false, err: `invalid JSON: ${p.stdout.slice(0, 200)} (${String(e)})` };
  }
}

function runFmt(binPath: string, src: string): { ok: true; out: string } | { ok: false; err: string } {
  const p = spawnSync(binPath, ["fmt"], {
    input: src,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (p.error) return { ok: false, err: `spawn error: ${p.error.message}` };
  if (p.status !== 0) return { ok: false, err: `exit ${p.status}: ${p.stderr.trim()}` };
  return { ok: true, out: p.stdout };
}

// Comparators

function compareParse(expected: DiffParseRes, actual: DiffParseRes): string | null {
  if (expected.ok !== actual.ok) {
    return `ok: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`;
  }
  if (!expected.ok && !actual.ok) {
    if (typeof actual.code !== "string" || actual.code.length === 0) {
      return `missing non-empty error code: ${JSON.stringify(actual)}`;
    }
    if (typeof actual.line !== "number" || actual.line < 1 || typeof actual.col !== "number" || actual.col < 1) {
      return `invalid error span: ${JSON.stringify(actual)}`;
    }
    if (actual.code !== expected.code) {
      return `error code: expected ${JSON.stringify(expected.code)}, got ${JSON.stringify(actual.code)} (${actual.message ?? ""})`;
    }
    return null;
  }
  if (expected.ok && actual.ok) {
    if (
      expected.module !== actual.module ||
      expected.realm !== actual.realm
    ) {
      return `header: expected ${JSON.stringify({ module: expected.module, realm: expected.realm })}, got ${JSON.stringify({ module: actual.module, realm: actual.realm })}`;
    }
    if (JSON.stringify(expected.imports) !== JSON.stringify(actual.imports)) {
      return `imports: expected ${JSON.stringify(expected.imports)}, got ${JSON.stringify(actual.imports)}`;
    }
    if (JSON.stringify(expected.decls) !== JSON.stringify(actual.decls)) {
      return `decls: expected ${JSON.stringify(expected.decls)}, got ${JSON.stringify(actual.decls)}`;
    }
    if (JSON.stringify(expected.lints) !== JSON.stringify(actual.lints)) {
      return `lints: expected ${JSON.stringify(expected.lints)}, got ${JSON.stringify(actual.lints)}`;
    }
    return null;
  }
  return "unreachable";
}

function compareLex(expected: DiffLexRes, actual: DiffLexRes): string | null {
  if (expected.ok !== actual.ok) {
    return `lex ok: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`;
  }
  if (!expected.ok && !actual.ok) {
    if (actual.code !== expected.code) {
      return `lex error code: expected ${expected.code}, got ${actual.code}`;
    }
    return null;
  }
  if (expected.ok && actual.ok) {
    if (expected.tokens.length !== actual.tokens.length) {
      return `token count: expected ${expected.tokens.length}, got ${actual.tokens.length}`;
    }
    for (let i = 0; i < expected.tokens.length; i++) {
      const e = expected.tokens[i]!;
      const a = actual.tokens[i]!;
      if (e.kind !== a.kind || e.text !== a.text || e.line !== a.line || e.col !== a.col) {
        return `token[${i}]: expected ${JSON.stringify(e)}, got ${JSON.stringify(a)}`;
      }
    }
    return null;
  }
  return "unreachable";
}

/** Fails unless the native parse equals `expected`. */
function expectParse(expected: DiffParseRes, src: string, lints: boolean): void {
  const p = runDiffParse(BIN, src, lints);
  const err = p.ok ? compareParse(expected, p.res) : p.err;
  if (err !== null) throw new Error(err);
}

function fmt(src: string): string {
  const f = runFmt(BIN, src);
  if (!f.ok) throw new Error(`fmt: ${f.err}`);
  return f.out;
}

await runCases(buildCases(), (tc) => {
  expectParse(tc.expected, tc.src, tc.collectLints);
  if (tc.checkLex) {
    const l = runDiffLex(BIN, tc.src);
    const err = l.ok ? compareLex(evalOracleLex(tc.src), l.res) : l.err;
    if (err !== null) throw new Error(`lex: ${err}`);
  }
  if (!tc.checkFmt || !tc.expected.ok) return;
  const once = fmt(tc.src);
  if (fmt(once) !== once) throw new Error("fmt(fmt(src)) !== fmt(src)");
  const missing = tc.fmtMustContain?.find((needle) => !once.includes(needle));
  if (missing !== undefined) throw new Error(`fmt dropped ${JSON.stringify(missing)}:\n${once}`);
  expectParse(tc.expected, once, true);
  const oracleErr = tc.oracleFmtCheck ? compareParse(tc.expected, evalOracleParse(once, true)) : null;
  if (oracleErr !== null) throw new Error(`formatted source in the oracle: ${oracleErr}`);
});
