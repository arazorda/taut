// Taut Standard Library — Structured-Concurrency Streaming Runtime (`_taut_stream.mjs`)
// Phase 6D: Zero-dependency, Bun/Node/Cloudflare-Workers-portable runtime backing
// `Std.Channel`, `Std.Stream`, `Std.PubSub`, and `Std.KeyedFeed` (`Feed.snapshot_then_changes`).
// Imported ONLY by projects using `Std.{Channel,Stream,PubSub,KeyedFeed}` (0 B when unused).
//
// Invariants:
// - Strictly bounded buffers (`capacity >= 1`); NO unbounded channel or buffer constructor exists.
// - Every handle binds to a `Scope(r)` (`FiberContext` / `SimFiberContext`):
//     * `scope.onExit(...)` runs deterministic LIFO cleanup on Ok / Fail / Interrupt / Defect.
//     * `scope.signal` aborts wake blocked waiters immediately without leaking listeners.
// - Every blocking async operation accepts an `AbortSignal` (via `foreign fn ... cancel AbortSignal`)
//   and removes its waiter deterministically on cancellation.
// - Under `_taut_sim.mjs`, timers run on virtual clock `S.t` (`S.tm`), progress bumps `S.sq`,
//   and DPOR keys derive deterministically from per-simulation sequence numbers (`S._tautStreamSeq`)
//   so replays and counterexample shrinks observe identical keys.

// OverflowPolicy codes matching `Std.Channel.OverflowPolicy`
export const POLICY_SUSPEND = 0;
export const POLICY_DROP_OLDEST = 1;
export const POLICY_DROP_NEWEST = 2;
export const POLICY_FAIL = 3;

// ChannelError codes matching `Std.Channel.ChannelError`
export const CHAN_OK = 0;
export const CHAN_ERR_INVALID_CAPACITY = 1;
export const CHAN_ERR_FULL = 2;
export const CHAN_ERR_CLOSED = 3;

// StreamError codes matching `Std.Stream.StreamError`
export const STREAM_OK = 0;
export const STREAM_ERR_INVALID_ARGUMENT = 1;
export const STREAM_ERR_CLOSED = 2;

// PubSubError / KeyedFeedError codes
export const HUB_OK = 0;
export const HUB_ERR_INVALID_CAPACITY = 1;
export const HUB_ERR_CLOSED = 2;

// ---------------------------------------------------------------------------
// Global Registries & Leak-Free Telemetry Counters
// ---------------------------------------------------------------------------

let _nextHandleId = 1;

const _channels = new Map();
const _streams = new Map();
const _pubsubs = new Map();
const _feeds = new Map();

let _blockedSenders = 0;
let _blockedReceivers = 0;
let _activeTimers = 0;
let _activeAbortListeners = 0;

function allocId() {
  return _nextHandleId++;
}

function allocDporSeq(scope) {
  if (scope && scope.S && typeof scope.S === "object") {
    const next = (scope.S._tautStreamSeq ?? 0) + 1;
    scope.S._tautStreamSeq = next;
    return next;
  }
  return allocId();
}

function bumpSimProgress(scope) {
  if (scope && scope.S && typeof scope.S.sq === "number") {
    scope.S.sq++;
  }
}

function getScopeNow(scope) {
  if (scope && scope.S && typeof scope.S.t === "number") {
    return scope.S.t;
  }
  if (scope && typeof scope.now === "number") {
    return scope.now;
  }
  return Date.now();
}

function isScopeAborted(scope) {
  return Boolean(scope && (scope.aborted || scope.signal?.aborted));
}

function attachAbortListener(signal, fn) {
  if (!signal || typeof signal.addEventListener !== "function") {
    return () => {};
  }
  if (signal.aborted) {
    try {
      fn(signal.reason);
    } catch {
      // ignore abort callback errors
    }
    return () => {};
  }
  let active = true;
  _activeAbortListeners++;
  const wrapped = () => {
    if (!active) return;
    active = false;
    _activeAbortListeners--;
    fn(signal.reason);
  };
  signal.addEventListener("abort", wrapped, { once: true });
  return () => {
    if (!active) return;
    active = false;
    _activeAbortListeners--;
    signal.removeEventListener("abort", wrapped);
  };
}

function registerScopeLifecycle(scope, onAbortImmediate, onExitCleanup) {
  let exitRan = false;
  const detachAbort = scope?.signal
    ? attachAbortListener(scope.signal, () => {
        try {
          onAbortImmediate();
        } catch {
          // ignore
        }
      })
    : () => {};

  const runExit = () => {
    if (exitRan) return;
    exitRan = true;
    detachAbort();
    try {
      onExitCleanup();
    } catch {
      // ignore
    }
  };

  if (scope && typeof scope.onExit === "function") {
    scope.onExit(runExit);
  }
  if (isScopeAborted(scope)) {
    try {
      onAbortImmediate();
    } catch {
      // ignore
    }
  }
  return runExit;
}

function scheduleTimer(scope, ms, cb) {
  const delay = ms > 0 ? Math.trunc(ms) : 0;
  let active = true;
  _activeTimers++;

  if (scope && scope.S && typeof scope.S.tm === "function") {
    const t = scope.S.tm(delay, () => {
      if (!active) return;
      active = false;
      _activeTimers--;
      cb();
    });
    return () => {
      if (!active) return;
      active = false;
      _activeTimers--;
      t.o = 0;
    };
  }

  const handle = setTimeout(() => {
    if (!active) return;
    active = false;
    _activeTimers--;
    cb();
  }, delay);
  return () => {
    if (!active) return;
    active = false;
    _activeTimers--;
    clearTimeout(handle);
  };
}

function isValidCapacity(cap) {
  return Number.isSafeInteger(cap) && cap >= 1;
}

