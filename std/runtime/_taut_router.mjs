const normBase = (base) => {
  if (!base) return "";
  const b = String(base).trim();
  return (b.startsWith("/") ? b : "/" + b).replace(/\/+$/, "");
};

const normRel = (p) => {
  if (!p) return "/";
  const s = String(p).trim();
  return s.startsWith("/") ? s : "/" + s;
};

const matchesBase = (full, base) =>
  full === base || full.startsWith(base + "/") || full.startsWith(base + "?") || full.startsWith(base + "#");

const stripBase = (full, base) => {
  const s = normRel(full);
  if (!base) return s;
  if (s === base) return "/";
  if (!matchesBase(s, base)) return s;
  const rest = s.slice(base.length);
  return rest.startsWith("/") ? rest : "/" + rest;
};

const joinBase = (rel, base) => {
  const r = normRel(rel);
  return !base ? r : r === "/" ? base + "/" : base + r;
};

export function createRouter(opts = {}) {
  const base = normBase(opts.basePath || "");
  const onNav = typeof opts.onNavigate === "function" ? opts.onNavigate : () => {};
  const win = typeof globalThis.window === "object" && globalThis.window ? globalThis.window : null;
  const loc = win?.location || globalThis.location || null;
  const hist = win?.history || globalThis.history || null;
  const nav = win?.navigation || globalThis.navigation || null;

  const caps = {
    navigation: !!(nav && typeof nav.addEventListener === "function" && typeof nav.navigate === "function" && loc),
    history: !!(hist && typeof hist.pushState === "function" && loc),
    hash: !!loc,
    memory: true,
  };
  const order = ["navigation", "history", "hash", "memory"];
  const start = order.indexOf(opts.mode || "auto");
  const mode = order.slice(start < 0 ? 0 : start).find((m) => caps[m]) || "memory";

  let dead = false;
  let memPath = "/";
  let lastHashPath = null;

  const readHashPath = () => {
    if (!loc) return memPath;
    const h = loc.hash || "";
    return stripBase((h.startsWith("#") ? h.slice(1) : h) || "/", base);
  };

  const currentPath = () => {
    if (mode === "memory") return memPath;
    if (mode === "hash") return readHashPath();
    return stripBase(loc ? (loc.pathname || "/") + (loc.search || "") + (loc.hash || "") : memPath, base);
  };

  let unbind = null;
  if (mode === "navigation") {
    const onNavigate = (e) => {
      if (dead || !e.canIntercept || e.downloadRequest || e.formData) return;
      let u;
      try { u = new URL(e.destination.url); } catch { return; }
      if (loc && u.origin !== loc.origin) return;
      const full = u.pathname + u.search + u.hash;
      if (base && !matchesBase(full, base)) return;
      const rel = stripBase(full, base);
      const source = e.info?._tautSrc || (e.navigationType === "traverse" ? "pop" : "navigation");
      e.intercept({ handler() { if (!dead) onNav(rel, { mode: "navigation", source }); } });
    };
    nav.addEventListener("navigate", onNavigate);
    unbind = () => nav.removeEventListener("navigate", onNavigate);
  } else if (mode === "history" && win) {
    const onPop = () => { if (!dead) onNav(currentPath(), { mode: "history", source: "pop" }); };
    win.addEventListener("popstate", onPop);
    unbind = () => win.removeEventListener("popstate", onPop);
  } else if (mode === "hash" && win) {
    lastHashPath = readHashPath();
    const onHash = () => {
      if (dead) return;
      const p = readHashPath();
      if (p === lastHashPath) return;
      lastHashPath = p;
      onNav(p, { mode: "hash", source: "hash" });
    };
    win.addEventListener("hashchange", onHash);
    unbind = () => win.removeEventListener("hashchange", onHash);
  }

  const navigate = (source, path) => {
    if (dead) return;
    const rel = normRel(path);
    const full = joinBase(rel, base);
    const stateOp = source === "push" ? "pushState" : "replaceState";
    if (mode === "navigation") {
      try {
        nav.navigate(full, { history: source, info: { _tautSrc: source } });
        return;
      } catch {
        hist?.[stateOp](null, "", full);
      }
    } else if (mode === "history") {
      hist[stateOp](null, "", full);
    } else if (mode === "hash") {
      lastHashPath = rel;
      if (source === "push") loc.hash = "#" + full;
      else if (hist && typeof hist.replaceState === "function") {
        hist.replaceState(null, "", (loc.pathname || "/") + (loc.search || "") + "#" + full);
      } else {
        loc.replace("#" + full);
      }
    } else {
      memPath = rel;
    }
    onNav(rel, { mode, source });
  };

  return {
    mode,
    currentPath,
    push: (path) => navigate("push", path),
    replace: (path) => navigate("replace", path),
    destroy() {
      if (dead) return;
      dead = true;
      unbind?.();
    },
  };
}

export function browserOrigin() {
  return globalThis.location?.origin ?? "";
}

export function browserPath() {
  try {
    const { pathname, search, hash } = globalThis.location;
    return pathname + search + hash;
  } catch { return ""; }
}

export function browserNavigate(action, path) {
  try {
    const history = globalThis.history;
    if (action === "back" || action === "forward") {
      history[action]();
      return true;
    }
    if (action !== "push" && action !== "replace") return false;
    if (!path.startsWith("/") || path.startsWith("//") || /[\\\x00-\x1f\x7f]/.test(path)) return false;
    const loc = globalThis.location;
    const url = new URL(path, loc.href);
    if (url.origin !== loc.origin || !/^https?:$/.test(url.protocol)) return false;
    if (action === "push") history.pushState(null, "", url.href);
    else history.replaceState(history.state, "", url.href);
    return true;
  } catch { return false; }
}
