// Browser side of the optional app roles. Each of their functions connects one role to a controller and
// returns `sync`, which the controller calls after a state change, and `stop`. Helpers of elements are at the end.
// `host` is { state(), ui(msg), server(msg), defect(error, cmd, need), run(fn, signal) }. Only `appRoute` may call
// it before it returns; everything else answers later, so a running `sync` is never interrupted.

/** Equal Taut values have equal identities. */
const identity = (v) => {
  if (v === null || typeof v !== "object") return typeof v === "string" ? JSON.stringify(v) : typeof v + String(v);
  if (typeof v[Symbol.iterator] === "function") {
    const items = Array.from(v, identity);
    return v instanceof Map || v instanceof Set ? "{" + items.sort() + "}" : "[" + items + "]";
  }
  return "{" + Object.keys(v).map((k) => k + ":" + identity(v[k])) + "}";
};

/** Keeps one running entry per key of `wanted`. An entry is retired before its work is aborted. */
const reconcile = (live, wanted, start) => {
  for (const [key, entry] of live) {
    if (wanted.get(key)?.source === entry.source) continue;
    live.delete(key);
    entry.stop();
  }
  for (const [key, want] of wanted) {
    if (live.has(key)) continue;
    const entry = { source: want.source, stop() {} };
    live.set(key, entry);
    entry.stop = start(want.item, () => live.get(key) === entry) ?? entry.stop;
  }
};

/** Loads what `needs(state)` lists, once per listed value. */
export function appNeeds(host, needs, load, hasCtx) {
  const live = new Map();
  const start = (need, isLive) => {
    const abort = new AbortController();
    queueMicrotask(async () => {
      if (!isLive()) return;
      try {
        const msg = await (hasCtx ? host.run((ctx) => load(ctx, need), abort.signal) : load(need));
        if (isLive()) host.server(msg);
      } catch (error) {
        if (isLive()) host.defect(error, undefined, need);
      }
    });
    return () => abort.abort();
  };
  return {
    sync() {
      reconcile(live, new Map(needs(host.state()).map((item) => [identity(item), { source: "", item }])), start);
    },
    stop() { reconcile(live, new Map(), start); },
  };
}

const on = (target, types, run) => {
  const listener = (event) => run(event);
  for (const type of types.split(" ")) target.addEventListener(type, listener);
  return () => { for (const type of types.split(" ")) target.removeEventListener(type, listener); };
};

const isTyping = (el) => !!el?.closest?.("input,textarea,select,[contenteditable]:not([contenteditable=false])");

const isApple = () => /mac|iphone|ipad/i.test(navigator.userAgentData?.platform ?? navigator.platform ?? "");

const matchesCombo = (combo, e) => {
  const parts = combo.toLowerCase().split("+");
  const key = parts.pop() || "+";
  const held = { ctrl: e.ctrlKey, meta: e.metaKey, shift: e.shiftKey, alt: e.altKey };
  const wanted = parts.map((part) => (part === "mod" ? (isApple() ? "meta" : "ctrl") : part));
  // Shift is part of how a character such as "?" is typed.
  return e.key.toLowerCase() === key && Object.keys(held).every((name) =>
    held[name] === wanted.includes(name) || (name === "shift" && key.length === 1 && !/[a-z]/.test(key)));
};

const here = () => location.pathname + location.search + location.hash;

const SOURCES = {
  every(arg, send) {
    const timer = setInterval(() => send({ number: Date.now() }), Number(arg));
    return () => clearInterval(timer);
  },
  visible(_arg, send) {
    const tell = () => send({ flag: document.visibilityState === "visible" });
    queueMicrotask(tell);
    return on(document, "visibilitychange", tell);
  },
  in_view(arg, send) {
    const observer = new IntersectionObserver((entries) => send({ flag: entries.at(-1).isIntersecting }), { rootMargin: "300px" });
    queueMicrotask(() => {
      const el = document.getElementById(arg);
      if (el) observer.observe(el);
    });
    return () => observer.disconnect();
  },
  online(_arg, send) {
    const tell = () => send({ flag: navigator.onLine });
    queueMicrotask(tell);
    return on(globalThis, "online offline", tell);
  },
  media(arg, send) {
    const query = matchMedia(arg);
    const tell = () => send({ flag: query.matches });
    queueMicrotask(tell);
    return on(query, "change", tell);
  },
  key_down: (_arg, send) => on(globalThis, "keydown", (e) => {
    if (!e.isComposing) send({}, { key: e.key, ctrl: e.ctrlKey, meta: e.metaKey, shift: e.shiftKey, alt: e.altKey, typing: isTyping(e.target) });
  }),
  shortcut: (arg, send) => on(globalThis, "keydown", (e) => {
    if (e.isComposing || e.repeat || !matchesCombo(arg, e)) return;
    e.preventDefault();
    send({});
  }),
  storage: (arg, send) => on(globalThis, "storage", (e) => {
    if (e.storageArea === localStorage && (e.key === arg || e.key === null)) send({ text: e.newValue ?? "" });
  }),
  server_events(arg, send) {
    const source = new EventSource(arg);
    source.onmessage = (e) => send({ text: e.data });
    return () => source.close();
  },
  history: (_arg, send) => on(globalThis, "popstate", () => send({ text: here() })),
};

