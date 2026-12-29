// Taut Standard Library — Stateless Async Row Decoder & Outbox Runtime (`_taut_outbox.mjs`)
// 100% STATELESS: ZERO module-global row stash (`_lastDecodedRows` does not exist!).
// Every call decodes per-request JSON row payloads directly and returns a fresh
// `Outcome` (`{ ok: true, value }` | `{ ok: false, error }`) in a single call.

function formatErrors(errors) {
  if (!Array.isArray(errors) || errors.length === 0) return "Row decode failed";
  return errors
    .map((e) => {
      const p = Array.isArray(e?.path) && e.path.length > 0 ? e.path.join(".") : "<row>";
      return `${p}: ${e?.kind ?? "DecodeError"} — ${e?.message ?? "invalid value"}`;
    })
    .join("; ");
}

function decodeOneObject(rawRow, schema) {
  if (!schema || typeof schema !== "object" || typeof schema._decode !== "function") {
    return { ok: false, value: null, err_msg: "Invalid row schema (expected Taut <Type>.schema)" };
  }
  if (schema._mode === "config_decode") {
    return { ok: false, value: null, err_msg: "ConfigSchema cannot be used as a SQL row schema" };
  }
  let res = schema._decode(rawRow);
  if (res && res.ok === true) {
    return { ok: true, value: res.value, err_msg: "" };
  }
  const errs = Array.isArray(res?.errors) ? res.errors : [];
  if (rawRow !== null && typeof rawRow === "object" && !Array.isArray(rawRow)) {
    const keys = Object.keys(rawRow);
    // SQLite/Postgres lossless Bool (0/1 -> false/true) and BigInt string adaptation
    let adapted = false;
    const patched = { ...rawRow };
    for (let i = 0; i < errs.length; i++) {
      const err = errs[i];
      const p = Array.isArray(err?.path) ? err.path : [];
      if (p.length !== 1) continue;
      const col = p[0];
      if (!Object.hasOwn(patched, col)) continue;
      const msg = String(err?.message ?? "");
      const val = patched[col];
      if (msg === "Expected Bool" && (val === 0 || val === 1)) {
        patched[col] = val === 1;
        adapted = true;
      } else if (msg.includes("BigInt") && typeof val === "number" && Number.isSafeInteger(val)) {
        patched[col] = String(val);
        adapted = true;
      }
    }
    if (adapted) {
      res = schema._decode(patched);
      if (res && res.ok === true) return { ok: true, value: res.value, err_msg: "" };
    }
    // Single-column scalar convenience (e.g. SELECT COUNT(*) FROM t)
    if (
      keys.length === 1 &&
      errs.length > 0 &&
      Array.isArray(errs[0]?.path) &&
      errs[0].path.length === 0 &&
      !String(errs[0]?.message ?? "").startsWith("Expected object")
    ) {
      let scalar = rawRow[keys[0]];
      const rootMsg = String(errs[0]?.message ?? "");
      if (rootMsg === "Expected Bool" && (scalar === 0 || scalar === 1)) {
        scalar = scalar === 1;
      } else if (rootMsg.includes("BigInt") && typeof scalar === "number" && Number.isSafeInteger(scalar)) {
        scalar = String(scalar);
      }
      const sRes = schema._decode(scalar);
      if (sRes && sRes.ok === true) return { ok: true, value: sRes.value, err_msg: "" };
      return { ok: false, value: null, err_msg: formatErrors(sRes?.errors ?? errs) };
    }
  }
  return { ok: false, value: null, err_msg: formatErrors(errs) };
}

/**
 * Stateless single-call JSON row decoder for `Std.SqlAsync`.
 * Parses `rowJson` and decodes via `schema._decode` without touching any global state.
 */
export function decode_one_row_json(rowJson, schema) {
  let parsed;
  try {
    parsed = JSON.parse(rowJson);
  } catch (e) {
    return { ok: false, value: null, err_msg: `Invalid row JSON: ${String(e?.message ?? e)}` };
  }
  return decodeOneObject(parsed, schema);
}

/**
 * Stateless single-call JSON rows array decoder for `Std.SqlAsync`.
 * Decodes every JSON string in `rowsJson` directly into a fresh array.
 */
export function decode_rows_json(rowsJson, schema) {
  if (!Array.isArray(rowsJson)) {
    return { ok: false, value: [], err_msg: "Expected rowsJson array" };
  }
  const out = new Array(rowsJson.length);
  for (let i = 0; i < rowsJson.length; i++) {
    const r = decode_one_row_json(rowsJson[i], schema);
    if (!r.ok) {
      return { ok: false, value: [], err_msg: `Row ${i}: ${r.err_msg}` };
    }
    out[i] = r.value;
  }
  return { ok: true, value: out, err_msg: "" };
}
