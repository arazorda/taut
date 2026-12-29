/**
 * Taut GAP-025 — `Std.Config.load` + `LiveConfig` Real OS Environment Verification
 * Dual-Runtime Verification Suite (`diff_gap_025_config.ts`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_gap_025_config.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gap_025_config.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");
const BUILD_MANIFEST_SCRIPT = resolve(STD_DIR, "build_manifest.ts");

interface CmdResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

let passed = 0;
let failed = 0;

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
}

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

function runBin(bin: string, args: string[], cwd?: string): CmdResult {
  const r = spawnSync(bin, args, {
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

function withProcessEnv(
  patch: Record<string, string | undefined>,
  fn: () => void,
): void {
  const saved = new Map<string, string | undefined>();
  for (const k of Object.keys(patch)) {
    saved.set(k, Object.hasOwn(process.env, k) ? process.env[k] : undefined);
    const v = patch[k];
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
  try {
    fn();
  } finally {
    for (const [k, old] of saved.entries()) {
      if (old === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = old;
      }
    }
  }
}

async function main(): Promise<void> {
  const bin = parseBin();
  const engine =
    typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  console.log(`=== GAP-025 Std.Config LiveConfig Real Env Suite (${engine}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  try {
    // Work seamlessly both pre-repin (via temp std copy + --allow-unpinned-std) and post-repin.
    const stdCheck = runBin(process.execPath, [BUILD_MANIFEST_SCRIPT, "--check"]);
    let stdFlags: string[] = ["--std-dir", STD_DIR];
    if (stdCheck.status !== 0) {
      const tmpStd = mkTmp("taut_gap025_std_");
      cpSync(STD_DIR, tmpStd, { recursive: true });
      const gen = runBin(process.execPath, [BUILD_MANIFEST_SCRIPT, "--dir", tmpStd]);
      check(gen.status === 0, `build_manifest --dir failed: ${gen.stdout}\n${gen.stderr}`);
      stdFlags = ["--std-dir", tmpStd, "--allow-unpinned-std"];
    }

    const proj = mkTmp("taut_gap025_");
    const outDir = join(proj, "out");

    writeProjFile(
      proj,
      "src/P/Server.tt",
      `module P.Server
level L1
realm server

import Core.Array
import Core.Map
import Core.Option
import Core.Outcome
import Core.Text
import Std.Config
import Std.Host.Server

pub domain Port = Int in 1..=65535

pub struct Env {
  port: Option(Int),
  host: Option(Text),
  database_url: Option(Secret(Text)),
}

pub struct TypedEnv {
  port: Option(Port),
  debug: Option(Bool),
  rate: Option(Float64),
  secret_pin: Option(Secret(Int)),
  nested_opt: Option(Option(Int)),
}

pub struct RequiredCfg {
  app_name: Text,
  port: Int,
  enabled: Bool,
  secret_token: Secret(Text),
}

pub struct Wrap {
  env: Core.Map.Map(Text, Text),
}

-- Exact remote2/src/P/Server.tt env_port() repro!
pub export fn env_port() -> Int
  uses { Host }
= match with_layer(Std.Host.Server.LiveClock, fn() => with_layer(Std.Config.LiveConfig, fn() => Std.Config.load(schema: Env.config_schema))) {
  Ok(e) => match e.port {
    Some(p) => p,
    None => -1,
  },
  Fail(Std.Config.ConfigError.ValidationFailed(_)) => -2,
  Fail(Std.Config.ConfigError.InvalidSchema) => -3,
  Fail(Std.Config.ConfigError.InvalidSource) => -4,
}

pub export fn load_env_live() -> Env
  fails Std.Config.ConfigError
  uses { Host }
= with_layer(Std.Config.LiveConfig, fn() => Std.Config.load_or_fail(schema: Env.config_schema)?)

pub export fn load_env_live_summary() -> (Int, Text, Int, Text)
  fails Std.Config.ConfigError
  uses { Host }
= with_layer(Std.Config.LiveConfig, fn() => {
  let e = Std.Config.load_or_fail(schema: Env.config_schema)?
  let p = match e.port { Some(v) => v, None => -1 }
  let h = match e.host { Some(v) => v, None => "<none>" }
  let db_len = match e.database_url { Some(s) => Text.utf16_len(Secret.expose(s)), None => -1 }
  let db_tag = match e.database_url { Some(_) => "some", None => "none" }
  (p, h, db_len, db_tag)
})

pub export fn load_env_sim_summary() -> (Int, Text, Int)
  fails Std.Config.ConfigError
= with_layer(Std.Config.SimConfig, fn() => {
  let e = Std.Config.load_or_fail(schema: Env.config_schema)?
  let p = match e.port { Some(v) => v, None => -1 }
  let h = match e.host { Some(v) => v, None => "<none>" }
  let db_len = match e.database_url { Some(s) => Text.utf16_len(Secret.expose(s)), None => -1 }
  (p, h, db_len)
})

pub export fn load_typed_live() -> (Int, Text, Float64, Int, Text)
  fails Std.Config.ConfigError
  uses { Host }
= with_layer(Std.Config.LiveConfig, fn() => {
  let e = Std.Config.load_or_fail(schema: TypedEnv.config_schema)?
  let p = match e.port { Some(v) => Port.to_int(v), None => -1 }
  let d = match e.debug { Some(true) => "true", Some(false) => "false", None => "none" }
  let r = match e.rate { Some(v) => v, None => -1.0 }
  let sp = match e.secret_pin { Some(s) => Secret.expose(s), None => -1 }
  let no = match e.nested_opt {
    None => "none",
    Some(None) => "some_none",
    Some(Some(_)) => "some_some",
  }
  (p, d, r, sp, no)
})

pub export fn load_required_live() -> (Text, Int, Bool, Int)
  fails Std.Config.ConfigError
  uses { Host }
= with_layer(Std.Config.LiveConfig, fn() => {
  let c = Std.Config.load_or_fail(schema: RequiredCfg.config_schema)?
  (c.app_name, c.port, c.enabled, Text.utf16_len(Secret.expose(c.secret_token)))
})

pub export fn decode_env_json(raw: Text) -> (Int, Text, Text)
  fails Std.Config.ConfigError
= match Std.Config.decode_json(schema: Env.config_schema, raw_json: raw) {
  Ok(e) => {
    let p = match e.port { Some(v) => v, None => -1 }
    let h = match e.host { Some(v) => v, None => "<none>" }
    let db = match e.database_url { Some(_) => "some", None => "none" }
    (p, h, db)
  },
  Fail(err) => fail err,
}

pub export fn decode_required_json(raw: Text) -> (Text, Int, Bool)
  fails Std.Config.ConfigError
= match Std.Config.decode_json(schema: RequiredCfg.config_schema, raw_json: raw) {
  Ok(c) => (c.app_name, c.port, c.enabled),
  Fail(err) => fail err,
}

-- Snapshot helper verifying LiveConfig.snapshot_json() stays a clean JSON object string
pub export fn raw_live_snapshot() -> Text
  uses { Host }
= with_layer(Std.Config.LiveConfig, fn() => Std.Config.Config.snapshot_json())
`,
    );

    const chk = runBin(bin, [...stdFlags, "check", "--json", proj]);
    check(chk.status === 0, `check failed: ${chk.stdout}\n${chk.stderr}`);
    const bld = runBin(bin, [
      ...stdFlags,
      "build",
      "--js",
      "--no-cache",
      proj,
      "--out",
      outDir,
    ]);
    check(bld.status === 0, `build failed: ${bld.stdout}\n${bld.stderr}`);
    assert(bld.status === 0, "Cannot continue without successful JS build");

    cpSync(join(STD_DIR, "runtime/_taut_services.mjs"), join(outDir, "_taut_services.mjs"));

    const mod = await import(pathToFileURL(join(outDir, "P.Server.mjs")).href);
    const svc = await import(pathToFileURL(join(outDir, "_taut_services.mjs")).href);

    // -------------------------------------------------------------------------
    // §1. Exact `remote2/src/P/Server.tt` `env_port()` repro against REAL `process.env`
    // -------------------------------------------------------------------------
    {
      svc.setLiveEnv(null); // Ensure real globalThis.process.env is used!
      check(typeof process.env.PATH === "string" && process.env.PATH.length > 0, "§1 ambient process.env.PATH exists");

      // 1a. Missing PORT in real ambient OS env -> Option.None -> env_port() returns -1 (NOT -2!)
      withProcessEnv(
        {
          port: undefined,
          PORT: undefined,
          host: undefined,
          HOST: undefined,
          database_url: undefined,
          DATABASE_URL: undefined,
          RANDOM_EXTRA: "1",
        },
        () => {
          const rPort = mod.env_port();
          check(
            rPort.ok && rPort.value === -1,
            `§1a env_port() with ambient process.env and unset PORT expected -1, got ${JSON.stringify(rPort)}`,
          );

          const rSum = mod.load_env_live_summary();
          check(
            rSum.ok &&
              rSum.value[0] === -1 &&
              rSum.value[1] === "<none>" &&
              rSum.value[2] === -1 &&
              rSum.value[3] === "none",
            `§1a missing Option fields must decode as None: ${JSON.stringify(rSum)}`,
          );
        },
      );

      // 1b. Uppercase PORT=3000, HOST=127.0.0.1, DATABASE_URL=postgres://... + extra ambient vars
      const DB_URL = "postgres://taut_user:CANARY_DB_SECRET_777@db.internal:5432/spliit";
      withProcessEnv(
        {
          port: undefined,
          PORT: "3000",
          host: undefined,
          HOST: "127.0.0.1",
          database_url: undefined,
          DATABASE_URL: DB_URL,
          RANDOM_EXTRA: "1",
          ANOTHER_UNRELATED_VAR: "hello world",
        },
        () => {
          const rPort = mod.env_port();
          check(
            rPort.ok && rPort.value === 3000,
            `§1b env_port() with PORT=3000 expected 3000, got ${JSON.stringify(rPort)}`,
          );

          const rSum = mod.load_env_live_summary();
          check(
            rSum.ok &&
              rSum.value[0] === 3000 &&
              rSum.value[1] === "127.0.0.1" &&
              rSum.value[2] === DB_URL.length &&
              rSum.value[3] === "some",
            `§1b load_env_live_summary with uppercase env failed: ${JSON.stringify(rSum)}`,
          );

          // Exported facade value MUST redact Option(Secret(Text)) and never leak DB_URL!
          const rFacade = mod.load_env_live();
          const facadeStr = JSON.stringify(rFacade);
          check(
            rFacade.ok && !facadeStr.includes("CANARY_DB_SECRET_777"),
            `§1b exported Env facade must redact Secret(Text): ${facadeStr}`,
          );
        },
      );

      // 1c. Exact field name (`port`) takes precedence over UPPER_SNAKE_CASE (`PORT`)
      withProcessEnv(
        {
          port: "4001",
          PORT: "3000",
          host: "exact.local",
          HOST: "upper.local",
          database_url: undefined,
          DATABASE_URL: undefined,
        },
        () => {
          const rSum = mod.load_env_live_summary();
          check(
            rSum.ok && rSum.value[0] === 4001 && rSum.value[1] === "exact.local",
            `§1c exact field name must take precedence over UPPER_SNAKE_CASE: ${JSON.stringify(rSum)}`,
          );
        },
      );

      // 1d. Invalid PORT=notanumber -> Fail(ValidationFailed(...)) -> env_port() returns -2
      withProcessEnv(
        {
          port: undefined,
          PORT: "notanumber",
          host: undefined,
          HOST: undefined,
          database_url: undefined,
          DATABASE_URL: undefined,
        },
        () => {
          const rPort = mod.env_port();
          check(
            rPort.ok && rPort.value === -2,
            `§1d env_port() with PORT=notanumber expected -2 (ValidationFailed), got ${JSON.stringify(rPort)}`,
          );
          const rLoad = mod.load_env_live();
          check(
            !rLoad.ok && JSON.stringify(rLoad).includes("ValidationFailed"),
            `§1d load_env_live with PORT=notanumber must fail ValidationFailed: ${JSON.stringify(rLoad)}`,
          );
        },
      );

      // 1e. LiveConfig.snapshot_json() returns a clean JSON object string and does NOT
      //     leak envMode into subsequent strict decode_json() calls!
      withProcessEnv({ TAUT_GAP025_PING: "pong_ok" }, () => {
        const snap = mod.raw_live_snapshot();
        check(snap.ok && typeof snap.value === "string", `§1e raw_live_snapshot failed: ${JSON.stringify(snap)}`);
        const parsedSnap = JSON.parse(snap.value) as Record<string, string>;
        check(
          parsedSnap.TAUT_GAP025_PING === "pong_ok",
          `§1e raw_live_snapshot must contain TAUT_GAP025_PING='pong_ok', got ${JSON.stringify(parsedSnap.TAUT_GAP025_PING)}`,
        );
        // Subsequent decode_json with unrelated string must remain strict!
        const rStrict = mod.decode_env_json('{"port": "3000"}');
        check(
          !rStrict.ok && JSON.stringify(rStrict).includes("ValidationFailed"),
          `§1e decode_json after raw snapshot_json must stay strict: ${JSON.stringify(rStrict)}`,
        );
      });

      console.log(`  [§1] Real process.env + remote2 env_port() & snapshot_json() repros (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. Strict Int, Domain(Port), Bool, Float64, Secret(Int) & Nested Option Coercion
    // -------------------------------------------------------------------------
    {
      // 2a. Valid typed env values
      withProcessEnv(
        {
          port: undefined,
          PORT: "8080",
          debug: undefined,
          DEBUG: "true",
          rate: undefined,
          RATE: "3.14",
          secret_pin: undefined,
          SECRET_PIN: "9876",
          nested_opt: undefined,
          NESTED_OPT: undefined,
          EXTRA_AMBIENT: "ignored",
        },
        () => {
          const r = mod.load_typed_live();
          check(
            r.ok &&
              r.value[0] === 8080 &&
              r.value[1] === "true" &&
              r.value[2] === 3.14 &&
              r.value[3] === 9876 &&
              r.value[4] === "none",
            `§2a valid typed coercion failed: ${JSON.stringify(r)}`,
          );
        },
      );

      // 2b. Bool false, negative Float64, scientific Float64, negative Secret(Int), Int53 bounds
      withProcessEnv(
        {
          PORT: "1",
          DEBUG: "false",
          RATE: "-0.25",
          SECRET_PIN: "-42",
          NESTED_OPT: undefined,
        },
        () => {
          const r = mod.load_typed_live();
          check(
            r.ok && r.value[0] === 1 && r.value[1] === "false" && r.value[2] === -0.25 && r.value[3] === -42,
            `§2b bool false / negative float / negative secret int failed: ${JSON.stringify(r)}`,
          );
        },
      );

      // Int53 exact boundary values on Env.port: Option(Int)
      for (const [raw, expected] of [
        ["0", 0],
        ["-42", -42],
        ["9007199254740991", 9007199254740991],
        ["-9007199254740991", -9007199254740991],
      ] as Array<[string, number]>) {
        withProcessEnv({ port: undefined, PORT: raw }, () => {
          const r = mod.env_port();
          check(
            r.ok && r.value === expected,
            `§2b Int53 valid '${raw}' expected ${expected}, got ${JSON.stringify(r)}`,
          );
        });
      }

      // 2c. Strict Int rejections (trailing chars, decimal, empty, whitespace, NaN, Infinity, hex, +sign, >Int53)
      const badInts = [
        "3000abc",
        "3.14",
        "",
        " 3000",
        "3000 ",
        "\t3000",
        "NaN",
        "Infinity",
        "-Infinity",
        "0x10",
        "+3000",
        "1e3",
        "-0",
        "08080",
        "9007199254740992",
        "-9007199254740992",
        "9999999999999999999999",
      ];
      for (const bad of badInts) {
        withProcessEnv({ port: undefined, PORT: bad }, () => {
          const r = mod.env_port();
          check(
            r.ok && r.value === -2,
            `§2c invalid Int '${JSON.stringify(bad)}' MUST fail ValidationFailed (-2), got ${JSON.stringify(r)}`,
          );
        });
      }

      // 2d. Nominal Domain `Port = Int in 1..=65535` range enforcement
      for (const badPort of ["0", "-1", "65536", "99999"]) {
        withProcessEnv(
          { PORT: badPort, DEBUG: undefined, RATE: undefined, SECRET_PIN: undefined },
          () => {
            const r = mod.load_typed_live();
            check(
              !r.ok && JSON.stringify(r).includes("ValidationFailed"),
              `§2d Port domain must reject out-of-range '${badPort}': ${JSON.stringify(r)}`,
            );
          },
        );
      }

      // 2e. Strict Bool rejections
      for (const badBool of ["maybe", "1", "0", "TRUE", "FALSE", "yes", "no", "", " true "]) {
        withProcessEnv(
          { PORT: undefined, DEBUG: badBool, RATE: undefined, SECRET_PIN: undefined },
          () => {
            const r = mod.load_typed_live();
            check(
              !r.ok && JSON.stringify(r).includes("ValidationFailed"),
              `§2e invalid Bool '${JSON.stringify(badBool)}' MUST fail ValidationFailed: ${JSON.stringify(r)}`,
            );
          },
        );
      }

      // 2f. Strict Float64 rejections
      for (const badFloat of ["NaN", "Infinity", "-Infinity", "3.14abc", "", " 1.5 ", "1e999", "+1.5", ".5", "1."]) {
        withProcessEnv(
          { PORT: undefined, DEBUG: undefined, RATE: badFloat, SECRET_PIN: undefined },
          () => {
            const r = mod.load_typed_live();
            check(
              !r.ok && JSON.stringify(r).includes("ValidationFailed"),
              `§2f invalid Float64 '${JSON.stringify(badFloat)}' MUST fail ValidationFailed: ${JSON.stringify(r)}`,
            );
          },
        );
      }

      // 2g. Invalid Option(Secret(Int)) MUST fail with Secret(<redacted>) and NEVER leak raw value!
      const SECRET_BAD = "CANARY_SECRET_BAD_PIN_888";
      withProcessEnv(
        { PORT: undefined, DEBUG: undefined, RATE: undefined, SECRET_PIN: SECRET_BAD },
        () => {
          const r = mod.load_typed_live();
          const s = JSON.stringify(r);
          check(!r.ok && s.includes("ValidationFailed"), `§2g invalid Secret(Int) must fail: ${s}`);
          check(s.includes("Secret(<redacted>)"), `§2g invalid Secret(Int) must redact: ${s}`);
          check(!s.includes(SECRET_BAD), `§2g invalid Secret(Int) MUST NOT leak value: ${s}`);
        },
      );

      console.log(`  [§2] Strict Int/Domain/Bool/Float64/Secret(Int)/NestedOption coercion (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. Required Non-Option Fields + Secret Redaction + SimConfig Env-Style
    // -------------------------------------------------------------------------
    {
      // 3a. Missing required fields fail with ValidationFailed and redact Secret(Text)
      withProcessEnv(
        {
          app_name: undefined,
          APP_NAME: undefined,
          port: undefined,
          PORT: "3000",
          enabled: undefined,
          ENABLED: undefined,
          secret_token: undefined,
          SECRET_TOKEN: undefined,
        },
        () => {
          const r = mod.load_required_live();
          const s = JSON.stringify(r);
          check(!r.ok && s.includes("ValidationFailed"), `§3a missing required fields must fail: ${s}`);
          check(s.includes("app_name") && s.includes("enabled"), `§3a must report missing non-secret fields: ${s}`);
          check(s.includes("Secret(<redacted>)"), `§3a missing Secret field must redact: ${s}`);
          check(!s.includes("secret_token"), `§3a missing Secret field name must be redacted: ${s}`);
        },
      );

      // 3b. All required fields present via UPPER_SNAKE_CASE + extra ambient vars
      const TOK = "tok_live_canary_4242";
      withProcessEnv(
        {
          app_name: undefined,
          APP_NAME: "spliit-api",
          port: undefined,
          PORT: "4000",
          enabled: undefined,
          ENABLED: "true",
          secret_token: undefined,
          SECRET_TOKEN: TOK,
          UNRELATED_FOO: "bar",
        },
        () => {
          const r = mod.load_required_live();
          check(
            r.ok &&
              r.value[0] === "spliit-api" &&
              r.value[1] === 4000 &&
              r.value[2] === true &&
              r.value[3] === TOK.length,
            `§3b required config load via uppercase env failed: ${JSON.stringify(r)}`,
          );
        },
      );

      // 3c. SimConfig also supports env-style uppercase string records + extra vars + missing Option
      svc.setSimConfig({
        PORT: "4567",
        HOST: "sim.internal",
        RANDOM_SIM_EXTRA: "ignored",
      });
      const rSim = mod.load_env_sim_summary();
      check(
        rSim.ok && rSim.value[0] === 4567 && rSim.value[1] === "sim.internal" && rSim.value[2] === -1,
        `§3c SimConfig env-style uppercase + missing Option failed: ${JSON.stringify(rSim)}`,
      );

      console.log(`  [§3] Required field validation, Secret redaction & SimConfig env-style (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. Strict `Std.Config.decode_json` Compatibility
    // -------------------------------------------------------------------------
    {
      // 4a. Missing Option(T) fields in decode_json decode as None
      const rOpt = mod.decode_env_json('{"port": 8080}');
      check(
        rOpt.ok && rOpt.value[0] === 8080 && rOpt.value[1] === "<none>" && rOpt.value[2] === "none",
        `§4a decode_json with missing Option fields expected None: ${JSON.stringify(rOpt)}`,
      );

      // 4b. Explicit decode_json MUST STILL reject unknown extra keys!
      const rExtra = mod.decode_env_json('{"port": 8080, "unknown_extra": 123}');
      check(
        !rExtra.ok && JSON.stringify(rExtra).includes("UnknownField"),
        `§4b strict decode_json MUST reject unknown extra keys: ${JSON.stringify(rExtra)}`,
      );

      // 4c. Explicit decode_json MUST STILL reject string-typed Int (no silent JSON coercion)!
      const rStrInt = mod.decode_env_json('{"port": "8080"}');
      check(
        !rStrInt.ok && JSON.stringify(rStrInt).includes("ValidationFailed"),
        `§4c strict decode_json MUST reject string for Int field: ${JSON.stringify(rStrInt)}`,
      );

      // 4d. Explicit decode_json MUST STILL reject __proto__ prototype pollution!
      const rProto = mod.decode_env_json('{"__proto__": {"polluted": true}, "port": 8080}');
      check(
        !rProto.ok && JSON.stringify(rProto).includes("PrototypePollution"),
        `§4d strict decode_json MUST reject __proto__: ${JSON.stringify(rProto)}`,
      );

      // 4e. Explicit decode_json on required struct with exact valid JSON succeeds
      const rReqOk = mod.decode_required_json(
        '{"app_name":"svc","port":9000,"enabled":false,"secret_token":"s3cr3t"}',
      );
      check(
        rReqOk.ok && rReqOk.value[0] === "svc" && rReqOk.value[1] === 9000 && rReqOk.value[2] === false,
        `§4e strict decode_json valid required struct failed: ${JSON.stringify(rReqOk)}`,
      );

      // 4f. Explicit decode_json on required struct rejects unknown key
      const rReqExtra = mod.decode_required_json(
        '{"app_name":"svc","port":9000,"enabled":false,"secret_token":"s3cr3t","extra":1}',
      );
      check(
        !rReqExtra.ok && JSON.stringify(rReqExtra).includes("UnknownField"),
        `§4f strict decode_json required struct MUST reject unknown key: ${JSON.stringify(rReqExtra)}`,
      );

      // 4g. Astra Round 2 GAP-025 repro (`config-extra.mjs`):
      //     `decode_json` MUST stay 100% pure & strict even immediately after an identical `snapshot_json()`!
      const explicit = '{"port":"3030"}';
      svc.setLiveEnv({ port: "3030" });
      const rBefore = mod.decode_env_json(explicit);
      const rSnap = mod.raw_live_snapshot();
      const rAfter = mod.decode_env_json(explicit);
      const rRepeat = mod.decode_env_json(explicit);
      const rLoad = mod.load_env_live_summary();
      svc.setLiveEnv(null);
      check(
        !rBefore.ok && JSON.stringify(rBefore).includes("ValidationFailed"),
        `§4g decode_json before snapshot_json must reject string port: ${JSON.stringify(rBefore)}`,
      );
      check(
        rSnap.ok && rSnap.value === explicit,
        `§4g raw_live_snapshot must equal explicit JSON: ${JSON.stringify(rSnap)}`,
      );
      check(
        !rAfter.ok && JSON.stringify(rAfter).includes("ValidationFailed"),
        `§4g decode_json immediately after identical snapshot_json MUST STILL reject string port: ${JSON.stringify(rAfter)}`,
      );
      check(
        !rRepeat.ok && JSON.stringify(rRepeat).includes("ValidationFailed"),
        `§4g decode_json repeat must reject string port: ${JSON.stringify(rRepeat)}`,
      );
      check(
        rLoad.ok && rLoad.value[0] === 3030,
        `§4g load_env_live_summary must still coerce env string port=3030: ${JSON.stringify(rLoad)}`,
      );

      // Same purity check for SimConfig!
      svc.setSimConfig({ port: "4040" });
      const rSimLoad = mod.load_env_sim_summary();
      const rSimStrict = mod.decode_env_json('{"port":"4040"}');
      check(
        rSimLoad.ok && rSimLoad.value[0] === 4040,
        `§4g SimConfig load must coerce port=4040: ${JSON.stringify(rSimLoad)}`,
      );
      check(
        !rSimStrict.ok && JSON.stringify(rSimStrict).includes("ValidationFailed"),
        `§4g decode_json after SimConfig load must stay strict: ${JSON.stringify(rSimStrict)}`,
      );

      console.log(`  [§4] Strict decode_json compatibility + snapshot-purity repro (${engine}): OK`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\n=== GAP-025 Config Suite (${engine}): ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
