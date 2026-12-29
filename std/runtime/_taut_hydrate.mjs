// Taut Native Direct Block-DOM Hydration, Moving-Model Reconciliation &
// Conservative Region-Local Resumability Runtime (`_taut_hydrate.mjs`).
// Pure native DOM runtime with zero external UI framework dependencies.
import { parseBoundedJson, TautDefect } from "./_taut_rpc.mjs";

const ALL_BITS_MASK = 0x7fffffff;
const DEFAULT_RESUME_EVENTS = ["click", "input", "change", "submit", "keydown"];

function isNode(v) {
  return !!v && typeof v === "object" && typeof v.nodeType === "number";
}

function blockNodes(b) {
  if (!b) return [];
  if (b.nodeType === 11) return [...b.childNodes];
  if (isNode(b)) return [b];
  if (Array.isArray(b.nodes)) return b.nodes;
  if (b.el) return [b.el];
  return [];
}

function collectSubtreeNodes(parent) {
  const set = new Set();
  if (!parent || !parent.childNodes) return set;
  const stack = [];
  for (let i = 0; i < parent.childNodes.length; i++) stack.push(parent.childNodes[i]);
  while (stack.length > 0) {
    const n = stack.pop();
    set.add(n);
    if (n.childNodes && n.childNodes.length > 0) {
      for (let i = 0; i < n.childNodes.length; i++) stack.push(n.childNodes[i]);
    }
  }
  return set;
}

function trySelection(el) {
  try {
    return [el.selectionStart, el.selectionEnd];
  } catch {
    return null;
  }
}

function setSelection(el, start, end) {
  try {
    if (start != null && end != null) el.setSelectionRange(start, end);
  } catch {}
}

function controlKey(el, idx) {
  if (el.id) return "id:" + el.id;
  const name = el.getAttribute("name");
  if (name) return el.tagName + ":name:" + name + ":" + (el.type || "");
  return el.tagName + ":idx:" + idx;
}

/**
 * Captures pre-hydration user edits on `<input>`, `<textarea>`, and `<select>` controls
 * inside `rootEl` before JS boots/patches so user typing is preserved instead of wiped.
 */
export function capturePreHydrationInputs(rootEl) {
  if (!rootEl || typeof rootEl.querySelectorAll !== "function") return [];
  const doc = rootEl.ownerDocument || (typeof document !== "undefined" ? document : null);
  const active = doc ? doc.activeElement : null;
  const controls = rootEl.querySelectorAll("input,textarea,select");
  const captured = [];

  for (let i = 0; i < controls.length; i++) {
    const el = controls[i];
    const tag = el.tagName;
    const type = tag === "INPUT" ? String(el.type || "text").toLowerCase() : tag.toLowerCase();
    const key = controlKey(el, i);
    const wasFocused = active === el;

    if (tag === "INPUT" && (type === "checkbox" || type === "radio")) {
      const edited = el.checked !== el.defaultChecked;
      captured.push({
        el,
        key,
        index: i,
        tag,
        type,
        edited,
        checked: el.checked,
        value: el.value,
        wasFocused,
      });
    } else if (tag === "SELECT") {
      const selectedValues = [];
      let edited = false;
      const opts = el.options || [];
      for (let j = 0; j < opts.length; j++) {
        if (opts[j].selected) selectedValues.push(opts[j].value);
        if (opts[j].selected !== opts[j].defaultSelected) edited = true;
      }
      captured.push({
        el,
        key,
        index: i,
        tag,
        type: "select",
        edited,
        value: el.value,
        selectedIndex: el.selectedIndex,
        selectedValues,
        wasFocused,
      });
    } else {
      const edited = el.value !== el.defaultValue;
      const sel = wasFocused ? trySelection(el) : null;
      captured.push({
        el,
        key,
        index: i,
        tag,
        type,
        edited,
        value: el.value,
        selectionStart: sel ? sel[0] : null,
        selectionEnd: sel ? sel[1] : null,
        wasFocused,
      });
    }
  }
  return captured;
}

/**
 * Restores any captured pre-hydration user input edits onto either the exact adopted
 * DOM node (if still connected inside `rootEl`) or its matching counterpart by key/index.
 */
