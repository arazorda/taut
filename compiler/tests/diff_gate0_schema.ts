/**
 * Taut Gate 0 Wave B Track 2 — `<Type>.schema` Internal Codec Parity (6B-FU1) &
 * Lexeme-Preserving Wire Decoder Hardening (P0-7a) Suite (`diff_gate0_schema.ts`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_gate0_schema.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gate0_schema.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const engine = isBun ? "bun" : "node";

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    }
  }
  if (!bin && process.env.TAUTC_BIN) {
    bin = resolve(process.env.TAUTC_BIN);
  }
  if (!bin) {
    const candidate = resolve(__dirname, "../tautc");
    if (existsSync(candidate)) bin = candidate;
  }
  if (!bin || !existsSync(bin)) {
    throw new Error("Missing --bin <path-to-tautc> (binary not found)");
  }
  return bin;
}

function runCmd(cmd: string, args: string[], cwd?: string) {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    cwd,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

function preparePinnedStdDir(tmpRoot: string): string {
  const manifestPath = join(STD_DIR, "manifest.json");
  const pinned = join(tmpRoot, "std_pinned");
  mkdirSync(pinned, { recursive: true });
  cpSync(manifestPath, join(pinned, "manifest.json"));
  const mf = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    files: Array<{ path: string }>;
  };
  for (const entry of mf.files) {
    const src = join(STD_DIR, entry.path);
    const dst = join(pinned, entry.path);
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(src, dst);
  }
  return pinned;
}

async function main(): Promise<void> {
  const bin = parseBin();
  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  let checks = 0;
  const check = (cond: unknown, label: string): void => {
    checks++;
    if (!cond) {
      throw new Error(`ASSERT FAIL [${engine} #${checks}]: ${label}`);
    }
  };

  try {
    const pinnedStd = preparePinnedStdDir(mkTmp("taut_g0_std_"));

    // =========================================================================
    // §1–§3 & §5. 6B-FU1 ADT / Core.Option Internal Codec + Invariants + P0-7a
    // =========================================================================
    {
      const proj = mkTmp("taut_g0_codec_");
      const out = join(proj, "dist");

      writeProjFile(
        proj,
        "src/App/CodecDemo.tt",
        `module App.CodecDemo
level L1
realm shared

import Core.Option
import Core.Text

pub domain Usd = Decimal53(2) in -100_000.00d..=100_000.00d

pub type Status =
  | Draft
  | Active
  | Archived

pub type PaymentMethod =
  | Cash
  | Card { last4: Text, brand: Text, tag: Text }
  | Split(Int, Int)
  | Voucher(Text)

pub type Expr =
  | Lit(Int)
  | Add(Expr, Expr)

pub struct OrderRecord {
  id: Int,
  status: Status,
  method: PaymentMethod,
  receipt: Core.Option.Option(Text),
  nested_opt: Core.Option.Option(Core.Option.Option(Int)),
  opt_unit: Core.Option.Option(Unit),
}
  invariant match self.status {
    Active => match self.receipt {
      Core.Option.Option.Some(r) => !Text.is_empty(r),
      Core.Option.Option.None => false,
    },
    Draft => match self.receipt {
      Core.Option.Option.None => true,
      Core.Option.Option.Some(_) => false,
    },
    Archived => true,
  }
  invariant match self.method {
    Cash => self.id >= 0,
    Card { last4, .. } => Text.utf16_len(last4) == 4,
    Split(a, b) => a > 0 && b > 0 && a + b == self.id,
    Voucher(code) => !Text.is_empty(code),
  }

pub struct CtorNamed {
  constructor: Int,
  label: Text,
}

pub struct Tiny {
  n: Int,
}

-- Direct internal match / equality functions to verify schema-decoded values
-- match internal Taut runtime representations 1-to-1!
pub fn status_label(s: Status) -> Text = match s {
  Draft => "draft",
  Active => "active",
  Archived => "archived",
}

pub fn method_summary(m: PaymentMethod) -> Text = match m {
  Cash => "cash",
  Card { last4, brand, tag } => brand ++ ":" ++ last4 ++ ":" ++ tag,
  Split(a, b) => if a + b > 0 { "split-pos" } else { "split-zero" },
  Voucher(code) => "voucher:" ++ code,
}

pub fn eval_expr(e: Expr) -> Int = match e {
  Lit(n) => n,
  Add(l, r) => eval_expr(e: l) + eval_expr(e: r),
}

pub fn describe_order(o: OrderRecord) -> Text = {
  let def_none: Text = "none"
  let r = Core.Option.with_default(o.receipt, default: def_none)
  let n = match o.nested_opt {
    Core.Option.Option.None => "N",
    Core.Option.Option.Some(Core.Option.Option.None) => "SN",
    Core.Option.Option.Some(Core.Option.Option.Some(v)) => if v == 7 { "SS7" } else { "SS" },
  }
  let u = match o.opt_unit {
    Core.Option.Option.None => "U0",
    Core.Option.Option.Some(_) => "U1",
  }
  status_label(s: o.status) ++ "|" ++ method_summary(m: o.method) ++ "|" ++ r ++ "|" ++ n ++ "|" ++ u
}

pub fn make_active_order() -> OrderRecord = OrderRecord {
  id: 100,
  status: Status.Active,
  method: PaymentMethod.Split(40, 60),
  receipt: Core.Option.Option.Some("RCPT-1"),
  nested_opt: Core.Option.Option.Some(Core.Option.Option.Some(7)),
  opt_unit: Core.Option.Option.Some(()),
}

pub fn make_card_order() -> OrderRecord = OrderRecord {
  id: 5,
  status: Status.Draft,
  method: PaymentMethod.Card { last4: "4242", brand: "Visa", tag: "corp" },
  receipt: Core.Option.Option.None,
  nested_opt: Core.Option.Option.Some(Core.Option.Option.None),
  opt_unit: Core.Option.Option.None,
}

pub fn make_cash_order() -> OrderRecord = OrderRecord {
  id: 0,
  status: Status.Archived,
  method: PaymentMethod.Cash,
  receipt: Core.Option.Option.None,
  nested_opt: Core.Option.Option.None,
  opt_unit: Core.Option.Option.None,
}

pub fn eq_order(a: OrderRecord, b: OrderRecord) -> Bool = a == b
pub fn eq_status(a: Status, b: Status) -> Bool = a == b
pub fn eq_method(a: PaymentMethod, b: PaymentMethod) -> Bool = a == b
pub fn eq_expr(a: Expr, b: Expr) -> Bool = a == b

pub export fn get_status_schema() -> Schema(Status) = Status.schema
pub export fn get_method_schema() -> Schema(PaymentMethod) = PaymentMethod.schema
pub export fn get_expr_schema() -> Schema(Expr) = Expr.schema
pub export fn get_order_schema() -> Schema(OrderRecord) = OrderRecord.schema
pub export fn get_ctor_schema() -> Schema(CtorNamed) = CtorNamed.schema
pub export fn get_tiny_schema() -> Schema(Tiny) = Tiny.schema
pub export fn get_int_schema() -> Schema(Int) = Int.schema
pub export fn get_int32_schema() -> Schema(Int32) = Int32.schema
pub export fn get_bigint_schema() -> Schema(BigInt) = BigInt.schema
pub export fn get_f64_schema() -> Schema(Float64) = Float64.schema
pub export fn get_dec2_schema() -> Schema(Usd) = Usd.schema
pub export fn get_arr_tiny_schema() -> Schema(Array(Tiny)) = Array.schema(Tiny.schema)
pub export fn get_opt_int_schema() -> Schema(Core.Option.Option(Int)) = Core.Option.Option.schema(Int.schema)

pub export fn decode_int_json(raw: Text) -> Int = Json.decode_string(Int.schema, raw)
pub export fn decode_int32_json(raw: Text) -> Int32 = Json.decode_string(Int32.schema, raw)
pub export fn decode_bigint_json(raw: Text) -> BigInt = Json.decode_string(BigInt.schema, raw)
pub export fn decode_dec2_json(raw: Text) -> Usd = Json.decode_string(Usd.schema, raw)
pub export fn decode_f64_json(raw: Text) -> Float64 = Json.decode_string(Float64.schema, raw)
pub export fn decode_order_json(raw: Text) -> OrderRecord = Json.decode_string(OrderRecord.schema, raw)
pub export fn decode_method_json(raw: Text) -> PaymentMethod = Json.decode_string(PaymentMethod.schema, raw)

pub export fn echo_tiny(t: Tiny) -> Tiny = t
pub export fn echo_ctor(c: CtorNamed) -> CtorNamed = c
pub export fn echo_int(x: Int) -> Int = x
pub export fn echo_bigint(x: BigInt) -> BigInt = x
pub export fn echo_method(m: PaymentMethod) -> PaymentMethod = m
`,
      );

      const b = runCmd(bin, ["build", "--js", "--no-cache", "--std-dir", pinnedStd, proj, "--out", out]);
      check(b.status === 0, `§1 build failed:\n${b.stdout}\n${b.stderr}`);

      const facJs = readFileSync(join(out, "App.CodecDemo.mjs"), "utf8");
      const intJs = readFileSync(join(out, "_internal/App.CodecDemo.mjs"), "utf8");
      check(!facJs.includes("__taut_bigint") && !intJs.includes("__taut_bigint"), "zero __taut_bigint in emitted JS");
      check(!facJs.includes("Object.create(null)") && !intJs.includes("Object.create(null)"), "zero Object.create(null)");
      check(!facJs.includes("new Array(") && !intJs.includes("new Array("), "zero new Array(");

      const mod = await import(pathToFileURL(join(out, "App.CodecDemo.mjs")).href);
      const intMod = await import(pathToFileURL(join(out, "_internal/App.CodecDemo.mjs")).href);

      // --- §1. Unit-Only ADT (Enum) internal representation + match + round-trip ---
      const stSc = mod.get_status_schema().value;
      const dDraft = stSc._decode("Draft");
      const dActive = stSc._decode("Active");
      const dArchived = stSc._decode("Archived");
      check(dDraft.ok && dDraft.value === 0, `§1 enum Draft decodes to internal SMI 0, got ${JSON.stringify(dDraft)}`);
      check(dActive.ok && dActive.value === 1, `§1 enum Active decodes to internal SMI 1`);
      check(dArchived.ok && dArchived.value === 2, `§1 enum Archived decodes to internal SMI 2`);
      check(intMod._fn$App_DCodecDemo$status_label$raw(dDraft.value) === "draft", "§1 match on decoded Draft");
      check(intMod._fn$App_DCodecDemo$status_label$raw(dActive.value) === "active", "§1 match on decoded Active");
      check(intMod._fn$App_DCodecDemo$status_label$raw(dArchived.value) === "archived", "§1 match on decoded Archived");
      check(intMod._fn$App_DCodecDemo$eq_status$raw(dActive.value, 1) === true, "§1 _tautEq on decoded enum");
      check(stSc._encode(dDraft.value) === "Draft", "§1 encode(decode('Draft')) === 'Draft'");
      check(stSc._encode(dActive.value) === "Active", "§1 encode(decode('Active')) === 'Active'");
      check(stSc._decode(stSc._encode(2)).value === 2, "§1 decode(encode(2)) === 2");

      // --- §2. Payload ADT internal representation + match + round-trip ---
      const pmSc = mod.get_method_schema().value;
      const wireMethods = [
        { tag: "Cash" },
        { tag: "Card", last4: "4242", brand: "Visa", $tag: "corp" },
        { tag: "Split", values: [40, 60] },
        { tag: "Voucher", value: "SAVE10" },
      ];
      const expectedSummaries = ["cash", "Visa:4242:corp", "split-pos", "voucher:SAVE10"];
      for (let i = 0; i < wireMethods.length; i++) {
        const dec = pmSc._decode(wireMethods[i]);
        check(dec.ok, `§2 decode payload ADT #${i} failed: ${JSON.stringify(dec)}`);
        const summary = intMod._fn$App_DCodecDemo$method_summary$raw(dec.value);
        check(
          summary === expectedSummaries[i],
          `§2 match on decoded payload ADT #${i}: expected ${expectedSummaries[i]}, got ${summary}`,
        );
        const enc = pmSc._encode(dec.value);
        check(
          JSON.stringify(enc) === JSON.stringify(wireMethods[i]),
          `§2 encode(decode(wire)) mismatch #${i}: ${JSON.stringify(enc)} vs ${JSON.stringify(wireMethods[i])}`,
        );
        const reDec = pmSc._decode(enc);
        check(
          reDec.ok && intMod._fn$App_DCodecDemo$eq_method$raw(dec.value, reDec.value) === true,
          `§2 decode(encode(v)) == v mismatch #${i}`,
        );
      }

      // Recursive ADT round-trip + internal recursive match
      const exprSc = mod.get_expr_schema().value;
      const exprWire = {
        tag: "Add",
        values: [
          { tag: "Lit", value: 19 },
          { tag: "Add", values: [{ tag: "Lit", value: 20 }, { tag: "Lit", value: 3 }] },
        ],
      };
      const dExpr = exprSc._decode(exprWire);
      check(dExpr.ok, `§2 recursive Expr decode ok: ${JSON.stringify(dExpr)}`);
      check(intMod._fn$App_DCodecDemo$eval_expr$raw(dExpr.value) === 42, "§2 recursive match eval_expr === 42");
      const eExpr = exprSc._encode(dExpr.value);
      check(JSON.stringify(eExpr) === JSON.stringify(exprWire), "§2 recursive Expr encode(decode(wire)) == wire");
      check(
        intMod._fn$App_DCodecDemo$eq_expr$raw(dExpr.value, exprSc._decode(eExpr).value) === true,
        "§2 recursive Expr decode(encode(v)) == v",
      );

      // --- §3. Struct with Enum + Payload ADT + Core.Option + Invariants ---
      const ordSc = mod.get_order_schema().value;
      const internalOrders = [
        {
          val: intMod._fn$App_DCodecDemo$make_active_order$raw(),
          wantDesc: "active|split-pos|RCPT-1|SS7|U1",
          wantWire: {
            id: 100,
            status: "Active",
            method: { tag: "Split", values: [40, 60] },
            receipt: "RCPT-1",
            nested_opt: { tag: "Some", value: 7 },
            opt_unit: { tag: "Some", value: null },
          },
        },
        {
          val: intMod._fn$App_DCodecDemo$make_card_order$raw(),
          wantDesc: "draft|Visa:4242:corp|none|SN|U0",
          wantWire: {
            id: 5,
            status: "Draft",
            method: { tag: "Card", last4: "4242", brand: "Visa", $tag: "corp" },
            receipt: null,
            nested_opt: { tag: "Some", value: null },
            opt_unit: { tag: "None" },
          },
        },
        {
          val: intMod._fn$App_DCodecDemo$make_cash_order$raw(),
          wantDesc: "archived|cash|none|N|U0",
          wantWire: {
            id: 0,
            status: "Archived",
            method: { tag: "Cash" },
            receipt: null,
            nested_opt: { tag: "None" },
            opt_unit: { tag: "None" },
          },
        },
      ];

      for (let i = 0; i < internalOrders.length; i++) {
        const tc = internalOrders[i];
        // Encode Taut-constructed internal value -> canonical wire JSON
        const enc = ordSc._encode(tc.val);
        check(
          JSON.stringify(enc) === JSON.stringify(tc.wantWire),
          `§3 encode internal OrderRecord #${i}: got ${JSON.stringify(enc)}, want ${JSON.stringify(tc.wantWire)}`,
        );
        // Decode wire JSON -> internal Taut runtime value
        const dec = ordSc._decode(enc);
        check(dec.ok, `§3 decode OrderRecord #${i} failed: ${JSON.stringify(dec)}`);
        // Exact _tautEq identity against Taut-constructed internal value!
        check(
          intMod._fn$App_DCodecDemo$eq_order$raw(dec.value, tc.val) === true,
          `§3 decode(encode(v)) == v failed for OrderRecord #${i}`,
        );
        // Internal Taut match + Core.Option.with_default on decoded OrderRecord
        const desc = intMod._fn$App_DCodecDemo$describe_order$raw(dec.value);
        check(desc === tc.wantDesc, `§3 describe_order #${i}: got ${desc}, want ${tc.wantDesc}`);
        // Also via _decodeJson
        const decJ = ordSc._decodeJson(JSON.stringify(tc.wantWire));
        check(
          decJ.ok && intMod._fn$App_DCodecDemo$eq_order$raw(decJ.value, tc.val) === true,
          `§3 _decodeJson round-trip #${i}`,
        );
      }

      // Struct invariants matching on decoded Enum + Core.Option + Payload ADT MUST reject violations!
      const badInvCases: Array<[string, Record<string, unknown>]> = [
        [
          "Active order with None receipt",
          {
            id: 0,
            status: "Active",
            method: { tag: "Cash" },
            receipt: null,
            nested_opt: { tag: "None" },
            opt_unit: { tag: "None" },
          },
        ],
        [
          "Active order with empty Some('') receipt",
          {
            id: 0,
            status: "Active",
            method: { tag: "Cash" },
            receipt: "",
            nested_opt: { tag: "None" },
            opt_unit: { tag: "None" },
          },
        ],
        [
          "Draft order with Some receipt",
          {
            id: 0,
            status: "Draft",
            method: { tag: "Cash" },
            receipt: "RCPT-UNEXPECTED",
            nested_opt: { tag: "None" },
            opt_unit: { tag: "None" },
          },
        ],
        [
          "Split(40, 50) != id(100)",
          {
            id: 100,
            status: "Archived",
            method: { tag: "Split", values: [40, 50] },
            receipt: null,
            nested_opt: { tag: "None" },
            opt_unit: { tag: "None" },
          },
        ],
        [
          "Card last4 wrong length",
          {
            id: 1,
            status: "Archived",
            method: { tag: "Card", last4: "123", brand: "Visa", $tag: "x" },
            receipt: null,
            nested_opt: { tag: "None" },
            opt_unit: { tag: "None" },
          },
        ],
      ];
      for (const [label, payload] of badInvCases) {
        const res = ordSc._decode(payload);
        check(
          !res.ok && res.errors.some((e: { kind: string }) => e.kind === "Taut.Boundary.InvariantViolation"),
          `§3 invariant must reject '${label}': ${JSON.stringify(res)}`,
        );
      }

      // Option.schema(Int.schema) combinator encodes internal Core.Option & matches in Taut
      const optIntSc = mod.get_opt_int_schema().value;
      const optDecSome = optIntSc._decode(42);
      const optDecNone = optIntSc._decode(null);
      check(optDecSome.ok && optDecSome.value._tag === 1 && optDecSome.value._0 === 42, "§3 Option.schema Some internal shape");
      check(optDecNone.ok && optDecNone.value._tag === 0, "§3 Option.schema None internal shape");
      check(optIntSc._encode(optDecSome.value) === 42, "§3 Option.schema encode Some");
      check(optIntSc._encode(optDecNone.value) === null, "§3 Option.schema encode None");
      // Encode real Core.Option instances from OrderRecord!
      const activeOrd = intMod._fn$App_DCodecDemo$make_active_order$raw();
      const cardOrd = intMod._fn$App_DCodecDemo$make_card_order$raw();
      check(optIntSc._encode(cardOrd.nested_opt._0) === null, "§3 Option.schema encodes Core.Option.None");
      check(optIntSc._encode(activeOrd.nested_opt._0) === 7, "§3 Option.schema encodes Core.Option.Some(7)");

      // --- §5. P0-7a Lexeme-Preserving Wire Decoding & Hostile Inputs ---
      const intSc = mod.get_int_schema().value;
      const i32Sc = mod.get_int32_schema().value;
      const bigSc = mod.get_bigint_schema().value;
      const f64Sc = mod.get_f64_schema().value;
      const dec2Sc = mod.get_dec2_schema().value;
      const tinySc = mod.get_tiny_schema().value;
      const ctorSc = mod.get_ctor_schema().value;
      const arrTinySc = mod.get_arr_tiny_schema().value;

      // 5a. Imprecise float spoofing: "9007199254740991.4" MUST NOT decode as Int 9007199254740991!
      const spoofInt = intSc._decodeJson("9007199254740991.4");
      check(
        !spoofInt.ok && spoofInt.errors[0].kind === "Taut.Boundary.InvalidNumber",
        `§5a Int.schema._decodeJson must reject '9007199254740991.4': ${JSON.stringify(spoofInt)}`,
      );
      const spoofI32 = i32Sc._decodeJson("9007199254740991.4");
      check(
        !spoofI32.ok && spoofI32.errors[0].kind === "Taut.Boundary.InvalidNumber",
        `§5a Int32.schema._decodeJson must reject '9007199254740991.4'`,
      );
      const spoofI32Frac = i32Sc._decodeJson("42.5");
      check(!spoofI32Frac.ok, "§5a Int32.schema._decodeJson rejects '42.5'");
      const spoofDec53Num = dec2Sc._decodeJson("9007199254740991.4");
      check(!spoofDec53Num.ok, "§5a Decimal53(2).schema._decodeJson rejects raw float '9007199254740991.4'");
      const spoofDec53Str = dec2Sc._decodeJson('"9007199254740991.4"');
      check(!spoofDec53Str.ok, "§5a Decimal53(2).schema._decodeJson rejects wrong-scale/overflow string");
      const spoofTiny = tinySc._decodeJson('{"n":9007199254740991.4}');
      check(!spoofTiny.ok, `§5a Tiny.schema._decodeJson rejects float spoofing in field: ${JSON.stringify(spoofTiny)}`);
      // Float64 accepts "9007199254740991.4"
      const okF64 = f64Sc._decodeJson("9007199254740991.4");
      check(okF64.ok && typeof okF64.value === "number", "§5a Float64.schema._decodeJson accepts finite float");

      // Json.decode_string also rejects imprecise float spoofing
      const expectJsonTrap = (label: string, fn: () => unknown) => {
        let trapped = false;
        try {
          fn();
        } catch (e: unknown) {
          trapped = (e as { kind?: string })?.kind === "JsonDecodeError";
        }
        check(trapped, `§5 Json.decode_string must trap on ${label}`);
      };
      expectJsonTrap("Int 9007199254740991.4", () => mod.decode_int_json("9007199254740991.4"));
      expectJsonTrap("Int32 9007199254740991.4", () => mod.decode_int32_json("9007199254740991.4"));
      expectJsonTrap("Decimal53 9007199254740991.4", () => mod.decode_dec2_json("9007199254740991.4"));
      expectJsonTrap("Int 9007199254740992", () => mod.decode_int_json("9007199254740992"));
      check(mod.decode_int_json("9007199254740991").value === 9007199254740991, "§5a exact max safe Int accepted");

      // 5b. __taut_bigint sentinel spoofing rejected everywhere!
      const sentinelJson = '{"__taut_bigint":"42"}';
      const sentinelObj = { __taut_bigint: "42" };
      check(!bigSc._decodeJson(sentinelJson).ok, "§5b BigInt.schema._decodeJson rejects __taut_bigint sentinel");
      check(!bigSc._decode(sentinelObj).ok, "§5b BigInt.schema._decode rejects __taut_bigint sentinel");
      check(!intSc._decodeJson(sentinelJson).ok, "§5b Int.schema._decodeJson rejects __taut_bigint sentinel");
      check(!intSc._decode(sentinelObj).ok, "§5b Int.schema._decode rejects __taut_bigint sentinel");
      check(!i32Sc._decodeJson(sentinelJson).ok, "§5b Int32.schema._decodeJson rejects __taut_bigint sentinel");
      check(!dec2Sc._decodeJson(sentinelJson).ok, "§5b Decimal53.schema._decodeJson rejects __taut_bigint sentinel");
      check(!f64Sc._decodeJson(sentinelJson).ok, "§5b Float64.schema._decodeJson rejects __taut_bigint sentinel");
      check(!tinySc._decodeJson(sentinelJson).ok, "§5b Tiny.schema._decodeJson rejects __taut_bigint sentinel");
      expectJsonTrap("BigInt __taut_bigint sentinel", () => mod.decode_bigint_json(sentinelJson));
      expectJsonTrap("Int __taut_bigint sentinel", () => mod.decode_int_json(sentinelJson));
      check(!mod.echo_bigint(sentinelObj).ok, "§5b facade echo_bigint rejects __taut_bigint sentinel");
      check(!mod.echo_int(sentinelObj).ok, "§5b facade echo_int rejects __taut_bigint sentinel");

      // 5c. __proto__ / constructor / prototype pollution keys rejected across schema + Json.decode_string + facade!
      const protoJson = '{"__proto__":{"polluted":true},"n":1}';
      const ctorJson = '{"constructor":{"prototype":{"polluted":true}},"n":1}';
      const prototypeJson = '{"prototype":{"polluted":true},"n":1}';
      for (const [lbl, js] of [
        ["__proto__", protoJson],
        ["constructor", ctorJson],
        ["prototype", prototypeJson],
      ] as const) {
        const rJ = tinySc._decodeJson(js);
        check(
          !rJ.ok && rJ.errors.some((e: { kind: string }) => e.kind === "Taut.Boundary.PrototypePollution"),
          `§5c Tiny.schema._decodeJson must reject ${lbl} with PrototypePollution: ${JSON.stringify(rJ)}`,
        );
        const rawObj = JSON.parse(js);
        const rD = tinySc._decode(rawObj);
        check(
          !rD.ok && rD.errors.some((e: { kind: string }) => e.kind === "Taut.Boundary.PrototypePollution"),
          `§5c Tiny.schema._decode must reject ${lbl} with PrototypePollution: ${JSON.stringify(rD)}`,
        );
        const rF = mod.echo_tiny(rawObj);
        check(
          !rF.ok && rF.error.kind === "Taut.Boundary.PrototypePollution",
          `§5c facade echo_tiny must reject ${lbl} with PrototypePollution: ${JSON.stringify(rF)}`,
        );
      }
      // Also test constructor/prototype on payload ADT
      for (const badAdt of [
        { tag: "Cash", constructor: 1 },
        { tag: "Cash", prototype: 1 },
        JSON.parse('{"tag":"Cash","__proto__":{"x":1}}'),
      ]) {
        const rA = pmSc._decode(badAdt);
        check(
          !rA.ok && rA.errors.some((e: { kind: string }) => e.kind === "Taut.Boundary.PrototypePollution"),
          `§5c PaymentMethod.schema._decode rejects proto key: ${JSON.stringify(rA)}`,
        );
        const rAF = mod.echo_method(badAdt);
        check(
          !rAF.ok && rAF.error.kind === "Taut.Boundary.PrototypePollution",
          `§5c facade echo_method rejects proto key: ${JSON.stringify(rAF)}`,
        );
      }
      check(({} as Record<string, unknown>).polluted === undefined, "§5c Object.prototype remains unpolluted");

      // Legitimate struct explicitly declaring `constructor: Int` STILL works!
      const okCtor = ctorSc._decodeJson('{"constructor":7,"label":"ok"}');
      check(okCtor.ok && ctorSc._encode(okCtor.value).constructor === 7, "§5c declared constructor field works in schema");
      const okCtorFac = mod.echo_ctor({ constructor: 9, label: "fac" });
      check(okCtorFac.ok && okCtorFac.value.constructor === 9, "§5c declared constructor field works in facade");

      // 5d. Unknown keys rejected on structs AND payload ADT variants (schema + Json.decode_string)!
      const unkStruct = tinySc._decode({ n: 1, extra: 2 });
      check(!unkStruct.ok && unkStruct.errors[0].kind === "Taut.Boundary.UnknownField", "§5d unknown struct key rejected");
      const unkAdtNull = pmSc._decode({ tag: "Cash", extra: 1 });
      check(!unkAdtNull.ok && unkAdtNull.errors[0].kind === "Taut.Boundary.UnknownField", "§5d unknown key on nullary ADT");
      const unkAdtTup = pmSc._decode({ tag: "Voucher", value: "A", extra: 1 });
      check(!unkAdtTup.ok && unkAdtTup.errors[0].kind === "Taut.Boundary.UnknownField", "§5d unknown key on 1-tuple ADT");
      const unkAdtRec = pmSc._decode({ tag: "Card", last4: "4242", brand: "V", $tag: "c", extra: 1 });
      check(!unkAdtRec.ok && unkAdtRec.errors[0].kind === "Taut.Boundary.UnknownField", "§5d unknown key on record ADT");
      expectJsonTrap("unknown key on Cash ADT in Json.decode_string", () =>
        mod.decode_method_json('{"tag":"Cash","extra":1}'),
      );
      expectJsonTrap("unknown key on Voucher ADT in Json.decode_string", () =>
        mod.decode_method_json('{"tag":"Voucher","value":"A","extra":1}'),
      );
      expectJsonTrap("unknown key on Card ADT in Json.decode_string", () =>
        mod.decode_method_json('{"tag":"Card","last4":"4242","brand":"V","$tag":"c","extra":1}'),
      );

      // 5e. Bounded depth (<= 32) enforced consistently on recursive ADT, combinator path, & _decodeJson!
      let deepExpr: unknown = { tag: "Lit", value: 1 };
      for (let i = 0; i < 34; i++) {
        deepExpr = { tag: "Add", values: [deepExpr, { tag: "Lit", value: 0 }] };
      }
      const rDeepObj = exprSc._decode(deepExpr);
      check(
        !rDeepObj.ok && rDeepObj.errors.some((e: { kind: string }) => e.kind === "Taut.Boundary.DepthLimitExceeded"),
        `§5e Expr._decode depth > 32 rejected: ${JSON.stringify(rDeepObj)}`,
      );
      const rDeepJson = exprSc._decodeJson(JSON.stringify(deepExpr));
      check(
        !rDeepJson.ok && rDeepJson.errors.some((e: { kind: string }) => e.kind === "Taut.Boundary.DepthLimitExceeded"),
        `§5e Expr._decodeJson depth > 32 rejected: ${JSON.stringify(rDeepJson)}`,
      );
      // Combinator depth propagation: Array.schema(Tiny.schema) with path length 31 -> Tiny sees depth 32 -> rejected!
      const path31 = Array.from({ length: 31 }, (_, i) => `k${i}`);
      const rCombDepth = arrTinySc._decode([{ n: 1 }], undefined, path31);
      check(
        !rCombDepth.ok && rCombDepth.errors.some((e: { kind: string }) => e.kind === "Taut.Boundary.DepthLimitExceeded"),
        `§5e Array.schema(Tiny.schema) propagates depth to inner schema (no reset to 0!): ${JSON.stringify(rCombDepth)}`,
      );

      // 5f. Node count cap (> 250,000) via shared binary DAG!
      let dagExpr: unknown = { tag: "Lit", value: 1 };
      for (let i = 0; i < 19; i++) {
        dagExpr = { tag: "Add", values: [dagExpr, dagExpr] };
      }
      const rDag = exprSc._decode(dagExpr);
      check(
        !rDag.ok && rDag.errors.some((e: { kind: string }) => e.kind === "Taut.Boundary.NodeLimitExceeded"),
        `§5f Expr._decode 19-level DAG exceeds 250k nodes: ${JSON.stringify(rDag)}`,
      );

      console.log(`  [§1-§3, §5] ADT/Option internal codec, invariants & P0-7a hardening (${engine}): OK`);
    }

    // =========================================================================
    // §4. 6B-FU1 `Std.Sql` Row Decoding with `Core.Option.Option(T)` + Enum + Invariant
    // =========================================================================
    {
      const proj = mkTmp("taut_g0_sql_");
      const out = join(proj, "dist");

      writeProjFile(
        proj,
        "src/App/SqlOptionDemo.tt",
        `module App.SqlOptionDemo
level L1
realm server

import Core.Option
import Core.Text
import Std.Log
import Std.Sql

pub type TaskState =
  | Open
  | Done

pub struct TaskRow {
  id: Int,
  title: Text,
  assignee: Core.Option.Option(Text),
  priority: Core.Option.Option(Int),
  flagged: Core.Option.Option(Bool),
  state: TaskState,
}
  invariant match self.state {
    Done => match self.assignee {
      Core.Option.Option.Some(who) => !Text.is_empty(who),
      Core.Option.Option.None => false,
    },
    Open => true,
  }

pub fn run_sql_option_roundtrip() -> (Array(TaskRow), Text, Bool)
  uses { Std.Sql.Db, Write }
  fails Std.Sql.SqlError
= {
  let _ = Std.Sql.execute(
    q: Std.Sql.write(
      sql: "CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT NOT NULL, assignee TEXT, priority INTEGER, flagged INTEGER, state TEXT NOT NULL)",
      params: [],
    ),
  )?
  let _ = Std.Sql.execute(
    q: Std.Sql.write(
      sql: "INSERT INTO tasks (id, title, assignee, priority, flagged, state) VALUES (?, ?, ?, ?, ?, ?)",
      params: [
        Std.Sql.SqlParam.Int(1),
        Std.Sql.SqlParam.Text("Fix schema"),
        Std.Sql.SqlParam.Text("alice"),
        Std.Sql.SqlParam.Int(2),
        Std.Sql.SqlParam.Bool(true),
        Std.Sql.SqlParam.Text("Done"),
      ],
    ),
  )?
  let _ = Std.Sql.execute(
    q: Std.Sql.write(
      sql: "INSERT INTO tasks (id, title, assignee, priority, flagged, state) VALUES (?, ?, ?, ?, ?, ?)",
      params: [
        Std.Sql.SqlParam.Int(2),
        Std.Sql.SqlParam.Text("Backlog"),
        Std.Sql.SqlParam.Null,
        Std.Sql.SqlParam.Null,
        Std.Sql.SqlParam.Null,
        Std.Sql.SqlParam.Text("Open"),
      ],
    ),
  )?

  let rows = Std.Sql.all(
    q: Std.Sql.read(
      sql: "SELECT id, title, assignee, priority, flagged, state FROM tasks ORDER BY id ASC",
      params: [],
    ),
    row: TaskRow.schema,
  )?

  let r0 = Std.Sql.one(
    q: Std.Sql.read(
      sql: "SELECT id, title, assignee, priority, flagged, state FROM tasks WHERE id = ?",
      params: [Std.Sql.SqlParam.Int(1)],
    ),
    row: TaskRow.schema,
  )?
  let r1 = Std.Sql.one(
    q: Std.Sql.read(
      sql: "SELECT id, title, assignee, priority, flagged, state FROM tasks WHERE id = ?",
      params: [Std.Sql.SqlParam.Int(2)],
    ),
    row: TaskRow.schema,
  )?

  let s0 = match r0.state {
    TaskState.Open => "open",
    TaskState.Done => "done",
  }
  let s1 = match r1.state {
    TaskState.Open => "open",
    TaskState.Done => "done",
  }
  let def_none: Text = "none"
  let exp_alice: Text = "alice"
  let a0 = Core.Option.with_default(r0.assignee, default: def_none)
  let a1 = Core.Option.with_default(r1.assignee, default: def_none)
  let p0 = Core.Option.with_default(r0.priority, default: -1)
  let p1 = Core.Option.with_default(r1.priority, default: -1)
  let f0 = Core.Option.with_default(r0.flagged, default: false)
  let f1 = Core.Option.with_default(r1.flagged, default: false)

  let exp_opt_alice: Core.Option.Option(Text) = Core.Option.Option.Some(exp_alice)
  let exp_opt_none_t: Core.Option.Option(Text) = Core.Option.Option.None
  let exp_opt_2: Core.Option.Option(Int) = Core.Option.Option.Some(2)
  let exp_opt_none_i: Core.Option.Option(Int) = Core.Option.Option.None
  let eq_ok = (r0.assignee == exp_opt_alice)
    && (r1.assignee == exp_opt_none_t)
    && (r0.priority == exp_opt_2)
    && (r1.priority == exp_opt_none_i)
    && (r0.state == TaskState.Done)
    && (r1.state == TaskState.Open)
    && f0
    && !f1
    && p0 == 2
    && p1 == -1

  (rows, s0 ++ ":" ++ a0 ++ "|" ++ s1 ++ ":" ++ a1, eq_ok)
}

pub fn run_sql_invariant_violation() -> Array(TaskRow)
  uses { Std.Sql.Db, Write }
  fails Std.Sql.SqlError
= {
  let _ = Std.Sql.execute(
    q: Std.Sql.write(
      sql: "CREATE TABLE bad_tasks (id INTEGER PRIMARY KEY, title TEXT NOT NULL, assignee TEXT, priority INTEGER, flagged INTEGER, state TEXT NOT NULL)",
      params: [],
    ),
  )?
  -- Violates TaskRow invariant: Done with NULL assignee!
  let _ = Std.Sql.execute(
    q: Std.Sql.write(
      sql: "INSERT INTO bad_tasks (id, title, assignee, priority, flagged, state) VALUES (?, ?, ?, ?, ?, ?)",
      params: [
        Std.Sql.SqlParam.Int(9),
        Std.Sql.SqlParam.Text("Broken"),
        Std.Sql.SqlParam.Null,
        Std.Sql.SqlParam.Null,
        Std.Sql.SqlParam.Null,
        Std.Sql.SqlParam.Text("Done"),
      ],
    ),
  )?
  Std.Sql.all(
    q: Std.Sql.read(
      sql: "SELECT id, title, assignee, priority, flagged, state FROM bad_tasks",
      params: [],
    ),
    row: TaskRow.schema,
  )?
}

pub export fn e2e_sql_option_ok() -> (Array(TaskRow), Text, Bool)
  uses { Write }
  fails Std.Sql.SqlError
= with_layer(Std.Log.SimLog, fn() => with_scoped_layer(Std.Sql.MemoryDb, fn() => run_sql_option_roundtrip()?)?)

pub export fn e2e_sql_option_bad_inv() -> Array(TaskRow)
  uses { Write }
  fails Std.Sql.SqlError
= with_layer(Std.Log.SimLog, fn() => with_scoped_layer(Std.Sql.MemoryDb, fn() => run_sql_invariant_violation()?)?)
`,
      );

      const b = runCmd(bin, ["build", "--js", "--no-cache", "--std-dir", pinnedStd, proj, "--out", out]);
      check(b.status === 0, `§4 SQL build failed:\n${b.stdout}\n${b.stderr}`);

      const sqlMod = await import(pathToFileURL(join(out, "App.SqlOptionDemo.mjs")).href);

      // Run against real native SQLite (`bun:sqlite` on Bun, `node:sqlite` on Node) AND egress through facade!
      const resOk = sqlMod.e2e_sql_option_ok();
      check(resOk.ok === true, `§4 SQL Option/Enum query failed: ${JSON.stringify(resOk)}`);
      const [rows, summary, eqOk] = resOk.value as [
        Array<{
          id: number;
          title: string;
          assignee: { tag: string; value?: string };
          priority: { tag: string; value?: number };
          flagged: { tag: string; value?: boolean };
          state: string;
        }>,
        string,
        boolean,
      ];
      check(Array.isArray(rows) && rows.length === 2, `§4 expected 2 egressed rows`);
      check(
        rows[0].assignee.tag === "Some" &&
          rows[0].assignee.value === "alice" &&
          rows[0].priority.tag === "Some" &&
          rows[0].priority.value === 2 &&
          rows[0].flagged.tag === "Some" &&
          rows[0].flagged.value === true &&
          rows[0].state === "Done",
        `§4 egressed row 0 mismatch: ${JSON.stringify(rows[0])}`,
      );
      check(
        rows[1].assignee.tag === "None" &&
          rows[1].priority.tag === "None" &&
          rows[1].flagged.tag === "None" &&
          rows[1].state === "Open",
        `§4 egressed row 1 mismatch: ${JSON.stringify(rows[1])}`,
      );
      check(summary === "done:alice|open:none", `§4 SQL decoded match/with_default summary mismatch: ${summary}`);
      check(eqOk === true, "§4 SQL decoded Core.Option & TaskState _tautEq checks must be true");

      // Verify invariant violation on SQL row decode produces SqlError.Decode!
      const resBad = sqlMod.e2e_sql_option_bad_inv();
      check(
        resBad.ok === false && String(resBad.error?.kind ?? "").includes("Decode"),
        `§4 SQL row violating TaskRow invariant must fail with SqlError.Decode, got: ${JSON.stringify(resBad)}`,
      );

      console.log(`  [§4] Std.Sql row decode with Core.Option(T), Enum & Invariant (${engine}): OK`);
    }

    // =========================================================================
    // §6. Strict 0 B Pure Sync Overhead Check
    // =========================================================================
    {
      const proj = mkTmp("taut_g0_zero_");
      const out = join(proj, "dist");
      writeProjFile(
        proj,
        "src/App/PureSync.tt",
        `module App.PureSync
level L2
realm shared

pub export fn sum2(a: Int, b: Int) -> Int = a + b
`,
      );
      const b = runCmd(bin, ["build", "--js", "--no-cache", "--std-dir", pinnedStd, proj, "--out", out]);
      check(b.status === 0, `§6 pure sync build failed:\n${b.stdout}\n${b.stderr}`);
      const pubJs = readFileSync(join(out, "App.PureSync.mjs"), "utf8");
      const intJs = readFileSync(join(out, "_internal/App.PureSync.mjs"), "utf8");
      for (const forbidden of [
        "_scDecInt",
        "_scParseJsonBounded",
        "_scCheckPlainObj",
        "_taut_async",
        "_taut_sql",
        "__taut_bigint",
        "Object.create(null)",
        "new Array(",
      ]) {
        check(!pubJs.includes(forbidden), `§6 0 B overhead: App.PureSync.mjs must not contain ${forbidden}`);
        check(!intJs.includes(forbidden), `§6 0 B overhead: _internal/App.PureSync.mjs must not contain ${forbidden}`);
      }
      console.log(`  [§6] Strict 0 B pure sync overhead (${engine}): OK`);
    }

    console.log(`PASS [${engine}]: diff_gate0_schema (${checks} checks)`);
  } finally {
    for (const d of tmpDirs) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
