// Native Direct Block-DOM Hydration, Moving-Model Reconciliation &
// Conservative Region-Local Resumability Runtime (`_taut_hydrate.mjs`).
import { parseBoundedJson, TautDefect } from "./_taut_rpc.mjs";

const ALL_BITS_MASK = 0x7fffffff;
const DEFAULT_RESUME_EVENTS = ["click", "input", "change", "submit", "keydown"];

const isNode = (v) => !!v && typeof v === "object" && typeof v.nodeType === "number";

function blockNodes(b) {
  if (!b) return [];
  if (b.nodeType === 11) return [...b.childNodes];
  if (isNode(b)) return [b];
  if (Array.isArray(b.nodes)) return b.nodes;
  return b.el ? [b.el] : [];
}

function collectSubtreeNodes(parent) {
  const set = new Set();
  const stack = parent?.childNodes ? [...parent.childNodes] : [];
  while (stack.length > 0) {
    const n = stack.pop();
    set.add(n);
    if (n.childNodes?.length) stack.push(...n.childNodes);
  }
  return set;
}

function controlKey(el, idx) {
  if (el.id) return "id:" + el.id;
  const name = el.getAttribute("name");
  return name ? `${el.tagName}:name:${name}:${el.type || ""}` : `${el.tagName}:idx:${idx}`;
}

export function capturePreHydrationInputs(rootEl) {
  if (!rootEl || typeof rootEl.querySelectorAll !== "function") return [];
  const doc = rootEl.ownerDocument || (typeof document !== "undefined" ? document : null);
  const active = doc?.activeElement ?? null;
  const controls = rootEl.querySelectorAll("input,textarea,select");
  const captured = [];

  for (let i = 0; i < controls.length; i++) {
    const el = controls[i];
    const tag = el.tagName;
    const type = tag === "INPUT" ? String(el.type || "text").toLowerCase() : tag.toLowerCase();
    const base = { el, key: controlKey(el, i), index: i, tag, type, wasFocused: active === el };

    if (tag === "INPUT" && (type === "checkbox" || type === "radio")) {
      captured.push({ ...base, edited: el.checked !== el.defaultChecked, checked: el.checked, value: el.value });
    } else if (tag === "SELECT") {
      const selectedValues = [];
      let edited = false;
      for (const opt of el.options || []) {
        if (opt.selected) selectedValues.push(opt.value);
        if (opt.selected !== opt.defaultSelected) edited = true;
      }
      captured.push({ ...base, type: "select", edited, value: el.value, selectedIndex: el.selectedIndex, selectedValues });
    } else {
      let selectionStart = null;
      let selectionEnd = null;
      if (base.wasFocused) {
        try { selectionStart = el.selectionStart; selectionEnd = el.selectionEnd; } catch {}
      }
      captured.push({ ...base, edited: type !== "file" && el.value !== el.defaultValue, value: el.value, selectionStart, selectionEnd });
    }
  }
  return captured;
}

export function restorePreHydrationInputs(rootEl, captured) {
  if (!rootEl || !Array.isArray(captured) || captured.length === 0) return [];
  const doc = rootEl.ownerDocument || (typeof document !== "undefined" ? document : null);
  const currentControls = rootEl.querySelectorAll("input,textarea,select");
  const byKey = new Map();
  for (let i = 0; i < currentControls.length; i++) byKey.set(controlKey(currentControls[i], i), currentControls[i]);

  const restored = [];
  for (const rec of captured) {
    if (!rec.edited) continue;
    const target = rootEl.contains(rec.el) ? rec.el : (byKey.get(rec.key) || currentControls[rec.index]);
    if (!target) continue;

    if (rec.type === "checkbox" || rec.type === "radio") {
      target.checked = Boolean(rec.checked);
    } else if (rec.type === "select") {
      if (target.multiple && Array.isArray(rec.selectedValues)) {
        const wanted = new Set(rec.selectedValues);
        for (const opt of target.options) opt.selected = wanted.has(opt.value);
      } else {
        target.value = rec.value;
        if (typeof rec.selectedIndex === "number" && target.selectedIndex !== rec.selectedIndex) {
          target.selectedIndex = rec.selectedIndex;
        }
      }
    } else {
      target.value = rec.value;
    }

    if (rec.wasFocused) {
      if (doc && doc.activeElement !== target) {
        try { target.focus({ preventScroll: true }); } catch {}
      }
      if (rec.selectionStart != null && rec.selectionEnd != null) {
        try { target.setSelectionRange(rec.selectionStart, rec.selectionEnd); } catch {}
      }
    }
    restored.push({ ...rec, el: target });
  }
  return restored;
}