export function restorePreHydrationInputs(rootEl, captured) {
  if (!rootEl || !Array.isArray(captured) || captured.length === 0) return [];
  const doc = rootEl.ownerDocument || (typeof document !== "undefined" ? document : null);
  const currentControls = rootEl.querySelectorAll("input,textarea,select");
  const byKey = new Map();
  for (let i = 0; i < currentControls.length; i++) {
    byKey.set(controlKey(currentControls[i], i), currentControls[i]);
  }

  const restored = [];
  for (let i = 0; i < captured.length; i++) {
    const rec = captured[i];
    if (!rec.edited) continue;
    const target = rootEl.contains(rec.el) ? rec.el : (byKey.get(rec.key) || currentControls[rec.index]);
    if (!target) continue;

    if (rec.type === "checkbox" || rec.type === "radio") {
      target.checked = Boolean(rec.checked);
    } else if (rec.type === "select") {
      if (target.multiple && Array.isArray(rec.selectedValues)) {
        const wanted = new Set(rec.selectedValues);
        for (let j = 0; j < target.options.length; j++) {
          target.options[j].selected = wanted.has(target.options[j].value);
        }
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
        try {
          target.focus({ preventScroll: true });
        } catch {}
      }
      if (rec.selectionStart != null && rec.selectionEnd != null) {
        setSelection(target, rec.selectionStart, rec.selectionEnd);
      }
    }
    restored.push({ ...rec, el: target });
  }
  return restored;
}

/**
 * Lightweight zero-teardown SSR DOM cursor for compiled Direct Block-DOM blocks
 * implementing `.hydrate(rootEl, dispatch, state)`.
 */
export function hydrateCursor(parent) {
  let node = parent ? parent.firstChild : null;
  const skipComments = () => {
    while (node && node.nodeType === 8) node = node.nextSibling;
  };
  return {
    get current() {
      return node;
    },
    next() {
      const cur = node;
      if (node) node = node.nextSibling;
      return cur;
    },
    claimElement(expectedTag) {
      skipComments();
      while (node && node.nodeType === 3 && !node.data.trim()) node = node.nextSibling;
      if (!node || node.nodeType !== 1) return null;
      if (expectedTag && node.tagName.toLowerCase() !== String(expectedTag).toLowerCase()) return null;
      const el = node;
      node = node.nextSibling;
      return el;
    },
    claimText() {
      if (node && node.nodeType === 3) {
        const t = node;
        node = node.nextSibling;
        return t;
      }
      const doc = parent?.ownerDocument || document;
      const t = doc.createTextNode("");
      if (parent) parent.insertBefore(t, node || null);
      return t;
    },
    claimComment(prefix) {
      while (node) {
        if (node.nodeType === 8 && (!prefix || String(node.nodeValue).startsWith(prefix))) {
          const c = node;
          node = node.nextSibling;
          return c;
        }
        node = node.nextSibling;
      }
      return null;
    },
    enter(el) {
      return hydrateCursor(el);
    },
  };
}

/**
 * Swaps streamed HTML into `<!--taut-hole:<holeId>-->...<!--/taut-hole:<holeId>-->`
 * inside `rootEl`, preserving both boundary comment markers intact.
 */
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
    const v = n.nodeValue;
    if (v === startVal) startNode = n;
    else if (startNode && v === endVal) {
      endNode = n;
      break;
    }
  }
  if (!startNode || !endNode || startNode.parentNode !== endNode.parentNode) return false;
  const parent = startNode.parentNode;
  while (startNode.nextSibling && startNode.nextSibling !== endNode) {
    parent.removeChild(startNode.nextSibling);
  }
  const tpl = doc.createElement("template");
  tpl.innerHTML = html ?? "";
  parent.insertBefore(tpl.content, endNode);
  return true;
}

function getServerDispatcher(controller) {
  if (!controller) return null;
  if (typeof controller._dispatchServer === "function") return (m) => controller._dispatchServer(m);
  if (typeof controller.dispatchServer === "function") return (m) => controller.dispatchServer(m);
  if (typeof controller.settle === "function") return (m) => controller.settle(m);
  return null;
}

/**
 * Creates a Moving-Model Streaming Reconciler (RFC-0001 §3.1 #2 & §8.2).
 * Tracks `movedMask` (bitwise union of state field bitmasks mutated by client `UiMsg`s
 * since SSR snapshot S_0) and revision `rev`.
 */
