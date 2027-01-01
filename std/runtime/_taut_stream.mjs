// Channels, streams, pub/sub hubs and keyed feeds behind `Std.Channel`, `Std.Stream`, `Std.PubSub` and
// `Std.KeyedFeed`. Only projects that use one of them load it.
//
// - Every buffer is bounded; there is no unbounded constructor.
// - Every handle belongs to a `Scope`: aborting the scope closes it and wakes its waiters, exiting the scope frees it.
// - In a simulation (`scope.S`) timers use the virtual clock and conflict keys are numbered per run, so a replay
//   sees the same keys.

export const POLICY_SUSPEND = 0;
export const POLICY_DROP_OLDEST = 1;
const POLICY_DROP_NEWEST = 2;
export const POLICY_FAIL = 3;

export const CHAN_OK = 0;
const CHAN_ERR_INVALID_CAPACITY = 1;
export const CHAN_ERR_FULL = 2;
const CHAN_ERR_CLOSED = 3;

const HUB_ERR_INVALID_CAPACITY = 1;
const HUB_ERR_CLOSED = 2;

const END = Object.freeze({ ready: true, has_value: false, value: undefined });
const NOT_READY = Object.freeze({ ready: false, has_value: false, value: undefined });
const itemOf = (value) => ({ ready: true, has_value: true, value });

// ---------------------------------------------------------------------------
// Handles, scopes, abort listeners and timers
// ---------------------------------------------------------------------------

const _channels = new Map();
const _streams = new Map();
const _pubsubs = new Map();
const _feeds = new Map();
const _abortListeners = new Set();
const _timers = new Set();
let _nextId = 1;

function nextDporSeq({ S: sim }) {
  if (!sim) return _nextId++;
  sim._tautStreamSeq = (sim._tautStreamSeq ?? 0) + 1;
  return sim._tautStreamSeq;
}

/** Tells the simulator that a blocked fiber may run again. */
function bumpSimProgress({ S: sim }) {
  if (sim) sim.sq++;
}

/** Calls `fn(reason)` when `signal` aborts, at once if it already has. Returns a function that detaches it. */
function onAbort(signal, fn) {
  const detach = () => {
    if (_abortListeners.delete(listener)) signal.removeEventListener("abort", listener);
  };
  const listener = () => {
    detach();
    fn(signal.reason);
  };
  if (signal?.aborted) {
    fn(signal.reason);
  } else if (signal) {
    _abortListeners.add(listener);
    signal.addEventListener("abort", listener);
  }
  return detach;
}

/** Closes a handle when its scope aborts or exits, and forgets it on exit. `close` may run twice. */
function bindToScope(scope, close, forget) {
  const detach = onAbort(scope.signal, close);
  scope.onExit(() => {
    detach();
    close();
    forget();
  });
}

function startTimer({ S: sim }, ms, fn) {
  const fire = () => {
    if (_timers.delete(fire)) fn();
  };
  _timers.add(fire);
  const timer = sim ? sim.tm(ms, fire) : setTimeout(fire, ms);
  return () => {
    if (!_timers.delete(fire)) return;
    if (sim) timer.o = 0;
    else clearTimeout(timer);
  };
}

// ---------------------------------------------------------------------------
// Queues with O(1) operations: an array ring for items, a linked list for waiters that may leave from the middle
// ---------------------------------------------------------------------------

class RingBuffer {
  constructor(capacity) {
    this.capacity = capacity;
    this.slots = new Array(Math.min(capacity, 16));
    this.head = 0;
    this.len = 0;
  }

  push(item) {
    if (this.len === this.slots.length) this._grow();
    this.slots[(this.head + this.len) % this.slots.length] = item;
    this.len++;
  }

  shift() {
    const item = this.slots[this.head];
    this.slots[this.head] = undefined;
    this.head = (this.head + 1) % this.slots.length;
    this.len--;
    return item;
  }

  _grow() {
    this.slots = this.slots.slice(this.head).concat(this.slots.slice(0, this.head));
    this.slots.length = Math.min(this.capacity, this.len * 2);
    this.head = 0;
  }
}