export function hydrateCursor(parent) {
  let node = parent ? parent.firstChild : null;
  return {
    get current() { return node; },
    next() {
      const cur = node;
      if (node) node = node.nextSibling;
      return cur;
    },
    claimElement(expectedTag) {
      while (node && (node.nodeType === 8 || (node.nodeType === 3 && !node.data.trim()))) node = node.nextSibling;
      if (!node || node.nodeType !== 1) return null;
      if (expectedTag && node.tagName.toLowerCase() !== String(expectedTag).toLowerCase()) return null;
      const el = node;
      node = node.nextSibling;
      return el;
    },
    claimText() {
      if (node?.nodeType === 3) {
        const t = node;
        node = node.nextSibling;
        return t;
      }
      const t = (parent?.ownerDocument || document).createTextNode("");
      if (parent) parent.insertBefore(t, node || null);
      return t;
    },
    claimComment(prefix) {
      while (node) {
        const cur = node;
        node = node.nextSibling;
        if (cur.nodeType === 8 && (!prefix || String(cur.nodeValue).startsWith(prefix))) return cur;
      }
      return null;
    },
    enter: (el) => hydrateCursor(el),
  };
}

export function swapHoleHtml(rootEl, holeId, html) {
  const doc = rootEl?.ownerDocument || (typeof document !== "undefined" ? document : null);
  const scopeRoot = rootEl || doc?.body || doc?.documentElement;
  if (!doc || !scopeRoot) return false;
  const walker = doc.createTreeWalker(scopeRoot, 128);
  let startNode = null;
  let endNode = null;
  const startVal = "taut-hole:" + holeId;
  const endVal = "/taut-hole:" + holeId;
  let n;
  while ((n = walker.nextNode())) {
    if (n.nodeValue === startVal) startNode = n;
    else if (startNode && n.nodeValue === endVal) { endNode = n; break; }
  }
  if (!startNode || !endNode || startNode.parentNode !== endNode.parentNode) return false;
  const parent = startNode.parentNode;
  while (startNode.nextSibling && startNode.nextSibling !== endNode) parent.removeChild(startNode.nextSibling);
  const tpl = doc.createElement("template");
  tpl.innerHTML = html ?? "";
  parent.insertBefore(tpl.content, endNode);
  return true;
}

function getServerDispatcher(controller) {
  if (typeof controller?._dispatchServer === "function") return (m) => controller._dispatchServer(m);
  if (typeof controller?.dispatchServer === "function") return (m) => controller.dispatchServer(m);
  if (typeof controller?.settle === "function") return (m) => controller.settle(m);
  return null;
}

export function createMovingModelReconciler(rootEl, controller, opts = {}) {
  let movedMask = typeof opts.initialMovedMask === "number" ? (opts.initialMovedMask | 0) : 0;
  let adoptingHole = false;
  const holeLog = [];

  const getRevision = () => {
    const snap = controller?.getSnapshot?.();
    if (typeof snap?.revision === "number") return snap.revision;
    return typeof controller?.revision === "number" ? controller.revision : 0;
  };

  const recordUiMove = (writeMask) => {
    movedMask = (movedMask | (typeof writeMask === "number" ? (writeMask | 0) : ALL_BITS_MASK)) | 0;
    return movedMask;
  };

  const dispatchUi = (msg) => {
    const prevSnap = controller?.getSnapshot?.();
    const res = controller.dispatch(msg);
    const nextSnap = controller?.getSnapshot?.();
    if ((nextSnap?.revision ?? prevSnap?.revision ?? 0) !== (prevSnap?.revision ?? 0) || !Object.is(nextSnap?.state, prevSnap?.state)) {
      const wMask = typeof opts.getWriteMask === "function"
        ? opts.getWriteMask(msg, prevSnap?.state, nextSnap?.state)
        : (typeof opts.defaultUiWriteMask === "number" ? opts.defaultUiWriteMask : ALL_BITS_MASK);
      recordUiMove(wMask);
    }
    return res;
  };

  const reconciler = {
    rootEl,
    controller,
    get movedMask() { return movedMask; },
    get rev() { return getRevision(); },
    get isAdoptingHole() { return adoptingHole; },
    get holeLog() { return holeLog; },
    getMovedMask: () => movedMask,
    getRevision,
    recordUiMove,
    dispatchUi,
    patch: typeof opts.patch === "function" ? opts.patch : null,
    onAdoptHtml: typeof opts.onAdoptHtml === "function" ? opts.onAdoptHtml : null,
    onDiscardHtml: typeof opts.onDiscardHtml === "function" ? opts.onDiscardHtml : null,
    setAdoptingHole: (flag) => { adoptingHole = Boolean(flag); },
    applyHole: (payload) => applyStreamedHole(reconciler, payload),
  };
  return reconciler;
}