export function createMovingModelReconciler(rootEl, controller, opts = {}) {
  let movedMask = typeof opts.initialMovedMask === "number" ? (opts.initialMovedMask | 0) : 0;
  let adoptingHole = false;
  const holeLog = [];

  const getRevision = () => {
    const snap = controller?.getSnapshot?.();
    if (snap && typeof snap.revision === "number") return snap.revision;
    if (typeof controller?.revision === "number") return controller.revision;
    return 0;
  };

  const recordUiMove = (writeMask) => {
    const m = typeof writeMask === "number" ? (writeMask | 0) : ALL_BITS_MASK;
    movedMask = (movedMask | m) | 0;
    return movedMask;
  };

  const dispatchUi = (msg) => {
    const prevSnap = controller?.getSnapshot?.();
    const prevState = prevSnap?.state;
    const prevRev = prevSnap?.revision ?? 0;
    const res = controller.dispatch(msg);
    const nextSnap = controller?.getSnapshot?.();
    const nextState = nextSnap?.state;
    const nextRev = nextSnap?.revision ?? prevRev;

    if (nextRev !== prevRev || !Object.is(nextState, prevState)) {
      const wMask =
        typeof opts.getWriteMask === "function"
          ? opts.getWriteMask(msg, prevState, nextState)
          : (typeof opts.defaultUiWriteMask === "number" ? opts.defaultUiWriteMask : ALL_BITS_MASK);
      recordUiMove(wMask);
    }
    return res;
  };

  const reconciler = {
    rootEl,
    controller,
    get movedMask() {
      return movedMask;
    },
    get rev() {
      return getRevision();
    },
    get isAdoptingHole() {
      return adoptingHole;
    },
    get holeLog() {
      return holeLog;
    },
    getMovedMask() {
      return movedMask;
    },
    getRevision,
    recordUiMove,
    dispatchUi,
    patch: typeof opts.patch === "function" ? opts.patch : null,
    onAdoptHtml: typeof opts.onAdoptHtml === "function" ? opts.onAdoptHtml : null,
    onDiscardHtml: typeof opts.onDiscardHtml === "function" ? opts.onDiscardHtml : null,
    setAdoptingHole(flag) {
      adoptingHole = Boolean(flag);
    },
    applyHole(payload) {
      return applyStreamedHole(reconciler, payload);
    },
  };

  return reconciler;
}

/**
 * Moving-Model Hole Reconciliation (RFC-0001 §3.1 #2 & §8.2):
 *   1. ALWAYS delivers `serverMsg` through `on_server` (`controller._dispatchServer` / `dispatchServer`).
 *   2. Adopts streamed `html` into the DOM ONLY IF `(movedMask & readMask) === 0 && revBeforeMsg === parentRev`;
 *      otherwise discards stale S_0 HTML and lets the moved-on client Block-DOM patch cleanly from S_1.
 */
