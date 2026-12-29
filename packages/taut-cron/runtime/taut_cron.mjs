// Taut Tier-2 Package (`taut-cron`) — Shared In-Memory LeaseStore Runtime (`runtime/taut_cron.mjs`)
// Zero npm dependencies; portable across Node, Bun, Cloudflare Workers, and `--sim`.

let _nextStoreId = 1;
const _stores = new Map();

export function store_create() {
  const id = _nextStoreId++;
  _stores.set(id, {
    leases: new Map(),
    fires: new Map(),
  });
  return id;
}

export function store_get_lease(storeId, jobId, defaultLease) {
  const st = _stores.get(storeId);
  if (!st) return defaultLease;
  return st.leases.get(jobId) ?? defaultLease;
}

export function store_compare_and_swap(storeId, key, expectedFence, nextLease) {
  const st = _stores.get(storeId);
  if (!st || !nextLease || typeof nextLease !== "object") return false;
  const safeKey = typeof key === "string" && key.length > 0 ? key : "default";
  const cur = st.leases.get(safeKey);
  const curFence = cur ? Number(cur.fencing_token ?? 0) : 0;
  const curLastFired = cur ? Number(cur.last_fired_tick_ms ?? -1) : -1;
  const curHolder = cur ? String(cur.holder_id ?? "") : "";
  const curExpires = cur ? Number(cur.expires_at_ms ?? 0) : 0;

  if (curFence !== Number(expectedFence)) return false;

  const nextFence = Number(nextLease.fencing_token ?? -1);
  const nextLastFired = Number(nextLease.last_fired_tick_ms ?? -1);
  const nextHolder = String(nextLease.holder_id ?? "");
  const nextExpires = Number(nextLease.expires_at_ms ?? 0);

  if (nextFence < curFence || nextLastFired < curLastFired) return false;

  if (nextFence > curFence) {
    // Acquisition / failover: fence advances strictly by 1.
    if (nextFence !== curFence + 1) return false;
  } else {
    // Same fence: must strictly advance tick claim, extend active holder expiry, or release.
    const isTickClaim = nextLastFired > curLastFired && nextHolder === curHolder && curHolder !== "";
    const isRenew =
      nextLastFired === curLastFired && nextHolder === curHolder && curHolder !== "" && nextExpires > curExpires;
    const isRelease =
      nextLastFired === curLastFired && curHolder !== "" && nextHolder === "" && nextExpires === 0;
    if (!isTickClaim && !isRenew && !isRelease) return false;
  }

  st.leases.set(safeKey, nextLease);
  return true;
}

export function store_record_fire(storeId, tick) {
  const st = _stores.get(storeId);
  if (!st || !tick) return;
  const key = tick.job_id ?? "default";
  let list = st.fires.get(key);
  if (!list) {
    list = [];
    st.fires.set(key, list);
  }
  list.push(tick);
}

export function store_get_fires(storeId, jobId) {
  const st = _stores.get(storeId);
  if (!st) return [];
  const list = st.fires.get(jobId);
  return list ? list.slice() : [];
}

export function store_destroy(storeId) {
  _stores.delete(storeId);
}

export function getActiveCronStoreCount() {
  return _stores.size;
}
