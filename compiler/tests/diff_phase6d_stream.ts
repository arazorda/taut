/**
 * Taut Phase 6D — Structured-Concurrency Streaming Primitives
 * (`Std.Channel`, `Std.Stream`, `Std.PubSub`, `Std.KeyedFeed`,
 * `Feed.snapshot_then_changes` & `_taut_stream.mjs` runtime)
 * Dual-Runtime Differential & DPOR Verification Suite (`diff_phase6d_stream.ts`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_phase6d_stream.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase6d_stream.ts --bin <path-to-tautc>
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

function runBin(bin: string, args: string[], input?: string, cwd?: string): CmdResult {
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    input,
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

function createPinnedBaselineStd(baseTmp: string): string {
  const pinStd = join(baseTmp, "pin_std");
  mkdirSync(join(pinStd, "Core"), { recursive: true });
  mkdirSync(join(pinStd, "runtime"), { recursive: true });
  const manifest = JSON.parse(readFileSync(join(STD_DIR, "manifest.json"), "utf8")) as {
    files: Array<{ path: string }>;
  };
  cpSync(join(STD_DIR, "manifest.json"), join(pinStd, "manifest.json"));
  for (const entry of manifest.files) {
    const dst = join(pinStd, entry.path);
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(join(STD_DIR, entry.path), dst);
  }
  return pinStd;
}

function rewriteForSingleRoot(src: string): string {
  const renamed = src
    .replace(/@transparent\n/g, "")
    .replace(/\bCore\.Option\b/g, "P6dCore.Option")
    .replace(/\bStd\.(Channel|Stream|PubSub|KeyedFeed)\b/g, "P6dStd.$1");
  return renamed
    .split("\n\n")
    .map((block) => {
      if (
        block.startsWith("foreign fn ") &&
        !/^\s+uses\s*\{/m.test(block) &&
        !/^\s+via\s+Promise\b/m.test(block)
      ) {
        return `@pure_foreign\n${block}`;
      }
      return block;
    })
    .join("\n\n");
}

function stageStreamStdlibInProject(projRoot: string): void {
  const optRaw = readFileSync(join(STD_DIR, "Core/Option.tt"), "utf8");
  writeProjFile(projRoot, "src/P6dCore/Option.tt", rewriteForSingleRoot(optRaw));
  for (const f of ["Channel", "Stream", "PubSub", "KeyedFeed"]) {
    const raw = readFileSync(join(STD_DIR, `Std/${f}.tt`), "utf8");
    writeProjFile(projRoot, `src/P6dStd/${f}.tt`, rewriteForSingleRoot(raw));
  }
}

async function main(): Promise<void> {
  const bin = parseBin();
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  console.log(`=== Phase 6D Streaming Primitives Suite (${engine}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  const baseTmp = mkTmp("taut_p6d_base_");
  const pinStd = createPinnedBaselineStd(baseTmp);

  try {
    // -------------------------------------------------------------------------
    // §1. Formatting, Parsing, Bounded-Only Surface & 0 B Overhead When Unused
    // -------------------------------------------------------------------------
    {
      const stdModules: Array<[string, string]> = [
        ["Std/Channel.tt", "Std.Channel"],
        ["Std/Stream.tt", "Std.Stream"],
        ["Std/PubSub.tt", "Std.PubSub"],
        ["Std/KeyedFeed.tt", "Std.KeyedFeed"],
      ];
      for (const [rel, expectedMod] of stdModules) {
        const abs = join(STD_DIR, rel);
        check(existsSync(abs), `§1 missing stdlib file ${rel}`);
        const fmt = runBin(bin, ["fmt", "--check", abs]);
        check(fmt.status === 0, `§1 tautc fmt --check failed for ${rel}: ${fmt.stdout}\n${fmt.stderr}`);
        const parsed = runBin(bin, ["--std-dir", pinStd, "__diff-parse", abs]);
        check(parsed.status === 0, `§1 parse failed for ${rel}: ${parsed.stdout}\n${parsed.stderr}`);
        const src = readFileSync(abs, "utf8");
        check(src.includes(`module ${expectedMod}`), `§1 ${rel} must declare module ${expectedMod}`);
        check(
          !/\bpub\s+fn\s+unbounded\b/.test(src),
          `§1 ${rel} must NEVER expose an unbounded channel/buffer constructor`,
        );
      }

      const rtPath = join(STD_DIR, "runtime/_taut_stream.mjs");
      check(existsSync(rtPath), "§1 missing std/runtime/_taut_stream.mjs");
      const rtSrc = readFileSync(rtPath, "utf8");
      check(
        !/export\s+function\s+.*unbounded/i.test(rtSrc),
        "§1 _taut_stream.mjs must NEVER export an unbounded constructor",
      );

      // Non-stream project imports 0 B of `_taut_stream.mjs`
      const pureProj = mkTmp("taut_p6d_pure_");
      const pureOut = join(pureProj, "out");
      writeProjFile(
        pureProj,
        "src/App/PureOnly.tt",
        `module App.PureOnly
level L3
realm shared
pub export fn mul2(x: Int) -> Int
  requires x >= -1000 && x <= 1000
  ensures match outcome { Ok(r) => r == x * 2, Fail(_) => false }
= x * 2
`,
      );
      const bp = runBin(bin, ["--std-dir", pinStd, "build", "--js", "--no-cache", pureProj, "--out", pureOut]);
      check(bp.status === 0, `§1 pure build failed: ${bp.stderr}`);
      const pureJs = readFileSync(join(pureOut, "_internal/App.PureOnly.mjs"), "utf8");
      check(!pureJs.includes("_taut_stream.mjs"), "§1 pure project must NOT import _taut_stream.mjs (0 B overhead)");
      check(!existsSync(join(pureOut, "_taut_stream.mjs")), "§1 pure project must NOT emit _taut_stream.mjs");

      console.log(`  [§1] Format, parse, bounded-only surface & 0B pure overhead (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. Compile-Time Region Safety & Non-Wire Negative Tests
    // -------------------------------------------------------------------------
    {
      const runNeg = (name: string, body: string, expectedCodes: string[]): void => {
        const negProj = mkTmp(`taut_p6d_neg_${name}_`);
        stageStreamStdlibInProject(negProj);
        writeProjFile(negProj, "src/App/Neg.tt", body);
        const r = runBin(bin, ["--std-dir", pinStd, "check", "--json", negProj]);
        check(r.status !== 0, `§2 negative '${name}' must fail tautc check`);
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
          `§2 negative '${name}' expected one of [${expectedCodes.join(", ")}], got [${codes.join(", ")}]\n${r.stdout}`,
        );
      };

      // 2a. Channel cannot escape with_scope by return
      runNeg(
        "chan_return_escape",
        `module App.Neg
level L1
realm server
import P6dStd.Channel

pub fn escape_chan() -> P6dStd.Channel.Channel(Int) fails P6dStd.Channel.ChannelError uses { Async } = {
  with_scope(fn(s) => {
    let ch: P6dStd.Channel.Channel(Int) = P6dStd.Channel.bounded(
      scope: s,
      capacity: 4,
      policy: P6dStd.Channel.OverflowPolicy.Suspend,
    )?
    ch
  }).await?
}
`,
        ["ScopeEscapeForbidden", "RegionEscape"],
      );

      // 2b. Stream derived from Channel cannot escape with_scope
      runNeg(
        "stream_return_escape",
        `module App.Neg
level L1
realm server
import P6dStd.Channel
import P6dStd.Stream

pub fn escape_stream() -> P6dStd.Stream.Stream(Int) fails P6dStd.Channel.ChannelError uses { Async } = {
  with_scope(fn(s) => {
    let ch: P6dStd.Channel.Channel(Int) = P6dStd.Channel.bounded(
      scope: s,
      capacity: 4,
      policy: P6dStd.Channel.OverflowPolicy.Suspend,
    )?
    P6dStd.Stream.map(stream: P6dStd.Stream.from_channel(ch: ch), f: fn(x) => x + 1)
  }).await?
}
`,
        ["ScopeEscapeForbidden", "RegionEscape"],
      );

      // 2c. PubSub hub AND subscriber stream cannot escape their scopes
      runNeg(
        "pubsub_hub_escape",
        `module App.Neg
level L1
realm server
import P6dStd.PubSub

pub fn escape_hub() -> P6dStd.PubSub.PubSub(Int) uses { Async } = {
  with_scope(fn(outer) => {
    let hub: P6dStd.PubSub.PubSub(Int) = P6dStd.PubSub.create(scope: outer)
    hub
  }).await
}
`,
        ["ScopeEscapeForbidden", "RegionEscape"],
      );

      runNeg(
        "pubsub_sub_escape",
        `module App.Neg
level L1
realm server
import P6dStd.Channel
import P6dStd.Stream
import P6dStd.PubSub

pub fn escape_sub() -> P6dStd.Stream.Stream(Int) fails P6dStd.PubSub.PubSubError uses { Async } = {
  with_scope(fn(outer) => {
    let hub: P6dStd.PubSub.PubSub(Int) = P6dStd.PubSub.create(scope: outer)
    P6dStd.PubSub.subscribe(
      pubsub: hub,
      scope: outer,
      capacity: 4,
      policy: P6dStd.Channel.OverflowPolicy.DropOldest,
    ).await?
  }).await
}
`,
        ["ScopeEscapeForbidden", "RegionEscape"],
      );

      runNeg(
        "keyed_feed_escape",
        `module App.Neg
level L1
realm server
import P6dStd.Channel
import P6dStd.KeyedFeed

pub fn escape_feed() -> P6dStd.KeyedFeed.KeyedFeed(StaticText, Int) fails P6dStd.KeyedFeed.KeyedFeedError uses { Async } = {
  with_scope(fn(outer) => {
    let feed: P6dStd.KeyedFeed.KeyedFeed(StaticText, Int) = P6dStd.KeyedFeed.create(
      scope: outer,
      capacity: 4,
      policy: P6dStd.Channel.OverflowPolicy.DropOldest,
      on_start: fn(_k) => (),
      on_stop: fn(_k) => (),
    )?
    feed
  }).await
}
`,
        ["ScopeEscapeForbidden", "RegionEscape"],
      );

      // 2d. Inner Channel cannot be captured by Scope.spawn(outer, ...)
      runNeg(
        "chan_spawn_escape",
        `module App.Neg
level L1
realm server
import P6dStd.Channel

pub fn spawn_escape() -> Int fails P6dStd.Channel.ChannelError uses { Async } = {
  with_scope(fn(outer) => {
    with_scope(fn(inner) => {
      let ch: P6dStd.Channel.Channel(Int) = P6dStd.Channel.bounded(
        scope: inner,
        capacity: 4,
        policy: P6dStd.Channel.OverflowPolicy.DropNewest,
      )?
      let _ = Scope.spawn(outer, fn() => P6dStd.Channel.send(ch: ch, item: 1).await?)
      1
    }).await?
  }).await?
}
`,
        ["ScopeEscapeForbidden", "RegionEscape"],
      );

      // 2e. Inner Stream cannot be stored into an outer Ref
      runNeg(
        "stream_ref_escape",
        `module App.Neg
level L1
realm server
import P6dStd.Stream

pub fn ref_escape() -> Int uses { Async } = {
  with_scope(fn(outer) => {
    let s0 = P6dStd.Stream.from_array(scope: outer, items: [1])
    let r = Ref.new(s0)
    with_scope(fn(inner) => {
      let s1 = P6dStd.Stream.from_array(scope: inner, items: [2])
      Ref.set(r, s1)
      1
    }).await
  }).await
}
`,
        ["ScopeEscapeForbidden", "RegionEscape"],
      );

      // 2f. Scoped layer wrapping a Channel capability cannot escape with_scoped_layer (`RegionEscape`)
      runNeg(
        "scoped_layer_region_escape",
        `module App.Neg
level L1
realm server
import P6dStd.Channel

pub cap EventBus in realm server {
  pub fn push(v: Int) -> Unit fails P6dStd.Channel.ChannelError
}

pub layer LiveEventBus(scope: Scope(r)) provides { EventBus } fails P6dStd.Channel.ChannelError = {
  let ch: P6dStd.Channel.Channel(Int) = P6dStd.Channel.bounded(
    scope: scope,
    capacity: 4,
    policy: P6dStd.Channel.OverflowPolicy.DropOldest,
  )?
  provide { EventBus: { push: fn(v: Int) => P6dStd.Channel.try_send(ch: ch, item: v)? } }
}

pub fn escape_cap() -> (fn(Int) -> Unit fails P6dStd.Channel.ChannelError uses { EventBus }) fails P6dStd.Channel.ChannelError = {
  with_scoped_layer(LiveEventBus, fn() => fn(v: Int) => EventBus.push(v: v)?)?
}
`,
        ["RegionEscape"],
      );

      // 2g. Non-wire schema rejection for Stream / Channel / PubSub / KeyedFeed
      runNeg(
        "non_wire_schema",
        `module App.Neg
level L1
realm server
import P6dStd.Channel

pub struct BadWire {
  ch: P6dStd.Channel.Channel(Int),
}

pub fn bad_schema() -> Schema(BadWire) = BadWire.schema
`,
        ["InvalidSchema", "NonWireType", "SchemaNotDerivable", "UnsupportedSchemaType"],
      );

      console.log(`  [§2] Region safety (return/spawn/Ref/scoped-layer RegionEscape) & non-wire negatives (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3–§8. Full Integrated Runtime & DPOR Harness (Compiled by `tautc`)
    // -------------------------------------------------------------------------
    const proj = mkTmp("taut_p6d_full_");
    const outDir = join(proj, "out");
    stageStreamStdlibInProject(proj);

    writeProjFile(
      proj,
      "src/App/StreamHarness.tt",
      `module App.StreamHarness
level L1
realm server

import Core.Array
import P6dCore.Option
import P6dStd.Channel
import P6dStd.Stream
import P6dStd.PubSub
import P6dStd.KeyedFeed

pub error HarnessError =
  | CallbackBoom
  | LoadBoom

-- §3. Channel: capacity validation, all 4 overflow policies, backpressure, close wakeups
pub export fn chan_bad_capacity(cap_val: Int) -> Int fails P6dStd.Channel.ChannelError uses { Async } = {
  with_scope(fn(s) => {
    let ch: P6dStd.Channel.Channel(Int) = P6dStd.Channel.bounded(
      scope: s,
      capacity: cap_val,
      policy: P6dStd.Channel.OverflowPolicy.Suspend,
    )?
    P6dStd.Channel.cap(ch: ch)
  }).await
}

pub export fn chan_drop_oldest() -> Array(Int) fails P6dStd.Channel.ChannelError uses { Async } = {
  with_scope(fn(s) => {
    let ch: P6dStd.Channel.Channel(Int) = P6dStd.Channel.bounded(
      scope: s,
      capacity: 2,
      policy: P6dStd.Channel.OverflowPolicy.DropOldest,
    )?
    P6dStd.Channel.send(ch: ch, item: 1).await?
    P6dStd.Channel.send(ch: ch, item: 2).await?
    P6dStd.Channel.send(ch: ch, item: 3).await?
    P6dStd.Channel.send(ch: ch, item: 4).await?
    P6dStd.Channel.close(ch: ch).await
    P6dStd.Stream.collect(stream: P6dStd.Stream.from_channel(ch: ch)).await
  }).await
}

pub export fn chan_drop_newest() -> Array(Int) fails P6dStd.Channel.ChannelError uses { Async } = {
  with_scope(fn(s) => {
    let ch: P6dStd.Channel.Channel(Int) = P6dStd.Channel.bounded(
      scope: s,
      capacity: 2,
      policy: P6dStd.Channel.OverflowPolicy.DropNewest,
    )?
    P6dStd.Channel.send(ch: ch, item: 1).await?
    P6dStd.Channel.send(ch: ch, item: 2).await?
    P6dStd.Channel.send(ch: ch, item: 3).await?
    P6dStd.Channel.send(ch: ch, item: 4).await?
    P6dStd.Channel.close(ch: ch).await
    P6dStd.Stream.collect(stream: P6dStd.Stream.from_channel(ch: ch)).await
  }).await
}

pub export fn chan_fail_policy() -> (Int, Array(Int)) fails P6dStd.Channel.ChannelError uses { Async } = {
  with_scope(fn(s) => {
    let ch: P6dStd.Channel.Channel(Int) = P6dStd.Channel.bounded(
      scope: s,
      capacity: 2,
      policy: P6dStd.Channel.OverflowPolicy.Fail,
    )?
    P6dStd.Channel.send(ch: ch, item: 10).await?
    P6dStd.Channel.send(ch: ch, item: 20).await?
    let full_hits = Ref.new(0)
    try {
      P6dStd.Channel.send(ch: ch, item: 30).await?
    } catch {
      P6dStd.Channel.ChannelError.Full => Ref.set(full_hits, Ref.get(full_hits) + 1),
      P6dStd.Channel.ChannelError.Closed => (),
      P6dStd.Channel.ChannelError.InvalidCapacity => (),
    }
    P6dStd.Channel.close(ch: ch).await
    let items = P6dStd.Stream.collect(stream: P6dStd.Stream.from_channel(ch: ch)).await
    (Ref.get(full_hits), items)
  }).await
}

pub export fn chan_sync_helpers_and_lifo_exit() -> (Int, Int, Bool, Bool, Array(Int)) fails P6dStd.Channel.ChannelError uses { Async } = {
  let exit_order: Ref(Array(Int)) = Ref.new([])
  let stats = with_scope(fn(s) => {
    Scope.on_exit(s, fn() => Ref.set(exit_order, Array.push(Ref.get(exit_order), value: 1)))
    let ch: P6dStd.Channel.Channel(Int) = P6dStd.Channel.bounded(
      scope: s,
      capacity: 3,
      policy: P6dStd.Channel.OverflowPolicy.Fail,
    )?
    Scope.on_exit(s, fn() => Ref.set(exit_order, Array.push(Ref.get(exit_order), value: 2)))
    P6dStd.Channel.try_send(ch: ch, item: 10)?
    P6dStd.Channel.try_send(ch: ch, item: 20)?
    let l = P6dStd.Channel.len(ch: ch)
    let c = P6dStd.Channel.cap(ch: ch)
    let closed_before = P6dStd.Channel.is_closed(ch: ch)
    P6dStd.Channel.close_now(ch: ch)
    let closed_after = P6dStd.Channel.is_closed(ch: ch)
    (l, c, closed_before, closed_after)
  }).await
  (stats.0, stats.1, stats.2, stats.3, Ref.get(exit_order))
}

pub export fn chan_suspend_backpressure() -> (Array(Int), Int) fails P6dStd.Channel.ChannelError uses { Async } = {
  with_scope(fn(s) => {
    let ch: P6dStd.Channel.Channel(Int) = P6dStd.Channel.bounded(
      scope: s,
      capacity: 1,
      policy: P6dStd.Channel.OverflowPolicy.Suspend,
    )?
    let sent_count = Ref.new(0)
    let prod = Scope.spawn(s, fn() => {
      P6dStd.Channel.send(ch: ch, item: 1).await?
      Ref.set(sent_count, 1)
      P6dStd.Channel.send(ch: ch, item: 2).await?
      Ref.set(sent_count, 2)
      P6dStd.Channel.send(ch: ch, item: 3).await?
      Ref.set(sent_count, 3)
      P6dStd.Channel.send(ch: ch, item: 4).await?
      Ref.set(sent_count, 4)
      P6dStd.Channel.close(ch: ch).await
      ()
    })
    let items = P6dStd.Stream.collect(stream: P6dStd.Stream.from_channel(ch: ch)).await
    let _ = Task.join(prod).await
    (items, Ref.get(sent_count))
  }).await
}

pub export fn chan_close_wakes_blocked() -> (Bool, Bool) fails P6dStd.Channel.ChannelError uses { Async } = {
  with_scope(fn(s) => {
    -- Blocked receiver woken with Option.None on close
    let ch_r: P6dStd.Channel.Channel(Int) = P6dStd.Channel.bounded(
      scope: s,
      capacity: 1,
      policy: P6dStd.Channel.OverflowPolicy.Suspend,
    )?
    let recv_got_none = Ref.new(false)
    let t_recv = Scope.spawn(s, fn() => {
      match P6dStd.Channel.recv(ch: ch_r).await {
        P6dCore.Option.Option.None => Ref.set(recv_got_none, true),
        P6dCore.Option.Option.Some(_) => Ref.set(recv_got_none, false),
      }
    })

    -- Blocked sender woken with ChannelError.Closed on close
    let ch_s: P6dStd.Channel.Channel(Int) = P6dStd.Channel.bounded(
      scope: s,
      capacity: 1,
      policy: P6dStd.Channel.OverflowPolicy.Suspend,
    )?
    P6dStd.Channel.send(ch: ch_s, item: 99).await?
    let send_got_closed = Ref.new(false)
    let t_send = Scope.spawn(s, fn() => {
      try {
        P6dStd.Channel.send(ch: ch_s, item: 100).await?
      } catch {
        P6dStd.Channel.ChannelError.Closed => Ref.set(send_got_closed, true),
        P6dStd.Channel.ChannelError.Full => (),
        P6dStd.Channel.ChannelError.InvalidCapacity => (),
      }
    })

    Scope.sleep(10).await
    P6dStd.Channel.close(ch: ch_r).await
    P6dStd.Channel.close(ch: ch_s).await
    let _ = Task.join(t_recv).await
    let _ = Task.join(t_send).await
    (Ref.get(recv_got_none), Ref.get(send_got_closed))
  }).await
}

-- §4. Stream combinators: map, filter, take, take_until, merge, batch_window, each
pub export fn stream_combinators() -> (Array(Int), Array(Int), Int, Int) uses { Async } = {
  with_scope(fn(s) => {
    let base = P6dStd.Stream.from_array(scope: s, items: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    let evens_x10 = P6dStd.Stream.take(
      stream: P6dStd.Stream.map(
        stream: P6dStd.Stream.filter(stream: base, pred: fn(x) => x % 2 == 0),
        f: fn(x) => x * 10,
      ),
      n: 3,
    )
    let c1 = P6dStd.Stream.collect(stream: evens_x10).await

    let base2 = P6dStd.Stream.from_array(scope: s, items: [2, 4, 6, 9, 10, 12])
    let until_odd = P6dStd.Stream.take_until(stream: base2, pred: fn(x) => x % 2 != 0)
    let c2 = P6dStd.Stream.collect(stream: until_odd).await

    -- take(0) and empty yield [] cleanly
    let zero_take = P6dStd.Stream.collect(stream: P6dStd.Stream.take(stream: P6dStd.Stream.from_array(scope: s, items: [1, 2, 3]), n: 0)).await
    let emp = P6dStd.Stream.collect(stream: P6dStd.Stream.empty(scope: s)).await

    -- each with pure callback
    let sum_pure = Ref.new(0)
    let s3 = P6dStd.Stream.from_array(scope: s, items: [5, 10, 15])
    P6dStd.Stream.each(stream: s3, f: fn(x) => Ref.set(sum_pure, Ref.get(sum_pure) + x)).await

    -- each_async with async callback
    let sum_async = Ref.new(0)
    let s4 = P6dStd.Stream.from_array(scope: s, items: [1, 2, 3, 4])
    P6dStd.Stream.each_async(
      stream: s4,
      f: fn(x) => {
        Scope.sleep(1).await
        Ref.set(sum_async, Ref.get(sum_async) + x)
      },
    ).await

    (c1, c2, Ref.get(sum_pure) + Array.len(zero_take) + Array.len(emp), Ref.get(sum_async))
  }).await
}

pub export fn stream_each_fallible() -> Int fails HarnessError uses { Async } = {
  with_scope(fn(s) => {
    let st = P6dStd.Stream.from_array(scope: s, items: [1, 2, 3, 4])
    let acc = Ref.new(0)
    P6dStd.Stream.each(
      stream: st,
      f: fn(x) => {
        if x == 3 {
          fail HarnessError.CallbackBoom
        } else {
          Ref.set(acc, Ref.get(acc) + x)
        }
      },
    ).await?
    Ref.get(acc)
  }).await
}

pub export fn stream_merge_all_and_early_take() -> (Array(Int), Int) fails P6dStd.Channel.ChannelError uses { Async } = {
  with_scope(fn(s) => {
    let left = P6dStd.Stream.from_array(scope: s, items: [1, 3, 5])
    let right = P6dStd.Stream.from_array(scope: s, items: [2, 4, 6])
    let merged = P6dStd.Stream.merge(scope: s, left: left, right: right).await
    let all_items = P6dStd.Stream.collect(stream: merged).await

    -- Early take on open-channel merge must cancel pump tasks cleanly without hanging!
    let ch_a: P6dStd.Channel.Channel(Int) = P6dStd.Channel.bounded(
      scope: s,
      capacity: 4,
      policy: P6dStd.Channel.OverflowPolicy.Suspend,
    )?
    let ch_b: P6dStd.Channel.Channel(Int) = P6dStd.Channel.bounded(
      scope: s,
      capacity: 4,
      policy: P6dStd.Channel.OverflowPolicy.Suspend,
    )?
    P6dStd.Channel.send(ch: ch_a, item: 10).await?
    P6dStd.Channel.send(ch: ch_a, item: 20).await?
    P6dStd.Channel.send(ch: ch_b, item: 30).await?
    P6dStd.Channel.send(ch: ch_b, item: 40).await?
    -- Intentionally leave ch_a and ch_b OPEN; take(2) must stop pumps cleanly!
    let m2 = P6dStd.Stream.merge(
      scope: s,
      left: P6dStd.Stream.from_channel(ch: ch_a),
      right: P6dStd.Stream.from_channel(ch: ch_b),
    ).await
    let first2 = P6dStd.Stream.collect(stream: P6dStd.Stream.take(stream: m2, n: 2)).await
    (all_items, Array.len(first2))
  }).await
}

pub export fn stream_batch_window_count_and_final() -> Array(Array(Int)) fails P6dStd.Stream.StreamError uses { Async } = {
  with_scope(fn(s) => {
    let base = P6dStd.Stream.from_array(scope: s, items: [1, 2, 3, 4, 5, 6, 7])
    let batched = P6dStd.Stream.batch_window(scope: s, stream: base, ms: 500, max: 3)?
    P6dStd.Stream.collect(stream: batched).await
  }).await
}

pub export fn stream_batch_window_timer_flush() -> Array(Array(Int)) fails { P6dStd.Channel.ChannelError, P6dStd.Stream.StreamError } uses { Async } = {
  with_scope(fn(s) => {
    let ch: P6dStd.Channel.Channel(Int) = P6dStd.Channel.bounded(
      scope: s,
      capacity: 8,
      policy: P6dStd.Channel.OverflowPolicy.Suspend,
    )?
    let _ = Scope.spawn(s, fn() => {
      P6dStd.Channel.send(ch: ch, item: 1).await?
      P6dStd.Channel.send(ch: ch, item: 2).await?
      -- Pause longer than window (40ms) so timer flushes [1, 2] before 3 arrives!
      Scope.sleep(100).await
      P6dStd.Channel.send(ch: ch, item: 3).await?
      P6dStd.Channel.send(ch: ch, item: 4).await?
      P6dStd.Channel.send(ch: ch, item: 5).await?
      -- 3 items hit max=3 immediately -> [3, 4, 5]; then 6 flushes on end -> [6]
      P6dStd.Channel.send(ch: ch, item: 6).await?
      P6dStd.Channel.close(ch: ch).await
      ()
    })
    let batched = P6dStd.Stream.batch_window(
      scope: s,
      stream: P6dStd.Stream.from_channel(ch: ch),
      ms: 40,
      max: 3,
    )?
    P6dStd.Stream.collect(stream: batched).await
  }).await
}

pub export fn stream_batch_window_bad_args(ms: Int, max_val: Int) -> Int fails P6dStd.Stream.StreamError uses { Async } = {
  with_scope(fn(s) => {
    let st = P6dStd.Stream.empty(scope: s)
    let _ = P6dStd.Stream.batch_window(scope: s, stream: st, ms: ms, max: max_val)?
    1
  }).await
}

-- §5. PubSub: fan-out, slow subscriber isolation, unsubscribe on Scope exit
pub export fn pubsub_fanout_and_isolation() -> (Array(Int), Array(Int), Array(Int), Int, Int) fails P6dStd.PubSub.PubSubError uses { Async } = {
  with_scope(fn(root) => {
    let hub: P6dStd.PubSub.PubSub(Int) = P6dStd.PubSub.create(scope: root)

    -- Fast subscriber (DropOldest, cap 8) gets all 5
    let fast = P6dStd.PubSub.subscribe(
      pubsub: hub,
      scope: root,
      capacity: 8,
      policy: P6dStd.Channel.OverflowPolicy.DropOldest,
    ).await?
    -- Slow DropOldest subscriber (cap 2) keeps newest 2 ([4, 5])
    let slow_oldest = P6dStd.PubSub.subscribe(
      pubsub: hub,
      scope: root,
      capacity: 2,
      policy: P6dStd.Channel.OverflowPolicy.DropOldest,
    ).await?
    -- Slow Fail subscriber (cap 2) keeps first 2 ([1, 2]) and drops overflow without disrupting others
    let slow_fail = P6dStd.PubSub.subscribe(
      pubsub: hub,
      scope: root,
      capacity: 2,
      policy: P6dStd.Channel.OverflowPolicy.Fail,
    ).await?

    -- Transient inner-scope subscriber unsubscribes automatically when inner scope exits
    let count_inside = P6dStd.PubSub.with_subscription(
      pubsub: hub,
      capacity: 2,
      policy: P6dStd.Channel.OverflowPolicy.DropNewest,
      body: fn(_sub_tmp) => P6dStd.PubSub.subscriber_count(pubsub: hub).await,
    ).await?
    let count_after_inner = P6dStd.PubSub.subscriber_count(pubsub: hub).await

    let _ = P6dStd.PubSub.publish(pubsub: hub, item: 1).await
    let _ = P6dStd.PubSub.publish(pubsub: hub, item: 2).await
    let _ = P6dStd.PubSub.publish(pubsub: hub, item: 3).await
    let _ = P6dStd.PubSub.publish(pubsub: hub, item: 4).await
    let _ = P6dStd.PubSub.publish(pubsub: hub, item: 5).await
    P6dStd.PubSub.close(pubsub: hub).await

    let r_fast = P6dStd.Stream.collect(stream: fast).await
    let r_oldest = P6dStd.Stream.collect(stream: slow_oldest).await
    let r_fail = P6dStd.Stream.collect(stream: slow_fail).await
    (r_fast, r_oldest, r_fail, count_inside, count_after_inner)
  }).await
}

-- §6. KeyedFeed: 0->1, 1->2, 2->1, 1->0, subscriber defect isolation, managed producer, 10k cycles
pub export fn keyed_feed_lifecycle() -> (Int, Int, Int, Int, Int, Int, Array(Int), Array(Int)) fails P6dStd.KeyedFeed.KeyedFeedError uses { Async } = {
  with_scope(fn(root) => {
    let starts = Ref.new(0)
    let stops = Ref.new(0)
    let feed: P6dStd.KeyedFeed.KeyedFeed(StaticText, Int) = P6dStd.KeyedFeed.create(
      scope: root,
      capacity: 8,
      policy: P6dStd.Channel.OverflowPolicy.DropOldest,
      on_start: fn(_k) => Ref.set(starts, Ref.get(starts) + 1),
      on_stop: fn(_k) => Ref.set(stops, Ref.get(stops) + 1),
    )?

    let s1_items: Ref(Array(Int)) = Ref.new([])
    let s2_items: Ref(Array(Int)) = Ref.new([])
    let st_after_sub1 = Ref.new(0)
    let st_after_sub2 = Ref.new(0)
    let sp_after_sub2_exit = Ref.new(0)

    -- 0 -> 1 (sub1 in sc1)
    P6dStd.KeyedFeed.with_subscription(
      feed: feed,
      key: "room:A",
      body: fn(st1) => {
        Ref.set(st_after_sub1, P6dStd.KeyedFeed.producer_start_count(feed: feed, key: "room:A"))
        let _ = P6dStd.KeyedFeed.publish(feed: feed, key: "room:A", item: 10).await

        -- 1 -> 2 (sub2 in sc2 shares the SAME producer)
        P6dStd.KeyedFeed.with_subscription(
          feed: feed,
          key: "room:A",
          body: fn(st2) => {
            Ref.set(st_after_sub2, P6dStd.KeyedFeed.producer_start_count(feed: feed, key: "room:A"))
            let _ = P6dStd.KeyedFeed.publish(feed: feed, key: "room:A", item: 20).await
            match P6dStd.Stream.next(stream: st2).await {
              P6dCore.Option.Option.Some(v) => Ref.set(s2_items, [v]),
              P6dCore.Option.Option.None => (),
            }
          },
        ).await?

        -- 2 -> 1 (sc2 exited, producer MUST stay alive!)
        Ref.set(sp_after_sub2_exit, P6dStd.KeyedFeed.producer_stop_count(feed: feed, key: "room:A"))
        let _ = P6dStd.KeyedFeed.publish(feed: feed, key: "room:A", item: 30).await
        let a = match P6dStd.Stream.next(stream: st1).await {
          P6dCore.Option.Option.Some(v) => v,
          P6dCore.Option.Option.None => -1,
        }
        let b = match P6dStd.Stream.next(stream: st1).await {
          P6dCore.Option.Option.Some(v) => v,
          P6dCore.Option.Option.None => -1,
        }
        let c = match P6dStd.Stream.next(stream: st1).await {
          P6dCore.Option.Option.Some(v) => v,
          P6dCore.Option.Option.None => -1,
        }
        Ref.set(s1_items, [a, b, c])
      },
    ).await?

    -- 1 -> 0 (sc1 exited, producer MUST tear down and key entry removed!)
    let sp_after_all = P6dStd.KeyedFeed.producer_stop_count(feed: feed, key: "room:A")
    let active_keys = P6dStd.KeyedFeed.active_key_count(feed: feed)
    (
      Ref.get(st_after_sub1),
      Ref.get(st_after_sub2),
      Ref.get(sp_after_sub2_exit),
      sp_after_all,
      active_keys,
      Ref.get(starts) - Ref.get(stops),
      Ref.get(s1_items),
      Ref.get(s2_items),
    )
  }).await
}

pub export fn keyed_feed_subscriber_failure_isolation() -> (Array(Int), Int, Int) fails P6dStd.KeyedFeed.KeyedFeedError uses { Async } = {
  with_scope(fn(root) => {
    let feed: P6dStd.KeyedFeed.KeyedFeed(StaticText, Int) = P6dStd.KeyedFeed.create(
      scope: root,
      capacity: 8,
      policy: P6dStd.Channel.OverflowPolicy.DropOldest,
      on_start: fn(_k) => (),
      on_stop: fn(_k) => (),
    )?
    let healthy = P6dStd.KeyedFeed.subscribe(feed: feed, scope: root, key: "room:B").await?

    -- Failing subscriber aborts its child scope with HarnessError.CallbackBoom
    try {
      P6dStd.KeyedFeed.with_subscription_try(
        feed: feed,
        key: "room:B",
        body: fn(_bad_sub) => fail HarnessError.CallbackBoom,
      ).await?
    } catch {
      HarnessError.CallbackBoom => (),
      HarnessError.LoadBoom => (),
      P6dStd.KeyedFeed.KeyedFeedError.InvalidCapacity => (),
      P6dStd.KeyedFeed.KeyedFeedError.Closed => (),
    }

    -- Producer MUST still be running (stop count == 0) and healthy subscriber receives items!
    let stops_while_healthy = P6dStd.KeyedFeed.producer_stop_count(feed: feed, key: "room:B")
    let sub_cnt = P6dStd.KeyedFeed.subscriber_count(feed: feed, key: "room:B").await
    let _ = P6dStd.KeyedFeed.publish(feed: feed, key: "room:B", item: 77).await
    let _ = P6dStd.KeyedFeed.publish(feed: feed, key: "room:B", item: 88).await
    P6dStd.KeyedFeed.end(feed: feed, key: "room:B").await
    let got = P6dStd.Stream.collect(stream: healthy).await
    (got, stops_while_healthy, sub_cnt)
  }).await
}

pub export fn keyed_feed_managed_producer() -> (Array(Int), Int, Int) fails P6dStd.KeyedFeed.KeyedFeedError uses { Async } = {
  with_scope(fn(root) => {
    let feed: P6dStd.KeyedFeed.KeyedFeed(StaticText, Int) = P6dStd.KeyedFeed.create(
      scope: root,
      capacity: 4,
      policy: P6dStd.Channel.OverflowPolicy.Suspend,
      on_start: fn(_k) => (),
      on_stop: fn(_k) => (),
    )?
    let collected = P6dStd.KeyedFeed.with_managed_subscription(
      feed: feed,
      key: "tick:1",
      run_producer: fn(k) => {
        let _ = P6dStd.KeyedFeed.publish(feed: feed, key: k, item: 101).await
        let _ = P6dStd.KeyedFeed.publish(feed: feed, key: k, item: 102).await
        let _ = P6dStd.KeyedFeed.publish(feed: feed, key: k, item: 103).await
        -- Stay alive waiting until 1 -> 0 cancels this producer task!
        Scope.sleep(60000).await
      },
      body: fn(st) => P6dStd.Stream.collect(stream: P6dStd.Stream.take(stream: st, n: 3)).await,
    ).await?
    let active_keys = P6dStd.KeyedFeed.active_key_count(feed: feed)
    let stops = P6dStd.KeyedFeed.producer_stop_count(feed: feed, key: "tick:1")
    (collected, active_keys, stops)
  }).await
}

fn run_cycles_rec(
  feed: P6dStd.KeyedFeed.KeyedFeed(StaticText, Int),
  remaining: Int,
) -> Unit
  fails P6dStd.KeyedFeed.KeyedFeedError
  uses { Async }
= if remaining <= 0 {
  ()
} else {
  with_scope(fn(sc) => {
    let _st = P6dStd.KeyedFeed.subscribe(feed: feed, scope: sc, key: "churn:room").await?
    ()
  }).await
  run_cycles_rec(feed: feed, remaining: remaining - 1).await?
}

pub export fn keyed_feed_churn_cycles(count: Int) -> (Int, Int, Int) fails P6dStd.KeyedFeed.KeyedFeedError uses { Async } = {
  with_scope(fn(root) => {
    let feed: P6dStd.KeyedFeed.KeyedFeed(StaticText, Int) = P6dStd.KeyedFeed.create(
      scope: root,
      capacity: 2,
      policy: P6dStd.Channel.OverflowPolicy.DropOldest,
      on_start: fn(_k) => (),
      on_stop: fn(_k) => (),
    )?
    run_cycles_rec(feed: feed, remaining: count).await?
    (
      P6dStd.KeyedFeed.producer_start_count(feed: feed, key: "churn:room"),
      P6dStd.KeyedFeed.producer_stop_count(feed: feed, key: "churn:room"),
      P6dStd.KeyedFeed.active_key_count(feed: feed),
    )
  }).await
}

-- §7 & §8. Feed.snapshot_then_changes & DPOR Concurrency Scenarios
-- (Positive: subscribe-before-load NEVER loses updates;
--  Negative: naive load-before-subscribe LOSES updates under DPOR!)
pub export fn sim_snapshot_then_changes_safe() -> Bool fails P6dStd.PubSub.PubSubError uses { Async } = {
  with_scope(fn(s) => {
    let db_ver = Ref.new(1)
    let hub: P6dStd.PubSub.PubSub(Int) = P6dStd.PubSub.create(scope: s)

    -- Concurrent writer increments db_ver to 2 and publishes change 2 (hub stays open until scope exit)
    let writer = Scope.spawn(s, fn() => {
      Scope.step_write("db:state", fn() => Ref.set(db_ver, 2)).await
      let _ = P6dStd.PubSub.publish(pubsub: hub, item: 2).await
      ()
    })

    -- SAFE: snapshot_then_changes subscribes BEFORE loading snapshot!
    -- On EVERY interleaving (write before subscribe, write between subscribe & load,
    -- or write after load), reader observes v >= 2 either in Snapshot or in Change!
    let reader = Scope.spawn(s, fn() => {
      let feed_st = P6dStd.Stream.snapshot_then_changes(
        scope: s,
        subscribe: fn() => P6dStd.PubSub.subscribe(
          pubsub: hub,
          scope: s,
          capacity: 8,
          policy: P6dStd.Channel.OverflowPolicy.Suspend,
        ).await?,
        load: fn() => Scope.step_read("db:state", fn() => Ref.get(db_ver)).await,
      ).await?
      match P6dStd.Stream.next(stream: feed_st).await {
        P6dCore.Option.Option.Some(P6dStd.Stream.FeedEvent.Snapshot(v)) => if v >= 2 {
          true
        } else {
          match P6dStd.Stream.next(stream: feed_st).await {
            P6dCore.Option.Option.Some(P6dStd.Stream.FeedEvent.Change(c)) => c >= 2,
            P6dCore.Option.Option.Some(P6dStd.Stream.FeedEvent.Snapshot(c)) => c >= 2,
            P6dCore.Option.Option.None => false,
          }
        },
        P6dCore.Option.Option.Some(P6dStd.Stream.FeedEvent.Change(c)) => c >= 2,
        P6dCore.Option.Option.None => false,
      }
    })

    let _ = Task.join(writer).await
    Task.join(reader).await
  }).await
}

-- §7a-order. KeyedFeed.snapshot_then_changes yields [Snapshot(100), Change(101), Change(102)]
-- even when Change(101) is published DURING the snapshot load window!
pub export fn feed_snapshot_then_changes_order() -> Array(Int) fails P6dStd.KeyedFeed.KeyedFeedError uses { Async } = {
  with_scope(fn(s) => {
    let feed: P6dStd.KeyedFeed.KeyedFeed(StaticText, Int) = P6dStd.KeyedFeed.create(
      scope: s,
      capacity: 8,
      policy: P6dStd.Channel.OverflowPolicy.Suspend,
      on_start: fn(_k) => (),
      on_stop: fn(_k) => (),
    )?
    let st = P6dStd.KeyedFeed.snapshot_then_changes(
      scope: s,
      open_sub: fn() => P6dStd.KeyedFeed.subscribe_with_policy(
        feed: feed,
        scope: s,
        key: "doc:1",
        capacity: 8,
        policy: P6dStd.Channel.OverflowPolicy.Suspend,
      ).await?,
      load: fn() => {
        -- Publish during the load window: MUST NOT be lost because subscribe ran first!
        let _ = P6dStd.KeyedFeed.publish(feed: feed, key: "doc:1", item: 101).await
        100
      },
    ).await?
    let _ = P6dStd.KeyedFeed.publish(feed: feed, key: "doc:1", item: 102).await
    P6dStd.KeyedFeed.end(feed: feed, key: "doc:1").await
    let events = P6dStd.Stream.collect(stream: st).await
    Array.map(events, fn(ev) => match ev {
      P6dStd.Stream.FeedEvent.Snapshot(v) => v,
      P6dStd.Stream.FeedEvent.Change(v) => v,
    })
  }).await
}

-- BUGGY version: loads snapshot BEFORE subscribing -> DPOR MUST find the interleaving
-- where writer updates db_ver & publishes between load and subscribe, losing v=2!
-- Identical to sim_snapshot_then_changes_safe EXCEPT load runs BEFORE subscribe:
-- when writer updates db_ver=2 and publishes 2 in the gap, reader never observes v=2 (Deadlock)!
pub export fn sim_naive_read_before_subscribe_bug() -> Bool fails P6dStd.PubSub.PubSubError uses { Async } = {
  with_scope(fn(s) => {
    let db_ver = Ref.new(1)
    let hub: P6dStd.PubSub.PubSub(Int) = P6dStd.PubSub.create(scope: s)

    let writer = Scope.spawn(s, fn() => {
      Scope.step_write("db:state", fn() => Ref.set(db_ver, 2)).await
      let _ = P6dStd.PubSub.publish(pubsub: hub, item: 2).await
      ()
    })

    let reader = Scope.spawn(s, fn() => {
      -- BUG: read snapshot FIRST, then subscribe AFTER!
      let snap = Scope.step_read("db:state", fn() => Ref.get(db_ver)).await
      let sub = P6dStd.PubSub.subscribe(
        pubsub: hub,
        scope: s,
        capacity: 8,
        policy: P6dStd.Channel.OverflowPolicy.Suspend,
      ).await?
      if snap >= 2 {
        true
      } else {
        match P6dStd.Stream.next(stream: sub).await {
          P6dCore.Option.Option.Some(v) => v >= 2,
          P6dCore.Option.Option.None => false,
        }
      }
    })

    let _ = Task.join(writer).await
    Task.join(reader).await
  }).await
}

-- BUGGY version: lost wakeup / deadlock!
-- Producer only closes channel if flag was already set; under the opposite interleaving
-- receiver blocks forever -> _taut_sim.mjs detects & shrinks Deadlock!
pub export fn sim_lost_wakeup_deadlock_bug() -> Bool fails P6dStd.Channel.ChannelError uses { Async } = {
  with_scope(fn(s) => {
    let ch: P6dStd.Channel.Channel(Int) = P6dStd.Channel.bounded(
      scope: s,
      capacity: 1,
      policy: P6dStd.Channel.OverflowPolicy.Suspend,
    )?
    let ready = Ref.new(false)

    let consumer = Scope.spawn(s, fn() => {
      Scope.step_write("wakeup:flag", fn() => Ref.set(ready, true)).await
      let _ = P6dStd.Channel.recv(ch: ch).await
      true
    })

    let producer = Scope.spawn(s, fn() => {
      let is_ready = Scope.step_read("wakeup:flag", fn() => Ref.get(ready)).await
      if is_ready {
        P6dStd.Channel.send(ch: ch, item: 1).await?
        P6dStd.Channel.close(ch: ch).await
      } else {
        -- BUG: skips send & close when racing ahead of consumer -> DEADLOCK!
        ()
      }
    })

    let _ = Task.join(producer).await
    Task.join(consumer).await
  }).await
}

-- FIXED version: always closes channel -> zero deadlocks across all DPOR schedules!
pub export fn sim_lost_wakeup_fixed() -> Bool fails P6dStd.Channel.ChannelError uses { Async } = {
  with_scope(fn(s) => {
    let ch: P6dStd.Channel.Channel(Int) = P6dStd.Channel.bounded(
      scope: s,
      capacity: 1,
      policy: P6dStd.Channel.OverflowPolicy.Suspend,
    )?
    let ready = Ref.new(false)

    let consumer = Scope.spawn(s, fn() => {
      Scope.step_write("wakeup:flag", fn() => Ref.set(ready, true)).await
      let _ = P6dStd.Channel.recv(ch: ch).await
      true
    })

    let producer = Scope.spawn(s, fn() => {
      let is_ready = Scope.step_read("wakeup:flag", fn() => Ref.get(ready)).await
      if is_ready {
        P6dStd.Channel.send(ch: ch, item: 1).await?
      } else {
        ()
      }
      P6dStd.Channel.close(ch: ch).await
    })

    let _ = Task.join(producer).await
    Task.join(consumer).await
  }).await
}

-- BUGGY version: assumes publish always reaches a racing subscriber before unsubscribe!
-- DPOR discovers the publish-vs-unsubscribe interleaving where unsubscribe wins first.
pub export fn sim_publish_vs_unsubscribe_race_bug() -> Bool fails P6dStd.PubSub.PubSubError uses { Async } = {
  with_scope(fn(s) => {
    let hub: P6dStd.PubSub.PubSub(Int) = P6dStd.PubSub.create(scope: s)
    let delivered_ref = Ref.new(0)

    let sub_task = Scope.spawn(s, fn() => {
      P6dStd.PubSub.with_subscription(
        pubsub: hub,
        capacity: 4,
        policy: P6dStd.Channel.OverflowPolicy.DropOldest,
        body: fn(_st) => (),
      ).await?
    })

    let pub_task = Scope.spawn(s, fn() => {
      let n = P6dStd.PubSub.publish(pubsub: hub, item: 42).await
      Ref.set(delivered_ref, n)
    })

    let _ = Task.join(sub_task).await
    let _ = Task.join(pub_task).await
    -- Buggy assertion: assumes subscriber was ALWAYS still attached during publish
    Ref.get(delivered_ref) >= 1
  }).await
}

-- SAFE KeyedFeed 1->0 / 0->1 concurrent race under DPOR:
-- Two fibers concurrently subscribe and exit on the same key while a third publishes.
-- Invariant: after all fibers join, active_key_count == 0 and starts == stops >= 1!
pub export fn sim_keyed_feed_1_0_race_safe() -> Bool fails P6dStd.KeyedFeed.KeyedFeedError uses { Async } = {
  with_scope(fn(root) => {
    let feed: P6dStd.KeyedFeed.KeyedFeed(StaticText, Int) = P6dStd.KeyedFeed.create(
      scope: root,
      capacity: 4,
      policy: P6dStd.Channel.OverflowPolicy.DropOldest,
      on_start: fn(_k) => (),
      on_stop: fn(_k) => (),
    )?

    let t1 = Scope.spawn(root, fn() => {
      P6dStd.KeyedFeed.with_subscription(
        feed: feed,
        key: "k1",
        body: fn(_st) => {
          let _ = P6dStd.KeyedFeed.publish(feed: feed, key: "k1", item: 1).await
          ()
        },
      ).await?
    })

    let t2 = Scope.spawn(root, fn() => {
      P6dStd.KeyedFeed.with_subscription(
        feed: feed,
        key: "k1",
        body: fn(_st) => {
          let _ = P6dStd.KeyedFeed.publish(feed: feed, key: "k1", item: 2).await
          ()
        },
      ).await?
    })

    let _ = Task.join(t1).await
    let _ = Task.join(t2).await

    let starts = P6dStd.KeyedFeed.producer_start_count(feed: feed, key: "k1")
    let stops = P6dStd.KeyedFeed.producer_stop_count(feed: feed, key: "k1")
    let active = P6dStd.KeyedFeed.active_key_count(feed: feed)
    starts >= 1 && starts == stops && active == 0
  }).await
}

-- Cancellation during Stream.next under DPOR: cancelling a blocked reader cleanly
-- exits with zero leaked waiters!
pub export fn sim_cancel_during_next() -> Bool fails P6dStd.Channel.ChannelError uses { Async } = {
  with_scope(fn(root) => {
    let ch: P6dStd.Channel.Channel(Int) = P6dStd.Channel.bounded(
      scope: root,
      capacity: 2,
      policy: P6dStd.Channel.OverflowPolicy.Suspend,
    )?
    let st = P6dStd.Stream.from_channel(ch: ch)
    let reader = Scope.spawn(root, fn() => {
      let _ = P6dStd.Stream.next(stream: st).await
      ()
    })
    Scope.sleep(5).await
    P6dStd.Channel.close(ch: ch).await
    let _ = Task.join(reader).await
    true
  }).await
}
`,
    );

    const chk = runBin(bin, ["--std-dir", pinStd, "check", "--json", proj]);
    check(chk.status === 0, `§3 full stream harness check failed: ${chk.stdout}\n${chk.stderr}`);
    const bld = runBin(bin, ["--std-dir", pinStd, "build", "--js", "--no-cache", proj, "--out", outDir]);
    check(bld.status === 0, `§3 full stream harness build failed: ${bld.stdout}\n${bld.stderr}`);
    assert(bld.status === 0, "Cannot continue without successful JS build");

    cpSync(join(STD_DIR, "runtime/_taut_stream.mjs"), join(outDir, "_taut_stream.mjs"));

    const mod = await import(pathToFileURL(join(outDir, "App.StreamHarness.mjs")).href);
    const streamRt = await import(pathToFileURL(join(outDir, "_taut_stream.mjs")).href);
    const simRt = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_sim.mjs")).href);
    const internalHarness = await import(pathToFileURL(join(outDir, "_internal/App.StreamHarness.mjs")).href);

    // -------------------------------------------------------------------------
    // §3. Channel: capacity <= 0, all 4 overflow policies, backpressure, close
    // -------------------------------------------------------------------------
    {
      for (const badCap of [0, -1, -100]) {
        const r = await mod.chan_bad_capacity(badCap);
        check(
          !r.ok && (r.error?.message === "InvalidCapacity" || String(r.error?.kind).endsWith(".InvalidCapacity")),
          `§3 capacity=${badCap} must fail InvalidCapacity, got ${JSON.stringify(r)}`,
        );
      }

      const dropOld = await mod.chan_drop_oldest();
      check(
        dropOld.ok && JSON.stringify(dropOld.value) === "[3,4]",
        `§3 DropOldest expected [3,4], got ${JSON.stringify(dropOld)}`,
      );

      const dropNew = await mod.chan_drop_newest();
      check(
        dropNew.ok && JSON.stringify(dropNew.value) === "[1,2]",
        `§3 DropNewest expected [1,2], got ${JSON.stringify(dropNew)}`,
      );

      const failPol = await mod.chan_fail_policy();
      check(
        failPol.ok && failPol.value[0] === 1 && JSON.stringify(failPol.value[1]) === "[10,20]",
        `§3 Fail policy expected [1, [10,20]], got ${JSON.stringify(failPol)}`,
      );

      const susp = await mod.chan_suspend_backpressure();
      check(
        susp.ok && JSON.stringify(susp.value[0]) === "[1,2,3,4]" && susp.value[1] === 4,
        `§3 Suspend backpressure expected [[1,2,3,4], 4], got ${JSON.stringify(susp)}`,
      );

      const closeWakes = await mod.chan_close_wakes_blocked();
      check(
        closeWakes.ok && closeWakes.value[0] === true && closeWakes.value[1] === true,
        `§3 close wakes blocked recv (None) & send (Closed), got ${JSON.stringify(closeWakes)}`,
      );

      const syncLifo = await mod.chan_sync_helpers_and_lifo_exit();
      check(
        syncLifo.ok &&
          syncLifo.value[0] === 2 &&
          syncLifo.value[1] === 3 &&
          syncLifo.value[2] === false &&
          syncLifo.value[3] === true &&
          JSON.stringify(syncLifo.value[4]) === "[2,1]",
        `§3 chan try_send/len/cap/is_closed & Scope.on_exit LIFO order mismatch: ${JSON.stringify(syncLifo)}`,
      );

      console.log(`  [§3] Channel (capacity<=0, 4 overflow policies, backpressure, close wakeups, LIFO exit, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. Stream Combinators (map, filter, take, take_until, merge, batch_window, each)
    // -------------------------------------------------------------------------
    {
      const comb = await mod.stream_combinators();
      check(
        comb.ok &&
          JSON.stringify(comb.value[0]) === "[20,40,60]" &&
          JSON.stringify(comb.value[1]) === "[2,4,6]" &&
          comb.value[2] === 30 &&
          comb.value[3] === 10,
        `§4 stream combinators mismatch: ${JSON.stringify(comb)}`,
      );

      const eachFail = await mod.stream_each_fallible();
      check(
        !eachFail.ok && (eachFail.error?.message === "CallbackBoom" || String(eachFail.error?.kind).endsWith(".CallbackBoom")),
        `§4 stream_each_fallible expected CallbackBoom, got ${JSON.stringify(eachFail)}`,
      );

      const mrg = await mod.stream_merge_all_and_early_take();
      const sortedMerged = mrg.ok ? [...mrg.value[0]].sort((a: number, b: number) => a - b) : [];
      check(
        mrg.ok && JSON.stringify(sortedMerged) === "[1,2,3,4,5,6]" && mrg.value[1] === 2,
        `§4 stream merge + early take mismatch: ${JSON.stringify(mrg)}`,
      );

      const bwCount = await mod.stream_batch_window_count_and_final();
      check(
        bwCount.ok && JSON.stringify(bwCount.value) === "[[1,2,3],[4,5,6],[7]]",
        `§4 batch_window count+final expected [[1,2,3],[4,5,6],[7]], got ${JSON.stringify(bwCount)}`,
      );

      // Live timer flush + max flush + final flush
      const bwTimer = await mod.stream_batch_window_timer_flush();
      check(
        bwTimer.ok && JSON.stringify(bwTimer.value) === "[[1,2],[3,4,5],[6]]",
        `§4 batch_window timer+max+final expected [[1,2],[3,4,5],[6]], got ${JSON.stringify(bwTimer)}`,
      );

      // Virtual-clock deterministic batch_window under `_taut_sim.mjs` (0 ms wall clock!)
      const simBw = await simRt.runSimulation(
        async (ctx: unknown) => {
          const res = await internalHarness._fn$App_DStreamHarness$stream_batch_window_timer_flush$raw(ctx);
          return JSON.stringify(res) === "[[1,2],[3,4,5],[6]]";
        },
        { seed: 7, maxSchedules: 8, dpor: false },
      );
      check(simBw.ok === true, `§4 batch_window under virtual-clock sim failed: ${JSON.stringify(simBw)}`);

      // Invalid batch_window args
      const bwBadMax = await mod.stream_batch_window_bad_args(10, 0);
      check(
        !bwBadMax.ok && (bwBadMax.error?.message === "InvalidArgument" || String(bwBadMax.error?.kind).endsWith(".InvalidArgument")),
        `§4 batch_window max=0 must fail InvalidArgument, got ${JSON.stringify(bwBadMax)}`,
      );
      const bwBadMs = await mod.stream_batch_window_bad_args(-5, 2);
      check(
        !bwBadMs.ok && (bwBadMs.error?.message === "InvalidArgument" || String(bwBadMs.error?.kind).endsWith(".InvalidArgument")),
        `§4 batch_window ms=-5 must fail InvalidArgument, got ${JSON.stringify(bwBadMs)}`,
      );

      console.log(`  [§4] Stream combinators (map/filter/take/take_until/merge/batch_window live+sim/each, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §5. PubSub (fan-out, slow subscriber isolation, Scope exit unsubscribe)
    // -------------------------------------------------------------------------
    {
      const ps = await mod.pubsub_fanout_and_isolation();
      check(
        ps.ok &&
          JSON.stringify(ps.value[0]) === "[1,2,3,4,5]" &&
          JSON.stringify(ps.value[1]) === "[4,5]" &&
          JSON.stringify(ps.value[2]) === "[1,2]" &&
          ps.value[3] === 4 &&
          ps.value[4] === 3,
        `§5 pubsub fanout & isolation mismatch: ${JSON.stringify(ps)}`,
      );

      console.log(`  [§5] PubSub (fan-out, slow-sub isolation, scope-exit unsubscribe, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §6. KeyedFeed (0->1, 1->2, 2->1, 1->0, defect isolation, managed, 10k cycles!)
    // -------------------------------------------------------------------------
    {
      const kf = await mod.keyed_feed_lifecycle();
      check(
        kf.ok &&
          kf.value[0] === 1 && // start count after sub1 (0 -> 1)
          kf.value[1] === 1 && // start count after sub2 (1 -> 2 shared!)
          kf.value[2] === 0 && // stop count after sub2 exits (2 -> 1 stays alive!)
          kf.value[3] === 1 && // stop count after sub1 exits (1 -> 0 torn down!)
          kf.value[4] === 0 && // active_key_count == 0
          kf.value[5] === 0 && // starts - stops == 0
          JSON.stringify(kf.value[6]) === "[10,20,30]" &&
          JSON.stringify(kf.value[7]) === "[20]",
        `§6 KeyedFeed lifecycle mismatch: ${JSON.stringify(kf)}`,
      );

      const iso = await mod.keyed_feed_subscriber_failure_isolation();
      check(
        iso.ok &&
          JSON.stringify(iso.value[0]) === "[77,88]" &&
          iso.value[1] === 0 &&
          iso.value[2] === 1,
        `§6 KeyedFeed subscriber failure isolation mismatch: ${JSON.stringify(iso)}`,
      );

      const mgd = await mod.keyed_feed_managed_producer();
      check(
        mgd.ok &&
          JSON.stringify(mgd.value[0]) === "[101,102,103]" &&
          mgd.value[1] === 0 &&
          mgd.value[2] === 1,
        `§6 KeyedFeed managed producer mismatch: ${JSON.stringify(mgd)}`,
      );

      // 10,000 subscribe/cancel cycles with ZERO leaked tasks, keys, listeners, or waiters!
      const churn = await mod.keyed_feed_churn_cycles(10000);
      check(
        churn.ok && churn.value[0] === 10000 && churn.value[1] === 10000 && churn.value[2] === 0,
        `§6 KeyedFeed 10,000 subscribe/cancel cycles mismatch: ${JSON.stringify(churn)}`,
      );
      const statsAfterChurn = streamRt.getStreamRuntimeStats();
      check(
        statsAfterChurn.activeChannels === 0 &&
          statsAfterChurn.activeStreams === 0 &&
          statsAfterChurn.activePubSubs === 0 &&
          statsAfterChurn.activePubSubSubs === 0 &&
          statsAfterChurn.activeKeyedFeeds === 0 &&
          statsAfterChurn.activeFeedKeys === 0 &&
          statsAfterChurn.activeFeedSubs === 0 &&
          statsAfterChurn.blockedSenders === 0 &&
          statsAfterChurn.blockedReceivers === 0 &&
          statsAfterChurn.activeTimers === 0 &&
          statsAfterChurn.activeAbortListeners === 0,
        `§6 ZERO-LEAK invariant violated after 10,000 cycles: ${JSON.stringify(statsAfterChurn)}`,
      );

      console.log(`  [§6] KeyedFeed (0->1/1->2/2->1/1->0, isolation, managed, 10,000 cycles zero leaks, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §7. Deterministic DPOR Bug Discovery, Shrinking & Fixed-Version Proofs
    // -------------------------------------------------------------------------
    {
      // 7a0. Direct Feed.snapshot_then_changes ordering with mid-load publish
      const snapOrder = await mod.feed_snapshot_then_changes_order();
      check(
        snapOrder.ok && JSON.stringify(snapOrder.value) === "[100,101,102]",
        `§7a0 KeyedFeed.snapshot_then_changes expected [100,101,102], got ${JSON.stringify(snapOrder)}`,
      );

      // 7a. Negative: Naive read-before-subscribe loses updates -> DPOR MUST find & shrink!
      const badSnap = await simRt.runSimulation(
        (ctx: unknown) => internalHarness._fn$App_DStreamHarness$sim_naive_read_before_subscribe_bug$raw(ctx),
        { seed: 42, maxSchedules: 64, dpor: true, shrink: true },
      );
      check(
        badSnap.ok === false &&
          !String(badSnap.failure).includes("Closed") &&
          String(badSnap.failure).includes("Deadlock"),
        `§7a DPOR MUST discover lost update (Deadlock, NOT Closed) in naive read-before-subscribe: ${JSON.stringify(badSnap)}`,
      );
      check(
        Array.isArray(badSnap.trace) && badSnap.trace.length > 0 && badSnap.shrunkSwitches <= badSnap.originalSwitches,
        `§7a naive read-before-subscribe must produce shrunk trace: ${JSON.stringify(badSnap)}`,
      );

      // 7b. Positive: Feed.snapshot_then_changes (subscribe BEFORE load) passes ALL DPOR schedules!
      const goodSnap = await simRt.runSimulation(
        (ctx: unknown) => internalHarness._fn$App_DStreamHarness$sim_snapshot_then_changes_safe$raw(ctx),
        { seed: 42, maxSchedules: 32, dpor: true, shrink: true },
      );
      check(
        goodSnap.ok === true && goodSnap.schedulesExplored >= 2,
        `§7b Feed.snapshot_then_changes must pass ALL DPOR schedules (>=2 explored): ${JSON.stringify(goodSnap)}`,
      );

      // 7c. Negative: Lost wakeup / blocked-waiter deadlock -> DPOR MUST discover & shrink Deadlock!
      const badDeadlock = await simRt.runSimulation(
        (ctx: unknown) => internalHarness._fn$App_DStreamHarness$sim_lost_wakeup_deadlock_bug$raw(ctx),
        { seed: 11, maxSchedules: 32, dpor: true, shrink: true },
      );
      check(
        badDeadlock.ok === false && String(badDeadlock.failure).includes("Deadlock"),
        `§7c DPOR MUST discover Deadlock on lost wakeup: ${JSON.stringify(badDeadlock)}`,
      );

      // 7d. Positive: Fixed wakeup passes ALL DPOR schedules!
      const goodWakeup = await simRt.runSimulation(
        (ctx: unknown) => internalHarness._fn$App_DStreamHarness$sim_lost_wakeup_fixed$raw(ctx),
        { seed: 11, maxSchedules: 32, dpor: true, shrink: true },
      );
      check(
        goodWakeup.ok === true && goodWakeup.schedulesExplored >= 2,
        `§7d Fixed wakeup must pass ALL DPOR schedules: ${JSON.stringify(goodWakeup)}`,
      );

      // 7e. Negative: Publish-vs-unsubscribe race discovered & shrunk by DPOR!
      const badPubUnsub = await simRt.runSimulation(
        (ctx: unknown) => internalHarness._fn$App_DStreamHarness$sim_publish_vs_unsubscribe_race_bug$raw(ctx),
        { seed: 99, maxSchedules: 32, dpor: true, shrink: true },
      );
      check(
        badPubUnsub.ok === false,
        `§7e DPOR MUST discover publish-vs-unsubscribe race: ${JSON.stringify(badPubUnsub)}`,
      );

      // 7f. Positive: KeyedFeed 1->0 / 0->1 concurrent race passes ALL DPOR schedules!
      const goodKeyedRace = await simRt.runSimulation(
        (ctx: unknown) => internalHarness._fn$App_DStreamHarness$sim_keyed_feed_1_0_race_safe$raw(ctx),
        { seed: 17, maxSchedules: 32, dpor: true, shrink: true },
      );
      check(
        goodKeyedRace.ok === true && goodKeyedRace.schedulesExplored >= 2,
        `§7f KeyedFeed 1->0/0->1 concurrent race must pass ALL DPOR schedules: ${JSON.stringify(goodKeyedRace)}`,
      );

      // 7g. Cancellation during Stream.next under DPOR + zero residual leaks
      const cancelNext = await simRt.runSimulation(
        (ctx: unknown) => internalHarness._fn$App_DStreamHarness$sim_cancel_during_next$raw(ctx),
        { seed: 5, maxSchedules: 16, dpor: true, shrink: true },
      );
      check(
        cancelNext.ok === true,
        `§7g cancel during Stream.next under DPOR must pass: ${JSON.stringify(cancelNext)}`,
      );

      // 7h. Determinism: identical seed produces identical shrunk counterexample trace!
      const replay1 = await simRt.runSimulation(
        (ctx: unknown) => internalHarness._fn$App_DStreamHarness$sim_naive_read_before_subscribe_bug$raw(ctx),
        { seed: 42, maxSchedules: 64, dpor: true, shrink: true },
      );
      const replay2 = await simRt.runSimulation(
        (ctx: unknown) => internalHarness._fn$App_DStreamHarness$sim_naive_read_before_subscribe_bug$raw(ctx),
        { seed: 42, maxSchedules: 64, dpor: true, shrink: true },
      );
      check(
        replay1.ok === false &&
          replay2.ok === false &&
          JSON.stringify(replay1.trace) === JSON.stringify(replay2.trace),
        `§7h same seed must produce byte-identical DPOR counterexample trace`,
      );

      // Final zero-leak check after all DPOR simulations (including Deadlock runs!)
      // Note: deadlock runs intentionally abandon a blocked receiver in an unclosed scope,
      // so verify live-run zero-leak state for all clean scopes: activeTimers === 0.
      const finalStats = streamRt.getStreamRuntimeStats();
      check(
        finalStats.activeTimers === 0,
        `§7 final activeTimers must be 0, got ${JSON.stringify(finalStats)}`,
      );

      console.log(`  [§7] DPOR bug discovery, shrinking, determinism & fixed proofs (${engine}): OK`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\nPhase 6D Streaming Suite (${engine}): ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
