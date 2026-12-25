import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type DiagnosticCode, TautSyntaxError } from "../src/ast.ts";
import { tokenize } from "../src/lexer.ts";
import { parseExpr, parseModule, parseModuleWithLints } from "../src/parser.ts";

const CORES_DIR = resolve(import.meta.dir, "../../0b-verify/cores");

function readCore(name: string): string {
  return readFileSync(resolve(CORES_DIR, `${name}.tt`), "utf8");
}

function expectSyntaxError(fn: () => unknown, expectedCode: DiagnosticCode): TautSyntaxError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(TautSyntaxError);
    const syntaxErr = err as TautSyntaxError;
    expect(syntaxErr.code).toBe(expectedCode);
    expect(syntaxErr.span.start.line).toBeGreaterThanOrEqual(1);
    expect(syntaxErr.span.start.col).toBeGreaterThanOrEqual(1);
    return syntaxErr;
  }
  throw new Error(`Expected TautSyntaxError(${expectedCode}), but succeeded`);
}

function wrapModule(body: string, header = "module Test.Mod\nlevel L3\nrealm shared\n"): string {
  return `${header}\n${body}\n`;
}

// ============================================================================
// 1. Real Phase 0B v3.3 Cores (ledger.tt, inventory.tt, invoice.tt)
// ============================================================================

describe("Phase 0B v3.3 cores", () => {
  test("parses Billing.Ledger (ledger.tt) cleanly with zero lints", () => {
    const src = readCore("ledger");
    const { module: mod, lints } = parseModuleWithLints(src);
    expect(lints).toHaveLength(0);

    expect(mod.header.name.segments.map((s) => s.name)).toEqual(["Billing", "Ledger"]);
    expect(mod.header.level).toBe("L3");
    expect(mod.header.realm).toBe("shared");
    expect(mod.imports).toHaveLength(1);
    expect(mod.imports[0]!.path.segments.map((s) => s.name)).toEqual(["Core", "Text"]);

    expect(mod.decls).toHaveLength(5);

    // 1. pub domain Usd = Decimal53(2) in 0.00d..=100_000_000_000.00d
    const usd = mod.decls[0]!;
    expect(usd.kind).toBe("DomainDecl");
    if (usd.kind === "DomainDecl") {
      expect(usd.isPub).toBe(true);
      expect(usd.name.name).toBe("Usd");
      expect(usd.baseType.kind).toBe("NamedType");
      if (usd.baseType.kind === "NamedType") {
        expect(usd.baseType.path.segments[0]!.name).toBe("Decimal53");
        expect(usd.baseType.args).toHaveLength(1);
        expect(usd.baseType.args[0]!.kind).toBe("IntTypeArg");
        if (usd.baseType.args[0]!.kind === "IntTypeArg") {
          expect(usd.baseType.args[0]!.value).toBe(2);
        }
      }
      expect(usd.range).not.toBeNull();
      expect(usd.range!.min.kind).toBe("DecimalLitExpr");
      expect(usd.range!.max.kind).toBe("DecimalLitExpr");
      if (usd.range!.max.kind === "DecimalLitExpr") {
        expect(usd.range!.max.intPart).toBe("100000000000");
        expect(usd.range!.max.fracPart).toBe("00");
        expect(usd.range!.max.scale).toBe(2);
      }
    }

    // 2. pub opaque type AccountId = Text invariant !Text.is_empty(self)
    const acctId = mod.decls[1]!;
    expect(acctId.kind).toBe("OpaqueTypeDecl");
    if (acctId.kind === "OpaqueTypeDecl") {
      expect(acctId.name.name).toBe("AccountId");
      expect(acctId.invariants).toHaveLength(1);
      expect(acctId.invariants[0]!.kind).toBe("UnaryExpr");
    }

    // 3. pub struct Account
    const account = mod.decls[2]!;
    expect(account.kind).toBe("StructDecl");
    if (account.kind === "StructDecl") {
      expect(account.fields.map((f) => f.name.name)).toEqual(["id", "balance", "frozen"]);
    }

    // 4. pub error TransferError
    const errDecl = mod.decls[3]!;
    expect(errDecl.kind).toBe("ErrorDecl");
    if (errDecl.kind === "ErrorDecl") {
      expect(errDecl.variants.map((v) => v.name.name)).toEqual([
        "SameAccount",
        "AccountFrozen",
        "InsufficientFunds",
        "BalanceLimitExceeded",
      ]);
      expect(errDecl.variants[0]!.payload).toBeNull();
      expect(errDecl.variants[2]!.payload?.kind).toBe("Record");
    }

    // 5. @complete pub export fn transfer
    const transfer = mod.decls[4]!;
    expect(transfer.kind).toBe("FnDecl");
    if (transfer.kind === "FnDecl") {
      expect(transfer.attrs.map((a) => a.name.name)).toEqual(["complete"]);
      expect(transfer.isPub).toBe(true);
      expect(transfer.isExport).toBe(true);
      expect(transfer.name.name).toBe("transfer");
      expect(transfer.params.map((p) => p.name.name)).toEqual(["from", "to", "amount"]);
      expect(transfer.returnType?.kind).toBe("TupleType");
      expect(transfer.fails?.errors.map((e) => e.segments[0]!.name)).toEqual(["TransferError"]);
      expect(transfer.uses?.capabilities).toHaveLength(0);
      expect(transfer.requires).toHaveLength(1);
      expect(transfer.ensures).toHaveLength(2);

      // Body: 5 statement-terminated `if` guards + tail tuple of two record updates
      expect(transfer.body?.kind).toBe("BlockExpr");
      if (transfer.body?.kind === "BlockExpr") {
        expect(transfer.body.stmts).toHaveLength(5);
        for (const stmt of transfer.body.stmts) {
          expect(stmt.kind).toBe("ExprStmt");
          if (stmt.kind === "ExprStmt") {
            expect(stmt.expr.kind).toBe("IfExpr");
          }
        }
        expect(transfer.body.tail?.kind).toBe("TupleExpr");
        if (transfer.body.tail?.kind === "TupleExpr") {
          expect(transfer.body.tail.elements).toHaveLength(2);
          const first = transfer.body.tail.elements[0]!;
          expect(first.kind).toBe("StructLitExpr");
          if (first.kind === "StructLitExpr") {
            expect(first.spread).not.toBeNull();
            expect(first.fields.map((f) => f.name.name)).toEqual(["balance"]);
          }
        }
      }
    }
  });

  test("parses Inventory.Reserve (inventory.tt) cleanly with zero lints", () => {
    const src = readCore("inventory");
    const { module: mod, lints } = parseModuleWithLints(src);
    expect(lints).toHaveLength(0);

    expect(mod.header.name.segments.map((s) => s.name)).toEqual(["Inventory", "Reserve"]);
    expect(mod.imports).toHaveLength(0);
    expect(mod.decls).toHaveLength(5);

    const stockRow = mod.decls[2]!;
    expect(stockRow.kind).toBe("StructDecl");
    if (stockRow.kind === "StructDecl") {
      expect(stockRow.name.name).toBe("StockRow");
      expect(stockRow.invariants).toHaveLength(1);
      expect(stockRow.invariants[0]!.kind).toBe("BinaryExpr");
    }

    const reserve = mod.decls[4]!;
    expect(reserve.kind).toBe("FnDecl");
    if (reserve.kind === "FnDecl") {
      expect(reserve.name.name).toBe("reserve");
      expect(reserve.ensures).toHaveLength(2);
      expect(reserve.body?.kind).toBe("BlockExpr");
      if (reserve.body?.kind === "BlockExpr") {
        expect(reserve.body.stmts).toHaveLength(3);
        expect(reserve.body.tail?.kind).toBe("StructLitExpr");
      }
    }
  });

  test("parses Billing.Invoice (invoice.tt) including Array.fold inline invariant clause", () => {
    const src = readCore("invoice");
    const { module: mod, lints } = parseModuleWithLints(src);
    expect(lints).toHaveLength(0);

    expect(mod.header.name.segments.map((s) => s.name)).toEqual(["Billing", "Invoice"]);
    expect(mod.imports).toHaveLength(2);
    expect(mod.decls).toHaveLength(7);

    const compute = mod.decls[6]!;
    expect(compute.kind).toBe("FnDecl");
    if (compute.kind === "FnDecl") {
      expect(compute.name.name).toBe("compute_totals");
      expect(compute.fails).toBeNull();
      expect(compute.uses?.capabilities).toHaveLength(0);
      expect(compute.requires).toHaveLength(1);
      expect(compute.ensures).toHaveLength(1);

      expect(compute.body?.kind).toBe("BlockExpr");
      if (compute.body?.kind === "BlockExpr") {
        expect(compute.body.stmts).toHaveLength(2);
        const letSub = compute.body.stmts[0]!;
        expect(letSub.kind).toBe("LetStmt");
        if (letSub.kind === "LetStmt") {
          expect(letSub.type?.kind).toBe("NamedType");
          expect(letSub.value.kind).toBe("CallExpr");
          if (letSub.value.kind === "CallExpr") {
            expect(letSub.value.args).toHaveLength(4);
            expect(letSub.value.args[0]!.kind).toBe("PositionalArg");
            expect(letSub.value.args[1]!.kind).toBe("NamedArg");
            const invArg = letSub.value.args[2]!;
            expect(invArg.kind).toBe("FoldInvariantArg");
            if (invArg.kind === "FoldInvariantArg") {
              expect(invArg.params.map((p) => p.name)).toEqual(["i", "acc"]);
              expect(invArg.body.kind).toBe("BinaryExpr");
            }
            const stepArg = letSub.value.args[3]!;
            expect(stepArg.kind).toBe("NamedArg");
            if (stepArg.kind === "NamedArg") {
              expect(stepArg.label.name).toBe("step");
              expect(stepArg.value.kind).toBe("LambdaExpr");
            }
          }
        }
        expect(compute.body.tail?.kind).toBe("StructLitExpr");
      }
    }
  });
});