export function applyStreamedHole(reconciler, payload) {
  if (!reconciler || !payload) throw new TautDefect("InvalidHolePayload", "applyStreamedHole requires reconciler and payload");
  const holeId = String(payload.holeId ?? "");
  const readMask = typeof payload.readMask === "number" ? (payload.readMask | 0) : 0;
  const parentRev = typeof payload.parentRev === "number" ? payload.parentRev : 0;
  const hasServerMsg = "serverMsg" in payload && payload.serverMsg !== undefined;
  const html = typeof payload.html === "string" ? payload.html : undefined;

  const movedMask = reconciler.getMovedMask ? reconciler.getMovedMask() : (reconciler.movedMask | 0);
  const revBeforeMsg = reconciler.getRevision ? reconciler.getRevision() : (reconciler.rev ?? 0);
  const canAdoptHtml = html !== undefined && revBeforeMsg === parentRev && (movedMask & readMask) === 0;

  let adoptedHtml = false;
  if (canAdoptHtml) {
    adoptedHtml = payload.adopted
      ? true
      : reconciler.onAdoptHtml
      ? reconciler.onAdoptHtml(holeId, html, payload) !== false
      : reconciler.rootEl
      ? swapHoleHtml(reconciler.rootEl, holeId, html)
      : true;
  } else if (html !== undefined && reconciler.onDiscardHtml) {
    reconciler.onDiscardHtml(holeId, html, { movedMask, readMask, revBeforeMsg, parentRev });
  }

  let deliveredServerMsg = false;
  if (hasServerMsg) {
    const dispatchServer = getServerDispatcher(reconciler.controller);
    if (dispatchServer) {
      reconciler.setAdoptingHole?.(canAdoptHtml);
      try { dispatchServer(payload.serverMsg); deliveredServerMsg = true; }
      finally { reconciler.setAdoptingHole?.(false); }
    }
  }

  if (!canAdoptHtml && typeof reconciler.patch === "function") reconciler.patch();

  const entry = {
    holeId,
    decision: canAdoptHtml ? "AdoptHtml" : "PatchFromModel",
    adoptedHtml,
    discardedStaleHtml: html !== undefined && !canAdoptHtml,
    deliveredServerMsg,
    movedMask,
    readMask,
    revBeforeMsg,
    parentRev,
    revAfterMsg: reconciler.getRevision ? reconciler.getRevision() : (reconciler.rev ?? revBeforeMsg),
  };
  if (Array.isArray(reconciler.holeLog)) reconciler.holeLog.push(entry);
  return entry;
}

