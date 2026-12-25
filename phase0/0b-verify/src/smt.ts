/**
 * Taut Phase 0B — Typed SMT-LIB2 Builder & Deterministic Serializer.
 * Reference specification: SPEC.md (v3.3, Frozen Phase-0 Baseline) §4.3.
 *
 * Targets the decidable v1 SMT fragment: QF_LIA + QF_DT + QF_UF + QF_AX
 * (zero global quantified axioms; exact scaled integer coefficients for MathInt/MathDecimal(s);
 * canonical declaration order; deterministic random-seed=0 and rlimit).
 */

// ============================================================================
// SMT-LIB2 Sorts & Declarations
// ============================================================================

export type SmtSort =
  | { readonly kind: "Int" }
  | { readonly kind: "Bool" }
  | { readonly kind: "BitVec"; readonly width: number }
  | { readonly kind: "Sort"; readonly name: string }
  | { readonly kind: "Array"; readonly index: SmtSort; readonly element: SmtSort };

export const SMT_INT: SmtSort = { kind: "Int" };
export const SMT_BOOL: SmtSort = { kind: "Bool" };
export const SMT_BV32: SmtSort = { kind: "BitVec", width: 32 };
export const SMT_TEXT: SmtSort = { kind: "Sort", name: "Taut_Text" };
export const SMT_UNIT: SmtSort = { kind: "Sort", name: "Taut_Unit" };

export function smtSort(name: string): SmtSort {
  return { kind: "Sort", name };
}

export function smtArraySort(index: SmtSort, element: SmtSort): SmtSort {
  return { kind: "Array", index, element };
}

export interface SmtDatatypeField {
  readonly name: string;
  readonly sort: SmtSort;
}

export interface SmtDatatypeCtor {
  readonly name: string;
  readonly fields: readonly SmtDatatypeField[];
}

export interface SmtDatatypeDecl {
  readonly kind: "Datatype";
  readonly name: string;
  readonly ctors: readonly SmtDatatypeCtor[];
}

export interface SmtSortDecl {
  readonly kind: "DeclareSort";
  readonly name: string;
  readonly arity: number;
}

export interface SmtConstDecl {
  readonly kind: "DeclareConst";
  readonly name: string;
  readonly sort: SmtSort;
}

export interface SmtFunDecl {
  readonly kind: "DeclareFun";
  readonly name: string;
  readonly paramSorts: readonly SmtSort[];
  readonly returnSort: SmtSort;
}

export interface SmtDefineFunDecl {
  readonly kind: "DefineFun";
  readonly name: string;
  readonly params: readonly { readonly name: string; readonly sort: SmtSort }[];
  readonly returnSort: SmtSort;
  readonly body: SmtExpr;
}

export type SmtDecl = SmtSortDecl | SmtDatatypeDecl | SmtConstDecl | SmtFunDecl | SmtDefineFunDecl;

// ============================================================================
// SMT-LIB2 Expressions
// ============================================================================

export type SmtExpr =
  | { readonly kind: "Int"; readonly value: bigint }
  | { readonly kind: "BitVec"; readonly value: bigint; readonly width: number }
  | { readonly kind: "Bool"; readonly value: boolean }
  | { readonly kind: "Sym"; readonly name: string }
  | { readonly kind: "App"; readonly op: string; readonly args: readonly SmtExpr[] }
  | { readonly kind: "IsCtor"; readonly ctor: string; readonly arg: SmtExpr }
  | { readonly kind: "Let"; readonly bindings: readonly [string, SmtExpr][]; readonly body: SmtExpr }
  | {
      readonly kind: "Forall";
      readonly vars: readonly { readonly name: string; readonly sort: SmtSort }[];
      readonly body: SmtExpr;
    };

export const SMT_TRUE: SmtExpr = { kind: "Bool", value: true };
export const SMT_FALSE: SmtExpr = { kind: "Bool", value: false };

export function smtInt(value: bigint | number): SmtExpr {
  return { kind: "Int", value: typeof value === "bigint" ? value : BigInt(value) };
}

/** Canonical unsigned bit-vector literal (`(_ bv<u32> 32)`) from any signed/unsigned integer. */
export function smtBv32(value: bigint | number): SmtExpr {
  const big = typeof value === "bigint" ? value : BigInt(value);
  return { kind: "BitVec", value: BigInt.asUintN(32, big), width: 32 };
}

export function smtBvAdd(a: SmtExpr, b: SmtExpr): SmtExpr {
  return smtApp("bvadd", a, b);
}