// ============================================================================
// 2. Span Tracking (line / col / offset)
// ============================================================================

describe("Span tracking", () => {
  test("tracks exact 1-indexed line/col and 0-indexed offset across LF and CRLF", () => {
    const src = "module A.B\r\nlevel L2\r\n\r\n-- comment\r\npub let x: Int = 42";
    const tokens = tokenize(src);
    const modTok = tokens[0]!;
    expect(modTok.span).toEqual({
      start: { line: 1, col: 1, offset: 0 },
      end: { line: 1, col: 7, offset: 6 },
    });

    const pubTok = tokens.find((t) => t.kind === "KwPub")!;
    expect(pubTok.span.start.line).toBe(5);
    expect(pubTok.span.start.col).toBe(1);
    expect(src.slice(pubTok.span.start.offset, pubTok.span.end.offset)).toBe("pub");

    const numTok = tokens.find((t) => t.kind === "IntLit")!;
    expect(numTok.span.start.line).toBe(5);
    expect(src.slice(numTok.span.start.offset, numTok.span.end.offset)).toBe("42");

    const mod = parseModule(src);
    expect(mod.span.start).toEqual({ line: 1, col: 1, offset: 0 });
    expect(mod.span.end.offset).toBe(src.length);
  });

  test("preserves exact spans on multiline expressions and nested AST nodes", () => {
    const expr = parseExpr("(\n  1 + 2,\n  3 * 4,\n)");
    expect(expr.kind).toBe("TupleExpr");
    expect(expr.span.start).toEqual({ line: 1, col: 1, offset: 0 });
    expect(expr.span.end.line).toBe(4);
    expect(expr.span.end.col).toBe(2);
    if (expr.kind === "TupleExpr") {
      expect(expr.elements[0]!.span.start.line).toBe(2);
      expect(expr.elements[0]!.span.start.col).toBe(3);
      expect(expr.elements[1]!.span.start.line).toBe(3);
      expect(expr.elements[1]!.span.start.col).toBe(3);
    }
  });
});

