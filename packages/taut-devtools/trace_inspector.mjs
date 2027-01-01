// Taut DevTools Trace & Interaction Inspector (`packages/taut-devtools/trace_inspector.mjs`)
// Zero-React, pure DOM / Direct Block-DOM inspector UI with strict XSS safety.

const SCRIPT_ESC = { "<": "\\u003c", ">": "\\u003e", "&": "\\u0026", "\u2028": "\\u2028", "\u2029": "\\u2029" };

function escapeHtml(val, quotes) {
  if (val == null) return "";
  const s = typeof val === "string" ? val : String(val);
  let i = 0;
  for (; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 38 || c === 60 || c === 62 || (quotes && (c === 34 || c === 39))) break;
  }
  if (i === s.length) return s;
  let out = s.slice(0, i);
  let last = i;
  for (; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const rep =
      c === 38 ? "&amp;" : c === 60 ? "&lt;" : c === 62 ? "&gt;" :
      quotes && c === 34 ? "&quot;" : quotes && c === 39 ? "&#39;" : null;
    if (!rep) continue;
    if (last !== i) out += s.slice(last, i);
    out += rep;
    last = i + 1;
  }
  return last < s.length ? out + s.slice(last) : out;
}

export const escapeHtmlText = (val) => escapeHtml(val, false);
export const escapeHtmlAttr = (val) => escapeHtml(val, true);
export const escapeScriptJson = (value) =>
  String(JSON.stringify(value ?? null, (_, v) => (typeof v === "bigint" ? v.toString() : v)) ?? "null")
    .replace(/[<>&\u2028\u2029]/g, (ch) => SCRIPT_ESC[ch]);

function formatJsonPretty(value) {
  try { return JSON.stringify(value, (_, v) => (typeof v === "bigint" ? `${v}n` : v), 2); }
  catch { return String(value); }
}

const formatBytes = (n) => {
  const num = Number(n) || 0;
  return num < 1024 ? `${num} B` : `${(num / 1024).toFixed(2)} KiB (${num} B)`;
};

const formatMask = (mask) => {
  const m = Number(mask) >>> 0;
  return `0x${m.toString(16)} (0b${m.toString(2)})`;
};

function normalizeSnapshot(snap, fallbackIdx) {
  if (!snap || typeof snap !== "object") {
    return { rev: fallbackIdx, msg: "<init>", dirtyMask: 0, state: null, cmds: [] };
  }
  return {
    rev: typeof snap.rev === "number" ? snap.rev : fallbackIdx,
    msg: snap.msg === undefined ? "<init>" : snap.msg,
    dirtyMask: typeof snap.dirtyMask === "number" ? snap.dirtyMask : 0,
    state: snap.state === undefined ? null : snap.state,
    cmds: Array.isArray(snap.cmds) ? snap.cmds : [],
  };
}

function formatInteractionChain(it) {
  const controlLabel = it.label ? `"${it.label}"` : `<${it.element || "el"}>`;
  const cmdParts = [];
  const routeParts = [];
  const tierParts = [];

  for (const c of Array.isArray(it.cmds) ? it.cmds : []) {
    cmdParts.push(c.expr || c.cmd || "Cmd");
    for (const rm of Array.isArray(c.remotes) ? c.remotes : []) {
      routeParts.push(`${rm.method || "POST"} ${rm.path || "/"} (auth: ${rm.auth || "public"}, idempotent: ${rm.idempotent ?? "false"})`);
      for (const cal of Array.isArray(rm.callees) ? rm.callees : []) {
        tierParts.push(`${cal.qualified} [${cal.trust_tier}]`);
      }
    }
    for (const ac of Array.isArray(c.assumed_calls) ? c.assumed_calls : []) {
      tierParts.push(`${typeof ac === "string" ? ac : ac?.qualified || "foreign"} [Assumed]`);
    }
  }
  if (tierParts.length === 0) {
    if (it.may_touch_anything) tierParts.push("[Assumed: opaque helper]");
    else if (it.handler_target) tierParts.push(`${it.handler_target} [Unchecked]`);
  }

  return {
    controlPart: `${controlLabel} [${it.element || "node"}${it.event ? " " + it.event : ""}]`,
    msgPart: it.ui_msg || "(none)",
    handlerPart: it.handler_target ? `${it.handler} -> ${it.handler_target}` : it.handler || "(machine)",
    nextState: it.next_state || "unchanged",
    cmdPart: cmdParts.join(", ") || "[]",
    routePart: routeParts.join("; ") || "(local)",
    tierPart: tierParts.join(", ") || "[Unchecked]",
    regionsPart: it.may_touch_anything
      ? `may touch anything (${(it.opaque_helpers || []).join(", ") || "opaque"})`
      : Array.isArray(it.screen_regions_updated) && it.screen_regions_updated.length > 0
      ? it.screen_regions_updated.join(", ")
      : "(none)",
    writeMask: typeof it.write_mask === "number" ? it.write_mask : 0,
  };
}

