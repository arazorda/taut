// taut-ws — Zero-dependency typed, schema-validated WebSockets:
//   Model A: Long-lived `Scope(r)` WebSockets (Bun / Node / Browser) with auth-before-upgrade,
//            bounded outbound Channel + OverflowPolicy, schema framing, heartbeat, RFC 6455 close codes.
//   Model B: Stateless Durable Object Hibernatable WebSockets (`<= 2048 B` attachment codec).

export const WS_CLOSE_CODES = Object.freeze({
  NORMAL: 1000, GOING_AWAY: 1001, PROTOCOL_ERROR: 1002, UNSUPPORTED_DATA: 1003,
  INVALID_PAYLOAD: 1007, POLICY_VIOLATION: 1008, MESSAGE_TOO_BIG: 1009, INTERNAL_ERROR: 1011,
  HEARTBEAT_TIMEOUT: 4000, SLOW_CONSUMER: 4001, UNAUTHORIZED: 4003,
});

export const OVERFLOW_POLICY = Object.freeze({ Suspend: "Suspend", DropOldest: "DropOldest", DropNewest: "DropNewest", Fail: "Fail" });

export const DEFAULT_MAX_FRAME_BYTES = 65536;
export const DEFAULT_MAX_FRAGMENTS_PER_MESSAGE = 64;
export const DEFAULT_HIGH_WATER_MARK_BYTES = 16384;
export const DO_MAX_ATTACHMENT_BYTES = 2048;

const TE = new TextEncoder();
const TD_FATAL = new TextDecoder("utf-8", { fatal: true });
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export function isSendableCloseCode(code) {
  const c = Math.trunc(Number(code));
  return (c >= 1000 && c <= 1003) || (c >= 1007 && c <= 1011) || (c >= 3000 && c <= 4999);
}

export const sanitizeCloseCode = (code) => {
  const c = Math.trunc(Number(code));
  return isSendableCloseCode(c) ? c : WS_CLOSE_CODES.NORMAL;
};

function parseSafeJson(text, maxDepth = 32) {
  const val = JSON.parse(text);
  const check = (v, d) => {
    if (d > maxDepth) throw new RangeError("MaxJsonDepthExceeded");
    if (v === null || typeof v !== "object") return;
    if (Array.isArray(v)) { for (const x of v) check(x, d + 1); return; }
    if (Object.hasOwn(v, "__proto__")) throw new TypeError("PrototypePollution");
    for (const k of Object.keys(v)) check(v[k], d + 1);
  };
  check(val, 0);
  return val;
}

function utf8ByteLength(payload) {
  if (typeof payload === "string") return TE.encode(payload).byteLength;
  if (payload instanceof Uint8Array || payload instanceof ArrayBuffer || ArrayBuffer.isView(payload)) return payload.byteLength;
  return TE.encode(String(payload ?? "")).byteLength;
}

export function decodeSchemaFrame(schema, rawPayload, opts = {}) {
  const maxFrameBytes = Math.max(1, Math.trunc(opts.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES));
  const bytes = utf8ByteLength(rawPayload);
  if (bytes > maxFrameBytes) return { ok: false, closeCode: WS_CLOSE_CODES.MESSAGE_TOO_BIG, reason: `Frame exceeds maxFrameBytes (${bytes} > ${maxFrameBytes})` };

  let text;
  if (typeof rawPayload === "string") text = rawPayload;
  else if (rawPayload instanceof Uint8Array || ArrayBuffer.isView(rawPayload) || rawPayload instanceof ArrayBuffer) {
    try {
      const u8 = rawPayload instanceof Uint8Array ? rawPayload : new Uint8Array(rawPayload.buffer ?? rawPayload, rawPayload.byteOffset ?? 0, rawPayload.byteLength);
      text = TD_FATAL.decode(u8);
    } catch { return { ok: false, closeCode: WS_CLOSE_CODES.INVALID_PAYLOAD, reason: "InvalidUtf8" }; }
  } else return { ok: false, closeCode: WS_CLOSE_CODES.UNSUPPORTED_DATA, reason: "UnsupportedFrameType" };

  let parsed;
  try { parsed = parseSafeJson(text, opts.maxJsonDepth ?? 32); }
  catch (err) { return { ok: false, closeCode: WS_CLOSE_CODES.INVALID_PAYLOAD, reason: err?.message ?? "InvalidJson" }; }

  const decFn = typeof schema?._decode === "function" ? (v) => schema._decode(v) : typeof schema?.decode === "function" ? (v) => schema.decode(v) : null;
  if (!decFn) return { ok: true, value: parsed, bytes };
  const res = decFn(parsed);
  return res?.ok ? { ok: true, value: res.value, bytes } : { ok: false, closeCode: WS_CLOSE_CODES.INVALID_PAYLOAD, reason: "SchemaDecodeFailed", errors: res?.errors ?? [] };
}

