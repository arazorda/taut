// taut-ws — Zero-dependency typed, schema-validated WebSockets explicitly
// separating:
//   Model A: Long-lived `Scope(r)` WebSockets (Bun / Node / Browser) with
//            auth-before-upgrade, bounded outbound Channel + OverflowPolicy,
//            `<InMsg>.schema` / `<OutMsg>.schema` framing + §5.3 ingress caps,
//            heartbeat ping/pong, and clean RFC 6455 close codes.
//   Model B: Stateless Durable Object Hibernatable WebSockets (`HibernatableWs`)
//            with explicit serializable `<Attachment>.schema` codec (`<= 2048 B`)
//            that NEVER pretends JS heap memory survives DO hibernation.

export const WS_CLOSE_CODES = Object.freeze({
  NORMAL: 1000,
  GOING_AWAY: 1001,
  PROTOCOL_ERROR: 1002,
  UNSUPPORTED_DATA: 1003,
  INVALID_PAYLOAD: 1007,
  POLICY_VIOLATION: 1008,
  MESSAGE_TOO_BIG: 1009,
  INTERNAL_ERROR: 1011,
  HEARTBEAT_TIMEOUT: 4000,
  SLOW_CONSUMER: 4001,
  UNAUTHORIZED: 4003,
});

export const OVERFLOW_POLICY = Object.freeze({
  Suspend: "Suspend",
  DropOldest: "DropOldest",
  DropNewest: "DropNewest",
  Fail: "Fail",
});

export const DEFAULT_MAX_FRAME_BYTES = 65536; // 64 KiB (§5.3)
export const DEFAULT_MAX_FRAGMENTS_PER_MESSAGE = 64;
export const DEFAULT_HIGH_WATER_MARK_BYTES = 16384; // 16 KiB socket backpressure HWM
export const DO_MAX_ATTACHMENT_BYTES = 2048; // Cloudflare DO serializeAttachment limit

const TE = new TextEncoder();
const TD_FATAL = new TextDecoder("utf-8", { fatal: true });
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

// ---------------------------------------------------------------------------
// 1. Shared Protocol, Close-Code, & Schema Frame Helpers
// ---------------------------------------------------------------------------

export function isSendableCloseCode(code) {
  const c = Math.trunc(Number(code));
  return (c >= 1000 && c <= 1003) || (c >= 1007 && c <= 1011) || (c >= 3000 && c <= 4999);
}

export function sanitizeCloseCode(code) {
  const c = Math.trunc(Number(code));
  return isSendableCloseCode(c) ? c : WS_CLOSE_CODES.NORMAL;
}

function parseSafeJson(text, maxDepth = 32) {
  const val = JSON.parse(text);
  const checkDepth = (v, d) => {
    if (d > maxDepth) throw new RangeError("MaxJsonDepthExceeded");
    if (v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) checkDepth(v[i], d + 1);
      return;
    }
    if (Object.hasOwn(v, "__proto__")) throw new TypeError("PrototypePollution");
    for (const k of Object.keys(v)) checkDepth(v[k], d + 1);
  };
  checkDepth(val, 0);
  return val;
}

function utf8ByteLength(payload) {
  if (typeof payload === "string") return TE.encode(payload).byteLength;
  if (payload instanceof Uint8Array) return payload.byteLength;
  if (payload instanceof ArrayBuffer) return payload.byteLength;
  if (ArrayBuffer.isView(payload)) return payload.byteLength;
  return TE.encode(String(payload ?? "")).byteLength;
}

/**
 * Enforces §5.3 frame size cap, UTF-8 validity, safe JSON parsing, and `<Msg>.schema` decoding.
 */
export function decodeSchemaFrame(schema, rawPayload, opts = {}) {
  const maxFrameBytes = Math.max(1, Math.trunc(opts.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES));
  const bytes = utf8ByteLength(rawPayload);
  if (bytes > maxFrameBytes) {
    return {
      ok: false,
      closeCode: WS_CLOSE_CODES.MESSAGE_TOO_BIG,
      reason: `Frame exceeds maxFrameBytes (${bytes} > ${maxFrameBytes})`,
    };
  }
  let text;
  if (typeof rawPayload === "string") {
    text = rawPayload;
  } else if (rawPayload instanceof Uint8Array || ArrayBuffer.isView(rawPayload) || rawPayload instanceof ArrayBuffer) {
    try {
      const u8 = rawPayload instanceof Uint8Array ? rawPayload : new Uint8Array(rawPayload.buffer ?? rawPayload, rawPayload.byteOffset ?? 0, rawPayload.byteLength);
      text = TD_FATAL.decode(u8);
    } catch {
      return { ok: false, closeCode: WS_CLOSE_CODES.INVALID_PAYLOAD, reason: "InvalidUtf8" };
    }
  } else {
    return { ok: false, closeCode: WS_CLOSE_CODES.UNSUPPORTED_DATA, reason: "UnsupportedFrameType" };
  }

  let parsed;
  try {
    parsed = parseSafeJson(text, opts.maxJsonDepth ?? 32);
  } catch (err) {
    return { ok: false, closeCode: WS_CLOSE_CODES.INVALID_PAYLOAD, reason: err?.message ?? "InvalidJson" };
  }

  if (!schema) {
    return { ok: true, value: parsed, bytes };
  }
  if (typeof schema._decode === "function") {
    const res = schema._decode(parsed);
    if (res && res.ok) return { ok: true, value: res.value, bytes };
    return {
      ok: false,
      closeCode: WS_CLOSE_CODES.INVALID_PAYLOAD,
      reason: "SchemaDecodeFailed",
      errors: res?.errors ?? [],
    };
  }
  if (typeof schema.decode === "function") {
    const res = schema.decode(parsed);
    if (res && res.ok) return { ok: true, value: res.value, bytes };
    return { ok: false, closeCode: WS_CLOSE_CODES.INVALID_PAYLOAD, reason: "SchemaDecodeFailed" };
  }
  return { ok: true, value: parsed, bytes };
}