function isValidPolicy(policy) {
  return (
    policy === POLICY_SUSPEND ||
    policy === POLICY_DROP_OLDEST ||
    policy === POLICY_DROP_NEWEST ||
    policy === POLICY_FAIL
  );
}

function makeInterruptError(reason) {
  if (reason instanceof Error) return reason;
  const err = new Error(reason != null ? String(reason) : "Interrupt");
  err.name = "TautInterruptError";
  err._tautInterrupt = 1;
  return err;
}

function canonicalKey(key) {
  if (typeof key === "string") return `s:${key}`;
  if (typeof key === "number") return `n:${Object.is(key, -0) ? "-0" : String(key)}`;
  if (typeof key === "bigint") return `b:${key.toString()}`;
  if (typeof key === "boolean") return key ? "B:1" : "B:0";
  if (key === null) return "null";
  if (key === undefined) return "undef";
  if (Array.isArray(key)) {
    return `[${key.map(canonicalKey).join(",")}]`;
  }
  if (typeof key === "object") {
    const keys = Object.keys(key).sort();
    const parts = [];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      parts.push(`${JSON.stringify(k)}:${canonicalKey(key[k])}`);
    }
    return `{${parts.join(",")}}`;
  }
  return `o:${String(key)}`;
}

// ---------------------------------------------------------------------------
// O(1) Index-Based Ring Buffer & Intrusive FIFO Waiter Queue (R0-8a)
// ---------------------------------------------------------------------------

class RingBuffer {
  constructor(maxCap) {
    this.maxCap = maxCap;
    this.buf = new Array(maxCap < 16 ? maxCap : 16);
    this.head = 0;
    this.tail = 0;
    this.len = 0;
  }

  push(item) {
    if (this.len === this.buf.length) {
      this._grow();
    }
    this.buf[this.tail] = item;
    if (++this.tail === this.buf.length) this.tail = 0;
    this.len++;
  }

  shift() {
    if (this.len === 0) return undefined;
    const item = this.buf[this.head];
    this.buf[this.head] = undefined;
    if (++this.head === this.buf.length) this.head = 0;
    this.len--;
    return item;
  }

  clear() {
    if (this.len > 0) {
      const b = this.buf;
      const cap = b.length;
      let i = this.head;
      for (let n = this.len; n > 0; n--) {
        b[i] = undefined;
        if (++i === cap) i = 0;
      }
      this.head = 0;
      this.tail = 0;
      this.len = 0;
    }
  }

  _grow() {
    const old = this.buf;
    const oldCap = old.length;
    const nextCap = Math.min(this.maxCap, oldCap * 2);
    const next = new Array(nextCap);
    let i = this.head;
    for (let k = 0; k < this.len; k++) {
      next[k] = old[i];
      old[i] = undefined;
      if (++i === oldCap) i = 0;
    }
    this.buf = next;
    this.head = 0;
    this.tail = this.len;
  }
}

class WaiterQueue {
  constructor() {
    this.head = null;
    this.tail = null;
    this.len = 0;
  }

  push(w) {
    w._p = this.tail;
    w._n = null;
    if (this.tail) this.tail._n = w;
    else this.head = w;
    this.tail = w;
    this.len++;
  }

  shift() {
    const w = this.head;
    if (!w) return undefined;
    const next = w._n;
    this.head = next;
    if (next) next._p = null;
    else this.tail = null;
    w._p = null;
    w._n = null;
    this.len--;
    return w;
  }

  remove(w) {
    if (w._p === null && w._n === null && this.head !== w) return;
    if (w._p) w._p._n = w._n;
    else this.head = w._n;
    if (w._n) w._n._p = w._p;
    else this.tail = w._p;
    w._p = null;
    w._n = null;
    this.len--;
  }
}

// ---------------------------------------------------------------------------
// 1. Bounded Channel (`Std.Channel`)
// ---------------------------------------------------------------------------

function createChannelInternal(scope, capacity, policy) {
  if (!isValidCapacity(capacity) || !isValidPolicy(policy)) {
    return null;
  }
  const id = allocId();
  const dporKey = `chan:${allocDporSeq(scope)}`;
  const ch = {
    id,
    scope,
    dporKey,
    capacity,
    policy,
    buf: new RingBuffer(capacity),
    closed: isScopeAborted(scope),
    sendWaiters: new WaiterQueue(),
    recvWaiters: new WaiterQueue(),
    droppedCount: 0,
    disposed: false,
  };
  _channels.set(id, ch);

  registerScopeLifecycle(
    scope,
    () => {
      closeChannelObject(ch);
    },
    () => {
      closeChannelObject(ch);
      ch.buf.clear();
      ch.disposed = true;
      _channels.delete(id);
    },
  );

  return ch;
}

function closeChannelObject(ch) {
  if (!ch || ch.closed) return;
  ch.closed = true;

  // Wake all blocked receivers cleanly with Option.None (`has_value: false`).
  while (ch.recvWaiters.len > 0) {
    const w = ch.recvWaiters.shift();
    w.finish({ has_value: false, value: undefined });
  }

  // Wake all blocked senders with ChannelError.Closed (`err_code: 3`).
  while (ch.sendWaiters.len > 0) {
    const w = ch.sendWaiters.shift();
    w.item = undefined;
    w.finish(CHAN_ERR_CLOSED);
  }

  bumpSimProgress(ch.scope);
}

