// taut-prop — Zero-dependency deterministic `xoshiro128**` property-based testing
// driven by Taut `<Type>.schema` runtime descriptors, type-directed shrinking, and
// Z3 boundary/inhabitation witness seeding (`tautc verify --json` / `--witnesses`).

const MAX_SAFE = 9007199254740991;
const MIN_SAFE = -9007199254740991;

// ---------------------------------------------------------------------------
// 1. Deterministic `xoshiro128**` PRNG (SplitMix32 seeding)
// ---------------------------------------------------------------------------

export function createRng(seed = 0) {
  let sm = (Number(seed) >>> 0) || 0;
  const splitMix32 = () => {
    sm = (sm + 0x9e3779b9) >>> 0;
    let z = sm;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  };
  let s0 = splitMix32();
  let s1 = splitMix32();
  let s2 = splitMix32();
  let s3 = splitMix32();
  if ((s0 | s1 | s2 | s3) === 0) s0 = 1;

  const rotl = (x, k) => ((x << k) | (x >>> (32 - k))) >>> 0;

  const nextU32 = () => {
    const result = Math.imul(rotl(Math.imul(s1, 5) >>> 0, 7), 9) >>> 0;
    const t = (s1 << 9) >>> 0;
    s2 = (s2 ^ s0) >>> 0;
    s3 = (s3 ^ s1) >>> 0;
    s1 = (s1 ^ s2) >>> 0;
    s0 = (s0 ^ s3) >>> 0;
    s2 = (s2 ^ t) >>> 0;
    s3 = rotl(s3, 11);
    return result;
  };

  for (let i = 0; i < 8; i++) nextU32();

  const nextInt = (min, max) => {
    const lo = Math.trunc(min);
    const hi = Math.trunc(max);
    if (lo >= hi) return lo;
    const spanBig = BigInt(hi) - BigInt(lo) + 1n;
    if (spanBig <= 0x100000000n) {
      const span = Number(spanBig);
      if (span === 0x100000000) return lo + nextU32();
      const limit = Math.floor(0x100000000 / span) * span;
      while (true) {
        const r = nextU32();
        if (r < limit) return lo + (r % span);
      }
    }
    const max64 = 1n << 64n;
    const limit64 = (max64 / spanBig) * spanBig;
    while (true) {
      const r = (BigInt(nextU32()) << 32n) | BigInt(nextU32());
      if (r < limit64) return Number(BigInt(lo) + (r % spanBig));
    }
  };

  const nextFloat = () => nextU32() / 0x100000000;
  const nextBool = (pTrue = 0.5) => nextFloat() < pTrue;
  const pick = (arr) => arr[nextInt(0, arr.length - 1)];

  return { nextU32, nextInt, nextFloat, nextBool, pick };
}

// ---------------------------------------------------------------------------
// 2. Arbitrary Combinators & Type-Directed Shrinking
// ---------------------------------------------------------------------------

function intShrinkTarget(lo, hi) {
  if (lo <= 0 && 0 <= hi) return 0;
  return lo > 0 ? lo : hi;
}

function shrinkIntToward(v, lo, hi) {
  const target = intShrinkTarget(lo, hi);
  if (v === target) return [];
  const out = [];
  const seen = new Set([v]);
  const push = (c) => {
    if (c >= lo && c <= hi && !seen.has(c)) {
      seen.add(c);
      out.push(c);
    }
  };
  push(target);
  // True QuickCheck/fast-check binary-search sequence from `v` toward `target`:
  // tries `v - d/2`, `v - d/4`, ..., `v - 1` so threshold boundaries converge in O(log |v - target|) steps!
  let diff = v - target;
  while (Math.abs(diff) > 1) {
    diff = Math.trunc(diff / 2);
    push(v - diff);
  }
  push(v > target ? v - 1 : v + 1);
  return out;
}

export function arbInt(opts = {}) {
  const lo = Math.max(MIN_SAFE, Math.trunc(opts.min ?? -1000));
  const hi = Math.min(MAX_SAFE, Math.trunc(opts.max ?? 1000));
  if (lo > hi) throw new RangeError(`arbInt: min (${lo}) > max (${hi})`);
  const inRange = (x) => Number.isSafeInteger(x) && x >= lo && x <= hi;

  return {
    kind: "int",
    min: lo,
    max: hi,
    boundaries() {
      const cands = [lo, hi, 0, 1, -1, lo + 1, hi - 1, Math.trunc((lo + hi) / 2)];
      const seen = new Set();
      const out = [];
      for (const c of cands) {
        if (inRange(c) && !seen.has(c)) {
          seen.add(c);
          out.push(c);
        }
      }
      return out;
    },
    generate(rng) {
      return rng.nextInt(lo, hi);
    },
    shrink(v) {
      return shrinkIntToward(Math.trunc(v), lo, hi);
    },
    validate(v) {
      return inRange(v);
    },
  };
}

