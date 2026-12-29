/**
 * Taut DevTools Trace & Interaction Inspector (`packages/taut-devtools/trace_inspector.mjs`)
 *
 * Self-contained, 0 B React, pure DOM / Direct Block-DOM inspector UI with strict XSS safety:
 *   - All dynamic text mounted via `textContent` / escaped HTML helpers
 *   - Embedded JSON payloads escaped via single-pass `escapeScriptJson` (`<`, `>`, `&`, U+2028, U+2029)
 *   - Zero external npm dependencies; runs in browsers, Node v26+, and Bun 1.4.5+
 *
 * Features:
 *   1. Interactive Machine State Timeline: step-back / step-forward / jump across recorded
 *      `{ rev, msg, dirtyMask, state, cmds }` snapshots using direct slot patching.
 *   2. `(state, msg)` Interaction Table traces:
 *      `control -> UiMsg -> Machine -> Cmd -> HTTP Route -> [L3 Proved]/[Assumed]`
 *      + Reachable Filmstrip states & permitted controls/commands.
 *   3. Per-Module Gzipped Byte Breakdown from `tautc query <Target> --cost --json`.
 */

const SCRIPT_ESC = {
  "<": "\\u003c",
  ">": "\\u003e",
  "&": "\\u0026",
  "\u2028": "\\u2028",
  "\u2029": "\\u2029",
};

export function escapeHtmlText(val) {
  if (val == null) return "";
  const s = typeof val === "string" ? val : String(val);
  let i = 0;
  const len = s.length;
  for (; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c === 38 || c === 60 || c === 62) break;
  }
  if (i === len) return s;
  let out = s.slice(0, i);
  let last = i;
  for (; i < len; i++) {
    const c = s.charCodeAt(i);
    let rep;
    if (c === 38) rep = "&amp;";
    else if (c === 60) rep = "&lt;";
    else if (c === 62) rep = "&gt;";
    else continue;
    if (last !== i) out += s.slice(last, i);
    out += rep;
    last = i + 1;
  }
  return last < len ? out + s.slice(last) : out;
}

export function escapeHtmlAttr(val) {
  if (val == null) return "";
  const s = typeof val === "string" ? val : String(val);
  let i = 0;
  const len = s.length;
  for (; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c === 38 || c === 60 || c === 62 || c === 34 || c === 39) break;
  }
  if (i === len) return s;
  let out = s.slice(0, i);
  let last = i;
  for (; i < len; i++) {
    const c = s.charCodeAt(i);
    let rep;
    if (c === 38) rep = "&amp;";
    else if (c === 60) rep = "&lt;";
    else if (c === 62) rep = "&gt;";
    else if (c === 34) rep = "&quot;";
    else if (c === 39) rep = "&#39;";
    else continue;
    if (last !== i) out += s.slice(last, i);
    out += rep;
    last = i + 1;
  }
  return last < len ? out + s.slice(last) : out;
}

export function escapeScriptJson(value) {
  const json = JSON.stringify(value ?? null, (_, v) => (typeof v === "bigint" ? v.toString() : v));
  return String(json ?? "null").replace(/[<>&\u2028\u2029]/g, (ch) => SCRIPT_ESC[ch]);
}

function formatJsonPretty(value) {
  try {
    return JSON.stringify(
      value,
      (_, v) => (typeof v === "bigint" ? `${v.toString()}n` : v),
      2,
    );
  } catch {
    return String(value);
  }
}

function formatBytes(n) {
  const num = Number(n) || 0;
  if (num < 1024) return `${num} B`;
  return `${(num / 1024).toFixed(2)} KiB (${num} B)`;
}

function formatMask(mask) {
  const m = Number(mask) >>> 0;
  return `0x${m.toString(16)} (0b${m.toString(2)})`;
}