// Non-blocking send attempt. Returns:
// - CHAN_OK (0): delivered or dropped per DropOldest/DropNewest
// - CHAN_ERR_FULL (2): full under Fail or Suspend (caller decides whether to suspend)
// - CHAN_ERR_CLOSED (3): closed
function trySendChannelObject(ch, item) {
  if (!ch || ch.closed) {
    return CHAN_ERR_CLOSED;
  }

  // Direct handoff to oldest waiting receiver when buffer is empty.
  if (ch.buf.len === 0 && ch.recvWaiters.len > 0) {
    const w = ch.recvWaiters.shift();
    w.finish({ has_value: true, value: item });
    bumpSimProgress(ch.scope);
    return CHAN_OK;
  }

  if (ch.buf.len < ch.capacity) {
    ch.buf.push(item);
    bumpSimProgress(ch.scope);
    return CHAN_OK;
  }

  // Buffer is at capacity: apply explicit OverflowPolicy.
  if (ch.policy === POLICY_DROP_OLDEST) {
    ch.buf.shift();
    ch.buf.push(item);
    ch.droppedCount++;
    bumpSimProgress(ch.scope);
    return CHAN_OK;
  }
  if (ch.policy === POLICY_DROP_NEWEST) {
    ch.droppedCount++;
    return CHAN_OK;
  }
  // POLICY_FAIL or POLICY_SUSPEND (caller handles suspension for POLICY_SUSPEND)
  return CHAN_ERR_FULL;
}

function sendChannelObjectAsync(signal, ch, item) {
  if (!ch || ch.closed) {
    return Promise.resolve(CHAN_ERR_CLOSED);
  }
  const immediate = trySendChannelObject(ch, item);
  if (immediate !== CHAN_ERR_FULL || ch.policy !== POLICY_SUSPEND) {
    return Promise.resolve(immediate);
  }
  if (signal?.aborted) {
    return Promise.reject(makeInterruptError(signal.reason));
  }

  // Suspend until space opens, channel closes, or caller's AbortSignal fires.
  return new Promise((resolve, reject) => {
    let done = false;
    _blockedSenders++;
    const waiter = {
      item,
      _p: null,
      _n: null,
      finish(code) {
        if (done) return;
        done = true;
        _blockedSenders--;
        detachAbort();
        resolve(code);
      },
      abort(reason) {
        if (done) return;
        done = true;
        _blockedSenders--;
        ch.sendWaiters.remove(waiter);
        waiter.item = undefined;
        detachAbort();
        reject(makeInterruptError(reason));
      },
    };
    const detachAbort = attachAbortListener(signal, (reason) => waiter.abort(reason));
    ch.sendWaiters.push(waiter);
  });
}

function tryRecvChannelObject(ch) {
  if (!ch) {
    return { ready: true, has_value: false, value: undefined };
  }
  if (ch.buf.len > 0) {
    const item = ch.buf.shift();
    // Promote oldest suspended sender into the freed buffer slot (strict FIFO).
    if (!ch.closed && ch.sendWaiters.len > 0) {
      const sw = ch.sendWaiters.shift();
      const swItem = sw.item;
      sw.item = undefined;
      ch.buf.push(swItem);
      sw.finish(CHAN_OK);
    }
    bumpSimProgress(ch.scope);
    return { ready: true, has_value: true, value: item };
  }
  if (ch.sendWaiters.len > 0) {
    // Should only happen if capacity was 0 (impossible) or racing; hand off directly.
    const sw = ch.sendWaiters.shift();
    const swItem = sw.item;
    sw.item = undefined;
    sw.finish(CHAN_OK);
    bumpSimProgress(ch.scope);
    return { ready: true, has_value: true, value: swItem };
  }
  if (ch.closed) {
    return { ready: true, has_value: false, value: undefined };
  }
  return { ready: false, has_value: false, value: undefined };
}

function recvChannelObjectAsync(signal, ch) {
  const immediate = tryRecvChannelObject(ch);
  if (immediate.ready) {
    return Promise.resolve({ has_value: immediate.has_value, value: immediate.value });
  }
  if (signal?.aborted) {
    return Promise.reject(makeInterruptError(signal.reason));
  }

  return new Promise((resolve, reject) => {
    let done = false;
    _blockedReceivers++;
    const waiter = {
      _p: null,
      _n: null,
      finish(res) {
        if (done) return;
        done = true;
        _blockedReceivers--;
        detachAbort();
        resolve(res);
      },
      abort(reason) {
        if (done) return;
        done = true;
        _blockedReceivers--;
        ch.recvWaiters.remove(waiter);
        detachAbort();
        reject(makeInterruptError(reason));
      },
    };
    const detachAbort = attachAbortListener(signal, (reason) => waiter.abort(reason));
    ch.recvWaiters.push(waiter);
  });
}

// --- Channel FFI Exports ---

export function chan_bounded_raw(scope, capacity, policy) {
  if (!isValidCapacity(capacity) || !isValidPolicy(policy)) {
    return { err_code: CHAN_ERR_INVALID_CAPACITY, id: 0, dpor_key: "" };
  }
  const ch = createChannelInternal(scope, capacity, policy);
  return { err_code: CHAN_OK, id: ch.id, dpor_key: ch.dporKey };
}

export function chan_try_send_raw(id, item) {
  const ch = _channels.get(id);
  return trySendChannelObject(ch, item);
}

export function chan_send_wait_raw(signal, id, item) {
  const ch = _channels.get(id);
  return sendChannelObjectAsync(signal, ch, item);
}

export function chan_try_recv_raw(id) {
  const ch = _channels.get(id);
  return tryRecvChannelObject(ch);
}

export function chan_recv_wait_raw(signal, id) {
  const ch = _channels.get(id);
  return recvChannelObjectAsync(signal, ch);
}

export function chan_close_raw(id) {
  const ch = _channels.get(id);
  closeChannelObject(ch);
}

export function chan_is_closed_raw(id) {
  const ch = _channels.get(id);
  return !ch || ch.closed;
}