export function smtBvSub(a: SmtExpr, b: SmtExpr): SmtExpr {
  return smtApp("bvsub", a, b);
}

export function smtBvMul(a: SmtExpr, b: SmtExpr): SmtExpr {
  return smtApp("bvmul", a, b);
}

export function smtBvNeg(a: SmtExpr): SmtExpr {
  return smtApp("bvneg", a);
}

export function smtBvSdiv(a: SmtExpr, b: SmtExpr): SmtExpr {
  return smtApp("bvsdiv", a, b);
}

export function smtBvSrem(a: SmtExpr, b: SmtExpr): SmtExpr {
  return smtApp("bvsrem", a, b);
}

export function smtBvAnd(a: SmtExpr, b: SmtExpr): SmtExpr {
  return smtApp("bvand", a, b);
}

export function smtBvOr(a: SmtExpr, b: SmtExpr): SmtExpr {
  return smtApp("bvor", a, b);
}

export function smtBvXor(a: SmtExpr, b: SmtExpr): SmtExpr {
  return smtApp("bvxor", a, b);
}

export function smtBvNot(a: SmtExpr): SmtExpr {
  return smtApp("bvnot", a);
}

export function smtBvShl(a: SmtExpr, b: SmtExpr): SmtExpr {
  return smtApp("bvshl", a, smtBvAnd(b, smtBv32(31n)));
}

export function smtBvAshr(a: SmtExpr, b: SmtExpr): SmtExpr {
  return smtApp("bvashr", a, smtBvAnd(b, smtBv32(31n)));
}

export function smtBvLshr(a: SmtExpr, b: SmtExpr): SmtExpr {
  return smtApp("bvlshr", a, smtBvAnd(b, smtBv32(31n)));
}

export function smtBvSlt(a: SmtExpr, b: SmtExpr): SmtExpr {
  return smtApp("bvslt", a, b);
}

export function smtBvSle(a: SmtExpr, b: SmtExpr): SmtExpr {
  return smtApp("bvsle", a, b);
}

export function smtBvSgt(a: SmtExpr, b: SmtExpr): SmtExpr {
  return smtApp("bvsgt", a, b);
}

export function smtBvSge(a: SmtExpr, b: SmtExpr): SmtExpr {
  return smtApp("bvsge", a, b);
}

export function smtBool(value: boolean): SmtExpr {
  return value ? SMT_TRUE : SMT_FALSE;
}

export function smtSym(name: string): SmtExpr {
  return { kind: "Sym", name };
}

export function smtApp(op: string, ...args: SmtExpr[]): SmtExpr {
  return { kind: "App", op, args };
}

export function smtIsCtor(ctor: string, arg: SmtExpr): SmtExpr {
  return { kind: "IsCtor", ctor, arg };
}

export function smtLet(bindings: readonly [string, SmtExpr][], body: SmtExpr): SmtExpr {
  if (bindings.length === 0) return body;
  return { kind: "Let", bindings, body };
}

export function smtForall(
  vars: readonly { readonly name: string; readonly sort: SmtSort }[],
  body: SmtExpr,
): SmtExpr {
  if (vars.length === 0) return body;
  return { kind: "Forall", vars, body };
}

export function smtNot(x: SmtExpr): SmtExpr {
  if (x.kind === "Bool") return x.value ? SMT_FALSE : SMT_TRUE;
  if (x.kind === "App" && x.op === "not" && x.args.length === 1) return x.args[0]!;
  return { kind: "App", op: "not", args: [x] };
}

export function smtAnd(exprs: readonly SmtExpr[]): SmtExpr {
  const flat: SmtExpr[] = [];
  for (let i = 0; i < exprs.length; i++) {
    const e = exprs[i]!;
    if (e.kind === "Bool") {
      if (!e.value) return SMT_FALSE;
      continue;
    }
    if (e.kind === "App" && e.op === "and") {
      for (let j = 0; j < e.args.length; j++) flat.push(e.args[j]!);
    } else {
      flat.push(e);
    }
  }
  if (flat.length === 0) return SMT_TRUE;
  if (flat.length === 1) return flat[0]!;
  return { kind: "App", op: "and", args: flat };
}