function normalizeSnapshot(snap, fallbackIdx) {
  if (!snap || typeof snap !== "object") {
    return {
      rev: fallbackIdx,
      msg: "<init>",
      dirtyMask: 0,
      state: null,
      cmds: [],
    };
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
  const controlPart = `${controlLabel} [${it.element || "node"}${it.event ? " " + it.event : ""}]`;
  const msgPart = it.ui_msg || "(none)";
  const handlerPart = it.handler_l3_target
    ? `${it.handler} -> ${it.handler_l3_target}`
    : it.handler || "(machine)";
  const cmdList = Array.isArray(it.cmds) ? it.cmds : [];
  const cmdParts = [];
  const routeParts = [];
  const tierParts = [];

  for (const c of cmdList) {
    cmdParts.push(c.expr || c.cmd || "Cmd");
    const remotes = Array.isArray(c.remotes) ? c.remotes : [];
    for (const rm of remotes) {
      routeParts.push(
        `${rm.method || "POST"} ${rm.path || "/"} (auth: ${rm.auth || "public"}, idempotent: ${rm.idempotent ?? "false"})`,
      );
      const callees = Array.isArray(rm.callees) ? rm.callees : [];
      for (const cal of callees) {
        const tier = cal.trust_tier === "L3 Proved" ? "[L3 Proved]" : `[${cal.trust_tier || "Assumed"}]`;
        tierParts.push(`${cal.qualified} ${tier}`);
      }
    }
    const assumedCalls = Array.isArray(c.assumed_calls) ? c.assumed_calls : [];
    for (const ac of assumedCalls) {
      tierParts.push(`${typeof ac === "string" ? ac : ac?.qualified || "foreign"} [Assumed]`);
    }
  }

  if (tierParts.length === 0) {
    if (it.may_touch_anything) {
      tierParts.push("[Assumed: opaque helper]");
    } else if (it.handler_l3_target) {
      tierParts.push(`${it.handler_l3_target} [L3 Proved]`);
    }
  }

  return {
    controlPart,
    msgPart,
    handlerPart,
    nextState: it.next_state || "unchanged",
    cmdPart: cmdParts.length > 0 ? cmdParts.join(", ") : "[]",
    routePart: routeParts.length > 0 ? routeParts.join("; ") : "(local)",
    tierPart: tierParts.length > 0 ? tierParts.join(", ") : "[L1 Checked]",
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

function el(doc, tag, attrs, text) {
  const node = doc.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (v === true) node.setAttribute(k, "");
      else node.setAttribute(k, String(v));
    }
  }
  if (text !== undefined && text !== null) {
    node.textContent = String(text);
  }
  return node;
}

/**
 * Mounts the zero-React, Direct Block-DOM Taut DevTools Trace Inspector into `rootEl`.
 * All user/compiler data is rendered via `textContent` (zero raw `innerHTML` injection).
 */
export function createTraceInspector({
  rootEl,
  interactions = null,
  filmstrip = null,
  cost = null,
  snapshots = [],
  onSelect = null,
} = {}) {
  if (!rootEl || typeof rootEl.ownerDocument !== "object" || !rootEl.ownerDocument) {
    throw new Error("createTraceInspector requires a valid DOM element as rootEl");
  }
  const doc = rootEl.ownerDocument;
  const state = {
    interactions,
    filmstrip,
    cost,
    snapshots: Array.isArray(snapshots)
      ? snapshots.map((s, idx) => normalizeSnapshot(s, idx))
      : [],
    currentIndex: Array.isArray(snapshots) && snapshots.length > 0 ? snapshots.length - 1 : -1,
    destroyed: false,
  };

  // Inject self-contained stylesheet once per document
  if (doc.head && !doc.getElementById("taut-devtools-style")) {
    const styleEl = el(doc, "style", { id: "taut-devtools-style" }, INSPECTOR_CSS);
    doc.head.appendChild(styleEl);
  }

  rootEl.textContent = "";
  const container = el(doc, "div", { class: "taut-dt", "data-taut-inspector": "true", "data-react-bytes": "0" });
  rootEl.appendChild(container);

  // ---- Header ----
  const header = el(doc, "div", { class: "taut-dt-header" });
  header.appendChild(el(doc, "h1", { class: "taut-dt-title" }, "Taut DevTools Trace Inspector"));
  const badges = el(doc, "div", { class: "taut-dt-badges" });
  const badgeReact = el(doc, "span", { class: "taut-dt-badge taut-dt-badge-ok", "data-taut-slot": "badge-react" }, "0 B React");
  const badgeSnaps = el(doc, "span", { class: "taut-dt-badge", "data-taut-slot": "badge-snaps" }, "0 snapshots");
  const badgeInteractions = el(doc, "span", { class: "taut-dt-badge", "data-taut-slot": "badge-interactions" }, "0 interactions");
  const badgeCost = el(doc, "span", { class: "taut-dt-badge", "data-taut-slot": "badge-cost" }, "cost: n/a");
  badges.appendChild(badgeReact);
  badges.appendChild(badgeSnaps);
  badges.appendChild(badgeInteractions);
  badges.appendChild(badgeCost);
  header.appendChild(badges);
  container.appendChild(header);

  // ---- Panel 1: Interactive Machine State Timeline (Direct Block-DOM slots) ----
  const timelinePanel = el(doc, "section", { class: "taut-dt-panel", "data-taut-panel": "timeline" });
  timelinePanel.appendChild(el(doc, "h2", null, "1. Machine State Timeline"));

  const controls = el(doc, "div", { class: "taut-dt-controls" });
  const btnFirst = el(doc, "button", { type: "button", class: "taut-dt-btn", "data-taut-action": "step-first" }, "<< First");
  const btnBack = el(doc, "button", { type: "button", class: "taut-dt-btn", "data-taut-action": "step-back" }, "< Step Back");
  const btnForward = el(doc, "button", { type: "button", class: "taut-dt-btn", "data-taut-action": "step-forward" }, "Step Forward >");
  const btnLast = el(doc, "button", { type: "button", class: "taut-dt-btn", "data-taut-action": "step-last" }, "Latest >>");
  const posSlot = el(doc, "span", { class: "taut-dt-badge", "data-taut-slot": "snap-pos" }, "Step 0 / 0");
  controls.appendChild(btnFirst);
  controls.appendChild(btnBack);
  controls.appendChild(btnForward);
  controls.appendChild(btnLast);
  controls.appendChild(posSlot);
  timelinePanel.appendChild(controls);

  const stepsRow = el(doc, "div", { class: "taut-dt-steps", "data-taut-slot": "timeline-steps" });
  timelinePanel.appendChild(stepsRow);

  const snapGrid = el(doc, "div", { class: "taut-dt-grid" });
  const makeSlotCard = (labelText, slotName) => {
    const card = el(doc, "div", { class: "taut-dt-card" });
    card.appendChild(el(doc, "div", { class: "taut-dt-label" }, labelText));
    const pre = el(doc, "pre", { class: "taut-dt-pre", "data-taut-slot": slotName }, "-");
    card.appendChild(pre);
    snapGrid.appendChild(card);
    return pre;
  };
  const revSlot = makeSlotCard("Revision (rev)", "snap-rev");
  const msgSlot = makeSlotCard("Message (msg)", "snap-msg");
  const maskSlot = makeSlotCard("Dirty Mask (dirtyMask)", "snap-dirty-mask");
  const cmdsSlot = makeSlotCard("Commands (cmds)", "snap-cmds");
  const stateCard = el(doc, "div", { class: "taut-dt-card", style: "grid-column: 1 / -1;" });
  stateCard.appendChild(el(doc, "div", { class: "taut-dt-label" }, "State Snapshot (state)"));
  const stateSlot = el(doc, "pre", { class: "taut-dt-pre", "data-taut-slot": "snap-state" }, "No snapshots recorded");
  stateCard.appendChild(stateSlot);
  snapGrid.appendChild(stateCard);
  timelinePanel.appendChild(snapGrid);
  container.appendChild(timelinePanel);

  // ---- Panel 2: (state, msg) Interaction Table Traces ----
  const interactionsPanel = el(doc, "section", { class: "taut-dt-panel", "data-taut-panel": "interactions" });
  interactionsPanel.appendChild(el(doc, "h2", null, "2. (state, msg) Interaction Table Traces"));
  const interactionsBody = el(doc, "div", { "data-taut-slot": "interactions-body" });
  interactionsPanel.appendChild(interactionsBody);
  container.appendChild(interactionsPanel);

  // ---- Panel 3: Reachable Filmstrip States ----
  const filmstripPanel = el(doc, "section", { class: "taut-dt-panel", "data-taut-panel": "filmstrip" });
  filmstripPanel.appendChild(el(doc, "h2", null, "3. Reachable Inhabitation Filmstrip"));
  const filmstripBody = el(doc, "div", { "data-taut-slot": "filmstrip-body" });
  filmstripPanel.appendChild(filmstripBody);
  container.appendChild(filmstripPanel);

  // ---- Panel 4: Per-Module Gzipped Byte Breakdown ----
  const costPanel = el(doc, "section", { class: "taut-dt-panel", "data-taut-panel": "cost" });
  costPanel.appendChild(el(doc, "h2", null, "4. Per-Module Gzipped Byte Breakdown"));
  const costBody = el(doc, "div", { "data-taut-slot": "cost-body" });
  costPanel.appendChild(costBody);
  container.appendChild(costPanel);

  // ---- Direct slot patching for timeline ----
  let stepButtons = [];

  function patchTimeline() {
    const total = state.snapshots.length;
    badgeSnaps.textContent = `${total} snapshot${total === 1 ? "" : "s"}`;
    if (total === 0) {
      state.currentIndex = -1;
      posSlot.textContent = "Step 0 / 0";
      btnFirst.disabled = true;
      btnBack.disabled = true;
      btnForward.disabled = true;
      btnLast.disabled = true;
      revSlot.textContent = "-";
      msgSlot.textContent = "-";
      maskSlot.textContent = "-";
      cmdsSlot.textContent = "[]";
      stateSlot.textContent = "No snapshots recorded";
      stepsRow.textContent = "";
      stepButtons = [];
      return;
    }

    if (state.currentIndex < 0) state.currentIndex = 0;
    if (state.currentIndex >= total) state.currentIndex = total - 1;
    const idx = state.currentIndex;
    const snap = state.snapshots[idx];

    posSlot.textContent = `Step ${idx + 1} / ${total}`;
    btnFirst.disabled = idx <= 0;
    btnBack.disabled = idx <= 0;
    btnForward.disabled = idx >= total - 1;
    btnLast.disabled = idx >= total - 1;

    revSlot.textContent = String(snap.rev);
    msgSlot.textContent = typeof snap.msg === "string" ? snap.msg : formatJsonPretty(snap.msg);
    maskSlot.textContent = formatMask(snap.dirtyMask);
    cmdsSlot.textContent = formatJsonPretty(snap.cmds);
    stateSlot.textContent = formatJsonPretty(snap.state);

    // Sync step buttons incrementally
    while (stepButtons.length < total) {
      const i = stepButtons.length;
      const s = state.snapshots[i];
      const msgLabel = typeof s.msg === "string" ? s.msg : (s.msg?.tag || s.msg?.type || `rev ${s.rev}`);
      const b = el(
        doc,
        "button",
        {
          type: "button",
          class: "taut-dt-btn",
          "data-taut-timeline-index": String(i),
        },
        `#${s.rev} ${msgLabel}`,
      );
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

    const table = el(doc, "table", { class: "taut-dt-table" });
    const thead = el(doc, "thead");
    const htr = el(doc, "tr");
    for (const h of ["Control", "UiMsg", "Machine -> Next", "Cmd", "HTTP Route", "Trust Tier", "Regions Updated"]) {
      htr.appendChild(el(doc, "th", null, h));
    }
    thead.appendChild(htr);
    table.appendChild(thead);

    const tbody = el(doc, "tbody");
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      const row = formatInteractionChain(it);
      const tr = el(doc, "tr", { "data-taut-interaction-index": String(i) });
      tr.appendChild(el(doc, "td", null, row.controlPart));
      tr.appendChild(el(doc, "td", null, row.msgPart));
      tr.appendChild(el(doc, "td", null, `${row.handlerPart} -> ${row.nextState} (${formatMask(row.writeMask)})`));
      tr.appendChild(el(doc, "td", null, row.cmdPart));
      tr.appendChild(el(doc, "td", null, row.routePart));
      const tierTd = el(doc, "td");
      const tierCls = row.tierPart.includes("[Assumed")
        ? "taut-dt-badge taut-dt-badge-warn"
        : row.tierPart.includes("[L3 Proved]")
          ? "taut-dt-badge taut-dt-badge-ok"
          : "taut-dt-badge";
      tierTd.appendChild(el(doc, "span", { class: tierCls }, row.tierPart));
      tr.appendChild(tierTd);
      tr.appendChild(el(doc, "td", null, row.regionsPart));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    interactionsBody.appendChild(table);
  }

  function renderFilmstrip() {
    filmstripBody.textContent = "";
    const machines = Array.isArray(state.filmstrip?.machines) ? state.filmstrip.machines : [];
    if (machines.length === 0) {
      filmstripBody.appendChild(el(doc, "div", { class: "taut-dt-label" }, "No filmstrip data loaded."));
      return;
    }

    for (const mach of machines) {
      filmstripBody.appendChild(
        el(doc, "div", { class: "taut-dt-label", style: "margin-top:6px;" }, `${mach.qualified || mach.machine || "Machine"} (init: ${mach.init_variant || "-"})`),
      );
      const grid = el(doc, "div", { class: "taut-dt-grid" });
      const states = Array.isArray(mach.states) ? mach.states : [];
      for (const st of states) {
        const card = el(doc, "div", { class: "taut-dt-card", "data-taut-filmstrip-variant": st.variant || "" });
        card.appendChild(
          el(doc, "div", { class: "taut-dt-label" }, `${st.variant || "State"} [${st.reachability || "reachable"}]`),
        );
        const permitted = Array.isArray(st.permitted_ui_msgs)
          ? st.permitted_ui_msgs.map((m) => `${m.msg} -> ${m.next_state}${m.cmds?.length ? " [" + m.cmds.join(", ") + "]" : ""}`).join("\n")
          : "(none)";
        const disabled = Array.isArray(st.disabled_controls) && st.disabled_controls.length > 0
          ? `\nDisabled: ${st.disabled_controls.join("; ")}`
          : "";
        card.appendChild(
          el(doc, "pre", { class: "taut-dt-pre" }, `Permitted: ${permitted || "(none)"}${disabled}`),
        );
        grid.appendChild(card);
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

    const summaryLine = el(
      doc,
      "div",
      { class: "taut-dt-controls", "data-taut-slot": "cost-summary" },
    );
    summaryLine.appendChild(el(doc, "span", { class: "taut-dt-badge" }, `Target: ${c.resolved_target || c.target || "-"}`));
    summaryLine.appendChild(el(doc, "span", { class: "taut-dt-badge" }, `Total gz: ${formatBytes(sum.total_gzip_bytes)}`));
    summaryLine.appendChild(el(doc, "span", { class: "taut-dt-badge" }, `Total raw: ${formatBytes(sum.total_raw_bytes)}`));
    summaryLine.appendChild(el(doc, "span", { class: "taut-dt-badge taut-dt-badge-ok" }, `React: ${reactBytes} B`));
    costBody.appendChild(summaryLine);

    const mods = Array.isArray(c.modules) ? [...c.modules].sort((a, b) => (b.gzip_bytes || 0) - (a.gzip_bytes || 0)) : [];
    const maxModGz = mods.reduce((acc, m) => Math.max(acc, Number(m.gzip_bytes) || 0), 1);

    if (mods.length > 0) {
      const table = el(doc, "table", { class: "taut-dt-table", "data-taut-cost-table": "modules" });
      const thead = el(doc, "thead");
      const htr = el(doc, "tr");
      for (const h of ["Module", "Realm", "Level", "Gzipped", "Raw", "Share", "Why Included"]) {
        htr.appendChild(el(doc, "th", null, h));
      }
      thead.appendChild(htr);
      table.appendChild(thead);

      const tbody = el(doc, "tbody");
      for (const m of mods) {
        const tr = el(doc, "tr", { "data-taut-cost-module": m.module || "" });
        tr.appendChild(el(doc, "td", null, m.module || ""));
        tr.appendChild(el(doc, "td", null, m.realm || ""));
        tr.appendChild(el(doc, "td", null, m.level || ""));
        tr.appendChild(el(doc, "td", null, formatBytes(m.gzip_bytes)));
        tr.appendChild(el(doc, "td", null, formatBytes(m.raw_bytes)));
        const barTd = el(doc, "td");
        const barWrap = el(doc, "div", { class: "taut-dt-bar-wrap" });
        const pct = Math.max(2, Math.round(((Number(m.gzip_bytes) || 0) / maxModGz) * 100));
        barWrap.appendChild(el(doc, "div", { class: "taut-dt-bar", style: `width:${pct}%` }));
        barTd.appendChild(barWrap);
        tr.appendChild(barTd);
        tr.appendChild(el(doc, "td", null, m.why_included || ""));
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      costBody.appendChild(table);
    }

    const rts = Array.isArray(c.runtimes) ? c.runtimes.filter((r) => r.included) : [];
    if (rts.length > 0) {
      costBody.appendChild(el(doc, "div", { class: "taut-dt-label", style: "margin-top:12px;" }, "Included Runtime Chunks"));
      const rtTable = el(doc, "table", { class: "taut-dt-table", "data-taut-cost-table": "runtimes" });
      const tbody = el(doc, "tbody");
      for (const r of rts) {
        const tr = el(doc, "tr");
        tr.appendChild(el(doc, "td", null, r.name || ""));
        tr.appendChild(el(doc, "td", null, formatBytes(r.gzip_bytes)));
        tr.appendChild(el(doc, "td", null, r.why_included || ""));
        tbody.appendChild(tr);
      }
      rtTable.appendChild(tbody);
      costBody.appendChild(rtTable);
    }

    const regions = Array.isArray(c.regions) ? c.regions : [];
    if (regions.length > 0) {
      costBody.appendChild(el(doc, "div", { class: "taut-dt-label", style: "margin-top:12px;" }, "SSR / DOM Region Classifications"));
      const regTable = el(doc, "table", { class: "taut-dt-table", "data-taut-cost-table": "regions" });
      const tbody = el(doc, "tbody");
      for (const reg of regions) {
        const tr = el(doc, "tr");
        tr.appendChild(el(doc, "td", null, reg.qualified || reg.view || ""));
        tr.appendChild(el(doc, "td", null, reg.classification || ""));
        tr.appendChild(el(doc, "td", null, reg.msg_type || ""));
        tr.appendChild(el(doc, "td", null, reg.reason || reg.skipped_optimization || ""));
        tbody.appendChild(tr);
      }
      regTable.appendChild(tbody);
      costBody.appendChild(regTable);
    }
  }

  function jumpTo(index) {
    if (state.destroyed || state.snapshots.length === 0) return -1;
    const clamped = Math.max(0, Math.min(state.snapshots.length - 1, Math.trunc(index)));
    state.currentIndex = clamped;
    patchTimeline();
    if (typeof onSelect === "function") {
      onSelect(state.snapshots[clamped], clamped);
    }
    return clamped;
  }

  function stepBack() {
    return jumpTo(state.currentIndex - 1);
  }

  function stepForward() {
    return jumpTo(state.currentIndex + 1);
  }

  function recordSnapshot(snap) {
    if (state.destroyed) return -1;
    const norm = normalizeSnapshot(snap, state.snapshots.length);
    state.snapshots.push(norm);
    state.currentIndex = state.snapshots.length - 1;
    patchTimeline();
    return state.currentIndex;
  }

  // Root event delegation on container
  const onClick = (ev) => {
    const target = ev.target;
    if (!target || typeof target.closest !== "function") return;
    const actionBtn = target.closest("[data-taut-action]");
    if (actionBtn) {
      const act = actionBtn.getAttribute("data-taut-action");
      if (act === "step-first") jumpTo(0);
      else if (act === "step-back") stepBack();
      else if (act === "step-forward") stepForward();
      else if (act === "step-last") jumpTo(state.snapshots.length - 1);
      return;
    }
    const stepBtn = target.closest("[data-taut-timeline-index]");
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
    recordSnapshot,
    stepBack,
    stepForward,
    jumpTo,
    getIndex() {
      return state.currentIndex;
    },
    getCurrentSnapshot() {
      return state.currentIndex >= 0 ? state.snapshots[state.currentIndex] : null;
    },
    getSnapshots() {
      return state.snapshots.slice();
    },
    updateData(next = {}) {
      if (state.destroyed) return;
      if ("interactions" in next) {
        state.interactions = next.interactions;
        renderInteractions();
      }
      if ("filmstrip" in next) {
        state.filmstrip = next.filmstrip;
        renderFilmstrip();
      }
      if ("cost" in next) {
        state.cost = next.cost;
        renderCost();
      }
    },
    destroy() {
      if (state.destroyed) return;
      state.destroyed = true;
      container.removeEventListener("click", onClick);
      rootEl.textContent = "";
    },
  };
}

/**
 * Renders a complete, self-contained, XSS-safe, 0 B React HTML document for the
 * Taut DevTools Trace Inspector. Escapes all HTML text/attributes and embeds
 * JSON payloads using single-pass `escapeScriptJson`.
 */
export function renderInspectorHtml({
  title = "Taut DevTools Trace Inspector",
  interactions = null,
  filmstrip = null,
  cost = null,
  snapshots = [],
  scriptUrl = null,
} = {}) {
  const normSnaps = Array.isArray(snapshots)
    ? snapshots.map((s, idx) => normalizeSnapshot(s, idx))
    : [];
  const interList = Array.isArray(interactions?.interactions) ? interactions.interactions : [];
  const mods = Array.isArray(cost?.modules)
    ? [...cost.modules].sort((a, b) => (b.gzip_bytes || 0) - (a.gzip_bytes || 0))
    : [];
  const reactBytes = typeof cost?.summary?.react_bytes === "number" ? cost.summary.react_bytes : 0;

  const interactionRowsHtml = interList
    .map((it, i) => {
      const r = formatInteractionChain(it);
      return `<tr data-taut-interaction-index="${i}"><td>${escapeHtmlText(r.controlPart)}</td><td>${escapeHtmlText(r.msgPart)}</td><td>${escapeHtmlText(`${r.handlerPart} -> ${r.nextState}`)}</td><td>${escapeHtmlText(r.cmdPart)}</td><td>${escapeHtmlText(r.routePart)}</td><td>${escapeHtmlText(r.tierPart)}</td><td>${escapeHtmlText(r.regionsPart)}</td></tr>`;
    })
    .join("");

  const costRowsHtml = mods
    .map(
      (m) =>
        `<tr data-taut-cost-module="${escapeHtmlAttr(m.module || "")}"><td>${escapeHtmlText(m.module || "")}</td><td>${escapeHtmlText(m.realm || "")}</td><td>${escapeHtmlText(m.level || "")}</td><td>${escapeHtmlText(formatBytes(m.gzip_bytes))}</td><td>${escapeHtmlText(formatBytes(m.raw_bytes))}</td><td>${escapeHtmlText(m.why_included || "")}</td></tr>`,
    )
    .join("");

  const activeSnap = normSnaps.length > 0 ? normSnaps[normSnaps.length - 1] : null;
  const payload = { interactions, filmstrip, cost, snapshots: normSnaps };

  const bootScript = scriptUrl
    ? `<script type="module">
import { createTraceInspector } from ${escapeScriptJson(String(scriptUrl))};
const dataEl = document.getElementById("taut-devtools-data");
const data = dataEl ? JSON.parse(dataEl.textContent || "{}") : {};
const rootEl = document.getElementById("taut-devtools-root");
window.__tautInspector = createTraceInspector({
  rootEl,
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
      <table class="taut-dt-table"><thead><tr><th>Module</th><th>Realm</th><th>Level</th><th>Gzipped</th><th>Raw</th><th>Why Included</th></tr></thead><tbody>${costRowsHtml}</tbody></table>
    </section>
  </div>
</div>
<script type="application/json" id="taut-devtools-data">${escapeScriptJson(payload)}</script>
${bootScript}
</body>
</html>`;
}
