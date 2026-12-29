// Taut Standard Library — Fetch-Streaming SSE Client Runtime (`_taut_sse_client.mjs`)
// SPEC v3.4 §C.4 & §D.3:
// - Streaming `fetch` SSE client supporting `Authorization` & custom headers.
// - Tracks `(key, sourceId, epoch, instanceId, lastRevision, lastEventId)`.
// - Parses `taut_meta` (`instanceId` change resets `lastRevision`!), `id:`/`data:` frames,
//   `taut_error` (terminal!), and `taut_defect` (terminal!).
// - Treats `401`/`403`/`404` (and non-retryable 4xx), `taut_error`, `taut_defect`, and
//   schema/JSON decode failures as terminal (NO retry).
// - Reconnects on transport drops / `5xx` with jittered exponential backoff and `Last-Event-ID`.
// - Retires `epoch` STRICTLY BEFORE `AbortController.abort()` on teardown so zero post-abort
//   callbacks can ever leak!

import { parseBoundedJson } from "./_taut_rpc.mjs";

const BP = /^(__proto__|constructor|prototype)$/;

let _globalEpoch = 0;

function nextEpoch() {
  _globalEpoch += 1;
  return _globalEpoch;
}

function normHeaders(h) {
  const out = {};
  if (!h) return out;
  if (h instanceof Headers) {
    h.forEach((v, k) => {
      if (!BP.test(k)) out[k] = v;
    });
  } else if (Array.isArray(h)) {
    for (const pair of h) {
      if (!pair || pair.length < 2) continue;
      const k = String(pair[0]);
      if (!BP.test(k)) out[k] = String(pair[1]);
    }
  } else if (typeof h === "object") {
    for (const k of Object.keys(h)) {
      if (!BP.test(k) && h[k] != null) out[k] = String(h[k]);
    }
  }
  return out;
}

function runSchemaDecode(decode, parsed) {
  if (!decode) return { ok: true, value: parsed };
  try {
    let res;
    if (typeof decode === "function") {
      res = decode(parsed);
    } else if (typeof decode === "object" && typeof decode._decode === "function") {
      res = decode._decode(parsed);
    } else {
      return { ok: true, value: parsed };
    }
    if (res && typeof res === "object" && "ok" in res) {
      if (res.ok === true) return { ok: true, value: res.value };
      const errs = Array.isArray(res.errors) ? res.errors : [];
      const msg = errs.length > 0
        ? errs.map((e) => String(e?.message || e?.kind || "Schema decode failed")).join("; ")
        : String(res.message || "Schema decode failed");
      return { ok: false, message: msg, errors: errs };
    }
    return { ok: true, value: res };
  } catch (err) {
    return { ok: false, message: String(err?.message || "Decode error"), errors: [] };
  }
}

function isTerminalHttpStatus(status) {
  // 401, 403, 404 and client 4xx errors (except 408 Request Timeout & 429 Too Many Requests) are terminal.
  if (status === 401 || status === 403 || status === 404) return true;
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) return true;
  return false;
}

function computeJitteredBackoff(baseMs, maxMs, attempt, jitterFn) {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt)));
  const r = typeof jitterFn === "function" ? jitterFn(attempt) : Math.random();
  const clamped = Number.isFinite(r) ? Math.max(0, Math.min(1, r)) : 0.5;
  // Equal jitter in [0.5 * exp, 1.0 * exp]
  return Math.max(1, Math.round(exp * (0.5 + 0.5 * clamped)));
}

/**
 * Subscribes to an SSE endpoint using streaming `fetch` (SPEC v3.4 §C.4 & §D.3).
 */
