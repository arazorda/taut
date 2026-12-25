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
 *       ok:  {"ok":true,"module":"...","level":"L3","realm":"shared"|null,"imports":[...],"decls":[{"kind":"...","name":"..."},...],"lints":[{"code":"...","line":1,"col":1},...]}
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

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type TopDecl, TautSyntaxError } from "../../phase0/0a-kernel/src/ast.ts";
import { tokenize } from "../../phase0/0a-kernel/src/lexer.ts";
import { parseModule, parseModuleWithLints } from "../../phase0/0a-kernel/src/parser.ts";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const CORES_DIR = resolve(REPO_ROOT, "phase0/0b-verify/cores");
const PILOT_D_DIR = resolve(REPO_ROOT, "phase0/0d-audit-pilot/arms/arm_d_taut");

// =============================================================================
// Types (exact match to `#274`)
// =============================================================================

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
  level: string;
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

// =============================================================================
// Phase 0A Oracle Evaluators
// =============================================================================

function wrapModule(body: string, header = "module Test.Mod\nlevel L3\nrealm shared\n"): string {
  return `${header}\n${body}\n`;
}

function wrapExprFn(expr: string): string {
  return `module Test.Expr\nlevel L3\nrealm shared\n\npub fn __expr() -> Int = {\n${expr}\n}\n`;
}

