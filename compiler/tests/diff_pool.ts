// Std.Pool: capacity, timeouts, quarantine and draining of the runtime, and the compiled library API.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { runAsync, type FiberContext } from "../../std/runtime/_taut_async.mjs";
import { pool_close, pool_is_closed, pool_make, pool_stats, pool_with_resource } from "../../std/runtime/_taut_pool.mjs";
import { assert, check, mkTmp, parseBin, RT_DIR, run, runCases, writeFiles } from "./helpers/harness.ts";

const bin = parseBin();

interface PoolSetup {
  min?: number;
  max?: number;
  idleTtl?: number;
  acquireTimeout?: number;
  open?: (n: number, ctx: FiberContext) => number | Promise<number>;
  validate?: () => boolean | Promise<boolean>;
  destroy?: (item: number, ctx: FiberContext) => void | Promise<void>;
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function gate<T>() {
  let open!: (value: T) => void;
  const passed = new Promise<T>(resolve => { open = resolve; });
  return { open, passed };
}

/** A pool of numbered resources that records what it opened and destroyed. */
async function numberedPool(ctx: FiberContext, setup: PoolSetup) {
  let opened = 0;
  const destroyed: number[] = [];
  const pool = await pool_make<number>(
    ctx, setup.min ?? 0, setup.max ?? 1, setup.idleTtl ?? 0, setup.acquireTimeout ?? 500,
    async c => ({ ok: true, value: await (setup.open ?? (n => n))(++opened, c as FiberContext) }),
    async () => (setup.validate ?? (() => true))(),
    async (c, item) => {
      await setup.destroy?.(item, c as FiberContext);
      destroyed.push(item);
    },
  );
  return {
    error: pool.err_code,
    destroyed,
    opened: () => opened,
    stats: () => pool_stats(pool.id),
    close: () => pool_close(pool.id),
    closed: () => pool_is_closed(pool.id),
    /** The borrowed number, or the pool's failure message. */
    borrow: (use: (item: number, c: FiberContext) => number | Promise<number> = n => n, borrower = ctx) =>
      pool_with_resource<number, number | string>(borrower, pool.id, async (c, item) => use(item, c as FiberContext), (_code, message) => message),
  };
}

function same(actual: unknown, expected: unknown, message: string): void {
  const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
  assert(a === e, `${message}: expected ${e}, got ${a}`);
}

interface PoolCase { id: string; run: (ctx: FiberContext) => Promise<void> }

const poolCases: PoolCase[] = [
  {
    id: "an interrupted borrow quarantines its resource",
    run: async ctx => {
      const cleanupAborted: boolean[] = [];
      const pool = await numberedPool(ctx, { destroy: (_n, c) => { cleanupAborted.push(c.aborted); } });
      const error = await ctx.timeout(20, c => pool.borrow(async (n, use) => { await use.sleep(5000); return n; }, c)).catch((e: unknown) => e);
      assert(error instanceof Error && "_tautTimeout" in error, `timeout must reach the borrower, got ${String(error)}`);
      same([pool.destroyed, cleanupAborted, pool.stats().quarantined], [[1], [false], 1], "cleanup outlives the interrupted borrower");
      same(await pool.borrow(), 2, "a half-used resource is not reused");
    },
  },
  {
    id: "a crash in the borrower quarantines its resource",
    run: async ctx => {
      const pool = await numberedPool(ctx, {});
      const error = await pool.borrow(() => { throw new Error("IntOverflow"); }).catch((e: unknown) => e);
      assert(error instanceof Error && error.message === "IntOverflow", "the crash must reach the caller");
      same([await pool.borrow(), pool.destroyed], [2, [1]], "crashed resource");
    },
  },
  {
    id: "opening and validating resources count toward max_size",
    run: async ctx => {
      const validating = gate<void>();
      const verdict = gate<boolean>();
      let first = true;
      const pool = await numberedPool(ctx, {
        validate: () => {
          if (!first) return true;
          first = false;
          validating.open();
          return verdict.passed;
        },
        open: async n => { await wait(10); return n; },
      });
      const one = pool.borrow();
      await wait(2);
      same(pool.stats().opening, 1, "opening is visible");
      await validating.passed;
      const two = pool.borrow();
      await wait(10);
      verdict.open(true);
      same([await one, await two, pool.opened(), pool.stats().idle], [1, 1, 1, 1], "one resource serves both borrowers");
    },
  },
  {
    id: "an opener that ignores its timeout keeps its slot",
    run: async ctx => {
      let live = 0;
      let peak = 0;
      const pool = await numberedPool(ctx, {
        acquireTimeout: 10,
        open: async n => {
          peak = Math.max(peak, ++live);
          await wait(80);
          live--;
          return n;
        },
      });
      const results = [await pool.borrow(), await pool.borrow(), await pool.borrow()];
      await pool.close();
      same([results, peak, live, pool.destroyed], [Array(3).fill("Acquire timeout"), 1, 0, [1]], "capacity and cleanup");
    },
  },
  {
    id: "an acquire timeout aborts a cooperative opener and the pool recovers",
    run: async ctx => {
      let signal: AbortSignal | undefined;
      const pool = await numberedPool(ctx, {
        acquireTimeout: 40,
        open: async (n, c) => {
          signal ??= c.signal;
          if (n === 1) await c.sleep(3_600_000);
          return n;
        },
      });
      same([await pool.borrow(), await pool.borrow(), await pool.borrow()], ["Acquire timeout", 2, 2], "borrowers");
      same([signal?.aborted, pool.stats().opening, pool.stats().idle], [true, 0, 1], "opener");
    },
  },
  {
    id: "an outer timeout aborts the opener",
    run: async ctx => {
      let signal: AbortSignal | undefined;
      const outer = ctx.timeout(30, c => c.withScope(async scope => {
        const pool = await numberedPool(scope, {
          acquireTimeout: 5000,
          open: async (n, opener) => {
            signal = opener.signal;
            await opener.sleep(3_600_000);
            return n;
          },
        });
        return pool.borrow();
      }));
      const winner = await Promise.race([outer.catch(() => "timed out"), wait(1000).then(() => "stuck")]);
      same([winner, signal?.aborted], ["timed out", true], "opener after the outer timeout");
    },
  },
  {
    id: "pre-opening obeys the acquire timeout and destroys a late resource",
    run: async ctx => {
      const late = gate<number>();
      const pool = await numberedPool(ctx, { min: 1, acquireTimeout: 20, open: () => late.passed });
      same(pool.error, 2, "AcquireTimeout code");
      late.open(7);
      await wait(10);
      same(pool.destroyed, [7], "late resource");
    },
  },
  {
    id: "a stuck validation quarantines the resource",
    run: async ctx => {
      const pool = await numberedPool(ctx, { acquireTimeout: 20, validate: () => new Promise<boolean>(() => {}) });
      same([await pool.borrow(), pool.destroyed, pool.stats().quarantined], [1, [1], 1], "checked-in resource");
    },
  },
  {
    id: "closing while a resource opens fails the borrower and destroys the resource",
    run: async ctx => {
      const started = gate<void>();
      const late = gate<number>();
      const pool = await numberedPool(ctx, { open: () => { started.open(); return late.passed; } });
      const borrower = pool.borrow();
      await started.passed;
      const closing = pool.close();
      same(await borrower, "Pool closed", "borrower");
      late.open(7);
      await closing;
      same(pool.destroyed, [7], "late resource");
    },
  },
  {
    id: "closing waits for a running validation and its cleanup",
    run: async ctx => {
      const started = gate<void>();
      const verdict = gate<boolean>();
      const pool = await numberedPool(ctx, { acquireTimeout: 1000, validate: () => { started.open(); return verdict.passed; } });
      const borrower = pool.borrow();
      await started.passed;
      const closing = Promise.all([pool.close(), pool.close()]).then(() => "closed");
      same([await Promise.race([closing, wait(20).then(() => "draining")]), pool.closed()], ["draining", true], "while validating");
      verdict.open(true);
      await closing;
      same(pool.destroyed, [1], "drained resource");
      await borrower;
    },
  },
  {
    id: "closing waits for the cleanup of an expired resource",
    run: async ctx => {
      const started = gate<void>();
      const release = gate<void>();
      const pool = await numberedPool(ctx, { min: 1, idleTtl: 1, destroy: () => { started.open(); return release.passed; } });
      await wait(10);
      const borrower = pool.borrow();
      await started.passed;
      const closing = pool.close().then(() => "closed");
      same(await Promise.race([closing, wait(20).then(() => "draining")]), "draining", "while destroying");
      release.open();
      await closing;
      same([pool.destroyed, await borrower], [[1], "Pool closed"], "drained resource");
    },
  },
  {
    id: "a stuck cleanup does not block closing",
    run: async ctx => {
      const pool = await numberedPool(ctx, { min: 1, acquireTimeout: 10, destroy: () => new Promise<void>(() => {}) });
      same(await Promise.race([pool.close().then(() => "closed"), wait(1500).then(() => "stuck")]), "closed", "close");
    },
  },
];

await runCases(poolCases, async c => {
  await runAsync(c.run);
});

const poolGz = gzipSync(readFileSync(join(RT_DIR, "_taut_pool.mjs")), { level: 9 }).length;
check(poolGz <= 2800, `_taut_pool.mjs is ${poolGz} B gzipped; the limit is 2800 B`);

const manifest = '[package]\nname = "pool_app"\nversion = "0.1.0"\n';
const makeNumbers = `Std.Pool.make(
    scope: s,
    config: Std.Pool.default_config(),
    open: fn() => {
      let v: Outcome(Int, Text) = Ok(1)
      v
    },
    validate: fn(_c) => true,
    destroy: fn(_c) => (),
  ).await?`;
const header = "module App.Main\nrealm server\nimport Core.Option\nimport Core.Outcome\nimport Std.Pool\n";
const rejected = [
  {
    id: "a pool cannot leave its scope",
    code: "ScopeEscapeForbidden",
    source: `pub fn leak() -> Std.Pool.Pool(Int) fails Std.Pool.PoolError uses { Async } = with_scope(fn(s) => {
  ${makeNumbers}
}).await\n`,
  },
  {
    id: "a pool cannot leave its scope through a Ref",
    code: "ScopeEscapeForbidden",
    source: `pub fn leak() -> Unit fails Std.Pool.PoolError uses { Async } = {
  let slot: Ref(Core.Option.Option(Std.Pool.Pool(Int))) = Ref.new(Core.Option.Option.None)
  with_scope(fn(s) => {
    let pool = ${makeNumbers}
    Ref.set(slot, Core.Option.Option.Some(pool))
  }).await
}\n`,
  },
  {
    id: "a pool cannot be forged",
    code: "UnknownConstructor",
    source: "pub fn forge() -> Unit uses { Async } = with_scope(fn(s) => {\n  let _ = Std.Pool.Pool { id: 1, scope: s }\n}).await\n",
  },
];
await runCases(rejected, c => {
  const dir = mkTmp();
  writeFiles(dir, { "taut.toml": manifest, "src/App/Main.tt": header + c.source });
  const r = run(bin, ["check", "--json", dir]);
  assert(r.status !== 0 && r.stdout.includes(c.code), `expected ${c.code}, got exit ${r.status}: ${r.stdout}${r.stderr}`);
});

const app = mkTmp();
writeFiles(app, {
  "taut.toml": manifest,
  "src/App/Main.tt": `${header}
pub error Refused =
  | Refused

fn borrow(
  scope: Scope(r),
  pool: Std.Pool.Pool(Int),
) -> Int
  fails Std.Pool.PoolError
  uses { Async }
= Std.Pool.with_resource(scope: scope, pool: pool, use: fn(c) => c).await?

fn refused(
  scope: Scope(r),
  pool: Std.Pool.Pool(Int),
) -> Int
  fails Std.Pool.PoolError
  uses { Async }
= try {
  Std.Pool.with_resource(scope: scope, pool: pool, use: fn(_c) => fail Refused.Refused).await?
} catch {
  Refused.Refused => 0,
  Std.Pool.PoolError.InvalidConfig(m) => fail Std.Pool.PoolError.InvalidConfig(m),
  Std.Pool.PoolError.AcquireTimeout => fail Std.Pool.PoolError.AcquireTimeout,
  Std.Pool.PoolError.PoolClosed => fail Std.Pool.PoolError.PoolClosed,
  Std.Pool.PoolError.OpenFailed(m) => fail Std.Pool.PoolError.OpenFailed(m),
  Std.Pool.PoolError.ValidateFailed(m) => fail Std.Pool.PoolError.ValidateFailed(m),
}

pub export fn exercise(
  min_size: Int,
  open_ms: Int,
  open_limit: Int,
  close_first: Bool,
) -> (Array(Int), Std.Pool.PoolStats, Int)
  fails Std.Pool.PoolError
  uses { Async }
= with_scope(fn(s) => {
  let opened = Ref.new(0)
  let destroyed = Ref.new(0)
  let pool = Std.Pool.make(
    scope: s,
    config: Std.Pool.PoolConfig { min_size: min_size, max_size: 1, idle_ttl_ms: 250, acquire_timeout_ms: 20 },
    open: fn() => {
      Scope.sleep(open_ms).await
      Ref.set(opened, Ref.get(opened) + 1)
      let v: Outcome(Int, Text) = if Ref.get(opened) > open_limit { Fail("refused") } else { Ok(Ref.get(opened)) }
      v
    },
    validate: fn(c) => c != 1,
    destroy: fn(_c) => Ref.set(destroyed, Ref.get(destroyed) + 1),
  ).await?
  if close_first {
    Std.Pool.close(pool: pool).await
  }
  let first = borrow(scope: s, pool: pool).await?
  let second = borrow(scope: s, pool: pool).await?
  let caught = refused(scope: s, pool: pool).await?
  let third = borrow(scope: s, pool: pool).await?
  Scope.sleep(300).await
  let fourth = borrow(scope: s, pool: pool).await?
  let stats = Std.Pool.stats(pool: pool)
  Std.Pool.close(pool: pool).await
  ([first, second, caught, third, fourth], stats, Ref.get(destroyed))
}).await
`,
});
const built = run(bin, ["build", "--js", app, "--out", join(app, "dist")]);
assert(built.status === 0, `build failed: ${built.stdout}${built.stderr}`);
type PoolResult = { ok: true; value: [number[], object, number] } | { ok: false; error: { kind: string } };
const { exercise } = (await import(pathToFileURL(join(app, "dist/App.Main.mjs")).href)) as {
  exercise: (minSize: number, openMs: number, openLimit: number, closeFirst: boolean) => Promise<PoolResult>;
};
const flow = await exercise(1, 0, 3, false);
// #1 fails validation, a typed failure keeps #2, and #2 expires before the last borrow.
const stats = { opening: 0, idle: 1, leased: 0, quarantined: 1, waiters: 0, total_borrows: 5, total_timeouts: 0 };
check(JSON.stringify(flow) === JSON.stringify({ ok: true, value: [[1, 2, 0, 2, 3], stats, 3] }), `compiled pool: ${JSON.stringify(flow)}`);
const failures: Array<{ args: [number, number, number, boolean]; kind: string }> = [
  { args: [2, 0, 3, false], kind: "InvalidConfig" },
  { args: [0, 500, 3, false], kind: "AcquireTimeout" },
  { args: [0, 0, 0, false], kind: "OpenFailed" },
  { args: [0, 0, 3, true], kind: "PoolClosed" },
];
for (const { args, kind } of failures) {
  const r = await exercise(...args);
  check(!r.ok && r.error.kind === `Std.Pool.PoolError.${kind}`, `expected ${kind}, got ${JSON.stringify(r)}`);
}
