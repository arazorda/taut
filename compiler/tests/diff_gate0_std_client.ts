/**
 * Taut Gate 0 Wave A Track 3 — Client-Realm Stdlib Split (RFC-0001 P0-5)
 * & Pure `Std.Ui.{Resource,OpKey,Pending}` Core Data Modules
 * Dual-Runtime Verification Suite (`diff_gate0_std_client.ts`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_gate0_std_client.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gate0_std_client.ts --bin <path-to-tautc>
 */

import { lockContracts } from "./rulesV1.ts";
import { spawnSync } from "node:child_process";
import {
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
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    }
  }
  if (!bin) {
    for (const candidate of [
      "/tmp/tautc-g0-std",
      resolve(__dirname, "../tautc"),
      resolve(__dirname, "../taut_driver"),
    ]) {
      if (existsSync(candidate)) {
        bin = candidate;
        break;
      }
    }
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
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

async function main(): Promise<void> {
  const bin = parseBin();
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  console.log(`=== Gate 0 Track 3: Client-Realm Stdlib & Pure Std.Ui.* Suite (${engine}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  try {
    // -------------------------------------------------------------------------
    // §1. Formatting (`tautc fmt --check`) & Parsing on All 15 Track 3 Modules
    // -------------------------------------------------------------------------
    {
      const track3StdFiles: Array<[string, string, string]> = [
        ["Std/Clock.tt", "Std.Clock", "realm shared"],
        ["Std/Random.tt", "Std.Random", "realm shared"],
        ["Std/Stream.tt", "Std.Stream", "realm shared"],
        ["Std/Channel.tt", "Std.Channel", "realm shared"],
        ["Std/PubSub.tt", "Std.PubSub", "realm shared"],
        ["Std/KeyedFeed.tt", "Std.KeyedFeed", "realm shared"],
        ["Std/Log.tt", "Std.Log", "realm shared"],
        ["Std/Trace.tt", "Std.Trace", "realm shared"],
        ["Std/Metrics.tt", "Std.Metrics", "realm shared"],
        ["Std/Crypto.tt", "Std.Crypto", "realm shared"],
        ["Std/Host/Client.tt", "Std.Host.Client", "realm client"],
        ["Std/Host/Server.tt", "Std.Host.Server", "realm server"],
        ["Std/Ui/Resource.tt", "Std.Ui.Resource", "realm shared"],
        ["Std/Ui/OpKey.tt", "Std.Ui.OpKey", "realm shared"],
        ["Std/Ui/Pending.tt", "Std.Ui.Pending", "realm shared"],
      ];
      for (const [rel, expectedMod, expectedRealm] of track3StdFiles) {
        const abs = join(STD_DIR, rel);
        check(existsSync(abs), `§1 missing ${rel}`);
        const fmt = runBin(bin, ["fmt", "--check", abs]);
        check(fmt.status === 0, `§1 tautc fmt --check failed for ${rel}: ${fmt.stdout}\n${fmt.stderr}`);
        const parsed = runBin(bin, ["--std-dir", STD_DIR, "__diff-parse", abs]);
        check(parsed.status === 0, `§1 parse failed for ${rel}: ${parsed.stdout}\n${parsed.stderr}`);
        const src = readFileSync(abs, "utf8");
        check(src.includes(`module ${expectedMod}`), `§1 ${rel} must declare module ${expectedMod}`);
        check(src.includes(expectedRealm), `§1 ${rel} must declare ${expectedRealm}`);
      }

      // Server-only isolation sanity on Std.Sql & Std.Config
      for (const serverOnly of ["Std/Sql.tt", "Std/Config.tt"]) {
        const src = readFileSync(join(STD_DIR, serverOnly), "utf8");
        check(src.includes("realm server"), `§1 ${serverOnly} MUST remain strictly realm server`);
      }

      console.log(`  [§1] tautc fmt --check & parse on all 15 stdlib modules (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. Negative Realm-Isolation Compile Tests (`Std.Sql`, `Std.Config`,
    //     `Std.Host.Server` in `realm client`; `Std.Host.Client` in `realm server`;
    //     `Host` non-dischargeable via `Std.Host.Client.LiveClock`)
    // -------------------------------------------------------------------------
    {
      const runNeg = (name: string, relPath: string, source: string, expectedCodes: string[]): void => {
        const proj = mkTmp(`taut_g0_neg_${name}_`);
        writeProjFile(proj, relPath, source);
        const r = runBin(bin, ["--std-dir", STD_DIR, "check", "--json", proj]);
        check(r.status !== 0, `§2 negative '${name}' MUST fail tautc check`);
        let codes: string[] = [];
        try {
          const parsed = JSON.parse(r.stdout.trim()) as { diagnostics?: Array<{ code: string }> };
          codes = (parsed.diagnostics ?? []).map((d) => d.code);
        } catch {
          codes = [];
        }
        const matched = expectedCodes.some((c) => codes.includes(c));
        check(
          matched,
          `§2 negative '${name}' expected [${expectedCodes.join(", ")}], got [${codes.join(", ")}]\n${r.stdout}`,
        );
      };

      runNeg(
        "client_imports_sql",
        "src/Ui/BadSql.tt",
        `module Ui.BadSql
realm client
import Std.Sql
pub fn bad() -> Int = 0
`,
        ["RealmViolation"],
      );

      runNeg(
        "client_imports_config",
        "src/Ui/BadConfig.tt",
        `module Ui.BadConfig
realm client
import Std.Config
pub fn bad() -> Int = 0
`,
        ["RealmViolation"],
      );

      runNeg(
        "client_imports_host_server",
        "src/Ui/BadHostServer.tt",
        `module Ui.BadHostServer
realm client
import Core.Time
import Std.Clock
import Std.Host.Server
pub fn bad() -> Core.Time.Instant uses { Host } =
  with_layer(Std.Host.Server.LiveClock, fn() => Std.Clock.Clock.now())
`,
        ["RealmViolation"],
      );

      runNeg(
        "server_imports_host_client",
        "src/Srv/BadHostClient.tt",
        `module Srv.BadHostClient
realm server
import Core.Time
import Std.Clock
import Std.Host.Client
pub fn bad() -> Core.Time.Instant uses { Host } =
  with_layer(Std.Host.Client.LiveClock, fn() => Std.Clock.Clock.now())
`,
        ["RealmViolation"],
      );

      runNeg(
        "shared_imports_host_client",
        "src/Sh/BadHostClient.tt",
        `module Sh.BadHostClient
realm shared
import Std.Host.Client
pub fn bad() -> Int = 0
`,
        ["RealmViolation"],
      );

      runNeg(
        "client_live_clock_cannot_discharge_host",
        "src/Ui/BadPureHost.tt",
        `module Ui.BadPureHost
realm client
import Core.Time
import Std.Clock
import Std.Host.Client
pub fn illegal_pure() -> Core.Time.Instant =
  with_layer(Std.Host.Client.LiveClock, fn() => Std.Clock.Clock.now())
`,
        ["UnhandledEffect", "MissingCapability"],
      );

      console.log(`  [§2] Negative realm-isolation tests (Sql/Config/Host.Server blocked in client, Host non-dischargeable, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. `realm client` Direct Import & Execution of All 10 Portable `Std.*`
    //     Modules + `Std.Host.Client.Live*` Layers on BOTH Bun & Node
    // -------------------------------------------------------------------------
    {
      const proj = mkTmp("taut_g0_client_all_");
      const outDir = join(proj, "out");
      writeProjFile(
        proj,
        "src/Ui/ClientStdHarness.tt",
        `module Ui.ClientStdHarness
realm client

import Core.Array
import Core.Bytes
import Core.Option
import Core.Time
import Std.Channel
import Std.Clock
import Std.Crypto
import Std.Host.Client
import Std.KeyedFeed
import Std.Log
import Std.Metrics
import Std.PubSub
import Std.Random
import Std.Stream
import Std.Trace

pub export fn client_clock_and_random_sim() -> (Text, Text, Text, Int)
  fails Std.Random.RandomError
= with_layer(
  Std.Clock.SimClock,
  fn() => with_layer(
    Std.Random.SimRandom,
    fn() => {
      let iso = Std.Clock.now_iso_utc()
      let u4 = Std.Random.uuid_v4()?
      let u7 = Std.Random.uuid_v7_now()?
      let r = Std.Random.Random.int_range(lo: 10, hi: 20)?
      (iso, u4, u7, r)
    },
  ),
)

pub export fn client_clock_and_random_live() -> (Int, Int, Text, Int)
  fails Std.Random.RandomError
  uses { Host }
= with_layer(
  Std.Host.Client.LiveClock,
  fn() => with_layer(
    Std.Host.Client.LiveRandom,
    fn() => {
      let now_ms = Core.Time.instant_to_ms(t: Std.Clock.Clock.now())
      let mono_ms = Core.Time.mono_to_ms(m: Std.Clock.Clock.monotonic())
      let u4 = Std.Random.uuid_v4()?
      let n = Std.Random.Random.int_range(lo: 1, hi: 100)?
      (now_ms, mono_ms, u4, n)
    },
  ),
)

pub export fn client_stream_channel_pubsub_feed() -> (Array(Int), Array(Int), Int, Int)
  fails { Std.Channel.ChannelError, Std.PubSub.PubSubError, Std.KeyedFeed.KeyedFeedError }
  uses { Async }
= with_scope(
  fn(s) => {
    -- Channel + Stream
    let ch: Std.Channel.Channel(Int) = Std.Channel.bounded(
      scope: s,
      capacity: 4,
      policy: Std.Channel.OverflowPolicy.Suspend,
    )?
    Std.Channel.send(ch: ch, item: 1).await?
    Std.Channel.send(ch: ch, item: 2).await?
    Std.Channel.send(ch: ch, item: 3).await?
    Std.Channel.close(ch: ch).await
    let doubled = Std.Stream.collect(
      stream: Std.Stream.map(stream: Std.Stream.from_channel(ch: ch), f: fn(x) => x * 2),
    ).await

    -- PubSub
    let hub: Std.PubSub.PubSub(Int) = Std.PubSub.create(scope: s)
    let sub = Std.PubSub.subscribe(
      pubsub: hub,
      scope: s,
      capacity: 4,
      policy: Std.Channel.OverflowPolicy.DropOldest,
    ).await?
    let _ = Std.PubSub.publish(pubsub: hub, item: 10).await
    let _ = Std.PubSub.publish(pubsub: hub, item: 20).await
    Std.PubSub.close(pubsub: hub).await
    let pubsub_items = Std.Stream.collect(stream: sub).await

    -- KeyedFeed (0 -> 1 -> 0 lifecycle)
    let feed: Std.KeyedFeed.KeyedFeed(StaticText, Int) = Std.KeyedFeed.create(
      scope: s,
      capacity: 4,
      policy: Std.Channel.OverflowPolicy.DropOldest,
      on_start: fn(_k) => (),
      on_stop: fn(_k) => (),
    )?
    let seen_feed = Std.KeyedFeed.with_subscription(
      feed: feed,
      key: "room-1",
      body: fn(st) => {
        let _ = Std.KeyedFeed.publish(feed: feed, key: "room-1", item: 42).await
        match Std.Stream.next(stream: st).await {
          Core.Option.Option.Some(v) => v,
          Core.Option.Option.None => -1,
        }
      },
    ).await?
    let active_after = Std.KeyedFeed.active_key_count(feed: feed)
    (doubled, pubsub_items, seen_feed, active_after)
  },
).await

pub export fn client_log_trace_metrics_sim() -> (Text, Int)
  uses { Async }
= with_layer(
  Std.Log.SimLog,
  fn() => with_layer(
    Std.Trace.SimTrace,
    fn() => with_layer(
      Std.Metrics.SimMetrics,
      fn() => {
        Std.Log.Log.info(message: "client_boot", fields: [Std.Log.LogField.Str("realm", "client")])
        let tp = Std.Trace.with_span(
          name: "ui.render",
          attrs: [Std.Trace.TraceAttr.Int("rows", 3)],
          body: fn() => match Std.Trace.Trace.current_traceparent() {
            Std.Trace.Traceparent.NoTraceparent => "none",
            Std.Trace.Traceparent.Traceparent(s) => s,
          },
        )
        Std.Metrics.Metrics.counter_inc(
          name: "ui_clicks",
          delta: 1,
          labels: [Std.Metrics.label(key: "btn", value: "pay")],
        )
        Std.Metrics.Metrics.flush()
        let st = Std.Metrics.stats()
        (tp, st.exported_count)
      },
    ),
  ),
)

pub export fn client_crypto_live_sha256_and_b64(
  bytes: Array(Int),
) -> (Text, Text, Bool)
  fails Std.Crypto.CryptoError
  uses { Host, Async }
= with_layer(
  Std.Host.Client.LiveCrypto,
  fn() => {
    let raw = Core.Bytes.from_array(data: bytes)
    let digest = Std.Crypto.sha256(data: raw).await
    let digest_hex = Core.Bytes.to_hex(b: digest)
    let enc = Std.Crypto.base64url_encode(data: raw)
    let dec = Std.Crypto.base64url_decode(raw: enc)?
    let eq = Std.Crypto.equal_constant_time(a: raw, b: dec)
    (digest_hex, enc, eq)
  },
)
`,
      );

      const chk = runBin(bin, ["--std-dir", STD_DIR, "check", "--json", proj]);
      check(chk.status === 0, `§3 client harness check failed: ${chk.stdout}\n${chk.stderr}`);
      const bld = runBin(bin, ["--std-dir", STD_DIR, "build", "--js", "--no-cache", proj, "--out", outDir]);
      check(bld.status === 0, `§3 client harness build failed: ${bld.stdout}\n${bld.stderr}`);
      assert(bld.status === 0, "Client harness must build cleanly");

      const mod = (await import(pathToFileURL(join(outDir, "Ui.ClientStdHarness.mjs")).href)) as Record<
        string,
        (...args: unknown[]) => any
      >;
      const svc = (await import(pathToFileURL(join(outDir, "_taut_services.mjs")).href)) as {
        resetAllSimServices: (opts?: { seed?: number; startMs?: number }) => void;
        getSimLogs: () => Array<{ message: string }>;
      };

      svc.resetAllSimServices({ seed: 42, startMs: 1710000000000 });
      const simClkRnd = mod.client_clock_and_random_sim();
      check(simClkRnd.ok === true, `§3 client SimClock/SimRandom failed: ${JSON.stringify(simClkRnd)}`);
      check(simClkRnd.value[0] === "2024-03-09T16:00:00.000Z", `§3 unexpected ISO: ${simClkRnd.value[0]}`);
      check(/^[0-9a-f-]{36}$/.test(simClkRnd.value[1]), `§3 invalid client uuid_v4: ${simClkRnd.value[1]}`);
      check(/^[0-9a-f-]{36}$/.test(simClkRnd.value[2]), `§3 invalid client uuid_v7: ${simClkRnd.value[2]}`);
      check(simClkRnd.value[3] >= 10 && simClkRnd.value[3] <= 20, `§3 int_range out of bounds: ${simClkRnd.value[3]}`);

      const liveClkRnd = mod.client_clock_and_random_live();
      check(liveClkRnd.ok === true, `§3 client LiveClock/LiveRandom failed: ${JSON.stringify(liveClkRnd)}`);
      check(liveClkRnd.value[0] > 1700000000000 && liveClkRnd.value[1] >= 0, `§3 invalid live clock: ${JSON.stringify(liveClkRnd.value)}`);
      check(/^[0-9a-f-]{36}$/.test(liveClkRnd.value[2]), `§3 invalid live uuid_v4: ${liveClkRnd.value[2]}`);

      const streamRes = await mod.client_stream_channel_pubsub_feed();
      check(streamRes.ok === true, `§3 client Stream/Channel/PubSub/KeyedFeed failed: ${JSON.stringify(streamRes)}`);
      check(JSON.stringify(streamRes.value[0]) === "[2,4,6]", `§3 channel+stream map mismatch: ${JSON.stringify(streamRes.value[0])}`);
      check(JSON.stringify(streamRes.value[1]) === "[10,20]", `§3 pubsub mismatch: ${JSON.stringify(streamRes.value[1])}`);
      check(streamRes.value[2] === 42 && streamRes.value[3] === 0, `§3 keyedFeed lifecycle mismatch: ${JSON.stringify(streamRes.value)}`);

      const obsRes = await mod.client_log_trace_metrics_sim();
      check(obsRes.ok === true, `§3 client Log/Trace/Metrics failed: ${JSON.stringify(obsRes)}`);
      check(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/.test(obsRes.value[0]), `§3 invalid traceparent: ${obsRes.value[0]}`);
      check(obsRes.value[1] >= 1, `§3 metrics exported_count expected >= 1, got ${obsRes.value[1]}`);
      check(svc.getSimLogs().some((l) => l.message === "client_boot"), "§3 SimLog did not capture client_boot");

      // WebCrypto SHA-256("abc") == ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
      const cryptoRes = await mod.client_crypto_live_sha256_and_b64([97, 98, 99]);
      check(cryptoRes.ok === true, `§3 client LiveCrypto failed: ${JSON.stringify(cryptoRes)}`);
      check(
        cryptoRes.value[0] === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        `§3 SHA-256("abc") mismatch: ${cryptoRes.value[0]}`,
      );
      check(cryptoRes.value[1] === "YWJj" && cryptoRes.value[2] === true, `§3 base64url/ct-eq mismatch: ${JSON.stringify(cryptoRes.value)}`);

      console.log(`  [§3] realm client imports & executes all 10 Std.* + Std.Host.Client.Live* (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. Z3 verification (`tautc verify --ci`) on `Std.Ui.{OpKey,Resource}`
    //     and consumer proofs for the actual pending stack operations
    // -------------------------------------------------------------------------
    {
      const verifyCoreProj = mkTmp("taut_g0_ui_verify_core_");
      // 4a. Verify `Std.Ui.OpKey` directly (`verify --ci` exits 0, allProved=true, zombieZ3=0)
      const opKeySrc = readFileSync(join(STD_DIR, "Std/Ui/OpKey.tt"), "utf8").replaceAll("Std.Ui.", "VerifyUi.");
      writeProjFile(verifyCoreProj, "src/VerifyUi/OpKey.tt", opKeySrc);

      // 4b. Verify `Std.Ui.Resource` directly (all non-HOF functions + helpers `verify --ci` exits 0, allProved=true!)
      const resRaw = readFileSync(join(STD_DIR, "Std/Ui/Resource.tt"), "utf8").replaceAll("Std.Ui.", "VerifyUi.");
      // An arbitrary callback in Resource.map has no body here. Exercise it at runtime in §5.
      const resNoMap = resRaw
        .replace(/@transparent\n/g, "")
        .replace(
          /-- Transforms the committed value[\s\S]*?-- Extracts committed value/,
          "-- Extracts committed value",
        );
      writeProjFile(verifyCoreProj, "src/VerifyUi/Resource.tt", resNoMap);

      lockContracts(bin, verifyCoreProj, ["--std-dir", STD_DIR]);
      const vCore = runBin(bin, ["--std-dir", STD_DIR, "verify", "--ci", "--no-cache", "--json", verifyCoreProj]);
      check(vCore.status === 0, `§4a/b OpKey+Resource verify --ci must exit 0: ${vCore.stdout}\n${vCore.stderr}`);
      const vCoreJson = JSON.parse(vCore.stdout.trim()).report as {
        allProved: boolean;
        z3Version: string;
        zombieZ3?: number;
        modules: Array<{
          module: string;
          allProved: boolean;
          functions: Array<{ fnName: string; status: string; vcs: Array<{ passed: boolean }> }>;
        }>;
      };
      check(vCoreJson.allProved === true, `§4a/b expected allProved=true, got ${vCoreJson.allProved}`);
      check(vCoreJson.z3Version.includes("Z3"), `§4a/b expected real Z3, got ${vCoreJson.z3Version}`);
      check((vCoreJson.zombieZ3 ?? 0) === 0, `§4a/b expected zombieZ3=0, got ${vCoreJson.zombieZ3}`);
      let totalFns = 0;
      let totalVcs = 0;
      for (const m of vCoreJson.modules) {
        check(m.allProved === true, `§4a/b module ${m.module} must have allProved=true`);
        for (const fn of m.functions) {
          totalFns++;
          totalVcs += fn.vcs.length;
          check(fn.status === "Proved", `§4a/b ${m.module}.${fn.fnName} must be Proved, got ${fn.status}`);
          const failedVcs = fn.vcs.filter((v) => !v.passed);
          check(failedVcs.length === 0, `§4a/b ${m.module}.${fn.fnName} has failed VCs`);
        }
      }

      check(totalFns === 18, `§4a/b expected 18 OpKey and Resource functions, got ${totalFns}`);

      // Check the concrete Text instantiation, including the result-only
      // type parameter in empty and the tuple returned by add.
      const verifyPendProj = mkTmp("taut_g0_ui_verify_pend_");
      const pendingSource = `module Ui.PendingLaws
realm shared

import Core.Array
import Core.Text
import Std.Ui.OpKey
import Std.Ui.Pending

pub fn empty(
  _ install_id: Text,
) -> Std.Ui.Pending.Stack(Text)
  requires !Text.is_empty(install_id)
= Std.Ui.Pending.empty(install_id)

pub fn add(
  _ stack: Std.Ui.Pending.Stack(Text),
  _ title: Text,
) -> (Std.Ui.Pending.Stack(Text), Std.Ui.OpKey.OpKey)
  requires stack.next_key.seq < 9_007_199_254_740_991
  requires Array.len(stack.entries) < 1_000_000
= Std.Ui.Pending.add(stack, title)

pub fn ack_through(
  _ stack: Std.Ui.Pending.Stack(Text),
  seq: Int,
) -> Std.Ui.Pending.Stack(Text)
= Std.Ui.Pending.ack_through(stack, seq: seq)

pub fn settle(
  _ stack: Std.Ui.Pending.Stack(Text),
  key: Std.Ui.OpKey.OpKey,
) -> Std.Ui.Pending.Stack(Text)
= Std.Ui.Pending.settle(stack, key: key)

pub fn drop(
  _ stack: Std.Ui.Pending.Stack(Text),
  key: Std.Ui.OpKey.OpKey,
) -> Std.Ui.Pending.Stack(Text)
= Std.Ui.Pending.drop(stack, key: key)

pub fn has_uncertain(
  _ stack: Std.Ui.Pending.Stack(Text),
) -> Bool
= Std.Ui.Pending.has_uncertain(stack)

pub fn pending_count(
  _ stack: Std.Ui.Pending.Stack(Text),
) -> Int
= Std.Ui.Pending.pending_count(stack)

summary rule "empty" for empty {
  result.next_key.install_id == install_id && result.next_key.seq == 0 && Array.len(result.entries) == 0
}

summary rule "add" for add {
  match outcome {
    Ok((next_stack, assigned)) =>
      assigned.install_id == stack.next_key.install_id && assigned.seq == stack.next_key.seq && next_stack.next_key.install_id == stack.next_key.install_id && next_stack.next_key.seq == stack.next_key.seq + 1 && Array.len(next_stack.entries) == Array.len(stack.entries) + 1,
    Fail(_) => false,
  }
}

summary rule "ack through" for ack_through {
  result.next_key.install_id == stack.next_key.install_id && result.next_key.seq == stack.next_key.seq && Array.len(result.entries) <= Array.len(stack.entries)
}

summary rule "settle" for settle {
  result.next_key.install_id == stack.next_key.install_id && result.next_key.seq == stack.next_key.seq && Array.len(result.entries) <= Array.len(stack.entries)
}

summary rule "drop" for drop {
  result.next_key.install_id == stack.next_key.install_id && result.next_key.seq == stack.next_key.seq && Array.len(result.entries) <= Array.len(stack.entries)
}

summary rule "pending count" for pending_count {
  result == Array.len(stack.entries) && result >= 0
}
`;
      const verifyPending = (source: string) => {
        writeProjFile(verifyPendProj, "src/Ui/PendingLaws.tt", source);
        lockContracts(bin, verifyPendProj, ["--std-dir", STD_DIR]);
        const result = runBin(bin, ["--std-dir", STD_DIR, "verify", "--ci", "--no-cache", "--json", verifyPendProj]);
        const data = JSON.parse(result.stdout) as {
          ok: boolean;
          rules: Array<{ label: string; required: string; status: string; cached: boolean; admitted: number; inputs: unknown[] }>;
          report: {
            z3Version: string;
            zombieZ3?: number;
            modules: Array<{
              module: string;
              functions: Array<{ fnName: string; status: string; vcs: Array<{ kind: string; passed: boolean }> }>;
            }>;
          };
        };
        assert(data.report !== undefined, `§4c missing verification report: ${result.stdout} ${result.stderr}`);
        return { ...data, status: result.status };
      };
      const pending = verifyPending(pendingSource);
      check(pending.status === 0 && pending.ok, "§4c Pending consumer verification must succeed");
      check(pending.report.z3Version.includes("Z3"), "§4c expected real Z3");
      check((pending.report.zombieZ3 ?? 0) === 0, "§4c expected zombieZ3=0");
      const functions = pending.report.modules.find(m => m.module === "Ui.PendingLaws")?.functions ?? [];
      const laws = ["empty", "add", "ack_through", "settle", "drop", "pending_count"];
      check(functions.length === laws.length + 1 && pending.rules.length === laws.length, "§4c expected seven consumers and six rules");
      for (const name of laws) {
        const fn = functions.find(f => f.fnName === name);
        const rule = pending.rules.find(r => r.label === name.replaceAll("_", " "));
        check(fn?.status === "Proved" && fn.vcs.some(v => v.kind === "Ensures"), `§4c ${name} must prove its postcondition`);
        check(rule?.required === "Proved" && rule.status === "Proved" && !rule.cached && rule.admitted > 0,
          `§4c ${name} must have an uncached proof and a witness`);
      }
      const uncertain = functions.find(f => f.fnName === "has_uncertain");
      check(uncertain?.status === "Proved" || uncertain?.status === "ProvedModulo", "§4c has_uncertain requires at least conditional evidence");
      for (const fn of functions) {
        totalFns++;
        totalVcs += fn.vcs.length;
        check(fn.vcs.every(v => v.passed), `§4c PendingLaws.${fn.fnName} has failed checks`);
      }
      const wrong = verifyPending(pendingSource.replace("stack.next_key.seq + 1", "stack.next_key.seq + 2"));
      check(wrong.status === 1 && !wrong.ok && wrong.rules.some(r => r.label === "add" && r.status === "Refuted" && r.inputs.length === 2),
        "§4c the actual add must refute a two-step sequence advance with executable inputs");

      // Verify imported Resource.value_or and OpKey.next from the same pinned library.
      const inlineProj = mkTmp("taut_g0_ui_inline_");
      writeProjFile(
        inlineProj,
        "src/Ui/MapProof.tt",
        `module Ui.MapProof
realm shared

import Std.Ui.OpKey
import Std.Ui.Resource

pub fn value_or_check(
  _ r: Std.Ui.Resource.Resource(Int, Text),
  _ fb: Int,
) -> Int
= Std.Ui.Resource.value_or(r, fb)

pub fn next_seq_after(
  _ k: Std.Ui.OpKey.OpKey,
) -> Int
  requires k.seq < 1000000
= Std.Ui.OpKey.seq_of(Std.Ui.OpKey.next(k))

summary rule "value or check" for value_or_check {
  match r {
      Std.Ui.Resource.Resource.Available { value, .. } => result == value,
      Std.Ui.Resource.Resource.Loading | Std.Ui.Resource.Resource.Unavailable(_) => result == fb,
    }
}

summary rule "next seq after" for next_seq_after {
  result == k.seq + 1 && result > 0
}
`,
      );
      lockContracts(bin, inlineProj, ["--std-dir", STD_DIR]);
      const vInline = runBin(bin, ["--std-dir", STD_DIR, "verify", "--ci", "--no-cache", "--json", inlineProj]);
      check(vInline.status === 0, `§4d @transparent Resource.value_or & OpKey caller verify failed: ${vInline.stdout}\n${vInline.stderr}`);
      const vInlineJson = JSON.parse(vInline.stdout.trim()).report as { allProved: boolean; zombieZ3?: number };
      check(vInlineJson.allProved === true, `§4d expected caller allProved=true`);
      check((vInlineJson.zombieZ3 ?? 0) === 0, `§4d expected caller zombieZ3=0`);

      console.log(`  [§4] Z3 verify --ci (${totalFns} fns, ${totalVcs} VCs, 6 pending proofs, has_uncertain=${uncertain?.status}, zombieZ3=0) + caller Std.Ui.* proof (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §5. Behavioral Tests for `Std.Ui.{Resource,OpKey,Pending}` (Bun & Node)
    // -------------------------------------------------------------------------
    {
      const uiProj = mkTmp("taut_g0_ui_beh_");
      const uiOut = join(uiProj, "out");
      writeProjFile(
        uiProj,
        "src/Ui/CoreUiBehavior.tt",
        `module Ui.CoreUiBehavior
realm client

import Core.Array
import Std.Ui.OpKey
import Std.Ui.Pending
import Std.Ui.Resource

pub type DeltaOp =
  | Add(Int)
  | Replace(Int)
  | IgnoreConflict

fn apply_delta(
  base: Int,
  op: DeltaOp,
) -> Std.Ui.Pending.ReplayResult(Int)
= match op {
  DeltaOp.Add(n) => Std.Ui.Pending.ReplayResult.Applied(base + n),
  DeltaOp.Replace(v) => Std.Ui.Pending.ReplayResult.Superseded(v),
  DeltaOp.IgnoreConflict => Std.Ui.Pending.ReplayResult.Conflict(base),
}

pub export fn test_resource_lifecycle() -> (Int, Bool, Int, Bool, Int, Bool, Int, Bool, Bool, Bool)
= {
  let r0: Std.Ui.Resource.Resource(Int, Text) = Std.Ui.Resource.loading()
  let v0 = Std.Ui.Resource.value_or(r0, -1)
  let ref0 = Std.Ui.Resource.is_refreshing(r0)

  let r1: Std.Ui.Resource.Resource(Int, Text) = Std.Ui.Resource.available(42)
  -- Hold-by-default refresh keeps committed 42 visible!
  let r2 = Std.Ui.Resource.start_refresh(r1)
  let v2 = Std.Ui.Resource.value_or(r2, -1)
  let ref2 = Std.Ui.Resource.is_refreshing(r2)

  -- Hold-by-default fail_refresh keeps committed 42 visible and records RefreshFailed!
  let timeout_err: Text = "timeout"
  let r3 = Std.Ui.Resource.fail_refresh(r2, timeout_err)
  let v3 = Std.Ui.Resource.value_or(r3, -1)
  let ref3 = Std.Ui.Resource.is_refreshing(r3)

  -- map transforms committed value while preserving RefreshFailed
  let r4 = Std.Ui.Resource.map(r3, fn(x) => x + 8)
  let v4 = Std.Ui.Resource.value_or(r4, -1)

  -- finish_refresh replaces value and resets to Idle
  let r5 = Std.Ui.Resource.finish_refresh(r4, 100)
  let ref5 = Std.Ui.Resource.is_refreshing(r5)

  -- Mandatory security flush on principal change drops committed data immediately!
  let r6 = Std.Ui.Resource.flush_on_principal_change(r5)
  let flushed = Std.Ui.Resource.value_or(r6, -999) == -999

  let stale_ok = Std.Ui.Resource.is_fresh(Std.Ui.Resource.StaleTag.Fresh) && !Std.Ui.Resource.is_fresh(Std.Ui.Resource.StaleTag.Stale) && Std.Ui.Resource.is_placeholder(Std.Ui.Resource.StaleTag.Placeholder)
  (v0, ref0, v2, ref2, v3, ref3, v4, ref5, flushed, stale_ok)
}

pub export fn test_opkey_monotonic() -> (Int, Int, Int, Bool, Bool, Bool)
= {
  let k0 = Std.Ui.OpKey.initial("tab-alpha")
  let k1 = Std.Ui.OpKey.next(k0)
  let k2 = Std.Ui.OpKey.next(k1)
  let other = Std.Ui.OpKey.initial("tab-beta")
  (
    Std.Ui.OpKey.seq_of(k0),
    Std.Ui.OpKey.seq_of(k1),
    Std.Ui.OpKey.seq_of(k2),
    Std.Ui.OpKey.same_attempt(k1, k1),
    Std.Ui.OpKey.same_attempt(k1, k2),
    Std.Ui.OpKey.same_attempt(k0, other),
  )
}

pub export fn test_pending_rebase_and_uncertain() -> (Int, Int, Int, Int, Bool, Int, Bool, Int, Int)
= {
  let s0: Std.Ui.Pending.Stack(DeltaOp) = Std.Ui.Pending.empty("install-1")
  let (s1, k0) = Std.Ui.Pending.add(s0, DeltaOp.Add(10))
  let (s2, k1) = Std.Ui.Pending.add(s1, DeltaOp.Add(5))
  let (s3, k2) = Std.Ui.Pending.add(s2, DeltaOp.Add(2))

  -- Ordered replay over base=100 -> 100 + 10 + 5 + 2 = 117
  let vis_all = Std.Ui.Pending.over(s3, base: 100, apply: apply_delta)
  let cnt_all = Std.Ui.Pending.pending_count(s3)

  -- Server acknowledges through seq=1 (base is now 115 = 100 + 10 + 5).
  -- ack_through(seq: 1) MUST drop k0 & k1 so only k2 (+2) replays -> 117 (ZERO double-apply!).
  let s4 = Std.Ui.Pending.ack_through(s3, seq: 1)
  let cnt_after_ack = Std.Ui.Pending.pending_count(s4)
  let vis_after_ack = Std.Ui.Pending.over(s4, base: 115, apply: apply_delta)

  -- Timeout on k2 -> mark_uncertain preserves exact key & op & replay!
  let s5 = Std.Ui.Pending.mark_uncertain(s4, key: k2)
  let unc_after_mark = Std.Ui.Pending.has_uncertain(s5)
  let vis_while_uncertain = Std.Ui.Pending.over(s5, base: 115, apply: apply_delta)

  -- Settle k2 -> clears uncertain entry; drop refused k3 -> never reuses seq!
  let s6 = Std.Ui.Pending.settle(s5, key: k2)
  let unc_after_settle = Std.Ui.Pending.has_uncertain(s6)
  let (s7, k3) = Std.Ui.Pending.add(s6, DeltaOp.Replace(999))
  let s8 = Std.Ui.Pending.drop(s7, key: k3)
  let (_s9, k4) = Std.Ui.Pending.add(s8, DeltaOp.IgnoreConflict)

  (
    vis_all,
    cnt_all,
    cnt_after_ack,
    vis_after_ack,
    unc_after_mark,
    vis_while_uncertain,
    unc_after_settle,
    Std.Ui.OpKey.seq_of(k3),
    Std.Ui.OpKey.seq_of(k4),
  )
}
`,
      );

      const chkUi = runBin(bin, ["--std-dir", STD_DIR, "check", "--json", uiProj]);
      check(chkUi.status === 0, `§5 UI behavior check failed: ${chkUi.stdout}\n${chkUi.stderr}`);
      const bldUi = runBin(bin, ["--std-dir", STD_DIR, "build", "--js", "--no-cache", uiProj, "--out", uiOut]);
      check(bldUi.status === 0, `§5 UI behavior build failed: ${bldUi.stdout}\n${bldUi.stderr}`);
      assert(bldUi.status === 0, "UI behavior module must build cleanly");

      const uiMod = (await import(pathToFileURL(join(uiOut, "Ui.CoreUiBehavior.mjs")).href)) as Record<
        string,
        (...args: unknown[]) => any
      >;

      const rRes = uiMod.test_resource_lifecycle();
      check(rRes.ok === true, `§5 test_resource_lifecycle failed: ${JSON.stringify(rRes)}`);
      check(
        JSON.stringify(rRes.value) === JSON.stringify([-1, false, 42, true, 42, false, 50, false, true, true]),
        `§5 Resource lifecycle mismatch: ${JSON.stringify(rRes.value)}`,
      );

      const kRes = uiMod.test_opkey_monotonic();
      check(kRes.ok === true, `§5 test_opkey_monotonic failed: ${JSON.stringify(kRes)}`);
      check(
        JSON.stringify(kRes.value) === JSON.stringify([0, 1, 2, true, false, false]),
        `§5 OpKey monotonic mismatch: ${JSON.stringify(kRes.value)}`,
      );

      const pRes = uiMod.test_pending_rebase_and_uncertain();
      check(pRes.ok === true, `§5 test_pending_rebase_and_uncertain failed: ${JSON.stringify(pRes)}`);
      check(
        JSON.stringify(pRes.value) === JSON.stringify([117, 3, 1, 117, true, 117, false, 3, 4]),
        `§5 Pending rebase/uncertain mismatch: ${JSON.stringify(pRes.value)}`,
      );

      console.log(`  [§5] Std.Ui.{Resource,OpKey,Pending} behavioral tests (${engine}): OK`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\nSUMMARY (${engine}): ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

await main();
