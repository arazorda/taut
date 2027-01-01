/**
 * Zero-dependency real headless Chromium CDP driver over native WebSocket.
 * Works identically under BOTH Bun (1.4.5) and Node (v26.15.1) with zero npm installs
 * and guaranteed process teardown (zero orphan Chromium processes).
 */

import { profilePrefix } from "./process_leaks.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";

const CHROME_CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ...["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]
    .flatMap((name) => ["/usr/local/bin", "/usr/bin", "/snap/bin"].map((dir) => join(dir, name))),
];

export function findChromiumBinary(): string {
  if (process.env.CHROME_BIN && existsSync(process.env.CHROME_BIN)) {
    return process.env.CHROME_BIN;
  }
  for (const p of CHROME_CANDIDATES) {
    if (existsSync(p)) return p;
  }
  throw new Error(
    `Could not locate headless Chromium binary (checked CHROME_BIN and ${CHROME_CANDIDATES.join(", ")})`,
  );
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

export interface TestHttpServer {
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
}

export async function startTestServer(
  staticDirs: Record<string, string>,
  customHandler?: (req: IncomingMessage, res: ServerResponse) => boolean | Promise<boolean>,
): Promise<TestHttpServer> {
  const server: Server = createServer(async (req, res) => {
    try {
      if (customHandler) {
        const handled = await customHandler(req, res);
        if (handled) return;
      }
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      const pathname = decodeURIComponent(reqUrl.pathname);

      for (const [prefix, dir] of Object.entries(staticDirs)) {
        if (pathname.startsWith(prefix)) {
          const rel = pathname.slice(prefix.length).replace(/^\/+/, "");
          const full = resolve(dir, rel);
          if (!full.startsWith(resolve(dir))) {
            res.writeHead(403);
            res.end("Forbidden");
            return;
          }
          if (existsSync(full)) {
            const body = readFileSync(full);
            res.writeHead(200, {
              "content-type": MIME[extname(full)] || "application/octet-stream",
              "cache-control": "no-store",
            });
            res.end(body);
            return;
          }
        }
      }

      if (pathname === "/" || pathname.startsWith("/app/")) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end("<!doctype html><html><head><meta charset=\"utf-8\"><title>Taut CDP Test</title></head><body><div id=\"root\"></div></body></html>");
        return;
      }

      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not Found");
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        res.end(String(err));
      }
    }
  });

  await new Promise<void>((res, rej) => {
    server.once("error", rej);
    server.listen(0, "127.0.0.1", () => res());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind ephemeral localhost port");
  const port = addr.port;
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((res) => {
        server.closeAllConnections?.();
        server.close(() => res());
      }),
  };
}

interface PendingReq {
  resolve: (v: any) => void;
  reject: (e: Error) => void;
}

export class CdpBrowser {
  private proc: ChildProcess;
  private userDataDir: string;
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, PendingReq>();
  private eventWaiters = new Map<string, Array<(params: any) => void>>();
  private closing?: Promise<void>;
  private onSigInt: () => void;
  private onSigTerm: () => void;
  private onExit: () => void;

  public readonly consoleErrors: string[] = [];
  public readonly pageErrors: string[] = [];
  public readonly pid: number;
  public readonly binaryPath: string;