export function arbInt32(opts = {}) {
  return arbInt({
    min: Math.max(-2147483648, Math.trunc(opts.min ?? -2147483648)),
    max: Math.min(2147483647, Math.trunc(opts.max ?? 2147483647)),
  });
}

function formatScaledDecimal(scaledInt, scale) {
  const s = Math.max(0, Math.trunc(scale));
  const n = Math.trunc(scaledInt);
  if (n === 0) return s === 0 ? "0" : `0.${"0".repeat(s)}`;
  const neg = n < 0;
  const absStr = String(Math.abs(n));
  if (s === 0) return neg ? `-${absStr}` : absStr;
  const padded = absStr.padStart(s + 1, "0");
  const whole = padded.slice(0, padded.length - s);
  const frac = padded.slice(padded.length - s);
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

function parseScaledDecimal(raw, scale) {
  if (typeof raw === "number" && Number.isSafeInteger(raw)) return raw;
  if (typeof raw !== "string") return null;
  const s = Math.max(0, Math.trunc(scale));
  const re = s === 0 ? /^(-?)(0|[1-9][0-9]*)$/ : /^(-?)(0|[1-9][0-9]*)\.([0-9]+)$/;
  const m = re.exec(raw);
  if (!m || (s > 0 && m[3].length !== s)) return null;
  const digits = s === 0 ? m[2] : m[2] + m[3];
  const n = Number(digits);
  if (!Number.isSafeInteger(n)) return null;
  return m[1] === "-" && n !== 0 ? -n : n;
}

export function arbDecimal53(opts = {}) {
  const scale = Math.max(0, Math.min(12, Math.trunc(opts.scale ?? 2)));
  const minScaled = Math.max(MIN_SAFE, Math.trunc(opts.minScaled ?? opts.min ?? -100000));
  const maxScaled = Math.min(MAX_SAFE, Math.trunc(opts.maxScaled ?? opts.max ?? 100000));
  const asString = opts.format !== "scaledInt";
  const inner = arbInt({ min: minScaled, max: maxScaled });
  const fmt = (n) => (asString ? formatScaledDecimal(n, scale) : n);

  return {
    kind: "decimal53",
    scale,
    minScaled,
    maxScaled,
    boundaries() {
      return inner.boundaries().map(fmt);
    },
    generate(rng) {
      return fmt(inner.generate(rng));
    },
    shrink(v) {
      const scaled = parseScaledDecimal(v, scale);
      if (scaled === null) return [];
      return inner.shrink(scaled).map(fmt);
    },
    validate(v) {
      const scaled = parseScaledDecimal(v, scale);
      return scaled !== null && scaled >= minScaled && scaled <= maxScaled;
    },
  };
}

export function arbBool() {
  return {
    kind: "bool",
    boundaries() {
      return [false, true];
    },
    generate(rng) {
      return rng.nextBool();
    },
    shrink(v) {
      return v ? [false] : [];
    },
    validate(v) {
      return typeof v === "boolean";
    },
  };
}

export function arbFloat64(opts = {}) {
  const lo = Number.isFinite(opts.min) ? Number(opts.min) : -1000;
  const hi = Number.isFinite(opts.max) ? Number(opts.max) : 1000;
  const inRange = (x) => typeof x === "number" && Number.isFinite(x) && x >= lo && x <= hi;
  return {
    kind: "float64",
    min: lo,
    max: hi,
    boundaries() {
      return [lo, hi, 0, 1, -1, 0.5, -0.5].filter((v, i, a) => inRange(v) && a.indexOf(v) === i);
    },
    generate(rng) {
      const v = lo + rng.nextFloat() * (hi - lo);
      return Object.is(v, -0) ? 0 : v;
    },
    shrink(v) {
      const target = lo <= 0 && 0 <= hi ? 0 : lo > 0 ? lo : hi;
      if (!inRange(v) || v === target) return [];
      const out = [target];
      const trunc = Math.trunc(v);
      if (trunc !== v && inRange(trunc)) out.push(trunc);
      const mid = (v + target) / 2;
      if (mid !== v && mid !== target && inRange(mid)) out.push(mid);
      return out;
    },
    validate(v) {
      return inRange(v);
    },
  };
}

const DEFAULT_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-./:";

export function arbText(opts = {}) {
  const minLen = Math.max(0, Math.trunc(opts.minLen ?? 0));
  const maxLen = Math.max(minLen, Math.trunc(opts.maxLen ?? 24));
  const alphabet = typeof opts.alphabet === "string" && opts.alphabet.length > 0 ? opts.alphabet : DEFAULT_ALPHABET;
  const inRange = (s) => typeof s === "string" && s.length >= minLen && s.length <= maxLen && (typeof s.isWellFormed !== "function" || s.isWellFormed());

  return {
    kind: "text",
    minLen,
    maxLen,
    boundaries() {
      const base = ["", "a", "0", " ", "a\"b\\c\nd", "taut"];
      const out = [];
      for (const s of base) {
        if (inRange(s) && !out.includes(s)) out.push(s);
      }
      if (minLen > 0) {
        const minStr = alphabet[0].repeat(minLen);
        if (!out.includes(minStr)) out.unshift(minStr);
      }
      return out;
    },
    generate(rng) {
      const len = rng.nextInt(minLen, maxLen);
      let s = "";
      for (let i = 0; i < len; i++) {
        s += alphabet[rng.nextInt(0, alphabet.length - 1)];
      }
      return s;
    },
    shrink(v) {
      if (typeof v !== "string" || v.length <= minLen) return [];
      const out = [];
      const seen = new Set([v]);
      const push = (s) => {
        if (s.length >= minLen && s.length <= maxLen && !seen.has(s)) {
          seen.add(s);
          out.push(s);
        }
      };
      if (minLen === 0) push("");
      const half = Math.max(minLen, Math.floor(v.length / 2));
      push(v.slice(0, half));
      push(v.slice(v.length - half));
      for (let i = 0; i < Math.min(v.length, 12); i++) {
        push(v.slice(0, i) + v.slice(i + 1));
      }
      // Simplify characters toward alphabet[0]
      const simplest = alphabet[0];
      for (let i = 0; i < Math.min(v.length, 8); i++) {
        if (v[i] !== simplest) {
          push(v.slice(0, i) + simplest + v.slice(i + 1));
        }
      }
      return out;
    },
    validate(v) {
      return inRange(v);
    },
  };
}

export function arbArray(elemArb, opts = {}) {
  const minLen = Math.max(0, Math.trunc(opts.minLen ?? 0));
  const maxLen = Math.max(minLen, Math.trunc(opts.maxLen ?? 12));

  return {
    kind: "array",
    minLen,
    maxLen,
    boundaries() {
      const out = [];
      if (minLen === 0) out.push([]);
      const eb = elemArb.boundaries();
      if (eb.length > 0) {
        if (minLen <= 1 && maxLen >= 1) out.push([eb[0]]);
        if (eb.length > 1 && minLen <= 2 && maxLen >= 2) out.push([eb[0], eb[1]]);
      }
      if (out.length === 0 && eb.length > 0) {
        out.push(Array.from({ length: minLen }, () => eb[0]));
      }
      return out;
    },
    generate(rng, depth = 0) {
      const cap = depth >= 4 ? Math.min(maxLen, minLen + 2) : maxLen;
      const len = rng.nextInt(minLen, cap);
      const out = [];
      for (let i = 0; i < len; i++) out.push(elemArb.generate(rng, depth + 1));
      return out;
    },
    shrink(arr) {
      if (!Array.isArray(arr)) return [];
      const out = [];
      if (arr.length > minLen) {
        if (minLen === 0) out.push([]);
        const half = Math.max(minLen, Math.floor(arr.length / 2));
        if (half < arr.length) {
          out.push(arr.slice(0, half));
          out.push(arr.slice(arr.length - half));
        }
        for (let i = 0; i < Math.min(arr.length, 10); i++) {
          out.push([...arr.slice(0, i), ...arr.slice(i + 1)]);
        }
      }
      for (let i = 0; i < Math.min(arr.length, 8); i++) {
        for (const shrunkElem of elemArb.shrink(arr[i]).slice(0, 4)) {
          const next = arr.slice();
          next[i] = shrunkElem;
          out.push(next);
        }
      }
      return out;
    },
    validate(arr) {
      return Array.isArray(arr) && arr.length >= minLen && arr.length <= maxLen && arr.every((x) => elemArb.validate(x));
    },
  };
}

export function arbOption(innerArb, opts = {}) {
  const repr = opts.repr || "wire"; // "wire" | "taut" | "tagged"
  const mkNone = () =>
    repr === "taut" ? { _tag: 0, tag: "None" } : repr === "tagged" ? { tag: "None" } : null;
  const mkSome = (v) =>
    repr === "taut" ? { _tag: 1, _0: v, tag: "Some", value: v } : repr === "tagged" ? { tag: "Some", value: v } : v;
  const isNone = (x) =>
    repr === "taut"
      ? x !== null && typeof x === "object" && (x._tag === 0 || x.tag === "None")
      : repr === "tagged"
        ? x !== null && typeof x === "object" && x.tag === "None"
        : x === null;
  const unwrapSome = (x) =>
    repr === "taut" ? (Object.hasOwn(x, "_0") ? x._0 : x.value) : repr === "tagged" ? x.value : x;

  return {
    kind: "option",
    repr,
    boundaries() {
      const out = [mkNone()];
      for (const b of innerArb.boundaries().slice(0, 3)) out.push(mkSome(b));
      return out;
    },
    generate(rng, depth = 0) {
      if (rng.nextBool(0.25)) return mkNone();
      return mkSome(innerArb.generate(rng, depth + 1));
    },
    shrink(v) {
      if (isNone(v)) return [];
      const innerVal = unwrapSome(v);
      return [mkNone(), ...innerArb.shrink(innerVal).map(mkSome)];
    },
    validate(v) {
      if (isNone(v)) return true;
      if (repr === "taut" && (v === null || typeof v !== "object" || (v._tag !== 1 && v.tag !== "Some"))) return false;
      if (repr === "tagged" && (v === null || typeof v !== "object" || v.tag !== "Some")) return false;
      return innerArb.validate(unwrapSome(v));
    },
  };
}

export function arbStruct(fields, opts = {}) {
  const keys = Object.keys(fields);
  const invariant = typeof opts.invariant === "function" ? opts.invariant : null;
  const schema = opts.schema && typeof opts.schema._decode === "function" ? opts.schema : null;
  const maxAttempts = Math.max(16, Math.trunc(opts.maxAttempts ?? 128));

  const accepts = (obj) => {
    if (!obj || typeof obj !== "object") return false;
    for (const k of keys) {
      if (!Object.hasOwn(obj, k) || !fields[k].validate(obj[k])) return false;
    }
    if (invariant && !invariant(obj)) return false;
    if (schema) {
      const dec = schema._decode(obj);
      if (!dec || !dec.ok) return false;
    }
    return true;
  };

  return {
    kind: "struct",
    name: opts.name || "Struct",
    boundaries() {
      const perField = keys.map((k) => fields[k].boundaries());
      const out = [];
      // First boundary vector (all minimum/first boundaries)
      if (perField.every((b) => b.length > 0)) {
        const base = {};
        for (let i = 0; i < keys.length; i++) base[keys[i]] = perField[i][0];
        if (accepts(base)) out.push(base);
        // Vary one field across its boundary points
        for (let i = 0; i < keys.length; i++) {
          for (let j = 1; j < Math.min(perField[i].length, 5); j++) {
            const cand = { ...base, [keys[i]]: perField[i][j] };
            if (accepts(cand)) out.push(cand);
          }
        }
        // All-max boundary vector
        const hi = {};
        for (let i = 0; i < keys.length; i++) hi[keys[i]] = perField[i][Math.min(1, perField[i].length - 1)];
        if (accepts(hi)) out.push(hi);
      }
      return out;
    },
    generate(rng, depth = 0) {
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const obj = {};
        for (const k of keys) obj[k] = fields[k].generate(rng, depth + 1);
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
  const repr = opts.repr || "wire"; // "wire" (`{ tag, value/values/fields }`) | "taut" (`{ _tag, _0... }`)
  const maxDepth = Math.max(1, Math.trunc(opts.maxDepth ?? 4));
  const resolveArb = (a) => (typeof a === "function" ? a() : a);

  const mkVariant = (vi, v, payload) => {
    if (v.kind === "unit" || (!v.value && !v.tuple && !v.fields)) {
      return repr === "taut" ? { _tag: vi, tag: v.tag } : { tag: v.tag };
    }
    if (v.value) {
      return repr === "taut" ? { _tag: vi, _0: payload, tag: v.tag } : { tag: v.tag, value: payload };
    }
    if (v.tuple) {
      if (repr === "taut") {
        const o = { _tag: vi, tag: v.tag };
        for (let i = 0; i < payload.length; i++) o[`_${i}`] = payload[i];
        return o;
      }
      return { tag: v.tag, values: payload };
    }
    if (v.fields) {
      return repr === "taut" ? { _tag: vi, tag: v.tag, ...payload } : { tag: v.tag, ...payload };
    }
    return { tag: v.tag };
  };

  const isTerminal = (v) => v.kind === "unit" || (!v.recursive && !v.value && !v.tuple && !v.fields);
  const terminalIndices = variants.map((v, i) => (isTerminal(v) ? i : -1)).filter((i) => i >= 0);

  return {
    kind: "adt",
    name: opts.name || "Adt",
    boundaries() {
      const out = [];
      for (let i = 0; i < variants.length; i++) {
        const v = variants[i];
        if (v.kind === "unit" || (!v.value && !v.tuple && !v.fields)) {
          out.push(mkVariant(i, v, undefined));
        } else if (v.value && !v.recursive) {
          const b = resolveArb(v.value).boundaries();
          if (b.length > 0) out.push(mkVariant(i, v, b[0]));
        } else if (v.fields && !v.recursive) {
          const fa = arbStruct(v.fields);
          const b = fa.boundaries();
          if (b.length > 0) out.push(mkVariant(i, v, b[0]));
        }
      }
      return out;
    },
    generate(rng, depth = 0) {
      let vi;
      if (depth >= maxDepth && terminalIndices.length > 0) {
        vi = rng.pick(terminalIndices);
      } else {
        vi = rng.nextInt(0, variants.length - 1);
      }
      const v = variants[vi];
      if (v.kind === "unit" || (!v.value && !v.tuple && !v.fields)) {
        return mkVariant(vi, v, undefined);
      }
      if (v.value) {
        return mkVariant(vi, v, resolveArb(v.value).generate(rng, depth + 1));
      }
      if (v.tuple) {
        return mkVariant(vi, v, v.tuple.map((a) => resolveArb(a).generate(rng, depth + 1)));
      }
      if (v.fields) {
        const payload = {};
        for (const [k, a] of Object.entries(v.fields)) {
          payload[k] = resolveArb(a).generate(rng, depth + 1);
        }
        return mkVariant(vi, v, payload);
      }
      return mkVariant(vi, v, undefined);
    },
    shrink(val) {
      if (!val || typeof val !== "object") return [];
      const vi = variants.findIndex((v, i) => val.tag === v.tag || val._tag === i);
      if (vi < 0) return [];
      const v = variants[vi];
      const out = [];
      // Shrink to simpler (unit / earlier) variants first
      for (const ti of terminalIndices) {
        if (ti !== vi) out.push(mkVariant(ti, variants[ti], undefined));
      }
      if (v.value) {
        const raw = Object.hasOwn(val, "value") ? val.value : val._0;
        for (const sv of resolveArb(v.value).shrink(raw).slice(0, 8)) {
          out.push(mkVariant(vi, v, sv));
        }
      } else if (v.tuple) {
        const arr = Array.isArray(val.values) ? val.values : v.tuple.map((_, i) => val[`_${i}`]);
        for (let i = 0; i < v.tuple.length; i++) {
          for (const sv of resolveArb(v.tuple[i]).shrink(arr[i]).slice(0, 4)) {
            const nxt = arr.slice();
            nxt[i] = sv;
            out.push(mkVariant(vi, v, nxt));
          }
        }
      } else if (v.fields) {
        for (const [k, a] of Object.entries(v.fields)) {
          for (const sv of resolveArb(a).shrink(val[k]).slice(0, 4)) {
            const payload = {};
            for (const fk of Object.keys(v.fields)) payload[fk] = fk === k ? sv : val[fk];
            out.push(mkVariant(vi, v, payload));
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
      if (v.value) {
        const raw = Object.hasOwn(val, "value") ? val.value : val._0;
        return resolveArb(v.value).validate(raw);
      }
      if (v.tuple) {
        const arr = Array.isArray(val.values) ? val.values : v.tuple.map((_, i) => val[`_${i}`]);
        return arr.length === v.tuple.length && v.tuple.every((a, i) => resolveArb(a).validate(arr[i]));
      }
      if (v.fields) {
        return Object.entries(v.fields).every(([k, a]) => resolveArb(a).validate(val[k]));
      }
      return true;
    },
  };
}

// ---------------------------------------------------------------------------
// 3. Schema-Driven Derivation (Structured Descriptors + Live `<Type>.schema`)
// ---------------------------------------------------------------------------

/**
 * Pairs a compiled Taut `<Type>.schema` runtime descriptor (`{ _tautSchema, _decode, _encode }`)
 * with its structural generation spec so generated & shrunk candidates are both
 * type-directed AND validated/decoded through the real compiled `<Type>.schema`.
 */
export function attachPropSpec(compiledSchema, spec) {
  return Object.freeze({
    _tautSchema: compiledSchema?._tautSchema ?? "Custom",
    _mode: compiledSchema?._mode ?? "wire",
    _decode: compiledSchema?._decode,
    _encode: compiledSchema?._encode,
    _propSpec: spec,
  });
}

function wrapWithCompiledSchema(baseArb, compiledSchema) {
  if (!compiledSchema || typeof compiledSchema._decode !== "function") return baseArb;
  const decodeWire = (v) => {
    const r = compiledSchema._decode(v);
    if (r && r.ok) return { ok: true, value: r.value };
    return { ok: false, value: undefined };
  };
  const encodeIfPossible = (v) => {
    if (typeof compiledSchema._encode !== "function") return v;
    try {
      const e = compiledSchema._encode(v);
      return e && e.ok ? e.value : v;
    } catch {
      return v;
    }
  };
  return {
    kind: `schema(${compiledSchema._tautSchema || baseArb.kind})`,
    schema: compiledSchema,
    boundaries() {
      const out = [];
      for (const b of baseArb.boundaries()) {
        const d = decodeWire(b);
        if (d.ok) out.push(d.value);
      }
      return out;
    },
    generate(rng, depth = 0) {
      for (let i = 0; i < 128; i++) {
        const raw = baseArb.generate(rng, depth);
        const d = decodeWire(raw);
        if (d.ok) return d.value;
      }
      const b = this.boundaries();
      if (b.length > 0) return b[0];
      throw new Error(`arbitraryFromSchema(${compiledSchema._tautSchema}): failed to satisfy schema._decode`);
    },
    shrink(val) {
      const wire = encodeIfPossible(val);
      const out = [];
      for (const cand of baseArb.shrink(wire)) {
        const d = decodeWire(cand);
        if (d.ok) out.push(d.value);
      }
      return out;
    },
    validate(val) {
      const d = decodeWire(val);
      if (d.ok) return true;
      const wire = encodeIfPossible(val);
      return decodeWire(wire).ok;
    },
    decodeCandidate(raw) {
      return decodeWire(raw);
    },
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
  if (optM) return arbOption(deriveFromTautSchemaTag(optM[1]), { repr: "wire" });
  return null;
}

/**
 * Derives a deterministic `Arbitrary` directly from a structured Taut schema
 * descriptor OR a compiled `<Type>.schema` runtime descriptor.
 */
export function arbitraryFromSchema(desc, opts = {}) {
  if (!desc || typeof desc !== "object") {
    throw new TypeError("arbitraryFromSchema: expected schema descriptor or Arbitrary");
  }
  if (typeof desc.generate === "function" && typeof desc.shrink === "function") {
    return desc;
  }
  // Live compiled `<Type>.schema` runtime descriptor
  if (typeof desc._tautSchema === "string" && typeof desc._decode === "function") {
    const spec = opts.spec ?? desc._propSpec;
    const base = spec ? arbitraryFromSchema(spec) : deriveFromTautSchemaTag(desc._tautSchema);
    if (!base) {
      throw new Error(
        `arbitraryFromSchema: compiled schema '${desc._tautSchema}' needs a structural spec via attachPropSpec(schema, spec) or opts.spec`,
      );
    }
    return wrapWithCompiledSchema(base, desc);
  }

  switch (desc.kind) {
    case "int":
      return arbInt(desc);
    case "int32":
      return arbInt32(desc);
    case "decimal53":
      return arbDecimal53(desc);
    case "bool":
      return arbBool();
    case "float64":
      return arbFloat64(desc);
    case "text":
      return arbText(desc);
    case "array":
      return arbArray(arbitraryFromSchema(desc.elem), desc);
    case "option":
      return arbOption(arbitraryFromSchema(desc.inner), desc);
    case "struct": {
      const fields = {};
      for (const [k, fdesc] of Object.entries(desc.fields ?? {})) {
        fields[k] = arbitraryFromSchema(fdesc);
      }
      return arbStruct(fields, desc);
    }
    case "adt": {
      const variants = (desc.variants ?? []).map((v) => ({
        ...v,
        ...(v.value ? { value: typeof v.value === "function" ? v.value : arbitraryFromSchema(v.value) } : {}),
        ...(v.tuple ? { tuple: v.tuple.map((t) => (typeof t === "function" ? t : arbitraryFromSchema(t))) } : {}),
        ...(v.fields
          ? {
              fields: Object.fromEntries(
                Object.entries(v.fields).map(([k, fd]) => [k, typeof fd === "function" ? fd : arbitraryFromSchema(fd)]),
              ),
            }
          : {}),
      }));
      return arbAdt(variants, desc);
    }
    default:
      throw new Error(`arbitraryFromSchema: unsupported schema kind '${String(desc.kind)}'`);
  }
}

// ---------------------------------------------------------------------------
// 4. Z3 Boundary / Inhabitation Witness Extraction (`tautc verify --json`)
// ---------------------------------------------------------------------------

function parseSmtValue(raw) {
  if (typeof raw === "number" || typeof raw === "boolean") return raw;
  if (raw === null || raw === undefined) return raw;
  if (typeof raw === "object") return raw;
  const s = String(raw).trim();
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^-?\d+$/.test(s)) {
    const n = Number(s);
    return Number.isSafeInteger(n) ? n : BigInt(s);
  }
  const negM = /^\(\s*-\s*(\d+)\s*\)$/.exec(s);
  if (negM) return -Number(negM[1]);
  const strM = /^"(.*)"$/.exec(s);
  if (strM) return strM[1].replace(/""/g, "\"");
  if (/^-?\d+\.\d+$/.test(s)) return Number(s);
  return s;
}

function parseModelObject(modelObj) {
  if (!modelObj || typeof modelObj !== "object" || Array.isArray(modelObj)) return null;
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(modelObj)) {
    if (k.startsWith("__") || k.startsWith("taut_")) continue;
    out[k] = parseSmtValue(v);
    count++;
  }
  return count > 0 ? out : null;
}

/**
 * Extracts concrete Z3 boundary/inhabitation/counterexample witnesses from JSON
 * emitted by `tautc verify --json`, `tautc verify --witnesses`, or `tautc audit --witnesses --json`.
 */
export function extractZ3Witnesses(input, opts = {}) {
  const data = typeof input === "string" ? JSON.parse(input) : input;
  const fnFilter = opts.fnName ? String(opts.fnName) : null;
  const witnesses = [];
  const seen = new Set();

  const pushWitness = (val, source) => {
    if (val === undefined) return;
    const key = JSON.stringify(val, (_, v) => (typeof v === "bigint" ? `${v}n` : v));
    if (seen.has(key)) return;
    seen.add(key);
    witnesses.push({ value: val, source });
  };

  if (Array.isArray(data)) {
    for (let i = 0; i < data.length; i++) pushWitness(data[i], `array[${i}]`);
    return witnesses;
  }
  if (!data || typeof data !== "object") return witnesses;

  // Explicit `{ witnesses: [...] }` format (from `--witnesses`)
  if (Array.isArray(data.witnesses)) {
    for (let i = 0; i < data.witnesses.length; i++) {
      const w = data.witnesses[i];
      if (w && typeof w === "object" && "value" in w) {
        if (!fnFilter || !w.fnName || w.fnName === fnFilter) {
          pushWitness(w.value, w.source || `witness[${i}]`);
        }
      } else if (w && typeof w === "object" && w.model) {
        if (!fnFilter || !w.fnName || w.fnName === fnFilter) {
          const parsed = parseModelObject(w.model);
          if (parsed) pushWitness(parsed, w.source || `witness[${i}]`);
        }
      } else {
        pushWitness(w, `witness[${i}]`);
      }
    }
  }

  // `tautc verify --json` format (`modules[].functions[].{vacuity, ok_reachable, inhabitation, vcs}`)
  if (Array.isArray(data.modules)) {
    for (const mod of data.modules) {
      if (!Array.isArray(mod.functions)) continue;
      for (const fn of mod.functions) {
        if (fnFilter && fn.fnName !== fnFilter && fn.fn_name !== fnFilter) continue;
        const fLabel = `${mod.module ?? mod.module_name ?? "Mod"}.${fn.fnName ?? fn.fn_name ?? "fn"}`;
        for (const checkKey of ["inhabitation", "ok_reachable", "okReachable", "vacuity"]) {
          const chk = fn[checkKey];
          if (chk && chk.model) {
            const parsed = parseModelObject(chk.model);
            if (parsed) pushWitness(parsed, `${fLabel}.${checkKey}`);
          }
        }
        if (Array.isArray(fn.vcs)) {
          for (const vc of fn.vcs) {
            if (vc && vc.model) {
              const parsed = parseModelObject(vc.model);
              if (parsed) pushWitness(parsed, `${fLabel}.${vc.id ?? "vc"}`);
            }
          }
        }
      }
    }
  }

  return witnesses;
}

// ---------------------------------------------------------------------------
// 5. Property Runner (`forAll` / `assertProperty`) with Z3-First Seeding & Shrinking
// ---------------------------------------------------------------------------

function normalizeWitnessForArb(arb, w) {
  const raw = w && typeof w === "object" && "value" in w && Object.keys(w).length <= 2 && "source" in w ? w.value : w;
  if (typeof arb.decodeCandidate === "function") {
    const d = arb.decodeCandidate(raw);
    if (d.ok) return { ok: true, value: d.value };
    // If witness is a single-field model `{ x: 42 }` for a scalar arbitrary, unwrap the sole value.
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const vals = Object.values(raw);
      if (vals.length === 1) {
        const d1 = arb.decodeCandidate(vals[0]);
        if (d1.ok) return { ok: true, value: d1.value };
      }
    }
    return { ok: false, value: undefined };
  }
  if (arb.validate(raw)) return { ok: true, value: raw };
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const vals = Object.values(raw);
    if (vals.length === 1 && arb.validate(vals[0])) return { ok: true, value: vals[0] };
  }
  return { ok: false, value: undefined };
}

function runPredicate(predicate, value) {
  try {
    const r = predicate(value);
    if (r === false) return { passed: false, error: new Error("Property returned false") };
    return { passed: true, error: null };
  } catch (err) {
    return { passed: false, error: err instanceof Error ? err : new Error(String(err)) };
  }
}

function shrinkFailure(arb, failingVal, predicate, maxShrinks) {
  let current = failingVal;
  let lastError = runPredicate(predicate, current).error;
  let steps = 0;

  while (steps < maxShrinks) {
    const candidates = arb.shrink(current);
    let improved = false;
    for (const cand of candidates) {
      if (steps >= maxShrinks) break;
      steps++;
      const res = runPredicate(predicate, cand);
      if (!res.passed) {
        current = cand;
        lastError = res.error;
        improved = true;
        break;
      }
    }
    if (!improved) break;
  }

  return { shrunk: current, shrinkSteps: steps, error: lastError };
}

/**
 * Executes a deterministic property check:
 *   1. Z3 boundary/inhabitation witnesses (`opts.z3Json` / `opts.witnesses`) FIRST
 *   2. Deterministic schema boundary seeds SECOND
 *   3. Seeded `xoshiro128**` random trials THIRD
 * On the first failure, deterministically shrinks the counterexample.
 */
export function forAll(arbOrSchema, predicate, opts = {}) {
  const arb = arbitraryFromSchema(arbOrSchema, opts);
  const seed = Math.trunc(opts.seed ?? 0x5eed1234) >>> 0;
  const numTrials = Math.max(1, Math.trunc(opts.numTrials ?? 100));
  const maxShrinks = Math.max(0, Math.trunc(opts.maxShrinks ?? 500));
  const rng = createRng(seed);

  const rawWitnesses = [];
  if (opts.z3Json !== undefined && opts.z3Json !== null) {
    for (const w of extractZ3Witnesses(opts.z3Json, { fnName: opts.fnName })) rawWitnesses.push(w);
  }
  if (Array.isArray(opts.witnesses)) {
    for (const w of opts.witnesses) rawWitnesses.push(w);
  }

  let trialsRun = 0;
  let witnessTrialsRun = 0;
  let boundaryTrialsRun = 0;
  let randomTrialsRun = 0;

  const tryCandidate = (val, phase, witnessSource = null) => {
    trialsRun++;
    if (phase === "z3_witness") witnessTrialsRun++;
    else if (phase === "boundary") boundaryTrialsRun++;
    else randomTrialsRun++;

    const res = runPredicate(predicate, val);
    if (res.passed) return null;

    const { shrunk, shrinkSteps, error } = shrinkFailure(arb, val, predicate, maxShrinks);
    return {
      ok: false,
      seed,
      trialsRun,
      witnessTrialsRun,
      boundaryTrialsRun,
      randomTrialsRun,
      failure: {
        phase,
        trialIndex: trialsRun - 1,
        ...(witnessSource ? { witnessSource } : {}),
        original: val,
        shrunk,
        shrinkSteps,
        error: error?.message ?? String(error),
      },
    };
  };

  // Phase 1: Z3 witnesses FIRST!
  for (const w of rawWitnesses) {
    const norm = normalizeWitnessForArb(arb, w);
    if (!norm.ok) continue;
    const src = w && typeof w === "object" && "source" in w ? w.source : "witness";
    const fail = tryCandidate(norm.value, "z3_witness", src);
    if (fail) return fail;
  }

  // Phase 2: Schema boundary seeds SECOND!
  if (opts.includeBoundaries !== false) {
    for (const b of arb.boundaries()) {
      const fail = tryCandidate(b, "boundary");
      if (fail) return fail;
    }
  }

  // Phase 3: Seeded xoshiro128** random trials THIRD!
  for (let i = 0; i < numTrials; i++) {
    const val = arb.generate(rng, 0);
    const fail = tryCandidate(val, "random");
    if (fail) return fail;
  }

  return {
    ok: true,
    seed,
    trialsRun,
    witnessTrialsRun,
    boundaryTrialsRun,
    randomTrialsRun,
    failure: null,
  };
}

export function assertProperty(arbOrSchema, predicate, opts = {}) {
  const res = forAll(arbOrSchema, predicate, opts);
  if (!res.ok) {
    throw new Error(
      `Property failed in phase=${res.failure.phase} (seed=${res.seed}, shrunk after ${res.failure.shrinkSteps} steps): ${res.failure.error} | shrunk=${JSON.stringify(res.failure.shrunk)}`,
    );
  }
  return res;
}
