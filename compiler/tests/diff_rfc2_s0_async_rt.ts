/**
 * RFC-0002 Stage 0 — Async, Simulation & Stream Runtime Fixes Dual-Engine Suite
 * (`R0-1`, `R0-2`, `R0-3`, `R0-8a`, `R0-11` runtime side)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_rfc2_s0_async_rt.ts
 *   node compiler/tests/diff_rfc2_s0_async_rt.ts
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_RT_DIR = resolve(REPO_ROOT, "std/runtime");

let checks = 0;
function check(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
  checks++;
}

function makeFail(tag: string) {
  return { _tautFail: true, _fail: true, error: { _kind: tag, tag } };
}

/**
 * Reference Semaphore built on `ctx.acquireRelease(acquire, release, use)`
 * to verify R0-2 zero-permit-leak semantics on both FiberContext and SimFiberContext.
 */
class AcquireReleaseSemaphore {
  permits: number;
  readonly maxPermits: number;
  readonly waiters: Array<{
    resolve: (v: number) => void;
    reject: (e: unknown) => void;
    done: boolean;
    cleanup: () => void;
  }> = [];
  nextToken = 1;

  constructor(permits: number) {
    this.permits = permits;
    this.maxPermits = permits;
  }

  withPermit<T>(
    ctx: any,
    use: (token: number, c: any) => Promise<T> | T,
    opts?: {
      useStepOnAcquire?: boolean;
      beforeResolveAcquire?: () => void;
      onAcquireStart?: () => void;
      onUseStart?: () => void;
      onRelease?: () => void;
      afterHandoff?: () => void;
    },
  ): Promise<T> {
    return ctx.acquireRelease(
      async (uc: any, sig: AbortSignal) => {
        opts?.onAcquireStart?.();
        const take = (): Promise<number> | number => {
          if (this.permits > 0) {
            this.permits--;
            const tok = this.nextToken++;
            opts?.beforeResolveAcquire?.();
            return tok;
          }
          return new Promise<number>((resolve, reject) => {
            const w = {
              resolve,
              reject,
              done: false,
              cleanup: () => {},
            };
            const onAbort = () => {
              if (w.done) return;
              w.done = true;
              const idx = this.waiters.indexOf(w);
              if (idx >= 0) this.waiters.splice(idx, 1);
              reject(sig.reason);
            };
            if (sig.aborted) {
              onAbort();
              return;
            }
            sig.addEventListener("abort", onAbort, { once: true });
            w.cleanup = () => sig.removeEventListener("abort", onAbort);
            this.waiters.push(w);
          });
        };

        if (opts?.useStepOnAcquire) {
          return await uc.step({ op: "sem.acquire", key: "sem", kind: "write" }, take);
        }
        return await take();
      },
      async (_token: number, ruc: any) => {
        const give = () => {
          opts?.onRelease?.();
          while (this.waiters.length > 0) {
            const w = this.waiters.shift()!;
            if (w.done) continue;
            w.done = true;
            w.cleanup();
            w.resolve(this.nextToken++);
            opts?.afterHandoff?.();
            return;
          }
          this.permits++;
        };
        if (opts?.useStepOnAcquire) {
          await ruc.step({ op: "sem.release", key: "sem", kind: "write" }, give);
        } else {
          give();
        }
      },
      (token: number, c: any) => {
        opts?.onUseStart?.();
        return use(token, c);
      },
    );
  }
}

