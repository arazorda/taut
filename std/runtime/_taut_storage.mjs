const memRegistry = new Map();

function cloneVal(v) {
  if (v == null || typeof v !== "object") return v;
  if (typeof structuredClone === "function") {
    try { return structuredClone(v); } catch {}
  }
  return JSON.parse(JSON.stringify(v));
}

function getMemDb(name) {
  let db = memRegistry.get(name);
  if (!db) {
    db = { snapshotRec: null, outbox: new Map(), seq: 0, evicted: false };
    memRegistry.set(name, db);
  }
  return db;
}

function openIdb(name) {
  return new Promise((resolve, reject) => {
    const req = globalThis.indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "id" });
      if (!db.objectStoreNames.contains("outbox")) db.createObjectStore("outbox", { keyPath: "key" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB open failed"));
    req.onblocked = () => reject(new Error("IndexedDB open blocked"));
  });
}

const idbReq = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error || new Error("IndexedDB request failed"));
});

const idbTxDone = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed"));
  tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
});

export function createVersionedStore(opts = {}) {
  const dbName = String(opts.dbName || "taut_store");
  const schemaVersion = Number(opts.schemaVersion ?? 1);
  if (!Number.isInteger(schemaVersion) || schemaVersion < 1) {
    throw new RangeError("schemaVersion must be a positive integer");
  }
  const migrate = typeof opts.migrate === "function" ? opts.migrate : null;
  const hasIdb = typeof globalThis.indexedDB === "object" && globalThis.indexedDB !== null && typeof globalThis.indexedDB.open === "function";
  const reqDriver = opts.driver || "auto";
  const driver = (reqDriver === "auto" || reqDriver === "indexeddb") && hasIdb ? "indexeddb" : "memory";

  let idbPromise = null;
  let evictedFlag = false;

  const getIdb = () => (idbPromise ??= openIdb(dbName));
  const withTx = async (stores, mode, fn) => {
    const tx = (await getIdb()).transaction(stores, mode);
    const result = await fn(tx);
    await idbTxDone(tx);
    return result;
  };

  const readMeta = async () => {
    if (driver === "memory") {
      const rec = getMemDb(dbName).snapshotRec;
      return rec ? cloneVal(rec) : null;
    }
    return (await withTx(["meta"], "readonly", (tx) => idbReq(tx.objectStore("meta").get("snapshot")))) || null;
  };

  const writeMeta = async (rec) => {
    if (driver === "memory") {
      getMemDb(dbName).snapshotRec = cloneVal(rec);
      return;
    }
    await withTx(["meta"], "readwrite", (tx) => { tx.objectStore("meta").put(rec); });
  };

  const listOutbox = async () => {
    if (driver === "memory") {
      return [...getMemDb(dbName).outbox.values()].sort((a, b) => a.seq - b.seq).map(cloneVal);
    }
    const items = await withTx(["outbox"], "readonly", (tx) => idbReq(tx.objectStore("outbox").getAll()));
    return (items || []).sort((a, b) => a.seq - b.seq);
  };

  const replaceOutbox = async (entries) => {
    if (driver === "memory") {
      const db = getMemDb(dbName);
      db.outbox.clear();
      for (const e of entries) db.outbox.set(String(e.key), cloneVal(e));
      return;
    }
    await withTx(["outbox"], "readwrite", (tx) => {
      const st = tx.objectStore("outbox");
      st.clear();
      for (const e of entries) st.put(e);
    });
  };

  const mismatch = (storedVersion, rawSnapshot, error) => ({
    status: "mismatch",
    storedVersion,
    expectedVersion: schemaVersion,
    rawSnapshot,
    ...(error !== undefined ? { error } : {}),
  });

  const loadSnapshot = async () => {
    try {
      const rec = await readMeta();
      if (!rec) return { status: "empty", schemaVersion };
      if (rec.schemaVersion === schemaVersion) {
        return { status: "ok", schemaVersion, snapshot: rec.snapshot, migrated: false };
      }
      if (!migrate) return mismatch(rec.schemaVersion, rec.snapshot);
      const outbox = await listOutbox();
      let migrated = null;
      try {
        migrated = await migrate(rec.schemaVersion, schemaVersion, {
          schemaVersion: rec.schemaVersion,
          snapshot: rec.snapshot,
          outbox,
        });
      } catch {}
      if (migrated == null || typeof migrated !== "object" || !("snapshot" in migrated)) {
        return mismatch(rec.schemaVersion, rec.snapshot);
      }
      await writeMeta({ id: "snapshot", schemaVersion, snapshot: migrated.snapshot, updatedAt: Date.now() });
      if (Array.isArray(migrated.outbox)) await replaceOutbox(migrated.outbox);
      return { status: "ok", schemaVersion, snapshot: migrated.snapshot, migrated: true, fromVersion: rec.schemaVersion };
    } catch (err) {
      evictedFlag = true;
      return mismatch(0, null, String(err?.message || err));
    }
  };

  const saveSnapshot = async (snapshot) => {
    try {
      await writeMeta({ id: "snapshot", schemaVersion, snapshot, updatedAt: Date.now() });
      return { ok: true, schemaVersion };
    } catch (err) {
      if (err?.name === "QuotaExceededError") evictedFlag = true;
      return { ok: false, error: String(err?.message || err) };
    }
  };

  const enqueueOutbox = async (entry) => {
    const key = String(entry.key);
    const makeItem = (seq, payload) => ({
      key,
      payload,
      attempts: Number(entry.attempts ?? 0),
      seq,
      createdAt: Number(entry.createdAt ?? Date.now()),
    });
    if (driver === "memory") {
      const db = getMemDb(dbName);
      const existing = db.outbox.get(key);
      if (existing) return cloneVal(existing);
      const item = makeItem(++db.seq, cloneVal(entry.payload));
      db.outbox.set(key, item);
      return cloneVal(item);
    }
    return withTx(["meta", "outbox"], "readwrite", async (tx) => {
      const ob = tx.objectStore("outbox");
      const existing = await idbReq(ob.get(key));
      if (existing) return existing;
      const meta = tx.objectStore("meta");
      const nextSeq = ((await idbReq(meta.get("outbox_seq")))?.value || 0) + 1;
      meta.put({ id: "outbox_seq", value: nextSeq });
      const item = makeItem(nextSeq, entry.payload);
      ob.put(item);
      return item;
    });
  };

  const ackOutbox = async (key) => {
    const k = String(key);
    if (driver === "memory") return getMemDb(dbName).outbox.delete(k);
    return withTx(["outbox"], "readwrite", async (tx) => {
      const st = tx.objectStore("outbox");
      const existing = await idbReq(st.get(k));
      if (existing) st.delete(k);
      return !!existing;
    });
  };

  const durabilityTier = async () => {
    if (evictedFlag || (driver === "memory" && getMemDb(dbName).evicted)) return "evicted";
    if (driver === "indexeddb" && typeof globalThis.navigator?.storage?.persisted === "function") {
      try { return (await globalThis.navigator.storage.persisted()) ? "persistent" : "best-effort"; }
      catch { return "best-effort"; }
    }
    return "best-effort";
  };

  const exportJson = async () => {
    const [rec, outbox, durability] = await Promise.all([readMeta(), listOutbox(), durabilityTier()]);
    return JSON.stringify({
      dbName,
      schemaVersion,
      durability,
      storedSchemaVersion: rec ? rec.schemaVersion : null,
      snapshot: rec ? rec.snapshot : null,
      outbox,
    });
  };

  const clear = async () => {
    if (driver === "memory") {
      const db = getMemDb(dbName);
      db.snapshotRec = null;
      db.outbox.clear();
      db.seq = 0;
      db.evicted = false;
    } else {
      await withTx(["meta", "outbox"], "readwrite", (tx) => {
        tx.objectStore("meta").clear();
        tx.objectStore("outbox").clear();
      });
    }
    evictedFlag = false;
  };

  const close = async () => {
    if (!idbPromise) return;
    try { (await idbPromise).close(); } catch {}
    idbPromise = null;
  };

  return {
    driver, dbName, schemaVersion,
    loadSnapshot, saveSnapshot, enqueueOutbox, listOutbox, ackOutbox,
    durabilityTier, exportJson, clear, close,
  };
}

