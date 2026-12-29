function normBase(base) {
  if (!base) return "";
  let b = String(base).trim();
  if (!b.startsWith("/")) b = "/" + b;
  return b.replace(/\/+$/, "");
}

function normRel(p) {
  if (!p) return "/";
  let s = String(p).trim();
  if (!s.startsWith("/")) s = "/" + s;
  return s;
}

function stripBase(full, base) {
  const s = normRel(full);
  if (!base) return s;
  if (s === base) return "/";
  if (s.startsWith(base + "/") || s.startsWith(base + "?") || s.startsWith(base + "#")) {
    const rest = s.slice(base.length);
    return rest.startsWith("/") ? rest : "/" + rest;
  }
  return s;
}

function joinBase(rel, base) {
  const r = normRel(rel);
  if (!base) return r;
  return r === "/" ? base + "/" : base + r;
}

export function createRouter(opts = {}) {
  const base = normBase(opts.basePath || "");
  const onNav = typeof opts.onNavigate === "function" ? opts.onNavigate : () => {};
  const win = typeof globalThis.window === "object" && globalThis.window ? globalThis.window : null;
  const loc = win?.location || globalThis.location || null;
  const hist = win?.history || globalThis.history || null;
  const nav = win?.navigation || globalThis.navigation || null;

  const hasNav = !!(nav && typeof nav.addEventListener === "function" && typeof nav.navigate === "function" && loc);
  const hasHist = !!(hist && typeof hist.pushState === "function" && loc);
  const hasHash = !!loc;

  const reqMode = opts.mode || "auto";
  let mode = reqMode;
  if (mode === "auto") {
    mode = hasNav ? "navigation" : hasHist ? "history" : hasHash ? "hash" : "memory";
  } else if (mode === "navigation" && !hasNav) {
    mode = hasHist ? "history" : hasHash ? "hash" : "memory";
  } else if (mode === "history" && !hasHist) {
    mode = hasHash ? "hash" : "memory";
  } else if (mode === "hash" && !hasHash) {
    mode = "memory";
  }

  let dead = false;
  let memPath = "/";
  let lastHashPath = null;

  const readLocFull = () => (loc ? (loc.pathname || "/") + (loc.search || "") + (loc.hash || "") : memPath);

  const readHashPath = () => {
    if (!loc) return memPath;
    const h = loc.hash || "";
    const raw = h.startsWith("#") ? h.slice(1) : h;
    return stripBase(raw || "/", base);
  };

  const currentPath = () => {
    if (mode === "memory") return memPath;
    if (mode === "hash") return readHashPath();
    return stripBase(readLocFull(), base);
  };

  let navListener = null;
  let popListener = null;
  let hashListener = null;

  if (mode === "navigation") {
    navListener = (e) => {
      if (dead || !e.canIntercept || e.downloadRequest || e.formData) return;
      let u;
      try {
        u = new URL(e.destination.url);
      } catch {
        return;
      }
      if (loc && u.origin !== loc.origin) return;
      const full = u.pathname + u.search + u.hash;
      if (base && !(full === base || full.startsWith(base + "/") || full.startsWith(base + "?") || full.startsWith(base + "#"))) {
        return;
      }
      const rel = stripBase(full, base);
      const src = e.info?._tautSrc || (e.navigationType === "traverse" ? "pop" : "navigation");
      e.intercept({
        handler() {
          if (!dead) onNav(rel, { mode: "navigation", source: src });
        },
      });
    };
    nav.addEventListener("navigate", navListener);
  } else if (mode === "history" && win) {
    popListener = () => {
      if (!dead) onNav(currentPath(), { mode: "history", source: "pop" });
    };
    win.addEventListener("popstate", popListener);
  } else if (mode === "hash" && win) {
    lastHashPath = readHashPath();
    hashListener = () => {
      if (dead) return;
      const p = readHashPath();
      if (p === lastHashPath) return;
      lastHashPath = p;
      onNav(p, { mode: "hash", source: "hash" });
    };
    win.addEventListener("hashchange", hashListener);
  }

  const push = (path) => {
    if (dead) return;
    const rel = normRel(path);
    const full = joinBase(rel, base);
    if (mode === "navigation") {
      try {
        nav.navigate(full, { history: "push", info: { _tautSrc: "push" } });
      } catch {
        hist?.pushState(null, "", full);
        onNav(rel, { mode: "navigation", source: "push" });
      }
    } else if (mode === "history") {
      hist.pushState(null, "", full);
      onNav(rel, { mode: "history", source: "push" });
    } else if (mode === "hash") {
      lastHashPath = rel;
      loc.hash = "#" + full;
      onNav(rel, { mode: "hash", source: "push" });
    } else {
      memPath = rel;
      onNav(rel, { mode: "memory", source: "push" });
    }
  };

  const replace = (path) => {
    if (dead) return;
    const rel = normRel(path);
    const full = joinBase(rel, base);
    if (mode === "navigation") {
      try {
        nav.navigate(full, { history: "replace", info: { _tautSrc: "replace" } });
      } catch {
        hist?.replaceState(null, "", full);
        onNav(rel, { mode: "navigation", source: "replace" });
      }
    } else if (mode === "history") {
      hist.replaceState(null, "", full);
      onNav(rel, { mode: "history", source: "replace" });
    } else if (mode === "hash") {
      lastHashPath = rel;
      if (hist && typeof hist.replaceState === "function") {
        hist.replaceState(null, "", (loc.pathname || "/") + (loc.search || "") + "#" + full);
      } else {
        loc.replace("#" + full);
      }
      onNav(rel, { mode: "hash", source: "replace" });
    } else {
      memPath = rel;
      onNav(rel, { mode: "memory", source: "replace" });
    }
  };

  const destroy = () => {
    if (dead) return;
    dead = true;
    if (navListener && nav) nav.removeEventListener("navigate", navListener);
    if (popListener && win) win.removeEventListener("popstate", popListener);
    if (hashListener && win) win.removeEventListener("hashchange", hashListener);
  };

  return { mode, currentPath, push, replace, destroy };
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
