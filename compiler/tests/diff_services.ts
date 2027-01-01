/** Core.Time, Std.Clock, Std.Random, Std.Config and Std.Crypto, simulated and live. */
import { createHmac, createSign, generateKeyPairSync } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { equal } from "./helpers/equal.ts";
import { check } from "./helpers/harness.ts";
import { build, load, project, refuses } from "./helpers/project.ts";
import { runSimulation } from "../../std/runtime/_taut_sim.mjs";

const out = build(project([`module App.Services
realm server

import Core.Bytes
import Core.Time
import Std.Clock
import Std.Config
import Std.Crypto
import Std.Host.Server
import Std.Random

pub export fn format(ms: Int) -> Text = Core.Time.format_iso_utc(inst: Core.Time.instant_from_ms(epoch_ms: ms))

pub export fn parse(raw: Text) -> Int fails Core.Time.TimeParseError =
  Core.Time.instant_to_ms(t: Core.Time.parse_iso_utc(raw: raw)?)

pub export fn arithmetic(ms: Int) -> (Int, Int, Int) = {
  let long = Core.Time.duration_add(a: Core.Time.hours(n: 1), b: Core.Time.minutes(n: 2))
  let short = Core.Time.duration_add(a: Core.Time.seconds(n: 3), b: Core.Time.ms(n: 45))
  let later = Core.Time.add(t: Core.Time.instant_from_ms(epoch_ms: ms), d: Core.Time.duration_add(a: long, b: short))
  let elapsed = Core.Time.elapsed_since(
    later: Core.Time.mono_from_ms(monotonic_ms: 1450), earlier: Core.Time.mono_from_ms(monotonic_ms: 1000),
  )
  (
    Core.Time.instant_to_ms(t: later),
    Core.Time.instant_to_ms(t: Core.Time.sub(t: later, d: short)),
    Core.Time.duration_to_ms(d: elapsed),
  )
}

fn now() -> Int uses { Std.Clock.Clock } = Core.Time.instant_to_ms(t: Std.Clock.Clock.now())

pub export fn sleeping() -> Array(Int) uses { Async } = with_layer(Std.Clock.SimClock, fn() => {
  let start = now()
  Scope.sleep(150).await
  let middle = now()
  Scope.sleep(250).await
  [start, middle, now()]
})

pub export fn live_clock() -> (Int, Int) uses { Host } = with_layer(Std.Host.Server.LiveClock, fn() => (
  now(),
  Core.Time.mono_to_ms(m: Std.Clock.Clock.monotonic()),
))

pub struct Draw {
  hex: Text,
  v4: Text,
  v7: Text,
  wide: Int,
  single: Int,
}

fn draw() -> Draw fails Std.Random.RandomError uses { Std.Clock.Clock, Std.Random.Random } = Draw {
  hex: Core.Bytes.to_hex(b: Std.Random.Random.bytes(n: 16)?),
  v4: Std.Random.uuid_v4()?,
  v7: Std.Random.uuid_v7_now()?,
  wide: Std.Random.Random.int_range(lo: -50, hi: 50)?,
  single: Std.Random.Random.int_range(lo: 7, hi: 7)?,
}

pub export fn sim_draw() -> Draw fails Std.Random.RandomError =
  with_layer(Std.Clock.SimClock, fn() => with_layer(Std.Random.SimRandom, fn() => draw()?))

pub export fn live_draw() -> Draw fails Std.Random.RandomError uses { Host } =
  with_layer(Std.Host.Server.LiveClock, fn() => with_layer(Std.Host.Server.LiveRandom, fn() => draw()?))

pub export fn empty_range() -> Int fails Std.Random.RandomError =
  with_layer(Std.Random.SimRandom, fn() => Std.Random.Random.int_range(lo: 10, hi: 5)?)

pub struct AppConfig {
  host: Text,
  port: Int,
  debug_mode: Bool,
  api_key: Secret(Text),
}

pub export fn config() -> AppConfig fails Std.Config.ConfigError =
  with_layer(Std.Config.SimConfig, fn() => Std.Config.load_or_fail(schema: AppConfig.config_schema)?)

pub export fn config_key_is(expected: Text) -> Bool fails Std.Config.ConfigError = with_layer(Std.Config.SimConfig, fn() =>
  Secret.expose(Std.Config.load_or_fail(schema: AppConfig.config_schema)?.api_key) == expected)

pub export fn sha256(data: Array(Int)) -> Text uses { Async } = with_layer(Std.Crypto.SimCrypto, fn() =>
  Core.Bytes.to_hex(b: Std.Crypto.sha256(data: Core.Bytes.from_array(data: data)).await))

pub export fn hmac(key: Secret(Core.Bytes.Bytes), data: Array(Int)) -> Text uses { Async } = with_layer(Std.Crypto.SimCrypto, fn() =>
  Core.Bytes.to_hex(b: Std.Crypto.hmac_sha256(key: key, data: Core.Bytes.from_array(data: data)).await))

pub export fn sign(secret: Secret(Core.Bytes.Bytes), payload: Text) -> Text fails Std.Crypto.CryptoError uses { Async } =
  with_layer(Std.Crypto.SimCrypto, fn() => Std.Crypto.sign_jwt_hs256(secret: secret, payload_json: payload).await?)

pub struct Rules {
  hs256: Bool,
  rs256: Bool,
  issuer: Text,
  audience: Text,
}

fn options(rules: Rules) -> Std.Crypto.JwtVerifyOptions = Std.Crypto.JwtVerifyOptions {
  allowed_algs: if rules.hs256 && rules.rs256 {
    [Std.Crypto.JwtAlg.HS256, Std.Crypto.JwtAlg.RS256]
  } else if rules.hs256 {
    [Std.Crypto.JwtAlg.HS256]
  } else if rules.rs256 {
    [Std.Crypto.JwtAlg.RS256]
  } else {
    []
  },
  expected_iss: rules.issuer,
  expected_aud: rules.audience,
  clock_skew_seconds: 0,
}

pub export fn verify_hs256(token: Text, secret: Secret(Core.Bytes.Bytes), rules: Rules) -> Std.Crypto.JwtClaims
  fails Std.Crypto.CryptoError
  uses { Async }
= with_layer(Std.Clock.SimClock, fn() => with_layer(Std.Crypto.SimCrypto, fn() =>
  Std.Crypto.verify_jwt_hs256(token: token, secret: secret, opts: options(rules: rules)).await?))

pub export fn verify_rs256(token: Text, jwk: Text, rules: Rules) -> Std.Crypto.JwtClaims
  fails Std.Crypto.CryptoError
  uses { Async }
= with_layer(Std.Clock.SimClock, fn() => with_layer(Std.Crypto.SimCrypto, fn() =>
  Std.Crypto.verify_jwt_rs256(token: token, public_jwk_json: jwk, opts: options(rules: rules)).await?))

pub export fn verify_jwks(token: Text, rules: Rules) -> Std.Crypto.JwtClaims fails Std.Crypto.CryptoError uses { Async } =
  with_layer(Std.Clock.SimClock, fn() => with_layer(Std.Crypto.SimCrypto, fn() => Std.Crypto.verify_jwt_jwks(
    token: token, jwks_url: Url.parse_literal("https://issuer.test/jwks.json"), cache_ttl_ms: 60000, opts: options(rules: rules),
  ).await?))
`]));
const app = await load(out, "App.Services.mjs");
const internal = await load(out, "_internal/App.Services.mjs");
const services = await load(out, "_taut_services.mjs");