class WaiterQueue {
  constructor() {
    this.head = null;
    this.tail = null;
    this.len = 0;
  }

  push(waiter) {
    waiter.previous = this.tail;
    if (this.tail) this.tail.next = waiter;
    else this.head = waiter;
    this.tail = waiter;
    this.len++;
  }

  shift() {
    const waiter = this.head;
    if (waiter) this.remove(waiter);
    return waiter;
  }

  remove({ previous, next }) {
    if (previous) previous.next = next;
    else this.head = next;
    if (next) next.previous = previous;
    else this.tail = previous;
    this.len--;
  }
}

/** Waits in `queue` until someone shifts the waiter off it and calls `finish`, or until `signal` aborts. */
function waitIn(queue, signal, item) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const waiter = {
      item,
      previous: null,
      next: null,
      finish(result) {
        detach();
        resolve(result);
      },
    };
    const detach = onAbort(signal, (reason) => {
      queue.remove(waiter);
      reject(reason);
    });
    queue.push(waiter);
  });
}

// ---------------------------------------------------------------------------
// `Std.Channel`
// ---------------------------------------------------------------------------

function createChannel(scope, capacity, policy) {
  const ch = {
    id: _nextId++,
    scope,
    dporKey: `chan:${nextDporSeq(scope)}`,
    capacity,
    policy,
    buf: new RingBuffer(capacity),
    closed: false,
    sendWaiters: new WaiterQueue(),
    recvWaiters: new WaiterQueue(),
  };
  _channels.set(ch.id, ch);
  bindToScope(scope, () => closeChannel(ch), () => _channels.delete(ch.id));
  return ch;
}

/** Wakes everyone who waits. Items that are already in the buffer can still be received. */
function closeChannel(ch) {
  if (!ch || ch.closed) return;
  ch.closed = true;
  while (ch.recvWaiters.len > 0) ch.recvWaiters.shift().finish(END);
  while (ch.sendWaiters.len > 0) ch.sendWaiters.shift().finish(CHAN_ERR_CLOSED);
  bumpSimProgress(ch.scope);
}

function trySend(ch, item) {
  if (!ch || ch.closed) return CHAN_ERR_CLOSED;
  const receiver = ch.recvWaiters.shift(); // receivers wait only while the buffer is empty
  if (receiver) {
    receiver.finish(itemOf(item));
  } else {
    if (ch.buf.len === ch.capacity) {
      if (ch.policy === POLICY_DROP_NEWEST) return CHAN_OK;
      if (ch.policy !== POLICY_DROP_OLDEST) return CHAN_ERR_FULL;
      ch.buf.shift();
    }
    ch.buf.push(item);
  }
  bumpSimProgress(ch.scope);
  return CHAN_OK;
}

function send(signal, ch, item) {
  const code = trySend(ch, item);
  return code === CHAN_ERR_FULL && ch.policy === POLICY_SUSPEND ? waitIn(ch.sendWaiters, signal, item) : Promise.resolve(code);
}

function tryReceive(ch) {
  if (!ch) return END;
  if (ch.buf.len === 0) return ch.closed ? END : NOT_READY;
  const item = ch.buf.shift();
  const sender = ch.sendWaiters.shift(); // the oldest blocked sender takes the free slot
  if (sender) {
    ch.buf.push(sender.item);
    sender.finish(CHAN_OK);
  }
  bumpSimProgress(ch.scope);
  return itemOf(item);
}

function receive(signal, ch) {
  const item = tryReceive(ch);
  return item.ready ? Promise.resolve(item) : waitIn(ch.recvWaiters, signal);
}

export function chan_bounded_raw(scope, capacity, policy) {
  if (!(capacity >= 1)) return { err_code: CHAN_ERR_INVALID_CAPACITY, id: 0, dpor_key: "" };
  const { id, dporKey } = createChannel(scope, capacity, policy);
  return { err_code: CHAN_OK, id, dpor_key: dporKey };
}

