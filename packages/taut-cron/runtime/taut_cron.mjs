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

export function store_set_lease(storeId, jobId, lease) {
  const st = _stores.get(storeId);
  if (!st) return;
  st.leases.set(jobId, lease);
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
