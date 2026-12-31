// Run from repository root with TAUTC pointing to the matching compiler.
import {
  CdpBrowser,
  startTestServer,
} from "../../../compiler/tests/helpers/browser_cdp.ts";
import {
  cpSync,
  readFileSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
  mkdirSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
const work = mkdtempSync(join(tmpdir(), "taut-pop-study-"));
const gate = readFileSync("compiler/tests/diff_gate5_packages.ts", "utf8");
const source = gate.split('"src/Consumer/App.tt": `')[1].split("`")[0];
const app = join(work, "app"),
  kit = join(work, "taut-ui-kit"),
  dist = join(work, "dist"),
  host = join(work, "host");
const file = join(kit, "src/UiKit/Popover.tt");
const run = (...args: string[]) =>
  JSON.parse(
    execFileSync(
      process.env.TAUTC!,
      ["--std-dir", resolve("std"), ...args, "--json"],
      { encoding: "utf8", cwd: work },
    ),
  );
try {
  cpSync("packages/taut-ui-kit", kit, { recursive: true });
  for (const p of ["taut-local", "taut-edge"])
    cpSync("packages/" + p, join(work, p), { recursive: true });
  mkdirSync(join(app, "src/Consumer"), { recursive: true });
  writeFileSync(join(app, "src/Consumer/App.tt"), source);
  writeFileSync(
    join(app, "taut.toml"),
    gate
      .split("writeFiles(consumerDir, {")[1]
      .split("`")[1]
      .replace("${relUiKit}", "../taut-ui-kit")
      .replace("${relLocal}", "../taut-local")
      .replace("${relEdge}", "../taut-edge"),
  );
  mkdirSync(host);
  writeFileSync(
    join(host, "index.html"),
    '<div id="root"></div><script type="module">import {mountSpa} from "/dist/app.mjs";mountSpa(document.querySelector("#root"))</script>',
  );
  const original = readFileSync(file, "utf8");
  for (const [name, s] of Object.entries({
    original,
    toggleOnly: original.replace("      on_click: on_toggle_msg,", ""),
    clickOnly: original.replace(", on_toggle: on_toggle_msg", ""),
  })) {
    writeFileSync(file, s);
    const proof = run("verify", "--ci", "--no-cache", kit);
    run("build", "--spa", "--opt", "--no-sourcemap", "--out", dist, app);
    const server = await startTestServer({ "/dist": dist, "/host": host });
    let browser;
    try {
      browser = await CdpBrowser.launch();
      await browser.navigate(server.url + "/host/index.html");
      const trace = await browser.evaluate(`(async()=>{
        const wait=()=>new Promise(r=>setTimeout(r,60));
        const button=()=>document.querySelector('#help-popover-trigger');
        const pop=()=>document.querySelector('#help-popover');
        for(let i=0;i<40 && !button();i++) await wait();
        let events=[];
        for(const e of ['click','toggle'])document.addEventListener(e,x=>events.push([x.type,x.target.id,x.newState]),true);
        const state=()=>[pop().matches(':popover-open'),button().getAttribute('aria-expanded')];
        let before=state();button().click();await wait();let open=state();
        pop().hidePopover();await wait();let dismissed=state();
        return {before,open,dismissed,events,ua:navigator.userAgent};
      })()`);
      console.log(
        JSON.stringify({
          name,
          verified: proof.allProved,
          trace,
          errors: browser.getErrors(),
        }),
      );
    } finally {
      await browser?.close();
      await server.close();
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