export function hydrateDirect(rootEl, controller, blockFactory, opts = {}) {
  if (!rootEl) throw new TautDefect("InvalidRoot", "hydrateDirect requires a root element");
  if (!controller) throw new TautDefect("InvalidController", "hydrateDirect requires a controller");

  let destroyed = false;
  const capturedInputs = capturePreHydrationInputs(rootEl);

  let block = null;
  const patchFn = () => {
    if (destroyed || (reconciler.isAdoptingHole && opts.skipPatchDuringAdopt)) return;
    block?.patch?.(controller.getSnapshot().state);
  };

  const reconciler = createMovingModelReconciler(rootEl, controller, { ...opts, patch: patchFn });
  const dispatchUi = (msg) => (destroyed ? undefined : reconciler.dispatchUi(msg));

  if (typeof controller.mount === "function") controller.mount();
  else if (typeof controller.start === "function") controller.start();

  const initialState = controller.getSnapshot().state;
  const existingNodes = collectSubtreeNodes(rootEl);
  const cursor = hydrateCursor(rootEl);

  block = typeof blockFactory === "function"
    ? blockFactory(rootEl, dispatchUi, initialState, { hydrate: true, cursor, rootEl, reconciler })
    : blockFactory;

  const fallbackCreate = () => {
    if (typeof block?.create === "function") {
      try { block.destroy?.(); } catch {}
      try { block._reset?.(); } catch {}
    }
    rootEl.textContent = "";
    const created = typeof block?.create === "function" ? blockNodes(block.create(rootEl, dispatchUi)) : [];
    const nodes = created.length > 0 ? created : blockNodes(block);
    for (const n of nodes) {
      if (n && n.parentNode !== rootEl) rootEl.appendChild(n);
    }
  };

  const hasExtraUnownedChildren = (nodes) => {
    const owned = new Set(nodes);
    for (const k of rootEl.childNodes || []) {
      if (!k || owned.has(k) || k.nodeType === 8 || (k.nodeType === 3 && !k.data.trim())) continue;
      if (!nodes.some((n) => k.contains?.(n))) return true;
    }
    return false;
  };

  const isAdoptedNode = (n) => {
    for (let cur = n; cur; cur = cur.__tautSplitFrom || null) {
      if (existingNodes.has(cur)) return true;
    }
    return false;
  };

  let adoptedInPlace = false;
  if (typeof block?.hydrate === "function") {
    const hydRes = block.hydrate(rootEl, dispatchUi, initialState, cursor);
    if (hydRes === false) {
      fallbackCreate();
    } else {
      const rNodes = blockNodes(hydRes);
      const nodes = rNodes.length > 0 ? rNodes : blockNodes(block);
      if (nodes.length > 0) {
        if (hasExtraUnownedChildren(nodes)) {
          if (typeof block.create === "function") fallbackCreate();
          else {
            const owned = new Set(nodes);
            for (const k of [...(rootEl.childNodes || [])]) {
              if (!owned.has(k) && !nodes.some((n) => k?.contains?.(n))) k.remove?.();
            }
          }
        } else {
          const nonComment = nodes.filter((n) => n && n.nodeType !== 8);
          const nonEmpty = nonComment.filter((n) => !(n.nodeType === 3 && n.data === ""));
          const check = nonEmpty.length > 0 ? nonEmpty : nonComment;
          if (check.length > 0) {
            adoptedInPlace = existingNodes.size > 0 && check.every((n) => isAdoptedNode(n) && rootEl.contains(n));
          } else {
            const curKids = [...(rootEl.childNodes || [])].filter((n) => n.nodeType !== 8);
            adoptedInPlace = existingNodes.size > 0 && curKids.length > 0 && curKids.every(isAdoptedNode);
          }
        }
      } else {
        const curKids = [...(rootEl.childNodes || [])].filter((n) => n.nodeType !== 8);
        if (curKids.some((n) => !isAdoptedNode(n))) {
          if (typeof block.create === "function") fallbackCreate();
          else {
            for (const k of [...(rootEl.childNodes || [])]) if (existingNodes.has(k)) k.remove?.();
          }
        } else {
          adoptedInPlace = existingNodes.size > 0 && curKids.length > 0 && curKids.every(isAdoptedNode);
        }
      }
    }
  } else {
    const preNodes = blockNodes(block);
    const preNonComment = preNodes.filter((n) => n && n.nodeType !== 8);
    if (existingNodes.size > 0 && preNonComment.length > 0 && !hasExtraUnownedChildren(preNodes) && preNonComment.every((n) => isAdoptedNode(n) && rootEl.contains(n))) {
      adoptedInPlace = true;
    } else {
      fallbackCreate();
    }
  }

  if (!adoptedInPlace || opts.initialPatch !== false) block?.patch?.(initialState);
  else block?._seed?.(initialState);

  const restoredInputs = restorePreHydrationInputs(rootEl, capturedInputs);
  if (restoredInputs.length > 0 && typeof opts.onPreHydrationInput === "function") {
    opts.onPreHydrationInput(restoredInputs, dispatchUi);
  }

  const unsubscribe = controller.subscribe(patchFn);
  const win = rootEl.ownerDocument?.defaultView || (typeof window !== "undefined" ? window : null);
  const onStreamHole = (payload) => { if (!destroyed) reconciler.applyHole(payload); };
  let detachedStream = false;
  if (opts.attachStream !== false && typeof win?.__tautStream?.attach === "function") {
    win.__tautStream.attach(onStreamHole);
  }

  return {
    rootEl, block, reconciler, adoptedInPlace, restoredInputs,
    dispatch: dispatchUi,
    patch: patchFn,
    applyStreamedHole: (payload) => reconciler.applyHole(payload),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (!detachedStream && typeof win?.__tautStream?.detach === "function") {
        detachedStream = true;
        win.__tautStream.detach(onStreamHole);
      }
      unsubscribe?.();
      block?.destroy?.();
      if (typeof controller.unmount === "function") controller.unmount();
      else if (typeof controller.pause === "function") controller.pause();
    },
  };
}