// ============================================================================
// 3. Statement-Termination Rules (SPEC §2.2.2)
// ============================================================================

describe("Statement-termination rules (§2.2.2)", () => {
  test("same-line `(` is a call; next-line `(` starts a new tuple/paren statement", () => {
    const callBlock = parseExpr("{ foo(a, b) }");
    expect(callBlock.kind).toBe("BlockExpr");
    if (callBlock.kind === "BlockExpr") {
      expect(callBlock.stmts).toHaveLength(0);
      expect(callBlock.tail?.kind).toBe("CallExpr");
    }

    const splitBlock = parseExpr("{\n  foo\n  (a, b)\n}");
    expect(splitBlock.kind).toBe("BlockExpr");
    if (splitBlock.kind === "BlockExpr") {
      expect(splitBlock.stmts).toHaveLength(1);
      expect(splitBlock.stmts[0]!.kind).toBe("ExprStmt");
      if (splitBlock.stmts[0]!.kind === "ExprStmt") {
        expect(splitBlock.stmts[0]!.expr.kind).toBe("VarExpr");
      }
      expect(splitBlock.tail?.kind).toBe("TupleExpr");
    }
  });

  test("same-line `[` is indexing; next-line `[` starts a new array literal", () => {
    const idxBlock = parseExpr("{ xs[0] }");
    if (idxBlock.kind === "BlockExpr") {
      expect(idxBlock.stmts).toHaveLength(0);
      expect(idxBlock.tail?.kind).toBe("IndexExpr");
    }

    const splitBlock = parseExpr("{\n  xs\n  [0]\n}");
    if (splitBlock.kind === "BlockExpr") {
      expect(splitBlock.stmts).toHaveLength(1);
      expect(splitBlock.tail?.kind).toBe("ArrayExpr");
    }
  });

  test("same-line `{` is a struct literal; next-line `{` starts a new block/record", () => {
    const structBlock = parseExpr("{ Foo { a: 1 } }");
    if (structBlock.kind === "BlockExpr") {
      expect(structBlock.stmts).toHaveLength(0);
      expect(structBlock.tail?.kind).toBe("StructLitExpr");
    }

    const splitBlock = parseExpr("{\n  Foo\n  { a: 1 }\n}");
    if (splitBlock.kind === "BlockExpr") {
      expect(splitBlock.stmts).toHaveLength(1);
      if (splitBlock.stmts[0]!.kind === "ExprStmt") {
        expect(splitBlock.stmts[0]!.expr.kind).toBe("PathExpr");
      }
      expect(splitBlock.tail?.kind).toBe("RecordLitExpr");
    }
  });

  test("line starting with `-` starts a new unary expression, not binary subtraction", () => {
    const sameLine = parseExpr("{ a - b }");
    if (sameLine.kind === "BlockExpr") {
      expect(sameLine.stmts).toHaveLength(0);
      expect(sameLine.tail?.kind).toBe("BinaryExpr");
    }

    const trailingMinus = parseExpr("{\n  a -\n  b\n}");
    if (trailingMinus.kind === "BlockExpr") {
      expect(trailingMinus.stmts).toHaveLength(0);
      expect(trailingMinus.tail?.kind).toBe("BinaryExpr");
    }

    const leadingMinus = parseExpr("{\n  a\n  -b\n}");
    if (leadingMinus.kind === "BlockExpr") {
      expect(leadingMinus.stmts).toHaveLength(1);
      expect(leadingMinus.tail?.kind).toBe("UnaryExpr");
      if (leadingMinus.tail?.kind === "UnaryExpr") {
        expect(leadingMinus.tail.op).toBe("-");
      }
    }
  });

  test("block-form if/match/for in statement position terminates its statement", () => {
    const block = parseExpr(`{
      if c { fail Err }
      (a, b)
    }`);
    if (block.kind === "BlockExpr") {
      expect(block.stmts).toHaveLength(1);
      expect(block.stmts[0]!.kind).toBe("ExprStmt");
      if (block.stmts[0]!.kind === "ExprStmt") {
        expect(block.stmts[0]!.expr.kind).toBe("IfExpr");
      }
      expect(block.tail?.kind).toBe("TupleExpr");
    }

    const matchThenTuple = parseExpr(`{
      match x {
        0 => f(),
        _ => g(),
      }
      (a, b)
    }`);
    if (matchThenTuple.kind === "BlockExpr") {
      expect(matchThenTuple.stmts).toHaveLength(1);
      if (matchThenTuple.stmts[0]!.kind === "ExprStmt") {
        expect(matchThenTuple.stmts[0]!.expr.kind).toBe("MatchExpr");
      }
      expect(matchThenTuple.tail?.kind).toBe("TupleExpr");
    }

    const forThenTuple = parseExpr(`{
      for item in items {
        process(item)
      }
      (a, b)
    }`);
    if (forThenTuple.kind === "BlockExpr") {
      expect(forThenTuple.stmts).toHaveLength(1);
      if (forThenTuple.stmts[0]!.kind === "ExprStmt") {
        expect(forThenTuple.stmts[0]!.expr.kind).toBe("ForExpr");
      }
      expect(forThenTuple.tail?.kind).toBe("TupleExpr");
    }

    // `if f(x) { fail Err }` followed on the NEXT line by `-y` or `{ a: 1 }` must NOT false-trigger HeadExpr
    const ifCallThenNeg = parseExpr(`{
      if check(x) {
        fail Err
      }
      -y
    }`);
    if (ifCallThenNeg.kind === "BlockExpr") {
      expect(ifCallThenNeg.stmts).toHaveLength(1);
      expect(ifCallThenNeg.tail?.kind).toBe("UnaryExpr");
    }

    const ifCallThenRec = parseExpr(`{
      if check(x) {
        fail Err
      }
      { a: 1 }
    }`);
    if (ifCallThenRec.kind === "BlockExpr") {
      expect(ifCallThenRec.stmts).toHaveLength(1);
      expect(ifCallThenRec.tail?.kind).toBe("RecordLitExpr");
    }

    // Same-line `(` or `[` after statement-position `if`/`match`/`for` still splits into 2 statements
    const sameLineIfTuple = parseExpr("{ if c { fail Err } (a, b) }");
    if (sameLineIfTuple.kind === "BlockExpr") {
      expect(sameLineIfTuple.stmts).toHaveLength(1);
      expect(sameLineIfTuple.tail?.kind).toBe("TupleExpr");
    }
    const sameLineIfArr = parseExpr("{ if c { fail Err } [1, 2] }");
    if (sameLineIfArr.kind === "BlockExpr") {
      expect(sameLineIfArr.stmts).toHaveLength(1);
      expect(sameLineIfArr.tail?.kind).toBe("ArrayExpr");
    }

    // Unambiguous infix/postfix continuations after statement-position `if`/`match`/`for` MUST work
    const ifPlus = parseExpr("{ if c { 1 } else { 2 } + 3 }");
    if (ifPlus.kind === "BlockExpr") {
      expect(ifPlus.stmts).toHaveLength(0);
      expect(ifPlus.tail?.kind).toBe("BinaryExpr");
    }
    const matchPlus = parseExpr("{ match n { 0 => 1, _ => 2 } + 1 }");
    if (matchPlus.kind === "BlockExpr") {
      expect(matchPlus.stmts).toHaveLength(0);
      expect(matchPlus.tail?.kind).toBe("BinaryExpr");
    }
    const matchTryProp = parseExpr("{ match res { Ok(x) => x, Fail(e) => fail e }? }");
    if (matchTryProp.kind === "BlockExpr") {
      expect(matchTryProp.stmts).toHaveLength(0);
      expect(matchTryProp.tail?.kind).toBe("TryPropagateExpr");
    }
    const ifField = parseExpr("{ if c { a } else { b }.id }");
    if (ifField.kind === "BlockExpr") {
      expect(ifField.stmts).toHaveLength(0);
      expect(ifField.tail?.kind).toBe("FieldExpr");
    }
    const ifPipe = parseExpr("{ if c { 1 } else { 2 } |> f }");
    if (ifPipe.kind === "BlockExpr") {
      expect(ifPipe.stmts).toHaveLength(0);
      expect(ifPipe.tail?.kind).toBe("PipeExpr");
    }
  });
});