function wrapExprView(expr: string): string {
  return `module Test.ViewExpr\nlevel L1\nrealm client\n\npub view __expr() -> View(UiMsg) = {\n  main() {\n${expr}\n  }\n}\n`;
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
      ? parseModuleWithLints(src)
      : { module: parseModule(src), lints: [] };
    const mod = res.module;
    return {
      ok: true,
      module: mod.header.name.segments.map((s) => s.name).join("."),
      level: mod.header.level,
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

// =============================================================================
// Fixture Suite
// =============================================================================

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

  // --- 2. All 8 Phase 0D Arm D Taut Packets ---
  for (let i = 1; i <= 8; i++) {
    const src = readFileSync(resolve(PILOT_D_DIR, `p${i}.tt`), "utf8");
    addOracle(`pilot/p${i}`, "pilot", src, { collectLints: true, checkFmt: true, checkLex: true });
  }

  // --- 3. Positive v3.3 Module Fixtures ---
  addOracle(
    "v33/crlf-and-comment",
    "v33-pos",
    "module A.B\r\nlevel L2\r\n\r\n-- comment\r\npub let x: Int = 42\r\n",
    { collectLints: true, checkFmt: true, checkLex: true },
  );

  addOracle(
    "v33/contextual-keywords",
    "v33-pos",
    wrapModule(`
pub struct RequestMeta {
  realm: Text,
  view: Int,
  remote: Bool,
  component: Text,
  key: Text,
  level: Int,
}

pub fn view(
  realm: Text,
  remote: Bool,
  component: Text,
  key: Text,
  level: Int,
) -> RequestMeta
  uses {}
= {
  let view = level + 1
  RequestMeta {
    realm: realm,
    view: view,
    remote: remote,
    component: component,
    key: key,
    level: level,
  }
}

pub fn key(key: Text) -> Text = { key }
pub fn realm(realm: Text) -> Text = { realm }
pub fn remote(remote: Bool) -> Bool = { remote }
pub fn component(component: Text) -> Text = { component }
`),
    { collectLints: true, checkFmt: true, checkLex: true },
  );

  addOracle(
    "v33/foreign-remote-view",
    "v33-pos",
    `module Shop.Checkout
level L1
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
    "v33/fn-type-clause-order",
    "v33-pos",
    wrapModule(`
pub let f1: fn(Int) -> Int fails Err uses { Clock } = h1
pub let f2: fn(Int) -> Int uses { Clock } fails Err = h2
`),
    { collectLints: true, checkFmt: true },
  );

  addOracle(
    "v33/multiline-string-crlf",
    "v33-pos",
    wrapModule(
      'pub let sql: Text =\r\n  \\\\SELECT "id", balance\r\n  \\\\FROM accounts\\n\r\n  \\\\WHERE id = $1\r\n',
    ),
    { collectLints: true, checkFmt: true, checkLex: true },
  );

  addOracle(
    "v33/pipe-exempt-and-rest-pat",
    "v33-pos",
    wrapModule(`
pub type Color =
  | Red
  | Green
  | Blue

pub error E =
  | A
  | B { x: Int }

pub fn f(c: Color) -> Int = {
  let xs = [1, 2, 3]
  match c {
    Red => 1,
    Green => 2,
    Blue => 3,
  }
}

pub fn g(e: E) -> Int = {
  match e {
    A => 0,
    B {
      ..
    } => 1,
  }
}
`),
    { collectLints: true, checkFmt: true },
  );

  addOracle(
    "v33/big-int-type-arg",
    "v33-pos",
    wrapModule("pub let x: DecimalBig(9_007_199_254_740_993) = v"),
    { collectLints: true, checkFmt: true, checkLex: true },
  );

  addOracle(
    "v33/open-enum-wildcard-parse",
    "v33-pos",
    wrapModule(`
import Wire.Types
pub fn wire_code(s: Types.WireStatus) -> Int = {
  match s {
    Active => 1,
    _ => 0,
  }
}
`),
    { collectLints: true, checkFmt: true },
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
    ["expr/empty-string", '""'],
    ["expr/multiline-tuple", "(\n  1 + 2,\n  3 * 4,\n)"],
    ["expr/split-call-tuple", "  foo\n  (a, b)"],
    ["expr/split-index-array", "  xs\n  [0]"],
    ["expr/split-struct-record", "  Foo\n  { a: 1 }"],
    ["expr/same-line-minus", "  a - b"],
    ["expr/trailing-minus", "  a -\n  b"],
    ["expr/leading-minus-new-stmt", "  a\n  -b"],
    ["expr/if-stmt-then-tuple", "  if c { fail Err }\n  (a, b)"],
    ["expr/match-stmt-then-tuple", "  match x {\n    0 => f(),\n    _ => g(),\n  }\n  (a, b)"],
    ["expr/for-stmt-then-tuple", "  for item in items {\n    process(item)\n  }\n  (a, b)"],
    ["expr/if-call-then-neg", "  if check(x) {\n    fail Err\n  }\n  -y"],
    ["expr/if-call-then-rec", "  if check(x) {\n    fail Err\n  }\n  { a: 1 }"],
    ["expr/same-line-if-tuple", "  if c { fail Err } (a, b)"],
    ["expr/same-line-if-arr", "  if c { fail Err } [1, 2]"],
    ["expr/if-plus-cont", "  if c { 1 } else { 2 } + 3"],
    ["expr/match-plus-cont", "  match n { 0 => 1, _ => 2 } + 1"],
    ["expr/match-try-prop", "  match res { Ok(x) => x, Fail(e) => fail e }?"],
    ["expr/if-field-cont", "  if c { a } else { b }.id"],
    ["expr/if-pipe-cont", "  if c { 1 } else { 2 } |> f"],
    ["expr/head-paren-struct-if", "  if (x == Foo { a: 1 }) { 1 } else { 2 }"],
    ["expr/head-paren-struct-match", "  match (Foo { a: 1 }) { Foo { a } => a }"],
    ["expr/head-bracket-for-key", "  for x in [Foo { a: 1 }] key (Foo { a: x.a }) { x }"],
    ["expr/match-unit-ctor", "  match Red { Red => 1, Blue => 2 }"],
    ["expr/head-paren-trailing-view", '    if (button(kind: Button) { "Pay" }) { "Then" }', true],
    ["expr/await-try-field", "  Payments.authorize(amount: total).await?.id"],
    ["expr/pipe-chain", "  items\n    |> Array.map(fn(x) => x + 1)\n    |> Array.len()"],
    ["expr/or-pat-unreachable", "  match err {\n    SameAccount | BalanceLimitExceeded { .. } => 0,\n    AccountFrozen { id } => id,\n    InsufficientFunds { available: a, .. } => a,\n    Impossible => unreachable,\n  }"],
    ["expr/try-catch", "  try transfer(from: a, to: b, amount: x) catch {\n    SameAccount => 0,\n    AccountFrozen { .. } => 1,\n  }"],
    ["expr/tuple-index-2", "  pair.0.1"],
    ["expr/tuple-index-3", "  triple.0.1.2"],
    ["expr/lambda-underscore", "  fn(_, x) => x"],
    ["expr/fold-invariant-underscore", "  Array.fold(items, init: 0, invariant (_, acc) => acc >= 0, step: fn(acc, _) => acc + 1)"],
    ["expr/multiline-str-list", "  [\n    \\\\line one\n    \\\\line two\n    ,\n  ]"],
    ["expr/multiline-str-emoji", "  \\\\hello \u{1F600} world"],
    ["expr/match-call-field-cont", "  match f(x) { A => 1, B => 2 }.id"],
    ["expr/match-call-minus-cont", "  match f(x) { A => 1, B => 2 } - 1"],
    ["expr/match-call-eq-struct", "  match f(x) { A => 1, B => 2 } == Foo { a: 1 }"],
    ["expr/for-then-key-ident", "  for x in get_items() { work() }\n  key"],
    ["expr/if-sibling-block", "  if ok { fail E } { a: 1 }"],
    ["expr/for-sibling-block", "  for x in xs {} { 2 }"],
    ["expr/nested-ok-struct", "  Ok(StockRow {\n    a: 1,\n  })"],
    ["expr/nested-ok-tuple", "  Ok((\n    a,\n    b,\n  ))"],
    ["expr/proto-idents", "  constructor(x.toString, __proto__)"],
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
    ["neg/invalid-realm", "module Demo\nlevel L1\nrealm edge\n"],
    ["neg/wildcard-import-dot-star", "module A\nlevel L1\nimport Core.*\n"],
    ["neg/wildcard-import-parens", "module A\nlevel L1\nimport Core.Text.(*)\n"],
    ["neg/wildcard-import-space-parens", "module A\nlevel L1\nimport Core.Text (*)\n"],
    ["neg/import-alias", "module A\nlevel L1\nimport Core.Text as T\n"],
    ["neg/barrel-pub-import", "module A\nlevel L1\npub import Core.Text\n"],
    ["neg/barrel-pub-use", "module A\nlevel L1\npub use Core.Text\n"],
    ["neg/dup-fails-fn", wrapModule("pub fn f() -> Int fails E1 fails E2 = { 1 }")],
    ["neg/dup-uses-fn", wrapModule("pub fn f() -> Int uses { A } uses { B } = { 1 }")],
    ["neg/dup-decreases-fn", wrapModule("pub fn f(n: Int) -> Int decreases n decreases n = { n }")],
    ["neg/dup-fails-fntype", wrapModule("pub let f: fn(Int) -> Int fails E1 fails E2 = h")],
    ["neg/dup-uses-fntype", wrapModule("pub let f: fn(Int) -> Int uses { A } uses { B } = h")],
    ["neg/dup-uses-foreign", wrapModule("foreign fn Js.go() -> Int uses { A } uses { B }")],
    ["neg/angle-generics", wrapModule("pub type Box<T> = | Box(T)")],
    ["neg/domain-exclusive-range", wrapModule("pub domain D = Int in 0..10")],
    ["neg/struct-trailing-comma", wrapModule("pub struct S {\n  a: Int,\n  b: Int\n}")],
    ["neg/fn-params-trailing-comma", wrapModule("pub fn f(\n  a: Int,\n  b: Int\n) -> Int = { a }")],
  ];
  for (const [id, src] of modNeg) {
    addOracle(id, "v33-neg", src);
  }

  const exprNeg: Array<[string, string, boolean?]> = [
    ["neg/head-if-struct", "if x == Foo { a: 1 } { 1 } else { 2 }"],
    ["neg/head-if-mod-struct", "if x == Mod.Foo { a: 1 } { 1 }"],
    ["neg/head-if-spread-struct", "if x == Foo { ..base, a: 1 } { 1 }"],
    ["neg/head-if-empty-struct", "if Foo {} { 1 }"],
    ["neg/head-elseif-struct", "if c { 1 } else if x == Foo { a: 1 } { 2 }"],
    ["neg/head-match-struct", "match Foo { a: 1 } { Foo { a } => a }"],
    ["neg/head-for-struct", "for x in Foo { a: 1 } { x }"],
    ["neg/head-key-struct", "for x in xs key Foo { a: 1 } { x }"],
    ["neg/head-if-trailing-view", 'if button(kind: Button) { "Pay" } { "Then" }', true],
    ["neg/head-for-trailing-view", 'for x in list() { "item" } key x.id { "row" }', true],
    ["neg/trailing-outside-view", 'button(kind: Button) { "Pay" }'],
    ["neg/trailing-in-arg", 'main(child: button(kind: Button) { "Pay" }) { "ok" }', true],
    ["neg/trailing-comma-array", "[\n  1,\n  2\n]"],
    ["neg/trailing-comma-tuple", "(\n  1,\n  2\n)"],
    ["neg/trailing-comma-call", "foo(\n  a: 1,\n  b: 2\n)"],
    ["neg/trailing-comma-struct", "Foo {\n  a: 1,\n  b: 2\n}"],
    ["neg/trailing-comma-match", "match n {\n  0 => 1,\n  _ => 2\n}"],
    ["neg/trailing-comma-open-arr", "[\n1]"],
    ["neg/trailing-comma-open-call", "f(\n  a: 1)"],
    ["neg/trailing-comma-open-struct", "Foo {\n  a: 1 }"],
    ["neg/trailing-comma-inside-multiline-str", "[\n  \\\\hello,\n]"],
    ["neg/triple-quote", '"""hello"""'],
    ["neg/multiline-normal-str", '"line1\nline2"'],
    ["neg/escape-surrogate-high", '"\\u{D800}"'],
    ["neg/escape-unicode-oob", '"\\u{110000}"'],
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
level L1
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
      level: "L1",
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

  cases.push({
    id: "l1/foreign-npm-and-fn",
    group: "l1-pos",
    src: `module Gateway.Stripe
level L1
realm server

foreign npm "stripe" as Stripe
foreign fn Stripe.charge(amount: Int) -> Int
  uses { Net }
`,
    collectLints: true,
    expected: {
      ok: true,
      module: "Gateway.Stripe",
      level: "L1",
      realm: "server",
      imports: [],
      decls: [
        { kind: "ForeignNpmDecl", name: "Stripe" },
        { kind: "ForeignFnDecl", name: "Stripe.charge" },
      ],
      lints: [],
    },
    checkFmt: true,
    oracleFmtCheck: false,
    checkLex: false,
  });

  cases.push({
    id: "l1/multiline-sql-and-cap",
    group: "l1-pos",
    src: `module Repo.Orders
level L1
realm server

pub cap SqlExec in realm server
pub let query_open: Text =
  \\\\SELECT id, total
  \\\\FROM orders
  \\\\WHERE status = 'open'
`,
    collectLints: true,
    expected: {
      ok: true,
      module: "Repo.Orders",
      level: "L1",
      realm: "server",
      imports: [],
      decls: [
        { kind: "CapDecl", name: "SqlExec" },
        { kind: "LetDecl", name: "query_open" },
      ],
      lints: [],
    },
    checkFmt: true,
    oracleFmtCheck: false,
    checkLex: false,
  });

  // --- Gate #1 B10/B12 regression probes ---
  addOracle(
    "v33/fmt-positional-underscore-space",
    "v33-pos",
    wrapModule(`@commutative
pub fn add(_ a: Int, _ b: Int) -> Int = {
  a + b
}`),
    { collectLints: true, checkFmt: true, checkLex: false },
  );
  cases[cases.length - 1]!.fmtMustContain = ["_ a: Int,", "_ b: Int,"];

  addOracle(
    "v33/fmt-nested-double-neg",
    "v33-pos",
    wrapModule(`pub fn dneg(x: Int) -> Int = {
  - -x
}`),
    { collectLints: true, checkFmt: true, checkLex: false },
  );
  cases[cases.length - 1]!.fmtMustContain = ["- -x"];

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
level L1
realm client

pub cap HostIntl in realm client | server
`,
    collectLints: true,
    expected: {
      ok: true,
      module: "Infra.MultiCap",
      level: "L1",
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

// =============================================================================
// Subprocess Runners
// =============================================================================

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

// =============================================================================
// Comparators
// =============================================================================

function compareParse(expected: DiffParseRes, actual: DiffParseRes, strictCode: boolean): string | null {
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
    if (strictCode && actual.code !== expected.code) {
      return `error code: expected ${JSON.stringify(expected.code)}, got ${JSON.stringify(actual.code)} (${actual.message ?? ""})`;
    }
    return null;
  }
  if (expected.ok && actual.ok) {
    if (
      expected.module !== actual.module ||
      expected.level !== actual.level ||
      expected.realm !== actual.realm
    ) {
      return `header: expected ${JSON.stringify({ module: expected.module, level: expected.level, realm: expected.realm })}, got ${JSON.stringify({ module: actual.module, level: actual.level, realm: actual.realm })}`;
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

function main(): void {
  const args = process.argv.slice(2);
  let selfCheck = false;
  let strictCode = false;
  let skipFmt = false;
  let skipLex = false;
  let binPath: string | null = null;

  for (const a of args) {
    if (a === "--self-check") selfCheck = true;
    else if (a === "--strict-code") strictCode = true;
    else if (a === "--skip-fmt") skipFmt = true;
    else if (a === "--skip-lex") skipLex = true;
    else if (!binPath) binPath = a;
    else throw new Error(`Unexpected argument: ${a}`);
  }

  const cases = buildCases();
  const byGroup: Record<string, number> = {};
  for (const c of cases) byGroup[c.group] = (byGroup[c.group] ?? 0) + 1;

  if (selfCheck) {
    let failures = 0;
    for (const c of cases) {
      if (c.group === "l1-pos") continue;
      const shouldFail = c.group === "v33-neg";
      if (shouldFail && c.expected.ok) {
        console.error(`SELF-CHECK FAIL [${c.id}]: expected syntax error, oracle succeeded`);
        failures++;
      } else if (!shouldFail && !c.expected.ok) {
        console.error(`SELF-CHECK FAIL [${c.id}]: unexpected oracle error ${JSON.stringify(c.expected)}`);
        failures++;
      }
      if (c.group === "v33-lint" && c.expected.ok && c.expected.lints.length !== 2) {
        console.error(`SELF-CHECK FAIL [${c.id}]: expected 2 lints, got ${JSON.stringify(c.expected.lints)}`);
        failures++;
      }
    }
    if (failures > 0) process.exit(1);
    console.log(JSON.stringify({ status: "SELF_CHECK_OK", totalCases: cases.length, byGroup }, null, 2));
    return;
  }

  if (!binPath) {
    console.error("Usage: bun run compiler/tests/diff_syntax.ts <path-to-tautc> [--strict-code] [--skip-fmt] [--skip-lex]");
    console.error("       bun run compiler/tests/diff_syntax.ts --self-check");
    process.exit(2);
  }

  const started = performance.now();
  let mismatches = 0;
  let lexChecked = 0;
  let fmtChecked = 0;

  for (const tc of cases) {
    // 1. Parse parity
    const p = runDiffParse(binPath, tc.src, tc.collectLints);
    if (!p.ok) {
      console.error(`PARSE RUN FAIL [${tc.id}]: ${p.err}`);
      mismatches++;
    } else {
      const err = compareParse(tc.expected, p.res, strictCode);
      if (err !== null) {
        console.error(`PARSE MISMATCH [${tc.id}] (${tc.group}): ${err}`);
        mismatches++;
      }
    }

    // 2. Lex parity (selected representative fixtures incl. all 3 cores + 8 pilot packets)
    if (!skipLex && tc.checkLex) {
      lexChecked++;
      const l = runDiffLex(binPath, tc.src);
      if (!l.ok) {
        console.error(`LEX RUN FAIL [${tc.id}]: ${l.err}`);
        mismatches++;
      } else {
        const lexErr = compareLex(evalOracleLex(tc.src), l.res);
        if (lexErr !== null) {
          console.error(`LEX MISMATCH [${tc.id}]: ${lexErr}`);
          mismatches++;
        }
      }
    }

    // 3. Formatter idempotency + zero-lint + semantic parity
    if (!skipFmt && tc.checkFmt && tc.expected.ok) {
      fmtChecked++;
      const f1 = runFmt(binPath, tc.src);
      if (!f1.ok) {
        console.error(`FMT FAIL [${tc.id}]: ${f1.err}`);
        mismatches++;
        continue;
      }
      const f2 = runFmt(binPath, f1.out);
      if (!f2.ok) {
        console.error(`FMT RE-RUN FAIL [${tc.id}]: ${f2.err}`);
        mismatches++;
        continue;
      }
      if (f1.out !== f2.out) {
        console.error(`FMT NOT IDEMPOTENT [${tc.id}]: fmt(fmt(src)) !== fmt(src)`);
        mismatches++;
      }
      if (tc.fmtMustContain) {
        for (const needle of tc.fmtMustContain) {
          if (!f1.out.includes(needle)) {
            console.error(`FMT MISSING SUBSTRING [${tc.id}]: expected ${JSON.stringify(needle)} in:\n${f1.out}`);
            mismatches++;
          }
        }
      }
      const rp = runDiffParse(binPath, f1.out, true);
      if (!rp.ok) {
        console.error(`FMT REPARSE RUN FAIL [${tc.id}]: ${rp.err}`);
        mismatches++;
      } else {
        const rpErr = compareParse(tc.expected, rp.res, strictCode);
        if (rpErr !== null) {
          console.error(`FMT REPARSE MISMATCH [${tc.id}]: ${rpErr}`);
          mismatches++;
        }
      }
      if (tc.oracleFmtCheck) {
        const oErr = compareParse(tc.expected, evalOracleParse(f1.out, true), true);
        if (oErr !== null) {
          console.error(`FMT ORACLE MISMATCH [${tc.id}]: ${oErr}`);
          mismatches++;
        }
      }
    }
  }

  const elapsedMs = performance.now() - started;
  if (mismatches > 0) {
    console.error(
      `FAIL: ${mismatches} mismatches (${cases.length} parse, ${lexChecked} lex, ${fmtChecked} fmt; ${elapsedMs.toFixed(1)} ms)`,
    );
    process.exit(1);
  }
  console.log(
    JSON.stringify(
      {
        status: "PASS",
        parseCases: cases.length,
        lexChecked,
        fmtChecked,
        byGroup,
        strictCode,
        elapsedMs: Number(elapsedMs.toFixed(1)),
      },
      null,
      2,
    ),
  );
}

main();