export function smtOr(exprs: readonly SmtExpr[]): SmtExpr {
  const flat: SmtExpr[] = [];
  for (let i = 0; i < exprs.length; i++) {
    const e = exprs[i]!;
    if (e.kind === "Bool") {
      if (e.value) return SMT_TRUE;
      continue;
    }
    if (e.kind === "App" && e.op === "or") {
      for (let j = 0; j < e.args.length; j++) flat.push(e.args[j]!);
    } else {
      flat.push(e);
    }
  }
  if (flat.length === 0) return SMT_FALSE;
  if (flat.length === 1) return flat[0]!;
  return { kind: "App", op: "or", args: flat };
}

export function smtImplies(lhs: SmtExpr, rhs: SmtExpr): SmtExpr {
  if (lhs.kind === "Bool") return lhs.value ? rhs : SMT_TRUE;
  if (rhs.kind === "Bool" && rhs.value) return SMT_TRUE;
  return { kind: "App", op: "=>", args: [lhs, rhs] };
}

export function smtEq(a: SmtExpr, b: SmtExpr): SmtExpr {
  return { kind: "App", op: "=", args: [a, b] };
}

export function smtDistinct(args: readonly SmtExpr[]): SmtExpr {
  if (args.length <= 1) return SMT_TRUE;
  return { kind: "App", op: "distinct", args };
}

export function smtIte(cond: SmtExpr, thenExpr: SmtExpr, elseExpr: SmtExpr): SmtExpr {
  if (cond.kind === "Bool") return cond.value ? thenExpr : elseExpr;
  return { kind: "App", op: "ite", args: [cond, thenExpr, elseExpr] };
}

export function smtAdd(a: SmtExpr, b: SmtExpr): SmtExpr {
  return { kind: "App", op: "+", args: [a, b] };
}

export function smtSub(a: SmtExpr, b: SmtExpr): SmtExpr {
  return { kind: "App", op: "-", args: [a, b] };
}

export function smtNeg(a: SmtExpr): SmtExpr {
  if (a.kind === "Int") return { kind: "Int", value: -a.value };
  return { kind: "App", op: "-", args: [a] };
}

export function smtMul(a: SmtExpr, b: SmtExpr): SmtExpr {
  return { kind: "App", op: "*", args: [a, b] };
}

export function smtLt(a: SmtExpr, b: SmtExpr): SmtExpr {
  return { kind: "App", op: "<", args: [a, b] };
}

export function smtLe(a: SmtExpr, b: SmtExpr): SmtExpr {
  return { kind: "App", op: "<=", args: [a, b] };
}

export function smtGt(a: SmtExpr, b: SmtExpr): SmtExpr {
  return { kind: "App", op: ">", args: [a, b] };
}

export function smtGe(a: SmtExpr, b: SmtExpr): SmtExpr {
  return { kind: "App", op: ">=", args: [a, b] };
}

export function smtInRange(x: SmtExpr, min: bigint, max: bigint): SmtExpr {
  return smtAnd([smtGe(x, smtInt(min)), smtLe(x, smtInt(max))]);
}

/**
 * Exact truncating integer division toward zero (`a / b`, `b != 0`) encoded over
 * SMT-LIB2 Euclidean `div` and `mod` (SPEC §3.2).
 *
 * For `b > 0`:
 *   if `a >= 0 || (mod a b) == 0` then `(div a b)` else `(+ (div a b) 1)`
 * For `b < 0`:
 *   `-truncDiv(a, -b)`
 */
export function smtTruncDiv(a: SmtExpr, b: SmtExpr, letPrefix = "__td"): SmtExpr {
  // Fast constant-divisor path (pure QF_LIA!)
  if (b.kind === "Int" && b.value !== 0n) {
    const absB = b.value < 0n ? -b.value : b.value;
    const dExpr = smtInt(absB);
    const aSym = `${letPrefix}_a`;
    const qSym = `${letPrefix}_q`;
    const rSym = `${letPrefix}_r`;
    const posDiv = smtLet(
      [[aSym, a]],
      smtLet(
        [
          [qSym, smtApp("div", smtSym(aSym), dExpr)],
          [rSym, smtApp("mod", smtSym(aSym), dExpr)],
        ],
        smtIte(
          smtOr([smtGe(smtSym(aSym), smtInt(0n)), smtEq(smtSym(rSym), smtInt(0n))]),
          smtSym(qSym),
          smtAdd(smtSym(qSym), smtInt(1n)),
        ),
      ),
    );
    return b.value > 0n ? posDiv : smtNeg(posDiv);
  }

  const aSym = `${letPrefix}_a`;
  const bSym = `${letPrefix}_b`;
  const absBSym = `${letPrefix}_ab`;
  const qSym = `${letPrefix}_q`;
  const rSym = `${letPrefix}_r`;
  const posQSym = `${letPrefix}_pq`;
  return smtLet(
    [
      [aSym, a],
      [bSym, b],
    ],
    smtLet(
      [[absBSym, smtIte(smtGe(smtSym(bSym), smtInt(0n)), smtSym(bSym), smtNeg(smtSym(bSym)))]],
      smtLet(
        [
          [qSym, smtApp("div", smtSym(aSym), smtSym(absBSym))],
          [rSym, smtApp("mod", smtSym(aSym), smtSym(absBSym))],
        ],
        smtLet(
          [
            [
              posQSym,
              smtIte(
                smtOr([smtGe(smtSym(aSym), smtInt(0n)), smtEq(smtSym(rSym), smtInt(0n))]),
                smtSym(qSym),
                smtAdd(smtSym(qSym), smtInt(1n)),
              ),
            ],
          ],
          smtIte(smtGe(smtSym(bSym), smtInt(0n)), smtSym(posQSym), smtNeg(smtSym(posQSym))),
        ),
      ),
    ),
  );
}