// ============================================================================
// 4. HeadExpr Trailing-Brace Rule (SPEC §2.2.2)
// ============================================================================

describe("HeadExpr trailing-brace rule (§2.2.2)", () => {
  test("rejects unparenthesized struct literals in if / else if / match / for / key heads", () => {
    expectSyntaxError(() => parseExpr("if x == Foo { a: 1 } { 1 } else { 2 }"), "HeadExprBraceForbidden");
    expectSyntaxError(() => parseExpr("if x == Mod.Foo { a: 1 } { 1 }"), "HeadExprBraceForbidden");
    expectSyntaxError(() => parseExpr("if x == Foo { ..base, a: 1 } { 1 }"), "HeadExprBraceForbidden");
    expectSyntaxError(() => parseExpr("if Foo {} { 1 }"), "HeadExprBraceForbidden");
    expectSyntaxError(() => parseExpr("if Foo {} == x { 1 }"), "HeadExprBraceForbidden");
    expectSyntaxError(
      () => parseExpr("if c { 1 } else if x == Foo { a: 1 } { 2 }"),
      "HeadExprBraceForbidden",
    );
    expectSyntaxError(() => parseExpr("match Foo { a: 1 } { Foo { a } => a }"), "HeadExprBraceForbidden");
    expectSyntaxError(() => parseExpr("for x in Foo { a: 1 } { x }"), "HeadExprBraceForbidden");
    expectSyntaxError(() => parseExpr("for x in xs key Foo { a: 1 } { x }"), "HeadExprBraceForbidden");
  });

  test("rejects unparenthesized trailing-block calls in HeadExpr (even inside view blocks)", () => {
    expectSyntaxError(
      () => parseExpr('if button(kind: Button) { "Pay" } { "Then" }', { inViewChildBlock: true }),
      "HeadExprBraceForbidden",
    );
    expectSyntaxError(
      () => parseExpr('if f(x) { "a" } == y { "b" }', { inViewChildBlock: true }),
      "HeadExprBraceForbidden",
    );
    expectSyntaxError(
      () => parseExpr('for x in list() { "item" } key x.id { "row" }', { inViewChildBlock: true }),
      "HeadExprBraceForbidden",
    );
    expectSyntaxError(
      () => parseExpr('for x in xs key render(x) { "k" } { "row" }', { inViewChildBlock: true }),
      "HeadExprBraceForbidden",
    );
  });

  test("accepts struct literals and trailing-block calls when wrapped in (...) or [...]", () => {
    const e1 = parseExpr("if (x == Foo { a: 1 }) { 1 } else { 2 }");
    expect(e1.kind).toBe("IfExpr");

    const e2 = parseExpr("match (Foo { a: 1 }) { Foo { a } => a }");
    expect(e2.kind).toBe("MatchExpr");

    const e3 = parseExpr("for x in [Foo { a: 1 }] key (Foo { a: x.a }) { x }");
    expect(e3.kind).toBe("ForExpr");

    const e4 = parseExpr("match Red { Red => 1, Blue => 2 }");
    expect(e4.kind).toBe("MatchExpr");

    const e5 = parseExpr('if (button(kind: Button) { "Pay" }) { "Then" }', {
      inViewChildBlock: true,
    });
    expect(e5.kind).toBe("IfExpr");
  });

  test("forbids trailing-block calls outside view child blocks and in argument position", () => {
    expectSyntaxError(() => parseExpr('button(kind: Button) { "Pay" }'), "TrailingBlockOutsideView");
    expectSyntaxError(
      () => parseExpr('main(child: button(kind: Button) { "Pay" }) { "ok" }', { inViewChildBlock: true }),
      "TrailingBlockOutsideView",
    );
  });
});