/**
 * Validates and encodes an outbound message with `<OutMsg>.schema`.
 */
export function encodeSchemaFrame(schema, value, opts = {}) {
  const maxFrameBytes = Math.max(1, Math.trunc(opts.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES));
  let wire = value;
  if (schema && typeof schema._encode === "function") {
    const res = schema._encode(value);
    if (!res || !res.ok) {
      return { ok: false, reason: "SchemaEncodeFailed", errors: res?.errors ?? [res?.error] };
    }
    wire = res.value;
  } else if (schema && typeof schema.encode === "function") {
    const res = schema.encode(value);
    if (!res || !res.ok) return { ok: false, reason: "SchemaEncodeFailed" };
    wire = res.value;
  }
  const text = JSON.stringify(wire);
  const bytes = TE.encode(text).byteLength;
  if (bytes > maxFrameBytes) {
    return { ok: false, reason: `OutboundFrameTooBig (${bytes} > ${maxFrameBytes})` };
  }
  return { ok: true, text, bytes };
}

// ---------------------------------------------------------------------------
// 2. Model A — Long-Lived `Scope(r)` WebSockets (Bun / Node / Browser)
// ---------------------------------------------------------------------------

/**
 * Structured-concurrency `Scope(r)` lifecycle for a long-lived WebSocket connection.
 */
export function createWsScope(parentSignal = null) {
  const ac = new AbortController();
  const finalizers = [];
  let closed = false;
  let aborted = false;

  const onParentAbort = () => {
    aborted = true;
    if (!ac.signal.aborted) ac.abort(parentSignal?.reason ?? new Error("ParentScopeAborted"));
    void close();
  };

  if (parentSignal) {
    if (parentSignal.aborted) onParentAbort();
    else parentSignal.addEventListener?.("abort", onParentAbort, { once: true });
  }

  async function close() {
    if (closed) return;
    closed = true;
    if (!ac.signal.aborted) ac.abort(new Error("ScopeClosed"));
    parentSignal?.removeEventListener?.("abort", onParentAbort);
    while (finalizers.length > 0) {
      const fn = finalizers.pop();
      try {
        await fn();
      } catch {
        // Always execute all remaining LIFO finalizers.
      }
    }
  }

  return {
    get signal() {
      return ac.signal;
    },
    get closed() {
      return closed;
    },
    get aborted() {
      return aborted || ac.signal.aborted;
    },
    onClose(fn) {
      if (typeof fn !== "function") return;
      if (closed) {
        try {
          fn();
        } catch {}
        return;
      }
      finalizers.push(fn);
    },
    abort(reason) {
      aborted = true;
      if (!ac.signal.aborted) ac.abort(reason ?? new Error("ScopeAborted"));
      return close();
    },
    close,
  };
}

function createBoundedOutboundChannel(capacity, policy, onFlushItem, canFlush = null) {
  const cap = Math.max(1, Math.trunc(capacity));
  const buf = new Array(cap);
  let head = 0;
  let size = 0;
  let closed = false;
  const waiters = [];
  const stats = {
    sent: 0,
    droppedOldest: 0,
    droppedNewest: 0,
    failedFull: 0,
    highWaterMark: 0,
  };

  const pushRaw = (item) => {
    buf[(head + size) % cap] = item;
    size++;
    if (size > stats.highWaterMark) stats.highWaterMark = size;
  };

  const shiftRaw = () => {
    const item = buf[head];
    buf[head] = undefined;
    head = (head + 1) % cap;
    size--;
    return item;
  };

  function wakeWaiter() {
    while (waiters.length > 0 && size < cap && !closed) {
      const w = waiters.shift();
      pushRaw(w.item);
      w.resolve({ ok: true, status: "Enqueued" });
    }
  }

  function drain(maxItems = 64) {
    let sentNow = 0;
    while (size > 0 && sentNow < maxItems && !closed) {
      if (canFlush && !canFlush()) break;
      const item = shiftRaw();
      const canContinue = onFlushItem(item);
      stats.sent++;
      sentNow++;
      wakeWaiter();
      if (canContinue === false) break;
    }
    return sentNow;
  }

  function tryEnqueue(item) {
    if (closed) return { ok: false, status: "ConnectionClosed" };
    if (size < cap) {
      pushRaw(item);
      return { ok: true, status: "Enqueued" };
    }
    if (policy === OVERFLOW_POLICY.DropOldest) {
      shiftRaw();
      pushRaw(item);
      stats.droppedOldest++;
      return { ok: true, status: "DroppedOldest" };
    }
    if (policy === OVERFLOW_POLICY.DropNewest) {
      stats.droppedNewest++;
      return { ok: false, status: "DroppedNewest" };
    }
    stats.failedFull++;
    return { ok: false, status: "FailedFull" };
  }

  function enqueue(item) {
    if (closed) return Promise.resolve({ ok: false, status: "ConnectionClosed" });
    if (size < cap || policy !== OVERFLOW_POLICY.Suspend) {
      return Promise.resolve(tryEnqueue(item));
    }
    return new Promise((resolve) => {
      waiters.push({ item, resolve });
    });
  }

  function close() {
    if (closed) return;
    closed = true;
    while (waiters.length > 0) {
      waiters.shift().resolve({ ok: false, status: "ConnectionClosed" });
    }
  }

  return {
    tryEnqueue,
    enqueue,
    drain,
    close,
    size: () => size,
    capacity: () => cap,
    stats: () => ({ ...stats, queued: size, capacity: cap, closed }),
  };
}