export function chan_len_raw(id) {
  const ch = _channels.get(id);
  return ch ? ch.buf.len : 0;
}

export function chan_capacity_raw(id) {
  const ch = _channels.get(id);
  return ch ? ch.capacity : 0;
}

export function chan_dpor_key_raw(id) {
  const ch = _channels.get(id);
  return ch ? ch.dporKey : `chan:closed:${id}`;
}

// ---------------------------------------------------------------------------
// 2. Pull-Based Stream (`Std.Stream`)
// ---------------------------------------------------------------------------

function registerStreamNode(scope, dporKey, pullFn, onDownstreamDoneFn) {
  const id = allocId();
  const st = {
    id,
    scope,
    dporKey: dporKey || `stream:${allocDporSeq(scope)}`,
    closed: isScopeAborted(scope),
    pullFn,
    onDownstreamDoneFn: onDownstreamDoneFn || null,
  };
  _streams.set(id, st);

  const finishClose = () => {
    if (st.closed) return;
    st.closed = true;
    if (st.onDownstreamDoneFn) {
      const fn = st.onDownstreamDoneFn;
      st.onDownstreamDoneFn = null;
      try {
        fn();
      } catch {
        // ignore cleanup errors
      }
    }
  };

  registerScopeLifecycle(
    scope,
    () => {
      finishClose();
    },
    () => {
      finishClose();
      _streams.delete(id);
    },
  );

  return st;
}