export const INSPECTOR_CSS = `
.taut-dt { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; background: #0f172a; color: #e2e8f0; border: 1px solid #334155; border-radius: 8px; padding: 16px; line-height: 1.45; font-size: 13px; }
.taut-dt * { box-sizing: border-box; }
.taut-dt-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; border-bottom: 1px solid #334155; padding-bottom: 12px; margin-bottom: 16px; }
.taut-dt-title { margin: 0; font-size: 16px; color: #f8fafc; }
.taut-dt-badges { display: flex; flex-wrap: wrap; gap: 8px; }
.taut-dt-badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; background: #1e293b; border: 1px solid #475569; color: #93c5fd; }
.taut-dt-badge-ok { background: #052e16; border-color: #16a34a; color: #86efac; }
.taut-dt-badge-warn { background: #451a03; border-color: #d97706; color: #fcd34d; }
.taut-dt-panel { background: #1e293b; border: 1px solid #334155; border-radius: 6px; padding: 12px; margin-bottom: 16px; }
.taut-dt-panel h2 { margin: 0 0 10px 0; font-size: 14px; color: #f1f5f9; }
.taut-dt-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 12px; }
.taut-dt-btn { background: #334155; color: #f8fafc; border: 1px solid #475569; border-radius: 4px; padding: 5px 10px; cursor: pointer; font-family: inherit; font-size: 12px; }
.taut-dt-btn:hover:not(:disabled) { background: #475569; }
.taut-dt-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.taut-dt-btn-active { background: #2563eb; border-color: #60a5fa; }
.taut-dt-steps { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
.taut-dt-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
.taut-dt-card { background: #0f172a; border: 1px solid #334155; border-radius: 4px; padding: 8px; }
.taut-dt-label { font-size: 11px; color: #94a3b8; text-transform: uppercase; margin-bottom: 4px; }
.taut-dt-pre { margin: 0; white-space: pre-wrap; word-break: break-word; font-size: 12px; color: #e2e8f0; }
.taut-dt-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.taut-dt-table th, .taut-dt-table td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #334155; vertical-align: top; }
.taut-dt-table th { color: #94a3b8; font-weight: 600; background: #0f172a; }
.taut-dt-bar-wrap { width: 120px; height: 8px; background: #0f172a; border-radius: 4px; overflow: hidden; border: 1px solid #334155; }
.taut-dt-bar { height: 100%; background: #38bdf8; }
`;

function el(doc, tag, attrs, text, children) {
  const node = doc.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? "" : String(v));
    }
  }
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (children) for (const ch of children) if (ch) node.appendChild(ch);
  return node;
}

function buildTable(doc, headers, rows, tableAttrs) {
  const table = el(doc, "table", { class: "taut-dt-table", ...tableAttrs });
  if (headers) {
    const htr = el(doc, "tr", null, null, headers.map((h) => el(doc, "th", null, h)));
    table.appendChild(el(doc, "thead", null, null, [htr]));
  }
  const tbody = el(doc, "tbody");
  for (const { attrs, cells } of rows) {
    tbody.appendChild(el(doc, "tr", attrs, null, cells.map((c) => (typeof c === "string" ? el(doc, "td", null, c) : el(doc, "td", null, null, [c])))));
  }
  table.appendChild(tbody);
  return table;
}

