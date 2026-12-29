import { parseBoundedJson, rpcJsonStringify } from "./_taut_rpc.mjs";

const BP = /^(__proto__|constructor|prototype)$/;

let simHandler = null;
let lastDecoded = undefined;

function normHeaders(h) {
  const out = {};
  if (!h) return out;
  if (Array.isArray(h)) {
    for (let i = 0; i < h.length; i++) {
      const pair = h[i];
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

function normRespHeaders(h) {
  const map = {};
  const list = [];
  if (!h) return { map, list };
  if (typeof h.forEach === "function" && !Array.isArray(h)) {
    h.forEach((v, k) => {
      const lk = String(k).toLowerCase();
      if (!BP.test(lk)) {
        const sv = String(v);
        map[lk] = sv;
        list.push([lk, sv]);
      }
    });
  } else if (Array.isArray(h)) {
    for (let i = 0; i < h.length; i++) {
      const pair = h[i];
      if (!pair || pair.length < 2) continue;
      const lk = String(pair[0]).toLowerCase();
      if (!BP.test(lk)) {
        const sv = String(pair[1]);
        map[lk] = sv;
        list.push([lk, sv]);
      }
    }
  } else if (typeof h === "object") {
    for (const k of Object.keys(h)) {
      const lk = k.toLowerCase();
      if (!BP.test(lk) && h[k] != null) {
        const sv = String(h[k]);
        map[lk] = sv;
        list.push([lk, sv]);
      }
    }
  }
  return { map, list };
}

function hasHeaderCI(headers, name) {
  const target = name.toLowerCase();
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === target) return true;
  }
  return false;
}

function failResp(kind, message) {
  return {
    ok: false,
    status: 0,
    headers: {},
    headerList: [],
    bodyText: "",
    kind,
    message: String(message || "HTTP error"),
  };
}

function okResp(status, rawHeaders, bodyText) {
  const { map, list } = normRespHeaders(rawHeaders);
  return {
    ok: true,
    status: Number(status ?? 200),
    headers: map,
    headerList: list,
    bodyText: bodyText == null ? "" : String(bodyText),
    kind: "",
    message: "",
  };
}

export async function liveHttpRequest(req) {
  let timer = null;
  let extSig = null;
  let onExtAbort = null;
  try {
    if (!req || typeof req !== "object" || typeof req.url !== "string" || !req.url) {
      return failResp("transport", "Invalid HTTP request: missing url");
    }
    const fetchFn = req.fetchImpl || globalThis.fetch;
    if (typeof fetchFn !== "function") {
      return failResp("transport", "Fetch API unavailable");
    }
    extSig = req.signal || null;
    if (extSig?.aborted) {
      return failResp("aborted", "Request aborted");
    }

    const method = String(req.method || "GET").toUpperCase();
    const headers = normHeaders(req.headers);
    if (req.idempotencyKey != null && String(req.idempotencyKey) !== "" && !hasHeaderCI(headers, "idempotency-key")) {
      headers["Idempotency-Key"] = String(req.idempotencyKey);
    }

    const ac = new AbortController();
    let timedOut = false;
    let extAborted = false;

    if (extSig) {
      onExtAbort = () => {
        extAborted = true;
        ac.abort(extSig.reason);
      };
      extSig.addEventListener("abort", onExtAbort, { once: true });
    }

    const timeoutMs = typeof req.timeoutMs === "number" && Number.isFinite(req.timeoutMs) && req.timeoutMs > 0
      ? req.timeoutMs
      : 0;
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        ac.abort();
      }, timeoutMs);
    }

    const init = {
      method,
      headers,
      signal: ac.signal,
    };
    const sendBody = req.hasBody === false ? false : req.body != null;
    if (sendBody && method !== "GET" && method !== "HEAD") {
      init.body = req.body;
    }
    if (req.credentials != null) {
      init.credentials = req.credentials;
    }

    try {
      const res = await fetchFn(req.url, init);
      const bodyText = await res.text();
      return okResp(res.status, res.headers, bodyText);
    } catch (err) {
      if (timedOut) {
        return failResp("timeout", `Request timed out after ${timeoutMs}ms`);
      }
      if (extAborted || extSig?.aborted || err?.name === "AbortError") {
        return failResp("aborted", err?.message || "Request aborted");
      }
      return failResp("transport", err?.message || err || "Network error");
    }
  } catch (err) {
    return failResp("transport", err?.message || err || "Unexpected error");
  } finally {
    if (timer != null) clearTimeout(timer);
    if (extSig && onExtAbort) {
      try {
        extSig.removeEventListener("abort", onExtAbort);
      } catch {}
    }
  }
}