/**
 * Wraps a live WebSocket transport inside a structured `Scope(r)` with:
 * - Bounded outbound `Channel` + explicit `OverflowPolicy`
 * - `<InMsg>.schema` / `<OutMsg>.schema` validation + §5.3 `maxFrameBytes` & rate cap
 * - Heartbeat ping/pong liveness monitoring
 * - Clean RFC 6455 close codes & LIFO teardown
 */
export function createScopedWsConnection(transport, opts = {}) {
  const scope = opts.scope || createWsScope(opts.parentSignal ?? null);
  const inSchema = opts.inSchema ?? null;
  const outSchema = opts.outSchema ?? null;
  const maxFrameBytes = Math.max(1, Math.trunc(opts.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES));
  const maxOutboundQueue = Math.max(1, Math.trunc(opts.maxOutboundQueue ?? 128));
  const highWaterMarkBytes = Math.max(
    1,
    Math.trunc(opts.highWaterMarkBytes ?? transport.highWaterMarkBytes ?? DEFAULT_HIGH_WATER_MARK_BYTES),
  );
  const overflowPolicy = opts.overflowPolicy || OVERFLOW_POLICY.Fail;
  const maxFramesPerSec = Math.max(1, Math.trunc(opts.maxFramesPerSec ?? 200));
  const heartbeatIntervalMs = Math.max(0, Math.trunc(opts.heartbeatIntervalMs ?? 0));
  const maxMissedPongs = Math.max(1, Math.trunc(opts.maxMissedPongs ?? 2));
  const sendHeartbeatFn = typeof opts.sendHeartbeat === "function" ? opts.sendHeartbeat : null;
  const now = opts.now || Date.now;
  const autoFlush = opts.autoFlush !== false;

  let closed = false;
  let closeInfo = null;
  let missedPongs = 0;
  let tokens = maxFramesPerSec;
  let lastRefill = now();
  let hbTimer = null;
  let drainPollTimer = null;
  let transportPaused = false;
  const hasDrainEvent = typeof transport.onDrain === "function";
  const hasFrameLevelAccounting = typeof transport.onFrame === "function";

  const messageHandlers = [];
  const closeHandlers = [];
  const errorHandlers = [];

  function getBufferedAmount() {
    return typeof transport.bufferedAmount === "number" ? transport.bufferedAmount : 0;
  }

  function isTransportBackpressured() {
    if (transportPaused) return true;
    if (typeof transport.isBackpressured === "function" && transport.isBackpressured()) return true;
    if (typeof transport.bufferedAmount === "number" && transport.bufferedAmount >= highWaterMarkBytes) return true;
    return false;
  }

  const sendRaw = (text) => {
    if (closed) return false;
    let ok = true;
    if (typeof transport.sendText === "function") {
      const res = transport.sendText(text);
      if (res === false) {
        transportPaused = true;
        ok = false;
      }
    } else if (typeof transport.send === "function") {
      transport.send(text);
    }
    if (isTransportBackpressured()) ok = false;
    return ok;
  };

  const channel = createBoundedOutboundChannel(
    maxOutboundQueue,
    overflowPolicy,
    sendRaw,
    () => !isTransportBackpressured(),
  );

  function scheduleDrainPoll() {
    if (closed || !autoFlush || drainPollTimer || channel.size() === 0) return;
    // If the transport has an explicit onDrain event and is paused awaiting drain,
    // wait for onDrain instead of polling unless only bufferedAmount HWM is blocking.
    if (hasDrainEvent && transportPaused) return;
    drainPollTimer = setTimeout(() => {
      drainPollTimer = null;
      if (closed) return;
      if (
        !hasDrainEvent &&
        transportPaused &&
        (typeof transport.isBackpressured !== "function" || !transport.isBackpressured()) &&
        getBufferedAmount() < highWaterMarkBytes
      ) {
        transportPaused = false;
      }
      if (!isTransportBackpressured()) {
        flushWhileReady();
      } else if (channel.size() > 0) {
        scheduleDrainPoll();
      }
    }, 5);
    drainPollTimer.unref?.();
  }

  function flushWhileReady(maxItems = Math.max(64, maxOutboundQueue)) {
    if (closed || isTransportBackpressured()) {
      if (autoFlush && channel.size() > 0 && !closed) scheduleDrainPoll();
      return 0;
    }
    const sentNow = channel.drain(maxItems);
    if (autoFlush && channel.size() > 0 && !closed) {
      scheduleDrainPoll();
    }
    return sentNow;
  }

  function consumeIngressToken() {
    const t = now();
    const elapsedSec = Math.max(0, (t - lastRefill) / 1000);
    if (elapsedSec > 0) {
      tokens = Math.min(maxFramesPerSec, tokens + elapsedSec * maxFramesPerSec);
      lastRefill = t;
    }
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  }

  function close(code = WS_CLOSE_CODES.NORMAL, reason = "") {
    if (closed) return;
    closed = true;
    const safeCode = sanitizeCloseCode(code);
    const safeReason = String(reason ?? "").slice(0, 120);
    closeInfo = { code: safeCode, reason: safeReason };
    if (hbTimer) {
      clearInterval(hbTimer);
      hbTimer = null;
    }
    if (drainPollTimer) {
      clearTimeout(drainPollTimer);
      drainPollTimer = null;
    }
    channel.close();
    try {
      transport.close?.(safeCode, safeReason);
    } catch {
      // WHATWG WebSocket clients (Node undici / browsers) only permit close code 1000 or 3000..4999.
      try {
        transport.close?.(WS_CLOSE_CODES.NORMAL, safeReason);
      } catch {
        // ignore close errors on already-closed sockets
      }
    }
    for (const fn of closeHandlers) {
      try {
        fn(closeInfo);
      } catch {}
    }
    void scope.close();
  }

  scope.onClose(() => {
    if (!closed) close(WS_CLOSE_CODES.GOING_AWAY, "ScopeClosed");
  });

  function handleIncomingRaw(rawPayload) {
    if (closed) return;
    if (!hasFrameLevelAccounting && !consumeIngressToken()) {
      close(WS_CLOSE_CODES.POLICY_VIOLATION, "RateLimitExceeded");
      return;
    }
    const dec = decodeSchemaFrame(inSchema, rawPayload, { maxFrameBytes });
    if (!dec.ok) {
      for (const fn of errorHandlers) {
        try {
          fn(dec);
        } catch {}
      }
      close(dec.closeCode, dec.reason);
      return;
    }
    for (const fn of messageHandlers) {
      try {
        fn(dec.value, dec.bytes);
      } catch (err) {
        for (const ef of errorHandlers) {
          try {
            ef(err);
          } catch {}
        }
      }
    }
  }

  function handlePong() {
    missedPongs = 0;
  }

  // Bind to standard WebSocket or custom RFC 6455 transport
  if (typeof transport.onMessage === "function") {
    transport.onMessage(handleIncomingRaw);
    transport.onPong?.(handlePong);
    transport.onClose?.((code, reason) => close(code, reason));
    transport.onDrain?.(() => {
      transportPaused = false;
      if (autoFlush) flushWhileReady();
    });
    if (hasFrameLevelAccounting) {
      transport.onFrame(() => consumeIngressToken());
    }
  } else if (typeof transport.addEventListener === "function") {
    transport.addEventListener("message", (ev) => handleIncomingRaw(ev.data));
    transport.addEventListener("close", (ev) => close(ev.code || WS_CLOSE_CODES.NORMAL, ev.reason || ""));
    transport.addEventListener("error", (ev) => {
      for (const fn of errorHandlers) {
        try {
          fn(ev);
        } catch {}
      }
    });
  }

  const isWhatwgSocket =
    typeof transport.addEventListener === "function" &&
    typeof transport.onMessage !== "function" &&
    typeof transport.onPong !== "function";
  const supportsTransportPing = typeof transport.ping === "function" && !isWhatwgSocket;
  if (heartbeatIntervalMs > 0 && (supportsTransportPing || sendHeartbeatFn !== null)) {
    hbTimer = setInterval(() => {
      if (closed) return;
      if (missedPongs >= maxMissedPongs) {
        close(WS_CLOSE_CODES.HEARTBEAT_TIMEOUT, "HeartbeatTimeout");
        return;
      }
      let pingSent = false;
      try {
        if (supportsTransportPing) {
          pingSent = transport.ping() !== false;
        } else if (sendHeartbeatFn) {
          pingSent = sendHeartbeatFn() !== false;
        }
      } catch {
        pingSent = false;
      }
      if (pingSent) {
        missedPongs++;
      }
    }, heartbeatIntervalMs);
    hbTimer.unref?.();
  }

  return {
    mode: "ScopedLongLived",
    scope,
    principal: opts.principal ?? null,
    trySend(msg) {
      if (closed) return { ok: false, status: "ConnectionClosed" };
      if (autoFlush && channel.size() > 0 && !isTransportBackpressured()) {
        flushWhileReady();
      }
      const enc = encodeSchemaFrame(outSchema, msg, { maxFrameBytes });
      if (!enc.ok) return { ok: false, status: "SchemaEncodeFailed", reason: enc.reason };
      const res = channel.tryEnqueue(enc.text);
      if (autoFlush && res.ok) flushWhileReady();
      else if (autoFlush && channel.size() > 0) scheduleDrainPoll();
      return res;
    },
    async send(msg) {
      if (closed) return { ok: false, status: "ConnectionClosed" };
      if (autoFlush && channel.size() > 0 && !isTransportBackpressured()) {
        flushWhileReady();
      }
      const enc = encodeSchemaFrame(outSchema, msg, { maxFrameBytes });
      if (!enc.ok) return { ok: false, status: "SchemaEncodeFailed", reason: enc.reason };
      const pending = channel.enqueue(enc.text);
      if (autoFlush && channel.size() > 0) scheduleDrainPoll();
      const res = await pending;
      if (autoFlush && res.ok) flushWhileReady();
      return res;
    },
    flushOutbound(maxItems = 64) {
      return flushWhileReady(maxItems);
    },
    onMessage(fn) {
      if (typeof fn === "function") messageHandlers.push(fn);
    },
    onClose(fn) {
      if (typeof fn === "function") closeHandlers.push(fn);
    },
    onError(fn) {
      if (typeof fn === "function") errorHandlers.push(fn);
    },
    recordPong: handlePong,
    close,
    isClosed: () => closed,
    closeInfo: () => closeInfo,
    outboundStats: () => ({
      ...channel.stats(),
      backpressured: isTransportBackpressured(),
      bufferedAmount: getBufferedAmount(),
    }),
  };
}