/**
 * Exact truncating integer remainder (`a % b`).
 * Fast path for constant non-zero divisor `b` (`d = |b|`) stays in pure `QF_LIA` (M3):
 *   `let a, r = (mod a d) in (ite (or (>= a 0) (= r 0)) r (- r d))`.
 */
export function smtTruncRem(a: SmtExpr, b: SmtExpr, letPrefix = "__tr"): SmtExpr {
  const aSym = `${letPrefix}_a`;
  if (b.kind === "Int" && b.value !== 0n) {
    const absB = b.value < 0n ? -b.value : b.value;
    const rSym = `${letPrefix}_r`;
    const dExpr = smtInt(absB);
    return smtLet(
      [[aSym, a]],
      smtLet(
        [[rSym, smtApp("mod", smtSym(aSym), dExpr)]],
        smtIte(
          smtOr([smtGe(smtSym(aSym), smtInt(0n)), smtEq(smtSym(rSym), smtInt(0n))]),
          smtSym(rSym),
          smtSub(smtSym(rSym), dExpr),
        ),
      ),
    );
  }
  const bSym = `${letPrefix}_b`;
  return smtLet(
    [
      [aSym, a],
      [bSym, b],
    ],
    smtSub(
      smtSym(aSym),
      smtMul(smtSym(bSym), smtTruncDiv(smtSym(aSym), smtSym(bSym), `${letPrefix}_d`)),
    ),
  );
}

/** SMT-LIB2 Euclidean division & remainder (natively `div` and `mod`). */
export function smtEuclidDiv(a: SmtExpr, b: SmtExpr): SmtExpr {
  return smtApp("div", a, b);
}

export function smtEuclidRem(a: SmtExpr, b: SmtExpr): SmtExpr {
  return smtApp("mod", a, b);
}

export type SmtRoundingMode = "HalfEven" | "Floor" | "Ceil" | "Trunc";

/** Exact `10^k` for non-negative integer exponent `k`. */
export function smtPow10(k: number): bigint {
  let acc = 1n;
  for (let i = 0; i < k; i++) acc *= 10n;
  return acc;
}

function smtApplyRoundOnPosDenom(
  nSym: string,
  dExpr: SmtExpr,
  qSym: string,
  rSym: string,
  mode: SmtRoundingMode,
): SmtExpr {
  const n = smtSym(nSym);
  const q = smtSym(qSym);
  const r = smtSym(rSym);
  switch (mode) {
    case "Floor":
      return q;
    case "Ceil":
      return smtIte(smtEq(r, smtInt(0n)), q, smtAdd(q, smtInt(1n)));
    case "Trunc":
      return smtIte(smtOr([smtGe(n, smtInt(0n)), smtEq(r, smtInt(0n))]), q, smtAdd(q, smtInt(1n)));
    case "HalfEven": {
      const twoR = smtMul(smtInt(2n), r);
      const qPlus1 = smtAdd(q, smtInt(1n));
      const isEven = smtEq(smtApp("mod", q, smtInt(2n)), smtInt(0n));
      return smtIte(
        smtLt(twoR, dExpr),
        q,
        smtIte(smtGt(twoR, dExpr), qPlus1, smtIte(isEven, q, qPlus1)),
      );
    }
  }
}

/**
 * Exact rounded integer division `round(num / denom)` for a compile-time constant non-zero `denom`.
 * Stays in 100% pure `QF_LIA`!
 */
