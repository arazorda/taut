/**
 * Taut Optional Ecosystem Package — `taut-edge` vendor adapter shims
 * (`runtime/edge_adapter.mjs`).
 *
 * Provides:
 *  1. Strict lineage-checked causal read-after-write coordinator (`loadAfter`)
 *     backed by abstract `CommittedPos { source_id, restart_epoch, seq }`
 *     returning `{ tag: "Fresh", value, observed } | { tag: "Unavailable", reason } | { tag: "TimedOut", elapsedMs }`.
 *  2. Vendor position adapters:
 *     - Postgres LSN (`postgresLsnAdapter`: `XX/YYYYYYYY` + timeline `restart_epoch` + `WAIT FOR LSN`)
 *     - Cloudflare D1 Sessions (`d1SessionAdapter`: `x-d1-bookmark` + session epoch)
 *     - LiteFS TXID (`litefsTxidAdapter`: 16-hex-digit TXID + cluster generation `restart_epoch`)
 *  3. Fail-closed HTTP header helpers matching `Edge.Cache` (`103 Early Hints`,
 *     `Surrogate-Key`/`Cache-Tag`, and strictly gated `Speculation-Rules`).
 */

function assertPos(pos, label = "CommittedPos") {
  if (!pos || typeof pos !== "object") {
    throw new TypeError(`${label} must be an object`);
  }
  if (typeof pos.source_id !== "string" || pos.source_id.length === 0) {
    throw new TypeError(`${label}.source_id must be a non-empty string`);
  }
  if (!Number.isInteger(pos.restart_epoch) || pos.restart_epoch < 0) {
    throw new RangeError(`${label}.restart_epoch must be a non-negative integer`);
  }
  if (!Number.isInteger(pos.seq) || pos.seq < 0) {
    throw new RangeError(`${label}.seq must be a non-negative integer`);
  }
  return pos;
}

export function isSameLineage(a, b) {
  assertPos(a, "a");
  assertPos(b, "b");
  return a.source_id === b.source_id && a.restart_epoch === b.restart_epoch;
}

export function satisfiesPos(observed, required) {
  return isSameLineage(observed, required) && observed.seq >= required.seq;
}

/**
 * Causal read-after-write polling helper matching `Edge.Causal.resolve_read`.
 * Never reports `Fresh` when `(source_id, restart_epoch)` differs; returns
 * `TimedOut` when the replica lags behind `requiredPos.seq` past `deadlineMs`.
 */
export async function loadAfter(requiredPos, opts = {}) {
  const required = assertPos(requiredPos, "requiredPos");
  const deadlineMs = Math.max(0, Number(opts.deadlineMs ?? 500));
  const pollIntervalMs = Math.max(1, Number(opts.pollIntervalMs ?? 15));
  const now = typeof opts.now === "function" ? opts.now : () => Date.now();
  const sleep =
    typeof opts.sleep === "function"
      ? opts.sleep
      : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const readCurrent = opts.readCurrent;
  if (typeof readCurrent !== "function") {
    throw new TypeError("loadAfter requires a readCurrent() callback");
  }

  const start = now();
  while (true) {
    const sample = await readCurrent();
    if (!sample || !sample.observed) {
      return { tag: "Unavailable", reason: "no-replica-position" };
    }
    const observed = assertPos(sample.observed, "observed");
    if (!isSameLineage(observed, required)) {
      return {
        tag: "Unavailable",
        reason: "lineage-mismatch",
        observed,
        required,
      };
    }
    if (observed.seq >= required.seq) {
      return {
        tag: "Fresh",
        value: sample.value,
        observed,
      };
    }
    const elapsedMs = Math.max(0, now() - start);
    if (elapsedMs >= deadlineMs) {
      return {
        tag: "TimedOut",
        elapsedMs,
        observed,
        required,
      };
    }
    const remaining = Math.max(0, deadlineMs - elapsedMs);
    await sleep(Math.min(pollIntervalMs, remaining));
  }
}

// ============================================================================
// 1. PostgreSQL LSN Adapter (`XX/YYYYYYYY`, timeline = restart_epoch)
// ============================================================================

export function postgresLsnAdapter({ clusterId = "primary", timeline = 1 } = {}) {
  const sourceId = `pg:${clusterId}`;
  if (!Number.isInteger(timeline) || timeline < 0) {
    throw new RangeError("PostgreSQL timeline must be a non-negative integer");
  }

  const parseLsn = (lsnStr, epoch = timeline) => {
    const m = /^([0-9A-Fa-f]{1,8})\/([0-9A-Fa-f]{1,8})$/.exec(String(lsnStr).trim());
    if (!m) throw new Error(`Invalid PostgreSQL LSN: ${lsnStr}`);
    const hi = BigInt(`0x${m[1]}`);
    const lo = BigInt(`0x${m[2]}`);
    const combined = (hi << 32n) | lo;
    if (combined > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new RangeError(`LSN exceeds safe integer range: ${lsnStr}`);
    }
    return {
      source_id: sourceId,
      restart_epoch: epoch,
      seq: Number(combined),
    };
  };

  const formatLsn = (pos) => {
    assertPos(pos, "pgPos");
    const n = BigInt(pos.seq);
    const hi = (n >> 32n).toString(16).toUpperCase();
    const lo = (n & 0xffffffffn).toString(16).toUpperCase().padStart(8, "0");
    return `${hi}/${lo}`;
  };

  const buildWaitForLsnStatement = (pos, timeoutMs = 500) => {
    const lsn = formatLsn(pos);
    const clampedTimeout = Math.max(0, Math.floor(Number(timeoutMs)));
    return {
      sql: `WAIT FOR LSN '${lsn}' WITH (timeout '${clampedTimeout}ms')`,
      lsn,
      timeoutMs: clampedTimeout,
      source_id: pos.source_id,
      restart_epoch: pos.restart_epoch,
    };
  };

  return {
    sourceId,
    timeline,
    parseLsn,
    formatLsn,
    buildWaitForLsnStatement,
    loadAfter,
  };
}

