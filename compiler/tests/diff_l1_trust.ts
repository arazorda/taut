/**
 * Taut Phase 1 — L1 Trust Surfaces Integration Suite (`diff_l1_trust.ts`)
 *
 * Covers Commit 48 (`#374`, `#375`, `#376`, `#378`):
 *   1. `Secret(a)`: `Secret.wrap` / `Secret.expose` audit log, banned from `Eq`/`Ord`/`Hash`/`Debug`,
 *      banned from `Debug.show` (incl. nested `Struct`/`Tuple`/`Adt`), banned from `export fn` `fails`
 *      errors (`SecretInError`), banned from implicit coercion `Secret(Text) -> Text`.
 *   2. `StaticText` & closed typed sinks (`Sql.query`, `Url.parse_literal`, `ClassList.of`,
 *      `Html.trusted`, `Shell.arg`): literal, `\\` multiline, `lit ++ lit`, `if`/`match` of literals
 *      accepted; dynamic `Text`, `lit ++ dyn`, mixed branches rejected (`DynamicSinkText`);
 *      literal validators reject `javascript:`, `<script>`, `${...}`, `; rm -rf`.
 *   3. `Schema(a, rd, re)` & OpenAPI 3.1: concrete default caps (`32` / `250_000` / `32 MiB` /
 *      `1_000_000` / `2^24`), `@version(n)`, `Json.decode_string` / `Decimal.decimal_string_schema`,
 *      OpenAPI 3.1 JSON on `Billing.Ledger` & `Inventory.Reserve`, `Secret` `writeOnly`/`x-taut-secret`.
 *   4. `foreign npm` / `foreign fn`: independent `access write` (`Write` only) vs `idempotent false`
 *      (`NonIdempotent` only), transitive propagation across wrappers & closures, `Schedule.retry`
 *      gate (`RetryNonIdempotent` vs `access write` + `idempotent true`), `status approved` rejected
 *      (`ForeignStatusInSource`), invalid non-`Schema` `encode`/`decode` rejected (`InvalidForeignClause`).
 *
 * Usage:
 *   bun run compiler/tests/diff_l1_trust.ts <path-to-tautc>
 *   node compiler/tests/diff_l1_trust.ts <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const CORES_DIR = resolve(REPO_ROOT, "phase0/0b-verify/cores");

interface L1Diag {
  code: string;
  file: string;
  line: number;
  col: number;
  message: string;
}

interface L1Caps {
  max_depth: number;
  max_nodes: number;
  max_bytes: number;
  max_array_len: number;
  max_str_utf16: number;
}

interface L1Module {
  name: string;
  fn_effects: { name: string; uses: string[] }[];
  fn_fails: { name: string; fails: string[] }[];
  secret_exposures: { fn_name: string; line: number; col: number; target_type: string }[];
  ffi_bindings: {
    name: string;
    access: string;
    idempotent: boolean;
    via: string;
    cancel: string;
    retains: string;
    encode: string;
    decode: string;
    timeout: string;
    uses: string[];
    has_status_clause: boolean;
  }[];
  caps: L1Caps;
}

interface L1Result {
  ok: boolean;
  diagnostics: L1Diag[];
  modules: L1Module[];
}

interface L1Case {
  id: string;
  mode: "l1" | "openapi";
  src: string;
  check: (res: unknown) => string | null;
}

function runSub(
  binPath: string,
  subcmd: "__diff-l1" | "__openapi",
  src: string,
): { ok: true; json: unknown } | { ok: false; err: string } {
  const p = spawnSync(binPath, [subcmd, "--stdin"], {
    input: src,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (p.error) return { ok: false, err: `spawn error: ${p.error.message}` };
  if (p.status !== 0) return { ok: false, err: `exit ${p.status}: ${(p.stderr || p.stdout).trim()}` };
  try {
    return { ok: true, json: JSON.parse(p.stdout.trim()) };
  } catch (e) {
    return { ok: false, err: `invalid JSON: ${p.stdout.slice(0, 240)} (${String(e)})` };
  }
}

function expectOk(fn?: (r: L1Result, m: L1Module) => string | null): (raw: unknown) => string | null {
  return (raw) => {
    const r = raw as L1Result;
    if (!r.ok) return `expected ok=true, got ${JSON.stringify(r.diagnostics)}`;
    const m = r.modules[0];
    if (!m) return `expected module entry, got []`;
    return fn ? fn(r, m) : null;
  };
}

function expectErr(code: string): (raw: unknown) => string | null {
  return (raw) => {
    const r = raw as L1Result;
    if (r.ok) return `expected ok=false (${code}), got ok=true`;
    if (!r.diagnostics.some((d) => d.code === code)) {
      return `expected code ${code}, got ${JSON.stringify(r.diagnostics.map((d) => ({ code: d.code, msg: d.message })))}`;
    }
    return null;
  };
}

function hasUses(m: L1Module, fnName: string, want: string[]): string | null {
  const ent = m.fn_effects.find((f) => f.name === fnName);
  if (!ent) return `fn_effects missing '${fnName}'`;
  const got = [...ent.uses].sort();
  const exp = [...want].sort();
  if (JSON.stringify(got) !== JSON.stringify(exp)) {
    return `fn_effects['${fnName}']: expected ${JSON.stringify(exp)}, got ${JSON.stringify(got)}`;
  }
  return null;
}

function checkDefaultCaps(caps: L1Caps): string | null {
  if (
    caps.max_depth !== 32 ||
    caps.max_nodes !== 250_000 ||
    caps.max_bytes !== 33_554_432 ||
    caps.max_array_len !== 1_000_000 ||
    caps.max_str_utf16 !== 16_777_216
  ) {
    return `unexpected default caps: ${JSON.stringify(caps)}`;
  }
  return null;
}

const H1 = "module Test.L1\nlevel L1\nrealm server\n";

function buildCases(): L1Case[] {
  const cases: L1Case[] = [];
  const add = (id: string, src: string, check: (raw: unknown) => string | null, mode: "l1" | "openapi" = "l1") => {
    cases.push({ id, mode, src, check });
  };

  // --- 1. Secret(a) Isolation, Redaction & Audit ---
  add(
    "secret/wrap-and-expose-audited",
    `${H1}
pub fn use_key(raw: Text) -> Text = {
  let s: Secret(Text) = Secret.wrap(raw)
  Secret.expose(s)
}
`,
    expectOk((_r, m) => {
      if (m.secret_exposures.length !== 1) {
        return `expected 1 secret_exposure, got ${JSON.stringify(m.secret_exposures)}`;
      }
      if (m.secret_exposures[0]!.fn_name !== "use_key") {
        return `expected exposure in use_key, got ${JSON.stringify(m.secret_exposures[0])}`;
      }
      return checkDefaultCaps(m.caps);
    }),
  );

  add(
    "secret/implicit-coerce-forbidden",
    `${H1}
pub fn bad(s: Secret(Text)) -> Text = {
  s
}
`,
    expectErr("TypeMismatch"),
  );

  add(
    "secret/eq-forbidden",
    `${H1}
pub fn bad(a: Secret(Text), b: Secret(Text)) -> Bool = {
  a == b
}
`,
    expectErr("NonEqType"),
  );

  add(
    "secret/ord-forbidden",
    `${H1}
pub fn bad(a: Secret(Int), b: Secret(Int)) -> Bool = {
  a < b
}
`,
    expectErr("NonOrdType"),
  );

  add(
    "secret/debug-show-direct-forbidden",
    `${H1}
pub fn bad(s: Secret(Text)) -> Text = {
  Debug.show(s)
}
`,
    expectErr("SecretLeak"),
  );

  add(
    "secret/debug-show-struct-forbidden",
    `${H1}
pub struct Creds {
  user: Text,
  token: Secret(Text),
}
pub fn bad(c: Creds) -> Text = {
  Debug.show(c)
}
`,
    expectErr("SecretLeak"),
  );

  add(
    "secret/debug-show-tuple-forbidden",
    `${H1}
pub fn bad(p: (Text, Secret(Text))) -> Text = {
  Debug.show(p)
}
`,
    expectErr("SecretLeak"),
  );

  add(
    "secret/debug-show-adt-forbidden",
    `${H1}
pub type Payload =
  | Empty
  | Key(Secret(Text))
pub fn bad(p: Payload) -> Text = {
  Debug.show(p)
}
`,
    expectErr("SecretLeak"),
  );

  add(
    "secret/in-export-fn-error-forbidden",
    `${H1}
pub error AuthErr =
  | BadKey { key: Secret(Text) }
pub export fn login(k: Secret(Text)) -> Int fails AuthErr = {
  fail BadKey { key: k }
}
`,
    expectErr("SecretInError"),
  );

  // --- 2. StaticText & Closed Typed Sinks ---
  add(
    "static/sql-literal-ok",
    `${H1}
pub fn q() -> StaticText = {
  Sql.query("SELECT id FROM orders WHERE active = true")
}
`,
    expectOk(),
  );

  add(
    "static/sql-multiline-literal-ok",
    `${H1}
pub fn q() -> StaticText = {
  Sql.query(
    \\\\SELECT id, total
    \\\\FROM orders
    ,
  )
}
`,
    expectOk(),
  );

  add(
    "static/sql-concat-and-branch-literals-ok",
    `${H1}
pub fn q(asc: Bool) -> StaticText = {
  let order: StaticText = if asc { "ASC" } else { "DESC" }
  Sql.query("SELECT id FROM orders ORDER BY id " ++ order)
}
`,
    expectOk(),
  );

  add(
    "static/sql-match-literals-ok",
    `${H1}
pub fn q(k: Bool) -> StaticText = {
  let col = match k {
    true => "id",
    false => "created_at",
  }
  Sql.query("SELECT " ++ col ++ " FROM orders")
}
`,
    expectOk(),
  );

  add(
    "static/sql-dynamic-param-rejected",
    `${H1}
pub fn bad(table: Text) -> StaticText = {
  Sql.query(table)
}
`,
    expectErr("DynamicSinkText"),
  );

  add(
    "static/sql-concat-dynamic-rejected",
    `${H1}
pub fn bad(where_sql: Text) -> StaticText = {
  Sql.query("SELECT * FROM users WHERE " ++ where_sql)
}
`,
    expectErr("DynamicSinkText"),
  );

  add(
    "static/sql-mixed-branch-rejected",
    `${H1}
pub fn bad(flag: Bool, dyn: Text) -> StaticText = {
  let s = if flag { "SELECT 1" } else { dyn }
  Sql.query(s)
}
`,
    expectErr("DynamicSinkText"),
  );

  add(
    "static/sql-placeholder-rejected",
    `${H1}
pub fn bad() -> StaticText = {
  Sql.query("SELECT * FROM users WHERE name = '\${name}'")
}
`,
    expectErr("DynamicSinkText"),
  );

  add(
    "static/url-https-ok",
    `${H1}
pub fn u() -> StaticText = {
  Url.parse_literal("https://example.com/api")
}
`,
    expectOk(),
  );

  add(
    "static/url-javascript-rejected",
    `${H1}
pub fn bad() -> StaticText = {
  Url.parse_literal("javascript:alert(1)")
}
`,
    expectErr("DynamicSinkText"),
  );

  add(
    "static/html-safe-ok",
    `${H1}
pub fn h() -> StaticText = {
  Html.trusted("<p>Hello world</p>")
}
`,
    expectOk(),
  );

  add(
    "static/html-script-rejected",
    `${H1}
pub fn bad() -> StaticText = {
  Html.trusted("<script>alert(1)</script>")
}
`,
    expectErr("DynamicSinkText"),
  );

  add(
    "static/classlist-ok",
    `${H1}
pub fn c() -> StaticText = {
  ClassList.of("flex items-center gap-2")
}
`,
    expectOk(),
  );

  add(
    "static/shell-safe-ok",
    `${H1}
pub fn s() -> StaticText = {
  Shell.arg("--verbose")
}
`,
    expectOk(),
  );

  add(
    "static/shell-injection-rejected",
    `${H1}
pub fn bad() -> StaticText = {
  Shell.arg("ok; rm -rf /")
}
`,
    expectErr("DynamicSinkText"),
  );

  // --- 3. Schema(a, rd, re) & OpenAPI 3.1 ---
  add(
    "schema/version-and-json-decode-ok",
    `${H1}
@version(2)
pub struct OrderReq {
  amount: Decimal53(2),
}
pub fn decode_order(s: Schema(OrderReq, Text, Text), raw: Text) -> OrderReq = {
  Json.decode_string(s, raw)
}
`,
    expectOk((_r, m) => checkDefaultCaps(m.caps)),
  );

  add(
    "schema/decimal-string-schema-ok",
    `${H1}
pub fn dec_schema() -> Schema(Decimal53(2), Text, Text) = {
  Decimal.decimal_string_schema(2)
}
`,
    expectOk(),
  );

  add(
    "schema/invalid-version-zero-rejected",
    `${H1}
@version(0)
pub struct Bad {
  x: Int,
}
`,
    expectErr("InvalidSchema"),
  );

  add(
    "schema/secret-in-schema-rejected",
    `${H1}
pub struct Creds {
  password: Secret(Text),
}
pub fn bad(s: Schema(Creds, Creds, Text)) -> Int = {
  0
}
`,
    expectErr("SecretInSchema"),
  );

  add(
    "openapi/ledger",
    readFileSync(resolve(CORES_DIR, "ledger.tt"), "utf8"),
    (raw) => {
      const doc = raw as Record<string, any>;
      if (doc.openapi !== "3.1.0") return `expected openapi 3.1.0, got ${doc.openapi}`;
      if (!doc["x-taut-caps"] || doc["x-taut-caps"].maxNodes !== 250_000) {
        return `missing/invalid x-taut-caps: ${JSON.stringify(doc["x-taut-caps"])}`;
      }
      if (!doc.paths?.["/Billing.Ledger/transfer"]) {
        return `missing /Billing.Ledger/transfer path: ${JSON.stringify(Object.keys(doc.paths ?? {}))}`;
      }
      const usd = doc.components?.schemas?.["Billing.Ledger.Usd"];
      if (!usd) return `missing Billing.Ledger.Usd schema`;
      if (!usd.pattern && usd.minimum === undefined) {
        return `Usd schema missing pattern/minimum: ${JSON.stringify(usd)}`;
      }
      return null;
    },
    "openapi",
  );

  add(
    "openapi/inventory",
    readFileSync(resolve(CORES_DIR, "inventory.tt"), "utf8"),
    (raw) => {
      const doc = raw as Record<string, any>;
      if (doc.openapi !== "3.1.0") return `expected openapi 3.1.0, got ${doc.openapi}`;
      if (!doc.components?.schemas?.["Inventory.Reserve.StockRow"]) {
        return `missing StockRow schema`;
      }
      return null;
    },
    "openapi",
  );

  add(
    "openapi/secret-redacted",
    `${H1}
pub struct ApiKey {
  label: Text,
  value: Secret(Text),
}
pub export fn save(k: ApiKey) -> Int = {
  0
}
`,
    (raw) => {
      const doc = raw as Record<string, any>;
      const ak = doc.components?.schemas?.["Test.L1.ApiKey"];
      if (!ak?.properties?.value) return `missing ApiKey.properties.value: ${JSON.stringify(doc.components?.schemas)}`;
      const v = ak.properties.value;
      if (v.writeOnly !== true || v["x-taut-secret"] !== true) {
        return `Secret field not marked writeOnly + x-taut-secret: ${JSON.stringify(v)}`;
      }
      return null;
    },
    "openapi",
  );

  // --- 4. Checked FFI (`foreign npm` / `foreign fn`) ---
  add(
    "ffi/access-write-adds-write-only",
    `${H1}
pub cap KvCap in realm server
foreign npm "kv" as Kv
foreign fn Kv.put(k: Text, v: Text) -> Int
  access write
  idempotent true
  uses { KvCap }

pub fn wrap(k: Text, v: Text) -> Int
  uses { KvCap, Write }
= {
  Kv.put(k: k, v: v)
}
`,
    expectOk((_r, m) => {
      const fb = m.ffi_bindings.find((b) => b.name === "Kv.put");
      if (!fb) return `missing ffi_bindings entry Kv.put`;
      if (!fb.uses.includes("Write")) return `Kv.put missing Write: ${JSON.stringify(fb.uses)}`;
      if (fb.uses.includes("NonIdempotent")) return `Kv.put must NOT include NonIdempotent: ${JSON.stringify(fb.uses)}`;
      return hasUses(m, "wrap", ["KvCap", "Write"]);
    }),
  );

  add(
    "ffi/idempotent-false-adds-nonidempotent-only",
    `${H1}
pub cap EvCap in realm server
foreign npm "events" as Ev
foreign fn Ev.emit(topic: Text) -> Int
  access read
  idempotent false
  uses { EvCap }

pub fn wrap(topic: Text) -> Int
  uses { EvCap, NonIdempotent }
= {
  Ev.emit(topic: topic)
}
`,
    expectOk((_r, m) => {
      const fb = m.ffi_bindings.find((b) => b.name === "Ev.emit");
      if (!fb) return `missing ffi_bindings entry Ev.emit`;
      if (!fb.uses.includes("NonIdempotent")) return `Ev.emit missing NonIdempotent`;
      if (fb.uses.includes("Write")) return `Ev.emit must NOT include Write: ${JSON.stringify(fb.uses)}`;
      return hasUses(m, "wrap", ["EvCap", "NonIdempotent"]);
    }),
  );

  add(
    "ffi/transitive-write-missing-rejected",
    `${H1}
pub cap KvCap in realm server
foreign npm "kv" as Kv
foreign fn Kv.put(k: Text) -> Int
  access write
  idempotent true
  uses { KvCap }

pub fn wrap(k: Text) -> Int
  uses { KvCap }
= {
  Kv.put(k: k)
}
`,
    expectErr("MissingCapability"),
  );

  add(
    "ffi/schedule-retry-rejects-nonidempotent",
    `${H1}
pub cap StripeCap in realm server
foreign npm "stripe" as Stripe
foreign fn Stripe.charge(amount: Int) -> Int
  access write
  idempotent false
  uses { StripeCap }

pub fn bad(amount: Int) -> Int
  uses { StripeCap, Write, NonIdempotent }
= {
  Schedule.retry(fn() => Stripe.charge(amount: amount))
}
`,
    expectErr("RetryNonIdempotent"),
  );

  add(
    "ffi/schedule-retry-accepts-write-idempotent-true",
    `${H1}
pub cap StripeCap in realm server
foreign npm "stripe" as Stripe
foreign fn Stripe.put_key(k: Text) -> Int
  access write
  idempotent true
  uses { StripeCap }

pub fn ok(k: Text) -> Int
  uses { StripeCap, Write }
= {
  Schedule.retry(fn() => Stripe.put_key(k: k))
}
`,
    expectOk(),
  );

  add(
    "ffi/status-clause-in-source-rejected",
    `${H1}
pub cap StripeCap in realm server
foreign npm "stripe" as Stripe
foreign fn Stripe.charge(amount: Int) -> Int
  status approved
  uses { StripeCap }
`,
    expectErr("ForeignStatusInSource"),
  );

  add(
    "ffi/encode-non-schema-rejected",
    `${H1}
pub cap StripeCap in realm server
foreign npm "stripe" as Stripe
pub let not_a_schema: Int = 42
foreign fn Stripe.charge(amount: Int) -> Int
  encode not_a_schema
  uses { StripeCap }
`,
    expectErr("InvalidForeignClause"),
  );

  // --- 5. `#384` Adversarial L1 Bypass Regression Cases ---
  add(
    "static/sink-let-bypass-html-rejected",
    `${H1}
pub fn bad() -> StaticText = {
  let x = "<script>alert(1)</script>"
  Html.trusted(x)
}
`,
    expectErr("DynamicSinkText"),
  );

  add(
    "static/sink-if-bypass-url-rejected",
    `${H1}
pub fn bad(c: Bool) -> StaticText = {
  let u = if c { "javascript:alert(1)" } else { "https://ok.com" }
  Url.parse_literal(u)
}
`,
    expectErr("DynamicSinkText"),
  );

  add(
    "static/sink-concat-depth18-html-rejected",
    `${H1}
pub fn bad() -> StaticText = {
  Html.trusted(${'"" ++ '.repeat(18)}"<script>alert(1)</script>")
}
`,
    expectErr("DynamicSinkText"),
  );

  add(
    "static/sink-sql-secret-param-rejected",
    `${H1}
pub fn bad(pw: Secret(Text)) -> StaticText = {
  Sql.query("SELECT 1", pw)
}
`,
    (raw) => {
      const r = raw as L1Result;
      if (r.ok) return `expected ok=false, got ok=true`;
      return null;
    },
  );

  add(
    "static/sink-sql-int-param-rejected",
    `${H1}
pub fn bad() -> StaticText = {
  Sql.query("SELECT 1", 42)
}
`,
    (raw) => {
      const r = raw as L1Result;
      if (r.ok) return `expected ok=false, got ok=true`;
      return null;
    },
  );

  add(
    "static/sink-slash-event-html-rejected",
    `${H1}
pub fn bad() -> StaticText = {
  Html.trusted("<img/onerror=alert(1)>")
}
`,
    expectErr("DynamicSinkText"),
  );

  add(
    "static/sink-url-backslash-rejected",
    `${H1}
pub fn bad() -> StaticText = {
  Url.parse_literal("/\\\\evil.com")
}
`,
    expectErr("DynamicSinkText"),
  );

  add(
    "ffi/encode-unannotated-int-rejected",
    `${H1}
pub cap EvCap in realm server
foreign npm "events" as Ev
let not_schema = 42
foreign fn Ev.send() -> Int
  encode not_schema
  uses { EvCap }
`,
    expectErr("InvalidForeignClause"),
  );

  add(
    "ffi/schedule-retry-fn-param-nonidempotent-rejected",
    `${H1}
pub fn bad(cb: fn() -> Int uses { NonIdempotent }) -> Int
  uses { NonIdempotent }
= {
  Schedule.retry(fn() => cb())
}
`,
    expectErr("RetryNonIdempotent"),
  );

  add(
    "schema/decimal-string-schema-bad-scale-rejected",
    `${H1}
pub fn bad() -> Schema(Decimal53(2), Text, Text) = {
  Decimal.decimal_string_schema(9)
}
`,
    (raw) => {
      const r = raw as L1Result;
      if (r.ok) return `expected ok=false, got ok=true`;
      return null;
    },
  );

  add(
    "ffi/schedule-retry-piped-nonidempotent-rejected",
    `${H1}
pub cap EvCap in realm server
foreign npm "events" as Ev
foreign fn Ev.send() -> Int
  idempotent false
  uses { EvCap }
pub fn bad() -> Int
  uses { EvCap, NonIdempotent }
= {
  (fn() => Ev.send()) |> Schedule.retry
}
`,
    expectErr("RetryNonIdempotent"),
  );

  // --- 5. Commit 59 Neon Gate #3 Sink & FFI Soundness Regressions ---
  const sinkBypass = (id: string, expr: string) =>
    add(
      id,
      `${H1}
pub fn bad() -> StaticText = {
  ${expr}
}
`,
      (raw) => {
        const r = raw as L1Result;
        if (r.ok) return `expected sink bypass rejection, got ok=true`;
        return null;
      },
    );

  sinkBypass("sink/html-reject-iframe-srcdoc", `Html.trusted("<iframe srcdoc='x'></iframe>")`);
  sinkBypass("sink/html-reject-object-data", `Html.trusted("<object data='data:text/html,hi'></object>")`);
  sinkBypass("sink/html-reject-entity-js", `Html.trusted("<a href='&#106;avascript:alert(1)'>x</a>")`);
  sinkBypass("sink/html-reject-svg-animate", `Html.trusted("<svg><animate onbegin='x' /></svg>")`);
  sinkBypass("sink/url-reject-trailing-crlf", `Url.parse_literal("https://example.com\\r\\n")`);
  sinkBypass("sink/shell-reject-redirect", `Shell.arg("> /etc/passwd")`);
  sinkBypass("sink/shell-reject-ifs-expansion", `Shell.arg("\${IFS}id")`);

  add(
    "ffi/omitted-idempotent-fails-closed-nonidempotent",
    `${H1}
pub cap EvCap in realm server
foreign npm "events" as Ev
foreign fn Ev.fire() -> Int
  access read
  uses { EvCap }
pub fn bad() -> Int
  uses { EvCap }
= {
  Ev.fire()
}
`,
    expectErr("MissingCapability"),
  );

  add(
    "ffi/piped-array-map-where-enforces-uses",
    `${H1}
import Core.Array
pub cap Log in realm server
fn log_id(x: a) -> a uses { Log } = { x }
pub fn bad(xs: Array(Int)) -> Array(Int)
  uses {}
= {
  xs |> Array.map(fn(x) => log_id(x: x))
}
`,
    (raw) => {
      const r = raw as L1Result;
      if (r.ok) return `expected missing capability rejection on piped Array.map where fn, got ok=true`;
      return null;
    },
  );

  add(
    "ffi/hof-schedule-retry-nonidempotent-rejected",
    `${H1}
import Core.Array
pub cap EvCap in realm server
foreign npm "events" as Ev
foreign fn Ev.send(x: Int) -> Int
  idempotent false
  uses { EvCap }
pub fn bad(xs: Array(Int)) -> Array(Int)
  uses { EvCap, NonIdempotent }
= {
  Schedule.retry(fn() => Array.map(xs, fn(x) => Ev.send(x: x)))
}
`,
    expectErr("RetryNonIdempotent"),
  );

  return cases;
}

function main(): void {
  const args = process.argv.slice(2);
  let binPath: string | null = null;
  for (const a of args) {
    if (!binPath) binPath = a;
    else throw new Error(`Unexpected argument: ${a}`);
  }
  if (!binPath) {
    console.error("Usage: bun run compiler/tests/diff_l1_trust.ts <path-to-tautc>");
    process.exit(2);
  }

  const cases = buildCases();
  const started = performance.now();
  let failures = 0;

  for (const tc of cases) {
    const sub = tc.mode === "openapi" ? "__openapi" : "__diff-l1";
    const r = runSub(binPath, sub, tc.src);
    if (!r.ok) {
      console.error(`RUN FAIL [${tc.id}]: ${r.err}`);
      failures++;
      continue;
    }
    const err = tc.check(r.json);
    if (err !== null) {
      console.error(`FAIL [${tc.id}]: ${err}`);
      failures++;
    }
  }

  const elapsedMs = performance.now() - started;
  if (failures > 0) {
    console.error(`FAIL: ${failures}/${cases.length} L1 trust cases failed (${elapsedMs.toFixed(1)} ms)`);
    process.exit(1);
  }
  console.log(
    JSON.stringify(
      {
        status: "PASS",
        totalCases: cases.length,
        elapsedMs: Number(elapsedMs.toFixed(1)),
      },
      null,
      2,
    ),
  );
}

main();