// Std.Storage uses a separate text store and never touches outbox records.
function readTextResult(value) {
  if (value === undefined) return { ok: true, found: false, value: "" };
  if (typeof value === "string" && value.isWellFormed()) return { ok: true, found: true, value };
  return { ok: false, found: false, value: "" };
}

export function localRead(key) {
  try { return readTextResult(globalThis.localStorage.getItem(key) ?? undefined); }
  catch { return readTextResult(null); }
}

export function localWrite(key, value, remove) {
  try {
    if (remove) globalThis.localStorage.removeItem(key);
    else globalThis.localStorage.setItem(key, value);
    return true;
  } catch { return false; }
}

function indexedText(db, key, op, value) {
  return new Promise((resolve, reject) => {
    const open = globalThis.indexedDB.open("taut:text:" + db, 1);
    let blocked = false;
    open.onblocked = () => { blocked = true; reject(); };
    open.onerror = () => reject();
    open.onupgradeneeded = () => {
      if (blocked) open.transaction.abort();
      else open.result.createObjectStore("text");
    };
    open.onsuccess = () => {
      const conn = open.result;
      try {
        if (blocked) return;
        const tx = conn.transaction("text", op === "get" ? "readonly" : "readwrite");
        const store = tx.objectStore("text");
        const request = op === "put" ? store.put(value, key) : op === "delete" ? store.delete(key) : store.get(key);
        // Request success alone does not guarantee that a write committed.
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject();
      } catch (err) { reject(err); }
      finally { conn.close(); }
    };
  });
}

export async function indexedRead(db, key) {
  try { return readTextResult(await indexedText(db, key, "get")); }
  catch { return readTextResult(null); }
}

export async function indexedWrite(db, key, value, remove) {
  try {
    await indexedText(db, key, remove ? "delete" : "put", value);
    return true;
  } catch { return false; }
}

export async function clipboardReadText() {
  try {
    const value = await globalThis.navigator.clipboard.readText();
    if (typeof value === "string" && value.isWellFormed()) return { ok: true, value };
  } catch {}
  return { ok: false, value: "" };
}

export async function clipboardWriteText(value) {
  try {
    await globalThis.navigator.clipboard.writeText(value);
    return true;
  } catch { return false; }
}