// ============================================================================
// 2. Cloudflare D1 Sessions Adapter (`x-d1-bookmark` + restart_epoch)
// ============================================================================

export function d1SessionAdapter({ databaseId = "default", epoch = 0 } = {}) {
  const sourceId = `d1:${databaseId}`;
  if (!Number.isInteger(epoch) || epoch < 0) {
    throw new RangeError("D1 session epoch must be a non-negative integer");
  }

  const parseBookmark = (bookmark) => {
    const m = /^d1:([^:]+):(\d+):(\d+)$/.exec(String(bookmark).trim());
    if (!m) throw new Error(`Invalid D1 bookmark token: ${bookmark}`);
    return {
      source_id: `d1:${m[1]}`,
      restart_epoch: Number.parseInt(m[2], 10),
      seq: Number.parseInt(m[3], 10),
    };
  };

  const formatBookmark = (pos) => {
    assertPos(pos, "d1Pos");
    if (!pos.source_id.startsWith("d1:")) {
      throw new Error(`Expected d1: source_id, got ${pos.source_id}`);
    }
    const db = pos.source_id.slice(3);
    return `d1:${db}:${pos.restart_epoch}:${pos.seq}`;
  };

  const sessionHeaders = (pos) => ({
    "x-d1-bookmark": formatBookmark(pos),
  });

  return {
    sourceId,
    epoch,
    parseBookmark,
    formatBookmark,
    sessionHeaders,
    loadAfter,
  };
}

// ============================================================================
// 3. LiteFS TXID Adapter (16-hex-digit TXID + cluster generation restart_epoch)
// ============================================================================

export function litefsTxidAdapter({ clusterId = "litefs", generation = 1 } = {}) {
  const sourceId = `litefs:${clusterId}`;
  if (!Number.isInteger(generation) || generation < 0) {
    throw new RangeError("LiteFS generation must be a non-negative integer");
  }

  const parseTxid = (txidHex, gen = generation) => {
    const clean = String(txidHex).trim();
    if (!/^[0-9A-Fa-f]{1,16}$/.test(clean)) {
      throw new Error(`Invalid LiteFS TXID: ${txidHex}`);
    }
    const big = BigInt(`0x${clean}`);
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new RangeError(`LiteFS TXID exceeds safe integer range: ${txidHex}`);
    }
    return {
      source_id: sourceId,
      restart_epoch: gen,
      seq: Number(big),
    };
  };

  const formatTxid = (pos) => {
    assertPos(pos, "litefsPos");
    return BigInt(pos.seq).toString(16).padStart(16, "0");
  };

  const consistencyCookie = (pos) => `txid=${formatTxid(pos)}; Path=/; SameSite=Lax`;

  return {
    sourceId,
    generation,
    parseTxid,
    formatTxid,
    consistencyCookie,
    loadAfter,
  };
}

// ============================================================================
// 4. Fail-Closed Edge Cache Header Helpers (mirroring `Edge.Cache`)
// ============================================================================

export function buildEarlyHintsHeader(hints) {
  return (hints || [])
    .filter((h) => h && typeof h.href === "string" && h.href.length > 0)
    .map((h) => {
      const rel = h.rel === "modulepreload" || h.rel === "preconnect" ? h.rel : "preload";
      let out = `<${h.href}>; rel=${rel}`;
      if (h.as) out += `; as=${h.as}`;
      if (h.crossorigin) out += "; crossorigin";
      return out;
    })
    .join(", ");
}

export function buildCacheTagHeaders(tags) {
  const clean = (tags || []).map((t) => String(t).trim()).filter((t) => t.length > 0);
  return {
    "Surrogate-Key": clean.join(" "),
    "Cache-Tag": clean.join(","),
    count: clean.length,
  };
}

export function buildSpeculationRulesPayload(policy, urls, eagerness = "conservative") {
  const allowed =
    Boolean(policy) &&
    !policy.has_write &&
    !policy.has_non_idempotent &&
    Boolean(policy.opt_in) &&
    !policy.prerendering &&
    Array.isArray(urls) &&
    urls.length > 0;
  if (!allowed) return null;
  return JSON.stringify({
    prefetch: [
      {
        source: "list",
        urls: urls.map(String),
        eagerness: String(eagerness || "conservative"),
      },
    ],
  });
}
