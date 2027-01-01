/** `taut-ui-kit` widgets and the `taut-local` tab lock in Chromium, and the `taut-edge` position adapters. */
import { cpSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { buildCacheTagHeaders, buildEarlyHintsHeader, buildSpeculationRulesPayload, d1SessionAdapter, litefsTxidAdapter,
  postgresLsnAdapter } from "../../packages/taut-edge/runtime/edge_adapter.mjs";
import { CdpBrowser, startTestServer } from "./helpers/browser_cdp.ts";
import { assert, check, mkTmp, parseBin, REPO_ROOT, run, writeFiles } from "./helpers/harness.ts";

const same = (name: string, got: unknown, want: unknown): void =>
  check(isDeepStrictEqual(got, want), `${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);

const packages = join(REPO_ROOT, "packages");
const dir = mkTmp();
writeFiles(dir, {
  "taut.toml": `[package]
name = "widgets"
version = "0.1.0"

[dependencies]
taut-ui-kit = { path = "${packages}/taut-ui-kit", version = "0.2.0" }
`,
  "src/App.tt": `module App
realm client

import Core.Int
import UiKit.Dialog
import UiKit.Menu
import UiKit.Popover
import UiKit.Tabs
import UiKit.Toast

pub struct State {
  dialog: UiKit.Dialog.DialogState,
  tabs: UiKit.Tabs.TabState,
  menu: UiKit.Menu.MenuState,
  toasts: UiKit.Toast.ToastQueue,
}

pub type Msg =
  | Dialog(UiKit.Dialog.DialogMsg)
  | SelectTab(Int)
  | TabKey(Text)
  | ToggleMenu
  | MenuKey(Text)
  | PushToast
  | ClearToasts

fn init() -> (State, Array(Never)) = {
  let state = State {
    dialog: UiKit.Dialog.initial(),
    tabs: UiKit.Tabs.init(count: 3),
    menu: UiKit.Menu.init(item_count: 3),
    toasts: UiKit.Toast.init(max_visible: 3),
  }
  (state, [])
}

fn on_ui(s: State, msg: Msg) -> (State, Array(Never)) = match msg {
  Msg.Dialog(m) => (State { ..s, dialog: UiKit.Dialog.transition(s.dialog, m) }, []),
  Msg.SelectTab(index) => (State { ..s, tabs: UiKit.Tabs.select_tab(s.tabs, index: index) }, []),
  Msg.TabKey(key) => (State { ..s, tabs: UiKit.Tabs.on_key(s.tabs, key: key) }, []),
  Msg.ToggleMenu => (State { ..s, menu: UiKit.Menu.open_menu(s.menu) }, []),
  Msg.MenuKey(key) => (State { ..s, menu: UiKit.Menu.on_key(s.menu, key: key) }, []),
  Msg.PushToast => {
    let id = Int.to_text(s.toasts.next_id)
    (State { ..s, toasts: UiKit.Toast.push(s.toasts, key: id, message: id, tone: UiKit.Toast.ToastTone.Info) }, [])
  },
  Msg.ClearToasts => (State { ..s, toasts: UiKit.Toast.clear(s.toasts) }, []),
}

fn on_server(s: State, _m: Never) -> (State, Array(Never)) = (s, [])
fn on_defect(_e: Text) -> Never = unreachable

machine Widgets {
  state: State,
  ui_msg: Msg,
  server_msg: Never,
  cmd: Never,
  init: init,
  on_ui: on_ui,
  on_server: on_server,
}

view widgets(s: State) -> View(Msg) content { Flow, Sectioning, Heading, Phrasing, Interactive } = {
  main() {
    UiKit.Dialog.modal_shell(
      dialog_id: "dialog",
      trigger_label: "Open",
      title_text: "Title",
      body_text: "Body",
      close_label: "Close",
      state: s.dialog,
      on_open_msg: Msg.Dialog(UiKit.Dialog.DialogMsg.OpenFrom("dialog-trigger")),
      on_close_msg: Msg.Dialog(UiKit.Dialog.DialogMsg.Dismissed),
    )
    UiKit.Popover.anchored_popover(popover_id: "help", trigger_label: "Help", content_text: "Text")
    UiKit.Tabs.tab_list(
      tablist_id: "tabs",
      aria_label: "Sections",
      state: s.tabs,
      items: [
        UiKit.Tabs.TabItem { index: 0, label: "A", on_select: Msg.SelectTab(0) },
        UiKit.Tabs.TabItem { index: 1, label: "B", on_select: Msg.SelectTab(1) },
        UiKit.Tabs.TabItem { index: 2, label: "C", on_select: Msg.SelectTab(2) },
      ],
      on_keydown_msg: fn(k: Text) => Msg.TabKey(k),
    )
    UiKit.Menu.menu_view(
      menu_id: "menu",
      trigger_label: "Menu",
      state: s.menu,
      items: [
        UiKit.Menu.MenuItem { index: 0, label: "A", on_pick: Msg.ToggleMenu },
        UiKit.Menu.MenuItem { index: 1, label: "B", on_pick: Msg.ToggleMenu },
      ],
      on_toggle_msg: Msg.ToggleMenu,
      on_keydown_msg: fn(k: Text) => Msg.MenuKey(k),
    )
    p(id: "picked") {
      match s.menu.last_selected {
        UiKit.Menu.MenuSelection.NoSelection => { text("none") },
        UiKit.Menu.MenuSelection.Selected(index) => { text(Int.to_text(index)) },
      }
    }
    button(kind: Button, id: "push", on_click: Msg.PushToast) { "Push" }
    UiKit.Toast.toast_region(region_id: "toasts", queue: s.toasts, clear_label: "Clear", on_clear_msg: Msg.ClearToasts)
  }
}

pub export app Main {
  machine: Widgets,
  view: widgets,
  on_defect: on_defect,
}
`,
  "host/index.html": `<!doctype html><meta charset="utf-8"><div id="root"></div>
<script type="module">
import { mountSpa } from "/dist/app.mjs";
import { createTabSyncAdapter } from "/host/local_sync.mjs";
mountSpa(document.getElementById("root"));
Object.assign(window, { createTabSyncAdapter, byId: (id) => document.getElementById(id), events: [] });
byId("help").addEventListener("toggle", (e) => events.push(e.newState));
window.key = (id, key) => byId(id).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
window.tabs = () => [...byId("tabs").children].map((t) => t.ariaSelected === "true" && t.tabIndex === 0 ? "on" : t.tabIndex).join();
window.toasts = () => [...byId("toasts").querySelectorAll(".taut-toast-message")].map((t) => t.textContent).join();
window.ready = true;
</script>`,
});
cpSync(join(packages, "taut-local/runtime/local_sync.mjs"), join(dir, "host/local_sync.mjs"));
const built = run(parseBin(), ["build", "--spa", "--no-verified", "--out", join(dir, "dist"), dir]);
assert(built.status === 0, `build --spa: ${built.stdout}${built.stderr}`);

const server = await startTestServer({ "/dist": join(dir, "dist"), "/host": join(dir, "host") });
const browser = await CdpBrowser.launch();
/** Waits until `expression` has the expected value; a state change reaches the page a frame later. */
async function shows(name: string, expression: string, want: unknown): Promise<void> {
  const got = await browser.evaluate<unknown>(`(async () => {
    const read = () => { try { return ${expression}; } catch (e) { return String(e); } };
    for (let i = 0; i < 100 && read() !== ${JSON.stringify(want)}; i++) await new Promise((r) => setTimeout(r, 20));
    return read();
  })()`);
  same(name, got, want);
}
async function press(key: string, windowsVirtualKeyCode: number): Promise<void> {
  const text = key === "Enter" ? "\r" : "";
  await browser.dispatchKeyEvent({ type: "keyDown", key, code: key, windowsVirtualKeyCode, text });
  await browser.dispatchKeyEvent({ type: "keyUp", key, code: key, windowsVirtualKeyCode });
}
/** The browser derives `expanded` from the native invoker; the package sets no aria-expanded. */
async function popover(name: string, open: boolean, events: string): Promise<void> {
  await shows(name, `[byId("help").matches(":popover-open"), document.activeElement.id, ...events].join()`, `${open},help-trigger,${events}`);
  const { root } = await browser.send("DOM.getDocument");
  const { nodeId } = await browser.send("DOM.querySelector", { nodeId: root.nodeId, selector: "#help-trigger" });
  const { nodes } = await browser.send("Accessibility.getPartialAXTree", { nodeId, fetchRelatives: false });
  same(`${name}, accessibility`, nodes[0].properties.find((p: { name: string }) => p.name === "expanded")?.value.value, open);
}

try {
  await browser.navigate(`${server.url}/host/index.html`);
  await shows("mounted", "window.ready", true);

  await browser.evaluate(`byId("help-trigger").focus()`);
  await press("Enter", 13);
  await popover("popover opens with the keyboard", true, "open");
  await press("Escape", 27);
  await popover("popover closes with Escape", false, "open,closed");
  await browser.evaluate(`byId("help-trigger").click(); byId("help-trigger").click()`);
  await popover("two toggles in one task notify once", false, "open,closed,closed");

  const steps: Array<[name: string, action: string, expression: string, want: unknown]> = [
    ["dialog closes on outside click", "", `byId("dialog").getAttribute("closedby")`, "any"],
    ["dialog opens", `byId("dialog-trigger").click()`, `byId("dialog").open`, true],
    ["dialog closes", `byId("dialog-close").click()`, `byId("dialog").open`, false],
    ["first tab is the tab stop", "", "tabs()", "on,-1,-1"],
    ["click selects a tab", `byId("tabs").children[2].click()`, "tabs()", "-1,-1,on"],
    ["ArrowRight wraps to the first tab", `key("tabs", "ArrowRight")`, "tabs()", "on,-1,-1"],
    ["ArrowLeft wraps to the last tab", `key("tabs", "ArrowLeft")`, "tabs()", "-1,-1,on"],
    ["menu opens", `byId("menu-trigger").click()`, `byId("menu").querySelector("[aria-selected=true]").textContent`, "A"],
    ["ArrowDown moves the highlight", `key("menu-trigger", "ArrowDown")`, `byId("menu").querySelector("[aria-selected=true]").textContent`, "B"],
    ["Enter picks and closes", `key("menu-trigger", "Enter")`, `byId("picked").textContent + byId("menu")`, "1null"],
    ["toasts are announced", "", `byId("toasts").getAttribute("aria-live")`, "polite"],
    ["the queue drops the oldest toast", `for (let i = 0; i < 5; i++) byId("push").click()`, "toasts()", "3,4,5"],
    ["toasts clear", `byId("toasts-clear").click()`, "toasts()", ""],
  ];
  for (const [name, action, expression, want] of steps) {
    await browser.evaluate(action);
    await shows(name, expression, want);
  }

  same("one tab leads, and gives up the lock on pagehide", await browser.evaluate(`(async () => {
    const received = [], released = [];
    const name = { channelName: "channel", lockName: "lock" };
    const a = createTabSyncAdapter({ ...name, tabId: "a", onLockReleased: ({ reason, persisted }) => released.push({ reason, persisted }) });
    const delivered = new Promise((done) => {
      const onMessage = (m) => { if (m.type === "sync") { received.push(m.payload); done(); } };
      window.b = createTabSyncAdapter({ ...name, tabId: "b", onMessage });
    });
    const first = [await a.requestLeaderLock(), await b.requestLeaderLock()];
    a.broadcast("sync", { watermark: 42 });
    await delivered;
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    const { role, bfcacheSafe } = a.getState();
    let next = await b.requestLeaderLock();
    for (let i = 0; i < 50 && next !== "leader"; i++) next = await b.requestLeaderLock();
    const alone = createTabSyncAdapter({ ...name, tabId: "c", locksApi: null });
    const withoutLocks = await alone.requestLeaderLock();
    await Promise.all([a, b, alone].map((tab) => tab.destroy()));
    return { first, received, released, role, bfcacheSafe, next, withoutLocks };
  })()`), {
    first: ["leader", "follower"], received: [{ watermark: 42 }], released: [{ reason: "pagehide", persisted: true }],
    role: "follower", bfcacheSafe: true, next: "leader", withoutLocks: "solo-fallback",
  });
  same("no page errors", browser.getErrors(), []);
} finally {
  await browser.close();
  await server.close();
}

same("Early Hints header", buildEarlyHintsHeader([
  { href: "/app.mjs", rel: "modulepreload", as: "script", crossorigin: true }, { href: "/style.css", rel: "preload", as: "style" },
]), "</app.mjs>; rel=modulepreload; as=script; crossorigin, </style.css>; rel=preload; as=style");
same("cache tag headers", buildCacheTagHeaders(["product-42", " ", "books"]),
  { "Surrogate-Key": "product-42 books", "Cache-Tag": "product-42,books", count: 2 });

const safe = { has_write: false, has_non_idempotent: false, opt_in: true, prerendering: false };
for (const unsafe of [{ has_write: true }, { has_non_idempotent: true }, { opt_in: false }, { prerendering: true }]) {
  same(`no speculation with ${JSON.stringify(unsafe)}`, buildSpeculationRulesPayload({ ...safe, ...unsafe }, ["/a"]), null);
}
same("speculation rules", buildSpeculationRulesPayload(safe, ["/a"]), '{"prefetch":[{"source":"list","urls":["/a"],"eagerness":"conservative"}]}');

const pg = postgresLsnAdapter({ clusterId: "orders", timeline: 3 });
const lsn = pg.parseLsn("1/016B3748");
same("Postgres LSN", [lsn, pg.formatLsn(lsn), pg.buildWaitForLsnStatement(lsn, 250).sql], [
  { source_id: "pg:orders", restart_epoch: 3, seq: 0x1016B3748 }, "1/016B3748", "WAIT FOR LSN '1/016B3748' WITH (timeout '250ms')"]);
const d1 = d1SessionAdapter({ databaseId: "shop", epoch: 1 });
const bookmark = d1.parseBookmark("d1:shop:1:50");
same("D1 bookmark", d1.sessionHeaders(bookmark), { "x-d1-bookmark": "d1:shop:1:50" });
const litefs = litefsTxidAdapter({ clusterId: "eu", generation: 7 });
const txid = litefs.parseTxid("00000000000000ff");
same("LiteFS cookie", litefs.consistencyCookie(txid), "txid=00000000000000ff; Path=/; SameSite=Lax");

/** Reads a replica that reports `positions` in turn, 30 ms apart. */
async function read<P>(adapter: { loadAfter: typeof pg.loadAfter }, required: P, positions: P[]): Promise<string> {
  let clock = 0;
  const result = await adapter.loadAfter(required, {
    deadlineMs: 100, pollIntervalMs: 30, now: () => clock, sleep: async (ms: number) => { clock += ms; },
    readCurrent: async () => ({ observed: positions.length > 1 ? positions.shift() : positions[0], value: "row" }),
  });
  return `${result.tag} at ${clock}`;
}
same("a later timeline is never fresh", await read(pg, lsn, [pg.parseLsn("9/09999999", 4)]), "Unavailable at 0");
same("a lagging replica times out", await read(d1, bookmark, [d1.parseBookmark("d1:shop:1:49")]), "TimedOut at 100");
same("a replica catches up", await read(litefs, txid, [litefs.parseTxid("fe"), litefs.parseTxid("100")]), "Fresh at 30");