type Result = { ok: true; value: unknown } | { ok: false; error: { kind: string } };
/** The value, or the name of the error. */
const outcome = (result: Result) => result.ok ? result.value : result.error.kind.split(".").at(-1);

// Core.Time.
{
  const instants: Array<[number, string]> = [
    [0, "1970-01-01T00:00:00.000Z"],
    [-1, "1969-12-31T23:59:59.999Z"],
    [951_827_696_789, "2000-02-29T12:34:56.789Z"],
    [1_709_251_199_000, "2024-02-29T23:59:59.000Z"],
    [-62_167_219_200_000, "0000-01-01T00:00:00.000Z"],
    [253_402_300_799_999, "9999-12-31T23:59:59.999Z"],
  ];
  for (const [ms, iso] of instants) equal([outcome(app.format(ms)), outcome(app.parse(iso))], [iso, ms], iso);
  equal(outcome(app.parse("2026-04-15T08:09:10Z")), 1_776_240_550_000, "milliseconds are optional");
  const invalid = [
    "1900-02-29T00:00:00.000Z", "2023-02-29T00:00:00.000Z", "2026-13-01T00:00:00.000Z", "2026-04-31T00:00:00.000Z",
    "2026-04-15T24:00:00.000Z", "2026-04-15T08:09:10+02:00", "2026-04-15 08:09:10Z", "not-a-timestamp",
  ];
  equal(invalid.filter((text) => app.parse(text).ok), [], "invalid times are refused");
  equal(outcome(app.arithmetic(1_000_000)), [1_000_000 + 3_723_045, 1_000_000 + 3_720_000, 450], "durations");
}

