// taut-prop — Zero-dependency deterministic `xoshiro128**` property-based testing
// driven by Taut `<Type>.schema` runtime descriptors, type-directed shrinking, and Z3 witness seeding.

const MAX_SAFE = 9007199254740991;
const MIN_SAFE = -9007199254740991;
const DEFAULT_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-./:";

export function createRng(seed = 0) {
  let sm = (Number(seed) >>> 0) || 0;
  const splitMix32 = () => {
    sm = (sm + 0x9e3779b9) >>> 0;
    let z = Math.imul(sm ^ (sm >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  };
  let s0 = splitMix32(), s1 = splitMix32(), s2 = splitMix32(), s3 = splitMix32();
  if ((s0 | s1 | s2 | s3) === 0) s0 = 1;
  const rotl = (x, k) => ((x << k) | (x >>> (32 - k))) >>> 0;

  const nextU32 = () => {
    const res = Math.imul(rotl(Math.imul(s1, 5) >>> 0, 7), 9) >>> 0;
    const t = (s1 << 9) >>> 0;
    s2 = (s2 ^ s0) >>> 0; s3 = (s3 ^ s1) >>> 0; s1 = (s1 ^ s2) >>> 0; s0 = (s0 ^ s3) >>> 0;
    s2 = (s2 ^ t) >>> 0; s3 = rotl(s3, 11);
    return res;
  };
  for (let i = 0; i < 8; i++) nextU32();

  const nextInt = (min, max) => {
    const lo = Math.trunc(min), hi = Math.trunc(max);
    if (lo >= hi) return lo;
    const spanBig = BigInt(hi) - BigInt(lo) + 1n;
    if (spanBig <= 0x100000000n) {
      const span = Number(spanBig);
      if (span === 0x100000000) return lo + nextU32();
      const limit = Math.floor(0x100000000 / span) * span;
      for (;;) { const r = nextU32(); if (r < limit) return lo + (r % span); }
    }
    const limit64 = ((1n << 64n) / spanBig) * spanBig;
    for (;;) {
      const r = (BigInt(nextU32()) << 32n) | BigInt(nextU32());
      if (r < limit64) return Number(BigInt(lo) + (r % spanBig));
    }
  };
  const nextFloat = () => nextU32() / 0x100000000;
  return { nextU32, nextInt, nextFloat, nextBool: (p = 0.5) => nextFloat() < p, pick: (arr) => arr[nextInt(0, arr.length - 1)] };
}

function shrinkIntToward(v, lo, hi) {
  const target = lo <= 0 && 0 <= hi ? 0 : lo > 0 ? lo : hi;
  if (v === target) return [];
  const out = [];
  const seen = new Set([v]);
  const push = (c) => { if (c >= lo && c <= hi && !seen.has(c)) { seen.add(c); out.push(c); } };
  push(target);
  for (let diff = v - target; Math.abs(diff) > 1;) { diff = Math.trunc(diff / 2); push(v - diff); }
  push(v > target ? v - 1 : v + 1);
  return out;
}

export function arbInt(opts = {}) {
  const lo = Math.max(MIN_SAFE, Math.trunc(opts.min ?? -1000));
  const hi = Math.min(MAX_SAFE, Math.trunc(opts.max ?? 1000));
  if (lo > hi) throw new RangeError(`arbInt: min (${lo}) > max (${hi})`);
  const inRange = (x) => Number.isSafeInteger(x) && x >= lo && x <= hi;
  return {
    kind: "int", min: lo, max: hi,
    boundaries: () => [...new Set([lo, hi, 0, 1, -1, lo + 1, hi - 1, Math.trunc((lo + hi) / 2)].filter(inRange))],
    generate: (rng) => rng.nextInt(lo, hi),
    shrink: (v) => shrinkIntToward(Math.trunc(v), lo, hi),
    validate: inRange,
  };
}

export const arbInt32 = (opts = {}) => arbInt({
  min: Math.max(-2147483648, Math.trunc(opts.min ?? -2147483648)),
  max: Math.min(2147483647, Math.trunc(opts.max ?? 2147483647)),
});

function formatScaledDecimal(scaledInt, scale) {
  const s = Math.max(0, Math.trunc(scale)), n = Math.trunc(scaledInt);
  if (n === 0) return s === 0 ? "0" : `0.${"0".repeat(s)}`;
  const neg = n < 0 ? "-" : "", absStr = String(Math.abs(n));
  if (s === 0) return neg + absStr;
  const padded = absStr.padStart(s + 1, "0");
  return `${neg}${padded.slice(0, -s)}.${padded.slice(-s)}`;
}

function parseScaledDecimal(raw, scale) {
  if (typeof raw === "number" && Number.isSafeInteger(raw)) return raw;
  if (typeof raw !== "string") return null;
  const s = Math.max(0, Math.trunc(scale));
  const m = (s === 0 ? /^(-?)(0|[1-9][0-9]*)$/ : /^(-?)(0|[1-9][0-9]*)\.([0-9]+)$/).exec(raw);
  if (!m || (s > 0 && m[3].length !== s)) return null;
  const n = Number(s === 0 ? m[2] : m[2] + m[3]);
  return Number.isSafeInteger(n) ? (m[1] === "-" && n !== 0 ? -n : n) : null;
}

export function arbDecimal53(opts = {}) {
  const scale = Math.max(0, Math.min(12, Math.trunc(opts.scale ?? 2)));
  const minScaled = Math.max(MIN_SAFE, Math.trunc(opts.minScaled ?? opts.min ?? -100000));
  const maxScaled = Math.min(MAX_SAFE, Math.trunc(opts.maxScaled ?? opts.max ?? 100000));
  const inner = arbInt({ min: minScaled, max: maxScaled });
  const fmt = (n) => (opts.format !== "scaledInt" ? formatScaledDecimal(n, scale) : n);
  return {
    kind: "decimal53", scale, minScaled, maxScaled,
    boundaries: () => inner.boundaries().map(fmt),
    generate: (rng) => fmt(inner.generate(rng)),
    shrink: (v) => { const sc = parseScaledDecimal(v, scale); return sc === null ? [] : inner.shrink(sc).map(fmt); },
    validate: (v) => { const sc = parseScaledDecimal(v, scale); return sc !== null && sc >= minScaled && sc <= maxScaled; },
  };
}

export const arbBool = () => ({
  kind: "bool",
  boundaries: () => [false, true],
  generate: (rng) => rng.nextBool(),
  shrink: (v) => (v ? [false] : []),
  validate: (v) => typeof v === "boolean",
});

export function arbFloat64(opts = {}) {
  const lo = Number.isFinite(opts.min) ? Number(opts.min) : -1000;
  const hi = Number.isFinite(opts.max) ? Number(opts.max) : 1000;
  const inRange = (x) => typeof x === "number" && Number.isFinite(x) && x >= lo && x <= hi;
  return {
    kind: "float64", min: lo, max: hi,
    boundaries: () => [...new Set([lo, hi, 0, 1, -1, 0.5, -0.5].filter(inRange))],
    generate: (rng) => { const v = lo + rng.nextFloat() * (hi - lo); return Object.is(v, -0) ? 0 : v; },
    shrink(v) {
      const target = lo <= 0 && 0 <= hi ? 0 : lo > 0 ? lo : hi;
      if (!inRange(v) || v === target) return [];
      const out = [target];
      const tr = Math.trunc(v);
      if (tr !== v && inRange(tr)) out.push(tr);
      const mid = (v + target) / 2;
      if (mid !== v && mid !== target && inRange(mid)) out.push(mid);
      return out;
    },
    validate: inRange,
  };
}

export function arbText(opts = {}) {
  const minLen = Math.max(0, Math.trunc(opts.minLen ?? 0));
  const maxLen = Math.max(minLen, Math.trunc(opts.maxLen ?? 24));
  const alphabet = typeof opts.alphabet === "string" && opts.alphabet.length > 0 ? opts.alphabet : DEFAULT_ALPHABET;
  const inRange = (s) => typeof s === "string" && s.length >= minLen && s.length <= maxLen && (typeof s.isWellFormed !== "function" || s.isWellFormed());

  return {
    kind: "text", minLen, maxLen,
    boundaries() {
      const out = ["", "a", "0", " ", 'a"b\\c\nd', "taut"].filter(inRange);
      if (minLen > 0) {
        const minStr = alphabet[0].repeat(minLen);
        if (!out.includes(minStr)) out.unshift(minStr);
      }
      return out;
    },
    generate(rng) {
      let s = "";
      for (let i = 0, len = rng.nextInt(minLen, maxLen); i < len; i++) s += alphabet[rng.nextInt(0, alphabet.length - 1)];
      return s;
    },
    shrink(v) {
      if (typeof v !== "string" || v.length <= minLen) return [];
      const out = [], seen = new Set([v]);
      const push = (s) => { if (s.length >= minLen && s.length <= maxLen && !seen.has(s)) { seen.add(s); out.push(s); } };
      if (minLen === 0) push("");
      const half = Math.max(minLen, Math.floor(v.length / 2));
      push(v.slice(0, half));
      push(v.slice(v.length - half));
      for (let i = 0; i < Math.min(v.length, 12); i++) push(v.slice(0, i) + v.slice(i + 1));
      for (let i = 0; i < Math.min(v.length, 8); i++) if (v[i] !== alphabet[0]) push(v.slice(0, i) + alphabet[0] + v.slice(i + 1));
      return out;
    },
    validate: inRange,
  };
}

export function arbArray(elemArb, opts = {}) {
  const minLen = Math.max(0, Math.trunc(opts.minLen ?? 0));
  const maxLen = Math.max(minLen, Math.trunc(opts.maxLen ?? 12));
  return {
    kind: "array", minLen, maxLen,
    boundaries() {
      const out = minLen === 0 ? [[]] : [];
      const eb = elemArb.boundaries();
      if (eb.length > 0 && minLen <= 1 && maxLen >= 1) out.push([eb[0]]);
      if (eb.length > 1 && minLen <= 2 && maxLen >= 2) out.push([eb[0], eb[1]]);
      if (out.length === 0 && eb.length > 0) out.push(Array.from({ length: minLen }, () => eb[0]));
      return out;
    },
    generate(rng, depth = 0) {
      const len = rng.nextInt(minLen, depth >= 4 ? Math.min(maxLen, minLen + 2) : maxLen);
      return Array.from({ length: len }, () => elemArb.generate(rng, depth + 1));
    },
    shrink(arr) {
      if (!Array.isArray(arr)) return [];
      const out = [];
      if (arr.length > minLen) {
        if (minLen === 0) out.push([]);
        const half = Math.max(minLen, Math.floor(arr.length / 2));
        if (half < arr.length) out.push(arr.slice(0, half), arr.slice(arr.length - half));
        for (let i = 0; i < Math.min(arr.length, 10); i++) out.push([...arr.slice(0, i), ...arr.slice(i + 1)]);
      }
      for (let i = 0; i < Math.min(arr.length, 8); i++) {
        for (const se of elemArb.shrink(arr[i]).slice(0, 4)) { const nxt = arr.slice(); nxt[i] = se; out.push(nxt); }
      }
      return out;
    },
    validate: (arr) => Array.isArray(arr) && arr.length >= minLen && arr.length <= maxLen && arr.every((x) => elemArb.validate(x)),
  };
}

export function arbOption(innerArb, opts = {}) {
  const repr = opts.repr || "wire";
  const mkNone = () => (repr === "taut" ? { _tag: 0, tag: "None" } : repr === "tagged" ? { tag: "None" } : null);
  const mkSome = (v) => (repr === "taut" ? { _tag: 1, _0: v, tag: "Some", value: v } : repr === "tagged" ? { tag: "Some", value: v } : v);
  const isNone = (x) => (repr === "wire" ? x === null : x !== null && typeof x === "object" && (x.tag === "None" || (repr === "taut" && x._tag === 0)));
  const unwrap = (x) => (repr === "taut" ? (Object.hasOwn(x, "_0") ? x._0 : x.value) : repr === "tagged" ? x.value : x);

  return {
    kind: "option", repr,
    boundaries: () => [mkNone(), ...innerArb.boundaries().slice(0, 3).map(mkSome)],
    generate: (rng, depth = 0) => (rng.nextBool(0.25) ? mkNone() : mkSome(innerArb.generate(rng, depth + 1))),
    shrink: (v) => (isNone(v) ? [] : [mkNone(), ...innerArb.shrink(unwrap(v)).map(mkSome)]),
    validate(v) {
      if (isNone(v)) return true;
      if (repr === "taut" && (!v || typeof v !== "object" || (v._tag !== 1 && v.tag !== "Some"))) return false;
      if (repr === "tagged" && (!v || typeof v !== "object" || v.tag !== "Some")) return false;
      return innerArb.validate(unwrap(v));
    },
  };
}

export function arbStruct(fields, opts = {}) {
  const keys = Object.keys(fields);
  const invariant = typeof opts.invariant === "function" ? opts.invariant : null;
  const schema = typeof opts.schema?._decode === "function" ? opts.schema : null;
  const maxAttempts = Math.max(16, Math.trunc(opts.maxAttempts ?? 128));

  const accepts = (obj) => {
    if (!obj || typeof obj !== "object") return false;
    for (const k of keys) if (!Object.hasOwn(obj, k) || !fields[k].validate(obj[k])) return false;
    if (invariant && !invariant(obj)) return false;
    return !schema || Boolean(schema._decode(obj)?.ok);
  };

  return {
    kind: "struct", name: opts.name || "Struct",
    boundaries() {
      const perField = keys.map((k) => fields[k].boundaries());
      if (!perField.every((b) => b.length > 0)) return [];
      const out = [];
      const base = Object.fromEntries(keys.map((k, i) => [k, perField[i][0]]));
      if (accepts(base)) out.push(base);
      for (let i = 0; i < keys.length; i++) {
        for (let j = 1; j < Math.min(perField[i].length, 5); j++) {
          const cand = { ...base, [keys[i]]: perField[i][j] };
          if (accepts(cand)) out.push(cand);
        }
      }
      const hi = Object.fromEntries(keys.map((k, i) => [k, perField[i][Math.min(1, perField[i].length - 1)]]));
      if (accepts(hi)) out.push(hi);
      return out;
    },
    generate(rng, depth = 0) {
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const obj = Object.fromEntries(keys.map((k) => [k, fields[k].generate(rng, depth + 1)]));
        if (accepts(obj)) return obj;
      }
      const b = this.boundaries();
      if (b.length > 0) return b[0];
      throw new Error(`arbStruct(${opts.name || "Struct"}): unable to satisfy invariant after ${maxAttempts} attempts`);
    },
    shrink(obj) {
      if (!obj || typeof obj !== "object") return [];
      const out = [];
      for (const k of keys) {
        for (const sv of fields[k].shrink(obj[k]).slice(0, 8)) {
          const cand = { ...obj, [k]: sv };
          if (accepts(cand)) out.push(cand);
        }
      }
      return out;
    },
    validate: accepts,
  };
}

export function arbAdt(variants, opts = {}) {
  const repr = opts.repr || "wire";
  const maxDepth = Math.max(1, Math.trunc(opts.maxDepth ?? 4));
  const resolveArb = (a) => (typeof a === "function" ? a() : a);
  const isUnit = (v) => v.kind === "unit" || (!v.value && !v.tuple && !v.fields);
  const terminalIndices = variants.map((v, i) => (isUnit(v) || (!v.recursive && !v.value && !v.tuple && !v.fields) ? i : -1)).filter((i) => i >= 0);

  const mkVariant = (vi, v, payload) => {
    const base = repr === "taut" ? { _tag: vi, tag: v.tag } : { tag: v.tag };
    if (isUnit(v)) return base;
    if (v.value) return repr === "taut" ? { ...base, _0: payload } : { ...base, value: payload };
    if (v.tuple) {
      if (repr !== "taut") return { ...base, values: payload };
      return Object.assign(base, Object.fromEntries(payload.map((p, i) => [`_${i}`, p])));
    }
    return v.fields ? { ...base, ...payload } : base;
  };

  return {
    kind: "adt", name: opts.name || "Adt",
    boundaries() {
      const out = [];
      variants.forEach((v, i) => {
        if (isUnit(v)) out.push(mkVariant(i, v, undefined));
        else if (v.value && !v.recursive) { const b = resolveArb(v.value).boundaries(); if (b.length) out.push(mkVariant(i, v, b[0])); }
        else if (v.fields && !v.recursive) { const b = arbStruct(v.fields).boundaries(); if (b.length) out.push(mkVariant(i, v, b[0])); }
      });
      return out;
    },
    generate(rng, depth = 0) {
      const vi = depth >= maxDepth && terminalIndices.length > 0 ? rng.pick(terminalIndices) : rng.nextInt(0, variants.length - 1);
      const v = variants[vi];
      if (isUnit(v)) return mkVariant(vi, v, undefined);
      if (v.value) return mkVariant(vi, v, resolveArb(v.value).generate(rng, depth + 1));
      if (v.tuple) return mkVariant(vi, v, v.tuple.map((a) => resolveArb(a).generate(rng, depth + 1)));
      if (v.fields) return mkVariant(vi, v, Object.fromEntries(Object.entries(v.fields).map(([k, a]) => [k, resolveArb(a).generate(rng, depth + 1)])));
      return mkVariant(vi, v, undefined);
    },
    shrink(val) {
      if (!val || typeof val !== "object") return [];
      const vi = variants.findIndex((v, i) => val.tag === v.tag || val._tag === i);
      if (vi < 0) return [];
      const v = variants[vi];
      const out = terminalIndices.filter((ti) => ti !== vi).map((ti) => mkVariant(ti, variants[ti], undefined));
      if (v.value) {
        const raw = Object.hasOwn(val, "value") ? val.value : val._0;
        for (const sv of resolveArb(v.value).shrink(raw).slice(0, 8)) out.push(mkVariant(vi, v, sv));
      } else if (v.tuple) {
        const arr = Array.isArray(val.values) ? val.values : v.tuple.map((_, i) => val[`_${i}`]);
        v.tuple.forEach((a, i) => {
          for (const sv of resolveArb(a).shrink(arr[i]).slice(0, 4)) { const nxt = arr.slice(); nxt[i] = sv; out.push(mkVariant(vi, v, nxt)); }
        });
      } else if (v.fields) {
        for (const [k, a] of Object.entries(v.fields)) {
          for (const sv of resolveArb(a).shrink(val[k]).slice(0, 4)) {
            out.push(mkVariant(vi, v, Object.fromEntries(Object.keys(v.fields).map((fk) => [fk, fk === k ? sv : val[fk]]))));
          }
        }
      }
      return out;
    },
    validate(val) {
      if (!val || typeof val !== "object") return false;
      const vi = variants.findIndex((v, i) => val.tag === v.tag || val._tag === i);
      if (vi < 0) return false;
      const v = variants[vi];
      if (v.value) return resolveArb(v.value).validate(Object.hasOwn(val, "value") ? val.value : val._0);
      if (v.tuple) {
        const arr = Array.isArray(val.values) ? val.values : v.tuple.map((_, i) => val[`_${i}`]);
        return arr.length === v.tuple.length && v.tuple.every((a, i) => resolveArb(a).validate(arr[i]));
      }
      return v.fields ? Object.entries(v.fields).every(([k, a]) => resolveArb(a).validate(val[k])) : true;
    },
  };
}

export const attachPropSpec = (compiledSchema, spec) => Object.freeze({
  _tautSchema: compiledSchema?._tautSchema ?? "Custom",
  _mode: compiledSchema?._mode ?? "wire",
  _decode: compiledSchema?._decode,
  _encode: compiledSchema?._encode,
  _propSpec: spec,
});

function wrapWithCompiledSchema(baseArb, compiledSchema) {
  if (typeof compiledSchema?._decode !== "function") return baseArb;
  const decodeWire = (v) => { const r = compiledSchema._decode(v); return r?.ok ? { ok: true, value: r.value } : { ok: false, value: undefined }; };
  const encodeIfPossible = (v) => {
    if (typeof compiledSchema._encode !== "function") return v;
    try { const e = compiledSchema._encode(v); return e?.ok ? e.value : v; } catch { return v; }
  };
  return {
    kind: `schema(${compiledSchema._tautSchema || baseArb.kind})`,
    schema: compiledSchema,
    boundaries: () => baseArb.boundaries().map(decodeWire).filter((d) => d.ok).map((d) => d.value),
    generate(rng, depth = 0) {
      for (let i = 0; i < 128; i++) { const d = decodeWire(baseArb.generate(rng, depth)); if (d.ok) return d.value; }
      const b = this.boundaries();
      if (b.length > 0) return b[0];
      throw new Error(`arbitraryFromSchema(${compiledSchema._tautSchema}): failed to satisfy schema._decode`);
    },
    shrink: (val) => baseArb.shrink(encodeIfPossible(val)).map(decodeWire).filter((d) => d.ok).map((d) => d.value),
    validate: (val) => decodeWire(val).ok || decodeWire(encodeIfPossible(val)).ok,
    decodeCandidate: decodeWire,
  };
}

function deriveFromTautSchemaTag(tag) {
  const t = String(tag ?? "").trim();
  if (t === "Int") return arbInt();
  if (t === "Int32") return arbInt32();
  if (t === "Bool") return arbBool();
  if (t === "Text") return arbText();
  if (t === "Float64") return arbFloat64();
  const decM = /^Decimal53\((\d+)\)$/.exec(t);
  if (decM) return arbDecimal53({ scale: Number(decM[1]) });
  const arrM = /^Array\((.+)\)$/.exec(t);
  if (arrM) return arbArray(deriveFromTautSchemaTag(arrM[1]));
  const optM = /^(?:Core\.)?Option\((.+)\)$/.exec(t);
  return optM ? arbOption(deriveFromTautSchemaTag(optM[1]), { repr: "wire" }) : null;
}

export function arbitraryFromSchema(desc, opts = {}) {
  if (!desc || typeof desc !== "object") throw new TypeError("arbitraryFromSchema: expected schema descriptor or Arbitrary");
  if (typeof desc.generate === "function" && typeof desc.shrink === "function") return desc;
  if (typeof desc._tautSchema === "string" && typeof desc._decode === "function") {
    const spec = opts.spec ?? desc._propSpec;
    const base = spec ? arbitraryFromSchema(spec) : deriveFromTautSchemaTag(desc._tautSchema);
    if (!base) throw new Error(`arbitraryFromSchema: compiled schema '${desc._tautSchema}' needs a structural spec via attachPropSpec(schema, spec) or opts.spec`);
    return wrapWithCompiledSchema(base, desc);
  }
  const mapLazy = (v) => (typeof v === "function" ? v : arbitraryFromSchema(v));
  switch (desc.kind) {
    case "int": return arbInt(desc);
    case "int32": return arbInt32(desc);
    case "decimal53": return arbDecimal53(desc);
    case "bool": return arbBool();
    case "float64": return arbFloat64(desc);
    case "text": return arbText(desc);
    case "array": return arbArray(arbitraryFromSchema(desc.elem), desc);
    case "option": return arbOption(arbitraryFromSchema(desc.inner), desc);
    case "struct": return arbStruct(Object.fromEntries(Object.entries(desc.fields ?? {}).map(([k, fd]) => [k, arbitraryFromSchema(fd)])), desc);
    case "adt": return arbAdt((desc.variants ?? []).map((v) => ({
      ...v,
      ...(v.value ? { value: mapLazy(v.value) } : {}),
      ...(v.tuple ? { tuple: v.tuple.map(mapLazy) } : {}),
      ...(v.fields ? { fields: Object.fromEntries(Object.entries(v.fields).map(([k, fd]) => [k, mapLazy(fd)])) } : {}),
    })), desc);
    default: throw new Error(`arbitraryFromSchema: unsupported schema kind '${String(desc.kind)}'`);
  }
}

function parseSmtValue(raw) {
  if (typeof raw !== "string") return raw;
  const s = raw.trim();
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^-?\d+$/.test(s)) { const n = Number(s); return Number.isSafeInteger(n) ? n : BigInt(s); }
  const negM = /^\(\s*-\s*(\d+)\s*\)$/.exec(s);
  if (negM) return -Number(negM[1]);
  const strM = /^"(.*)"$/.exec(s);
  if (strM) return strM[1].replace(/""/g, '"');
  return /^-?\d+\.\d+$/.test(s) ? Number(s) : s;
}