export function subscribeSse({
  url,
  headers = {},
  key = "default",
  sourceId = null,
  revision = null,
  decode = null,
  onEvent = null,
  onError = null,
  onOpen = null,
  onReconnect = null,
  fetchImpl = null,
  backoffMs = 250,
  maxBackoffMs = 15000,
  maxRetries = Infinity,
  jitter = null,
  lastEventId: initialLastEventId = null,
  reconnect = true,
  signal = null,
} = {}) {
  const effectiveSourceId = sourceId ?? `${key}:${url}`;
  const myEpoch = nextEpoch();
  let activeEpoch = myEpoch;
  let closed = false;
  let instanceId = null;
  let pendingInstanceChanged = false;
  let lastRevision = null;
  let lastEventId = initialLastEventId != null ? String(initialLastEventId) : null;
  let reconnectCount = 0;
  let currentAc = null;
  let reconnectTimer = null;
  let serverRetryMs = null;

  function isEpochActive() {
    return !closed && activeEpoch === myEpoch;
  }

  function clearReconnectTimer() {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  /**
   * SPEC §D.3: Retire `epoch` STRICTLY BEFORE `AbortController.abort()` so
   * zero synchronous or asynchronous post-abort callbacks can ever fire.
   */
  function teardown() {
    if (closed) return;
    // Step 1: Retire epoch FIRST!
    activeEpoch = 0;
    closed = true;
    // Step 2: Clear pending reconnect timer
    clearReconnectTimer();
    // Step 3: Detach external signal listener
    if (signal && onExtAbort) {
      try {
        signal.removeEventListener("abort", onExtAbort);
      } catch {
        // ignore
      }
    }
    // Step 4: Abort active fetch AFTER epoch is retired!
    const ac = currentAc;
    currentAc = null;
    if (ac && !ac.signal.aborted) {
      try {
        ac.abort(new Error("SseUnsubscribed"));
      } catch {
        // ignore
      }
    }
  }

  function deliverTerminalError(errObj) {
    if (!isEpochActive()) return;
    const payload = {
      ...errObj,
      terminal: true,
      key,
      sourceId: effectiveSourceId,
      epoch: myEpoch,
      instanceId,
    };
    // Retire before invoking callback? Wait: retire right after checking epoch and before aborting so
    // any re-entrant call or in-flight stream data cannot fire another callback!
    const cb = onError;
    teardown();
    if (typeof cb === "function") {
      cb(payload);
    }
  }

  function updateInstanceId(nextInstId, reconnected) {
    if (typeof nextInstId !== "string" || !nextInstId) return false;
    const changed = pendingInstanceChanged || (instanceId !== null && instanceId !== nextInstId);
    pendingInstanceChanged = false;
    if (changed) {
      // SPEC §C.4 & §D.3: Server/DO stream instance changed -> reset revision dedup!
      lastRevision = null;
    }
    instanceId = nextInstId;
    if (isEpochActive() && typeof onOpen === "function") {
      onOpen({
        key,
        sourceId: effectiveSourceId,
        epoch: myEpoch,
        instanceId,
        instanceChanged: changed,
        reconnected,
      });
    }
    return true;
  }

  function dispatchFrame(eventName, dataLines, frameId, hasIdField) {
    if (!isEpochActive()) return { stop: true };
    if (hasIdField && !frameId.includes("\0")) {
      lastEventId = frameId;
    }
    if (dataLines.length === 0) return { stop: false };

    const rawData = dataLines.join("\n");
    const evType = eventName || "message";

    if (evType === "taut_meta") {
      let meta;
      try {
        meta = parseBoundedJson(rawData);
      } catch (err) {
        deliverTerminalError({
          kind: "DecodeError",
          message: `Malformed taut_meta JSON: ${err?.message || err}`,
          rawData,
        });
        return { stop: true };
      }
      const nextInst = meta && typeof meta === "object" ? meta.instanceId : null;
      if (typeof nextInst === "string" && nextInst.length > 0) {
        updateInstanceId(nextInst, reconnectCount > 0);
      }
      return { stop: false };
    }

    if (evType === "taut_error") {
      let errVal;
      try {
        errVal = parseBoundedJson(rawData);
      } catch {
        errVal = rawData;
      }
      deliverTerminalError({
        kind: "StreamError",
        error: errVal,
        message: typeof errVal === "string" ? errVal : "Stream error",
      });
      return { stop: true };
    }

    if (evType === "taut_defect") {
      let defectVal;
      try {
        defectVal = parseBoundedJson(rawData);
      } catch {
        defectVal = { traceId: null };
      }
      deliverTerminalError({
        kind: "StreamDefect",
        traceId: defectVal && typeof defectVal === "object" ? defectVal.traceId ?? null : null,
        message: "Server stream defect",
      });
      return { stop: true };
    }

    // Standard data event: bounded JSON parse + optional schema decode
    let parsed;
    try {
      parsed = parseBoundedJson(rawData);
    } catch (err) {
      deliverTerminalError({
        kind: "DecodeError",
        message: `Invalid event JSON: ${err?.message || err}`,
        rawData,
      });
      return { stop: true };
    }

    const dec = runSchemaDecode(decode, parsed);
    if (!dec.ok) {
      deliverTerminalError({
        kind: "DecodeError",
        message: dec.message,
        errors: dec.errors,
        rawData,
      });
      return { stop: true };
    }

    const value = dec.value;

    // Revision deduplication strictly scoped to (sourceId, instanceId)
    let revVal = null;
    if (typeof revision === "function") {
      try {
        revVal = revision(value);
      } catch (err) {
        deliverTerminalError({
          kind: "DecodeError",
          message: `Revision extractor failed: ${err?.message || err}`,
          rawData,
        });
        return { stop: true };
      }
      if (revVal != null) {
        if (lastRevision !== null && revVal <= lastRevision) {
          return { stop: false };
        }
        lastRevision = revVal;
      }
    }

    if (isEpochActive() && typeof onEvent === "function") {
      onEvent(value, {
        id: hasIdField ? frameId : lastEventId,
        event: evType,
        instanceId,
        revision: revVal,
        key,
        sourceId: effectiveSourceId,
        epoch: myEpoch,
      });
    }
    return { stop: false };
  }

  async function runConnection(attempt) {
    if (!isEpochActive()) return;
    const fetchFn = fetchImpl || globalThis.fetch;
    if (typeof fetchFn !== "function") {
      deliverTerminalError({ kind: "TransportError", message: "Fetch API unavailable" });
      return;
    }

    const ac = new AbortController();
    currentAc = ac;

    const reqHeaders = normHeaders(headers);
    if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === "accept")) {
      reqHeaders["Accept"] = "text/event-stream";
    }
    if (lastEventId !== null && lastEventId !== "") {
      reqHeaders["Last-Event-ID"] = lastEventId;
    }

    let openedThisAttempt = false;
    let res;
    try {
      res = await fetchFn(url, {
        method: "GET",
        headers: reqHeaders,
        signal: ac.signal,
      });
    } catch (err) {
      if (!isEpochActive()) return;
      scheduleReconnect(attempt, {
        kind: "TransportError",
        message: String(err?.message || err || "Network error"),
      });
      return;
    }

    if (!isEpochActive()) {
      try {
        await res.body?.cancel?.("EpochRetired");
      } catch {}
      return;
    }

    if (res.status < 200 || res.status >= 300) {
      let errBody = "";
      try {
        errBody = await res.text();
      } catch {}
      if (!isEpochActive()) return;
      if (isTerminalHttpStatus(res.status)) {
        deliverTerminalError({
          kind: "HttpError",
          status: res.status,
          body: errBody,
          message: `HTTP ${res.status}`,
        });
        return;
      }
      scheduleReconnect(attempt, {
        kind: "HttpError",
        status: res.status,
        body: errBody,
        message: `HTTP ${res.status}`,
      });
      return;
    }

    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (ct && !ct.includes("text/event-stream")) {
      try {
        await res.body?.cancel?.("InvalidContentType");
      } catch {}
      deliverTerminalError({
        kind: "DecodeError",
        status: res.status,
        message: `Expected text/event-stream, got '${ct}'`,
      });
      return;
    }

    const headerInst = res.headers.get("x-taut-stream-instance");
    let sawMeta = false;
    if (headerInst && headerInst.trim()) {
      // Track instanceId early from header, preserving `changed` flag for `taut_meta` `onOpen`.
      const prevInst = instanceId;
      const nextInst = headerInst.trim();
      if (prevInst !== null && prevInst !== nextInst) {
        lastRevision = null;
        pendingInstanceChanged = true;
      }
      instanceId = nextInst;
    }

    if (!res.body) {
      scheduleReconnect(attempt, { kind: "TransportError", message: "Empty SSE response body" });
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: false });
    let lineBuf = "";
    let eventName = "";
    let dataLines = [];
    let frameId = "";
    let hasIdField = false;

    const processLine = (rawLine) => {
      if (!isEpochActive()) return { stop: true };
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (line === "") {
        const ev = eventName;
        const dl = dataLines;
        const fid = frameId;
        const hid = hasIdField;
        eventName = "";
        dataLines = [];
        frameId = "";
        hasIdField = false;
        if (ev === "taut_meta") sawMeta = true;
        return dispatchFrame(ev, dl, fid, hid);
      }
      if (line.startsWith(":")) {
        // SSE comment (e.g. `: keep-alive`)
        return { stop: false };
      }
      const colonIdx = line.indexOf(":");
      let field;
      let value;
      if (colonIdx === -1) {
        field = line;
        value = "";
      } else {
        field = line.slice(0, colonIdx);
        value = line.slice(colonIdx + 1);
        if (value.startsWith(" ")) value = value.slice(1);
      }
      if (field === "event") {
        eventName = value;
      } else if (field === "data") {
        dataLines.push(value);
      } else if (field === "id") {
        frameId = value;
        hasIdField = true;
      } else if (field === "retry") {
        if (/^\d+$/.test(value)) {
          serverRetryMs = Number(value);
        }
      }
      return { stop: false };
    };

    try {
      openedThisAttempt = true;
      while (isEpochActive()) {
        const { value, done } = await reader.read();
        if (!isEpochActive()) break;
        if (done) break;
        if (value && value.byteLength > 0) {
          lineBuf += decoder.decode(value, { stream: true });
          let nl;
          while ((nl = lineBuf.indexOf("\n")) !== -1) {
            const line = lineBuf.slice(0, nl);
            lineBuf = lineBuf.slice(nl + 1);
            const r = processLine(line);
            if (r.stop) {
              try {
                await reader.cancel("Stopped");
              } catch {}
              return;
            }
          }
        }
      }
      // Flush remaining buffered decoder bytes on EOF
      if (isEpochActive()) {
        lineBuf += decoder.decode();
        if (lineBuf.length > 0) {
          const parts = lineBuf.split("\n");
          for (const p of parts) {
            const r = processLine(p);
            if (r.stop) return;
          }
        }
        if (dataLines.length > 0) {
          const r = dispatchFrame(eventName, dataLines, frameId, hasIdField);
          if (r.stop) return;
        }
      }
    } catch (err) {
      if (!isEpochActive()) return;
      scheduleReconnect(openedThisAttempt && sawMeta ? 0 : attempt, {
        kind: "TransportError",
        message: String(err?.message || err || "Stream read error"),
      });
      return;
    } finally {
      try {
        reader.releaseLock();
      } catch {}
    }

    // Stream ended without terminal `taut_error` / `taut_defect` / unsubscribe -> reconnect
    if (isEpochActive()) {
      scheduleReconnect(openedThisAttempt && sawMeta ? 0 : attempt, {
        kind: "TransportError",
        message: "Stream closed unexpectedly",
      });
    }
  }

  function scheduleReconnect(attempt, cause) {
    if (!isEpochActive()) return;
    if (!reconnect || reconnectCount >= maxRetries) {
      deliverTerminalError({
        kind: cause.kind || "TransportError",
        status: cause.status,
        message: cause.message || "Reconnect limit exceeded",
      });
      return;
    }
    const base = serverRetryMs != null ? serverRetryMs : backoffMs;
    const delayMs = computeJitteredBackoff(base, maxBackoffMs, attempt, jitter);
    reconnectCount += 1;
    if (typeof onReconnect === "function") {
      onReconnect({
        key,
        sourceId: effectiveSourceId,
        epoch: myEpoch,
        attempt: reconnectCount,
        delayMs,
        lastEventId,
        cause,
      });
    }
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!isEpochActive()) return;
      void runConnection(attempt + 1);
    }, delayMs);
    if (typeof reconnectTimer === "object" && typeof reconnectTimer.unref === "function") {
      reconnectTimer.unref();
    }
  }

  const onExtAbort = () => {
    teardown();
  };

  if (signal) {
    if (signal.aborted) {
      teardown();
    } else if (typeof signal.addEventListener === "function") {
      signal.addEventListener("abort", onExtAbort, { once: true });
    }
  }

  if (isEpochActive()) {
    void runConnection(0);
  }

  return {
    get url() {
      return url;
    },
    get key() {
      return key;
    },
    get sourceId() {
      return effectiveSourceId;
    },
    get epoch() {
      return myEpoch;
    },
    get active() {
      return isEpochActive();
    },
    getState() {
      return {
        key,
        sourceId: effectiveSourceId,
        epoch: myEpoch,
        active: isEpochActive(),
        closed,
        instanceId,
        lastRevision,
        lastEventId,
        reconnectCount,
      };
    },
    unsubscribe: teardown,
    close: teardown,
    abort: teardown,
  };
}