function closeStreamById(id) {
  const st = _streams.get(id);
  if (!st || st.closed) return;
  st.closed = true;
  if (st.onDownstreamDoneFn) {
    const fn = st.onDownstreamDoneFn;
    st.onDownstreamDoneFn = null;
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

async function pullStreamObject(signal, st) {
  if (!st || st.closed || isScopeAborted(st.scope)) {
    return { has_value: false, value: undefined };
  }
  if (signal?.aborted) {
    throw makeInterruptError(signal.reason);
  }
  return await st.pullFn(signal);
}

// --- Stream FFI Exports ---

export function stream_from_channel_raw(scope, chanId) {
  const ch = _channels.get(chanId);
  const dporKey = ch ? ch.dporKey : `chan:${chanId}`;
  // Closing a `from_channel` stream wrapper does NOT close the external channel itself;
  // only the channel's own scope or explicit `Channel.close` closes the channel.
  const st = registerStreamNode(
    scope,
    dporKey,
    async (signal) => {
      const target = _channels.get(chanId);
      if (!target) return { has_value: false, value: undefined };
      return await recvChannelObjectAsync(signal, target);
    },
    null,
  );
  return { id: st.id, dpor_key: st.dporKey };
}

export function stream_from_array_raw(scope, items) {
  const copy = Array.isArray(items) ? items.slice() : [];
  let idx = 0;
  const st = registerStreamNode(
    scope,
    null,
    async () => {
      if (idx >= copy.length) {
        st.closed = true;
        return { has_value: false, value: undefined };
      }
      const value = copy[idx++];
      return { has_value: true, value };
    },
    null,
  );
  return { id: st.id, dpor_key: st.dporKey };
}

export function stream_empty_raw(scope) {
  const st = registerStreamNode(
    scope,
    null,
    async () => ({ has_value: false, value: undefined }),
    null,
  );
  st.closed = true;
  return { id: st.id, dpor_key: st.dporKey };
}

export function stream_map_raw(scope, upstreamId, f) {
  const up = _streams.get(upstreamId);
  const st = registerStreamNode(
    scope,
    up ? up.dporKey : null,
    async (signal) => {
      if (!up) return { has_value: false, value: undefined };
      const res = await pullStreamObject(signal, up);
      if (!res.has_value) {
        st.closed = true;
        return { has_value: false, value: undefined };
      }
      return { has_value: true, value: f(res.value) };
    },
    () => {
      closeStreamById(upstreamId);
    },
  );
  return { id: st.id, dpor_key: st.dporKey };
}

export function stream_filter_raw(scope, upstreamId, pred) {
  const up = _streams.get(upstreamId);
  const st = registerStreamNode(
    scope,
    up ? up.dporKey : null,
    async (signal) => {
      if (!up) return { has_value: false, value: undefined };
      while (!st.closed && !isScopeAborted(scope)) {
        const res = await pullStreamObject(signal, up);
        if (!res.has_value) {
          st.closed = true;
          return { has_value: false, value: undefined };
        }
        if (pred(res.value)) {
          return res;
        }
      }
      return { has_value: false, value: undefined };
    },
    () => {
      closeStreamById(upstreamId);
    },
  );
  return { id: st.id, dpor_key: st.dporKey };
}

export function stream_take_raw(scope, upstreamId, n) {
  const up = _streams.get(upstreamId);
  let remaining = Number.isSafeInteger(n) && n > 0 ? n : 0;
  const st = registerStreamNode(
    scope,
    up ? up.dporKey : null,
    async (signal) => {
      if (remaining <= 0 || !up) {
        closeStreamById(st.id);
        return { has_value: false, value: undefined };
      }
      const res = await pullStreamObject(signal, up);
      if (!res.has_value) {
        closeStreamById(st.id);
        return { has_value: false, value: undefined };
      }
      remaining--;
      if (remaining === 0) {
        // Trigger downstream-done hook so any upstream merge pumps or timers tear down cleanly.
        closeStreamById(st.id);
      }
      return res;
    },
    () => {
      closeStreamById(upstreamId);
    },
  );
  if (remaining === 0) {
    closeStreamById(st.id);
  }
  return { id: st.id, dpor_key: st.dporKey };
}

export function stream_take_until_raw(scope, upstreamId, pred) {
  const up = _streams.get(upstreamId);
  const st = registerStreamNode(
    scope,
    up ? up.dporKey : null,
    async (signal) => {
      if (!up) return { has_value: false, value: undefined };
      const res = await pullStreamObject(signal, up);
      if (!res.has_value) {
        closeStreamById(st.id);
        return { has_value: false, value: undefined };
      }
      if (pred(res.value)) {
        closeStreamById(st.id);
        return { has_value: false, value: undefined };
      }
      return res;
    },
    () => {
      closeStreamById(upstreamId);
    },
  );
  return { id: st.id, dpor_key: st.dporKey };
}

export function stream_prepend_one_raw(scope, firstItem, restId) {
  const rest = _streams.get(restId);
  let yieldedFirst = false;
  const st = registerStreamNode(
    scope,
    rest ? rest.dporKey : null,
    async (signal) => {
      if (!yieldedFirst) {
        yieldedFirst = true;
        return { has_value: true, value: firstItem };
      }
      if (!rest) {
        st.closed = true;
        return { has_value: false, value: undefined };
      }
      const res = await pullStreamObject(signal, rest);
      if (!res.has_value) {
        st.closed = true;
      }
      return res;
    },
    () => {
      closeStreamById(restId);
    },
  );
  return { id: st.id, dpor_key: st.dporKey };
}

// Merge helper: registers a stream backed by a bounded output channel and two spawned pump tasks.
// When downstream finishes early (e.g. `take(merge(a, b), 3)`), cancels both pump tasks and closes
// the internal bounded channel immediately with zero leaked tasks.
export function stream_merge_attach_raw(scope, outChanId, taskLeft, taskRight) {
  const ch = _channels.get(outChanId);
  const dporKey = ch ? ch.dporKey : `merge:${allocDporSeq(scope)}`;
  const cancelPumps = () => {
    closeChannelObject(_channels.get(outChanId));
    try {
      if (taskLeft && typeof taskLeft.cancel === "function") taskLeft.cancel();
    } catch {
      // ignore
    }
    try {
      if (taskRight && typeof taskRight.cancel === "function") taskRight.cancel();
    } catch {
      // ignore
    }
  };
  const st = registerStreamNode(
    scope,
    dporKey,
    async (signal) => {
      const target = _channels.get(outChanId);
      if (!target) return { has_value: false, value: undefined };
      return await recvChannelObjectAsync(signal, target);
    },
    cancelPumps,
  );
  return { id: st.id, dpor_key: st.dporKey };
}

// `batch_window(scope, stream, ms, max)`:
// Flushes a non-empty batch on whichever trigger fires first:
//   1. `batch.length >= max` (count trigger), OR
//   2. `ms` elapsed since first item of the batch (timer trigger; virtual `S.t` under `--sim`), OR
//   3. Upstream ends (`None`) -> final flush of remaining buffered items, then `None`.
// Uses a persistent `pendingPull` promise so items arriving across a window boundary are NEVER lost.
export function stream_batch_window_raw(scope, upstreamId, ms, max) {
  if (!Number.isSafeInteger(max) || max < 1 || !Number.isSafeInteger(ms) || ms < 0) {
    return { err_code: STREAM_ERR_INVALID_ARGUMENT, id: 0, dpor_key: "" };
  }
  const up = _streams.get(upstreamId);
  let pendingPull = null;
  let upstreamEnded = false;
  let cancelActiveTimer = null;

  const ensurePull = () => {
    if (!pendingPull) {
      pendingPull = pullStreamObject(scope?.signal ?? null, up).then(
        (res) => ({ ok: true, res }),
        (err) => ({ ok: false, err }),
      );
    }
    return pendingPull;
  };

  const raceWithSignal = async (p, signal) => {
    if (!signal) return await p;
    if (signal.aborted) throw makeInterruptError(signal.reason);
    let detach = () => {};
    const abortP = new Promise((_, rej) => {
      detach = attachAbortListener(signal, (reason) => rej(makeInterruptError(reason)));
    });
    try {
      return await Promise.race([p, abortP]);
    } finally {
      detach();
    }
  };

  const clearPendingTimer = () => {
    if (cancelActiveTimer) {
      const c = cancelActiveTimer;
      cancelActiveTimer = null;
      c();
    }
  };

  const st = registerStreamNode(
    scope,
    up ? up.dporKey : null,
    async (signal) => {
      if (upstreamEnded || !up || st.closed || isScopeAborted(scope)) {
        st.closed = true;
        return { has_value: false, value: undefined };
      }

      // 1. Wait for the first item of the batch (never emit empty batches).
      const firstWrapped = await raceWithSignal(ensurePull(), signal);
      pendingPull = null;
      if (!firstWrapped.ok) {
        throw firstWrapped.err;
      }
      if (!firstWrapped.res.has_value) {
        upstreamEnded = true;
        st.closed = true;
        return { has_value: false, value: undefined };
      }

      const batch = [firstWrapped.res.value];
      if (batch.length >= max) {
        return { has_value: true, value: batch };
      }

      const deadline = getScopeNow(scope) + ms;

      while (batch.length < max && !st.closed && !isScopeAborted(scope)) {
        const remaining = deadline - getScopeNow(scope);
        if (remaining <= 0) {
          break;
        }

        const pullP = ensurePull();
        let timerFired = false;
        let resolveTimer;
        const timerP = new Promise((res) => {
          resolveTimer = res;
        });

        clearPendingTimer();
        cancelActiveTimer = scheduleTimer(scope, remaining, () => {
          timerFired = true;
          cancelActiveTimer = null;
          resolveTimer({ timer: true });
        });

        let detachAbort = () => {};
        let abortP = null;
        if (signal) {
          abortP = new Promise((_, rej) => {
            detachAbort = attachAbortListener(signal, (reason) => {
              clearPendingTimer();
              rej(makeInterruptError(reason));
            });
          });
        }

        let winner;
        try {
          const racers = abortP
            ? [pullP.then((w) => ({ timer: false, w })), timerP, abortP]
            : [pullP.then((w) => ({ timer: false, w })), timerP];
          winner = await Promise.race(racers);
        } finally {
          clearPendingTimer();
          detachAbort();
        }

        if (winner.timer || timerFired) {
          // Timer fired before next item arrived; keep `pendingPull` intact for next batch!
          break;
        }

        pendingPull = null;
        const wrapped = winner.w;
        if (!wrapped.ok) {
          throw wrapped.err;
        }
        if (!wrapped.res.has_value) {
          upstreamEnded = true;
          break;
        }
        batch.push(wrapped.res.value);
      }

      return { has_value: true, value: batch };
    },
    () => {
      clearPendingTimer();
      upstreamEnded = true;
      closeStreamById(upstreamId);
    },
  );

  return { err_code: STREAM_OK, id: st.id, dpor_key: st.dporKey };
}

export function stream_next_raw(signal, id) {
  const st = _streams.get(id);
  return pullStreamObject(signal, st);
}

export async function stream_collect_raw(signal, id) {
  const st = _streams.get(id);
  const out = [];
  if (!st) return out;
  while (!st.closed && !isScopeAborted(st.scope)) {
    const res = await pullStreamObject(signal, st);
    if (!res.has_value) break;
    out.push(res.value);
  }
  return out;
}

export function stream_close_raw(id) {
  closeStreamById(id);
}

export function stream_dpor_key_raw(id) {
  const st = _streams.get(id);
  return st ? st.dporKey : `stream:closed:${id}`;
}

// ---------------------------------------------------------------------------
// 3. Bounded Fan-Out PubSub (`Std.PubSub`)
// ---------------------------------------------------------------------------

export function pubsub_create_raw(scope) {
  const id = allocId();
  const dporKey = `pubsub:${allocDporSeq(scope)}`;
  const ps = {
    id,
    scope,
    dporKey,
    closed: isScopeAborted(scope),
    subscribers: new Map(), // subId -> { subId, ch, streamId }
  };
  _pubsubs.set(id, ps);

  registerScopeLifecycle(
    scope,
    () => {
      closePubSubObject(ps);
    },
    () => {
      closePubSubObject(ps);
      _pubsubs.delete(id);
    },
  );

  return { id, dpor_key: dporKey };
}

function closePubSubObject(ps) {
  if (!ps || ps.closed) return;
  ps.closed = true;
  for (const sub of ps.subscribers.values()) {
    closeChannelObject(sub.ch);
  }
  ps.subscribers.clear();
  bumpSimProgress(ps.scope);
}

export function pubsub_subscribe_raw(pubsubId, subScope, capacity, policy) {
  const ps = _pubsubs.get(pubsubId);
  if (!isValidCapacity(capacity) || !isValidPolicy(policy)) {
    return { err_code: HUB_ERR_INVALID_CAPACITY, stream_id: 0, sub_id: 0 };
  }
  if (!ps || ps.closed) {
    return { err_code: HUB_ERR_CLOSED, stream_id: 0, sub_id: 0 };
  }

  const ch = createChannelInternal(subScope, capacity, policy);
  const subId = allocId();
  const st = registerStreamNode(
    subScope,
    ch.dporKey,
    async (signal) => await recvChannelObjectAsync(signal, ch),
    () => {
      ps.subscribers.delete(subId);
      closeChannelObject(ch);
    },
  );
  ps.subscribers.set(subId, { subId, ch, streamId: st.id });

  // Deterministic unsubscribe on subscriber scope abort or exit.
  registerScopeLifecycle(
    subScope,
    () => {
      ps.subscribers.delete(subId);
      closeChannelObject(ch);
    },
    () => {
      ps.subscribers.delete(subId);
      closeChannelObject(ch);
    },
  );

  return { err_code: HUB_OK, stream_id: st.id, sub_id: subId };
}

export function pubsub_unsubscribe_raw(pubsubId, subId) {
  const ps = _pubsubs.get(pubsubId);
  if (!ps) return;
  const sub = ps.subscribers.get(subId);
  if (!sub) return;
  ps.subscribers.delete(subId);
  closeChannelObject(sub.ch);
}

export async function pubsub_publish_raw(signal, pubsubId, item) {
  const ps = _pubsubs.get(pubsubId);
  if (!ps || ps.closed) return 0;

  // Snapshot active subscribers so one subscriber unsubscribing/failing mid-publish
  // can never disrupt iteration or leak other subscribers.
  const subs = Array.from(ps.subscribers.values());
  let delivered = 0;
  const pendingSuspend = [];

  for (let i = 0; i < subs.length; i++) {
    const sub = subs[i];
    if (!ps.subscribers.has(sub.subId) || sub.ch.closed || isScopeAborted(sub.ch.scope)) {
      ps.subscribers.delete(sub.subId);
      continue;
    }
    const code = trySendChannelObject(sub.ch, item);
    if (code === CHAN_OK) {
      delivered++;
    } else if (code === CHAN_ERR_CLOSED) {
      ps.subscribers.delete(sub.subId);
    } else if (code === CHAN_ERR_FULL && sub.ch.policy === POLICY_SUSPEND) {
      pendingSuspend.push(sub);
    }
    // For POLICY_FAIL when full: drop for that slow subscriber without disrupting others.
  }

  for (let i = 0; i < pendingSuspend.length; i++) {
    const sub = pendingSuspend[i];
    if (!ps.subscribers.has(sub.subId) || sub.ch.closed) continue;
    try {
      const code = await sendChannelObjectAsync(signal, sub.ch, item);
      if (code === CHAN_OK) {
        delivered++;
      } else if (code === CHAN_ERR_CLOSED) {
        ps.subscribers.delete(sub.subId);
      }
    } catch (err) {
      // If publisher's own signal aborted, propagate interrupt; otherwise isolate slow/dead subscriber.
      if (signal?.aborted) throw err;
      ps.subscribers.delete(sub.subId);
    }
  }

  return delivered;
}

export function pubsub_subscriber_count_raw(pubsubId) {
  const ps = _pubsubs.get(pubsubId);
  return ps ? ps.subscribers.size : 0;
}

export function pubsub_close_raw(pubsubId) {
  const ps = _pubsubs.get(pubsubId);
  closePubSubObject(ps);
}

export function pubsub_dpor_key_raw(pubsubId) {
  const ps = _pubsubs.get(pubsubId);
  return ps ? ps.dporKey : `pubsub:closed:${pubsubId}`;
}

// ---------------------------------------------------------------------------
// 4. Reference-Counted KeyedFeed (`Std.KeyedFeed`)
// ---------------------------------------------------------------------------

export function feed_create_raw(scope, capacity, policy, onStart, onStop) {
  if (!isValidCapacity(capacity) || !isValidPolicy(policy)) {
    return { err_code: HUB_ERR_INVALID_CAPACITY, id: 0, dpor_prefix: "" };
  }
  const id = allocId();
  const dporPrefix = `feed:${allocDporSeq(scope)}`;
  const feed = {
    id,
    scope,
    dporPrefix,
    capacity,
    policy,
    onStart: typeof onStart === "function" ? onStart : null,
    onStop: typeof onStop === "function" ? onStop : null,
    closed: isScopeAborted(scope),
    keys: new Map(), // canonicalKey -> { rawKey, canonical, subscribers: Map, producerActive: bool, producerTask: Task|null }
    startCounts: new Map(),
    stopCounts: new Map(),
  };
  _feeds.set(id, feed);

  registerScopeLifecycle(
    scope,
    () => {
      closeFeedObject(feed);
    },
    () => {
      closeFeedObject(feed);
      _feeds.delete(id);
    },
  );

  return { err_code: HUB_OK, id, dpor_prefix: dporPrefix };
}

function stopKeyEntryProducer(feed, entry) {
  if (!entry || !entry.producerActive) return;
  entry.producerActive = false;
  feed.stopCounts.set(entry.canonical, (feed.stopCounts.get(entry.canonical) ?? 0) + 1);

  if (entry.producerTask && typeof entry.producerTask.cancel === "function") {
    const task = entry.producerTask;
    entry.producerTask = null;
    try {
      task.cancel();
    } catch {
      // ignore cancellation error
    }
  }
  if (feed.onStop) {
    try {
      feed.onStop(entry.rawKey);
    } catch {
      // Isolate producer teardown defects so remaining keys & cleanup always complete.
    }
  }
}

function closeFeedObject(feed) {
  if (!feed || feed.closed) return;
  feed.closed = true;
  const entries = Array.from(feed.keys.values());
  feed.keys.clear();
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    for (const sub of entry.subscribers.values()) {
      closeChannelObject(sub.ch);
    }
    entry.subscribers.clear();
    stopKeyEntryProducer(feed, entry);
  }
  bumpSimProgress(feed.scope);
}

function unsubscribeFeedKeyEntry(feed, canonical, subId) {
  if (!feed) return false;
  const entry = feed.keys.get(canonical);
  if (!entry) return false;
  const sub = entry.subscribers.get(subId);
  if (!sub) return false;

  entry.subscribers.delete(subId);
  closeChannelObject(sub.ch);

  // 1 -> 0 transition: tear down single producer and remove key entry completely (zero leak).
  if (entry.subscribers.size === 0) {
    feed.keys.delete(canonical);
    stopKeyEntryProducer(feed, entry);
    return true;
  }
  return false;
}

export function feed_key_dpor_raw(feedId, key) {
  const feed = _feeds.get(feedId);
  const prefix = feed ? feed.dporPrefix : `feed:closed:${feedId}`;
  return `${prefix}:${canonicalKey(key)}`;
}

export function feed_subscribe_raw(feedId, subScope, key, capacityOverride, policyOverride) {
  const feed = _feeds.get(feedId);
  if (!feed || feed.closed) {
    return { err_code: HUB_ERR_CLOSED, stream_id: 0, sub_id: 0, started_producer: false };
  }
  const cap = capacityOverride > 0 ? capacityOverride : feed.capacity;
  const pol = policyOverride >= 0 ? policyOverride : feed.policy;
  if (!isValidCapacity(cap) || !isValidPolicy(pol)) {
    return { err_code: HUB_ERR_INVALID_CAPACITY, stream_id: 0, sub_id: 0, started_producer: false };
  }

  const ck = canonicalKey(key);
  let entry = feed.keys.get(ck);
  let startedProducer = false;
  if (!entry) {
    entry = {
      rawKey: key,
      canonical: ck,
      subscribers: new Map(),
      producerActive: false,
      producerTask: null,
    };
    feed.keys.set(ck, entry);
  }

  const ch = createChannelInternal(subScope, cap, pol);
  const subId = allocId();
  const st = registerStreamNode(
    subScope,
    `${feed.dporPrefix}:${ck}`,
    async (signal) => await recvChannelObjectAsync(signal, ch),
    () => {
      unsubscribeFeedKeyEntry(feed, ck, subId);
    },
  );
  entry.subscribers.set(subId, { subId, ch, streamId: st.id });

  // 0 -> 1 transition: start single producer for this key.
  if (!entry.producerActive) {
    entry.producerActive = true;
    startedProducer = true;
    feed.startCounts.set(ck, (feed.startCounts.get(ck) ?? 0) + 1);
    if (feed.onStart) {
      try {
        feed.onStart(key);
      } catch {
        // Isolate producer start failure; subscriber remains cleanly bound to its scope.
      }
    }
  }

  // Deterministic unsubscribe on subscriber scope abort or exit.
  registerScopeLifecycle(
    subScope,
    () => {
      unsubscribeFeedKeyEntry(feed, ck, subId);
    },
    () => {
      unsubscribeFeedKeyEntry(feed, ck, subId);
    },
  );

  return { err_code: HUB_OK, stream_id: st.id, sub_id: subId, started_producer: startedProducer };
}

export function feed_spawn_managed_producer_raw(feedId, key, runProducer) {
  const feed = _feeds.get(feedId);
  if (!feed || feed.closed) return;
  const ck = canonicalKey(key);
  const entry = feed.keys.get(ck);
  if (!entry || !entry.producerActive || entry.producerTask) return;
  if (!feed.scope || typeof feed.scope.spawn !== "function") return;
  const task = feed.scope.spawn(async (fc) => {
    await runProducer(fc, key);
  });
  // Re-check in case entry tore down synchronously during spawn
  if (!entry.producerActive) {
    try {
      if (task && typeof task.cancel === "function") task.cancel();
    } catch {
      // ignore
    }
    return;
  }
  entry.producerTask = task;
}

export function feed_unsubscribe_raw(feedId, key, subId) {
  const feed = _feeds.get(feedId);
  if (!feed) return false;
  return unsubscribeFeedKeyEntry(feed, canonicalKey(key), subId);
}

export async function feed_publish_raw(signal, feedId, key, item) {
  const feed = _feeds.get(feedId);
  if (!feed || feed.closed) return 0;
  const ck = canonicalKey(key);
  const entry = feed.keys.get(ck);
  if (!entry) return 0;

  const subs = Array.from(entry.subscribers.values());
  let delivered = 0;
  const pendingSuspend = [];

  for (let i = 0; i < subs.length; i++) {
    const sub = subs[i];
    if (!entry.subscribers.has(sub.subId) || sub.ch.closed || isScopeAborted(sub.ch.scope)) {
      unsubscribeFeedKeyEntry(feed, ck, sub.subId);
      continue;
    }
    const code = trySendChannelObject(sub.ch, item);
    if (code === CHAN_OK) {
      delivered++;
    } else if (code === CHAN_ERR_CLOSED) {
      unsubscribeFeedKeyEntry(feed, ck, sub.subId);
    } else if (code === CHAN_ERR_FULL && sub.ch.policy === POLICY_SUSPEND) {
      pendingSuspend.push(sub);
    }
  }

  for (let i = 0; i < pendingSuspend.length; i++) {
    const sub = pendingSuspend[i];
    if (!entry.subscribers.has(sub.subId) || sub.ch.closed) continue;
    try {
      const code = await sendChannelObjectAsync(signal, sub.ch, item);
      if (code === CHAN_OK) {
        delivered++;
      } else if (code === CHAN_ERR_CLOSED) {
        unsubscribeFeedKeyEntry(feed, ck, sub.subId);
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      unsubscribeFeedKeyEntry(feed, ck, sub.subId);
    }
  }

  return delivered;
}

export function feed_end_raw(feedId, key) {
  const feed = _feeds.get(feedId);
  if (!feed) return;
  const ck = canonicalKey(key);
  const entry = feed.keys.get(ck);
  if (!entry) return;

  feed.keys.delete(ck);
  for (const sub of entry.subscribers.values()) {
    closeChannelObject(sub.ch);
  }
  entry.subscribers.clear();
  stopKeyEntryProducer(feed, entry);
  bumpSimProgress(feed.scope);
}

export function feed_subscriber_count_raw(feedId, key) {
  const feed = _feeds.get(feedId);
  if (!feed) return 0;
  const entry = feed.keys.get(canonicalKey(key));
  return entry ? entry.subscribers.size : 0;
}

export function feed_active_key_count_raw(feedId) {
  const feed = _feeds.get(feedId);
  return feed ? feed.keys.size : 0;
}

export function feed_producer_start_count_raw(feedId, key) {
  const feed = _feeds.get(feedId);
  if (!feed) return 0;
  return feed.startCounts.get(canonicalKey(key)) ?? 0;
}

export function feed_producer_stop_count_raw(feedId, key) {
  const feed = _feeds.get(feedId);
  if (!feed) return 0;
  return feed.stopCounts.get(canonicalKey(key)) ?? 0;
}

export function feed_close_raw(feedId) {
  const feed = _feeds.get(feedId);
  closeFeedObject(feed);
}

// ---------------------------------------------------------------------------
// 5. Runtime Diagnostics & Leak Verification Helpers (Tests / Sim)
// ---------------------------------------------------------------------------

export function getStreamRuntimeStats() {
  let activePubSubSubs = 0;
  for (const ps of _pubsubs.values()) {
    activePubSubSubs += ps.subscribers.size;
  }
  let activeFeedKeys = 0;
  let activeFeedSubs = 0;
  for (const f of _feeds.values()) {
    activeFeedKeys += f.keys.size;
    for (const e of f.keys.values()) {
      activeFeedSubs += e.subscribers.size;
    }
  }
  return {
    activeChannels: _channels.size,
    activeStreams: _streams.size,
    activePubSubs: _pubsubs.size,
    activePubSubSubs,
    activeKeyedFeeds: _feeds.size,
    activeFeedKeys,
    activeFeedSubs,
    blockedSenders: _blockedSenders,
    blockedReceivers: _blockedReceivers,
    activeTimers: _activeTimers,
    activeAbortListeners: _activeAbortListeners,
  };
}