// Clock and randomness.
{
  let times: unknown;
  await runSimulation(async (context: unknown) => {
    const unbind = services.bindSimContext(context);
    times = await internal._fn$App_DServices$sleeping$raw(context);
    unbind();
    return true;
  }, { seed: 7, maxSchedules: 1 });
  equal(times, [0, 150, 400], "a simulated clock follows simulated sleeps");
  const [wall, monotonic] = app.live_clock().value;
  check(Math.abs(wall - Date.now()) < 5000 && monotonic >= 0, `live clock: ${wall}, ${monotonic}`);

  const draw = (seed: number) => {
    services.resetAllSimServices({ seed, startMs: 1_710_000_000_000 });
    return app.sim_draw().value;
  };
  const first = draw(1337);
  equal(draw(1337), first, "one seed gives one sequence");
  services.advanceSimClock(5000);
  check(first.v7 < app.sim_draw().value.v7, "a later UUID v7 sorts after an earlier one");
  check(first.hex !== draw(9999).hex, "another seed gives another sequence");
  const live = app.live_draw().value;
  check(live.hex !== app.live_draw().value.hex, "live randomness does not repeat");
  for (const { v4, v7, wide, single } of [first, live]) {
    check(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v4), `UUID v4: ${v4}`);
    check(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v7), `UUID v7: ${v7}`);
    check(wide >= -50 && wide <= 50 && single === 7, `ranges include both bounds: ${wide}, ${single}`);
  }
  equal(outcome(app.empty_range()), "InvalidRange", "an empty range");
}

// Configuration reports every problem at once and never shows a secret.
{
  services.setSimConfig({ host: "db.internal", port: 5432, debug_mode: false, api_key: "CANARY" });
  equal(outcome(app.config_key_is("CANARY")), true, "the program reads the secret");
  equal(app.config().value.api_key, "[REDACTED]", "an export hides the secret");
  services.setSimConfig({ port: "CANARY", debug_mode: "nope" });
  const problems: Array<{ path: string; message: string }> = app.config().error.details[0];
  equal(problems.map(({ path, message }) => `${path}: ${message}`), [
    "host: Missing required field 'host'", "port: Expected Int", "debug_mode: Expected Bool",
    "Secret(<redacted>): Missing required secret field (Secret(<redacted>))",
  ], "every problem");
  services.setSimConfig({ host: 123, port: "bad", debug_mode: true, api_key: "CANARY" });
  check(!JSON.stringify(app.config()).includes("CANARY"), "an error hides the secret");
}