export const chan_try_send_raw = (id, item) => trySend(_channels.get(id), item);
export const chan_send_wait_raw = (signal, id, item) => send(signal, _channels.get(id), item);
export const chan_try_recv_raw = (id) => tryReceive(_channels.get(id));
export const chan_recv_wait_raw = (signal, id) => receive(signal, _channels.get(id));
export const chan_close_raw = (id) => closeChannel(_channels.get(id));
export const chan_is_closed_raw = (id) => _channels.get(id)?.closed ?? true;
export const chan_len_raw = (id) => _channels.get(id)?.buf.len ?? 0;
export const chan_capacity_raw = (id) => _channels.get(id)?.capacity ?? 0;

// ---------------------------------------------------------------------------
// `Std.Stream`: pull-based. A stream closes when it ends, and closing it closes the streams it reads from.
// ---------------------------------------------------------------------------

function createStream(scope, dporKey, pull, onClose) {
  const st = { id: _nextId++, scope, dporKey: dporKey ?? `stream:${nextDporSeq(scope)}`, closed: false, pull, onClose };
  _streams.set(st.id, st);
  bindToScope(scope, () => closeStream(st), () => _streams.delete(st.id));
  return st;
}

/** A stream that reads another one: `pull(next)` awaits `next()` for the items of that stream. */
function deriveStream(scope, upstreamId, pull) {
  const upstream = _streams.get(upstreamId);
  return createStream(scope, upstream?.dporKey, (signal) => pull(() => pullStream(signal, upstream)), () => closeStream(upstream));
}

function closeStream(st) {
  if (!st || st.closed) return;
  st.closed = true;
  st.onClose?.();
}

async function pullStream(signal, st) {
  if (!st || st.closed) return END;
  signal?.throwIfAborted();
  const item = await st.pull(signal);
  if (!item.has_value) closeStream(st);
  return item;
}

const streamHandle = (st) => ({ id: st.id, dpor_key: st.dporKey });

export function stream_from_channel_raw(scope, chanId) {
  // The channel outlives the stream: only `Channel.close` or its own scope closes it.
  const dporKey = _channels.get(chanId)?.dporKey ?? `chan:${chanId}`;
  return streamHandle(createStream(scope, dporKey, (signal) => receive(signal, _channels.get(chanId))));
}

export function stream_from_array_raw(scope, items) {
  let index = 0;
  return streamHandle(createStream(scope, null, () => (index < items.length ? itemOf(items[index++]) : END)));
}

export const stream_empty_raw = (scope) => stream_from_array_raw(scope, []);

export function stream_map_raw(scope, upstreamId, f) {
  return streamHandle(deriveStream(scope, upstreamId, async (next) => {
    const item = await next();
    return item.has_value ? itemOf(f(item.value)) : END;
  }));
}

export function stream_filter_raw(scope, upstreamId, pred) {
  return streamHandle(deriveStream(scope, upstreamId, async (next) => {
    let item = await next();
    while (item.has_value && !pred(item.value)) item = await next();
    return item;
  }));
}

export function stream_take_raw(scope, upstreamId, n) {
  let remaining = n;
  const st = deriveStream(scope, upstreamId, async (next) => {
    const item = await next();
    if (--remaining === 0) closeStream(st); // with the last item, so upstream pumps and timers stop now
    return item;
  });
  if (n <= 0) closeStream(st);
  return streamHandle(st);
}

export function stream_take_until_raw(scope, upstreamId, pred) {
  return streamHandle(deriveStream(scope, upstreamId, async (next) => {
    const item = await next();
    return item.has_value && !pred(item.value) ? item : END;
  }));
}

export function stream_prepend_one_raw(scope, firstItem, restId) {
  let isFirst = true;
  return streamHandle(deriveStream(scope, restId, (next) => {
    if (!isFirst) return next();
    isFirst = false;
    return itemOf(firstItem);
  }));
}

/** The output of `merge`: two tasks pump into the channel `outChanId`, and closing the stream cancels them. */
export function stream_merge_attach_raw(scope, outChanId, taskLeft, taskRight) {
  const out = _channels.get(outChanId);
  return streamHandle(createStream(scope, out?.dporKey, (signal) => receive(signal, out), () => {
    closeChannel(out);
    taskLeft.cancel();
    taskRight.cancel();
  }));
}

