// Row decoding for `Std.SqlAsync`. It keeps no state between calls, so requests that run at the same time cannot see
// each other's rows.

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

/** Decodes one row, an object of column values from the driver, with the row type's schema. */
export function decode_row(raw, schema) {
  return decodeOneObject(raw, schema);
}

/** Decodes every row, or reports the first row that does not fit. */
export function decode_rows(rows, schema) {
  const out = new Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const r = decodeOneObject(rows[i], schema);
    if (!r.ok) return { ok: false, value: [], err_msg: `Row ${i}: ${r.err_msg}` };
    out[i] = r.value;
  }
  return { ok: true, value: out, err_msg: "" };
}