export function encodeSchemaFrame(schema, value, opts = {}) {
  const maxFrameBytes = Math.max(1, Math.trunc(opts.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES));
  let wire = value;
  const encFn = typeof schema?._encode === "function" ? (v) => schema._encode(v) : typeof schema?.encode === "function" ? (v) => schema.encode(v) : null;
  if (encFn) {
    const res = encFn(value);
    if (!res?.ok) return { ok: false, reason: "SchemaEncodeFailed", errors: res?.errors ?? [res?.error] };
    wire = res.value;
  }
  const text = JSON.stringify(wire);
  const bytes = TE.encode(text).byteLength;
  return bytes > maxFrameBytes ? { ok: false, reason: `OutboundFrameTooBig (${bytes} > ${maxFrameBytes})` } : { ok: true, text, bytes };
}

// ---------------------------------------------------------------------------
// 2. Model A — Long-Lived `Scope(r)` WebSockets
// ---------------------------------------------------------------------------

export function createWsScope(parentSignal = null) {
  const ac = new AbortController();
  const finalizers = [];
  let closed = false, aborted = false;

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
    while (finalizers.length > 0) { try { await finalizers.pop()(); } catch {} }
  }

  return {
    get signal() { return ac.signal; },
    get closed() { return closed; },
    get aborted() { return aborted || ac.signal.aborted; },
    onClose(fn) {
      if (typeof fn !== "function") return;
      if (closed) { try { fn(); } catch {} } else finalizers.push(fn);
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
  let head = 0, size = 0, closed = false;
  const waiters = [];
  const stats = { sent: 0, droppedOldest: 0, droppedNewest: 0, failedFull: 0, highWaterMark: 0 };

  const pushRaw = (item) => { buf[(head + size++) % cap] = item; if (size > stats.highWaterMark) stats.highWaterMark = size; };
  const shiftRaw = () => { const item = buf[head]; buf[head] = undefined; head = (head + 1) % cap; size--; return item; };

  function drain(maxItems = 64) {
    let sentNow = 0;
    while (size > 0 && sentNow < maxItems && !closed && (!canFlush || canFlush())) {
      const canContinue = onFlushItem(shiftRaw());
      stats.sent++;
      sentNow++;
      while (waiters.length > 0 && size < cap && !closed) {
        const w = waiters.shift();
        pushRaw(w.item);
        w.resolve({ ok: true, status: "Enqueued" });
      }
      if (canContinue === false) break;
    }
    return sentNow;
  }

  function tryEnqueue(item) {
    if (closed) return { ok: false, status: "ConnectionClosed" };
    if (size < cap) { pushRaw(item); return { ok: true, status: "Enqueued" }; }
    if (policy === OVERFLOW_POLICY.DropOldest) { shiftRaw(); pushRaw(item); stats.droppedOldest++; return { ok: true, status: "DroppedOldest" }; }
    if (policy === OVERFLOW_POLICY.DropNewest) { stats.droppedNewest++; return { ok: false, status: "DroppedNewest" }; }
    stats.failedFull++;
    return { ok: false, status: "FailedFull" };
  }

  return {
    tryEnqueue,
    enqueue: (item) => (closed || size < cap || policy !== OVERFLOW_POLICY.Suspend)
      ? Promise.resolve(tryEnqueue(item))
      : new Promise((resolve) => waiters.push({ item, resolve })),
    drain,
    close() {
      if (closed) return;
      closed = true;
      while (waiters.length > 0) waiters.shift().resolve({ ok: false, status: "ConnectionClosed" });
    },
    size: () => size,
    capacity: () => cap,
    stats: () => ({ ...stats, queued: size, capacity: cap, closed }),
  };
}

export function createScopedWsConnection(transport, opts = {}) {
  const scope = opts.scope || createWsScope(opts.parentSignal ?? null);
  const { inSchema = null, outSchema = null } = opts;
  const maxFrameBytes = Math.max(1, Math.trunc(opts.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES));
  const maxOutboundQueue = Math.max(1, Math.trunc(opts.maxOutboundQueue ?? 128));
  const highWaterMarkBytes = Math.max(1, Math.trunc(opts.highWaterMarkBytes ?? transport.highWaterMarkBytes ?? DEFAULT_HIGH_WATER_MARK_BYTES));
  const overflowPolicy = opts.overflowPolicy || OVERFLOW_POLICY.Fail;
  const maxFramesPerSec = Math.max(1, Math.trunc(opts.maxFramesPerSec ?? 200));
  const heartbeatIntervalMs = Math.max(0, Math.trunc(opts.heartbeatIntervalMs ?? 0));
  const maxMissedPongs = Math.max(1, Math.trunc(opts.maxMissedPongs ?? 2));
  const sendHeartbeatFn = typeof opts.sendHeartbeat === "function" ? opts.sendHeartbeat : null;
  const now = opts.now || Date.now;
  const autoFlush = opts.autoFlush !== false;

  let closed = false, closeInfo = null, missedPongs = 0, tokens = maxFramesPerSec, lastRefill = now();
  let hbTimer = null, drainPollTimer = null, transportPaused = false;
  const hasDrainEvent = typeof transport.onDrain === "function";
  const hasFrameLevelAccounting = typeof transport.onFrame === "function";
  const messageHandlers = [], closeHandlers = [], errorHandlers = [];

  const getBufferedAmount = () => (typeof transport.bufferedAmount === "number" ? transport.bufferedAmount : 0);
  const isTransportBackpressured = () => transportPaused || Boolean(transport.isBackpressured?.()) || getBufferedAmount() >= highWaterMarkBytes;

  const channel = createBoundedOutboundChannel(
    maxOutboundQueue, overflowPolicy,
    (text) => {
      if (closed) return false;
      let ok = true;
      if (typeof transport.sendText === "function") {
        if (transport.sendText(text) === false) { transportPaused = true; ok = false; }
      } else transport.send?.(text);
      return ok && !isTransportBackpressured();
    },
    () => !isTransportBackpressured(),
  );

  function scheduleDrainPoll() {
    if (closed || !autoFlush || drainPollTimer || channel.size() === 0 || (hasDrainEvent && transportPaused)) return;
    drainPollTimer = setTimeout(() => {
      drainPollTimer = null;
      if (closed) return;
      if (!hasDrainEvent && transportPaused && !transport.isBackpressured?.() && getBufferedAmount() < highWaterMarkBytes) transportPaused = false;
      if (!isTransportBackpressured()) flushWhileReady();
      else if (channel.size() > 0) scheduleDrainPoll();
    }, 5);
    drainPollTimer.unref?.();
  }

  function flushWhileReady(maxItems = Math.max(64, maxOutboundQueue)) {
    if (closed || isTransportBackpressured()) {
      if (autoFlush && channel.size() > 0 && !closed) scheduleDrainPoll();
      return 0;
    }
    const sent = channel.drain(maxItems);
    if (autoFlush && channel.size() > 0 && !closed) scheduleDrainPoll();
    return sent;
  }

  function consumeIngressToken() {
    const t = now();
    const elapsedSec = Math.max(0, (t - lastRefill) / 1000);
    if (elapsedSec > 0) { tokens = Math.min(maxFramesPerSec, tokens + elapsedSec * maxFramesPerSec); lastRefill = t; }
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
    if (hbTimer) { clearInterval(hbTimer); hbTimer = null; }
    if (drainPollTimer) { clearTimeout(drainPollTimer); drainPollTimer = null; }
    channel.close();
    try { transport.close?.(safeCode, safeReason); }
    catch { try { transport.close?.(WS_CLOSE_CODES.NORMAL, safeReason); } catch {} }
    for (const fn of closeHandlers) { try { fn(closeInfo); } catch {} }
    void scope.close();
  }

  scope.onClose(() => { if (!closed) close(WS_CLOSE_CODES.GOING_AWAY, "ScopeClosed"); });

  function handleIncomingRaw(rawPayload) {
    if (closed) return;
    if (!hasFrameLevelAccounting && !consumeIngressToken()) { close(WS_CLOSE_CODES.POLICY_VIOLATION, "RateLimitExceeded"); return; }
    const dec = decodeSchemaFrame(inSchema, rawPayload, { maxFrameBytes });
    if (!dec.ok) {
      for (const fn of errorHandlers) { try { fn(dec); } catch {} }
      close(dec.closeCode, dec.reason);
      return;
    }
    for (const fn of messageHandlers) {
      try { fn(dec.value, dec.bytes); }
      catch (err) { for (const ef of errorHandlers) { try { ef(err); } catch {} } }
    }
  }

  const handlePong = () => { missedPongs = 0; };

  if (typeof transport.onMessage === "function") {
    transport.onMessage(handleIncomingRaw);
    transport.onPong?.(handlePong);
    transport.onClose?.((code, reason) => close(code, reason));
    transport.onDrain?.(() => { transportPaused = false; if (autoFlush) flushWhileReady(); });
    if (hasFrameLevelAccounting) transport.onFrame(() => consumeIngressToken());
  } else if (typeof transport.addEventListener === "function") {
    transport.addEventListener("message", (ev) => handleIncomingRaw(ev.data));
    transport.addEventListener("close", (ev) => close(ev.code || WS_CLOSE_CODES.NORMAL, ev.reason || ""));
    transport.addEventListener("error", (ev) => { for (const fn of errorHandlers) { try { fn(ev); } catch {} } });
  }

  const supportsTransportPing = typeof transport.ping === "function" && !(typeof transport.addEventListener === "function" && typeof transport.onMessage !== "function" && typeof transport.onPong !== "function");
  if (heartbeatIntervalMs > 0 && (supportsTransportPing || sendHeartbeatFn)) {
    hbTimer = setInterval(() => {
      if (closed) return;
      if (missedPongs >= maxMissedPongs) { close(WS_CLOSE_CODES.HEARTBEAT_TIMEOUT, "HeartbeatTimeout"); return; }
      let pingSent = false;
      try { pingSent = (supportsTransportPing ? transport.ping() : sendHeartbeatFn()) !== false; } catch {}
      if (pingSent) missedPongs++;
    }, heartbeatIntervalMs);
    hbTimer.unref?.();
  }

  return {
    mode: "ScopedLongLived",
    scope,
    principal: opts.principal ?? null,
    trySend(msg) {
      if (closed) return { ok: false, status: "ConnectionClosed" };
      if (autoFlush && channel.size() > 0 && !isTransportBackpressured()) flushWhileReady();
      const enc = encodeSchemaFrame(outSchema, msg, { maxFrameBytes });
      if (!enc.ok) return { ok: false, status: "SchemaEncodeFailed", reason: enc.reason };
      const res = channel.tryEnqueue(enc.text);
      if (autoFlush && res.ok) flushWhileReady();
      else if (autoFlush && channel.size() > 0) scheduleDrainPoll();
      return res;
    },
    async send(msg) {
      if (closed) return { ok: false, status: "ConnectionClosed" };
      if (autoFlush && channel.size() > 0 && !isTransportBackpressured()) flushWhileReady();
      const enc = encodeSchemaFrame(outSchema, msg, { maxFrameBytes });
      if (!enc.ok) return { ok: false, status: "SchemaEncodeFailed", reason: enc.reason };
      const pending = channel.enqueue(enc.text);
      if (autoFlush && channel.size() > 0) scheduleDrainPoll();
      const res = await pending;
      if (autoFlush && res.ok) flushWhileReady();
      return res;
    },
    flushOutbound: (maxItems = 64) => flushWhileReady(maxItems),
    onMessage: (fn) => { if (typeof fn === "function") messageHandlers.push(fn); },
    onClose: (fn) => { if (typeof fn === "function") closeHandlers.push(fn); },
    onError: (fn) => { if (typeof fn === "function") errorHandlers.push(fn); },
    recordPong: handlePong,
    close,
    isClosed: () => closed,
    closeInfo: () => closeInfo,
    outboundStats: () => ({ ...channel.stats(), backpressured: isTransportBackpressured(), bufferedAmount: getBufferedAmount() }),
  };
}

// ---------------------------------------------------------------------------
// 3. Zero-Dep RFC 6455 HTTP/1.1 Upgrade Server (Node & Bun)
// ---------------------------------------------------------------------------

async function computeAcceptKey(secWebSocketKey) {
  const bytes = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-1", TE.encode(secWebSocketKey + WS_GUID)));
  return btoa(String.fromCharCode(...bytes));
}

function encodeServerFrame(opcode, payloadBytes) {
  const len = payloadBytes.byteLength;
  const headerLen = len < 126 ? 2 : len < 65536 ? 4 : 10;
  const out = new Uint8Array(headerLen + len);
  out[0] = 0x80 | (opcode & 0x0f);
  if (len < 126) out[1] = len;
  else if (len < 65536) { out[1] = 126; out[2] = (len >>> 8) & 0xff; out[3] = len & 0xff; }
  else {
    out[1] = 127;
    const big = BigInt(len);
    for (let i = 0; i < 8; i++) out[2 + i] = Number((big >> BigInt((7 - i) * 8)) & 0xffn);
  }
  out.set(payloadBytes, headerLen);
  return out;
}

function createRfc6455SocketTransport(socket, headBytes, maxFrameBytes, opts = {}) {
  const maxFragmentsPerMessage = Math.max(1, Math.trunc(opts.maxFragmentsPerMessage ?? DEFAULT_MAX_FRAGMENTS_PER_MESSAGE));
  const highWaterMarkBytes = Math.max(1, Math.trunc(opts.highWaterMarkBytes ?? socket.writableHighWaterMark ?? DEFAULT_HIGH_WATER_MARK_BYTES));
  let buf = headBytes?.length ? new Uint8Array(headBytes) : new Uint8Array(0);
  let closed = false, writePaused = false;
  let msgCb = null, pongCb = null, closeCb = null, drainCb = null, frameCb = null;
  let fragOpcode = 0, fragChunks = [], fragLen = 0, fragCount = 0;

  const isBackpressured = () => writePaused || (typeof socket.writableLength === "number" && socket.writableLength >= highWaterMarkBytes);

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
    fragOpcode = fragLen = fragCount = 0;
    fragChunks = [];
    const safeCode = sanitizeCloseCode(code);
    const rBytes = TE.encode(String(reason ?? "").slice(0, 120));
    const payload = new Uint8Array(2 + rBytes.byteLength);
    payload[0] = (safeCode >>> 8) & 0xff;
    payload[1] = safeCode & 0xff;
    payload.set(rBytes, 2);
    try { if (!socket.destroyed) { socket.write(encodeServerFrame(0x8, payload)); socket.end(); } } catch {}
    closeCb?.(safeCode, reason);
  };

  const processBuffer = () => {
    while (!closed && buf.byteLength >= 2) {
      const b0 = buf[0], b1 = buf[1];
      const fin = (b0 & 0x80) !== 0, opcode = b0 & 0x0f;
      let payloadLen = b1 & 0x7f, offset = 2;

      if ((b0 & 0x70) !== 0) return sendClose(WS_CLOSE_CODES.PROTOCOL_ERROR, "UnsupportedRsvBits");
      if ((b1 & 0x80) === 0) return sendClose(WS_CLOSE_CODES.PROTOCOL_ERROR, "ClientFramesMustBeMasked");
      if (opcode >= 0x8 && (!fin || payloadLen > 125)) return sendClose(WS_CLOSE_CODES.PROTOCOL_ERROR, "InvalidControlFrame");

      if (payloadLen === 126) {
        if (buf.byteLength < 4) return;
        payloadLen = (buf[2] << 8) | buf[3];
        offset = 4;
      } else if (payloadLen === 127) {
        if (buf.byteLength < 10) return;
        let big = 0n;
        for (let i = 0; i < 8; i++) big = (big << 8n) | BigInt(buf[2 + i]);
        if (big > BigInt(maxFrameBytes)) return sendClose(WS_CLOSE_CODES.MESSAGE_TOO_BIG, "FrameTooBig");
        payloadLen = Number(big);
        offset = 10;
      }
      if (payloadLen > maxFrameBytes || fragLen + payloadLen > maxFrameBytes) return sendClose(WS_CLOSE_CODES.MESSAGE_TOO_BIG, "FrameTooBig");
      const frameTotal = offset + 4 + payloadLen;
      if (buf.byteLength < frameTotal) return;

      const payload = new Uint8Array(payloadLen);
      for (let i = 0; i < payloadLen; i++) payload[i] = buf[offset + 4 + i] ^ buf[offset + (i & 3)];
      buf = buf.subarray(frameTotal);

      if (opcode === 0x8) {
        const code = payload.byteLength >= 2 ? (payload[0] << 8) | payload[1] : 1000;
        return sendClose(code, payload.byteLength > 2 ? new TextDecoder().decode(payload.subarray(2)) : "");
      }
      if (frameCb && frameCb(opcode, payloadLen) === false) return sendClose(WS_CLOSE_CODES.POLICY_VIOLATION, "RateLimitExceeded");
      if (opcode === 0x9) { writeFrame(0xa, payload); continue; }
      if (opcode === 0xa) { pongCb?.(); continue; }
      if (opcode === 0x1 || opcode === 0x2) {
        if (fragOpcode !== 0) return sendClose(WS_CLOSE_CODES.PROTOCOL_ERROR, "UnexpectedDataFrameDuringFragmentation");
        if (fin) msgCb?.(payload);
        else {
          if (maxFragmentsPerMessage <= 1) return sendClose(WS_CLOSE_CODES.MESSAGE_TOO_BIG, "TooManyFragments");
          fragOpcode = opcode;
          fragChunks = payload.byteLength > 0 ? [payload] : [];
          fragLen = payload.byteLength;
          fragCount = 1;
        }
      } else if (opcode === 0x0 && fragOpcode !== 0) {
        if (++fragCount > maxFragmentsPerMessage) return sendClose(WS_CLOSE_CODES.MESSAGE_TOO_BIG, "TooManyFragments");
        if (payload.byteLength > 0) { fragChunks.push(payload); fragLen += payload.byteLength; }
        if (fin) {
          const full = new Uint8Array(fragLen);
          let p = 0;
          for (const c of fragChunks) { full.set(c, p); p += c.byteLength; }
          fragOpcode = fragLen = fragCount = 0;
          fragChunks = [];
          msgCb?.(full);
        }
      } else return sendClose(WS_CLOSE_CODES.PROTOCOL_ERROR, "UnsupportedOpcode");
    }
  };

  socket.on("data", (chunk) => {
    if (closed) return;
    const u8 = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    if (buf.byteLength === 0) buf = u8;
    else { const next = new Uint8Array(buf.byteLength + u8.byteLength); next.set(buf); next.set(u8, buf.byteLength); buf = next; }
    processBuffer();
  });
  socket.on("drain", () => { writePaused = false; drainCb?.(); });
  const onTerm = (code, reason) => { if (!closed) { closed = true; buf = new Uint8Array(0); fragChunks = []; closeCb?.(code, reason); } };
  socket.on("close", () => onTerm(WS_CLOSE_CODES.NORMAL, "SocketClosed"));
  socket.on("error", () => onTerm(WS_CLOSE_CODES.INTERNAL_ERROR, "SocketError"));
  if (buf.byteLength > 0) queueMicrotask(processBuffer);

  return {
    highWaterMarkBytes,
    get bufferedAmount() { return typeof socket.writableLength === "number" ? socket.writableLength : 0; },
    isBackpressured,
    sendText: (text) => writeFrame(0x1, TE.encode(String(text))),
    ping: (payload = new Uint8Array(0)) => (closed || socket.destroyed ? false : (writeFrame(0x9, payload), true)),
    close: sendClose,
    onMessage: (cb) => { msgCb = cb; },
    onPong: (cb) => { pongCb = cb; },
    onClose: (cb) => { closeCb = cb; },
    onDrain: (cb) => { drainCb = cb; },
    onFrame: (cb) => { frameCb = cb; },
  };
}