// Hashes: FIPS 180-4 and RFC 4231.
const bytes = (text: string) => [...new TextEncoder().encode(text)];
{
  const digests: Array<[string, string]> = [
    ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
    ["abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"],
  ];
  for (const [text, digest] of digests) equal(outcome(await app.sha256(bytes(text))), digest, `SHA-256 of ${text.length} bytes`);
  const macs: Array<[key: number[], data: number[], mac: string]> = [
    [bytes("Jefe"), bytes("what do ya want for nothing?"), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"],
    [Array(20).fill(0xaa), Array(50).fill(0xdd), "773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe"],
  ];
  for (const [key, data, mac] of macs) equal(outcome(await app.hmac({ data: key }, data)), mac, `HMAC of ${data.length} bytes`);
}

// JSON Web Tokens. Node's crypto signs them.
{
  const NOW = 1_710_000_000, SECRET = "taut-hs256-super-secret-256bit-key!";
  const claims = { sub: "alice", iss: "https://issuer.test", aud: "api", nbf: NOW - 10, exp: NOW + 300 };
  const rules = { hs256: true, rs256: false, issuer: claims.iss, audience: "api" };
  const encode = (text: string) => Buffer.from(text).toString("base64url");
  const token = (header: string, sign: (input: string) => string, payload: object = claims) => {
    const input = `${encode(header)}.${encode(JSON.stringify(payload))}`;
    return `${input}.${sign(input)}`;
  };
  const hs256 = (key: string) => (input: string) => createHmac("sha256", key).update(input).digest("base64url");
  const signed = token(`{"alg":"HS256","typ":"JWT"}`, hs256(SECRET));
  const flipped = signed.replace(/\.(.)([^.]*)$/, (_match, first: string, rest: string) => `.${first === "A" ? "B" : "A"}${rest}`);
  services.resetAllSimServices({ startMs: NOW * 1000 });

  interface Case { name: string; token?: string; key?: string; rules?: Partial<typeof rules>; at?: number; expected: string }
  const cases: Case[] = [
    { name: "alg none", token: token(`{"alg":"none"}`, () => "AAAA"), expected: "AlgorithmNotAllowed" },
    { name: "alg NONE", token: token(`{"alg":"NONE"}`, () => "AAAA"), expected: "AlgorithmNotAllowed" },
    { name: "alg none without a signature", token: token(`{"alg":"none"}`, () => ""), expected: "InvalidToken" },
    { name: "no algorithm allowed", rules: { hs256: false }, expected: "AlgorithmNotAllowed" },
    { name: "a repeated header key", token: token(`{"alg":"HS256","alg":"none"}`, hs256(SECRET)), expected: "InvalidToken" },
    { name: "expired", at: NOW + 301, expected: "TokenExpired" },
    { name: "not valid yet", at: NOW - 100, expected: "TokenNotYetValid" },
    { name: "another audience", rules: { audience: "other" }, expected: "InvalidAudience" },
    { name: "another issuer", rules: { issuer: "https://evil.test" }, expected: "InvalidIssuer" },
    { name: "a changed signature", token: flipped, expected: "InvalidSignature" },
  ];
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "one", alg: "RS256", use: "sig" };
  const rs256 = (input: string) => createSign("RSA-SHA256").update(input).sign(privateKey, "base64url");
  const forged = token(`{"alg":"HS256"}`, hs256(JSON.stringify(jwk)));
  cases.push({ name: "a public key as the shared secret", token: forged, key: JSON.stringify(jwk), expected: "AlgorithmNotAllowed" });
  for (const { name, at = NOW, expected, ...test } of cases) {
    services.setSimClock(at * 1000);
    const result = await app.verify_hs256(test.token ?? signed, { data: bytes(test.key ?? SECRET) }, { ...rules, ...test.rules });
    equal(outcome(result), expected, name);
  }
  services.setSimClock(NOW * 1000);
  const own = await app.sign({ data: bytes(SECRET) }, JSON.stringify({ ...claims, aud: ["web", "api"] }));
  for (const valid of [signed, own.value]) {
    const result = await app.verify_hs256(valid, { data: bytes(SECRET) }, rules);
    equal(result.value?.sub, "alice", "a valid HS256 token");
  }

  const rsa = { ...rules, hs256: false, rs256: true };
  const keyed = (kid: string) => token(`{"alg":"RS256","kid":"${kid}"}`, rs256);
  equal((await app.verify_rs256(keyed("one"), JSON.stringify(jwk), rsa)).value?.sub, "alice", "a valid RS256 token");
  equal(outcome(await app.verify_rs256(keyed("one"), JSON.stringify(jwk), rules)), "AlgorithmNotAllowed", "RS256 is not allowed");
  equal(outcome(await app.verify_rs256(forged, JSON.stringify(jwk), { ...rsa, hs256: true })), "AlgorithmNotAllowed", "HS256 with an RSA key");

  const url = "https://issuer.test/jwks.json";
  const steps: Array<[kid: string, published: string, expected: string, fetches: number]> = [
    ["one", "one", "alice", 1], ["one", "two", "alice", 1], ["two", "two", "alice", 2], ["three", "two", "KeyNotFound", 3],
  ];
  services.clearJwksCache();
  for (const [kid, published, expected, fetches] of steps) {
    services.setSimJwks(url, { keys: [{ ...jwk, kid: published }] });
    const result = await app.verify_jwks(keyed(kid), rsa);
    const subject = result.ok ? result.value.sub : outcome(result);
    equal([subject, services.getJwksFetchCount()], [expected, fetches], `key ${kid} with ${published} published`);
  }
}

const pure = build(project(["module App.Pure\nrealm shared\n\npub export fn negate(b: Bool) -> Bool = !b\n"]));
check(!existsSync(join(pure, "_taut_services.mjs")), "a program without services does not ship their runtime");

refuses(`realm server
import Core.Time
import Std.Clock
import Std.Host.Server
pub struct Settings { key: Secret(Text) }`, [
  ["UnhandledEffect", "pub fn f() -> Core.Time.Instant = with_layer(Std.Host.Server.LiveClock, fn() => Std.Clock.Clock.now())"],
  ["SecretInSchema", "pub fn f() -> Schema(Settings) = Settings.schema"],
  ["InvalidSchema", "pub fn f(raw: Text) -> Settings = Json.decode_string(Settings.config_schema, raw)"],
]);