/** Runs the event sources that `subscriptions(state)` lists. */
export function appSubs(host, subscriptions) {
  const live = new Map();
  const start = (sub, isLive) => {
    const send = (signal, press) => {
      if (!isLive()) return;
      try {
        host.server(current.get(sub.key).on_signal({
          text: "", flag: false, number: 0, ...signal,
          press: press ?? { key: "", ctrl: false, meta: false, shift: false, alt: false, typing: false },
        }));
      } catch (error) { host.defect(error); }
    };
    try { return SOURCES[sub.kind](sub.arg, send); } catch (error) { queueMicrotask(() => host.defect(error)); }
  };
  // The newest handler per key, so a running source never answers with a stale closure.
  let current = new Map();
  return {
    sync() {
      const subs = subscriptions(host.state());
      const wanted = new Map(subs.map((item) => [item.key, { source: item.kind + " " + item.arg, item }]));
      if (wanted.size !== subs.length) throw new Error("DuplicateSubscriptionKey");
      current = new Map(subs.map((sub) => [sub.key, sub]));
      reconcile(live, wanted, start);
    },
    stop() { reconcile(live, new Map(), start); },
  };
}

const showTop = () => {
  const id = decodeURIComponent(location.hash.slice(1));
  const target = id && document.getElementById(id);
  if (target) target.scrollIntoView();
  else scrollTo(0, 0);
};

const RIGHT_TO_LEFT = /^(ar|arc|ckb|dv|fa|he|ps|sd|ug|ur|yi)\b/i;

/** Keeps the address bar, the title, the language and the state in step, and turns link clicks into messages. */
export function appRoute(host, route) {
  let address = route.address(host.state());
  // The navigation that is being entered: a link adds a history entry, the back button must not.
  let nav = null;

  const enter = (url, how) => {
    const [msg] = route.enter(url);
    if (msg === undefined) return false;
    nav = { url, how };
    try { host.ui(msg); } finally { nav = null; }
    return true;
  };
  const write = (how, url) => {
    if (url !== here()) try { history[how](null, "", url); } catch {}
  };
  // A fragment that the app does not model stays in the address bar.
  const isCurrent = () => address === here() || address === location.pathname + location.search;

  const onClick = (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const link = e.target.closest?.("a[href]");
    if (!link || !/^(_self)?$/.test(link.getAttribute("target") ?? "") || link.hasAttribute("download")) return;
    const url = new URL(link.getAttribute("href"), document.baseURI);
    if (url.origin !== location.origin) return;
    const page = url.pathname + url.search;
    // The browser handles a jump within the page and reports it as `popstate`.
    if (url.hash && page === location.pathname + location.search) return;
    if (!enter(page + url.hash, "pushState")) return;
    e.preventDefault();
    if (here() === page + url.hash) showTop();
  };
  const onPop = () => {
    if (here() === address) return;
    if (!enter(here(), "replaceState")) location.reload();
    else if (!isCurrent()) write("replaceState", address);
  };

  if (here() !== address && enter(here(), "replaceState")) {
    address = route.address(host.state());
    if (!isCurrent()) write("replaceState", address);
  }
  const unbind = [on(document, "click", onClick), on(globalThis, "popstate", onPop)];

  return {
    sync() {
      const state = host.state();
      const title = route.title(state);
      if (document.title !== title) document.title = title;
      const language = route.language(state);
      const root = document.documentElement;
      if (language && root.lang !== language) {
        root.lang = language;
        root.dir = RIGHT_TO_LEFT.test(language) ? "rtl" : "ltr";
      }
      const next = route.address(state);
      if (next === address) return;
      address = next;
      if (nav) return write(nav.how, nav.url.split("#")[0] === next ? nav.url : next);
      // Without a link or the back button, a new page adds an entry and a new query does not.
      const isNewPage = new URL(next, location.href).pathname !== location.pathname;
      write(isNewPage ? "pushState" : "replaceState", next);
      if (isNewPage) queueMicrotask(showTop);
    },
    stop() { for (const off of unbind) off(); },
  };
}

// ---- Elements ----

/** The form that carries a `remote fn` call with picked files: its JSON, and each file under its id. Null without files. */
function filesForm(call, stringify) {
  let form = null;
  const visit = (value) => {
    if (value === null || typeof value !== "object") return;
    const file = this.get(value.id);
    if (!file) return Object.values(value).forEach(visit);
    form ??= new FormData();
    if (!form.has(value.id)) form.append(value.id, file, value.name);
  };
  visit(call.args);
  form?.append("call", stringify(call));
  return form;
}

/** The files picked in an `<input type="file">` as `Std.File.File` values. Their contents wait here for a `remote fn` call. */
export const pickedFiles = (input) => {
  const store = (globalThis.__tautFiles ??= Object.assign(new Map(), { form: filesForm }));
  return Array.from(input.files ?? [], (file) => {
    const id = "file-" + crypto.getRandomValues(new Uint32Array(4)).join("-");
    store.set(id, file);
    return { id, name: file.name, media_type: file.type, size: file.size };
  });
};

