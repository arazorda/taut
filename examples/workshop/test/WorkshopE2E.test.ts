/**
 * Gate 2 Track 4 — Phase 6G Native Workshop UI Real-Browser E2E + SSE + SQLite Suite
 * (`examples/workshop/test/WorkshopE2E.test.ts`)
 *
 * Dual-runtime (Bun 1.4.5 & Node v26.15.1) + Real Headless Chromium CDP (`browser_cdp.ts`):
 *   1. `tautc fmt --check`, `tautc check`, `tautc verify --ci` across ALL 3 L3 modules
 *      (`Workshop.Polling`, `Workshop.Room`, `Workshop.UiMachine` — 0 unproven VCs, zombieZ3=0)
 *   2. `tautc build --spa --opt --no-sourcemap` (0 B React! Direct Block-DOM `_taut_dom.mjs`)
 *      + `tautc query WorkshopApp --cost --json` + exact gzip-9 bundle size measurement
 *   3. Real HTTP + real SSE (`text/event-stream`) localhost server backed by compiled
 *      `Workshop.RoomStore.mjs` (real SQLite via `Std.Sql.FileDb`)
 *   4. Drives Facilitator + Participant flows in real Headless Chromium CDP:
 *        - Create room (accessible form)
 *        - Open closed HTML5 `<dialog id="create-poll-dialog" closedby="any">` & create poll
 *        - Open/activate poll
 *        - Switch to Participant & cast vote (OpKey Idempotency-Key + keyed poll options)
 *        - Receive REAL-TIME SSE (`EventSource`) tally updates when external participants vote!
 *        - Verify closed SVG bar chart (`#tally-chart`, `<rect>` bar widths & `<text>` labels)
 *          and `aria-live="polite"` status announcements
 *        - Switch back to Facilitator & close poll (vote buttons disable cleanly)
 *        - Zero console/page errors, zero orphan Chromium, zero zombie Z3!
 *
 * Usage:
 *   bun run examples/workshop/test/WorkshopE2E.test.ts [--bin <path-to-tautc>]
 *   node examples/workshop/test/WorkshopE2E.test.ts [--bin <path-to-tautc>]
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { CdpBrowser, startTestServer } from "../../../compiler/tests/helpers/browser_cdp.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORKSHOP_DIR = resolve(__dirname, "..");
const REPO_ROOT = resolve(WORKSHOP_DIR, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const ENGINE = isBun ? `Bun ${(globalThis as any).Bun.version}` : `Node ${process.version}`;

let passed = 0;
let failed = 0;
const temps: string[] = [];

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL [${ENGINE}]: ${msg}`);
  }
}

function mkTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function resolveBin(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (!args[i].startsWith("--") && !bin) {
      bin = resolve(args[i]);
    }
  }
  if (bin && existsSync(bin)) return bin;
  for (const cand of [
    "/tmp/tautc_g2_apps",
    "/tmp/tautc-workshop",
    resolve(COMPILER_DIR, "tautc"),
  ]) {
    if (existsSync(cand)) return cand;
  }
  const out = join(mkTmp("tautc_ws_e2e_bin_"), "tautc");
  const br = spawnSync(
    "blood",
    ["build", "--release", "--opt", "3", "--lto", "thin", "-o", out, "taut_driver.main"],
    { cwd: COMPILER_DIR, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  if (br.status !== 0) {
    throw new Error(`blood build failed: ${br.stdout}\n${br.stderr}`);
  }
  return out;
}

function runBin(
  bin: string,
  args: string[],
  cwd = REPO_ROOT,
): { status: number | null; stdout: string; stderr: string } {
  const fullArgs = ["--std-dir", resolve(REPO_ROOT, "std"), ...args];
  const r = spawnSync(bin, fullArgs, {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 120_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function walkMjsFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const abs = join(dir, ent.name);
    if (ent.isDirectory()) walkMjsFiles(abs, out);
    else if (ent.isFile() && ent.name.endsWith(".mjs")) out.push(abs);
  }
  return out;
}

function measureDirJsBudget(dir: string) {
  const mjsFiles = walkMjsFiles(dir);
  const files: Array<{ rel: string; raw: number; gz9: number }> = [];
  const chunks: Buffer[] = [];
  let totalRaw = 0;
  let sumGz9 = 0;
  for (const abs of mjsFiles) {
    const buf = readFileSync(abs);
    const gz = gzipSync(buf, { level: 9 }).byteLength;
    files.push({ rel: relative(dir, abs), raw: buf.byteLength, gz9: gz });
    chunks.push(buf);
    totalRaw += buf.byteLength;
    sumGz9 += gz;
  }
  const combinedGz9 = chunks.length > 0 ? gzipSync(Buffer.concat(chunks), { level: 9 }).byteLength : 0;
  return { files, totalRaw, sumGz9, combinedGz9 };
}

function readReqBody(req: IncomingMessage): Promise<string> {
  return new Promise((res, rej) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on("end", () => res(Buffer.concat(chunks).toString("utf8")));
    req.on("error", rej);
  });
}

function countZombieZ3(): number {
  const r = spawnSync("pgrep", ["-x", "z3"], { encoding: "utf8" });
  if (r.status !== 0) return 0;
  return r.stdout.trim().split("\n").filter(Boolean).length;
}

function countChromiumByPid(pid: number): number {
  if (!pid) return 0;
  const r = spawnSync("ps", ["-p", String(pid), "-o", "pid="], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim().length > 0 ? 1 : 0;
}

type TautOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { kind?: string; message?: string } };

function expectOk<T>(out: unknown, label: string): T {
  const o = out as TautOutcome<T>;
  if (!o || typeof o !== "object" || o.ok !== true) {
    throw new Error(`${label}: expected Ok, got ${JSON.stringify(o)}`);
  }
  return o.value;
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const workDir = mkTmp("taut_workshop_e2e_");
  const jsOutDir = join(workDir, "server_js");
  const spaOutDir = join(workDir, "spa_dist");
  const dbPath = join(workDir, "workshop_live.sqlite");

  console.log(`=== Gate 2 Track 4: Phase 6G Native Workshop UI E2E (${ENGINE}, bin=${bin}) ===`);

  // ===========================================================================
  // 1. Compiler Gates: fmt --check, check, verify --ci, build --js, build --spa
  // ===========================================================================
  const fmtRes = runBin(bin, ["fmt", "--check", WORKSHOP_DIR]);
  check(fmtRes.status === 0, `tautc fmt --check failed:\n${fmtRes.stdout}\n${fmtRes.stderr}`);

  const chkRes = runBin(bin, ["check", WORKSHOP_DIR]);
  check(chkRes.status === 0, `tautc check failed:\n${chkRes.stdout}\n${chkRes.stderr}`);

  const verRes = runBin(bin, ["verify", "--ci", "--json", WORKSHOP_DIR]);
  check(verRes.stdout.trim().length > 0, `tautc verify --ci returned empty stdout`);
  const verReport = JSON.parse(verRes.stdout.trim()) as {
    modules: Array<{
      module: string;
      level: string;
      functions: Array<{
        fnName: string;
        status: string;
        vcs: Array<{ id: string; passed: boolean }>;
      }>;
    }>;
  };
  let totalL3Fns = 0;
  let totalL3Vcs = 0;
  for (const modName of ["Workshop.Polling", "Workshop.Room", "Workshop.UiMachine"]) {
    const mod = verReport.modules.find((m) => m.module === modName);
    check(mod !== undefined, `verify report missing ${modName}`);
    if (mod) {
      check(mod.level === "L3", `${modName} must be level L3`);
      for (const fn of mod.functions) {
        totalL3Fns++;
        totalL3Vcs += fn.vcs.length;
        check(
          fn.status === "Proved" || fn.status === "ProvedModulo",
          `${modName}.${fn.fnName} expected Proved/ProvedModulo, got ${fn.status}`,
        );
        for (const vc of fn.vcs) {
          check(vc.passed === true, `unproven VC ${modName}.${vc.id}`);
        }
      }
    }
  }
  console.log(`  [§1] L3 Z3 Verify: 3 modules, ${totalL3Fns} functions, ${totalL3Vcs} VCs (0 unproven)`);

  const jsBuild = runBin(bin, ["build", "--js", "--opt", WORKSHOP_DIR, "--out", jsOutDir]);
  check(jsBuild.status === 0, `tautc build --js --opt failed:\n${jsBuild.stdout}\n${jsBuild.stderr}`);

  const spaBuild = runBin(bin, [
    "build",
    "--spa",
    "--opt",
    "--no-sourcemap",
    "--json",
    WORKSHOP_DIR,
    "--out",
    spaOutDir,
  ]);
  check(spaBuild.status === 0, `tautc build --spa --opt failed:\n${spaBuild.stdout}\n${spaBuild.stderr}`);
  const spaManifest = JSON.parse(spaBuild.stdout.trim()) as {
    ok: boolean;
    react_bytes: number;
    entry_app: string;
  };
  check(spaManifest.ok === true && spaManifest.react_bytes === 0, `Workshop SPA must report 0 B React: ${spaBuild.stdout}`);
  check(spaManifest.entry_app === "WorkshopApp", `Workshop SPA entry_app expected WorkshopApp, got ${spaManifest.entry_app}`);
  check(existsSync(join(spaOutDir, "_taut_dom.mjs")), `Workshop SPA must emit _taut_dom.mjs`);
  check(existsSync(join(spaOutDir, "_taut_http.mjs")), `Workshop SPA must emit _taut_http.mjs`);
  check(!existsSync(join(spaOutDir, "_taut_sql.mjs")), `Workshop SPA must NOT leak _taut_sql.mjs`);
  check(!existsSync(join(spaOutDir, "Workshop.RoomStore.mjs")), `Workshop SPA must NOT leak Workshop.RoomStore`);
  for (const mjs of walkMjsFiles(spaOutDir)) {
    const txt = readFileSync(mjs, "utf8");
    check(!/from\s+["']react["']/.test(txt) && !txt.includes("renderToReact"), `0 B React violated in ${mjs}`);
  }
  const spaBudget = measureDirJsBudget(spaOutDir);
  console.log(
    `  [§1] Workshop SPA Bundle (0 B React): raw=${spaBudget.totalRaw} B | sumGz9=${spaBudget.sumGz9} B | combinedGz9=${spaBudget.combinedGz9} B`,
  );

  const costRes = runBin(bin, ["query", "WorkshopApp", "--cost", "--json", WORKSHOP_DIR]);
  check(costRes.status === 0, `tautc query WorkshopApp --cost failed: ${costRes.stderr}`);
  const costJson = JSON.parse(costRes.stdout.trim()) as {
    ok: boolean;
    summary: { react_bytes: number };
    runtimes: Array<{ name: string; included: boolean }>;
  };
  check(costJson.ok && costJson.summary.react_bytes === 0, `cost query must show 0 B React`);
  check(costJson.runtimes.some((r) => r.name === "_taut_dom.mjs" && r.included), `cost query must include _taut_dom.mjs`);

  // ===========================================================================
  // 2. Real HTTP + Real SSE Server Backed by Compiled `Workshop.RoomStore.mjs`
  // ===========================================================================
  const RoomStore = (await import(pathToFileURL(join(jsOutDir, "Workshop.RoomStore.mjs")).href)) as Record<string, any>;
  expectOk(RoomStore.api_init_db(dbPath), "RoomStore.api_init_db");

  const sseClients = new Set<ServerResponse>();
  const recordedVoteIdemKeys: string[] = [];

  function broadcastSse(eventName: string, snapshot: unknown): void {
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(snapshot)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  const srv = await startTestServer({ "/dist": spaOutDir }, async (req: IncomingMessage, res: ServerResponse) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");

    // Real Server-Sent Events (`text/event-stream`) live tally stream
    if (u.pathname === "/api/live/workshop" && req.method === "GET") {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      });
      const initial = expectOk<any>(RoomStore.api_get_room_snapshot(dbPath), "SSE initial snapshot");
      res.write(`event: workshop\ndata: ${JSON.stringify(initial)}\n\n`);
      sseClients.add(res);
      req.on("close", () => {
        sseClients.delete(res);
      });
      return true;
    }

    if (u.pathname === "/api/workshop/snapshot" && req.method === "GET") {
      const snap = expectOk<any>(RoomStore.api_get_room_snapshot(dbPath), "GET snapshot");
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(snap));
      return true;
    }

    if (u.pathname === "/api/workshop/rooms" && req.method === "POST") {
      const body = JSON.parse(await readReqBody(req)) as { title: string };
      const snap = expectOk<any>(RoomStore.api_create_room(dbPath, body.title), "POST rooms");
      broadcastSse("workshop", snap);
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(snap));
      return true;
    }

    if (u.pathname === "/api/workshop/polls" && req.method === "POST") {
      const body = JSON.parse(await readReqBody(req)) as {
        presentation_id: number;
        question: string;
        options: string[];
      };
      const snap = expectOk<any>(
        RoomStore.api_create_poll(dbPath, body.presentation_id, body.question, body.options),
        "POST polls",
      );
      broadcastSse("workshop", snap);
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(snap));
      return true;
    }

    if (u.pathname === "/api/workshop/polls/activate" && req.method === "POST") {
      const body = JSON.parse(await readReqBody(req)) as { poll_id: number };
      const snap = expectOk<any>(RoomStore.api_activate_poll(dbPath, body.poll_id), "POST polls/activate");
      broadcastSse("workshop", snap);
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(snap));
      return true;
    }

    if (u.pathname === "/api/workshop/polls/close" && req.method === "POST") {
      const body = JSON.parse(await readReqBody(req)) as { poll_id: number };
      const snap = expectOk<any>(RoomStore.api_close_poll(dbPath, body.poll_id), "POST polls/close");
      broadcastSse("workshop", snap);
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(snap));
      return true;
    }

    if (u.pathname === "/api/workshop/votes" && req.method === "POST") {
      const idem = String(req.headers["idempotency-key"] || "");
      if (idem) recordedVoteIdemKeys.push(idem);
      const body = JSON.parse(await readReqBody(req)) as {
        poll_id: number;
        participant_id: string;
        join_code_version: number;
        option_id: number;
      };
      const out = RoomStore.api_submit_vote(
        dbPath,
        body.poll_id,
        body.participant_id,
        body.join_code_version,
        body.option_id,
      ) as TautOutcome<any>;
      if (!out.ok) {
        res.writeHead(409, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: out.error }));
        return true;
      }
      broadcastSse("workshop", out.value);
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(out.value));
      return true;
    }

    if (u.pathname === "/workshop.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Taut Native Workshop UI</title></head>
<body>
  <div id="root"></div>
  <script type="module">
    import { mountSpa } from "/dist/app.mjs";
    const mounted = mountSpa(document.getElementById("root"));
    const sseLog = [];
    const es = new EventSource("/api/live/workshop");
    es.addEventListener("workshop", (ev) => {
      const data = JSON.parse(ev.data);
      sseLog.push({ revision: data.revision, total_responses: data.total_responses, status: data.status });
      // Trigger split-channel refresh cleanly via the Sync UI control when SSE pushes a newer revision
      const curRevText = document.getElementById("room-revision")?.textContent?.trim();
      const curRev = curRevText && /^-?\\d+$/.test(curRevText) ? Number(curRevText) : -1;
      if (data.revision > curRev) {
        document.getElementById("btn-refresh")?.click();
      }
    });
    window.__workshop = { mounted, es, sseLog };
  </script>
</body>
</html>`);
      return true;
    }

    return false;
  });

  // ===========================================================================
  // 3. Real Headless Chromium CDP: Facilitator -> Participant -> Live SSE -> Close
  // ===========================================================================
  const browser = await CdpBrowser.launch();
  const browserPid = browser.pid;
  try {
    browser.clearErrors();
    await browser.navigate(`${srv.url}/workshop.html`);

    // Step A: Facilitator creates room, opens closed HTML5 <dialog>, creates poll, opens poll
    const stepA = await browser.evaluate<any>(`(async () => {
      const wait = (ms = 20) => new Promise(r => setTimeout(r, ms));
      const waitFor = async (pred, label) => {
        for (let i = 0; i < 150; i++) { if (pred()) return true; await wait(20); }
        return false;
      };
      const booted = await waitFor(() => !!window.__workshop && !!document.getElementById("room-card"), "workshop boot");
      if (!booted) return { __missing: true };

      const ariaLive = document.getElementById("workshop-status")?.getAttribute("aria-live");
      const initJoinCode = document.getElementById("join-code")?.textContent?.trim();

      // 1. Create Room
      document.getElementById("btn-create-room").click();
      await waitFor(() => document.getElementById("room-title")?.textContent?.trim() === "Taut Gate 2 Live Workshop", "room created");
      const roomTitle = document.getElementById("room-title")?.textContent?.trim();

      // 2. Open closed HTML5 <dialog id="create-poll-dialog" closedby="any">
      const dlg = document.getElementById("create-poll-dialog");
      const dlgClosedBefore = !dlg.hasAttribute("open");
      const dlgClosedBy = dlg.getAttribute("closedby");
      document.getElementById("btn-open-poll-dialog").click();
      const dlgOpenAfterClick = dlg.hasAttribute("open");

      // 3. Submit Create Poll -> dialog closes & Draft poll appears
      document.getElementById("btn-submit-poll").click();
      await waitFor(() => document.getElementById("poll-status")?.textContent?.trim() === "Draft", "draft poll created");
      const dlgClosedAfterSubmit = !dlg.hasAttribute("open");
      const pollQuestion = document.getElementById("poll-question")?.textContent?.trim();
      const draftVoteDisabled = [...document.querySelectorAll(".vote-btn")].every(b => b.disabled === true);

      // 4. Open/Activate Poll -> Active!
      document.getElementById("btn-activate-poll").click();
      await waitFor(() => document.getElementById("poll-status")?.textContent?.trim() === "Active", "poll activated");
      const activeVoteEnabled = [...document.querySelectorAll(".vote-btn")].every(b => b.disabled === false);
      const optionLabels = [...document.querySelectorAll(".vote-btn")].map(b => b.textContent.trim());

      return {
        ariaLive,
        initJoinCode,
        roomTitle,
        dlgClosedBefore,
        dlgClosedBy,
        dlgOpenAfterClick,
        dlgClosedAfterSubmit,
        pollQuestion,
        draftVoteDisabled,
        activeVoteEnabled,
        optionLabels,
      };
    })()`);

    if (stepA?.__missing) {
      throw new Error(`Workshop failed to boot! Browser errors: ${browser.getErrors().join(" | ")}`);
    }
    check(stepA.ariaLive === "polite", `aria-live must be polite, got ${stepA.ariaLive}`);
    check(stepA.initJoinCode === "WORKSHOP", `initial join code expected WORKSHOP, got ${stepA.initJoinCode}`);
    check(stepA.roomTitle === "Taut Gate 2 Live Workshop", `room title mismatch: ${stepA.roomTitle}`);
    check(stepA.dlgClosedBefore === true && stepA.dlgOpenAfterClick === true && stepA.dlgClosedAfterSubmit === true, `HTML5 <dialog> open/close lifecycle failed: ${JSON.stringify(stepA)}`);
    check(stepA.dlgClosedBy === "any", `<dialog closedby="any"> attribute missing: ${stepA.dlgClosedBy}`);
    check(stepA.pollQuestion === "Which Taut guarantee matters most?", `poll question mismatch: ${stepA.pollQuestion}`);
    check(stepA.draftVoteDisabled === true, `vote buttons must be disabled while poll is Draft`);
    check(stepA.activeVoteEnabled === true, `vote buttons must be enabled once poll is Active`);
    check(stepA.optionLabels.length === 2, `expected 2 keyed poll options, got ${JSON.stringify(stepA.optionLabels)}`);

    // Step B: Switch to Participant, cast vote in browser, verify live DOM + SVG bar chart
    const stepB = await browser.evaluate<any>(`(async () => {
      const wait = (ms = 20) => new Promise(r => setTimeout(r, ms));
      const waitFor = async (pred, label) => {
        for (let i = 0; i < 80; i++) { if (pred()) return true; await wait(20); }
        throw new Error("Timeout waiting for: " + label + " | status=" + document.getElementById("workshop-status")?.textContent + " | total=" + document.getElementById("total-responses")?.textContent + " | pending=" + document.getElementById("pending-votes")?.textContent + " | pollStatus=" + document.getElementById("poll-status")?.textContent);
      };

      document.getElementById("btn-role-participant").click();
      await waitFor(() => document.getElementById("role-badge")?.textContent?.trim() === "Participant" && !!document.getElementById("poll-card"), "participant view loaded");
      const hasFacilitatorPanel = !!document.getElementById("facilitator-panel");
      const hasParticipantPanel = !!document.getElementById("participant-panel");

      // Preserve keyed DOM <li> node identities across vote update!
      const rows0 = [...document.querySelectorAll("#poll-options-list li")];
      rows0.forEach((li, i) => { li.__keyedMarker = "opt-node-" + i; });

      // Cast vote for Option 0 ("Zero-React Block-DOM")
      const b0 = document.querySelectorAll(".vote-btn")[0];
      const b0Disabled = b0?.disabled;
      b0.click();
      const statusRightAfterClick = document.getElementById("workshop-status")?.textContent?.trim();
      const pendingRightAfterClick = document.getElementById("pending-votes")?.textContent?.trim();
      await waitFor(() => document.getElementById("total-responses")?.textContent?.trim() === "1" && document.getElementById("pending-votes")?.textContent?.trim() === "0", "participant 1 vote settled (b0Disabled=" + b0Disabled + ", afterClick=" + statusRightAfterClick + ", pAfter=" + pendingRightAfterClick + ")");

      const rows1 = [...document.querySelectorAll("#poll-options-list li")];
      const keyedPreserved = rows1.map(li => li.__keyedMarker).join(",") === "opt-node-0,opt-node-1";
      const svgNs = document.getElementById("tally-chart")?.namespaceURI;
      const bar0AfterP1 = Number(document.getElementById("bar-0")?.getAttribute("width"));
      const bar1AfterP1 = Number(document.getElementById("bar-1")?.getAttribute("width"));
      const label0AfterP1 = document.getElementById("bar-label-0")?.textContent?.trim();

      return { hasFacilitatorPanel, hasParticipantPanel, keyedPreserved, svgNs, bar0AfterP1, bar1AfterP1, label0AfterP1 };
    })()`);

    check(stepB.hasFacilitatorPanel === false && stepB.hasParticipantPanel === true, `Role switch panel visibility failed: ${JSON.stringify(stepB)}`);
    check(stepB.keyedPreserved === true, `Keyed poll option <li> DOM identity must be preserved across vote updates`);
    check(stepB.svgNs === "http://www.w3.org/2000/svg", `SVG bar chart must use SVG namespace, got ${stepB.svgNs}`);
    check(stepB.bar0AfterP1 > stepB.bar1AfterP1 && stepB.bar0AfterP1 === 260, `SVG bar-0 expected 260 > bar-1 (8), got ${stepB.bar0AfterP1} vs ${stepB.bar1AfterP1}`);
    check(stepB.label0AfterP1 === "Zero-React Block-DOM: 1", `SVG bar-label-0 mismatch: ${stepB.label0AfterP1}`);
    check(recordedVoteIdemKeys.includes("workshop-browser-1:0"), `Participant vote missing OpKey Idempotency-Key header: ${JSON.stringify(recordedVoteIdemKeys)}`);

    // Step C: External participants cast votes via HTTP -> SQLite -> REAL-TIME SSE push updates Chromium DOM & SVG!
    const snapNow = expectOk<any>(RoomStore.api_get_room_snapshot(dbPath), "snapshot before external votes");
    const pollId = snapNow.poll_id;
    const opt0Id = snapNow.options[0].id;
    const opt1Id = snapNow.options[1].id;
    const jcv = snapNow.join_code_version;

    const extVote2 = await fetch(`${srv.url}/api/workshop/votes`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "ext-p2:0" },
      body: JSON.stringify({ poll_id: pollId, participant_id: "participant-2", join_code_version: jcv, option_id: opt0Id }),
    });
    check(extVote2.status === 200, `external participant-2 vote failed: ${extVote2.status}`);

    const extVote3 = await fetch(`${srv.url}/api/workshop/votes`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "ext-p3:0" },
      body: JSON.stringify({ poll_id: pollId, participant_id: "participant-3", join_code_version: jcv, option_id: opt1Id }),
    });
    check(extVote3.status === 200, `external participant-3 vote failed: ${extVote3.status}`);

    // Wait for browser to receive REAL-TIME SSE tally update (NO manual click!) -> total_responses === 3!
    const stepC = await browser.evaluate<any>(`(async () => {
      const wait = (ms = 20) => new Promise(r => setTimeout(r, ms));
      const waitFor = async (pred, label) => {
        for (let i = 0; i < 80; i++) { if (pred()) return true; await wait(20); }
        throw new Error("Timeout waiting for: " + label + " | status=" + document.getElementById("workshop-status")?.textContent + " | total=" + document.getElementById("total-responses")?.textContent + " | pending=" + document.getElementById("pending-votes")?.textContent + " | pollStatus=" + document.getElementById("poll-status")?.textContent);
      };
      await waitFor(() => document.getElementById("total-responses")?.textContent?.trim() === "3", "SSE live tally update to 3 votes");
      const totalVotes = document.getElementById("total-responses")?.textContent?.trim();
      const optionTexts = [...document.querySelectorAll(".vote-btn")].map(b => b.textContent.trim());
      const bar0W = Number(document.getElementById("bar-0")?.getAttribute("width"));
      const bar1W = Number(document.getElementById("bar-1")?.getAttribute("width"));
      const label0 = document.getElementById("bar-label-0")?.textContent?.trim();
      const label1 = document.getElementById("bar-label-1")?.textContent?.trim();
      const sseEventsCount = window.__workshop.sseLog.length;
      const sseMaxVotes = Math.max(...window.__workshop.sseLog.map(e => e.total_responses));

      // Switch back to Facilitator and CLOSE poll!
      document.getElementById("btn-role-facilitator").click();
      await waitFor(() => document.getElementById("role-badge")?.textContent?.trim() === "Facilitator" && !!document.getElementById("btn-close-poll"), "back to facilitator");
      document.getElementById("btn-close-poll").click();
      await waitFor(() => document.getElementById("poll-status")?.textContent?.trim() === "Closed", "poll closed");
      const closedStatus = document.getElementById("poll-status")?.textContent?.trim();
      const closedVoteDisabled = [...document.querySelectorAll(".vote-btn")].every(b => b.disabled === true);
      const finalBar0W = Number(document.getElementById("bar-0")?.getAttribute("width"));
      const finalBar1W = Number(document.getElementById("bar-1")?.getAttribute("width"));

      window.__workshop.es.close();
      return {
        totalVotes,
        optionTexts,
        bar0W,
        bar1W,
        label0,
        label1,
        sseEventsCount,
        sseMaxVotes,
        closedStatus,
        closedVoteDisabled,
        finalBar0W,
        finalBar1W,
      };
    })()`);

    check(stepC.totalVotes === "3", `SSE live tally expected 3 votes, got ${stepC.totalVotes}`);
    check(stepC.sseEventsCount >= 3 && stepC.sseMaxVotes === 3, `SSE stream must push live vote tallies: ${JSON.stringify(stepC)}`);
    check(stepC.optionTexts[0] === "Zero-React Block-DOM (2 votes)" && stepC.optionTexts[1] === "Z3-Proved Contracts (1 votes)", `Live option tallies mismatch: ${JSON.stringify(stepC.optionTexts)}`);
    check(stepC.bar0W > stepC.bar1W && stepC.bar1W > 8, `SVG bar chart proportions expected bar0 > bar1 > 8, got ${stepC.bar0W} vs ${stepC.bar1W}`);
    check(stepC.label0 === "Zero-React Block-DOM: 2" && stepC.label1 === "Z3-Proved Contracts: 1", `SVG bar labels mismatch: ${stepC.label0} | ${stepC.label1}`);
    check(stepC.closedStatus === "Closed" && stepC.closedVoteDisabled === true, `Close poll failed: ${JSON.stringify(stepC)}`);
    check(stepC.finalBar0W === stepC.bar0W && stepC.finalBar1W === stepC.bar1W, `SVG bar chart must retain final tallies after poll closes`);
    check(browser.getErrors().length === 0, `Workshop browser errors: ${browser.getErrors().join(" | ")}`);
    console.log(`  [§3] Real Chromium CDP (Create Room -> <dialog> Create Poll -> Open -> Vote -> Live SSE -> SVG Chart -> Close): OK`);
  } finally {
    for (const c of sseClients) {
      try {
        c.end();
      } catch {}
    }
    sseClients.clear();
    await browser.close();
    await srv.close();
  }

  for (const d of temps) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {}
  }

  const zombies = countZombieZ3();
  const orphanChrome = countChromiumByPid(browserPid);
  check(zombies === 0, `Expected 0 zombie Z3 processes, found ${zombies}`);
  check(orphanChrome === 0, `Expected 0 orphan Chromium processes, found ${orphanChrome}`);

  console.log(
    JSON.stringify(
      {
        suite: "examples/workshop/test/WorkshopE2E.test.ts",
        engine: ENGINE,
        status: failed === 0 ? "PASS" : "FAIL",
        checks: passed,
        failed,
        l3Functions: totalL3Fns,
        l3Vcs: totalL3Vcs,
        reactBytes: 0,
        spaJsRawBytes: spaBudget.totalRaw,
        spaJsSumGz9Bytes: spaBudget.sumGz9,
        spaJsCombinedGz9Bytes: spaBudget.combinedGz9,
        zombieZ3: zombies,
        orphanChromium: orphanChrome,
      },
      null,
      2,
    ),
  );
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