  private constructor(proc: ChildProcess, userDataDir: string, ws: WebSocket, binaryPath: string) {
    this.proc = proc;
    this.userDataDir = userDataDir;
    this.ws = ws;
    this.pid = proc.pid || 0;
    this.binaryPath = binaryPath;

    const forceKill = () => {
      try {
        this.proc.kill("SIGKILL");
      } catch {}
      try {
        rmSync(this.userDataDir, { recursive: true, force: true });
      } catch {}
    };
    this.onSigInt = () => {
      forceKill();
      process.exit(130);
    };
    this.onSigTerm = () => {
      forceKill();
      process.exit(143);
    };
    this.onExit = forceKill;
    process.once("SIGINT", this.onSigInt);
    process.once("SIGTERM", this.onSigTerm);
    process.once("exit", this.onExit);

    ws.addEventListener("message", (ev) => {
      const text = typeof ev.data === "string" ? ev.data : String(ev.data);
      let msg: any;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (typeof msg.id === "number") {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(`CDP error (${msg.error.code}): ${msg.error.message}`));
          else p.resolve(msg.result);
        }
        return;
      }
      if (typeof msg.method === "string") {
        if (msg.method === "Runtime.exceptionThrown") {
          const d = msg.params?.exceptionDetails;
          const txt = d?.exception?.description || d?.text || "Uncaught exception";
          this.pageErrors.push(String(txt));
        } else if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
          const args = (msg.params.args || []).map((a: any) => a.description ?? a.value ?? "").join(" ");
          this.consoleErrors.push(args);
        }
        const waiters = this.eventWaiters.get(msg.method);
        if (waiters && waiters.length > 0) {
          this.eventWaiters.delete(msg.method);
          for (const fn of waiters) fn(msg.params);
        }
      }
    });
  }

  static async launch(): Promise<CdpBrowser> {
    const bin = findChromiumBinary();
    const isHeadlessShell = bin.includes("chrome-headless-shell");
    const userDataDir = mkdtempSync(join(tmpdir(), profilePrefix));
    const args = [
      ...(isHeadlessShell ? [] : ["--headless=new"]),
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--disable-background-networking",
      "--disable-extensions",
      "--mute-audio",
      "about:blank",
    ];

    // Without a UTF-8 locale Chrome on Linux cannot open files with other letters in their names.
    const proc = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, LC_ALL: "C.UTF-8" } });
    let stderrBuf = "";

    const wsBrowserUrl = await new Promise<string>((resolveUrl, rejectUrl) => {
      const timer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {}
        rejectUrl(new Error(`Timed out waiting for Chromium DevTools endpoint. stderr:\n${stderrBuf}`));
      }, 15_000);

      const onData = (chunk: Buffer | string) => {
        stderrBuf += chunk.toString();
        const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) {
          clearTimeout(timer);
          proc.stderr?.off("data", onData);
          resolveUrl(m[1]);
        }
      };
      proc.stderr?.on("data", onData);
      proc.once("error", (err) => {
        clearTimeout(timer);
        rejectUrl(err);
      });
      proc.once("exit", (code) => {
        clearTimeout(timer);
        rejectUrl(new Error(`Chromium exited prematurely (code ${code}). stderr:\n${stderrBuf}`));
      });
    });

    const parsed = new URL(wsBrowserUrl);
    const httpBase = `http://${parsed.hostname}:${parsed.port}`;

    let pageWsUrl = "";
    for (let attempt = 0; attempt < 25; attempt++) {
      try {
        const res = await fetch(`${httpBase}/json/list`);
        const targets = (await res.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
        const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (page?.webSocketDebuggerUrl) {
          pageWsUrl = page.webSocketDebuggerUrl;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 80));
    }
    if (!pageWsUrl) {
      const res = await fetch(`${httpBase}/json/new?about:blank`, { method: "PUT" });
      const t = (await res.json()) as { webSocketDebuggerUrl?: string };
      if (!t.webSocketDebuggerUrl) {
        try {
          proc.kill("SIGKILL");
        } catch {}
        throw new Error("Could not acquire CDP page target WebSocket URL");
      }
      pageWsUrl = t.webSocketDebuggerUrl;
    }

    const ws = new WebSocket(pageWsUrl);
    await new Promise<void>((res, rej) => {
      const timer = setTimeout(() => rej(new Error("CDP WebSocket open timeout")), 10_000);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        res();
      });
      ws.addEventListener("error", (e) => {
        clearTimeout(timer);
        rej(new Error(`CDP WebSocket error: ${String(e)}`));
      });
    });

    const browser = new CdpBrowser(proc, userDataDir, ws, bin);
    await browser.send("Page.enable");
    await browser.send("Runtime.enable");
    return browser;
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.closing) return Promise.reject(new Error("CDP browser already closed"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  waitForEvent(method: string, timeoutMs = 10_000): Promise<any> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for CDP event ${method}`)), timeoutMs);
      const list = this.eventWaiters.get(method) || [];
      list.push((params) => {
        clearTimeout(timer);
        resolve(params);
      });
      this.eventWaiters.set(method, list);
    });
  }

  async navigate(url: string): Promise<void> {
    const loaded = this.waitForEvent("Page.loadEventFired", 15_000);
    await this.send("Page.navigate", { url });
    await loaded;
  }

  async evaluate<T = unknown>(expression: string, awaitPromise = true): Promise<T> {
    const res = await this.send<{
      result?: { value?: T; type?: string; description?: string };
      exceptionDetails?: { text?: string; exception?: { description?: string; value?: unknown } };
    }>("Runtime.evaluate", {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true,
    });
    if (res.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        String(res.exceptionDetails.exception?.value ?? res.exceptionDetails.text ?? "Evaluation error");
      throw new Error(`Browser eval exception: ${desc}`);
    }
    return res.result?.value as T;
  }

  async dispatchKeyEvent(params: Record<string, unknown>): Promise<void> {
    await this.send("Input.dispatchKeyEvent", params);
  }

  async dispatchMouseEvent(params: Record<string, unknown>): Promise<void> {
    await this.send("Input.dispatchMouseEvent", params);
  }

  async insertText(text: string): Promise<void> {
    await this.send("Input.insertText", { text });
  }

  clearErrors(): void {
    this.consoleErrors.length = 0;
    this.pageErrors.length = 0;
  }

  getErrors(): string[] {
    return [...this.pageErrors, ...this.consoleErrors];
  }

  close(): Promise<void> {
    return this.closing ??= this.shutdown();
  }

  private async shutdown(): Promise<void> {
    try {
      this.ws.send(JSON.stringify({ id: this.nextId++, method: "Browser.close", params: {} }));
    } catch {}
    try {
      this.ws.close();
    } catch {}

    // Sending a signal sets ChildProcess.killed before the OS reaps
    // the child. Even after escalation, wait for actual exit.
    const proc = this.proc;
    if (proc.exitCode === null && proc.signalCode === null) {
      await new Promise<void>((resolveExit, reject) => {
        const escalate = setTimeout(() => proc.kill("SIGKILL"), 1500);
        const timeout = setTimeout(() => reject(new Error(`Chromium PID ${this.pid} did not exit`)), 10_000);
        proc.once("exit", () => {
          clearTimeout(escalate);
          clearTimeout(timeout);
          resolveExit();
        });
        proc.kill("SIGTERM");
      });
    }

    process.off("SIGINT", this.onSigInt);
    process.off("SIGTERM", this.onSigTerm);
    process.off("exit", this.onExit);

    try {
      rmSync(this.userDataDir, { recursive: true, force: true });
    } catch {}
  }
}
