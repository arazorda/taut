/**
 * Taut Optional Ecosystem Package — `taut-local` browser multi-tab sync adapter
 * (`runtime/local_sync.mjs`).
 *
 * Implements BroadcastChannel peer messaging + `navigator.locks` leader-dedup
 * strictly as a deduplication optimization:
 *  - Releases held Web Locks immediately on `pagehide` (preserving browser bfcache).
 *  - Re-requests leader election cleanly on `pageshow` (`event.persisted`).
 *  - Degrades gracefully when multiple tabs are simultaneously active or when
 *    `navigator.locks` / `BroadcastChannel` is unavailable.
 */

export function createTabSyncAdapter(opts = {}) {
  const channelName = String(opts.channelName || "taut-local-sync");
  const lockName = String(opts.lockName || `${channelName}:leader`);
  const tabId = String(opts.tabId || `tab-${Math.random().toString(36).slice(2, 10)}`);
  const win = "targetWindow" in opts ? opts.targetWindow : (typeof globalThis.window !== "undefined" ? globalThis.window : null);
  const locksApi = "locksApi" in opts ? opts.locksApi : (typeof globalThis.navigator !== "undefined" ? globalThis.navigator.locks : null);
  const BroadcastChannelCtor =
    "BroadcastChannelCtor" in opts
      ? opts.BroadcastChannelCtor
      : (typeof globalThis.BroadcastChannel === "function" ? globalThis.BroadcastChannel : null);

  const onMessage = typeof opts.onMessage === "function" ? opts.onMessage : () => {};
  const onRoleChange = typeof opts.onRoleChange === "function" ? opts.onRoleChange : () => {};
  const onLockReleased = typeof opts.onLockReleased === "function" ? opts.onLockReleased : () => {};

  let role = "follower";
  let destroyed = false;
  let holdsLock = false;
  let releaseLockFn = null;
  let activeLockPromise = null;
  let lockReleaseCount = 0;
  let pagehideCount = 0;
  const peers = new Set([tabId]);

  const setRole = (nextRole) => {
    if (role !== nextRole) {
      role = nextRole;
      onRoleChange(role);
    }
  };

  let channel = null;
  if (BroadcastChannelCtor) {
    try {
      channel = new BroadcastChannelCtor(channelName);
      channel.onmessage = (ev) => {
        if (destroyed) return;
        const msg = ev?.data;
        if (!msg || typeof msg !== "object" || msg.tabId === tabId) return;
        if (msg.type === "tab-hello") {
          peers.add(String(msg.tabId));
          try {
            channel.postMessage({ type: "tab-ack", tabId, role });
          } catch {}
        } else if (msg.type === "tab-ack") {
          peers.add(String(msg.tabId));
        } else if (msg.type === "tab-bye") {
          peers.delete(String(msg.tabId));
        }
        onMessage(msg);
      };
      channel.postMessage({ type: "tab-hello", tabId, role });
    } catch {
      channel = null;
    }
  }

  const releaseLock = (reason = "manual", persisted = false) => {
    if (releaseLockFn) {
      const fn = releaseLockFn;
      releaseLockFn = null;
      holdsLock = false;
      lockReleaseCount++;
      setRole("follower");
      fn();
      onLockReleased({ reason, persisted, tabId, lockName });
      return true;
    }
    return false;
  };

  const requestLeaderLock = async () => {
    if (destroyed) return role;
    if (holdsLock) return role;
    if (!locksApi || typeof locksApi.request !== "function") {
      // Graceful degradation: never block local sync when Web Locks API is absent.
      setRole("solo-fallback");
      return role;
    }

    try {
      let resolvedAcquired;
      const acquiredDone = new Promise((r) => {
        resolvedAcquired = r;
      });

      activeLockPromise = locksApi
        .request(lockName, { mode: "exclusive", ifAvailable: true }, (lock) => {
          if (!lock || destroyed) {
            setRole("follower");
            resolvedAcquired(role);
            return;
          }
          holdsLock = true;
          setRole("leader");
          resolvedAcquired(role);
          return new Promise((resolveHold) => {
            releaseLockFn = resolveHold;
          });
        })
        .catch(() => {
          // Graceful fallback if Web Locks throws (e.g. opaque origin / restricted iframe)
          holdsLock = false;
          releaseLockFn = null;
          setRole("solo-fallback");
          resolvedAcquired(role);
        });

      return await acquiredDone;
    } catch {
      setRole("solo-fallback");
      return role;
    }
  };

  const onPageHide = (ev) => {
    pagehideCount++;
    // Critical bfcache hygiene (RFC-0001 §6.4): NEVER retain navigator.locks across pagehide!
    releaseLock("pagehide", Boolean(ev?.persisted));
  };

  const onPageShow = (ev) => {
    if (!destroyed && ev?.persisted) {
      void requestLeaderLock();
    }
  };

  if (win && typeof win.addEventListener === "function") {
    win.addEventListener("pagehide", onPageHide);
    win.addEventListener("pageshow", onPageShow);
  }

  const broadcast = (type, payload) => {
    if (destroyed || !channel) return false;
    try {
      channel.postMessage({ type: String(type), tabId, role, payload });
      return true;
    } catch {
      return false;
    }
  };

  const getState = () => ({
    tabId,
    channelName,
    lockName,
    role,
    holdsLock,
    bfcacheSafe: !holdsLock,
    peerCount: peers.size,
    peers: [...peers],
    lockReleaseCount,
    pagehideCount,
    destroyed,
  });

  const destroy = async () => {
    if (destroyed) return;
    destroyed = true;
    if (win && typeof win.removeEventListener === "function") {
      win.removeEventListener("pagehide", onPageHide);
      win.removeEventListener("pageshow", onPageShow);
    }
    if (channel) {
      try {
        channel.postMessage({ type: "tab-bye", tabId });
      } catch {}
      try {
        channel.close();
      } catch {}
      channel = null;
    }
    releaseLock("destroy", false);
    if (activeLockPromise) {
      try {
        await activeLockPromise;
      } catch {}
      activeLockPromise = null;
    }
  };

  return {
    tabId,
    requestLeaderLock,
    releaseLock,
    broadcast,
    getState,
    destroy,
  };
}