export function setSimHttpHandler(fn) {
  simHandler = typeof fn === "function" ? fn : null;
}

export function resetSimHttp() {
  simHandler = null;
}

export async function simHttpRequest(req) {
  try {
    if (!req || typeof req !== "object" || typeof req.url !== "string" || !req.url) {
      return failResp("transport", "Invalid HTTP request: missing url");
    }
    if (req.signal?.aborted) {
      return failResp("aborted", "Request aborted");
    }
    if (!simHandler) {
      return failResp("transport", "No sim HTTP handler registered");
    }
    const headers = normHeaders(req.headers);
    const idemp = req.idempotencyKey != null && String(req.idempotencyKey) !== "" ? String(req.idempotencyKey) : null;
    if (idemp && !hasHeaderCI(headers, "idempotency-key")) {
      headers["Idempotency-Key"] = idemp;
    }
    const method = String(req.method || "GET").toUpperCase();
    const hasBody = req.hasBody === false ? false : req.body != null;
    const normReq = {
      method,
      url: req.url,
      headers,
      headerList: Object.entries(headers),
      hasBody,
      body: hasBody ? req.body : null,
      idempotencyKey: idemp,
      timeoutMs: req.timeoutMs ?? null,
      signal: req.signal ?? null,
    };
    const r = await simHandler(normReq);
    if (!r || typeof r !== "object") {
      return failResp("transport", "Invalid sim HTTP response");
    }
    if (r.ok === true) {
      return okResp(r.status ?? 200, r.headerList ?? r.headers, r.bodyText);
    }
    const kind = r.kind === "timeout" || r.kind === "aborted" ? r.kind : "transport";
    return failResp(kind, r.message || "Sim HTTP error");
  } catch (err) {
    return failResp("transport", err?.message || err || "Sim HTTP exception");
  }
}

export function parseJsonBounded(text, opts) {
  return parseBoundedJson(text, opts);
}

export function httpDecodeJsonCheck(schema, rawText) {
  lastDecoded = undefined;
  let parsed;
  try {
    parsed = parseBoundedJson(rawText);
  } catch (err) {
    return { errCode: 1, message: String(err?.message || "Malformed JSON") };
  }
  if (!schema || typeof schema !== "object") {
    return { errCode: 2, message: "Invalid schema" };
  }
  const dec = typeof schema._decode === "function"
    ? schema._decode
    : typeof schema._decodeJson === "function"
    ? schema._decodeJson
    : null;
  if (!dec) {
    return { errCode: 2, message: "Schema missing _decode" };
  }
  let res;
  try {
    res = dec.call(schema, parsed);
  } catch (err) {
    return { errCode: 2, message: String(err?.message || "Schema decode failed") };
  }
  if (res && res.ok === true) {
    lastDecoded = res.value;
    return { errCode: 0, message: "" };
  }
  const errs = Array.isArray(res?.errors) ? res.errors : [];
  const msg = errs.length > 0
    ? errs.map((e) => {
        const p = Array.isArray(e?.path) && e.path.length ? e.path.join(".") + ": " : "";
        return p + String(e?.message || e?.kind || "Schema mismatch");
      }).join("; ")
    : String(res?.message || "Schema mismatch");
  return { errCode: 2, message: msg };
}

export function httpDecodeJsonTake() {
  const v = lastDecoded;
  lastDecoded = undefined;
  return v;
}

export function httpEncodeJson(schema, value) {
  const enc = schema && typeof schema === "object" && typeof schema._encode === "function"
    ? schema._encode(value)
    : value;
  const s = rpcJsonStringify(enc);
  return s === undefined ? "null" : s;
}