export async function startScopedWsServer(opts = {}) {
  const { createServer } = await import("node:http");
  const maxConnections = Math.max(1, Math.trunc(opts.maxConnections ?? 1024));
  const maxFrameBytes = Math.max(1, Math.trunc(opts.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES));
  const allowedOrigins = Array.isArray(opts.allowedOrigins) ? new Set(opts.allowedOrigins) : null;
  const authorizeUpgrade = typeof opts.authorizeUpgrade === "function" ? opts.authorizeUpgrade : null;
  const active = new Set();

  const rejectHttp = (socket, status, text) => {
    const body = `${text}\n`;
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${TE.encode(body).byteLength}\r\n\r\n${body}`);
    socket.destroy();
  };

  const server = createServer((_req, res) => {
    res.writeHead(426, { "content-type": "text/plain; charset=utf-8", upgrade: "websocket" });
    res.end("Upgrade Required\n");
  });

  server.on("upgrade", async (req, socket, head) => {
    try {
      const key = req.headers["sec-websocket-key"];
      if (!key || String(req.headers.upgrade || "").toLowerCase() !== "websocket") return rejectHttp(socket, 400, "Bad Request");
      let principal = null;
      if (authorizeUpgrade) {
        const authRes = await authorizeUpgrade(req);
        if (!authRes?.ok) return rejectHttp(socket, authRes?.status || 401, authRes?.reason || "Unauthorized");
        principal = authRes.principal ?? null;
      }
      if (allowedOrigins?.size && !allowedOrigins.has(String(req.headers.origin ?? ""))) return rejectHttp(socket, 403, "Forbidden");
      if (active.size >= maxConnections) return rejectHttp(socket, 503, "Service Unavailable");

      const accept = await computeAcceptKey(String(key).trim());
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      const transport = createRfc6455SocketTransport(socket, head, maxFrameBytes, opts);
      const conn = createScopedWsConnection(transport, { ...opts, maxFrameBytes, principal });
      active.add(conn);
      conn.onClose(() => active.delete(conn));
      opts.onConnection?.(conn, req);
    } catch {
      if (!socket.destroyed) rejectHttp(socket, 500, "Internal Server Error");
    }
  });

  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(opts.port ?? 0, opts.host ?? "127.0.0.1", resolve); });
  const port = server.address()?.port ?? 0;

  return {
    port,
    url: `ws://${opts.host ?? "127.0.0.1"}:${port}`,
    activeCount: () => active.size,
    async close() {
      for (const c of [...active]) c.close(WS_CLOSE_CODES.GOING_AWAY, "ServerShutdown");
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export function connectScopedWs(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const ws = opts.protocols ? new WebSocket(url, opts.protocols) : new WebSocket(url);
    const cleanup = () => { ws.removeEventListener("error", onErr); ws.removeEventListener("open", onOpen); };
    const onErr = (ev) => { cleanup(); reject(new Error(`WebSocket connect failed: ${ev?.message ?? "error"}`)); };
    const onOpen = () => { cleanup(); resolve(createScopedWsConnection(ws, opts)); };
    ws.addEventListener("error", onErr);
    ws.addEventListener("open", onOpen);
  });
}

// ---------------------------------------------------------------------------
// 4. Model B — Stateless Durable Object Hibernatable WebSockets
// ---------------------------------------------------------------------------

export function createAttachmentCodec(attachmentSchema = null, opts = {}) {
  const maxBytes = Math.min(DO_MAX_ATTACHMENT_BYTES, Math.max(1, Math.trunc(opts.maxAttachmentBytes ?? DO_MAX_ATTACHMENT_BYTES)));
  return {
    maxBytes,
    encode(value) {
      const enc = encodeSchemaFrame(attachmentSchema, value, { maxFrameBytes: maxBytes });
      return enc.ok ? { ok: true, serialized: JSON.parse(enc.text), bytes: enc.bytes } : enc;
    },
    decode(raw) {
      if (raw === null || raw === undefined) return { ok: false, reason: "MissingHibernatableAttachment" };
      if (typeof attachmentSchema?._decode === "function") {
        const res = attachmentSchema._decode(raw);
        return res?.ok ? { ok: true, value: res.value } : { ok: false, reason: "AttachmentSchemaDecodeFailed", errors: res?.errors ?? [] };
      }
      return { ok: true, value: raw };
    },
  };
}

export function createHibernatableWsHandler(opts = {}) {
  const { inSchema = null, outSchema = null } = opts;
  const attachmentCodec = opts.attachmentCodec || createAttachmentCodec(opts.attachmentSchema ?? null, opts);
  const maxFrameBytes = Math.max(1, Math.trunc(opts.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES));

  const makeSocketApi = (ws) => ({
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
    close: (code = WS_CLOSE_CODES.NORMAL, reason = "") => ws.close(sanitizeCloseCode(code), String(reason ?? "").slice(0, 120)),
  });

  return {
    mode: "DoHibernatable",
    preservesInMemoryScope: false,
    accept(ctx, ws, initialAttachment, tags = []) {
      const enc = attachmentCodec.encode(initialAttachment);
      if (!enc.ok) return { ok: false, reason: enc.reason };
      ctx.acceptWebSocket?.(ws, Array.isArray(tags) ? tags : []);
      ws.serializeAttachment(enc.serialized);
      if (opts.autoPingPong !== false) ctx.setWebSocketAutoResponse?.({ request: "ping", response: "pong" });
      return { ok: true, attachmentBytes: enc.bytes };
    },
    async webSocketMessage(ws, rawMessage) {
      const attDec = attachmentCodec.decode(ws.deserializeAttachment?.());
      if (!attDec.ok) { ws.close(WS_CLOSE_CODES.INTERNAL_ERROR, attDec.reason); return { ok: false, reason: attDec.reason }; }
      const frameDec = decodeSchemaFrame(inSchema, rawMessage, { maxFrameBytes });
      if (!frameDec.ok) { ws.close(frameDec.closeCode, frameDec.reason); return { ok: false, closeCode: frameDec.closeCode, reason: frameDec.reason }; }
      const api = makeSocketApi(ws);
      const next = await opts.onMessage?.({ ws, message: frameDec.value, attachment: attDec.value, ...api });
      if (next !== undefined) {
        const saved = api.setAttachment(next);
        if (!saved.ok) { ws.close(WS_CLOSE_CODES.INTERNAL_ERROR, saved.reason); return saved; }
      }
      return { ok: true };
    },
    async webSocketClose(ws, code, reason, wasClean = true) {
      const attDec = attachmentCodec.decode(ws.deserializeAttachment?.());
      await opts.onClose?.({ ws, code: sanitizeCloseCode(code), reason: String(reason ?? ""), wasClean: Boolean(wasClean), attachment: attDec.ok ? attDec.value : null });
    },
    async webSocketError(ws, error) {
      const attDec = attachmentCodec.decode(ws.deserializeAttachment?.());
      await opts.onError?.({ ws, error, attachment: attDec.ok ? attDec.value : null });
    },
  };
}

export function createMockHibernatingDoRuntime() {
  let sockets = [], autoResponse = null, nextId = 1;

  const mkSocket = (id, tags = [], serializedJson = null, sentLog = [], closedInfo = null) => {
    let attachmentJson = serializedJson, closed = closedInfo;
    return {
      _id: id, _tags: [...tags], _sent: sentLog,
      get _closed() { return closed; },
      serializeAttachment(obj) {
        const s = JSON.stringify(obj);
        if (TE.encode(s).byteLength > DO_MAX_ATTACHMENT_BYTES) throw new RangeError("Durable Object attachment exceeds 2048 bytes");
        attachmentJson = s;
      },
      deserializeAttachment: () => (attachmentJson === null ? null : JSON.parse(attachmentJson)),
      send(data) { if (closed) throw new Error("WebSocket is closed"); sentLog.push(data); },
      close(code = 1000, reason = "") { if (!closed) closed = { code: sanitizeCloseCode(code), reason: String(reason ?? "") }; },
      _snapshotForHibernation: () => ({ id, tags: [...tags], attachmentJson, sentLog, closed }),
    };
  };

  return {
    ctx: {
      acceptWebSocket(ws, tags = []) { ws._tags = [...tags]; if (!sockets.includes(ws)) sockets.push(ws); },
      getWebSockets(tag) { const live = sockets.filter((s) => !s._closed); return tag ? live.filter((s) => s._tags.includes(tag)) : live; },
      setWebSocketAutoResponse(pair) { autoResponse = pair; },
    },
    createSocket: () => mkSocket(nextId++),
    getAutoResponse: () => autoResponse,
    simulateHibernation() {
      sockets = sockets.map((s) => s._snapshotForHibernation()).map((sn) => mkSocket(sn.id, sn.tags, sn.attachmentJson, sn.sentLog, sn.closed));
      return sockets;
    },
  };
}