// ============================================================================
// 5. Contextual Keywords (SPEC §2.2.2)
// ============================================================================

describe("Contextual keywords (§2.2.2)", () => {
  test("allows realm, view, remote, component, key, and level as ordinary identifiers/fields/fns", () => {
    const src = wrapModule(`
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
`);
    const mod = parseModule(src);
    expect(mod.decls).toHaveLength(6);
    expect(mod.decls[1]!.kind).toBe("FnDecl");
    if (mod.decls[1]!.kind === "FnDecl") {
      expect(mod.decls[1]!.name.name).toBe("view");
    }
  });

  test("recognizes contextual keywords in their exact syntactic positions", () => {
    const src = `module Shop.Checkout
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
`;
    const mod = parseModule(src);
    expect(mod.header.realm).toBe("shared");
    expect(mod.decls[0]!.kind).toBe("ForeignNpmDecl");
    expect(mod.decls[1]!.kind).toBe("ForeignComponentDecl");
    expect(mod.decls[2]!.kind).toBe("FnDecl");
    if (mod.decls[2]!.kind === "FnDecl") {
      expect(mod.decls[2]!.modifier).toBe("remote");
      expect(mod.decls[2]!.body).toBeNull();
    }
    expect(mod.decls[3]!.kind).toBe("ViewDecl");
    if (mod.decls[3]!.kind === "ViewDecl") {
      expect(mod.decls[3]!.content?.labels.map((l) => l.name)).toEqual(["Flow"]);
      expect(mod.decls[3]!.body.isViewBlock).toBe(true);
    }
  });

  test("handles optional realm and rejects invalid level or realm", () => {
    const noRealm = parseModule("module Demo\nlevel L0\n\npub let x: Int = 1\n");
    expect(noRealm.header.realm).toBeNull();
    expect(noRealm.header.level).toBe("L0");

    expectSyntaxError(() => parseModule("module Demo\nlevel L9\n"), "InvalidAssuranceLevel");
    expectSyntaxError(() => parseModule("module Demo\nlevel L1\nrealm edge\n"), "InvalidRealm");
  });
});

// ============================================================================
// 6. Full v3.3 Surface Grammar
// ============================================================================