function parseModelObject(modelObj) {
  if (!modelObj || typeof modelObj !== "object" || Array.isArray(modelObj)) return null;
  const entries = Object.entries(modelObj).filter(([k]) => !k.startsWith("__") && !k.startsWith("taut_")).map(([k, v]) => [k, parseSmtValue(v)]);
  return entries.length > 0 ? Object.fromEntries(entries) : null;
}

export function extractZ3Witnesses(input, opts = {}) {
  const data = typeof input === "string" ? JSON.parse(input) : input;
  const fnFilter = opts.fnName ? String(opts.fnName) : null;
  const witnesses = [];
  const seen = new Set();
  const push = (val, source) => {
    if (val === undefined) return;
    const key = JSON.stringify(val, (_, v) => (typeof v === "bigint" ? `${v}n` : v));
    if (!seen.has(key)) { seen.add(key); witnesses.push({ value: val, source }); }
  };

  if (Array.isArray(data)) { data.forEach((v, i) => push(v, `array[${i}]`)); return witnesses; }
  if (!data || typeof data !== "object") return witnesses;

  if (Array.isArray(data.witnesses)) {
    data.witnesses.forEach((w, i) => {
      if (w && typeof w === "object" && "value" in w) {
        if (!fnFilter || !w.fnName || w.fnName === fnFilter) push(w.value, w.source || `witness[${i}]`);
      } else if (w?.model) {
        if (!fnFilter || !w.fnName || w.fnName === fnFilter) { const p = parseModelObject(w.model); if (p) push(p, w.source || `witness[${i}]`); }
      } else push(w, `witness[${i}]`);
    });
  }

  for (const mod of Array.isArray(data.modules) ? data.modules : []) {
    for (const fn of Array.isArray(mod.functions) ? mod.functions : []) {
      const fnName = fn.fnName ?? fn.fn_name;
      if (fnFilter && fnName !== fnFilter) continue;
      const fLabel = `${mod.module ?? mod.module_name ?? "Mod"}.${fnName ?? "fn"}`;
      for (const k of ["inhabitation", "ok_reachable", "okReachable", "vacuity"]) {
        if (fn[k]?.model) { const p = parseModelObject(fn[k].model); if (p) push(p, `${fLabel}.${k}`); }
      }
      for (const vc of Array.isArray(fn.vcs) ? fn.vcs : []) {
        if (vc?.model) { const p = parseModelObject(vc.model); if (p) push(p, `${fLabel}.${vc.id ?? "vc"}`); }
      }
    }
  }
  return witnesses;
}