const wantsModal = new WeakMap();

/** Opens or closes a dialog as a modal when `open` changes. It waits a moment, since only a connected dialog can open. */
export const patchModal = (el, open) => {
  const was = wantsModal.get(el) ?? false;
  wantsModal.set(el, open);
  if (open === was) return;
  queueMicrotask(() => {
    const wanted = wantsModal.get(el);
    if (!el.isConnected || el.open === wanted) return;
    if (wanted) el.showModal();
    else el.close();
  });
};

/** Sets `aria-activedescendant` and scrolls to that element, which the browser leaves to the page. */
export const patchActive = (el, name, id) => {
  if (!id) return el.removeAttribute(name);
  if (el.getAttribute(name) === id) return;
  el.setAttribute(name, id);
  queueMicrotask(() => document.getElementById(id)?.scrollIntoView({ block: "nearest" }));
};

/** Keeps `autofocus` and moves the focus to an element that gets it. An element of the server's page has it already. */
export const patchFocus = (el, on) => {
  if (!on) return el.removeAttribute("autofocus");
  if (el.hasAttribute("autofocus")) return;
  el.setAttribute("autofocus", "");
  queueMicrotask(() => el.focus());
};

/** Marks the whole text of a field that gets the focus. Safari takes the mark away again when the button comes up, so it waits for that. */
export const selectOnFocus = (el) => el.addEventListener("focus", () => setTimeout(() => el.select(), 1));

/** The key of an event, which keeps its usual effect unless `data_prevent_keys` lists it. That list calls the space bar `Space`. */
export const pressedKey = (event, el) => {
  const isPlain = !event.ctrlKey && !event.metaKey && !event.altKey;
  if (isPlain && el.dataset.preventKeys?.split(" ").includes(event.key === " " ? "Space" : event.key)) event.preventDefault();
  return event.key;
};

// ---- Views marked `@lazy` ----
// A linked build gives each of them a file of its own, which `get` then loads. Elsewhere `get` returns the view at once.

const lazyViews = new Map();

const loadView = (lazy) => {
  if (lazy.make || lazy.loading) return lazy.loading;
  const got = lazy.get();
  if (typeof got === "function") {
    lazy.make = got;
    return null;
  }
  const loaded = (make) => { lazy.make = make; };
  const failed = (error) => { lazy.loading = null; throw error; };
  return (lazy.loading = got.then(loaded, failed));
};

const LAST_RELOAD = "taut-view-reload";

/** A new version of the site may have replaced the file. Its own page names the right one, so this loads that page once. */
const reloadForView = (error) => {
  const reload = () => location.reload();
  if (navigator.onLine === false) return addEventListener("online", reload, { once: true });
  if (Date.now() - Number(sessionStorage.getItem(LAST_RELOAD)) < 10_000) throw error;
  sessionStorage.setItem(LAST_RELOAD, String(Date.now()));
  reload();
};

/** Stands in for a view until its code is there. */
const waitingBlock = (lazy) => {
  const mark = document.createComment("");
  let dispatch, args, block;
  let isOver = false;
  const show = () => {
    if (isOver || !lazy.make) return;
    block = lazy.make();
    block.create(mark.parentNode, dispatch, mark);
    if (args) block.patch(...args);
  };
  return {
    get el() { return block?.el ?? mark; },
    get nodes() { return block ? [...block.nodes, mark] : [mark]; },
    create(parent, send, anchor) {
      dispatch = send;
      parent?.insertBefore(mark, anchor || null);
      loadView(lazy).catch(reloadForView).then(show);
      return mark;
    },
    hydrate: () => false,
    _seed() {},
    _ru() { block?._ru?.(); },
    patch(...values) {
      args = values;
      block?.patch(...values);
    },
    destroy() {
      isOver = true;
      block?.destroy();
      mark.remove();
    },
  };
};

/** The view `name`, whose code `get` returns or loads. The result makes a block, as the function of any other view does. */
export const lazyView = (name, get) => {
  const lazy = lazyViews.get(name) ?? { get, make: null, loading: null };
  lazyViews.set(name, lazy);
  return () => {
    // A failure shows up where the view is used.
    loadView(lazy)?.catch(() => {});
    return lazy.make ? lazy.make() : waitingBlock(lazy);
  };
};

/**
 * Runs `start` once the code of the views in `names` is there, which the page of the server shows. The code of the other
 * views follows when the browser has nothing else to do, unless the visitor wants to save data.
 */
export const startWithViews = (names, start) => {
  const shown = (names ?? "").split(" ").map((name) => lazyViews.has(name) && loadView(lazyViews.get(name))).filter(Boolean);
  // One after another, so that a view which is needed meanwhile does not have to share the connection with all of them.
  const loadRest = async () => { for (const lazy of lazyViews.values()) await loadView(lazy)?.catch(() => {}); };
  const run = () => {
    start();
    if (!navigator.connection?.saveData) (globalThis.requestIdleCallback ?? setTimeout)(loadRest);
  };
  if (shown.length) Promise.allSettled(shown).then(run);
  else queueMicrotask(run);
};