describe("v3.3 surface grammar", () => {
  test("parses ADTs, positional params, @commutative, fails sets, decreases, where bounds", () => {
    const src = wrapModule(`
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
`);
    const mod = parseModule(src);
    expect(mod.decls).toHaveLength(5);

    const opt = mod.decls[0]!;
    expect(opt.kind).toBe("AdtDecl");
    if (opt.kind === "AdtDecl") {
      expect(opt.typeParams.map((p) => p.name)).toEqual(["a"]);
      expect(opt.variants).toHaveLength(2);
    }

    const temp = mod.decls[2]!;
    expect(temp.kind).toBe("DomainDecl");
    if (temp.kind === "DomainDecl") {
      expect(temp.range?.min.kind).toBe("UnaryExpr");
    }

    const addPair = mod.decls[3]!;
    expect(addPair.kind).toBe("FnDecl");
    if (addPair.kind === "FnDecl") {
      expect(addPair.attrs[0]!.name.name).toBe("commutative");
      expect(addPair.params.every((p) => p.positional)).toBe(true);
      expect(addPair.fails?.isSetSyntax).toBe(true);
      expect(addPair.fails?.errors.map((e) => e.segments[0]!.name)).toEqual([
        "AuthError",
        "DbError",
      ]);
      expect(addPair.decreases).not.toBeNull();
    }

    const lookup = mod.decls[4]!;
    if (lookup.kind === "FnDecl") {
      expect(lookup.whereBounds).toHaveLength(1);
      expect(lookup.whereBounds[0]!.traits.map((t) => t.name)).toEqual(["Ord", "Eq"]);
      expect(lookup.fails?.errors).toHaveLength(0);
    }
  });

  test("parses postfix .await, ?, pipe |>, try/catch, or-patterns, { .. } rest, unreachable", () => {
    const chain = parseExpr("Payments.authorize(amount: total).await?.id");
    expect(chain.kind).toBe("FieldExpr");
    if (chain.kind === "FieldExpr") {
      expect(chain.field.name).toBe("id");
      expect(chain.target.kind).toBe("TryPropagateExpr");
      if (chain.target.kind === "TryPropagateExpr") {
        expect(chain.target.target.kind).toBe("AwaitExpr");
      }
    }

    const piped = parseExpr("items\n  |> Array.map(fn(x) => x + 1)\n  |> Array.len()");
    expect(piped.kind).toBe("PipeExpr");
    if (piped.kind === "PipeExpr") {
      expect(piped.left.kind).toBe("PipeExpr");
    }

    const matched = parseExpr(`match err {
      SameAccount | BalanceLimitExceeded { .. } => 0,
      AccountFrozen { id } => id,
      InsufficientFunds { available: a, .. } => a,
      Impossible => unreachable,
    }`);
    expect(matched.kind).toBe("MatchExpr");
    if (matched.kind === "MatchExpr") {
      expect(matched.arms[0]!.pattern.kind).toBe("OrPat");
      expect(matched.arms[3]!.body.kind).toBe("UnreachableExpr");
    }

    const tried = parseExpr(`try transfer(from: a, to: b, amount: x) catch {
      SameAccount => 0,
      AccountFrozen { .. } => 1,
    }`);
    expect(tried.kind).toBe("TryExpr");

    // Chained tuple indexing `pair.0.1` and `triple.0.1.2` with exact spans
    const nestedTupleIdx = parseExpr("pair.0.1");
    expect(nestedTupleIdx.kind).toBe("TupleIndexExpr");
    if (nestedTupleIdx.kind === "TupleIndexExpr") {
      expect(nestedTupleIdx.index).toBe(1);
      expect(nestedTupleIdx.indexSpan.start.col).toBe(8);
      expect(nestedTupleIdx.indexSpan.end.col).toBe(9);
      expect(nestedTupleIdx.target.kind).toBe("TupleIndexExpr");
      if (nestedTupleIdx.target.kind === "TupleIndexExpr") {
        expect(nestedTupleIdx.target.index).toBe(0);
        expect(nestedTupleIdx.target.indexSpan.start.col).toBe(6);
        expect(nestedTupleIdx.target.indexSpan.end.col).toBe(7);
      }
    }
    const tripleTupleIdx = parseExpr("triple.0.1.2");
    expect(tripleTupleIdx.kind).toBe("TupleIndexExpr");
    if (tripleTupleIdx.kind === "TupleIndexExpr") {
      expect(tripleTupleIdx.index).toBe(2);
    }

    // Ignored `_` parameter in lambdas and `Array.fold` invariants
    const ignoredLambda = parseExpr("fn(_, x) => x");
    expect(ignoredLambda.kind).toBe("LambdaExpr");
    if (ignoredLambda.kind === "LambdaExpr") {
      expect(ignoredLambda.params.map((p) => p.name.name)).toEqual(["_", "x"]);
    }
    const ignoredFoldInv = parseExpr(
      "Array.fold(items, init: 0, invariant (_, acc) => acc >= 0, step: fn(acc, _) => acc + 1)",
    );
    expect(ignoredFoldInv.kind).toBe("CallExpr");
    if (ignoredFoldInv.kind === "CallExpr") {
      const inv = ignoredFoldInv.args[2]!;
      expect(inv.kind).toBe("FoldInvariantArg");
      if (inv.kind === "FoldInvariantArg") {
        expect(inv.params.map((p) => p.name)).toEqual(["_", "acc"]);
      }
    }

    // FnType accepts `fails` and `uses` in either order
    const fnTypeMod = parseModule(
      wrapModule(`
pub let f1: fn(Int) -> Int fails Err uses { Clock } = h1
pub let f2: fn(Int) -> Int uses { Clock } fails Err = h2
`),
    );
    expect(fnTypeMod.decls).toHaveLength(2);
    const d2 = fnTypeMod.decls[1]!;
    if (d2.kind === "LetDecl" && d2.type?.kind === "FnType") {
      expect(d2.type.uses?.capabilities[0]!.segments[0]!.name).toBe("Clock");
      expect(d2.type.fails?.errors[0]!.segments[0]!.name).toBe("Err");
    }
  });

  test("parses Zig-style `\\\\` multiline strings verbatim and normalizes CRLF", () => {
    const src = wrapModule(
      'pub let sql: Text =\r\n  \\\\SELECT "id", balance\r\n  \\\\FROM accounts\\n\r\n  \\\\WHERE id = $1\r\n',
    );
    const mod = parseModule(src);
    const decl = mod.decls[0]!;
    expect(decl.kind).toBe("LetDecl");
    if (decl.kind === "LetDecl") {
      expect(decl.value.kind).toBe("MultilineStringLitExpr");
      if (decl.value.kind === "MultilineStringLitExpr") {
        expect(decl.value.value).toBe('SELECT "id", balance\nFROM accounts\\n\nWHERE id = $1');
        expect(decl.value.lines).toHaveLength(3);
      }
    }

    // Trailing comma sits on the line after `\\` string in a multiline list
    const listExpr = parseExpr("[\n  \\\\line one\n  \\\\line two\n  ,\n]");
    expect(listExpr.kind).toBe("ArrayExpr");
    if (listExpr.kind === "ArrayExpr") {
      expect(listExpr.elements).toHaveLength(1);
    }

    // Blank line terminates one `\\` literal so the next `\\` begins a separate literal
    const twoTokens = tokenize("\\\\first\n\n\\\\second");
    expect(twoTokens.filter((t) => t.kind === "MultilineStringLit")).toHaveLength(2);

    // Valid surrogate pair (emoji) in `\\` multiline string succeeds; unpaired surrogates rejected
    const emoji = parseExpr("\\\\hello \u{1F600} world");
    expect(emoji.kind).toBe("MultilineStringLitExpr");
    if (emoji.kind === "MultilineStringLitExpr") {
      expect(emoji.value).toBe("hello \u{1F600} world");
    }
    expectSyntaxError(() => parseExpr("\\\\hello\uD800world"), "InvalidEscape");
    expectSyntaxError(() => parseExpr("\\\\hello\uDC00world"), "InvalidEscape");
  });
});

// ============================================================================
// 7. Mandatory Trailing-Comma Lint (SPEC §2.2.2)
// ============================================================================