async function runSuite(): Promise<void> {
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  const asyncPath = join(STD_RT_DIR, "_taut_async.mjs");
  const simPath = join(STD_RT_DIR, "_taut_sim.mjs");
  const streamPath = join(STD_RT_DIR, "_taut_stream.mjs");

  const asyncRt = await import(pathToFileURL(asyncPath).href);
  const simRt = await import(pathToFileURL(simPath).href);
  const streamRt = await import(pathToFileURL(streamPath).href);

  // =========================================================================
  // §0. Gzip-9 Size Budget & Surface Contract
  // =========================================================================
  {
    const asyncBytes = readFileSync(asyncPath);
    const simBytes = readFileSync(simPath);
    const asyncGz = gzipSync(asyncBytes, { level: 9 }).length;
    const simGz = gzipSync(simBytes, { level: 9 }).length;
    const combinedGz = asyncGz + simGz;
    check(
      combinedGz <= 7168,
      `combined _taut_async(${asyncGz}) + _taut_sim(${simGz}) = ${combinedGz} B exceeds 7,168 B budget`,
    );

    check(typeof asyncRt._ctxExtend === "function", "_taut_async must export _ctxExtend");
    check(typeof simRt._ctxExtend === "function", "_taut_sim must export _ctxExtend");
    check(
      typeof asyncRt.FiberContext.prototype.acquireRelease === "function",
      "FiberContext.prototype.acquireRelease missing",
    );
    check(
      typeof simRt.SimFiberContext.prototype.acquireRelease === "function",
      "SimFiberContext.prototype.acquireRelease missing",
    );

    // Static check: zero Array.prototype.shift() or waiter Array.splice() in _taut_stream.mjs
    const streamSrc = readFileSync(streamPath, "utf8");
    check(streamSrc.includes("class RingBuffer"), "_taut_stream.mjs must define RingBuffer");
    check(streamSrc.includes("class WaiterQueue"), "_taut_stream.mjs must define WaiterQueue");
    check(
      !/\.splice\s*\(/.test(streamSrc),
      "_taut_stream.mjs must not use O(n) Array.splice() on waiter queues",
    );

    console.log(
      `  [§0] Budget & exports (${engine}): async=${asyncGz}B + sim=${simGz}B = ${combinedGz}B <= 7168B (margin=${7168 - combinedGz}B): OK`,
    );
  }

  // =========================================================================
  // §1. R0-1: Child Task Retention Leak (1,000,000 spawns + Sim parity)
  // =========================================================================
  {
    // 1a. 1,000,000 spawn/join cycles in ONE long-lived scope
    const t0 = Date.now();
    let maxObservedCh = 0;
    let finalChSize = -1;
    let finalCbSize = -1;
    const total1M = await asyncRt.runAsync(async (ctx: any) => {
      return await ctx.withScope(async (s: any) => {
        let sum = 0;
        const BATCH = 1000;
        const ROUNDS = 1000; // 1,000 * 1,000 = 1,000,000 spawns in a SINGLE scope!
        for (let r = 0; r < ROUNDS; r++) {
          const tasks: any[] = new Array(BATCH);
          for (let i = 0; i < BATCH; i++) {
            tasks[i] = s.spawn(() => 1);
          }
          for (let i = 0; i < BATCH; i++) {
            sum += await tasks[i].join();
          }
          // After each batch settles, retained children MUST be 0!
          const sz = s.scope.ch.size;
          if (sz > maxObservedCh) maxObservedCh = sz;
        }
        finalChSize = s.scope.ch.size;
        finalCbSize = s.scope.cb.size;
        return sum;
      });
    });
    const elapsed1M = Date.now() - t0;
    check(total1M === 1_000_000, `1M spawns sum expected 1000000, got ${total1M}`);
    check(finalChSize === 0, `1M spawns retained ${finalChSize} children (expected 0, limit <=100)`);
    check(maxObservedCh <= 100, `1M spawns peak post-batch retention was ${maxObservedCh} (> 100)`);
    check(finalCbSize === 0, `1M spawns leaked ${finalCbSize} parent abort callbacks`);

    // 1b. Fire-and-forget succeeding spawns (never joined) still release ps.ch on settle
    let ffRetained = -1;
    await asyncRt.runAsync(async (ctx: any) => {
      await ctx.withScope(async (s: any) => {
        for (let i = 0; i < 5000; i++) {
          s.spawn(() => i);
        }
        // Let microtasks drain
        await new Promise((r) => setTimeout(r, 20));
        ffRetained = s.scope.ch.size;
      });
    });
    check(ffRetained === 0, `5,000 fire-and-forget Ok spawns retained ${ffRetained} children (expected 0)`);

    // 1c. Joined failing spawns (both pre-settle join and post-settle join) & cancelled spawns retain 0
    let failRetained = -1;
    await asyncRt.runAsync(async (ctx: any) => {
      await ctx.withScope(async (s: any) => {
        for (let i = 0; i < 500; i++) {
          const t1 = s.spawn(() => {
            throw new Error("boom");
          });
          try {
            await t1.join();
          } catch {}
          const t2 = s.spawn(() => makeFail("E.Handled"));
          const v2 = await t2.join();
          check(v2._tautFail === true, "joined _Fail task must resolve to _Fail");
          const t3 = s.spawn(async (c: any) => {
            await c.sleep(1000);
          });
          t3.cancel();
        }
        // Post-settle join of failing task
        const late = s.spawn(() => {
          throw new Error("late-boom");
        });
        await new Promise((r) => setTimeout(r, 5));
        try {
          await late.join();
        } catch {}
        await new Promise((r) => setTimeout(r, 5));
        failRetained = s.scope.ch.size;
      });
    });
    check(failRetained === 0, `joined-failing & cancelled spawns retained ${failRetained} children (expected 0)`);

    // 1d. Unjoined failing child STILL propagates out of withScope!
    let caughtUnhandledErr = "";
    try {
      await asyncRt.runAsync(async (ctx: any) => {
        await ctx.withScope(async (s: any) => {
          s.spawn(() => {
            throw new Error("unhandled-child-err");
          });
          await new Promise((r) => setTimeout(r, 10));
        });
      });
    } catch (e: any) {
      caughtUnhandledErr = String(e?.message ?? e);
    }
    check(
      caughtUnhandledErr === "unhandled-child-err",
      `unjoined failing child lost error: got '${caughtUnhandledErr}'`,
    );

    // 1e. `_taut_sim.mjs` child retention: 1,500 spawn/join cycles retain 0 children
    let simRetained = -1;
    let simCbRetained = -1;
    const simLeakRes = await simRt.runSimulation(
      async (ctx: any) => {
        return await ctx.withScope(async (s: any) => {
          let sum = 0;
          for (let i = 0; i < 1500; i++) {
            const t = s.spawn(() => 1);
            sum += await t.join();
          }
          simRetained = s.scope.ch.size;
          simCbRetained = s.scope.cb.size;
          return sum === 1500;
        });
      },
      { seed: 0, maxSchedules: 1, dpor: false },
    );
    check(simLeakRes.ok === true, `sim 1,500 spawn/join failed: ${JSON.stringify(simLeakRes)}`);
    check(simRetained === 0, `sim 1,500 spawn/join retained ${simRetained} children (expected 0)`);
    check(simCbRetained === 0, `sim 1,500 spawn/join leaked ${simCbRetained} abort callbacks`);

    console.log(
      `  [§1] R0-1 child retention (1,000,000 async spawns in ${elapsed1M}ms -> ch.size=${finalChSize}; 1,500 sim spawns -> ch.size=${simRetained}, ${engine}): OK`,
    );
  }

  // =========================================================================
  // §2. R0-2: Atomic acquireRelease(acquire, release, use) & Zero-Leak Semaphore
  // =========================================================================
  {
    // 2a. Pre-aborted scope: acquire/use/release never run
    {
      const sem = new AcquireReleaseSemaphore(1);
      let aqRan = false,
        useRan = false,
        relRan = false;
      let caught: any = null;
      try {
        await asyncRt.runAsync(async (ctx: any) => {
          await ctx.withScope(async (s: any) => {
            s.scope.abort(new asyncRt.TautInterruptError("pre"));
            await sem.withPermit(
              s,
              () => {
                useRan = true;
              },
              {
                onAcquireStart: () => {
                  aqRan = true;
                },
                onRelease: () => {
                  relRan = true;
                },
              },
            );
          });
        });
      } catch (e) {
        caught = e;
      }
      check(
        !aqRan && !useRan && !relRan && caught?._tautInterrupt === 1 && sem.permits === 1,
        `pre-aborted acquireRelease failed: aq=${aqRan} use=${useRan} rel=${relRan} p=${sem.permits}`,
      );
    }

    // 2b. CRITICAL RACE: Abort flips BETWEEN permit handoff (acquire resolving) and entering use!
    {
      const sem = new AcquireReleaseSemaphore(1);
      let useRan = false;
      let relRan = false;
      let caught: any = null;
      try {
        await asyncRt.runAsync(async (ctx: any) => {
          await ctx.withScope(async (s: any) => {
            await sem.withPermit(
              s,
              () => {
                useRan = true;
                return "should-not-run";
              },
              {
                useStepOnAcquire: true,
                // Abort s SYNCHRONOUSLY inside acquire right AFTER decrementing permits!
                beforeResolveAcquire: () => {
                  s.scope.abort(new asyncRt.TautInterruptError("race-during-acquire"));
                },
                onRelease: () => {
                  relRan = true;
                },
              },
            );
          });
        });
      } catch (e) {
        caught = e;
      }
      check(
        !useRan && relRan && caught?._tautInterrupt === 1 && sem.permits === 1,
        `R0-2 race during acquire leaked permit! use=${useRan} rel=${relRan} permits=${sem.permits} err=${String(caught)}`,
      );
    }

    // 2c. Queued waiter handoff + same-tick cancel race (waiter receives permit, then scope aborts before microtask resumes!)
    {
      const sem = new AcquireReleaseSemaphore(1);
      let waiterUseRan = false;
      let waiterRelRan = false;
      await asyncRt.runAsync(async (ctx: any) => {
        await ctx.withScope(async (s: any) => {
          let holderRelease!: () => void;
          const holderReady = new Promise<void>((r) => {
            holderRelease = r;
          });
          // Fiber 1 holds the only permit
          let waiterChildScope: any = null;
          const t1 = s.spawn(async (c: any) => {
            await sem.withPermit(
              c,
              async () => {
                await holderReady;
              },
              {
                // Abort t2 SYNCHRONOUSLY on the exact same tick right after w.resolve(token) hands off the permit,
                // BEFORE t2's `await acquire(...)` microtask can resume!
                afterHandoff: () => {
                  waiterChildScope.abort(new asyncRt.TautInterruptError("same-tick-handoff-cancel"));
                },
              },
            );
          });
          // Give t1 a tick to acquire
          await new Promise((r) => setTimeout(r, 5));
          check(sem.permits === 0, "holder should hold permit");

          // Fiber 2 queues on semaphore
          const t2 = s.spawn(async (c: any) => {
            waiterChildScope = c.scope;
            await sem.withPermit(
              c,
              () => {
                waiterUseRan = true;
              },
              {
                onRelease: () => {
                  waiterRelRan = true;
                },
              },
            );
          });
          await new Promise((r) => setTimeout(r, 5));
          check(sem.waiters.length === 1, "waiter should be queued");

          // Release holder -> hands off permit synchronously to t2's waiter promise,
          // and `afterHandoff` aborts t2 on that exact same synchronous tick!
          holderRelease();
          await t1.join();
          try {
            await t2.join();
          } catch {}
        });
      });
      check(
        !waiterUseRan && waiterRelRan && sem.permits === 1 && sem.waiters.length === 0,
        `same-tick handoff+cancel leaked permit! use=${waiterUseRan} rel=${waiterRelRan} permits=${sem.permits} waiters=${sem.waiters.length}`,
      );
    }

    // 2d. Cancel WHILE queued (before handoff) -> waiter removed, release NOT called, 0 leaked permits
    {
      const sem = new AcquireReleaseSemaphore(1);
      let waiterRelRan = false;
      await asyncRt.runAsync(async (ctx: any) => {
        await ctx.withScope(async (s: any) => {
          let unlock!: () => void;
          const hold = new Promise<void>((r) => {
            unlock = r;
          });
          const t1 = s.spawn(async (c: any) => sem.withPermit(c, () => hold));
          await new Promise((r) => setTimeout(r, 5));
          const t2 = s.spawn(async (c: any) =>
            sem.withPermit(
              c,
              () => "never",
              {
                onRelease: () => {
                  waiterRelRan = true;
                },
              },
            ),
          );
          await new Promise((r) => setTimeout(r, 5));
          check(sem.waiters.length === 1, "t2 should be queued");
          t2.cancel();
          try {
            await t2.join();
          } catch {}
          check(Number(sem.waiters.length) === 0, "cancelled waiter must be removed from queue");
          unlock();
          await t1.join();
        });
      });
      check(
        !waiterRelRan && sem.permits === 1 && sem.waiters.length === 0,
        `queued-cancel failed: rel=${waiterRelRan} permits=${sem.permits} waiters=${sem.waiters.length}`,
      );
    }

    // 2e. Cancel DURING use (both cooperative and uncooperative use) -> release ALWAYS runs uninterruptibly
    {
      const sem = new AcquireReleaseSemaphore(1);
      let relRan = 0;
      await asyncRt.runAsync(async (ctx: any) => {
        // Cooperative use
        try {
          await ctx.timeout(10, (s: any) =>
            sem.withPermit(s, (tok, c) => c.sleep(200), {
              onRelease: () => {
                relRan++;
              },
            }),
          );
        } catch {}
        // Uncooperative use (ignores abort and returns a value after scope aborts)
        let caughtUncoop: any = null;
        try {
          await ctx.withScope(async (s: any) =>
            sem.withPermit(
              s,
              async () => {
                s.scope.abort(new asyncRt.TautInterruptError("mid-use"));
                return "ignored-abort";
              },
              {
                onRelease: () => {
                  relRan++;
                },
              },
            ),
          );
        } catch (e) {
          caughtUncoop = e;
        }
        check(caughtUncoop?._tautInterrupt === 1, "uncooperative use after abort must still throw interrupt");
      });
      check(relRan === 2 && sem.permits === 1, `cancel during use leaked: relRan=${relRan} permits=${sem.permits}`);
    }

    // 2f. acquire returns _Fail or throws -> use/release NOT called
    {
      const f = makeFail("AcquireErr");
      let useRan = false,
        relRan = false;
      const out = await asyncRt.runAsync((ctx: any) =>
        ctx.acquireRelease(
          () => f,
          () => {
            relRan = true;
          },
          () => {
            useRan = true;
          },
        ),
      );
      check(out === f && !useRan && !relRan, "acquire returning _Fail must skip use and release");

      let caughtAqErr = "";
      try {
        await asyncRt.runAsync((ctx: any) =>
          ctx.acquireRelease(
            () => {
              throw new Error("aq-throw");
            },
            () => {
              relRan = true;
            },
            () => {
              useRan = true;
            },
          ),
        );
      } catch (e: any) {
        caughtAqErr = e?.message ?? "";
      }
      check(caughtAqErr === "aq-throw" && !useRan && !relRan, "acquire throwing must skip use and release");

      // use returns _Fail + release throws FinalizerTimeout -> preserves primary _Fail with suppressed!
      const useFail = makeFail("UseBizFail");
      const outUseFail: any = await asyncRt.runAsync((ctx: any) =>
        ctx.acquireRelease(
          () => "handle",
          () => {
            throw new asyncRt.TautDefect("FinalizerTimeout");
          },
          () => useFail,
        ),
      );
      check(
        outUseFail === useFail &&
          Array.isArray(outUseFail.suppressed) &&
          outUseFail.suppressed[0]?.tag === "FinalizerTimeout",
        "acquireRelease must preserve primary _Fail when release throws FinalizerTimeout",
      );

      // use throws frozen Error + release throws Defect -> preserves frozen primary Error!
      const frozenUseErr = Object.freeze(new Error("frozen-use-err"));
      let caughtFrozenUse: unknown = null;
      try {
        await asyncRt.runAsync((ctx: any) =>
          ctx.acquireRelease(
            () => "handle",
            () => {
              throw new Error("release-boom");
            },
            () => {
              throw frozenUseErr;
            },
          ),
        );
      } catch (e) {
        caughtFrozenUse = e;
      }
      check(caughtFrozenUse === frozenUseErr, "acquireRelease must preserve frozen primary Error when release throws");

      // use succeeds Ok + release throws Defect -> escalates to Defect!
      let caughtRelDefect = "";
      try {
        await asyncRt.runAsync((ctx: any) =>
          ctx.acquireRelease(
            () => "handle",
            () => {
              throw new asyncRt.TautDefect("ReleaseBoom");
            },
            () => 123,
          ),
        );
      } catch (e: any) {
        caughtRelDefect = e?.tag ?? "";
      }
      check(caughtRelDefect === "ReleaseBoom", `acquireRelease Ok + release Defect must escalate, got '${caughtRelDefect}'`);
    }

    // 2g. High-concurrency stress test: 120 fibers contending on Semaphore(3) with cancellations
    {
      const sem = new AcquireReleaseSemaphore(3);
      await asyncRt.runAsync(async (ctx: any) => {
        await ctx.withScope(async (s: any) => {
          const tasks: any[] = [];
          for (let i = 0; i < 120; i++) {
            tasks.push(
              s.spawn(async (c: any) => {
                if (i % 3 === 0) {
                  try {
                    await c.timeout(i % 7, (ts: any) =>
                      sem.withPermit(ts, async (_tok, uc) => {
                        await uc.sleep((i % 5) + 1);
                      }),
                    );
                  } catch {}
                } else {
                  await sem.withPermit(c, async (_tok, uc) => {
                    await uc.sleep(i % 3);
                  });
                }
              }),
            );
          }
          for (const t of tasks) {
            try {
              await t.join();
            } catch {}
          }
        });
      });
      check(
        sem.permits === 3 && sem.waiters.length === 0,
        `120-fiber stress test leaked permits: permits=${sem.permits} waiters=${sem.waiters.length}`,
      );
    }

    // 2h. SimFiberContext DPOR: Semaphore cancel-at-every-point across all explored schedules!
    {
      let schedulesChecked = 0;
      const simSem = await simRt.runSimulation(
        async (ctx: any) => {
          const sem = new AcquireReleaseSemaphore(1);
          await ctx.withScope(async (s: any) => {
            const t1 = s.spawn(async (c: any) => {
              try {
                await sem.withPermit(
                  c,
                  async (_tok, uc) => {
                    await uc.step({ op: "work1", key: "sem", kind: "write" }, () => 1);
                  },
                  { useStepOnAcquire: true },
                );
              } catch {}
            });
            const t2 = s.spawn(async (c: any) => {
              try {
                await sem.withPermit(
                  c,
                  async (_tok, uc) => {
                    await uc.step({ op: "work2", key: "sem", kind: "write" }, () => 2);
                  },
                  { useStepOnAcquire: true },
                );
              } catch {}
            });
            const canceller = s.spawn(async (c: any) => {
              await c.step({ op: "cancel-t1", key: "sem", kind: "write" }, () => {
                t1.cancel();
              });
            });
            await canceller.join();
            try {
              await t1.join();
            } catch {}
            await t2.join();
          });
          schedulesChecked++;
          if (sem.permits !== 1 || sem.waiters.length !== 0) {
            throw new Error(`SIM PERMIT LEAK: permits=${sem.permits} waiters=${sem.waiters.length}`);
          }
          return true;
        },
        { seed: 0, maxSchedules: 64, dpor: true, shrink: true },
      );
      check(
        simSem.ok === true && schedulesChecked >= 4,
        `sim DPOR Semaphore cancel-at-every-point failed: ${JSON.stringify(simSem)} checked=${schedulesChecked}`,
      );
    }

    console.log(`  [§2] R0-2 atomic acquireRelease & zero-leak Semaphore (live + DPOR sim, ${engine}): OK`);
  }

  // =========================================================================
  // §3. R0-3: Finalizer & Abort Honesty (Frozen Error, Child FT, Pre-Aborted runAsync)
  // =========================================================================
  {
    // 3a. Frozen primary Error + non-extensible Error + frozen .suppressed -> ALL finalizers run LIFO, primary preserved!
    for (const [label, makeErr] of [
      ["Object.freeze(Error)", () => Object.freeze(new Error("frozen-primary"))],
      ["Object.preventExtensions(Error)", () => Object.preventExtensions(new Error("non-ext-primary"))],
      [
        "Error with frozen suppressed",
        () => {
          const e: any = new Error("frozen-sup-primary");
          e.suppressed = Object.freeze([]);
          return e;
        },
      ],
    ] as Array<[string, () => Error]>) {
      const primary = makeErr();
      const order: string[] = [];
      let caught: unknown = null;
      try {
        await asyncRt.runAsync(async (ctx: any) => {
          await ctx.withScope(async (s: any) => {
            s.onExit(() => {
              order.push("exit-1");
            });
            s.onAbort(() => {
              order.push("abort-2");
              throw new asyncRt.TautDefect("FinalizerTimeout");
            });
            s.onExit(() => {
              order.push("exit-3");
              throw new Error("fin-boom-3");
            });
            s.onAbort(() => {
              order.push("abort-4");
            });
            throw primary;
          });
        });
      } catch (e) {
        caught = e;
      }
      check(caught === primary, `${label} (live): primary error overwritten by ${String(caught)}`);
      check(
        JSON.stringify(order) === '["abort-4","exit-3","abort-2","exit-1"]',
        `${label} (live): finalizers abandoned or wrong LIFO order: ${JSON.stringify(order)}`,
      );

      // Exact same test in _taut_sim.mjs!
      const simOrder: string[] = [];
      const simRes = await simRt.runSimulation(
        async (ctx: any) => {
          await ctx.withScope(async (s: any) => {
            s.onExit(() => {
              simOrder.push("exit-1");
            });
            s.onAbort(() => {
              simOrder.push("abort-2");
              throw new simRt.TautDefect("FinalizerTimeout");
            });
            s.onExit(() => {
              simOrder.push("exit-3");
              throw new Error("fin-boom-3");
            });
            s.onAbort(() => {
              simOrder.push("abort-4");
            });
            throw primary;
          });
        },
        { seed: 0, maxSchedules: 1, dpor: false, shrink: false },
      );
      check(simRes.ok === false && simRes.error === primary, `${label} (sim): primary error overwritten`);
      check(
        JSON.stringify(simOrder) === '["abort-4","exit-3","abort-2","exit-1"]',
        `${label} (sim): finalizers abandoned or wrong LIFO order: ${JSON.stringify(simOrder)}`,
      );
    }

    // 3b. Primary _Fail vs own finalizer FinalizerTimeout (live & sim)
    {
      const primaryFail = makeFail("PrimaryBizFail");
      const order: string[] = [];
      const res: any = await asyncRt.runAsync(async (ctx: any) =>
        ctx.withScope(async (s: any) => {
          s.onExit(() => {
            order.push("first-registered");
          });
          s.onExit(() => {
            order.push("second-ft");
            throw new asyncRt.TautDefect("FinalizerTimeout");
          });
          return primaryFail;
        }),
      );
      check(res === primaryFail, `own finalizer FT overwrote primary _Fail: got ${String(res)}`);
      check(
        Array.isArray(res.suppressed) &&
          res.suppressed.length === 1 &&
          res.suppressed[0].tag === "FinalizerTimeout",
        `own finalizer FT not attached to primary _Fail.suppressed: ${JSON.stringify(res)}`,
      );
      check(
        JSON.stringify(order) === '["second-ft","first-registered"]',
        `own finalizer LIFO broken: ${JSON.stringify(order)}`,
      );

      // Same in sim
      const simPrimary = makeFail("SimPrimaryFail");
      const simOut = await simRt.runSimulation(
        async (ctx: any) =>
          ctx.withScope(async (s: any) => {
            s.onExit(() => {
              throw new simRt.TautDefect("FinalizerTimeout");
            });
            return simPrimary;
          }),
        { seed: 0, maxSchedules: 1, dpor: false, shrink: false },
      );
      check(
        simOut.ok === false &&
          simOut.error === simPrimary &&
          Array.isArray((simPrimary as any).suppressed) &&
          (simPrimary as any).suppressed[0]?.tag === "FinalizerTimeout",
        `sim own finalizer FT overwrote primary _Fail: ${JSON.stringify(simOut)}`,
      );
    }

    // 3c. Child task FinalizerTimeout vs parent _Fail (BOTH timings: during drain AND settled early!)
    {
      // Timing 1: child hangs in cancel:none grace and times out AFTER parent returns _Fail
      const fail1 = makeFail("ParentFailTiming1");
      const out1: any = await asyncRt.runAsync(async (ctx: any) =>
        ctx.withScope(async (s: any) => {
          s.spawn(async (c: any) => {
            await c.callForeign({ op: "hung", cancel: "none", grace: 10 }, () => new Promise(() => {}));
          });
          await new Promise((r) => setTimeout(r, 5));
          return fail1;
        }),
      );
      check(out1 === fail1, `child FT (during drain) overwrote parent _Fail!`);
      check(
        Array.isArray(out1.suppressed) &&
          out1.suppressed.length === 1 &&
          out1.suppressed[0].tag === "FinalizerTimeout",
        `child FT (during drain) suppressed mismatch: ${JSON.stringify(out1.suppressed)}`,
      );

      // Timing 2: child finishes with FinalizerTimeout BEFORE parent returns _Fail (ps.ft early-settle path!)
      const fail2 = makeFail("ParentFailTiming2");
      const out2: any = await asyncRt.runAsync(async (ctx: any) =>
        ctx.withScope(async (s: any) => {
          const t = s.spawn(async (c: any) => {
            c.onExit(() => {
              throw new asyncRt.TautDefect("FinalizerTimeout");
            });
          });
          try {
            await t.join();
          } catch {}
          await new Promise((r) => setTimeout(r, 5));
          return fail2;
        }),
      );
      check(out2 === fail2, `child FT (early settle) overwrote parent _Fail!`);
      check(
        Array.isArray(out2.suppressed) &&
          out2.suppressed.length === 1 &&
          out2.suppressed[0].tag === "FinalizerTimeout",
        `child FT (early settle) suppressed mismatch: ${JSON.stringify(out2.suppressed)}`,
      );

      // Same in sim!
      const simFail = makeFail("SimParentFailChildFT");
      const simChildFt = await simRt.runSimulation(
        async (ctx: any) =>
          ctx.withScope(async (s: any) => {
            s.spawn(async (c: any) => {
              await c.callForeign({ op: "hung", cancel: "none", grace: 10 }, () => new Promise(() => {}));
            });
            await s.sleep(5);
            return simFail;
          }),
        { seed: 0, maxSchedules: 1, dpor: false, shrink: false },
      );
      check(
        simChildFt.ok === false &&
          simChildFt.error === simFail &&
          Array.isArray((simFail as any).suppressed) &&
          (simFail as any).suppressed.length === 1 &&
          (simFail as any).suppressed[0].tag === "FinalizerTimeout",
        `sim child FT overwrote parent _Fail: ${JSON.stringify(simChildFt)}`,
      );
    }

    // 3d. Primary Ok + child FinalizerTimeout (early AND late) -> escalates cleanly to Defect(FinalizerTimeout)!
    {
      let tagLate = "";
      try {
        await asyncRt.runAsync(async (ctx: any) =>
          ctx.withScope(async (s: any) => {
            s.spawn(async (c: any) => {
              await c.sleep(5);
              throw new asyncRt.TautDefect("FinalizerTimeout");
            });
            return 42;
          }),
        );
      } catch (e: any) {
        tagLate = e?.tag ?? "";
      }
      check(tagLate === "FinalizerTimeout", `Ok + late child FT expected FinalizerTimeout, got '${tagLate}'`);

      let tagEarly = "";
      try {
        await asyncRt.runAsync(async (ctx: any) =>
          ctx.withScope(async (s: any) => {
            const t = s.spawn(async (c: any) => {
              c.onExit(() => {
                throw new asyncRt.TautDefect("FinalizerTimeout");
              });
            });
            try {
              await t.join();
            } catch {}
            return 42;
          }),
        );
      } catch (e: any) {
        tagEarly = e?.tag ?? "";
      }
      check(tagEarly === "FinalizerTimeout", `Ok + early child FT expected FinalizerTimeout, got '${tagEarly}'`);
    }

    // 3e. Pre-aborted runAsync signal MUST NOT run body & MUST wrap native AbortError with _tautInterrupt = 1
    {
      // Native DOMException AbortError (ac.abort() with no args)
      const ac1 = new AbortController();
      ac1.abort();
      let bodyRan1 = false;
      let err1: any = null;
      try {
        await asyncRt.runAsync(
          () => {
            bodyRan1 = true;
            return 42;
          },
          { signal: ac1.signal },
        );
      } catch (e) {
        err1 = e;
      }
      check(!bodyRan1, "pre-aborted runAsync MUST NOT invoke body!");
      check(
        err1 instanceof asyncRt.TautInterruptError && err1._tautInterrupt === 1,
        `pre-aborted native AbortError must wrap with _tautInterrupt=1, got ${String(err1)} _tautInterrupt=${err1?._tautInterrupt}`,
      );
      check(err1.cause === ac1.signal.reason, "wrapped AbortError should preserve original reason as cause");

      // Pre-aborted with custom string reason
      const ac2 = new AbortController();
      ac2.abort("custom-abort");
      let bodyRan2 = false;
      let err2: any = null;
      try {
        await asyncRt.runAsync(
          () => {
            bodyRan2 = true;
            return 99;
          },
          { signal: ac2.signal },
        );
      } catch (e) {
        err2 = e;
      }
      check(!bodyRan2 && err2?._tautInterrupt === 1, "pre-aborted string reason failed");

      // Mid-flight native AbortError (ac.abort() while sleeping) also wraps with _tautInterrupt = 1
      const ac3 = new AbortController();
      let err3: any = null;
      setTimeout(() => ac3.abort(), 10);
      try {
        await asyncRt.runAsync(async (ctx: any) => {
          await ctx.sleep(500);
          return 42;
        }, { signal: ac3.signal });
      } catch (e) {
        err3 = e;
      }
      check(
        err3 instanceof asyncRt.TautInterruptError && err3._tautInterrupt === 1,
        `mid-flight native AbortError must have _tautInterrupt=1, got ${String(err3)}`,
      );
    }

    console.log(
      `  [§3] R0-3 finalizer & abort honesty (frozen Error, parent _Fail vs own/child FT, pre-aborted runAsync, ${engine}): OK`,
    );
  }

  // =========================================================================
  // §4. R0-11: `_ctxExtend(ctx, patch)` preserving `tel` & `sim` everywhere
  // =========================================================================
  {
    // 4a. Live Async FiberContext
    const tel1 = Object.freeze({ span: "root-span", fields: { req: "r1" } });
    const sim1 = Object.freeze({ envId: "sim-env-1" });
    const tel2 = Object.freeze({ span: "child-span" });

    await asyncRt.runAsync(async (rootCtx: any) => {
      const c0 = asyncRt._ctxExtend(rootCtx, { tel: tel1, sim: sim1 });
      check(c0 instanceof asyncRt.FiberContext, "_ctxExtend on FiberContext must preserve instanceof");
      check(rootCtx.tel === undefined && rootCtx.sim === undefined, "_ctxExtend must NOT mutate parent ctx");
      check(c0.tel === tel1 && c0.sim === sim1, "_ctxExtend failed to set tel/sim");

      const cCaps = c0.withCaps({ Clock: { now: () => 1 } });
      check(cCaps instanceof asyncRt.FiberContext, "withCaps must return FiberContext");
      check(cCaps.tel === tel1 && cCaps.sim === sim1 && cCaps.caps.Clock.now() === 1, "withCaps dropped tel/sim");

      await cCaps.withScope(async (sc: any) => {
        check(sc.tel === tel1 && sc.sim === sim1 && sc.caps.Clock.now() === 1, "withScope dropped tel/sim/caps");
        const t = sc.spawn(async (fc: any) => {
          check(fc.tel === tel1 && fc.sim === sim1 && fc.caps.Clock.now() === 1, "spawn dropped tel/sim/caps");
          const inner = asyncRt._ctxExtend(fc, { tel: tel2 });
          check(inner.tel === tel2 && inner.sim === sim1 && fc.tel === tel1, "nested _ctxExtend mutated parent or dropped sim");
          return await inner.acquireRelease(
            (ac: any) => {
              check(ac.tel === tel2 && ac.sim === sim1, "acquireRelease(acquire) dropped tel/sim");
              return "res";
            },
            (_r: any, rc: any) => {
              check(rc.tel === tel2 && rc.sim === sim1, "acquireRelease(release) dropped tel/sim");
            },
            (_r: any, uc: any) => {
              check(uc.tel === tel2 && uc.sim === sim1, "acquireRelease(use) dropped tel/sim");
              return 7;
            },
          );
        });
        check((await t.join()) === 7, "spawn + acquireRelease returned wrong value");

        const par = await sc.mapParAsync([10, 20], 2, async (x: number, _i: number, fc: any) => {
          check(fc.tel === tel1 && fc.sim === sim1, "mapParAsync dropped tel/sim");
          return x + 1;
        });
        check(JSON.stringify(par) === "[11,21]", "mapParAsync result mismatch");
      });
    });

    // Plain sync context object fallback
    const syncBase = Object.freeze({ caps: Object.freeze({ A: 1 }), tel: tel1, sim: sim1, tag: "sync" });
    const syncExt = asyncRt._ctxExtend(syncBase, { caps: Object.freeze({ A: 1, B: 2 }) });
    check(
      Object.isFrozen(syncExt) && syncExt.tel === tel1 && syncExt.sim === sim1 && syncExt.tag === "sync" && syncExt.caps.B === 2,
      "_ctxExtend on plain sync object dropped fields",
    );

    // 4b. SimFiberContext + per-schedule fresh `ctx.sim` isolation
    const seenSimEnvs = new Set<unknown>();
    const simCtxRes = await simRt.runSimulation(
      async (rootCtx: any) => {
        check(rootCtx.sim && typeof rootCtx.sim === "object", "SimFiberContext must initialize per-schedule ctx.sim");
        check(!seenSimEnvs.has(rootCtx.sim), "each simulation schedule MUST receive a fresh ctx.sim!");
        seenSimEnvs.add(rootCtx.sim);
        rootCtx.sim.counter = (rootCtx.sim.counter ?? 0) + 1;
        check(rootCtx.sim.counter === 1, "ctx.sim bled across schedules!");

        const c0 = simRt._ctxExtend(rootCtx, { tel: tel1 });
        check(c0 instanceof simRt.SimFiberContext && rootCtx.tel === undefined, "sim _ctxExtend mutated root");
        const cCaps = c0.withCaps({ Clock: { now: () => 2 } });
        check(cCaps.tel === tel1 && cCaps.sim === rootCtx.sim, "sim withCaps dropped tel/sim");

        await cCaps.withScope(async (sc: any) => {
          check(sc.tel === tel1 && sc.sim === rootCtx.sim, "sim withScope dropped tel/sim");
          const t1 = sc.spawn(async (fc: any) => {
            check(fc.tel === tel1 && fc.sim === rootCtx.sim, "sim spawn dropped tel/sim");
            await fc.step({ op: "w1", key: "k", kind: "write" }, () => {
              fc.sim.counter++;
            });
            await fc.acquireRelease(
              (ac: any) => {
                check(ac.tel === tel1 && ac.sim === rootCtx.sim, "sim acquireRelease(acquire) dropped tel/sim");
                return "r";
              },
              (_r: any, rc: any) => {
                check(rc.tel === tel1 && rc.sim === rootCtx.sim, "sim acquireRelease(release) dropped tel/sim");
              },
              (_r: any, uc: any) => {
                check(uc.tel === tel1 && uc.sim === rootCtx.sim, "sim acquireRelease(use) dropped tel/sim");
              },
            );
          });
          const t2 = sc.spawn(async (fc: any) => {
            await fc.step({ op: "w2", key: "k", kind: "write" }, () => {
              fc.sim.counter++;
            });
          });
          await t1.join();
          await t2.join();
        });
        return rootCtx.sim.counter === 3;
      },
      { seed: 0, maxSchedules: 4, dpor: true },
    );
    check(
      simCtxRes.ok === true && seenSimEnvs.size >= 2,
      `sim _ctxExtend / per-schedule sim env isolation failed: ${JSON.stringify(simCtxRes)} envs=${seenSimEnvs.size}`,
    );

    console.log(`  [§4] R0-11 _ctxExtend & immutable tel/sim propagation (live + per-schedule sim, ${engine}): OK`);
  }

  // =========================================================================
  // §5. R0-8a: Multi-Day Sim Virtual Delays & O(1) Ring Buffers in _taut_stream.mjs
  // =========================================================================
  {
    // 5a. _taut_sim.mjs: 30-day & 365-day virtual sleeps (> 2^31 ms = 24.855 days!)
    const THIRTY_DAYS_MS = 30 * 86_400_000; // 2,592,000,000 ms (overflows signed 32-bit int!)
    const ONE_YEAR_MS = 365 * 86_400_000; // 31,536,000,000 ms
    const wakeLog: string[] = [];
    const simDays = await simRt.runSimulation(
      async (ctx: any) => {
        await ctx.withScope(async (s: any) => {
          const a = s.spawn(async (c: any) => {
            await c.sleep(1000);
            wakeLog.push(`A@${c.now}`);
          });
          const b = s.spawn(async (c: any) => {
            await c.sleep(THIRTY_DAYS_MS);
            wakeLog.push(`B@${c.now}`);
          });
          const cTask = s.spawn(async (c: any) => {
            await c.sleep(ONE_YEAR_MS);
            wakeLog.push(`C@${c.now}`);
          });
          await a.join();
          await b.join();
          await cTask.join();
        });
        // Also verify 30-day timeout vs 31-day sleep
        let timedOutAt = -1;
        try {
          await ctx.timeout(THIRTY_DAYS_MS, async (ts: any) => {
            await ts.sleep(31 * 86_400_000);
          });
        } catch (e: any) {
          if (e instanceof simRt.TautTimeoutError) timedOutAt = ctx.now;
        }
        // Negative / zero / NaN delays still safely clamp to 0 without moving time backwards
        const tBefore = ctx.now;
        await ctx.sleep(-500);
        await ctx.sleep(0);
        await ctx.sleep(Number.NaN);
        return timedOutAt === ONE_YEAR_MS + THIRTY_DAYS_MS && ctx.now === tBefore;
      },
      { seed: 0, maxSchedules: 1, dpor: false },
    );
    check(simDays.ok === true, `30-day/365-day virtual delay sim failed: ${JSON.stringify(simDays)}`);
    check(
      JSON.stringify(wakeLog) === `["A@1000","B@${THIRTY_DAYS_MS}","C@${ONE_YEAR_MS}"]`,
      `multi-day wake order/timestamps wrong: ${JSON.stringify(wakeLog)}`,
    );

    // 5b. _taut_stream.mjs: 65,536-item O(1) RingBuffer correctness & speed benchmark
    const CAP = 65_536;
    const benchMs = await asyncRt.runAsync(async (ctx: any) => {
      return await ctx.withScope(async (s: any) => {
        const ch = streamRt.chan_bounded_raw(s, CAP, streamRt.POLICY_FAIL);
        check(ch.err_code === streamRt.CHAN_OK, "65k channel creation failed");

        const t0 = Date.now();
        // Fill all 65,536 slots (exercises RingBuffer._grow from 16 -> 65,536)
        for (let i = 0; i < CAP; i++) {
          const rc = streamRt.chan_try_send_raw(ch.id, i);
          if (rc !== streamRt.CHAN_OK) throw new Error(`send failed at ${i}: ${rc}`);
        }
        check(streamRt.chan_len_raw(ch.id) === CAP, "len must be 65536");
        check(
          streamRt.chan_try_send_raw(ch.id, -1) === streamRt.CHAN_ERR_FULL,
          "full 65536 channel must return CHAN_ERR_FULL",
        );

        // 65,536 sliding-window recv+send cycles (would be O(65536^2) ~4.3B ops with Array.shift!)
        for (let i = 0; i < CAP; i++) {
          const r = streamRt.chan_try_recv_raw(ch.id);
          if (!r.ready || !r.has_value || r.value !== i) {
            throw new Error(`sliding FIFO mismatch at ${i}: ${JSON.stringify(r)}`);
          }
          const rc = streamRt.chan_try_send_raw(ch.id, CAP + i);
          if (rc !== streamRt.CHAN_OK) throw new Error(`sliding send failed at ${i}`);
        }

        // Drain all 65,536 remaining items and check exact FIFO values
        for (let i = 0; i < CAP; i++) {
          const r = streamRt.chan_try_recv_raw(ch.id);
          if (!r.ready || !r.has_value || r.value !== CAP + i) {
            throw new Error(`drain FIFO mismatch at ${i}: ${JSON.stringify(r)}`);
          }
        }
        check(streamRt.chan_len_raw(ch.id) === 0, "drained channel must have len=0");
        return Date.now() - t0;
      });
    });
    check(
      benchMs < 500,
      `65k ring buffer benchmark too slow (${benchMs}ms >= 500ms; expected O(1) < 100ms)`,
    );

    // 5c. Non-power-of-two capacity wrap-around + DropOldest + capacity=1
    await asyncRt.runAsync(async (ctx: any) => {
      await ctx.withScope(async (s: any) => {
        for (const cap of [1, 3, 17, 100]) {
          const ch = streamRt.chan_bounded_raw(s, cap, streamRt.POLICY_DROP_OLDEST);
          for (let i = 0; i < cap * 5 + 7; i++) {
            check(streamRt.chan_try_send_raw(ch.id, i) === streamRt.CHAN_OK, `dropOldest cap=${cap} send ${i}`);
          }
          check(streamRt.chan_len_raw(ch.id) === cap, `dropOldest cap=${cap} len mismatch`);
          const start = cap * 5 + 7 - cap;
          for (let i = 0; i < cap; i++) {
            const r = streamRt.chan_try_recv_raw(ch.id);
            check(r.has_value && r.value === start + i, `dropOldest cap=${cap} value mismatch at ${i}: ${r.value}`);
          }
        }
      });
    });

    // 5d. O(1) WaiterQueue FIFO & middle-waiter abort removal (500 senders & 500 receivers)
    await asyncRt.runAsync(async (ctx: any) => {
      await ctx.withScope(async (s: any) => {
        // 500 suspended senders on capacity-1 Suspend channel; abort odd indices
        const chS = streamRt.chan_bounded_raw(s, 1, streamRt.POLICY_SUSPEND);
        streamRt.chan_try_send_raw(chS.id, -1); // fill slot 0
        const sendAcs: AbortController[] = [];
        const sendPs: Promise<unknown>[] = [];
        for (let i = 0; i < 500; i++) {
          const ac = new AbortController();
          sendAcs.push(ac);
          sendPs.push(streamRt.chan_send_wait_raw(ac.signal, chS.id, i).catch(() => "aborted"));
        }
        for (let i = 1; i < 500; i += 2) sendAcs[i].abort();
        // Drain initial -1 plus 250 surviving even senders
        const got: number[] = [];
        for (let i = 0; i < 251; i++) {
          const r = streamRt.chan_try_recv_raw(chS.id);
          check(r.ready && r.has_value, `sender queue drain failed at ${i}`);
          got.push(r.value);
        }
        await Promise.all(sendPs);
        check(got[0] === -1, "initial buffered item mismatch");
        for (let i = 0; i < 250; i++) {
          check(got[i + 1] === i * 2, `WaiterQueue sender FIFO mismatch at ${i}: expected ${i * 2}, got ${got[i + 1]}`);
        }

        // 500 suspended receivers on empty channel; abort even indices
        const chR = streamRt.chan_bounded_raw(s, 1, streamRt.POLICY_SUSPEND);
        const recvAcs: AbortController[] = [];
        const recvOut: Array<{ idx: number; val: number }> = [];
        const recvPs: Promise<unknown>[] = [];
        for (let i = 0; i < 500; i++) {
          const ac = new AbortController();
          recvAcs.push(ac);
          recvPs.push(
            streamRt.chan_recv_wait_raw(ac.signal, chR.id).then(
              (r: any) => recvOut.push({ idx: i, val: r.value }),
              () => {},
            ),
          );
        }
        for (let i = 0; i < 500; i += 2) recvAcs[i].abort();
        for (let k = 0; k < 250; k++) {
          check(streamRt.chan_try_send_raw(chR.id, 1000 + k) === streamRt.CHAN_OK, `direct handoff send ${k} failed`);
        }
        await Promise.all(recvPs);
        check(recvOut.length === 250, `expected 250 surviving receivers, got ${recvOut.length}`);
        for (let k = 0; k < 250; k++) {
          check(
            recvOut[k].idx === k * 2 + 1 && recvOut[k].val === 1000 + k,
            `WaiterQueue receiver FIFO mismatch at ${k}: ${JSON.stringify(recvOut[k])}`,
          );
        }
      });
    });

    // Zero residual leaks across stream runtime
    const stats = streamRt.getStreamRuntimeStats();
    check(
      stats.activeChannels === 0 &&
        stats.activeStreams === 0 &&
        stats.blockedSenders === 0 &&
        stats.blockedReceivers === 0 &&
        stats.activeTimers === 0 &&
        stats.activeAbortListeners === 0,
      `stream runtime leaked resources: ${JSON.stringify(stats)}`,
    );

    console.log(
      `  [§5] R0-8a (30d/365d virtual delays + 65k ring buffer in ${benchMs}ms + 500-waiter FIFO abort, ${engine}): OK`,
    );
  }

  // =========================================================================
  // §6. Opus 5.6 High M2 P2-4: ExitCause Tag Sanitization & Finalizer-Throw Recomputation
  // =========================================================================
  {
    const fmtCause = (c: any) =>
      c._tag === 0
        ? "Succeeded"
        : c._tag === 1
          ? `Failed:${c._0}`
          : c._tag === 2
            ? `Interrupted:${c._0 === 1 ? "Deadline" : "Caller"}`
            : `Defected:${c._0}`;

    const runCase = async (mode: "async" | "sim", fn: (s: any) => Promise<any>) => {
      if (mode === "async") {
        let ret: any = null,
          err: any = null;
        try {
          ret = await asyncRt.runAsync(fn);
        } catch (e) {
          err = e;
        }
        return { ret, err };
      } else {
        let ret: any = null,
          err: any = null;
        await simRt.runSimulation(
          async (ctx: any) => {
            try {
              ret = await ctx.withScope(fn);
            } catch (e) {
              err = e;
            }
            return true;
          },
          { seed: 3, maxSchedules: 1, dpor: false, shrink: false },
        );
        return { ret, err };
      }
    };

    for (const mode of ["async", "sim"] as const) {
      const DefCls = mode === "async" ? asyncRt.TautDefect : simRt.TautDefect;

      // 6a. Raw foreign err.kind / err.name / err.tag containing secrets/emails/spaces/long strings -> ForeignDefect
      const badDefectInputs: Array<[string, () => unknown]> = [
        ["kind with space & secret", () => Object.assign(new Error("x"), { kind: "db password=hunter2" })],
        ["name with email", () => Object.assign(new Error("x"), { name: "alice@secret.corp" })],
        ["tag with colon token", () => Object.assign(new Error("x"), { tag: "tok:sk_live_999" })],
        ["65-char identifier", () => Object.assign(new Error("x"), { kind: "A".repeat(65) })],
        ["leading digit", () => Object.assign(new Error("x"), { kind: "123BadTag" })],
        ["leading dot", () => Object.assign(new Error("x"), { kind: ".HiddenTag" })],
        ["symbol kind (no throw)", () => Object.assign(new Error("x"), { kind: Symbol("secret_sym") })],
        ["empty string name", () => Object.assign(new Error("x"), { name: "" })],
      ];
      for (const [label, mkErr] of badDefectInputs) {
        const seen: string[] = [];
        const r = await runCase(mode, async (s) => {
          s.onExitCause((c: any) => seen.push(fmtCause(c)));
          throw mkErr();
        });
        check(
          r.err !== null && JSON.stringify(seen) === JSON.stringify(["Defected:ForeignDefect"]),
          `§6a ${mode} (${label}): expected ['Defected:ForeignDefect'], got ${JSON.stringify(seen)}`,
        );
      }

      // Valid nominal identifier (including dotted & exact 64-char cap) is preserved
      const ok64 = "A".repeat(64);
      for (const validTag of ["DivByZero", "App.Mod.IntOverflow", "_Internal_0", ok64]) {
        const seen: string[] = [];
        await runCase(mode, async (s) => {
          s.onExitCause((c: any) => seen.push(fmtCause(c)));
          throw Object.assign(new Error("secret_msg"), { kind: validTag });
        });
        check(
          JSON.stringify(seen) === JSON.stringify([`Defected:${validTag}`]),
          `§6a ${mode} valid defect tag '${validTag}' mismatch: ${JSON.stringify(seen)}`,
        );
      }

      // 6b. Foreign _Fail with unsafe _kind -> ForeignError
      for (const badKind of ["user@example.com", "token=secret_123", "E".repeat(65), ""]) {
        const seen: string[] = [];
        await runCase(mode, async (s) => {
          s.onExitCause((c: any) => seen.push(fmtCause(c)));
          return { _tautFail: true, error: { _kind: badKind } };
        });
        check(
          JSON.stringify(seen) === JSON.stringify(["Failed:ForeignError"]),
          `§6b ${mode} unsafe fail _kind '${badKind}' expected ForeignError, got ${JSON.stringify(seen)}`,
        );
      }

      // 6c. Finalizer throwing defect upgrades ExitCause for earlier-registered onExitCause observers!
      {
        const seen: string[] = [];
        const r = await runCase(mode, async (s) => {
          s.onExitCause((c: any) => seen.push("earlier:" + fmtCause(c)));
          s.onExit(() => {
            seen.push("later_fin_throws");
            throw new DefCls("CleanupBoom");
          });
          return 42;
        });
        check(
          r.err?.tag === "CleanupBoom" &&
            JSON.stringify(seen) === JSON.stringify(["later_fin_throws", "earlier:Defected:CleanupBoom"]),
          `§6c ${mode} finalizer throw must upgrade ExitCause to Defected(CleanupBoom): err=${String(r.err)} seen=${JSON.stringify(seen)}`,
        );
      }

      // Finalizer throwing unsanitized foreign Error upgrades ExitCause to Defected(ForeignDefect)!
      {
        const seen: string[] = [];
        const r = await runCase(mode, async (s) => {
          s.onExitCause((c: any) => seen.push("earlier:" + fmtCause(c)));
          s.onExit(() => {
            throw Object.assign(new Error("db pass=hunter2"), { kind: "raw pass=hunter2" });
          });
          return 42;
        });
        check(
          r.err !== null &&
            JSON.stringify(seen) === JSON.stringify(["earlier:Defected:ForeignDefect"]) &&
            !JSON.stringify(seen).includes("hunter2"),
          `§6c ${mode} finalizer foreign throw must sanitize to ForeignDefect: seen=${JSON.stringify(seen)}`,
        );
      }

      // Observer throwing defect stays isolated (earlier observer still sees Succeeded, scope still returns 42!)
      {
        const seen: string[] = [];
        const r = await runCase(mode, async (s) => {
          s.onExitCause((c: any) => seen.push("earlier:" + fmtCause(c)));
          s.onExitCause((c: any) => {
            seen.push("later:" + fmtCause(c));
            throw new Error("observer_only_bug");
          });
          return 42;
        });
        check(
          r.err === null &&
            r.ret === 42 &&
            JSON.stringify(seen) === JSON.stringify(["later:Succeeded", "earlier:Succeeded"]),
          `§6c ${mode} isolated observer throw must keep Succeeded: ret=${r.ret} err=${r.err} seen=${JSON.stringify(seen)}`,
        );
      }

      // Primary _Fail + later finalizer throwing defect preserves primary Failed(...) cause & attaches suppressed!
      {
        const seen: string[] = [];
        const prim = makeFail("Billing.Declined");
        const r = await runCase(mode, async (s) => {
          s.onExitCause((c: any) => seen.push("earlier:" + fmtCause(c)));
          s.onExit(() => {
            throw new DefCls("CleanupBoom");
          });
          return prim;
        });
        check(
          r.err === null &&
            r.ret === prim &&
            Array.isArray((prim as any).suppressed) &&
            (prim as any).suppressed[0]?.tag === "CleanupBoom" &&
            JSON.stringify(seen) === JSON.stringify(["earlier:Failed:Billing.Declined"]),
          `§6c ${mode} primary _Fail + finalizer throw must preserve Failed cause: seen=${JSON.stringify(seen)}`,
        );
      }
    }

    console.log(
      `  [§6] Opus 5.6 High M2 P2-4 (ExitCause tag sanitization + finalizer-throw recomputation, async & sim, ${engine}): OK`,
    );
  }

  console.log(`PASS diff_rfc2_s0_async_rt (${engine}): ${checks}/${checks} checks`);
}

runSuite().catch((err) => {
  console.error(err);
  process.exit(1);
});