export function createTraceInspector({ rootEl, interactions = null, filmstrip = null, cost = null, snapshots = [], onSelect = null } = {}) {
  if (!rootEl || typeof rootEl.ownerDocument !== "object" || !rootEl.ownerDocument) {
    throw new Error("createTraceInspector requires a valid DOM element as rootEl");
  }
  const doc = rootEl.ownerDocument;
  const state = {
    interactions,
    filmstrip,
    cost,
    snapshots: Array.isArray(snapshots) ? snapshots.map((s, idx) => normalizeSnapshot(s, idx)) : [],
    currentIndex: Array.isArray(snapshots) && snapshots.length > 0 ? snapshots.length - 1 : -1,
    destroyed: false,
  };

  if (doc.head && !doc.getElementById("taut-devtools-style")) {
    doc.head.appendChild(el(doc, "style", { id: "taut-devtools-style" }, INSPECTOR_CSS));
  }

  rootEl.textContent = "";
  const badgeReact = el(doc, "span", { class: "taut-dt-badge taut-dt-badge-ok", "data-taut-slot": "badge-react" }, "0 B React");
  const badgeSnaps = el(doc, "span", { class: "taut-dt-badge", "data-taut-slot": "badge-snaps" }, "0 snapshots");
  const badgeInteractions = el(doc, "span", { class: "taut-dt-badge", "data-taut-slot": "badge-interactions" }, "0 interactions");
  const badgeCost = el(doc, "span", { class: "taut-dt-badge", "data-taut-slot": "badge-cost" }, "cost: n/a");

  const mkBtn = (act, label) => el(doc, "button", { type: "button", class: "taut-dt-btn", "data-taut-action": act }, label);
  const [btnFirst, btnBack, btnForward, btnLast] = [
    mkBtn("step-first", "<< First"),
    mkBtn("step-back", "< Step Back"),
    mkBtn("step-forward", "Step Forward >"),
    mkBtn("step-last", "Latest >>"),
  ];
  const posSlot = el(doc, "span", { class: "taut-dt-badge", "data-taut-slot": "snap-pos" }, "Step 0 / 0");
  const stepsRow = el(doc, "div", { class: "taut-dt-steps", "data-taut-slot": "timeline-steps" });

  const makeSlot = (label, slot, init = "-", extraAttrs = null) => {
    const pre = el(doc, "pre", { class: "taut-dt-pre", "data-taut-slot": slot }, init);
    const card = el(doc, "div", { class: "taut-dt-card", ...extraAttrs }, null, [el(doc, "div", { class: "taut-dt-label" }, label), pre]);
    return [card, pre];
  };
  const [revCard, revSlot] = makeSlot("Revision (rev)", "snap-rev");
  const [msgCard, msgSlot] = makeSlot("Message (msg)", "snap-msg");
  const [maskCard, maskSlot] = makeSlot("Dirty Mask (dirtyMask)", "snap-dirty-mask");
  const [cmdsCard, cmdsSlot] = makeSlot("Commands (cmds)", "snap-cmds");
  const [stateCard, stateSlot] = makeSlot("State Snapshot (state)", "snap-state", "No snapshots recorded", { style: "grid-column: 1 / -1;" });

  const makePanel = (id, title, bodyChildren) =>
    el(doc, "section", { class: "taut-dt-panel", "data-taut-panel": id }, null, [el(doc, "h2", null, title), ...bodyChildren]);

  const interactionsBody = el(doc, "div", { "data-taut-slot": "interactions-body" });
  const filmstripBody = el(doc, "div", { "data-taut-slot": "filmstrip-body" });
  const costBody = el(doc, "div", { "data-taut-slot": "cost-body" });

  const container = el(doc, "div", { class: "taut-dt", "data-taut-inspector": "true", "data-react-bytes": "0" }, null, [
    el(doc, "div", { class: "taut-dt-header" }, null, [
      el(doc, "h1", { class: "taut-dt-title" }, "Taut DevTools Trace Inspector"),
      el(doc, "div", { class: "taut-dt-badges" }, null, [badgeReact, badgeSnaps, badgeInteractions, badgeCost]),
    ]),
    makePanel("timeline", "1. Machine State Timeline", [
      el(doc, "div", { class: "taut-dt-controls" }, null, [btnFirst, btnBack, btnForward, btnLast, posSlot]),
      stepsRow,
      el(doc, "div", { class: "taut-dt-grid" }, null, [revCard, msgCard, maskCard, cmdsCard, stateCard]),
    ]),
    makePanel("interactions", "2. (state, msg) Interaction Table Traces", [interactionsBody]),
    makePanel("filmstrip", "3. Reachable Inhabitation Filmstrip", [filmstripBody]),
    makePanel("cost", "4. Per-Module Gzipped Byte Breakdown", [costBody]),
  ]);
  rootEl.appendChild(container);

  let stepButtons = [];

  function patchTimeline() {
    const total = state.snapshots.length;
    badgeSnaps.textContent = `${total} snapshot${total === 1 ? "" : "s"}`;
    if (total === 0) {
      state.currentIndex = -1;
      posSlot.textContent = "Step 0 / 0";
      btnFirst.disabled = btnBack.disabled = btnForward.disabled = btnLast.disabled = true;
      revSlot.textContent = msgSlot.textContent = maskSlot.textContent = "-";
      cmdsSlot.textContent = "[]";
      stateSlot.textContent = "No snapshots recorded";
      stepsRow.textContent = "";
      stepButtons = [];
      return;
    }
    const idx = (state.currentIndex = Math.max(0, Math.min(total - 1, state.currentIndex)));
    const snap = state.snapshots[idx];
    posSlot.textContent = `Step ${idx + 1} / ${total}`;
    btnFirst.disabled = btnBack.disabled = idx <= 0;
    btnForward.disabled = btnLast.disabled = idx >= total - 1;
    revSlot.textContent = String(snap.rev);
    msgSlot.textContent = typeof snap.msg === "string" ? snap.msg : formatJsonPretty(snap.msg);
    maskSlot.textContent = formatMask(snap.dirtyMask);
    cmdsSlot.textContent = formatJsonPretty(snap.cmds);
    stateSlot.textContent = formatJsonPretty(snap.state);

    while (stepButtons.length < total) {
      const i = stepButtons.length;
      const s = state.snapshots[i];
      const msgLabel = typeof s.msg === "string" ? s.msg : (s.msg?.tag || s.msg?.type || `rev ${s.rev}`);
      const b = el(doc, "button", { type: "button", class: "taut-dt-btn", "data-taut-timeline-index": String(i) }, `#${s.rev} ${msgLabel}`);
      stepsRow.appendChild(b);
      stepButtons.push(b);
    }
    for (let i = 0; i < stepButtons.length; i++) {
      stepButtons[i].className = i === idx ? "taut-dt-btn taut-dt-btn-active" : "taut-dt-btn";
      stepButtons[i].setAttribute("aria-pressed", i === idx ? "true" : "false");
    }
  }

  function renderInteractions() {
    interactionsBody.textContent = "";
    const list = Array.isArray(state.interactions?.interactions) ? state.interactions.interactions : [];
    badgeInteractions.textContent = `${list.length} interaction${list.length === 1 ? "" : "s"}`;
    if (list.length === 0) {
      interactionsBody.appendChild(el(doc, "div", { class: "taut-dt-label" }, "No interaction table loaded."));
      return;
    }
    interactionsBody.appendChild(buildTable(
      doc,
      ["Control", "UiMsg", "Machine -> Next", "Cmd", "HTTP Route", "Trust Tier", "Regions Updated"],
      list.map((it, i) => {
        const r = formatInteractionChain(it);
        const cls = r.tierPart.includes("[Assumed") ? "taut-dt-badge taut-dt-badge-warn" : "taut-dt-badge";
        return {
          attrs: { "data-taut-interaction-index": String(i) },
          cells: [r.controlPart, r.msgPart, `${r.handlerPart} -> ${r.nextState} (${formatMask(r.writeMask)})`, r.cmdPart, r.routePart, el(doc, "span", { class: cls }, r.tierPart), r.regionsPart],
        };
      }),
    ));
  }

  function renderFilmstrip() {
    filmstripBody.textContent = "";
    const machines = Array.isArray(state.filmstrip?.machines) ? state.filmstrip.machines : [];
    if (machines.length === 0) {
      filmstripBody.appendChild(el(doc, "div", { class: "taut-dt-label" }, "No filmstrip data loaded."));
      return;
    }
    for (const mach of machines) {
      filmstripBody.appendChild(el(doc, "div", { class: "taut-dt-label", style: "margin-top:6px;" }, `${mach.qualified || mach.machine || "Machine"} (init: ${mach.init_variant || "-"})`));
      const grid = el(doc, "div", { class: "taut-dt-grid" });
      for (const st of Array.isArray(mach.states) ? mach.states : []) {
        const permitted = Array.isArray(st.permitted_ui_msgs)
          ? st.permitted_ui_msgs.map((m) => `${m.msg} -> ${m.next_state}${m.cmds?.length ? " [" + m.cmds.join(", ") + "]" : ""}`).join("\n")
          : "(none)";
        const disabled = Array.isArray(st.disabled_controls) && st.disabled_controls.length > 0 ? `\nDisabled: ${st.disabled_controls.join("; ")}` : "";
        grid.appendChild(el(doc, "div", { class: "taut-dt-card", "data-taut-filmstrip-variant": st.variant || "" }, null, [
          el(doc, "div", { class: "taut-dt-label" }, `${st.variant || "State"} [${st.reachability || "reachable"}]`),
          el(doc, "pre", { class: "taut-dt-pre" }, `Permitted: ${permitted || "(none)"}${disabled}`),
        ]));
      }
      filmstripBody.appendChild(grid);
    }
  }

  function renderCost() {
    costBody.textContent = "";
    const c = state.cost;
    if (!c || typeof c !== "object") {
      badgeCost.textContent = "cost: n/a";
      costBody.appendChild(el(doc, "div", { class: "taut-dt-label" }, "No cost report loaded."));
      return;
    }
    const sum = c.summary || {};
    const reactBytes = typeof sum.react_bytes === "number" ? sum.react_bytes : 0;
    badgeReact.textContent = `${reactBytes} B React`;
    badgeCost.textContent = `gz: ${formatBytes(sum.total_gzip_bytes)}`;

    costBody.appendChild(el(doc, "div", { class: "taut-dt-controls", "data-taut-slot": "cost-summary" }, null, [
      el(doc, "span", { class: "taut-dt-badge" }, `Target: ${c.resolved_target || c.target || "-"}`),
      el(doc, "span", { class: "taut-dt-badge" }, `Total gz: ${formatBytes(sum.total_gzip_bytes)}`),
      el(doc, "span", { class: "taut-dt-badge" }, `Total raw: ${formatBytes(sum.total_raw_bytes)}`),
      el(doc, "span", { class: "taut-dt-badge taut-dt-badge-ok" }, `React: ${reactBytes} B`),
    ]));

    const mods = Array.isArray(c.modules) ? [...c.modules].sort((a, b) => (b.gzip_bytes || 0) - (a.gzip_bytes || 0)) : [];
    const maxModGz = mods.reduce((acc, m) => Math.max(acc, Number(m.gzip_bytes) || 0), 1);
    if (mods.length > 0) {
      costBody.appendChild(buildTable(
        doc,
        ["Module", "Realm", "Gzipped", "Raw", "Share", "Why Included"],
        mods.map((m) => {
          const pct = Math.max(2, Math.round(((Number(m.gzip_bytes) || 0) / maxModGz) * 100));
          const bar = el(doc, "div", { class: "taut-dt-bar-wrap" }, null, [el(doc, "div", { class: "taut-dt-bar", style: `width:${pct}%` })]);
          return {
            attrs: { "data-taut-cost-module": m.module || "" },
            cells: [m.module || "", m.realm || "", formatBytes(m.gzip_bytes), formatBytes(m.raw_bytes), bar, m.why_included || ""],
          };
        }),
        { "data-taut-cost-table": "modules" },
      ));
    }

    const rts = Array.isArray(c.runtimes) ? c.runtimes.filter((r) => r.included) : [];
    if (rts.length > 0) {
      costBody.appendChild(el(doc, "div", { class: "taut-dt-label", style: "margin-top:12px;" }, "Included Runtime Chunks"));
      costBody.appendChild(buildTable(doc, null, rts.map((r) => ({ cells: [r.name || "", formatBytes(r.gzip_bytes), r.why_included || ""] })), { "data-taut-cost-table": "runtimes" }));
    }

    const regions = Array.isArray(c.regions) ? c.regions : [];
    if (regions.length > 0) {
      costBody.appendChild(el(doc, "div", { class: "taut-dt-label", style: "margin-top:12px;" }, "SSR / DOM Region Classifications"));
      costBody.appendChild(buildTable(doc, null, regions.map((reg) => ({
        cells: [reg.qualified || reg.view || "", reg.classification || "", reg.msg_type || "", reg.reason || reg.skipped_optimization || ""],
      })), { "data-taut-cost-table": "regions" }));
    }
  }

  function jumpTo(index) {
    if (state.destroyed || state.snapshots.length === 0) return -1;
    const clamped = Math.max(0, Math.min(state.snapshots.length - 1, Math.trunc(index)));
    state.currentIndex = clamped;
    patchTimeline();
    onSelect?.(state.snapshots[clamped], clamped);
    return clamped;
  }

  const onClick = (ev) => {
    const actionBtn = ev.target?.closest?.("[data-taut-action]");
    if (actionBtn) {
      const act = actionBtn.getAttribute("data-taut-action");
      if (act === "step-first") jumpTo(0);
      else if (act === "step-back") jumpTo(state.currentIndex - 1);
      else if (act === "step-forward") jumpTo(state.currentIndex + 1);
      else if (act === "step-last") jumpTo(state.snapshots.length - 1);
      return;
    }
    const stepBtn = ev.target?.closest?.("[data-taut-timeline-index]");
    if (stepBtn) {
      const idx = Number.parseInt(stepBtn.getAttribute("data-taut-timeline-index") || "0", 10);
      if (Number.isFinite(idx)) jumpTo(idx);
    }
  };
  container.addEventListener("click", onClick);

  patchTimeline();
  renderInteractions();
  renderFilmstrip();
  renderCost();

  return {
    recordSnapshot(snap) {
      if (state.destroyed) return -1;
      state.snapshots.push(normalizeSnapshot(snap, state.snapshots.length));
      state.currentIndex = state.snapshots.length - 1;
      patchTimeline();
      return state.currentIndex;
    },
    stepBack: () => jumpTo(state.currentIndex - 1),
    stepForward: () => jumpTo(state.currentIndex + 1),
    jumpTo,
    getIndex: () => state.currentIndex,
    getCurrentSnapshot: () => (state.currentIndex >= 0 ? state.snapshots[state.currentIndex] : null),
    getSnapshots: () => state.snapshots.slice(),
    updateData(next = {}) {
      if (state.destroyed) return;
      if ("interactions" in next) { state.interactions = next.interactions; renderInteractions(); }
      if ("filmstrip" in next) { state.filmstrip = next.filmstrip; renderFilmstrip(); }
      if ("cost" in next) { state.cost = next.cost; renderCost(); }
    },
    destroy() {
      if (state.destroyed) return;
      state.destroyed = true;
      container.removeEventListener("click", onClick);
      rootEl.textContent = "";
    },
  };
}