describe("Mandatory trailing commas (§2.2.2)", () => {
  test("rejects missing trailing comma in multiline delimited lists", () => {
    expectSyntaxError(() => parseExpr("[\n  1,\n  2\n]"), "MissingTrailingComma");
    expectSyntaxError(() => parseExpr("(\n  1,\n  2\n)"), "MissingTrailingComma");
    expectSyntaxError(() => parseExpr("foo(\n  a: 1,\n  b: 2\n)"), "MissingTrailingComma");
    expectSyntaxError(() => parseExpr("Foo {\n  a: 1,\n  b: 2\n}"), "MissingTrailingComma");
    expectSyntaxError(
      () => parseExpr("match n {\n  0 => 1,\n  _ => 2\n}"),
      "MissingTrailingComma",
    );
    expectSyntaxError(
      () => parseModule(wrapModule("pub struct S {\n  a: Int,\n  b: Int\n}")),
      "MissingTrailingComma",
    );
    expectSyntaxError(
      () => parseModule(wrapModule("pub fn f(\n  a: Int,\n  b: Int\n) -> Int = { a }")),
      "MissingTrailingComma",
    );
  });

  test("gives targeted hint when trailing comma is accidentally placed inside a `\\\\` line", () => {
    const err = expectSyntaxError(
      () => parseExpr("[\n  \\\\hello,\n]"),
      "MissingTrailingComma",
    );
    expect(err.hint).toContain("literal string content");
  });

  test("exempts pipe-prefixed ADT/error variants, single-line lists, and `{ .. }` rest patterns", () => {
    const src = wrapModule(`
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
`);
    const { lints } = parseModuleWithLints(src);
    expect(lints).toHaveLength(0);
  });

  test("parseModuleWithLints collects multiple trailing-comma lints without throwing", () => {
    const src = wrapModule(`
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
`);
    const { lints } = parseModuleWithLints(src);
    expect(lints).toHaveLength(2);
    expect(lints[0]!.code).toBe("MissingTrailingComma");
    expect(lints[1]!.code).toBe("MissingTrailingComma");
  });
});

// ============================================================================
// 8. Adversarial Rejections (SPEC §2.2 & Brief #6)
// ============================================================================

