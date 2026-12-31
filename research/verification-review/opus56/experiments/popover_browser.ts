// E4b. Does the Z3-proved popover state match what the browser shows?
// Usage: bun popover_browser.ts <spa dist dir>
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CdpBrowser, startTestServer } from "../../../../compiler/tests/helpers/browser_cdp.ts";

const dist = process.argv[2];
const host = mkdtempSync(join(tmpdir(), "popover_host_"));
writeFileSync(join(host, "index.html"), `<!doctype html><meta charset="utf-8"><div id="root"></div><button id="outside" style="position:fixed;right:0;bottom:0">outside</button>
<script type="module">import { mountSpa } from "/dist/app.mjs"; mountSpa(document.getElementById("root")); window.__ready = true;</script>`);
const server = await startTestServer({ "/dist": dist, "/host": host });
const browser = await CdpBrowser.launch();
const rows: any[] = [];
try {
  await browser.navigate(`${server.url}/host/index.html`);
  const look = async (step: string) => {
    await new Promise((r) => setTimeout(r, 150));
    const s = await browser.evaluate<any>(`(() => { const p = document.getElementById("help"), t = document.getElementById("help-trigger");
      const b = (e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };
      return { ready: !!window.__ready, visible: p.matches(":popover-open"), aria: t.getAttribute("aria-expanded"), t: b(t), o: b(document.getElementById("outside")) }; })()`);
    // What a screen reader is told, whichever way the page says it.
    const { nodes } = await (browser as any).send("Accessibility.getFullAXTree");
    const node = nodes.find((n: any) => n.role?.value === "button" && n.name?.value === "Help");
    const told = node?.properties?.find((p: any) => p.name === "expanded")?.value?.value;
    rows.push({ step, visible: s.visible, ariaExpanded: s.aria, screenReaderTold: told,
      provedStateAgrees: s.aria === null ? null : String(s.visible) === s.aria, screenReaderAgrees: s.visible === told });
    return s;
  };
  const click = async ([x, y]: number[]) => {
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
      await browser.dispatchMouseEvent({ type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 });
  };
  let s = await look("page loaded");
  await click(s.t); s = await look("clicked the trigger");
  await click(s.t); s = await look("clicked the trigger again");
  await click(s.t); s = await look("clicked the trigger a third time");
  await click(s.o); s = await look("clicked outside");
  await click(s.t); s = await look("clicked the trigger after dismissing");
  console.log(JSON.stringify({ steps: rows, provedStateWrong: rows.filter((r) => r.provedStateAgrees === false).length, screenReaderWrong: rows.filter((r) => !r.screenReaderAgrees).length, pageErrors: browser.pageErrors }, null, 1));
} finally {
  await browser.close();
  await server.close();
}