/** Batches of at most `max` items; a batch also ends `ms` after its first item, or with the upstream. */
export function stream_batch_window_raw(scope, upstreamId, ms, max) {
  if (!(max >= 1 && ms >= 0)) return { err_code: 1, id: 0, dpor_key: "" };
  const upstream = _streams.get(upstreamId);
  let pending = null; // outlives a window and an aborted pull, so the item it brings is not lost

  const pullBatch = async (signal) => {
    const batch = [];
    let deadline = Infinity;
    let cancelTimer = null;
    let endWindow, detach;
    const windowEnd = new Promise((resolve) => (endWindow = resolve));
    const aborted = new Promise((_, reject) => (detach = onAbort(signal, reject)));
    try {
      while (batch.length < max && scope.now < deadline) {
        pending ??= pullStream(scope.signal, upstream).then((item) => ({ item }), (error) => ({ error }));
        const settled = await Promise.race([pending, windowEnd, aborted]);
        if (!settled) break;
        pending = null;
        if ("error" in settled) throw settled.error;
        if (!settled.item.has_value) break;
        batch.push(settled.item.value);
        if (cancelTimer) continue;
        deadline = scope.now + ms;
        cancelTimer = startTimer(scope, ms, endWindow);
      }
    } finally {
      cancelTimer?.();
      detach();
    }
    return batch.length > 0 ? itemOf(batch) : END;
  };
  return { err_code: 0, ...streamHandle(createStream(scope, upstream?.dporKey, pullBatch, () => closeStream(upstream))) };
}

export const stream_next_raw = (signal, id) => pullStream(signal, _streams.get(id));

export async function stream_collect_raw(signal, id) {
  const st = _streams.get(id);
  const items = [];
  for (let item = await pullStream(signal, st); item.has_value; item = await pullStream(signal, st)) items.push(item.value);
  return items;
}

export const stream_close_raw = (id) => closeStream(_streams.get(id));

// ---------------------------------------------------------------------------
// `Std.PubSub`
// ---------------------------------------------------------------------------

/** Delivers to each subscriber. The ones that suspend when full are awaited last, so they delay nobody else. */
async function fanOut(signal, subscribers, item, unsubscribe) {
  const blocked = [];
  let delivered = 0;
  const settle = (code, subId) => {
    if (code === CHAN_OK) delivered++;
    if (code === CHAN_ERR_CLOSED) unsubscribe(subId);
  };
  for (const [subId, ch] of [...subscribers]) {
    const code = trySend(ch, item);
    if (code === CHAN_ERR_FULL && ch.policy === POLICY_SUSPEND) blocked.push([subId, ch]);
    else settle(code, subId);
  }
  for (const [subId, ch] of blocked) settle(await send(signal, ch, item), subId);
  return delivered;
}

export function pubsub_create_raw(scope) {
  const id = _nextId++;
  const hub = { closed: false, subscribers: new Map() }; // subscribers: id -> channel
  _pubsubs.set(id, hub);
  bindToScope(scope, () => closeHub(hub), () => _pubsubs.delete(id));
  return { id, dpor_key: `pubsub:${nextDporSeq(scope)}` };
}

function closeHub(hub) {
  if (!hub) return;
  hub.closed = true;
  for (const subId of hub.subscribers.keys()) unsubscribeHub(hub, subId);
}

function unsubscribeHub(hub, subId) {
  closeChannel(hub?.subscribers.get(subId));
  hub?.subscribers.delete(subId);
}

export function pubsub_subscribe_raw(pubsubId, subScope, capacity, policy) {
  const hub = _pubsubs.get(pubsubId);
  if (!(capacity >= 1)) return { err_code: HUB_ERR_INVALID_CAPACITY, stream_id: 0, sub_id: 0 };
  if (!hub || hub.closed) return { err_code: HUB_ERR_CLOSED, stream_id: 0, sub_id: 0 };
  const ch = createChannel(subScope, capacity, policy);
  const subId = _nextId++;
  hub.subscribers.set(subId, ch);
  const st = createStream(subScope, ch.dporKey, (signal) => receive(signal, ch), () => unsubscribeHub(hub, subId));
  return { err_code: 0, stream_id: st.id, sub_id: subId };
}