describe("Adversarial rejections", () => {
  test("rejects triple-quoted strings, multiline normal strings, and surrogate escapes", () => {
    expectSyntaxError(() => parseExpr('"""hello"""'), "TripleQuotedStringForbidden");
    expectSyntaxError(() => parseExpr('"line1\nline2"'), "UnterminatedString");
    expectSyntaxError(() => parseExpr('"\\u{D800}"'), "InvalidEscape");
    expectSyntaxError(() => parseExpr('"\\u{110000}"'), "InvalidEscape");
    // Empty string `""` MUST remain valid
    const empty = parseExpr('""');
    expect(empty.kind).toBe("StringLitExpr");
    if (empty.kind === "StringLitExpr") {
      expect(empty.value).toBe("");
    }
  });

  test("rejects wildcard imports, `as` module aliases, and barrel re-exports", () => {
    expectSyntaxError(
      () => parseModule("module A\nlevel L1\nimport Core.*\n"),
      "WildcardImportForbidden",
    );
    expectSyntaxError(
      () => parseModule("module A\nlevel L1\nimport Core.Text.(*)\n"),
      "WildcardImportForbidden",
    );
    expectSyntaxError(
      () => parseModule("module A\nlevel L1\nimport Core.Text (*)\n"),
      "WildcardImportForbidden",
    );
    expectSyntaxError(
      () => parseModule("module A\nlevel L1\nimport Core.Text as T\n"),
      "ImportAliasForbidden",
    );
    expectSyntaxError(
      () => parseModule("module A\nlevel L1\npub import Core.Text\n"),
      "BarrelReexportForbidden",
    );
    expectSyntaxError(
      () => parseModule("module A\nlevel L1\npub use Core.Text\n"),
      "BarrelReexportForbidden",
    );
  });

  test("parses wildcard `_` and variable patterns cleanly (resolved-type closed-ADT ban enforced in typecheck.ts)", () => {
    // Imported `open type` enum with constructor + `_` MUST parse cleanly (#25 item 7)
    const mod = parseModule(
      wrapModule(`
import Wire.Types
pub fn wire_code(s: Types.WireStatus) -> Int = {
  match s {
    Active => 1,
    _ => 0,
  }
}
`),
    );
    expect(mod.decls).toHaveLength(1);
  });

  test("hardening #25/#35: match continuations, key outside for, duplicate clauses, sibling blocks, open-delim trailing commas, proto idents, IntTypeArg precision, surrogate spans", () => {
    // 1. Continuations after `match f(x) { ... }` (`.id`, `?`, `+`, `-`, `|>`) and `key` outside `for`
    expect(parseExpr("{ match f(x) { A => 1, B => 2 }.id }").kind).toBe("BlockExpr");
    expect(parseExpr("{ match f(x) { A => 1, B => 2 }? }").kind).toBe("BlockExpr");
    expect(parseExpr("{ match f(x) { A => 1, B => 2 } + 1 }").kind).toBe("BlockExpr");
    expect(parseExpr("{ match f(x) { A => 1, B => 2 } - 1 }").kind).toBe("BlockExpr");
    expect(parseExpr("{ match f(x) { A => 1, B => 2 } |> g }").kind).toBe("BlockExpr");
    expect(parseExpr("{ match f(x) { A => 1, B => 2 } == Foo { a: 1 } }").kind).toBe("BlockExpr");
    expect(parseExpr("{ match f(x) { A => 1, B => 2 } |> fn(v) => { v + 1 } }").kind).toBe("BlockExpr");

    const forThenKey = parseExpr("{\n  for x in get_items() { work() }\n  key\n}");
    expect(forThenKey.kind).toBe("BlockExpr");
    if (forThenKey.kind === "BlockExpr") {
      expect(forThenKey.stmts).toHaveLength(1);
      expect(forThenKey.tail?.kind).toBe("VarExpr");
    }

    const ifThenKey = parseExpr("{\n  if ok() { fail E }\n  key\n}");
    expect(ifThenKey.kind).toBe("BlockExpr");
    if (ifThenKey.kind === "BlockExpr") {
      expect(ifThenKey.stmts).toHaveLength(1);
      expect(ifThenKey.tail?.kind).toBe("VarExpr");
    }

    // 2. Reject duplicate `fails`, `uses`, `decreases` signature clauses
    expectSyntaxError(
      () => parseModule(wrapModule("pub fn f() -> Int fails E1 fails E2 = { 1 }")),
      "DuplicateClause",
    );
    expectSyntaxError(
      () => parseModule(wrapModule("pub fn f() -> Int uses { A } uses { B } = { 1 }")),
      "DuplicateClause",
    );
    expectSyntaxError(
      () => parseModule(wrapModule("pub fn f(n: Int) -> Int decreases n decreases n = { n }")),
      "DuplicateClause",
    );
    expectSyntaxError(
      () => parseModule(wrapModule("pub let f: fn(Int) -> Int fails E1 fails E2 = h")),
      "DuplicateClause",
    );
    expectSyntaxError(
      () => parseModule(wrapModule("pub let f: fn(Int) -> Int uses { A } uses { B } = h")),
      "DuplicateClause",
    );
    expectSyntaxError(
      () => parseModule(wrapModule("foreign fn Js.go() -> Int uses { A } uses { B }")),
      "DuplicateClause",
    );

    // 3. Same-line sibling blocks after `if` and `for`
    const sibIf = parseExpr("{ if ok { fail E } { a: 1 } }");
    if (sibIf.kind === "BlockExpr") {
      expect(sibIf.stmts).toHaveLength(1);
      expect(sibIf.tail?.kind).toBe("RecordLitExpr");
    }
    const sibIfCall = parseExpr("{ if ok() { fail E } { a: 1 } }");
    if (sibIfCall.kind === "BlockExpr") {
      expect(sibIfCall.stmts).toHaveLength(1);
      expect(sibIfCall.tail?.kind).toBe("RecordLitExpr");
    }
    const sibFor = parseExpr("{ for x in xs {} { 2 } }");
    if (sibFor.kind === "BlockExpr") {
      expect(sibFor.stmts).toHaveLength(1);
      expect(sibFor.tail?.kind).toBe("BlockExpr");
    }

    // 4. Opening-delimiter line breaks require trailing commas (`[\n1]`, `f(\n a: 1)`, `Foo {\n a: 1 }`)
    expectSyntaxError(() => parseExpr("[\n1]"), "MissingTrailingComma");
    expectSyntaxError(() => parseExpr("f(\n  a: 1)"), "MissingTrailingComma");
    expectSyntaxError(() => parseExpr("Foo {\n  a: 1 }"), "MissingTrailingComma");
    // Meanwhile `Ok(StockRow {\n  a: 1,\n})` and `Ok((\n  a,\n  b,\n))` stay valid!
    expect(parseExpr("Ok(StockRow {\n  a: 1,\n})").kind).toBe("CallExpr");
    expect(parseExpr("Ok((\n  a,\n  b,\n))").kind).toBe("CallExpr");

    // 5. JS Object.prototype property names lex cleanly as ordinary `Ident`
    const protoToks = tokenize("constructor x.toString __proto__ valueOf hasOwnProperty");
    const identTexts = protoToks.filter((t) => t.kind === "Ident").map((t) => t.text);
    expect(identTexts).toEqual([
      "constructor",
      "x",
      "toString",
      "__proto__",
      "valueOf",
      "hasOwnProperty",
    ]);
    const protoExpr = parseExpr("constructor(x.toString, __proto__)");
    expect(protoExpr.kind).toBe("CallExpr");

    // 6. Exact integer type arg digits without float64 rounding (`9_007_199_254_740_993`)
    const bigScaleMod = parseModule(
      wrapModule("pub let x: DecimalBig(9_007_199_254_740_993) = v"),
    );
    const decl = bigScaleMod.decls[0]!;
    expect(decl.kind).toBe("LetDecl");
    if (decl.kind === "LetDecl" && decl.type?.kind === "NamedType") {
      const arg0 = decl.type.args[0]!;
      expect(arg0.kind).toBe("IntTypeArg");
      if (arg0.kind === "IntTypeArg") {
        expect(arg0.digits).toBe("9007199254740993");
        expect(arg0.bigintValue).toBe(9_007_199_254_740_993n);
        expect(Number.isSafeInteger(arg0.value)).toBe(false);
      }
    }

    // 7. Raw lone UTF-16 surrogates in quoted strings report non-empty [start, end) span
    const highErr = expectSyntaxError(() => tokenize('"\uD800"'), "InvalidEscape");
    expect(highErr.span.start.offset).toBe(1);
    expect(highErr.span.end.offset).toBe(2);
    expect(highErr.span.start.col).toBe(2);
    expect(highErr.span.end.col).toBe(3);

    const lowErr = expectSyntaxError(() => tokenize('"\uDC00"'), "InvalidEscape");
    expect(lowErr.span.start.offset).toBe(1);
    expect(lowErr.span.end.offset).toBe(2);
  });

  test("rejects malformed rest patterns, struct updates, angle-bracket generics, and bad numbers", () => {
    expectSyntaxError(() => parseExpr("match x { A { .., id } => id }"), "RestPatternNotLast");
    expectSyntaxError(() => parseExpr("match x { A { id, .., } => id }"), "RestPatternTrailingComma");
    expectSyntaxError(() => parseExpr("Account { balance: 0.00d, ..from }"), "InvalidStructUpdate");
    expectSyntaxError(() => parseExpr("Account { ..a, ..b }"), "DuplicateRestSpread");
    expectSyntaxError(
      () => parseModule(wrapModule("pub type Box<T> = | Box(T)")),
      "AngleBracketGenericsForbidden",
    );
    expectSyntaxError(() => parseExpr("a < b < c"), "ChainedComparisonForbidden");
    expectSyntaxError(() => parseExpr("5d"), "InvalidNumberLiteral");
    expectSyntaxError(() => parseExpr("1__0"), "InvalidNumberLiteral");
    expectSyntaxError(() => parseExpr("10_"), "InvalidNumberLiteral");
    expectSyntaxError(
      () => parseModule(wrapModule("pub domain D = Int in 0..10")),
      "InvalidDomainRange",
    );
  });
});