export function applyStreamedHole(reconciler, payload) {
  if (!reconciler || !payload) {
    throw new TautDefect("InvalidHolePayload", "applyStreamedHole requires reconciler and payload");
  }
  const holeId = String(payload.holeId ?? "");
  const readMask = typeof payload.readMask === "number" ? (payload.readMask | 0) : 0;
  const parentRev = typeof payload.parentRev === "number" ? payload.parentRev : 0;
  const hasServerMsg = "serverMsg" in payload && payload.serverMsg !== undefined;
  const html = typeof payload.html === "string" ? payload.html : undefined;
  const alreadyAdopted = Boolean(payload.adopted);

  const movedMask = reconciler.getMovedMask ? reconciler.getMovedMask() : (reconciler.movedMask | 0);
  const revBeforeMsg = reconciler.getRevision ? reconciler.getRevision() : (reconciler.rev ?? 0);

  // Exact moving-model adoption law:
  // Adopt streamed S_0 HTML ONLY if model has NOT moved on overlapping fields AND rev matches parentRev!
  const canAdoptHtml =
    html !== undefined &&
    revBeforeMsg === parentRev &&
    ((movedMask & readMask) === 0);

  const decision = canAdoptHtml ? "AdoptHtml" : "PatchFromModel";
  let adoptedHtml = false;

  if (canAdoptHtml) {
    if (alreadyAdopted) {
      adoptedHtml = true;
    } else if (reconciler.onAdoptHtml) {
      adoptedHtml = reconciler.onAdoptHtml(holeId, html, payload) !== false;
    } else if (reconciler.rootEl) {
      adoptedHtml = swapHoleHtml(reconciler.rootEl, holeId, html);
    } else {
      adoptedHtml = true;
    }
  } else if (html !== undefined && reconciler.onDiscardHtml) {
    reconciler.onDiscardHtml(holeId, html, { movedMask, readMask, revBeforeMsg, parentRev });
  }

  // ALWAYS deliver `serverMsg` through the machine's `on_server`!
  let deliveredServerMsg = false;
  if (hasServerMsg) {
    const dispatchServer = getServerDispatcher(reconciler.controller);
    if (dispatchServer) {
      reconciler.setAdoptingHole?.(canAdoptHtml);
      try {
        dispatchServer(payload.serverMsg);
        deliveredServerMsg = true;
      } finally {
        reconciler.setAdoptingHole?.(false);
      }
    }
  }

  // If stale S_0 HTML was discarded (model already moved to S_1), ensure Block-DOM patches from S_1!
  if (!canAdoptHtml && typeof reconciler.patch === "function") {
    reconciler.patch();
  }

  const revAfterMsg = reconciler.getRevision ? reconciler.getRevision() : (reconciler.rev ?? revBeforeMsg);
  const entry = {
    holeId,
    decision,
    adoptedHtml,
    discardedStaleHtml: html !== undefined && !canAdoptHtml,
    deliveredServerMsg,
    movedMask,
    readMask,
    revBeforeMsg,
    parentRev,
    revAfterMsg,
  };
  if (Array.isArray(reconciler.holeLog)) reconciler.holeLog.push(entry);
  return entry;
}

/**
 * Fast Eager Direct Block-DOM Hydration (`hydrateDirect`):
 *   - Captures pre-hydration user input edits (`<input>`, `<textarea>`, `<select>`) BEFORE patching.
 *   - Walks/adopts existing SSR DOM nodes in-place without unnecessary full teardown.
 *   - Mounts delegated root listeners and attaches moving-model streaming reconciler to `window.__tautStream`.
 */