export function renderInspectorHtml({ title = "Taut DevTools Trace Inspector", interactions = null, filmstrip = null, cost = null, snapshots = [], scriptUrl = null } = {}) {
  const normSnaps = Array.isArray(snapshots) ? snapshots.map((s, idx) => normalizeSnapshot(s, idx)) : [];
  const interList = Array.isArray(interactions?.interactions) ? interactions.interactions : [];
  const mods = Array.isArray(cost?.modules) ? [...cost.modules].sort((a, b) => (b.gzip_bytes || 0) - (a.gzip_bytes || 0)) : [];
  const reactBytes = typeof cost?.summary?.react_bytes === "number" ? cost.summary.react_bytes : 0;

  const interactionRowsHtml = interList.map((it, i) => {
    const r = formatInteractionChain(it);
    return `<tr data-taut-interaction-index="${i}">${[r.controlPart, r.msgPart, `${r.handlerPart} -> ${r.nextState}`, r.cmdPart, r.routePart, r.tierPart, r.regionsPart].map((c) => `<td>${escapeHtmlText(c)}</td>`).join("")}</tr>`;
  }).join("");

  const costRowsHtml = mods.map((m) =>
    `<tr data-taut-cost-module="${escapeHtmlAttr(m.module || "")}">${[m.module || "", m.realm || "", formatBytes(m.gzip_bytes), formatBytes(m.raw_bytes), m.why_included || ""].map((c) => `<td>${escapeHtmlText(c)}</td>`).join("")}</tr>`,
  ).join("");

  const activeSnap = normSnaps.length > 0 ? normSnaps[normSnaps.length - 1] : null;
  const bootScript = scriptUrl
    ? `<script type="module">
import { createTraceInspector } from ${escapeScriptJson(String(scriptUrl))};
const dataEl = document.getElementById("taut-devtools-data");
const data = dataEl ? JSON.parse(dataEl.textContent || "{}") : {};
window.__tautInspector = createTraceInspector({
  rootEl: document.getElementById("taut-devtools-root"),
  interactions: data.interactions ?? null,
  filmstrip: data.filmstrip ?? null,
  cost: data.cost ?? null,
  snapshots: Array.isArray(data.snapshots) ? data.snapshots : [],
});
</script>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtmlText(title)}</title>
<style id="taut-devtools-style">${INSPECTOR_CSS}</style>
</head>
<body>
<div id="taut-devtools-root">
  <div class="taut-dt" data-taut-inspector="true" data-react-bytes="${reactBytes}">
    <div class="taut-dt-header">
      <h1 class="taut-dt-title">${escapeHtmlText(title)}</h1>
      <div class="taut-dt-badges">
        <span class="taut-dt-badge taut-dt-badge-ok">${escapeHtmlText(`${reactBytes} B React`)}</span>
        <span class="taut-dt-badge">${escapeHtmlText(`${normSnaps.length} snapshots`)}</span>
        <span class="taut-dt-badge">${escapeHtmlText(`${interList.length} interactions`)}</span>
        <span class="taut-dt-badge">${escapeHtmlText(`gz: ${formatBytes(cost?.summary?.total_gzip_bytes)}`)}</span>
      </div>
    </div>
    <section class="taut-dt-panel" data-taut-panel="timeline">
      <h2>1. Machine State Timeline</h2>
      <pre class="taut-dt-pre">${escapeHtmlText(activeSnap ? formatJsonPretty(activeSnap) : "No snapshots recorded")}</pre>
    </section>
    <section class="taut-dt-panel" data-taut-panel="interactions">
      <h2>2. (state, msg) Interaction Table Traces</h2>
      <table class="taut-dt-table"><thead><tr><th>Control</th><th>UiMsg</th><th>Machine -&gt; Next</th><th>Cmd</th><th>HTTP Route</th><th>Trust Tier</th><th>Regions Updated</th></tr></thead><tbody>${interactionRowsHtml}</tbody></table>
    </section>
    <section class="taut-dt-panel" data-taut-panel="cost">
      <h2>4. Per-Module Gzipped Byte Breakdown</h2>
      <table class="taut-dt-table"><thead><tr><th>Module</th><th>Realm</th><th>Gzipped</th><th>Raw</th><th>Why Included</th></tr></thead><tbody>${costRowsHtml}</tbody></table>
    </section>
  </div>
</div>
<script type="application/json" id="taut-devtools-data">${escapeScriptJson({ interactions, filmstrip, cost, snapshots: normSnaps })}</script>
${bootScript}
</body>
</html>`;
}