export const pubsub_unsubscribe_raw = (pubsubId, subId) => unsubscribeHub(_pubsubs.get(pubsubId), subId);
export const pubsub_subscriber_count_raw = (pubsubId) => _pubsubs.get(pubsubId)?.subscribers.size ?? 0;
export const pubsub_close_raw = (pubsubId) => closeHub(_pubsubs.get(pubsubId));

export async function pubsub_publish_raw(signal, pubsubId, item) {
  const hub = _pubsubs.get(pubsubId);
  return hub ? fanOut(signal, hub.subscribers, item, (subId) => unsubscribeHub(hub, subId)) : 0;
}

// ---------------------------------------------------------------------------
// `Std.KeyedFeed`: a hub per key. The first subscriber of a key starts its producer and the last one stops it.
// ---------------------------------------------------------------------------

/** Text that is equal exactly for equal keys. It is part of the conflict keys that simulations print. */
function canonicalKey(key) {
  if (typeof key === "string") return `s:${key}`;
  return typeof key === "object" && key !== null ? canonicalParts(key) : canonicalScalar(key);
}

function canonicalScalar(key) {
  if (typeof key === "number") return `n:${Object.is(key, -0) ? "-0" : key}`;
  if (typeof key === "bigint") return `b:${key}`;
  if (typeof key === "boolean") return key ? "B:1" : "B:0";
  return key === null ? "null" : "undef";
}

function canonicalParts(key) {
  if (typeof key === "string") return `s:${JSON.stringify(key)}`; // quoted, or a comma could forge the next part
  if (typeof key !== "object" || key === null) return canonicalScalar(key);
  if (Array.isArray(key)) return `[${key.map(canonicalParts).join(",")}]`;
  return `{${Object.keys(key).sort().map((name) => `${JSON.stringify(name)}:${canonicalParts(key[name])}`).join(",")}}`;
}

export function feed_create_raw(scope, capacity, policy, onStart, onStop) {
  if (!(capacity >= 1)) return { err_code: HUB_ERR_INVALID_CAPACITY, id: 0, dpor_prefix: "" };
  const id = _nextId++;
  const feed = {
    scope,
    dporPrefix: `feed:${nextDporSeq(scope)}`,
    capacity,
    policy,
    onStart,
    onStop,
    closed: false,
    keys: new Map(), // canonical key -> { key, subscribers: id -> channel, task }
    startCounts: new Map(),
    stopCounts: new Map(),
  };
  _feeds.set(id, feed);
  bindToScope(scope, () => closeFeed(feed), () => _feeds.delete(id));
  return { err_code: 0, id, dpor_prefix: feed.dporPrefix };
}

/** Counts a start or stop. A defect in the callback is only reported: other keys still need their cleanup. */
function notifyProducer(counts, canonical, callback, key) {
  counts.set(canonical, (counts.get(canonical) ?? 0) + 1);
  try {
    callback?.(key);
  } catch (defect) {
    console.error("[Std.KeyedFeed] Unexpected defect in a producer callback:", defect);
  }
}

function endKey(feed, canonical) {
  const entry = feed?.keys.get(canonical);
  if (!entry) return;
  feed.keys.delete(canonical);
  for (const ch of entry.subscribers.values()) closeChannel(ch);
  entry.task?.cancel();
  notifyProducer(feed.stopCounts, canonical, feed.onStop, entry.key);
}

function closeFeed(feed) {
  if (!feed) return;
  feed.closed = true;
  for (const canonical of feed.keys.keys()) endKey(feed, canonical);
}

/** Returns whether that was the last subscriber, which stops the producer. */
function unsubscribeKey(feed, canonical, subId) {
  const subscribers = feed?.keys.get(canonical)?.subscribers;
  const ch = subscribers?.get(subId);
  if (!ch) return false;
  subscribers.delete(subId);
  closeChannel(ch);
  if (subscribers.size > 0) return false;
  endKey(feed, canonical);
  return true;
}