export function hydrateDirect(rootEl, controller, blockFactory, opts = {}) {
  if (!rootEl) throw new TautDefect("InvalidRoot", "hydrateDirect requires a root element");
  if (!controller) throw new TautDefect("InvalidController", "hydrateDirect requires a controller");

  let destroyed = false;

  // 1. Capture pre-hydration user input edits BEFORE touching DOM or running initial patch!
  const capturedInputs = capturePreHydrationInputs(rootEl);

  // 2. Create moving-model reconciler tracking `movedMask` and `rev`
  let block = null;
  let patchFn = () => {
    if (destroyed) return;
    if (reconciler.isAdoptingHole && opts.skipPatchDuringAdopt) return;
    const state = controller.getSnapshot().state;
    block?.patch?.(state);
  };

  const reconciler = createMovingModelReconciler(rootEl, controller, {
    ...opts,
    patch: () => patchFn(),
  });

  const dispatchUi = (msg) => {
    if (destroyed) return;
    return reconciler.dispatchUi(msg);
  };

  // 3. Start/mount controller
  if (typeof controller.mount === "function") controller.mount();
  else if (typeof controller.start === "function") controller.start();

  const initialState = controller.getSnapshot().state;
  // Snapshot pre-existing SSR DOM nodes BEFORE invoking blockFactory / hydrate / create
  const existingNodes = collectSubtreeNodes(rootEl);
  const cursor = hydrateCursor(rootEl);

  // 4. Adopt SSR DOM nodes without unnecessary full teardown
  let adoptedInPlace = false;
  if (typeof blockFactory === "function") {
    block = blockFactory(rootEl, dispatchUi, initialState, {
      hydrate: true,
      cursor,
      rootEl,
      reconciler,
    });
  } else {
    block = blockFactory;
  }

  const resetBlockBeforeCreate = () => {
    if (!block || typeof block !== "object") return;
    if (typeof block.destroy === "function") {
      try {
        block.destroy();
      } catch {
        // Ignore partial-hydrate teardown errors before fallback create
      }
    }
    if (typeof block._reset === "function") {
      try {
        block._reset();
      } catch {
        // Ignore partial-hydrate reset errors before fallback create
      }
    }
  };

  const fallbackCreate = () => {
    if (block && typeof block.create === "function") {
      resetBlockBeforeCreate();
    }
    rootEl.textContent = "";
    if (block && typeof block.create === "function") {
      const created = block.create(rootEl, dispatchUi);
      const cNodes = blockNodes(created);
      const finalNodes = cNodes.length > 0 ? cNodes : blockNodes(block);
      for (let i = 0; i < finalNodes.length; i++) {
        if (finalNodes[i] && finalNodes[i].parentNode !== rootEl) {
          rootEl.appendChild(finalNodes[i]);
        }
      }
    } else {
      const bNodes = blockNodes(block);
      for (let i = 0; i < bNodes.length; i++) {
        if (bNodes[i] && bNodes[i].parentNode !== rootEl) {
          rootEl.appendChild(bNodes[i]);
        }
      }
    }
  };

  const isIgnorableSibling = (n) => {
    if (!n) return true;
    if (n.nodeType === 8) return true;
    if (n.nodeType === 3 && !n.data.trim()) return true;
    return false;
  };

  const hasExtraUnownedChildren = (nodes) => {
    const owned = new Set(nodes);
    const curKids = rootEl.childNodes ? [...rootEl.childNodes] : [];
    for (let i = 0; i < curKids.length; i++) {
      const k = curKids[i];
      if (owned.has(k) || isIgnorableSibling(k)) continue;
      let wrapsOwned = false;
      for (let j = 0; j < nodes.length; j++) {
        if (k && typeof k.contains === "function" && k.contains(nodes[j])) {
          wrapsOwned = true;
          break;
        }
      }
      if (!wrapsOwned) return true;
    }
    return false;
  };

  const isAdoptedNode = (n) => {
    let cur = n;
    while (cur) {
      if (existingNodes.has(cur)) return true;
      cur = cur.__tautSplitFrom || null;
    }
    return false;
  };

  if (block && typeof block.hydrate === "function") {
    const hydRes = block.hydrate(rootEl, dispatchUi, initialState, cursor);
    if (hydRes === false) {
      fallbackCreate();
      adoptedInPlace = false;
    } else {
      const rNodes = blockNodes(hydRes);
      const nodes = rNodes.length > 0 ? rNodes : blockNodes(block);
      if (nodes.length > 0) {
        if (hasExtraUnownedChildren(nodes)) {
          if (typeof block.create === "function") {
            fallbackCreate();
          } else {
            const owned = new Set(nodes);
            const curKids = rootEl.childNodes ? [...rootEl.childNodes] : [];
            for (let i = 0; i < curKids.length; i++) {
              const k = curKids[i];
              if (!owned.has(k) && !nodes.some((n) => k && typeof k.contains === "function" && k.contains(n))) {
                k.remove?.();
              }
            }
          }
          adoptedInPlace = false;
        } else {
          const nonComment = nodes.filter((n) => n && n.nodeType !== 8);
          const nonEmpty = nonComment.filter((n) => !(n.nodeType === 3 && n.data === ""));
          if (nonEmpty.length > 0) {
            adoptedInPlace =
              existingNodes.size > 0 &&
              nonEmpty.every((n) => isAdoptedNode(n) && rootEl.contains(n));
          } else if (nonComment.length > 0) {
            adoptedInPlace =
              existingNodes.size > 0 &&
              nonComment.every((n) => isAdoptedNode(n) && rootEl.contains(n));
          } else {
            const curKids = rootEl.childNodes ? [...rootEl.childNodes].filter((n) => n.nodeType !== 8) : [];
            adoptedInPlace =
              existingNodes.size > 0 &&
              curKids.length > 0 &&
              curKids.every((n) => isAdoptedNode(n));
          }
        }
      } else {
        const curKids = rootEl.childNodes ? [...rootEl.childNodes].filter((n) => n.nodeType !== 8) : [];
        const insertedNew = curKids.some((n) => !isAdoptedNode(n));
        if (insertedNew) {
          if (typeof block.create === "function") {
            fallbackCreate();
          } else {
            const allKids = rootEl.childNodes ? [...rootEl.childNodes] : [];
            for (let i = 0; i < allKids.length; i++) {
              if (existingNodes.has(allKids[i])) {
                allKids[i].remove?.();
              }
            }
          }
          adoptedInPlace = false;
        } else {
          adoptedInPlace =
            existingNodes.size > 0 &&
            curKids.length > 0 &&
            curKids.every((n) => isAdoptedNode(n));
        }
      }
    }
  } else {
    const preNodes = blockNodes(block);
    const preNonComment = preNodes.filter((n) => n && n.nodeType !== 8);
    const preAdopted =
      existingNodes.size > 0 &&
      preNonComment.length > 0 &&
      !hasExtraUnownedChildren(preNodes) &&
      preNonComment.every((n) => isAdoptedNode(n) && rootEl.contains(n));
    if (preAdopted) {
      adoptedInPlace = true;
    } else {
      fallbackCreate();
      adoptedInPlace = false;
    }
  }

  // 5. Initial patch: ALWAYS run after fallback create; when adopted in-place with
  //    `initialPatch: false`, seed the block's previous-state cache so subsequent
  //    unrelated updates only patch actually-changed fields and preserve pre-boot edits!
  if (!adoptedInPlace || opts.initialPatch !== false) {
    block?.patch?.(initialState);
  } else if (typeof block?._seed === "function") {
    block._seed(initialState);
  }

  // 6. Restore pre-hydration user input edits so user typing is NEVER wiped by hydration!
  const restoredInputs = restorePreHydrationInputs(rootEl, capturedInputs);
  if (restoredInputs.length > 0 && typeof opts.onPreHydrationInput === "function") {
    opts.onPreHydrationInput(restoredInputs, dispatchUi);
  }

  // 7. Subscribe to future state transitions
  const unsubscribe = controller.subscribe(() => patchFn());

  // 8. Connect to constant SHA-256 streaming observer (`window.__tautStream`) if present
  const win = rootEl.ownerDocument?.defaultView || (typeof window !== "undefined" ? window : null);
  const onStreamHole = (payload) => {
    if (!destroyed) reconciler.applyHole(payload);
  };
  let detachedStream = false;
  if (opts.attachStream !== false && win?.__tautStream && typeof win.__tautStream.attach === "function") {
    win.__tautStream.attach(onStreamHole);
  }

  return {
    rootEl,
    block,
    reconciler,
    adoptedInPlace,
    restoredInputs,
    dispatch: dispatchUi,
    patch: patchFn,
    applyStreamedHole(payload) {
      return reconciler.applyHole(payload);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (!detachedStream && win?.__tautStream && typeof win.__tautStream.detach === "function") {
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

if (typeof globalThis !== "undefined") {
  globalThis.__tautHydrateDirect = hydrateDirect;
}

// =============================================================================
// Conservative Region-Local Resumability (`resumeRegions`)
// =============================================================================

/**
 * Reads and safely parses the boundary-relative `<script type="application/json" data-taut-region="<mountId>">`
 * record using bounded lexeme-preserving JSON parsing (`parseBoundedJson`).
 */
export function readRegionRecord(rootEl, mountId) {
  const scope = rootEl || (typeof document !== "undefined" ? document : null);
  if (!scope || typeof scope.querySelector !== "function") return null;
  const safeAttr = String(mountId).replace(/["\\]/g, "\\$&");
  const scriptEl = scope.querySelector(`script[type="application/json"][data-taut-region="${safeAttr}"]`);
  if (!scriptEl) return null;
  const rawText = scriptEl.textContent || "";
  const parsed = parseBoundedJson(rawText);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new TautDefect("InvalidRegionRecord", `Malformed region record for ${mountId}`);
  }
  const state =
    typeof parsed.stateJson === "string"
      ? parseBoundedJson(parsed.stateJson)
      : (parsed.stateJson ?? null);
  return { ...parsed, state, scriptEl };
}

function replayDomEvent(target, origEvent, replayedSet) {
  if (!target || typeof target.dispatchEvent !== "function") return;
  const type = origEvent.type;
  let cloned;
  if (typeof MouseEvent === "function" && origEvent instanceof MouseEvent) {
    cloned = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      button: origEvent.button,
      buttons: origEvent.buttons,
      clientX: origEvent.clientX,
      clientY: origEvent.clientY,
      ctrlKey: origEvent.ctrlKey,
      shiftKey: origEvent.shiftKey,
      altKey: origEvent.altKey,
      metaKey: origEvent.metaKey,
    });
  } else if (typeof KeyboardEvent === "function" && origEvent instanceof KeyboardEvent) {
    cloned = new KeyboardEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      key: origEvent.key,
      code: origEvent.code,
      ctrlKey: origEvent.ctrlKey,
      shiftKey: origEvent.shiftKey,
      altKey: origEvent.altKey,
      metaKey: origEvent.metaKey,
    });
  } else {
    cloned = new Event(type, { bubbles: true, cancelable: true, composed: true });
  }
  replayedSet.add(cloned);
  target.dispatchEvent(cloned);
}

/**
 * Conservative Region-Local Resumability (RFC-0001 §3.1 #1/#6 & §8.2):
 *   - Loads ZERO resumable island modules at page boot!
 *   - Binds one lightweight delegated listener per event type reading adjacent `data-taut-region` records.
 *   - On first user interaction inside a resumable region:
 *       1. Verifies `schemaVersion` & `codeVersion`,
 *       2. Dynamically invokes `loadRegion(record.moduleRef, record, mountEl)`,
 *       3. Rehydrates ONLY that region from its conservative `stateJson`,
 *       4. Replays the triggering event seamlessly!
 */
export function resumeRegions(rootEl, opts = {}) {
  const scope = rootEl || (typeof document !== "undefined" ? document : null);
  if (!scope || typeof scope.addEventListener !== "function") {
    throw new TautDefect("InvalidRoot", "resumeRegions requires a Document or Element root");
  }
  if (typeof opts.loadRegion !== "function") {
    throw new TautDefect("MissingLoader", "resumeRegions requires opts.loadRegion(moduleRef, record, mountEl)");
  }

  const events = Array.isArray(opts.events) && opts.events.length > 0 ? [...opts.events] : DEFAULT_RESUME_EVENTS;
  const loadedRegions = new Set();
  const inFlight = new Map();
  const handles = new Map();
  const queuedEvents = new Map();
  const replayedEvents = new WeakSet();
  let destroyed = false;

  const findMountEl = (mountId) => {
    const safeAttr = String(mountId).replace(/["\\]/g, "\\$&");
    return scope.querySelector(`[data-taut-mount="${safeAttr}"]`);
  };

  const verifyVersions = (record) => {
    if (opts.expectedSchemaVersion !== undefined && record.schemaVersion !== opts.expectedSchemaVersion) {
      if (typeof opts.onVersionMismatch === "function") {
        const allow = opts.onVersionMismatch("schemaVersion", record);
        if (allow === false) return false;
      } else {
        throw new TautDefect(
          "RegionSchemaVersionMismatch",
          `Region ${record.mountId} schemaVersion ${record.schemaVersion} !== expected ${opts.expectedSchemaVersion}`,
        );
      }
    }
    if (opts.expectedCodeVersion !== undefined && record.codeVersion !== opts.expectedCodeVersion) {
      if (typeof opts.onVersionMismatch === "function") {
        const allow = opts.onVersionMismatch("codeVersion", record);
        if (allow === false) return false;
      } else {
        throw new TautDefect(
          "RegionCodeVersionMismatch",
          `Region ${record.mountId} codeVersion ${record.codeVersion} !== expected ${opts.expectedCodeVersion}`,
        );
      }
    }
    return true;
  };

  const resumeOne = async (mountId, mountElOverride) => {
    if (destroyed) return null;
    if (handles.has(mountId)) return handles.get(mountId);
    if (inFlight.has(mountId)) return inFlight.get(mountId);

    const mountEl = mountElOverride || findMountEl(mountId);
    if (!mountEl) return null;

    const record = readRegionRecord(scope, mountId);
    if (!record || record.kind === "static") return null;
    if (!verifyVersions(record)) return null;

    const promise = (async () => {
      const mod = await opts.loadRegion(record.moduleRef, record, mountEl);
      if (destroyed) return null;
      let handle = null;
      if (typeof mod === "function") {
        handle = await mod(mountEl, record.state, record);
      } else if (mod && typeof mod.resume === "function") {
        handle = await mod.resume(mountEl, record.state, record);
      } else if (mod && typeof mod.hydrate === "function") {
        handle = await mod.hydrate(mountEl, record.state, record);
      } else if (mod && typeof mod.default === "function") {
        handle = await mod.default(mountEl, record.state, record);
      } else {
        handle = mod ?? {};
      }
      loadedRegions.add(mountId);
      handles.set(mountId, handle);
      inFlight.delete(mountId);
      return handle;
    })().catch((err) => {
      inFlight.delete(mountId);
      if (typeof opts.onError === "function") {
        opts.onError(err, mountId, record);
        return null;
      }
      throw err;
    });

    inFlight.set(mountId, promise);
    return promise;
  };

  const onDelegatedEvent = (ev) => {
    if (destroyed || replayedEvents.has(ev)) return;
    const target = ev.target;
    if (!target || typeof target.closest !== "function") return;
    const mountEl = target.closest("[data-taut-mount]");
    const doc = scope.ownerDocument || (typeof document !== "undefined" ? document : null);
    if (!mountEl || (scope !== doc && typeof scope.contains === "function" && !scope.contains(mountEl))) return;

    const mountId = mountEl.getAttribute("data-taut-mount");
    if (!mountId || loadedRegions.has(mountId)) return;

    const kindAttr = mountEl.getAttribute("data-taut-region-kind");
    if (kindAttr === "static") return;

    const record = readRegionRecord(scope, mountId);
    if (!record || record.kind === "static") return;

    // Only wake if this event type is declared in the region's eventTable (when non-empty)
    const tableKeys = record.eventTable ? Object.keys(record.eventTable) : [];
    if (tableKeys.length > 0 && !(ev.type in record.eventTable)) return;

    if (ev.type === "submit") ev.preventDefault();

    let queue = queuedEvents.get(mountId);
    const alreadyLoading = inFlight.has(mountId);
    if (!queue) {
      queue = [];
      queuedEvents.set(mountId, queue);
    }
    queue.push({ event: ev, target });

    if (alreadyLoading) return;

    resumeOne(mountId, mountEl).then((handle) => {
      const pending = queuedEvents.get(mountId) || [];
      queuedEvents.delete(mountId);
      if (destroyed || !handle) return;
      for (let i = 0; i < pending.length; i++) {
        const item = pending[i];
        if (typeof handle.replay === "function") {
          handle.replay(item.event, item.target);
        } else {
          replayDomEvent(item.target, item.event, replayedEvents);
        }
      }
    });
  };

  const bound = [];
  for (let i = 0; i < events.length; i++) {
    const evName = events[i];
    const capture = evName === "focus" || evName === "blur" || evName === "submit";
    scope.addEventListener(evName, onDelegatedEvent, capture);
    bound.push([evName, capture]);
  }

  // Optionally auto-boot any regions explicitly marked `kind: "eager"` (never loads `"resumable"` or `"static"`!)
  if (opts.bootEager !== false && typeof scope.querySelectorAll === "function") {
    const scripts = scope.querySelectorAll('script[type="application/json"][data-taut-region]');
    for (let i = 0; i < scripts.length; i++) {
      const mid = scripts[i].getAttribute("data-taut-region");
      if (!mid) continue;
      try {
        const rec = readRegionRecord(scope, mid);
        if (rec && rec.kind === "eager") {
          void resumeOne(mid);
        }
      } catch {}
    }
  }

  return {
    getLoadedRegions() {
      return new Set(loadedRegions);
    },
    isResumed(mountId) {
      return loadedRegions.has(mountId);
    },
    getHandle(mountId) {
      return handles.get(mountId);
    },
    getRecord(mountId) {
      return readRegionRecord(scope, mountId);
    },
    resume(mountId) {
      return resumeOne(mountId);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (let i = 0; i < bound.length; i++) {
        scope.removeEventListener(bound[i][0], onDelegatedEvent, bound[i][1]);
      }
      for (const h of handles.values()) {
        try {
          h?.destroy?.();
        } catch {}
      }
      handles.clear();
      inFlight.clear();
      queuedEvents.clear();
      loadedRegions.clear();
    },
  };
}
