// Test-only pure VNode -> DOM reference oracle (~60 LOC, 0 B shipped to users).
const SVG_NS = "http://www.w3.org/2000/svg";
const BOOL_ATTRS = /^(disabled|checked|required|readonly|hidden|selected|multiple|autofocus|open)$/;
const normAttr = (k) => (/^(aria|data)_/.test(k) ? k.replace(/_/g, "-") : k === "className" ? "class" : k === "htmlFor" ? "for" : k);
const normEvent = (k) => {
  const s = String(k).replace(/^on(?=[A-Z_])/, "").replace(/_/g, "").toLowerCase();
  return s === "press" ? "click" : s;
};

export function createDomFromVNode(vnode, dispatch, inSvg = false) {
  const doc = document;
  if (vnode == null || vnode === false) return doc.createDocumentFragment();
  if (typeof vnode !== "object") return doc.createTextNode(String(vnode));
  if (vnode._k === "E") return doc.createDocumentFragment();
  if (vnode._k === "T") return doc.createTextNode(String(vnode.value ?? ""));
  if (vnode._k === "F") {
    const frag = doc.createDocumentFragment();
    for (const c of vnode.children || []) frag.appendChild(createDomFromVNode(c, dispatch, inSvg));
    return frag;
  }
  if (vnode._k === "H") {
    const svg = inSvg || vnode.tag === "svg";
    const el = svg ? doc.createElementNS(SVG_NS, vnode.tag) : doc.createElement(vnode.tag);
    for (const [rawKey, val] of Object.entries(vnode.props || {})) {
      if (val == null || val === false) continue;
      if (/^on([A-Z_]|$)/.test(rawKey)) {
        const ev = normEvent(rawKey);
        el.addEventListener(ev, (e) => {
          if (ev[0] === "k" && (e.isComposing || e.keyCode === 229)) return;
          if (typeof val === "function") {
            const msg = val(e);
            if (msg !== undefined && dispatch) dispatch(msg);
          } else if (dispatch) {
            dispatch(val);
          }
        });
        continue;
      }
      const k = normAttr(rawKey);
      if (k === "styleVars" && typeof val === "object") {
        for (const [sk, sv] of Object.entries(val)) if (sv != null) el.style.setProperty(/^--/.test(sk) ? sk : "--" + sk.replace(/_/g, "-"), String(sv));
      } else if (k === "class") {
        const cls = (val._c ? val.value : Array.isArray(val) ? val.filter(Boolean).join(" ") : String(val)).trim().replace(/\s+/g, " ");
        if (cls) el.setAttribute("class", cls);
      } else if (k === "value" && "value" in el) {
        el.value = String(val);
      } else if (k === "defaultValue" && "defaultValue" in el) {
        el.defaultValue = String(val);
        el.value = String(val);
      } else if (BOOL_ATTRS.test(k)) {
        if (val) { el.setAttribute(k, ""); const p = k === "readonly" ? "readOnly" : k; if (typeof el[p] === "boolean") el[p] = true; }
      } else {
        el.setAttribute(k, val._u ? val.value : val === true ? "" : String(val));
      }
    }
    for (const c of vnode.children || []) el.appendChild(createDomFromVNode(c, dispatch, svg));
    return el;
  }
  return doc.createDocumentFragment();
}

export function renderVNodeToDom(vnode, rootEl, dispatch) {
  rootEl.textContent = "";
  rootEl.appendChild(createDomFromVNode(vnode, dispatch, false));
}

export function serializeDomTree(node) {
  if (node.nodeType === 3) return { t: "#text", v: node.data };
  if (node.nodeType === 8) return null;
  if (node.nodeType === 1) {
    const attrs = {};
    for (const a of [...node.attributes].sort((x, y) => x.name.localeCompare(y.name))) attrs[a.name] = a.value;
    const out = { t: node.tagName.toLowerCase(), ns: node.namespaceURI, attrs, children: [] };
    if (node.tagName === "INPUT" || node.tagName === "TEXTAREA") out.value = node.value;
    if (node.tagName === "INPUT" && (node.type === "checkbox" || node.type === "radio")) out.checked = node.checked;
    for (const c of node.childNodes) {
      const s = serializeDomTree(c);
      if (s && !(s.t === "#text" && s.v === "")) out.children.push(s);
    }
    return out;
  }
  return { t: "#frag", children: [...node.childNodes].map(serializeDomTree).filter(Boolean) };
}