export function smtDivRoundConst(
  num: SmtExpr,
  denom: bigint,
  mode: SmtRoundingMode,
  letPrefix = "__drc",
): SmtExpr {
  if (denom === 0n) {
    throw new Error("smtDivRoundConst: divisor must be non-zero");
  }
  const absD = denom < 0n ? -denom : denom;
  const adjNum = denom < 0n ? smtNeg(num) : num;
  if (absD === 1n) return adjNum;

  const nSym = `${letPrefix}_n`;
  const qSym = `${letPrefix}_q`;
  const rSym = `${letPrefix}_r`;
  const dExpr = smtInt(absD);
  return smtLet(
    [[nSym, adjNum]],
    smtLet(
      [
        [qSym, smtApp("div", smtSym(nSym), dExpr)],
        [rSym, smtApp("mod", smtSym(nSym), dExpr)],
      ],
      smtApplyRoundOnPosDenom(nSym, dExpr, qSym, rSym, mode),
    ),
  );
}

/**
 * Exact rounded integer division `round(num / denom)` for a symbolic non-zero `denom`.
 * Normalizes `d = |denom| > 0` and flips `n` when `denom < 0` so Euclidean `(div, mod)` satisfies `0 <= r < d`.
 */
export function smtDivRoundVar(
  num: SmtExpr,
  denom: SmtExpr,
  mode: SmtRoundingMode,
  letPrefix = "__drv",
): SmtExpr {
  if (denom.kind === "Int" && denom.value !== 0n) {
    return smtDivRoundConst(num, denom.value, mode, letPrefix);
  }
  const aSym = `${letPrefix}_a`;
  const bSym = `${letPrefix}_b`;
  const nSym = `${letPrefix}_n`;
  const dSym = `${letPrefix}_d`;
  const qSym = `${letPrefix}_q`;
  const rSym = `${letPrefix}_r`;
  const dExpr = smtSym(dSym);
  return smtLet(
    [
      [aSym, num],
      [bSym, denom],
    ],
    smtLet(
      [
        [nSym, smtIte(smtGe(smtSym(bSym), smtInt(0n)), smtSym(aSym), smtNeg(smtSym(aSym)))],
        [dSym, smtIte(smtGe(smtSym(bSym), smtInt(0n)), smtSym(bSym), smtNeg(smtSym(bSym)))],
      ],
      smtLet(
        [
          [qSym, smtApp("div", smtSym(nSym), dExpr)],
          [rSym, smtApp("mod", smtSym(nSym), dExpr)],
        ],
        smtApplyRoundOnPosDenom(nSym, dExpr, qSym, rSym, mode),
      ),
    ),
  );
}

export function smtSelect(arr: SmtExpr, idx: SmtExpr): SmtExpr {
  return smtApp("select", arr, idx);
}

export function smtStore(arr: SmtExpr, idx: SmtExpr, val: SmtExpr): SmtExpr {
  return smtApp("store", arr, idx, val);
}

// ============================================================================
// Deterministic SMT-LIB2 Serializer
// ============================================================================

/** Sanitizes a Taut identifier/module path into a safe, deterministic SMT-LIB2 symbol. */
export function smtSafeId(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_]/g, "_");
}

export function serializeSort(sort: SmtSort): string {
  switch (sort.kind) {
    case "Int":
      return "Int";
    case "Bool":
      return "Bool";
    case "BitVec":
      return `(_ BitVec ${sort.width})`;
    case "Sort":
      return sort.name;
    case "Array":
      return `(Array ${serializeSort(sort.index)} ${serializeSort(sort.element)})`;
  }
}

export function serializeExpr(expr: SmtExpr): string {
  const out: string[] = [];
  writeExpr(expr, out);
  return out.join("");
}

