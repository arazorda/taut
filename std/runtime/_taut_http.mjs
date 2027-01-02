import { parseBoundedJson, rpcJsonStringify } from "./_taut_rpc.mjs";

const BP = /^(__proto__|constructor|prototype)$/;

let simHandler = null;
let lastDecoded = undefined;

function forEachHeader(h, fn) {
  if (!h) return;
  if (typeof h.forEach === "function" && !Array.isArray(h)) {
    h.forEach((v, k) => fn(String(k), String(v)));
  } else if (Array.isArray(h)) {
    for (const pair of h) {
      if (pair && pair.length >= 2) fn(String(pair[0]), String(pair[1]));
    }
  } else if (typeof h === "object") {
    for (const k of Object.keys(h)) {
      if (h[k] != null) fn(k, String(h[k]));
    }
  }
}

function normHeaders(h) {
  const out = {};
  forEachHeader(h, (k, v) => { if (!BP.test(k)) out[k] = v; });
  return out;
}

function normRespHeaders(h) {
  const map = {};
  const list = [];
  forEachHeader(h, (k, v) => {
    const lk = k.toLowerCase();
    if (!BP.test(lk)) {
      map[lk] = v;
      list.push([lk, v]);
    }
  });
  return { map, list };
}

const failResp = (kind, message) => ({
  ok: false,
  status: 0,
  headers: {},
  headerList: [],
  bodyText: "",
  kind,
  message: String(message || "HTTP error"),
});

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

function prepareRequest(req) {
  if (!req || typeof req !== "object" || typeof req.url !== "string" || !req.url) {
    return { err: failResp("transport", "Invalid HTTP request: missing url") };
  }
  const headers = normHeaders(req.headers);
  const idemp = req.idempotencyKey != null && String(req.idempotencyKey) !== "" ? String(req.idempotencyKey) : null;
  if (idemp && !Object.keys(headers).some((k) => k.toLowerCase() === "idempotency-key")) {
    headers["Idempotency-Key"] = idemp;
  }
  return {
    method: String(req.method || "GET").toUpperCase(),
    headers,
    idemp,
    hasBody: req.hasBody === false ? false : req.body != null,
  };
}

export async function liveHttpRequest(req) {
  let timer = null;
  let extSig = null;
  let onExtAbort = null;
  try {
    const prep = prepareRequest(req);
    if (prep.err) return prep.err;
    const fetchFn = req.fetchImpl || globalThis.fetch;
    if (typeof fetchFn !== "function") return failResp("transport", "Fetch API unavailable");
    extSig = req.signal || null;
    if (extSig?.aborted) return failResp("aborted", "Request aborted");

    const ac = new AbortController();
    let timedOut = false;
    let extAborted = false;
    if (extSig) {
      onExtAbort = () => { extAborted = true; ac.abort(extSig.reason); };
      extSig.addEventListener("abort", onExtAbort, { once: true });
    }
    const timeoutMs = typeof req.timeoutMs === "number" && Number.isFinite(req.timeoutMs) && req.timeoutMs > 0
      ? req.timeoutMs
      : 0;
    if (timeoutMs > 0) timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs);

    const init = { method: prep.method, headers: prep.headers, signal: ac.signal };
    if (prep.hasBody && prep.method !== "GET" && prep.method !== "HEAD") init.body = req.body;
    if (req.credentials != null) init.credentials = req.credentials;

    try {
      const res = await fetchFn(req.url, init);
      return okResp(res.status, res.headers, await res.text());
    } catch (err) {
      if (timedOut) return failResp("timeout", `Request timed out after ${timeoutMs}ms`);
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
      try { extSig.removeEventListener("abort", onExtAbort); } catch {}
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
    const prep = prepareRequest(req);
    if (prep.err) return prep.err;
    if (req.signal?.aborted) return failResp("aborted", "Request aborted");
    if (!simHandler) return failResp("transport", "No sim HTTP handler registered");

    const r = await simHandler({
      method: prep.method,
      url: req.url,
      headers: prep.headers,
      headerList: Object.entries(prep.headers),
      hasBody: prep.hasBody,
      body: prep.hasBody ? req.body : null,
      idempotencyKey: prep.idemp,
      timeoutMs: req.timeoutMs ?? null,
      signal: req.signal ?? null,
    });
    if (!r || typeof r !== "object") return failResp("transport", "Invalid sim HTTP response");
    if (r.ok === true) return okResp(r.status ?? 200, r.headerList ?? r.headers, r.bodyText);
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
  const dec = schema && typeof schema === "object"
    ? (typeof schema._decode === "function" ? schema._decode : typeof schema._decodeJson === "function" ? schema._decodeJson : null)
    : null;
  if (!dec) return { errCode: 2, message: schema && typeof schema === "object" ? "Schema missing _decode" : "Invalid schema" };
  let res;
  try {
    // Another server may add fields to its answers at any time, so those that the schema does not name are skipped.
    res = dec.call(schema, parsed, { nodes: 0, bytes: 0, isOpen: true });
  } catch (err) {
    return { errCode: 2, message: String(err?.message || "Schema decode failed") };
  }
  if (res?.ok === true) {
    lastDecoded = res.value;
    return { errCode: 0, message: "" };
  }
  const errs = Array.isArray(res?.errors) ? res.errors : [];
  const msg = errs.length > 0
    ? errs.map((e) => (Array.isArray(e?.path) && e.path.length ? e.path.join(".") + ": " : "") + String(e?.message || e?.kind || "Schema mismatch")).join("; ")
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
  return rpcJsonStringify(enc) ?? "null";
}