// ---------------------------------------------------------------------------
// 3. Zero-Dep RFC 6455 HTTP/1.1 Upgrade Server (Works on BOTH Node & Bun!)
// ---------------------------------------------------------------------------

async function computeAcceptKey(secWebSocketKey) {
  const digest = await globalThis.crypto.subtle.digest("SHA-1", TE.encode(secWebSocketKey + WS_GUID));
  const bytes = new Uint8Array(digest);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function encodeServerFrame(opcode, payloadBytes) {
  const len = payloadBytes.byteLength;
  let headerLen = 2;
  if (len >= 126 && len < 65536) headerLen = 4;
  else if (len >= 65536) headerLen = 10;
  const out = new Uint8Array(headerLen + len);
  out[0] = 0x80 | (opcode & 0x0f);
  if (len < 126) {
    out[1] = len;
  } else if (len < 65536) {
    out[1] = 126;
    out[2] = (len >>> 8) & 0xff;
    out[3] = len & 0xff;
  } else {
    out[1] = 127;
    const big = BigInt(len);
    for (let i = 0; i < 8; i++) {
      out[2 + i] = Number((big >> BigInt((7 - i) * 8)) & 0xffn);
    }
  }
  out.set(payloadBytes, headerLen);
  return out;
}

function createRfc6455SocketTransport(socket, headBytes, maxFrameBytes, opts = {}) {
  const maxFragmentsPerMessage = Math.max(
    1,
    Math.trunc(opts.maxFragmentsPerMessage ?? DEFAULT_MAX_FRAGMENTS_PER_MESSAGE),
  );
  const highWaterMarkBytes = Math.max(
    1,
    Math.trunc(opts.highWaterMarkBytes ?? socket.writableHighWaterMark ?? DEFAULT_HIGH_WATER_MARK_BYTES),
  );
  let buf = headBytes && headBytes.length > 0 ? new Uint8Array(headBytes) : new Uint8Array(0);
  let closed = false;
  let writePaused = false;
  let msgCb = null;
  let pongCb = null;
  let closeCb = null;
  let drainCb = null;
  let frameCb = null;
  let fragOpcode = 0;
  let fragChunks = [];
  let fragLen = 0;
  let fragCount = 0;

  const isBackpressured = () =>
    writePaused || (typeof socket.writableLength === "number" && socket.writableLength >= highWaterMarkBytes);

  const writeFrame = (opcode, bytes) => {
    if (closed || socket.destroyed) return false;
    const ok = socket.write(encodeServerFrame(opcode, bytes));
    if (ok === false) writePaused = true;
    return ok !== false && !isBackpressured();
  };

  const sendClose = (code = 1000, reason = "") => {
    if (closed) return;
    closed = true;
    buf = new Uint8Array(0);
    fragOpcode = 0;
    fragChunks = [];
    fragLen = 0;
    fragCount = 0;
    const safeCode = sanitizeCloseCode(code);
    const rBytes = TE.encode(String(reason ?? "").slice(0, 120));
    const payload = new Uint8Array(2 + rBytes.byteLength);
    payload[0] = (safeCode >>> 8) & 0xff;
    payload[1] = safeCode & 0xff;
    payload.set(rBytes, 2);
    try {
      if (!socket.destroyed) {
        socket.write(encodeServerFrame(0x8, payload));
        socket.end();
      }
    } catch {}
    closeCb?.(safeCode, reason);
  };

  const concatBytes = (a, b) => {
    const out = new Uint8Array(a.byteLength + b.byteLength);
    out.set(a, 0);
    out.set(b, a.byteLength);
    return out;
  };

  const processBuffer = () => {
    while (!closed && buf.byteLength >= 2) {
      const b0 = buf[0];
      const b1 = buf[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (rsv !== 0) {
        sendClose(WS_CLOSE_CODES.PROTOCOL_ERROR, "UnsupportedRsvBits");
        return;
      }

      if (!masked) {
        sendClose(WS_CLOSE_CODES.PROTOCOL_ERROR, "ClientFramesMustBeMasked");
        return;
      }

      if (opcode >= 0x8 && (!fin || payloadLen > 125)) {
        sendClose(WS_CLOSE_CODES.PROTOCOL_ERROR, "InvalidControlFrame");
        return;
      }

      if (payloadLen === 126) {
        if (buf.byteLength < 4) return;
        payloadLen = (buf[2] << 8) | buf[3];
        offset = 4;
      } else if (payloadLen === 127) {
        if (buf.byteLength < 10) return;
        let big = 0n;
        for (let i = 0; i < 8; i++) big = (big << 8n) | BigInt(buf[2 + i]);
        if (big > BigInt(maxFrameBytes)) {
          sendClose(WS_CLOSE_CODES.MESSAGE_TOO_BIG, "FrameTooBig");
          return;
        }
        payloadLen = Number(big);
        offset = 10;
      }

      // Enforce §5.3 frame cap BEFORE buffering full payload!
      if (payloadLen > maxFrameBytes || fragLen + payloadLen > maxFrameBytes) {
        sendClose(WS_CLOSE_CODES.MESSAGE_TOO_BIG, "FrameTooBig");
        return;
      }

      const frameTotal = offset + 4 + payloadLen;
      if (buf.byteLength < frameTotal) return;

      const mask0 = buf[offset];
      const mask1 = buf[offset + 1];
      const mask2 = buf[offset + 2];
      const mask3 = buf[offset + 3];
      const mask = [mask0, mask1, mask2, mask3];
      const payload = new Uint8Array(payloadLen);
      const dataStart = offset + 4;
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = buf[dataStart + i] ^ mask[i & 3];
      }
      buf = buf.subarray(frameTotal);

      if (opcode === 0x8) {
        // Close frame
        const code = payload.byteLength >= 2 ? (payload[0] << 8) | payload[1] : 1000;
        const reason = payload.byteLength > 2 ? new TextDecoder().decode(payload.subarray(2)) : "";
        sendClose(code, reason);
        return;
      }

      // Account for EVERY incoming frame (data, 0-byte continuation, ping, pong) in rate limiter!
      if (frameCb && frameCb(opcode, payloadLen) === false) {
        sendClose(WS_CLOSE_CODES.POLICY_VIOLATION, "RateLimitExceeded");
        return;
      }

      if (opcode === 0x9) {
        // Ping -> automatic RFC 6455 Pong with identical payload
        writeFrame(0xa, payload);
        continue;
      }
      if (opcode === 0xa) {
        pongCb?.();
        continue;
      }
      if (opcode === 0x1 || opcode === 0x2) {
        if (fragOpcode !== 0) {
          sendClose(WS_CLOSE_CODES.PROTOCOL_ERROR, "UnexpectedDataFrameDuringFragmentation");
          return;
        }
        if (fin) {
          msgCb?.(payload);
        } else {
          if (maxFragmentsPerMessage <= 1) {
            sendClose(WS_CLOSE_CODES.MESSAGE_TOO_BIG, "TooManyFragments");
            return;
          }
          fragOpcode = opcode;
          fragChunks = payload.byteLength > 0 ? [payload] : [];
          fragLen = payload.byteLength;
          fragCount = 1;
        }
      } else if (opcode === 0x0 && fragOpcode !== 0) {
        fragCount++;
        if (fragCount > maxFragmentsPerMessage) {
          sendClose(WS_CLOSE_CODES.MESSAGE_TOO_BIG, "TooManyFragments");
          return;
        }
        if (payload.byteLength > 0) {
          fragChunks.push(payload);
          fragLen += payload.byteLength;
        }
        if (fin) {
          const full = new Uint8Array(fragLen);
          let p = 0;
          for (const c of fragChunks) {
            full.set(c, p);
            p += c.byteLength;
          }
          fragOpcode = 0;
          fragChunks = [];
          fragLen = 0;
          fragCount = 0;
          msgCb?.(full);
        }
      } else {
        sendClose(WS_CLOSE_CODES.PROTOCOL_ERROR, "UnsupportedOpcode");
        return;
      }
    }
  };

  socket.on("data", (chunk) => {
    if (closed) return;
    const u8 = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    buf = buf.byteLength === 0 ? u8 : concatBytes(buf, u8);
    processBuffer();
  });
  socket.on("drain", () => {
    writePaused = false;
    drainCb?.();
  });
  socket.on("close", () => {
    if (!closed) {
      closed = true;
      buf = new Uint8Array(0);
      fragChunks = [];
      closeCb?.(WS_CLOSE_CODES.NORMAL, "SocketClosed");
    }
  });
  socket.on("error", () => {
    if (!closed) {
      closed = true;
      buf = new Uint8Array(0);
      fragChunks = [];
      closeCb?.(WS_CLOSE_CODES.INTERNAL_ERROR, "SocketError");
    }
  });

  if (buf.byteLength > 0) queueMicrotask(processBuffer);

  return {
    highWaterMarkBytes,
    get bufferedAmount() {
      return typeof socket.writableLength === "number" ? socket.writableLength : 0;
    },
    isBackpressured,
    sendText(text) {
      return writeFrame(0x1, TE.encode(String(text)));
    },
    ping(payload = new Uint8Array(0)) {
      if (closed || socket.destroyed) return false;
      writeFrame(0x9, payload);
      return true;
    },
    close: sendClose,
    onMessage(cb) {
      msgCb = cb;
    },
    onPong(cb) {
      pongCb = cb;
    },
    onClose(cb) {
      closeCb = cb;
    },
    onDrain(cb) {
      drainCb = cb;
    },
    onFrame(cb) {
      frameCb = cb;
    },
  };
}

/**
 * Starts a zero-dep RFC 6455 `Scope(r)` WebSocket server over `node:http`
 * (works on BOTH Node and Bun!) with mandatory auth-before-upgrade & Origin guards.
 */
export async function startScopedWsServer(opts = {}) {
  const { createServer } = await import("node:http");
  const maxConnections = Math.max(1, Math.trunc(opts.maxConnections ?? 1024));
  const maxFrameBytes = Math.max(1, Math.trunc(opts.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES));
  const allowedOrigins = Array.isArray(opts.allowedOrigins) ? new Set(opts.allowedOrigins) : null;
  const authorizeUpgrade = typeof opts.authorizeUpgrade === "function" ? opts.authorizeUpgrade : null;
  const active = new Set();

  const rejectHttp = (socket, status, text) => {
    const body = `${text}\n`;
    socket.write(
      `HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${TE.encode(body).byteLength}\r\n\r\n${body}`,
    );
    socket.destroy();
  };

  const server = createServer((_req, res) => {
    res.writeHead(426, { "content-type": "text/plain; charset=utf-8", upgrade: "websocket" });
    res.end("Upgrade Required\n");
  });

  server.on("upgrade", async (req, socket, head) => {
    try {
      const key = req.headers["sec-websocket-key"];
      if (!key || String(req.headers.upgrade || "").toLowerCase() !== "websocket") {
        rejectHttp(socket, 400, "Bad Request");
        return;
      }

      // 1. Auth BEFORE upgrade (never accept socket before auth succeeds!)
      let principal = null;
      if (authorizeUpgrade) {
        const authRes = await authorizeUpgrade(req);
        if (!authRes || !authRes.ok) {
          rejectHttp(socket, authRes?.status || 401, authRes?.reason || "Unauthorized");
          return;
        }
        principal = authRes.principal ?? null;
      }

      // 2. Origin allowlist check BEFORE upgrade
      if (allowedOrigins && allowedOrigins.size > 0) {
        const origin = String(req.headers.origin ?? "");
        if (!origin || !allowedOrigins.has(origin)) {
          rejectHttp(socket, 403, "Forbidden");
          return;
        }
      }

      // 3. Connection capacity check BEFORE upgrade
      if (active.size >= maxConnections) {
        rejectHttp(socket, 503, "Service Unavailable");
        return;
      }

      const accept = await computeAcceptKey(String(key).trim());
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\n" +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );

      const transport = createRfc6455SocketTransport(socket, head, maxFrameBytes, {
        maxFragmentsPerMessage: opts.maxFragmentsPerMessage,
        highWaterMarkBytes: opts.highWaterMarkBytes,
      });
      const conn = createScopedWsConnection(transport, {
        ...opts,
        maxFrameBytes,
        principal,
      });
      active.add(conn);
      conn.onClose(() => active.delete(conn));
      opts.onConnection?.(conn, req);
    } catch {
      if (!socket.destroyed) rejectHttp(socket, 500, "Internal Server Error");
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, opts.host ?? "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  return {
    port,
    url: `ws://${opts.host ?? "127.0.0.1"}:${port}`,
    activeCount: () => active.size,
    async close() {
      for (const c of [...active]) c.close(WS_CLOSE_CODES.GOING_AWAY, "ServerShutdown");
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * Connects a typed, schema-validated `Scope(r)` WebSocket client using global `WebSocket`.
 */
export function connectScopedWs(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const ws = opts.protocols ? new WebSocket(url, opts.protocols) : new WebSocket(url);
    const onErr = (ev) => {
      cleanup();
      reject(new Error(`WebSocket connect failed: ${ev?.message ?? "error"}`));
    };
    const onOpen = () => {
      cleanup();
      resolve(createScopedWsConnection(ws, opts));
    };
    const cleanup = () => {
      ws.removeEventListener("error", onErr);
      ws.removeEventListener("open", onOpen);
    };
    ws.addEventListener("error", onErr);
    ws.addEventListener("open", onOpen);
  });
}

// ---------------------------------------------------------------------------
// 4. Model B — Stateless Durable Object Hibernatable WebSockets
// ---------------------------------------------------------------------------

/**
 * Explicit serializable attachment codec for Cloudflare Durable Objects WebSocket
 * Hibernation API (`ws.serializeAttachment` / `ws.deserializeAttachment`).
 * Enforces `<Attachment>.schema` AND Cloudflare DO's 2,048-byte serialized cap.
 */
export function createAttachmentCodec(attachmentSchema = null, opts = {}) {
  const maxBytes = Math.min(DO_MAX_ATTACHMENT_BYTES, Math.max(1, Math.trunc(opts.maxAttachmentBytes ?? DO_MAX_ATTACHMENT_BYTES)));

  return {
    maxBytes,
    encode(value) {
      const enc = encodeSchemaFrame(attachmentSchema, value, { maxFrameBytes: maxBytes });
      if (!enc.ok) return enc;
      return { ok: true, serialized: JSON.parse(enc.text), bytes: enc.bytes };
    },
    decode(raw) {
      if (raw === null || raw === undefined) {
        return { ok: false, reason: "MissingHibernatableAttachment" };
      }
      if (attachmentSchema && typeof attachmentSchema._decode === "function") {
        const res = attachmentSchema._decode(raw);
        if (res && res.ok) return { ok: true, value: res.value };
        return { ok: false, reason: "AttachmentSchemaDecodeFailed", errors: res?.errors ?? [] };
      }
      return { ok: true, value: raw };
    },
  };
}

/**
 * Stateless Durable Object Hibernatable WebSocket handler.
 * NEVER retains JS heap memory across messages; every `webSocketMessage` /
 * `webSocketClose` / `webSocketError` invocation freshly decodes `attachment`
 * from `ws.deserializeAttachment()` via `attachmentCodec` and persists updates
 * explicitly through `ws.serializeAttachment()`.
 */
export function createHibernatableWsHandler(opts = {}) {
  const inSchema = opts.inSchema ?? null;
  const outSchema = opts.outSchema ?? null;
  const attachmentCodec =
    opts.attachmentCodec || createAttachmentCodec(opts.attachmentSchema ?? null, opts);
  const maxFrameBytes = Math.max(1, Math.trunc(opts.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES));

  function makeSocketApi(ws) {
    return {
      send(outMsg) {
        const enc = encodeSchemaFrame(outSchema, outMsg, { maxFrameBytes });
        if (!enc.ok) return enc;
        ws.send(enc.text);
        return { ok: true, bytes: enc.bytes };
      },
      setAttachment(nextState) {
        const enc = attachmentCodec.encode(nextState);
        if (!enc.ok) return enc;
        ws.serializeAttachment(enc.serialized);
        return { ok: true, bytes: enc.bytes };
      },
      close(code = WS_CLOSE_CODES.NORMAL, reason = "") {
        ws.close(sanitizeCloseCode(code), String(reason ?? "").slice(0, 120));
      },
    };
  }

  return {
    mode: "DoHibernatable",
    preservesInMemoryScope: false,
    accept(ctx, ws, initialAttachment, tags = []) {
      const enc = attachmentCodec.encode(initialAttachment);
      if (!enc.ok) {
        return { ok: false, reason: enc.reason };
      }
      if (typeof ctx.acceptWebSocket === "function") {
        ctx.acceptWebSocket(ws, Array.isArray(tags) ? tags : []);
      }
      ws.serializeAttachment(enc.serialized);
      if (opts.autoPingPong !== false && typeof ctx.setWebSocketAutoResponse === "function") {
        ctx.setWebSocketAutoResponse({ request: "ping", response: "pong" });
      }
      return { ok: true, attachmentBytes: enc.bytes };
    },
    async webSocketMessage(ws, rawMessage) {
      const attDec = attachmentCodec.decode(ws.deserializeAttachment?.());
      if (!attDec.ok) {
        ws.close(WS_CLOSE_CODES.INTERNAL_ERROR, attDec.reason);
        return { ok: false, reason: attDec.reason };
      }
      const frameDec = decodeSchemaFrame(inSchema, rawMessage, { maxFrameBytes });
      if (!frameDec.ok) {
        ws.close(frameDec.closeCode, frameDec.reason);
        return { ok: false, closeCode: frameDec.closeCode, reason: frameDec.reason };
      }
      const api = makeSocketApi(ws);
      const next = await opts.onMessage?.({
        ws,
        message: frameDec.value,
        attachment: attDec.value,
        ...api,
      });
      if (next !== undefined) {
        const saved = api.setAttachment(next);
        if (!saved.ok) {
          ws.close(WS_CLOSE_CODES.INTERNAL_ERROR, saved.reason);
          return saved;
        }
      }
      return { ok: true };
    },
    async webSocketClose(ws, code, reason, wasClean = true) {
      const attDec = attachmentCodec.decode(ws.deserializeAttachment?.());
      await opts.onClose?.({
        ws,
        code: sanitizeCloseCode(code),
        reason: String(reason ?? ""),
        wasClean: Boolean(wasClean),
        attachment: attDec.ok ? attDec.value : null,
      });
    },
    async webSocketError(ws, error) {
      const attDec = attachmentCodec.decode(ws.deserializeAttachment?.());
      await opts.onError?.({
        ws,
        error,
        attachment: attDec.ok ? attDec.value : null,
      });
    },
  };
}

/**
 * Realistic Cloudflare Durable Object Hibernation simulator for testing:
 * `simulateHibernation()` destroys the live JS socket objects and recreates fresh
 * stubs carrying ONLY the JSON-serialized attachment bytes (proving zero reliance
 * on JS memory surviving hibernation!).
 */
export function createMockHibernatingDoRuntime() {
  let sockets = [];
  let autoResponse = null;

  const mkSocket = (id, tags = [], serializedJson = null, sentLog = [], closedInfo = null) => {
    let attachmentJson = serializedJson;
    let closed = closedInfo;
    const sock = {
      _id: id,
      _tags: [...tags],
      _sent: sentLog,
      get _closed() {
        return closed;
      },
      serializeAttachment(obj) {
        const s = JSON.stringify(obj);
        if (TE.encode(s).byteLength > DO_MAX_ATTACHMENT_BYTES) {
          throw new RangeError("Durable Object attachment exceeds 2048 bytes");
        }
        attachmentJson = s;
      },
      deserializeAttachment() {
        return attachmentJson === null ? null : JSON.parse(attachmentJson);
      },
      send(data) {
        if (closed) throw new Error("WebSocket is closed");
        sentLog.push(data);
      },
      close(code = 1000, reason = "") {
        if (!closed) closed = { code: sanitizeCloseCode(code), reason: String(reason ?? "") };
      },
      _snapshotForHibernation() {
        return { id, tags: [...tags], attachmentJson, sentLog, closed };
      },
    };
    return sock;
  };

  let nextId = 1;
  const ctx = {
    acceptWebSocket(ws, tags = []) {
      ws._tags = [...tags];
      if (!sockets.includes(ws)) sockets.push(ws);
    },
    getWebSockets(tag) {
      const live = sockets.filter((s) => !s._closed);
      return tag ? live.filter((s) => s._tags.includes(tag)) : live;
    },
    setWebSocketAutoResponse(pair) {
      autoResponse = pair;
    },
  };

  return {
    ctx,
    createSocket() {
      return mkSocket(nextId++);
    },
    getAutoResponse: () => autoResponse,
    /**
     * Simulates true DO hibernation: replaces every socket object with a brand-new
     * JS instance retaining ONLY its serialized attachment bytes!
     */
    simulateHibernation() {
      const snaps = sockets.map((s) => s._snapshotForHibernation());
      sockets = snaps.map((sn) => mkSocket(sn.id, sn.tags, sn.attachmentJson, sn.sentLog, sn.closed));
      return sockets;
    },
  };
}