function writeExpr(expr: SmtExpr, out: string[]): void {
  switch (expr.kind) {
    case "Int":
      if (expr.value < 0n) {
        out.push("(- ", (-expr.value).toString(), ")");
      } else {
        out.push(expr.value.toString());
      }
      return;
    case "BitVec":
      out.push("(_ bv", expr.value.toString(), " ", expr.width.toString(), ")");
      return;
    case "Bool":
      out.push(expr.value ? "true" : "false");
      return;
    case "Sym":
      out.push(expr.name);
      return;
    case "IsCtor":
      out.push("((_ is ", expr.ctor, ") ");
      writeExpr(expr.arg, out);
      out.push(")");
      return;
    case "App":
      if (expr.args.length === 0) {
        out.push(expr.op);
        return;
      }
      out.push("(", expr.op);
      for (let i = 0; i < expr.args.length; i++) {
        out.push(" ");
        writeExpr(expr.args[i]!, out);
      }
      out.push(")");
      return;
    case "Let":
      out.push("(let (");
      for (let i = 0; i < expr.bindings.length; i++) {
        if (i > 0) out.push(" ");
        const [name, rhs] = expr.bindings[i]!;
        out.push("(", name, " ");
        writeExpr(rhs, out);
        out.push(")");
      }
      out.push(") ");
      writeExpr(expr.body, out);
      out.push(")");
      return;
    case "Forall":
      out.push("(forall (");
      for (let i = 0; i < expr.vars.length; i++) {
        if (i > 0) out.push(" ");
        const v = expr.vars[i]!;
        out.push("(", v.name, " ", serializeSort(v.sort), ")");
      }
      out.push(") ");
      writeExpr(expr.body, out);
      out.push(")");
      return;
  }
}

export function serializeDecl(decl: SmtDecl): string {
  switch (decl.kind) {
    case "DeclareSort":
      return `(declare-sort ${decl.name} ${decl.arity})`;
    case "DeclareConst":
      return `(declare-const ${decl.name} ${serializeSort(decl.sort)})`;
    case "DeclareFun": {
      const params = decl.paramSorts.map(serializeSort).join(" ");
      return `(declare-fun ${decl.name} (${params}) ${serializeSort(decl.returnSort)})`;
    }
    case "DefineFun": {
      const params = decl.params.map((p) => `(${p.name} ${serializeSort(p.sort)})`).join(" ");
      return `(define-fun ${decl.name} (${params}) ${serializeSort(decl.returnSort)} ${serializeExpr(decl.body)})`;
    }
    case "Datatype": {
      const ctorsStr = decl.ctors
        .map((c) => {
          if (c.fields.length === 0) return `(${c.name})`;
          const fieldsStr = c.fields
            .map((f) => `(${f.name} ${serializeSort(f.sort)})`)
            .join(" ");
          return `(${c.name} ${fieldsStr})`;
        })
        .join(" ");
      return `(declare-datatypes ((${decl.name} 0)) ((${ctorsStr})))`;
    }
  }
}

export interface SmtScriptOptions {
  readonly logic?: string | undefined;
  readonly rlimit?: number | undefined;
  readonly randomSeed?: number | undefined;
  /** When true, omits `:random-seed` and `:rlimit` (already set by `Z3Session` right after `(reset)`). */
  readonly omitOptions?: boolean | undefined;
}

/**
 * Serializes a complete, self-contained SMT-LIB2 VC query (without `(reset)`/`(check-sat)`
 * header/footer so `Z3Session` can wrap each query with fresh `(reset)` cleanly, or emit
 * standalone scripts).
 */
export function serializeScriptBody(
  decls: readonly SmtDecl[],
  assertions: readonly SmtExpr[],
  opts: SmtScriptOptions = {},
): string {
  const lines: string[] = [];
  if (opts.logic !== undefined) {
    lines.push(`(set-logic ${opts.logic})`);
  }
  if (!opts.omitOptions) {
    lines.push(`(set-option :random-seed ${opts.randomSeed ?? 0})`);
    if (opts.rlimit !== undefined) {
      lines.push(`(set-option :rlimit ${opts.rlimit})`);
    }
  }
  for (let i = 0; i < decls.length; i++) {
    lines.push(serializeDecl(decls[i]!));
  }
  for (let i = 0; i < assertions.length; i++) {
    lines.push(`(assert ${serializeExpr(assertions[i]!)})`);
  }
  return lines.join("\n");
}

/**
 * Appends extra declarations and assertions onto a pre-serialized SMT-LIB2 prefix
 * so shared `decls` + `baseAssumptions` are serialized ONCE per function (Perf P1).
 */
export function appendToSerializedPrefix(
  prefix: string,
  extraDecls: readonly SmtDecl[],
  extraAssertions: readonly SmtExpr[],
): string {
  if (extraDecls.length === 0 && extraAssertions.length === 0) return prefix;
  const parts: string[] = prefix.length > 0 ? [prefix] : [];
  for (let i = 0; i < extraDecls.length; i++) {
    parts.push(serializeDecl(extraDecls[i]!));
  }
  for (let i = 0; i < extraAssertions.length; i++) {
    parts.push(`(assert ${serializeExpr(extraAssertions[i]!)})`);
  }
  return parts.join("\n");
}