if (typeof globalThis !== "undefined") globalThis.__tautHydrateDirect = hydrateDirect;

// =============================================================================
// Conservative Region-Local Resumability (`resumeRegions`)
// =============================================================================

const escAttr = (id) => String(id).replace(/["\\]/g, "\\$&");

export function readRegionRecord(rootEl, mountId) {
  const scope = rootEl || (typeof document !== "undefined" ? document : null);
  const scriptEl = scope?.querySelector?.(`script[type="application/json"][data-taut-region="${escAttr(mountId)}"]`);
  if (!scriptEl) return null;
  const parsed = parseBoundedJson(scriptEl.textContent || "");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new TautDefect("InvalidRegionRecord", `Malformed region record for ${mountId}`);
  }
  const state = typeof parsed.stateJson === "string" ? parseBoundedJson(parsed.stateJson) : (parsed.stateJson ?? null);
  return { ...parsed, state, scriptEl };
}

function replayDomEvent(target, orig, replayedSet) {
  if (typeof target?.dispatchEvent !== "function") return;
  const base = { bubbles: true, cancelable: true, composed: true };
  const mods = { ctrlKey: orig.ctrlKey, shiftKey: orig.shiftKey, altKey: orig.altKey, metaKey: orig.metaKey };
  const cloned =
    typeof MouseEvent === "function" && orig instanceof MouseEvent
      ? new MouseEvent(orig.type, { ...base, ...mods, button: orig.button, buttons: orig.buttons, clientX: orig.clientX, clientY: orig.clientY })
      : typeof KeyboardEvent === "function" && orig instanceof KeyboardEvent
      ? new KeyboardEvent(orig.type, { ...base, ...mods, key: orig.key, code: orig.code })
      : new Event(orig.type, base);
  replayedSet.add(cloned);
  target.dispatchEvent(cloned);
}

export function resumeRegions(rootEl, opts = {}) {
  const scope = rootEl || (typeof document !== "undefined" ? document : null);
  if (typeof scope?.addEventListener !== "function") throw new TautDefect("InvalidRoot", "resumeRegions requires a Document or Element root");
  if (typeof opts.loadRegion !== "function") throw new TautDefect("MissingLoader", "resumeRegions requires opts.loadRegion(moduleRef, record, mountEl)");

  const events = Array.isArray(opts.events) && opts.events.length > 0 ? [...opts.events] : DEFAULT_RESUME_EVENTS;
  const loadedRegions = new Set();
  const inFlight = new Map();
  const handles = new Map();
  const queuedEvents = new Map();
  const replayedEvents = new WeakSet();
  let destroyed = false;

  const verifyVersions = (record) => {
    for (const [field, expected, defect] of [
      ["schemaVersion", opts.expectedSchemaVersion, "RegionSchemaVersionMismatch"],
      ["codeVersion", opts.expectedCodeVersion, "RegionCodeVersionMismatch"],
    ]) {
      if (expected === undefined || record[field] === expected) continue;
      if (typeof opts.onVersionMismatch === "function") {
        if (opts.onVersionMismatch(field, record) === false) return false;
      } else {
        throw new TautDefect(defect, `Region ${record.mountId} ${field} ${record[field]} !== expected ${expected}`);
      }
    }
    return true;
  };

  const resumeOne = async (mountId, mountElOverride) => {
    if (destroyed) return null;
    if (handles.has(mountId)) return handles.get(mountId);
    if (inFlight.has(mountId)) return inFlight.get(mountId);

    const mountEl = mountElOverride || scope.querySelector(`[data-taut-mount="${escAttr(mountId)}"]`);
    if (!mountEl) return null;
    const record = readRegionRecord(scope, mountId);
    if (!record || record.kind === "static" || !verifyVersions(record)) return null;

    const promise = (async () => {
      const mod = await opts.loadRegion(record.moduleRef, record, mountEl);
      if (destroyed) return null;
      const boot = typeof mod === "function" ? mod : mod?.resume || mod?.hydrate || mod?.default;
      const handle = typeof boot === "function" ? await boot.call(mod, mountEl, record.state, record) : (mod ?? {});
      loadedRegions.add(mountId);
      handles.set(mountId, handle);
      inFlight.delete(mountId);
      return handle;
    })().catch((err) => {
      inFlight.delete(mountId);
      if (typeof opts.onError === "function") { opts.onError(err, mountId, record); return null; }
      throw err;
    });

    inFlight.set(mountId, promise);
    return promise;
  };

  const onDelegatedEvent = (ev) => {
    if (destroyed || replayedEvents.has(ev)) return;
    const mountEl = ev.target?.closest?.("[data-taut-mount]");
    const doc = scope.ownerDocument || (typeof document !== "undefined" ? document : null);
    if (!mountEl || (scope !== doc && typeof scope.contains === "function" && !scope.contains(mountEl))) return;

    const mountId = mountEl.getAttribute("data-taut-mount");
    if (!mountId || loadedRegions.has(mountId) || mountEl.getAttribute("data-taut-region-kind") === "static") return;

    const record = readRegionRecord(scope, mountId);
    if (!record || record.kind === "static") return;
    if (record.eventTable && Object.keys(record.eventTable).length > 0 && !(ev.type in record.eventTable)) return;

    if (ev.type === "submit") ev.preventDefault();
    const alreadyLoading = inFlight.has(mountId);
    let queue = queuedEvents.get(mountId);
    if (!queue) queuedEvents.set(mountId, (queue = []));
    queue.push({ event: ev, target: ev.target });
    if (alreadyLoading) return;

    resumeOne(mountId, mountEl).then((handle) => {
      const pending = queuedEvents.get(mountId) || [];
      queuedEvents.delete(mountId);
      if (destroyed || !handle) return;
      for (const item of pending) {
        if (typeof handle.replay === "function") handle.replay(item.event, item.target);
        else replayDomEvent(item.target, item.event, replayedEvents);
      }
    });
  };

  const bound = events.map((evName) => {
    const capture = evName === "focus" || evName === "blur" || evName === "submit";
    scope.addEventListener(evName, onDelegatedEvent, capture);
    return [evName, capture];
  });

  if (opts.bootEager !== false && typeof scope.querySelectorAll === "function") {
    for (const s of scope.querySelectorAll('script[type="application/json"][data-taut-region]')) {
      const mid = s.getAttribute("data-taut-region");
      if (!mid) continue;
      try {
        if (readRegionRecord(scope, mid)?.kind === "eager") void resumeOne(mid);
      } catch {}
    }
  }

  return {
    getLoadedRegions: () => new Set(loadedRegions),
    isResumed: (mountId) => loadedRegions.has(mountId),
    getHandle: (mountId) => handles.get(mountId),
    getRecord: (mountId) => readRegionRecord(scope, mountId),
    resume: (mountId) => resumeOne(mountId),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const [evName, capture] of bound) scope.removeEventListener(evName, onDelegatedEvent, capture);
      for (const h of handles.values()) { try { h?.destroy?.(); } catch {} }
      handles.clear();
      inFlight.clear();
      queuedEvents.clear();
      loadedRegions.clear();
    },
  };
}