function normalizeWitnessForArb(arb, w) {
  const raw = w && typeof w === "object" && "value" in w && Object.keys(w).length <= 2 && "source" in w ? w.value : w;
  const check = (cand) => (typeof arb.decodeCandidate === "function" ? arb.decodeCandidate(cand) : arb.validate(cand) ? { ok: true, value: cand } : { ok: false, value: undefined });
  const direct = check(raw);
  if (direct.ok) return direct;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const vals = Object.values(raw);
    if (vals.length === 1) return check(vals[0]);
  }
  return { ok: false, value: undefined };
}

function runPredicate(predicate, value) {
  try { return predicate(value) === false ? { passed: false, error: new Error("Property returned false") } : { passed: true, error: null }; }
  catch (err) { return { passed: false, error: err instanceof Error ? err : new Error(String(err)) }; }
}

export function forAll(arbOrSchema, predicate, opts = {}) {
  const arb = arbitraryFromSchema(arbOrSchema, opts);
  const seed = Math.trunc(opts.seed ?? 0x5eed1234) >>> 0;
  const numTrials = Math.max(1, Math.trunc(opts.numTrials ?? 100));
  const maxShrinks = Math.max(0, Math.trunc(opts.maxShrinks ?? 500));
  const rng = createRng(seed);

  const rawWitnesses = [
    ...(opts.z3Json != null ? extractZ3Witnesses(opts.z3Json, { fnName: opts.fnName }) : []),
    ...(Array.isArray(opts.witnesses) ? opts.witnesses : []),
  ];

  let trialsRun = 0, witnessTrialsRun = 0, boundaryTrialsRun = 0, randomTrialsRun = 0;

  const tryCandidate = (val, phase, witnessSource = null) => {
    trialsRun++;
    if (phase === "z3_witness") witnessTrialsRun++;
    else if (phase === "boundary") boundaryTrialsRun++;
    else randomTrialsRun++;
    const res = runPredicate(predicate, val);
    if (res.passed) return null;

    let shrunk = val, lastError = res.error, shrinkSteps = 0;
    while (shrinkSteps < maxShrinks) {
      let improved = false;
      for (const cand of arb.shrink(shrunk)) {
        if (shrinkSteps >= maxShrinks) break;
        shrinkSteps++;
        const r = runPredicate(predicate, cand);
        if (!r.passed) { shrunk = cand; lastError = r.error; improved = true; break; }
      }
      if (!improved) break;
    }
    return {
      ok: false, seed, trialsRun, witnessTrialsRun, boundaryTrialsRun, randomTrialsRun,
      failure: { phase, trialIndex: trialsRun - 1, ...(witnessSource ? { witnessSource } : {}), original: val, shrunk, shrinkSteps, error: lastError?.message ?? String(lastError) },
    };
  };

  for (const w of rawWitnesses) {
    const norm = normalizeWitnessForArb(arb, w);
    if (!norm.ok) continue;
    const fail = tryCandidate(norm.value, "z3_witness", w && typeof w === "object" && "source" in w ? w.source : "witness");
    if (fail) return fail;
  }
  if (opts.includeBoundaries !== false) {
    for (const b of arb.boundaries()) { const fail = tryCandidate(b, "boundary"); if (fail) return fail; }
  }
  for (let i = 0; i < numTrials; i++) {
    const fail = tryCandidate(arb.generate(rng, 0), "random");
    if (fail) return fail;
  }
  return { ok: true, seed, trialsRun, witnessTrialsRun, boundaryTrialsRun, randomTrialsRun, failure: null };
}

export function assertProperty(arbOrSchema, predicate, opts = {}) {
  const res = forAll(arbOrSchema, predicate, opts);
  if (!res.ok) {
    throw new Error(`Property failed in phase=${res.failure.phase} (seed=${res.seed}, shrunk after ${res.failure.shrinkSteps} steps): ${res.failure.error} | shrunk=${JSON.stringify(res.failure.shrunk)}`);
  }
  return res;
}
