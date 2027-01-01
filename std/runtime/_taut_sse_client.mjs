// Fetch-streaming SSE client runtime (`_taut_sse_client.mjs`, SPEC v3.4 §C.4 & §D.3).
// Supports custom headers, `taut_meta` instanceId revision resets, terminal `taut_error`/`taut_defect`/4xx,
// jittered exponential backoff with `Last-Event-ID`, and strict epoch-before-abort teardown.

import { parseBoundedJson } from "./_taut_rpc.mjs";

const BP = /^(__proto__|constructor|prototype)$/;
let _globalEpoch = 0;

function normHeaders(h) {
  const out = {};
  if (!h) return out;
  if (h instanceof Headers) {
    h.forEach((v, k) => { if (!BP.test(k)) out[k] = v; });
  } else if (Array.isArray(h)) {
    for (const pair of h) {
      if (pair?.length >= 2) {
        const k = String(pair[0]);
        if (!BP.test(k)) out[k] = String(pair[1]);
      }
    }
  } else if (typeof h === "object") {
    for (const k of Object.keys(h)) {
      if (!BP.test(k) && h[k] != null) out[k] = String(h[k]);
    }
  }
  return out;
}

function runSchemaDecode(decode, parsed) {
  const fn = typeof decode === "function" ? decode : typeof decode?._decode === "function" ? (v) => decode._decode(v) : null;
  if (!fn) return { ok: true, value: parsed };
  try {
    const res = fn(parsed);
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

const isTerminalHttpStatus = (s) => s >= 400 && s < 500 && s !== 408 && s !== 429;

function computeJitteredBackoff(baseMs, maxMs, attempt, jitterFn) {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt)));
  const r = typeof jitterFn === "function" ? jitterFn(attempt) : Math.random();
  const clamped = Number.isFinite(r) ? Math.max(0, Math.min(1, r)) : 0.5;
  return Math.max(1, Math.round(exp * (0.5 + 0.5 * clamped)));
}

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
  const myEpoch = ++_globalEpoch;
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

  const isEpochActive = () => !closed && activeEpoch === myEpoch;

  /** SPEC §D.3: Retire `epoch` strictly before `AbortController.abort()` so zero post-abort callbacks leak. */
  function teardown() {
    if (closed) return;
    activeEpoch = 0;
    closed = true;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (signal && onExtAbort) {
      try { signal.removeEventListener("abort", onExtAbort); } catch {}
    }
    const ac = currentAc;
    currentAc = null;
    if (ac && !ac.signal.aborted) {
      try { ac.abort(new Error("SseUnsubscribed")); } catch {}
    }
  }

  function deliverTerminalError(errObj) {
    if (!isEpochActive()) return;
    const payload = { ...errObj, terminal: true, key, sourceId: effectiveSourceId, epoch: myEpoch, instanceId };
    const cb = onError;
    teardown();
    if (typeof cb === "function") cb(payload);
  }

  function dispatchFrame(eventName, dataLines, frameId, hasIdField) {
    if (!isEpochActive()) return true;
    if (hasIdField && !frameId.includes("\0")) lastEventId = frameId;
    if (dataLines.length === 0) return false;

    const rawData = dataLines.join("\n");
    const evType = eventName || "message";

    if (evType === "taut_meta") {
      let meta;
      try { meta = parseBoundedJson(rawData); }
      catch (err) {
        deliverTerminalError({ kind: "DecodeError", message: `Malformed taut_meta JSON: ${err?.message || err}`, rawData });
        return true;
      }
      const nextInst = meta && typeof meta === "object" ? meta.instanceId : null;
      if (typeof nextInst === "string" && nextInst.length > 0) {
        const changed = pendingInstanceChanged || (instanceId !== null && instanceId !== nextInst);
        pendingInstanceChanged = false;
        if (changed) lastRevision = null;
        instanceId = nextInst;
        if (isEpochActive() && typeof onOpen === "function") {
          onOpen({ key, sourceId: effectiveSourceId, epoch: myEpoch, instanceId, instanceChanged: changed, reconnected: reconnectCount > 0 });
        }
      }
      return false;
    }

    if (evType === "taut_error") {
      let errVal;
      try { errVal = parseBoundedJson(rawData); } catch { errVal = rawData; }
      deliverTerminalError({ kind: "StreamError", error: errVal, message: typeof errVal === "string" ? errVal : "Stream error" });
      return true;
    }

    if (evType === "taut_defect") {
      let defectVal;
      try { defectVal = parseBoundedJson(rawData); } catch { defectVal = { traceId: null }; }
      deliverTerminalError({
        kind: "StreamDefect",
        traceId: defectVal && typeof defectVal === "object" ? (defectVal.traceId ?? null) : null,
        message: "Server stream defect",
      });
      return true;
    }

    let parsed;
    try { parsed = parseBoundedJson(rawData); }
    catch (err) {
      deliverTerminalError({ kind: "DecodeError", message: `Invalid event JSON: ${err?.message || err}`, rawData });
      return true;
    }

    const dec = runSchemaDecode(decode, parsed);
    if (!dec.ok) {
      deliverTerminalError({ kind: "DecodeError", message: dec.message, errors: dec.errors, rawData });
      return true;
    }

    let revVal = null;
    if (typeof revision === "function") {
      try { revVal = revision(dec.value); }
      catch (err) {
        deliverTerminalError({ kind: "DecodeError", message: `Revision extractor failed: ${err?.message || err}`, rawData });
        return true;
      }
      if (revVal != null) {
        if (lastRevision !== null && revVal <= lastRevision) return false;
        lastRevision = revVal;
      }
    }

    if (isEpochActive() && typeof onEvent === "function") {
      onEvent(dec.value, {
        id: hasIdField ? frameId : lastEventId,
        event: evType,
        instanceId,
        revision: revVal,
        key,
        sourceId: effectiveSourceId,
        epoch: myEpoch,
      });
    }
    return false;
  }

  function scheduleReconnect(attempt, cause) {
    if (!isEpochActive()) return;
    if (!reconnect || reconnectCount >= maxRetries) {
      deliverTerminalError({ kind: cause.kind || "TransportError", status: cause.status, message: cause.message || "Reconnect limit exceeded" });
      return;
    }
    const delayMs = computeJitteredBackoff(serverRetryMs ?? backoffMs, maxBackoffMs, attempt, jitter);
    reconnectCount += 1;
    if (typeof onReconnect === "function") {
      onReconnect({ key, sourceId: effectiveSourceId, epoch: myEpoch, attempt: reconnectCount, delayMs, lastEventId, cause });
    }
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (isEpochActive()) void runConnection(attempt + 1);
    }, delayMs);
    reconnectTimer?.unref?.();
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
    if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === "accept")) reqHeaders["Accept"] = "text/event-stream";
    if (lastEventId) reqHeaders["Last-Event-ID"] = lastEventId;

    let res;
    try {
      res = await fetchFn(url, { method: "GET", headers: reqHeaders, signal: ac.signal });
    } catch (err) {
      if (isEpochActive()) scheduleReconnect(attempt, { kind: "TransportError", message: String(err?.message || err || "Network error") });
      return;
    }

    if (!isEpochActive()) {
      try { await res.body?.cancel?.("EpochRetired"); } catch {}
      return;
    }

    if (res.status < 200 || res.status >= 300) {
      let errBody = "";
      try { errBody = await res.text(); } catch {}
      if (!isEpochActive()) return;
      const errInfo = { kind: "HttpError", status: res.status, body: errBody, message: `HTTP ${res.status}` };
      if (isTerminalHttpStatus(res.status)) deliverTerminalError(errInfo);
      else scheduleReconnect(attempt, errInfo);
      return;
    }

    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (ct && !ct.includes("text/event-stream")) {
      try { await res.body?.cancel?.("InvalidContentType"); } catch {}
      deliverTerminalError({ kind: "DecodeError", status: res.status, message: `Expected text/event-stream, got '${ct}'` });
      return;
    }

    const headerInst = res.headers.get("x-taut-stream-instance")?.trim();
    if (headerInst) {
      if (instanceId !== null && instanceId !== headerInst) {
        lastRevision = null;
        pendingInstanceChanged = true;
      }
      instanceId = headerInst;
    }

    if (!res.body) {
      scheduleReconnect(attempt, { kind: "TransportError", message: "Empty SSE response body" });
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: false });
    let sawMeta = false;
    let lineBuf = "";
    let eventName = "";
    let dataLines = [];
    let frameId = "";
    let hasIdField = false;

    const processLine = (rawLine) => {
      if (!isEpochActive()) return true;
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (line === "") {
        const [ev, dl, fid, hid] = [eventName, dataLines, frameId, hasIdField];
        eventName = "";
        dataLines = [];
        frameId = "";
        hasIdField = false;
        if (ev === "taut_meta") sawMeta = true;
        return dispatchFrame(ev, dl, fid, hid);
      }
      if (line.startsWith(":")) return false;
      const colonIdx = line.indexOf(":");
      const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
      let value = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") eventName = value;
      else if (field === "data") dataLines.push(value);
      else if (field === "id") { frameId = value; hasIdField = true; }
      else if (field === "retry" && /^\d+$/.test(value)) serverRetryMs = Number(value);
      return false;
    };

    try {
      while (isEpochActive()) {
        const { value, done } = await reader.read();
        if (!isEpochActive() || done) break;
        if (!value?.byteLength) continue;
        lineBuf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = lineBuf.indexOf("\n")) !== -1) {
          const line = lineBuf.slice(0, nl);
          lineBuf = lineBuf.slice(nl + 1);
          if (processLine(line)) {
            try { await reader.cancel("Stopped"); } catch {}
            return;
          }
        }
      }
      if (isEpochActive()) {
        lineBuf += decoder.decode();
        if (lineBuf) {
          for (const p of lineBuf.split("\n")) {
            if (processLine(p)) return;
          }
        }
        if (dataLines.length > 0 && dispatchFrame(eventName, dataLines, frameId, hasIdField)) return;
      }
    } catch (err) {
      if (isEpochActive()) {
        scheduleReconnect(sawMeta ? 0 : attempt, { kind: "TransportError", message: String(err?.message || err || "Stream read error") });
      }
      return;
    } finally {
      try { reader.releaseLock(); } catch {}
    }

    if (isEpochActive()) {
      scheduleReconnect(sawMeta ? 0 : attempt, { kind: "TransportError", message: "Stream closed unexpectedly" });
    }
  }

  const onExtAbort = () => teardown();
  if (signal) {
    if (signal.aborted) teardown();
    else signal.addEventListener?.("abort", onExtAbort, { once: true });
  }
  if (isEpochActive()) void runConnection(0);

  return {
    get url() { return url; },
    get key() { return key; },
    get sourceId() { return effectiveSourceId; },
    get epoch() { return myEpoch; },
    get active() { return isEpochActive(); },
    getState: () => ({
      key, sourceId: effectiveSourceId, epoch: myEpoch, active: isEpochActive(),
      closed, instanceId, lastRevision, lastEventId, reconnectCount,
    }),
    unsubscribe: teardown,
    close: teardown,
    abort: teardown,
  };
}