export const feed_key_dpor_raw = (feedId, key) => `${_feeds.get(feedId)?.dporPrefix ?? `feed:closed:${feedId}`}:${canonicalKey(key)}`;

/** `capacityOverride` 0 and `policyOverride` -1 mean the settings of the feed. */
export function feed_subscribe_raw(feedId, subScope, key, capacityOverride, policyOverride) {
  const feed = _feeds.get(feedId);
  if (!feed || feed.closed) return { err_code: HUB_ERR_CLOSED, stream_id: 0, sub_id: 0, started_producer: false };
  const canonical = canonicalKey(key);
  const isFirst = !feed.keys.has(canonical);
  if (isFirst) feed.keys.set(canonical, { key, subscribers: new Map(), task: null });

  const policy = policyOverride >= 0 ? policyOverride : feed.policy;
  const ch = createChannel(subScope, capacityOverride > 0 ? capacityOverride : feed.capacity, policy);
  const subId = _nextId++;
  feed.keys.get(canonical).subscribers.set(subId, ch);
  if (isFirst) notifyProducer(feed.startCounts, canonical, feed.onStart, key);
  // Last, because an aborted `subScope` closes the stream at once, and that unsubscribes.
  const dporKey = `${feed.dporPrefix}:${canonical}`;
  const st = createStream(subScope, dporKey, (signal) => receive(signal, ch), () => unsubscribeKey(feed, canonical, subId));
  return { err_code: 0, stream_id: st.id, sub_id: subId, started_producer: isFirst };
}

export function feed_spawn_managed_producer_raw(feedId, key, runProducer) {
  const feed = _feeds.get(feedId);
  const entry = feed?.keys.get(canonicalKey(key));
  if (entry && !entry.task) entry.task = feed.scope.spawn((fc) => runProducer(fc, key));
}

export const feed_unsubscribe_raw = (feedId, key, subId) => unsubscribeKey(_feeds.get(feedId), canonicalKey(key), subId);

export async function feed_publish_raw(signal, feedId, key, item) {
  const feed = _feeds.get(feedId);
  const canonical = canonicalKey(key);
  const entry = feed?.keys.get(canonical);
  return entry ? fanOut(signal, entry.subscribers, item, (subId) => unsubscribeKey(feed, canonical, subId)) : 0;
}

export const feed_end_raw = (feedId, key) => endKey(_feeds.get(feedId), canonicalKey(key));
export const feed_close_raw = (feedId) => closeFeed(_feeds.get(feedId));

export const feed_subscriber_count_raw = (feedId, key) => _feeds.get(feedId)?.keys.get(canonicalKey(key))?.subscribers.size ?? 0;
export const feed_active_key_count_raw = (feedId) => _feeds.get(feedId)?.keys.size ?? 0;
export const feed_producer_start_count_raw = (feedId, key) => _feeds.get(feedId)?.startCounts.get(canonicalKey(key)) ?? 0;
export const feed_producer_stop_count_raw = (feedId, key) => _feeds.get(feedId)?.stopCounts.get(canonicalKey(key)) ?? 0;

// ---------------------------------------------------------------------------
// Leak checks
// ---------------------------------------------------------------------------

export function getStreamRuntimeStats() {
  const sum = (map, count) => [...map.values()].reduce((total, value) => total + count(value), 0);
  return {
    activeChannels: _channels.size,
    activeStreams: _streams.size,
    activePubSubs: _pubsubs.size,
    activePubSubSubs: sum(_pubsubs, (hub) => hub.subscribers.size),
    activeKeyedFeeds: _feeds.size,
    activeFeedKeys: sum(_feeds, (feed) => feed.keys.size),
    activeFeedSubs: sum(_feeds, (feed) => sum(feed.keys, (entry) => entry.subscribers.size)),
    blockedSenders: sum(_channels, (ch) => ch.sendWaiters.len),
    blockedReceivers: sum(_channels, (ch) => ch.recvWaiters.len),
    activeTimers: _timers.size,
    activeAbortListeners: _abortListeners.size,
  };
}
