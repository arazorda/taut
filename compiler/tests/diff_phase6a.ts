/**
 * Taut Phase 6A Wave 2B — End-to-End Wired `<Type>.schema`, `ConfigSchema(T)`,
 * JS Reachability Pruning, `std_sha256` Lockfile Pinning & `IntrinsicId` Parity Suite
 * (`diff_phase6a.ts`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_phase6a.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase6a.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
const STD_MANIFEST = resolve(REPO_ROOT, "std/manifest.json");

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    }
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
    maxBuffer: 32 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

function sha256Hex(buf: Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

async function main(): Promise<void> {
  const bin = parseBin();
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  const engine = isBun ? "bun" : "node";
  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  let checks = 0;
  const check = (cond: unknown, label: string): void => {
    if (!cond) throw new Error(`ASSERT FAIL [${engine}]: ${label}`);
    checks++;
  };

  try {
    // -------------------------------------------------------------------------
    // §1. End-to-End Wired `<Type>.schema` + `Json.decode_string` + Descriptors
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_p6a_schema_");
      const out = join(proj, "dist");
      writeProjFile(
        proj,
        "src/App/Orders.tt",
        `module App.Orders
level L1
realm shared
import Core.Text

pub type Option(a) =
  | None
  | Some(a)

pub domain EvenQty = Int in 2..=100
  invariant self % 2 == 0

@derive(Schema)
pub opaque type OrderId = Text
  invariant !Text.is_empty(self)

pub struct Order {
  id: OrderId,
  qty: EvenQty,
  price: Float64,
  big: BigInt,
  note: Option(Text),
}
  invariant self.qty >= 2

pub struct Box(a) {
  item: a,
}

pub struct DbConfig {
  host: Text,
  api_key: Secret(Text),
}

pub export fn decode_order(raw: Text) -> Order = {
  Json.decode_string(Order.schema, raw)
}

pub export fn decode_int(raw: Text) -> Int = {
  Json.decode_string(Int.schema, raw)
}

pub export fn decode_unit(raw: Text) -> Unit = {
  Json.decode_string(Unit.schema, raw)
}

pub export fn decode_bigint(raw: Text) -> BigInt = {
  Json.decode_string(BigInt.schema, raw)
}

pub export fn decode_f64(raw: Text) -> Float64 = {
  Json.decode_string(Float64.schema, raw)
}

pub export fn decode_int_arr(raw: Text) -> Array(Int) = {
  Json.decode_string(Array.schema(Int.schema), raw)
}

pub export fn decode_opt_int(raw: Text) -> Option(Int) = {
  Json.decode_string(Option.schema(Int.schema), raw)
}

pub export fn decode_nested_opt(raw: Text) -> Option(Option(Int)) = {
  Json.decode_string(Option.schema(Option.schema(Int.schema)), raw)
}

pub export fn decode_opt_unit(raw: Text) -> Option(Unit) = {
  Json.decode_string(Option.schema(Unit.schema), raw)
}

pub export fn decode_box_int(raw: Text) -> Box(Int) = {
  Json.decode_string(Box.schema(Int.schema), raw)
}

pub export fn get_order_schema() -> Schema(Order) = Order.schema
pub export fn get_opt_unit_schema() -> Schema(Option(Unit)) = Option.schema(Unit.schema)
pub export fn get_nested_opt_schema() -> Schema(Option(Option(Int))) = Option.schema(Option.schema(Int.schema))
pub export fn get_f64_schema() -> Schema(Float64) = Float64.schema
pub export fn get_bigint_schema() -> Schema(BigInt) = BigInt.schema
pub export fn get_unit_schema() -> Schema(Unit) = Unit.schema
pub export fn get_arr_schema() -> Schema(Array(Int)) = Array.schema(Int.schema)
pub export fn get_db_config_schema() -> ConfigSchema(DbConfig) = ConfigSchema(DbConfig)
pub export fn get_db_config_schema_dot() -> ConfigSchema(DbConfig) = DbConfig.config_schema
`,
      );

      const b = runCmd(bin, ["build", "--js", "--no-cache", proj, "--out", out]);
      check(b.status === 0, `§1 build failed:\n${b.stdout}\n${b.stderr}`);

      // Verify `.d.ts` emits `TautSchema<...>` and decode-only `TautConfigSchema<...>`
      const dts = readFileSync(join(out, "App.Orders.d.ts"), "utf8");
      check(dts.includes("export interface TautSchema<T>"), "§1 .d.ts missing TautSchema<T>");
      check(dts.includes("export interface TautConfigSchema<T>"), "§1 .d.ts missing TautConfigSchema<T>");
      const cfgIface = dts.slice(dts.indexOf("export interface TautConfigSchema<T>"), dts.indexOf("export interface TautConfigSchema<T>") + 400);
      check(!cfgIface.includes("_encode"), "§1 TautConfigSchema<T> must NOT declare _encode");
      check(dts.includes("TautConfigSchema<DbConfig>"), "§1 .d.ts missing TautConfigSchema<DbConfig>");

      const mod = await import(pathToFileURL(join(out, "App.Orders.mjs")).href);

      // 1a. End-to-end Json.decode_string(Order.schema, raw)
      const validOrderJson = JSON.stringify({
        id: "ord-42",
        qty: 6,
        price: 19.5,
        big: "123456789012345678901234567890",
        note: "rush",
      });
      const decOrd = mod.decode_order(validOrderJson);
      check(
        decOrd.ok &&
          decOrd.value.id === "ord-42" &&
          decOrd.value.qty === 6 &&
          decOrd.value.price === 19.5 &&
          decOrd.value.big === 123456789012345678901234567890n &&
          decOrd.value.note.tag === "Some" &&
          decOrd.value.note.value === "rush",
        `§1a decode_order valid failed: ${JSON.stringify(decOrd, (_k, v) => (typeof v === "bigint" ? `${v}n` : v))}`,
      );

      // Order with Option(Text) = null -> None
      const decOrdNone = mod.decode_order(
        JSON.stringify({ id: "ord-43", qty: 4, price: 0.0, big: "-42", note: null }),
      );
      check(
        decOrdNone.ok && decOrdNone.value.note.tag === "None" && decOrdNone.value.big === -42n,
        `§1a decode_order note=null failed`,
      );

      // Nominal invariant rejections in Json.decode_string:
      // - Domain invariant violation (odd qty = 5)
      // - Opaque invariant violation (empty id = "")
      // - Extra unknown field
      // - Float64 overflow (1e309)
      const expectTrap = (label: string, fn: () => unknown) => {
        let trapped = false;
        try {
          fn();
        } catch (e: unknown) {
          trapped = true;
          const eo = e as { kind?: string };
          check(eo.kind === "JsonDecodeError", `${label}: expected JsonDecodeError, got ${String(eo?.kind)}`);
        }
        check(trapped, `${label}: expected trap`);
      };
      expectTrap("odd EvenQty", () =>
        mod.decode_order(JSON.stringify({ id: "ord-1", qty: 5, price: 1.0, big: "0", note: null })),
      );
      expectTrap("empty OrderId", () =>
        mod.decode_order(JSON.stringify({ id: "", qty: 4, price: 1.0, big: "0", note: null })),
      );
      expectTrap("unknown field", () =>
        mod.decode_order(JSON.stringify({ id: "a", qty: 4, price: 1.0, big: "0", note: null, extra: 1 })),
      );
      expectTrap("Float64 overflow 1e309", () => mod.decode_f64("1e309"));
      expectTrap("Float64 negative overflow -1e309", () => mod.decode_f64("-1e309"));
      expectTrap("Int fractional lexeme", () => mod.decode_int("9007199254740991.4"));

      // 1b. Primitive & container schemas via Json.decode_string
      check(mod.decode_int("42").value === 42, "§1b Int.schema decode");
      check(mod.decode_unit("null").ok && mod.decode_unit("null").value === undefined, "§1b Unit.schema decode");
      check(mod.decode_bigint('"99999999999999999999"').value === 99999999999999999999n, "§1b BigInt.schema decode");
      check(mod.decode_f64("3.25").value === 3.25, "§1b Float64.schema decode");
      const arrRes = mod.decode_int_arr("[1, 2, 3]");
      check(arrRes.ok && JSON.stringify(arrRes.value) === "[1,2,3]", "§1b Array.schema(Int.schema) decode");
      const optSome = mod.decode_opt_int("7");
      const optNone = mod.decode_opt_int("null");
      check(optSome.ok && optSome.value.tag === "Some" && optSome.value.value === 7, "§1b Option(Int) Some");
      check(optNone.ok && optNone.value.tag === "None", "§1b Option(Int) None");

      // Nested Option(Option(Int)) MUST distinguish None vs Some(None) vs Some(Some(5))!
      const nNone = mod.decode_nested_opt('{"tag":"None"}');
      const nSomeNone = mod.decode_nested_opt('{"tag":"Some","value":null}');
      const nSomeSome = mod.decode_nested_opt('{"tag":"Some","value":5}');
      check(nNone.ok && nNone.value.tag === "None", "§1b Option(Option(Int)) None");
      check(
        nSomeNone.ok && nSomeNone.value.tag === "Some" && nSomeNone.value.value.tag === "None",
        "§1b Option(Option(Int)) Some(None)",
      );
      check(
        nSomeSome.ok && nSomeSome.value.tag === "Some" && nSomeSome.value.value.tag === "Some" && nSomeSome.value.value.value === 5,
        "§1b Option(Option(Int)) Some(Some(5))",
      );

      // Option(Unit) uses tagged encoding
      const ouNone = mod.decode_opt_unit('{"tag":"None"}');
      const ouSome = mod.decode_opt_unit('{"tag":"Some","value":null}');
      check(ouNone.ok && ouNone.value.tag === "None", "§1b Option(Unit) None");
      check(ouSome.ok && ouSome.value.tag === "Some" && ouSome.value.value === undefined, "§1b Option(Unit) Some(())");

      // Parametric Box.schema(Int.schema)
      const boxRes = mod.decode_box_int('{"item":99}');
      check(boxRes.ok && boxRes.value.item === 99, "§1b Box.schema(Int.schema)");

      // 1c. Frozen JS schema descriptors (`_decode` & `_encode`) directly from JS
      const ordSc = mod.get_order_schema().value;
      check(Object.isFrozen(ordSc) && ordSc._mode === "wire" && typeof ordSc._decode === "function" && typeof ordSc._encode === "function",
        "§1c Order.schema descriptor shape");
      const sdOk = ordSc._decode({ id: "x", qty: 4, price: 2.5, big: "100", note: "hi" });
      check(sdOk.ok && sdOk.value.qty === 4 && sdOk.value.big === 100n, "§1c Order.schema._decode ok");
      const seOk = ordSc._encode(sdOk.value);
      check(seOk.id === "x" && seOk.qty === 4 && seOk.big === "100" && seOk.note === "hi", "§1c Order.schema._encode round-trip");

      // Nominal invariant rejection inside `_decode`
      const sdBadDom = ordSc._decode({ id: "x", qty: 5, price: 2.5, big: "100", note: null });
      check(!sdBadDom.ok && sdBadDom.errors.some((e: { kind: string }) => e.kind === "Taut.Boundary.InvariantViolation"),
        `§1c Order.schema._decode must reject odd EvenQty: ${JSON.stringify(sdBadDom)}`);
      const sdBadOp = ordSc._decode({ id: "", qty: 4, price: 2.5, big: "100", note: null });
      check(!sdBadOp.ok && sdBadOp.errors.some((e: { kind: string }) => e.kind === "Taut.Boundary.InvariantViolation"),
        `§1c Order.schema._decode must reject empty OrderId: ${JSON.stringify(sdBadOp)}`);

      // Float64 schema rejects ±Infinity and NaN on both `_decode` and `_encode`
      const f64Sc = mod.get_f64_schema().value;
      check(!f64Sc._decode(Infinity).ok, "§1c Float64.schema._decode rejects +Infinity");
      check(!f64Sc._decode(-Infinity).ok, "§1c Float64.schema._decode rejects -Infinity");
      check(!f64Sc._decode(Number.NaN).ok, "§1c Float64.schema._decode rejects NaN");
      let encInfThrew = false;
      try {
        f64Sc._encode(Infinity);
      } catch (e: unknown) {
        encInfThrew = (e as { kind?: string })?.kind === "Taut.Boundary.InvalidNumber";
      }
      check(encInfThrew, "§1c Float64.schema._encode must reject +Infinity");

      // Nested Option & Option(Unit) descriptor round-trip
      const nestedSc = mod.get_nested_opt_schema().value;
      const dSN = nestedSc._decode({ tag: "Some", value: null });
      check(dSN.ok && dSN.value.tag === "Some" && dSN.value.value.tag === "None", "§1c nested Option._decode Some(None)");
      const eSN = nestedSc._encode(dSN.value);
      check(eSN.tag === "Some" && eSN.value === null, "§1c nested Option._encode Some(None)");

      // Single-read TOCTOU & depth-32 cap on Array.schema(Int.schema)
      let readCount = 0;
      const toctouObj = {};
      Object.defineProperty(toctouObj, "id", { enumerable: true, get: () => { readCount++; return "ok"; } });
      Object.defineProperty(toctouObj, "qty", { enumerable: true, value: 4 });
      Object.defineProperty(toctouObj, "price", { enumerable: true, value: 1.0 });
      Object.defineProperty(toctouObj, "big", { enumerable: true, value: "0" });
      Object.defineProperty(toctouObj, "note", { enumerable: true, value: null });
      const sdToc = ordSc._decode(toctouObj);
      check(sdToc.ok && readCount === 1, `§1c single-read TOCTOU failed: readCount=${readCount}`);

      const arrSc = mod.get_arr_schema().value;
      const deepPath = Array.from({ length: 32 }, (_, i) => `p${i}`);
      const deepRes = arrSc._decode([1], undefined, deepPath);
      check(!deepRes.ok && deepRes.errors.some((e: { kind: string }) => e.kind === "Taut.Boundary.DepthLimitExceeded"),
        "§1c Array.schema depth-32 cap");

      // 1d. Decode-only `ConfigSchema(DbConfig)` & `DbConfig.config_schema`
      for (const cfgSc of [mod.get_db_config_schema().value, mod.get_db_config_schema_dot().value]) {
        check(Object.isFrozen(cfgSc) && cfgSc._mode === "config_decode", "§1d ConfigSchema frozen config_decode");
        const decOk = cfgSc._decode({ host: "localhost", api_key: "sk-live-secret-123" });
        check(decOk.ok && decOk.value.host === "localhost" && decOk.value.api_key === "sk-live-secret-123",
          "§1d ConfigSchema._decode valid");
        // Secret field errors MUST be redacted!
        const decBadSec = cfgSc._decode({ host: "localhost", api_key: 12345 });
        check(
          !decBadSec.ok &&
            JSON.stringify(decBadSec.errors).includes("<redacted>") &&
            !JSON.stringify(decBadSec.errors).includes("api_key") &&
            !JSON.stringify(decBadSec.errors).includes("12345"),
          `§1d ConfigSchema secret error must redact field name & value: ${JSON.stringify(decBadSec)}`,
        );
        // Encoding ConfigSchema MUST throw ConfigSchemaEncodeForbidden!
        let encForbidden = false;
        try {
          cfgSc._encode({ host: "localhost", api_key: "sk-123" });
        } catch (e: unknown) {
          encForbidden = (e as { kind?: string })?.kind === "ConfigSchemaEncodeForbidden";
        }
        check(encForbidden, "§1d ConfigSchema._encode must throw ConfigSchemaEncodeForbidden");
      }

      console.log(`  [§1] End-to-end <Type>.schema, Json.decode_string & ConfigSchema(T) (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. Compile-Time Schema Eligibility Rejections
    // -------------------------------------------------------------------------
    {
      const negCases: Array<[string, string, string]> = [
        [
          "Secret in <Type>.schema",
          `module Neg.S1\nlevel L1\nrealm shared\npub struct Cfg { api_key: Secret(Text) }\npub fn bad() -> Schema(Cfg) = Cfg.schema\n`,
          "SecretInSchema",
        ],
        [
          "StaticText.schema",
          `module Neg.S2\nlevel L1\nrealm shared\npub fn bad() -> Int = { let _ = StaticText.schema\n 0 }\n`,
          "SchemaForbiddenType",
        ],
        [
          "Url.schema",
          `module Neg.S3\nlevel L1\nrealm shared\npub fn bad() -> Int = { let _ = Url.schema\n 0 }\n`,
          "SchemaForbiddenType",
        ],
        [
          "ClassList.schema",
          `module Neg.S4\nlevel L1\nrealm shared\npub fn bad() -> Int = { let _ = ClassList.schema\n 0 }\n`,
          "SchemaForbiddenType",
        ],
        [
          "Html.schema",
          `module Neg.S5\nlevel L1\nrealm shared\npub fn bad() -> Int = { let _ = Html.schema\n 0 }\n`,
          "SchemaForbiddenType",
        ],
        [
          "ShellArg.schema",
          `module Neg.S6\nlevel L1\nrealm shared\npub fn bad() -> Int = { let _ = ShellArg.schema\n 0 }\n`,
          "SchemaForbiddenType",
        ],
        [
          "un-derived opaque .schema",
          `module Neg.S7\nlevel L1\nrealm shared\npub opaque type PrivateTok = Text\npub fn bad() -> Schema(PrivateTok) = PrivateTok.schema\n`,
          "SchemaForbiddenType",
        ],
        [
          "ConfigSchema(StaticText)",
          `module Neg.S8\nlevel L1\nrealm shared\npub fn bad() -> ConfigSchema(StaticText) = ConfigSchema(StaticText)\n`,
          "SchemaForbiddenType",
        ],
        [
          "ConfigSchema passed to Json.decode_string",
          `module Neg.S9\nlevel L1\nrealm shared\npub struct Cfg { api_key: Secret(Text) }\npub fn bad(raw: Text) -> Cfg = Json.decode_string(ConfigSchema(Cfg), raw)\n`,
          "InvalidSchema",
        ],
        [
          "ConfigSchema passed to Array.schema",
          `module Neg.S10\nlevel L1\nrealm shared\npub struct Cfg { api_key: Secret(Text) }\npub fn bad() -> Int = { let _ = Array.schema(ConfigSchema(Cfg))\n 0 }\n`,
          "SchemaForbiddenType",
        ],
      ];

      for (const [label, src, wantCode] of negCases) {
        const p = mkTmp("taut_p6a_sneg_");
        const m = src.match(/^module\s+([A-Za-z0-9_.]+)/);
        const rel = `src/${(m?.[1] ?? "Neg.S").replaceAll(".", "/")}.tt`;
        writeProjFile(p, rel, src);
        const r = runCmd(bin, ["check", "--json", p]);
        const j = JSON.parse(r.stdout.trim()) as { ok: boolean; diagnostics: Array<{ code: string; message: string }> };
        check(
          !j.ok && j.diagnostics.some((d) => d.code === wantCode),
          `§2 ${label}: expected ${wantCode}, got ${JSON.stringify(j)}`,
        );
      }
      console.log(`  [§2] Schema eligibility negative suite (${negCases.length} cases, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. JS Reachability Pruning (`emit_module.blood` + `reachability.blood`)
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_p6a_reach_");
      const out = join(proj, "dist");
      writeProjFile(
        proj,
        "src/Std/MiniStd.tt",
        `module Std.MiniStd
level L1
realm shared

pub let used_const: Int = 7
pub let dead_pure_const: Int = 999999

pub fn used_helper(x: Int) -> Int = x + 1
pub fn req_helper(x: Int) -> Bool = x >= 0
pub fn dead_helper(x: Int) -> Int = x * 12345
`,
      );
      writeProjFile(
        proj,
        "src/App/Main.tt",
        `module App.Main
level L1
realm shared
import Std.MiniStd

pub export fn run(x: Int) -> Int
  requires Std.MiniStd.req_helper(x: x)
= {
  Std.MiniStd.used_helper(x: x) + Std.MiniStd.used_const
}
`,
      );

      const b = runCmd(bin, ["build", "--js", "--no-cache", proj, "--out", out]);
      check(b.status === 0, `§3 reachability build failed:\n${b.stdout}\n${b.stderr}`);

      const stdInternal = readFileSync(join(out, "_internal/Std.MiniStd.mjs"), "utf8");
      const stdPublic = readFileSync(join(out, "Std.MiniStd.mjs"), "utf8");
      const stdCombined = `${stdInternal}\n${stdPublic}`;

      check(stdCombined.includes("used_helper"), "§3 reached std fn `used_helper` must be emitted");
      check(stdCombined.includes("req_helper"), "§3 export fn `requires` helper `req_helper` must be emitted");
      check(stdCombined.includes("used_const"), "§3 reached std let `used_const` must be emitted");
      check(!stdCombined.includes("dead_helper"), "§3 unreached std fn `dead_helper` MUST be pruned from JS!");
      check(!stdCombined.includes("dead_pure_const"), "§3 unreached L2 trap-free std let `dead_pure_const` MUST be pruned from JS!");

      const mainMod = await import(pathToFileURL(join(out, "App.Main.mjs")).href);
      const rOk = mainMod.run(5);
      check(rOk.ok && rOk.value === 13, `§3 App.Main.run(5) expected 13, got ${JSON.stringify(rOk)}`);
      const rBad = mainMod.run(-1);
      check(!rBad.ok, `§3 App.Main.run(-1) must fail export fn requires check: ${JSON.stringify(rBad)}`);

      console.log(`  [§3] JS reachability pruning (prunes unreached std fns/lets, keeps export requires, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. `std_sha256` Lockfile Pinning (`tautc lock` + `tautc audit --diff`)
    // -------------------------------------------------------------------------
    {
      const baseProj = mkTmp("taut_p6a_lock_base_");
      const curProj = mkTmp("taut_p6a_lock_cur_");
      const modSrc = `module App.Math
level L3
realm shared

pub export fn inc(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }
= x + 1
`;
      writeProjFile(baseProj, "src/App/Math.tt", modSrc);
      writeProjFile(curProj, "src/App/Math.tt", modSrc);

      const expectedStdSha = sha256Hex(readFileSync(STD_MANIFEST));

      const lk = runCmd(bin, ["lock", "--json", baseProj]);
      check(lk.status === 0, `§4 tautc lock failed: ${lk.stdout}\n${lk.stderr}`);
      const lockPath = join(baseProj, "taut.contracts.lock");
      check(existsSync(lockPath), "§4 taut.contracts.lock must be written");
      const lockJson = JSON.parse(readFileSync(lockPath, "utf8")) as { std_sha256: string };
      check(
        lockJson.std_sha256 === expectedStdSha,
        `§4 lockfile std_sha256 (${lockJson.std_sha256}) != std/manifest.json sha256 (${expectedStdSha})`,
      );

      // `tautc lock --check` passes on identical lockfile
      const lkChk = runCmd(bin, ["lock", "--check", "--json", baseProj]);
      check(lkChk.status === 0, `§4 tautc lock --check failed: ${lkChk.stdout}\n${lkChk.stderr}`);

      // Copy lockfile to curProj -> audit --diff AUTO-APPROVED
      cpSync(lockPath, join(curProj, "taut.contracts.lock"));
      const diffSame = runCmd(bin, ["audit", "--diff", baseProj, "--z3", "--json", curProj]);
      check(diffSame.status === 0, `§4 audit --diff identical std_sha256 must pass: ${diffSame.stdout}\n${diffSame.stderr}`);
      const diffSameJson = JSON.parse(diffSame.stdout.trim()) as { verdict: string };
      check(diffSameJson.verdict === "AUTO-APPROVED", `§4 expected AUTO-APPROVED, got ${diffSame.stdout}`);

      // Tamper base lockfile's `std_sha256` -> audit --diff MUST BLOCK with TrustIncreased!
      const oldLockRaw = readFileSync(lockPath, "utf8");
      const tampered = oldLockRaw.replace(expectedStdSha, "0".repeat(64));
      writeFileSync(lockPath, tampered, "utf8");
      const diffChanged = runCmd(bin, ["audit", "--diff", baseProj, "--z3", "--json", curProj]);
      check(diffChanged.status !== 0, `§4 audit --diff with changed std_sha256 must exit non-zero: ${diffChanged.stdout}`);
      check(
        diffChanged.stdout.includes("BLOCKED") && diffChanged.stdout.includes("TrustIncreased"),
        `§4 audit --diff must report BLOCKED + TrustIncreased on std_sha256 change: ${diffChanged.stdout}`,
      );

      console.log(`  [§4] std_sha256 lockfile pinning (tautc lock + audit --diff TrustIncreased, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §5. `IntrinsicId` Dispatch Parity (JS, Interp, L3 Bare Proved, C99 Array.set)
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_p6a_intr_");
      const jsOut = join(proj, "dist-js");
      const cOut = join(proj, "dist-c");
      writeProjFile(
        proj,
        "src/App/Intr.tt",
        `module App.Intr
level L3
realm shared
import Core.Text
import Core.Int
import Core.Array

pub export fn check_ops(s: Text, a: Int, b: Int, xs: Array(Int)) -> Int
  requires b > 0
  requires b <= 100
  requires a >= -1000
  requires a <= 1000
  requires Array.len(xs) >= 1
  ensures match outcome {
    Ok(r) => if Text.is_empty(s) { r == Int.div_euclid(lhs: a, rhs: b) } else { r == Array.len(xs) },
    Fail(_) => false,
  }
= {
  let q = Int.div_euclid(lhs: a, rhs: b)
  let ys = Array.set(xs, 0, value: q)
  let n = Array.len(ys)
  if Text.is_empty(s) { q } else { n }
}
`,
      );

      // 5a. L3 verification preserves bare-Proved (KernelAxiom) status!
      const vr = runCmd(bin, ["verify", "--ci", "--json", proj]);
      check(vr.status === 0, `§5a verify --ci failed: ${vr.stdout}\n${vr.stderr}`);
      const vj = JSON.parse(vr.stdout.trim()) as {
        allProved: boolean;
        modules: Array<{ functions: Array<{ name: string; status: string }> }>;
      };
      check(
        vj.allProved && vj.modules[0]?.functions[0]?.status === "Proved",
        `§5a check_ops must stay bare Proved (KernelAxiom), got: ${vr.stdout}`,
      );

      // 5b. JS vs Interpreter (`tautc run`) parity
      const bj = runCmd(bin, ["build", "--js", "--no-cache", proj, "--out", jsOut]);
      check(bj.status === 0, `§5b build --js failed: ${bj.stdout}\n${bj.stderr}`);
      const imod = await import(pathToFileURL(join(jsOut, "App.Intr.mjs")).href);
      const jsVal = imod.check_ops("", -7, 3, [10, 20]);
      check(jsVal.ok && jsVal.value === -3, `§5b JS check_ops("", -7, 3, [10,20]) expected -3, got ${JSON.stringify(jsVal)}`);

      const runArgs = JSON.stringify([
        { k: "Text", v: "" },
        { k: "Int", v: -7 },
        { k: "Int", v: 3 },
        { k: "Array", v: [{ k: "Int", v: 10 }, { k: "Int", v: 20 }] },
      ]);
      const rr = runCmd(bin, ["run", proj, "--fn", "App.Intr.check_ops", "--args", runArgs, "--json"]);
      check(rr.status === 0, `§5b tautc run failed: ${rr.stdout}\n${rr.stderr}`);
      const rj = JSON.parse(rr.stdout.trim()) as { status: string; value?: { k?: string; v?: string | number } };
      check(rj.status === "ok" && rj.value?.k === "Int" && String(rj.value?.v) === "-3", `§5b interp parity mismatch: ${rr.stdout}`);

      // 5c. C99 `Array.set` compiles cleanly now that `intrinsics.blood` marks `ArraySet.c99_supported = true`!
      const cProj = mkTmp("taut_p6a_cset_");
      writeProjFile(
        cProj,
        "src/App/CSet.tt",
        `module App.CSet
level L1
realm shared
import Core.Array

pub export fn replace0(xs: Array(Int), v: Int) -> Array(Int) = Array.set(xs, 0, value: v)
`,
      );
      const bc = runCmd(bin, ["build", "--c", "--no-cache", cProj, "--out", cOut]);
      check(bc.status === 0, `§5c C99 Array.set build must succeed now: ${bc.stdout}\n${bc.stderr}`);

      console.log(`  [§5] IntrinsicId parity (JS, interp, L3 bare Proved, C99 Array.set, ${engine}): OK`);
    }

    console.log(`\nPASS: diff_phase6a (${engine}, ${checks} checks)`);
  } finally {
    for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
