# Recipe: Offline Storage, Transactional Outbox & Multi-Tab Sync

Install `taut-local` (`tautc add taut-local`) and materialize `storage` in `taut.toml`:
```toml
[build]
runtime_units = ["storage"]
```

## 1. Pure L3 Offline State & Multi-Tab Logic (`src/App/Offline.tt` — Taut)
```taut
module App.Offline
level L3
realm shared

import Std.Ui.OpKey
import Std.Ui.Storage
import Local.Tabs

pub struct NoteOp { id: Text, body: Text }

pub struct OfflineModel {
  install_key: Std.Ui.OpKey.OpKey,
  local: Std.Ui.Storage.LocalState(Array(NoteOp), NoteOp),
  tabs: Local.Tabs.TabCoordState,
}

pub fn init_offline(install_id: Text, tab_id: Text) -> OfflineModel
  requires !Text.is_empty(install_id) && !Text.is_empty(tab_id)
= OfflineModel {
  install_key: Std.Ui.OpKey.initial(install_id),
  local: Std.Ui.Storage.initial_state(
    schema_version: 1,
    payload: [],
    durability: Std.Ui.Storage.DurabilityTier.BestEffort,
  ),
  tabs: Local.Tabs.init(tab_id: tab_id),
}

pub fn queue_edit(model: OfflineModel, op: NoteOp) -> OfflineModel
  requires model.install_key.seq < 9_007_199_254_740_991
  requires Std.Ui.Storage.outbox_len(model.local) < 1_000_000
= {
  let next_key = Std.Ui.OpKey.next(model.install_key)
  let next_local = Std.Ui.Storage.enqueue(model.local, key: next_key, payload: op)
  OfflineModel { install_key: next_key, local: next_local, tabs: model.tabs }
}

pub fn on_pagehide(model: OfflineModel) -> OfflineModel
= OfflineModel {
  install_key: model.install_key,
  local: model.local,
  tabs: Local.Tabs.transition(model.tabs, Local.Tabs.TabEvent.LockReleasedForBfcache),
}
```

## 2. Browser IndexedDB Host Persistence (`offline_host.mjs` — JS Host Glue)
```js
import { createVersionedStore } from "./dist/_taut_storage.mjs";

const store = createVersionedStore({
  dbName: "my-app-offline",
  schemaVersion: 2,
  driver: "auto", // IndexedDB in browser, memory fallback in tests
  migrate(fromVersion, toVersion, env) {
    if (fromVersion === 1 && toVersion === 2) {
      return { snapshot: { ...env.snapshot, migratedAt: Date.now() }, outbox: env.outbox };
    }
    return null; // triggers explicit status: "mismatch" instead of silent corruption
  },
});

export async function bootOffline() {
  const tier = await store.durabilityTier(); // "best-effort" | "persistent" | "evicted"
  const loaded = await store.loadSnapshot();
  const pending = await store.listOutbox();
  return { tier, loaded, pending };
}

export async function persistOp(opKey, payload, nextSnapshot) {
  await store.enqueueOutbox({ key: `${opKey.install_id}:${opKey.seq}`, payload });
  await store.saveSnapshot(nextSnapshot);
}

export async function ackOp(opKey) {
  await store.ackOutbox(`${opKey.install_id}:${opKey.seq}`);
}
```
Always check `tier === "evicted"` (Safari 7-day ITP) and re-hydrate from the server instead of assuming browser storage is durable.
