import { CdpBrowser, startTestServer, type TestHttpServer } from "./browser_cdp.ts";
import { assert, check, mkTmp, parseBin, RT_DIR, run, writeFiles } from "./harness.ts";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const bin = parseBin();

/** Writes a project whose sources are given relative to `src/`. */
export function project(sources: Record<string, string>): string {
  const dir = mkTmp("taut_ui_");
  writeFiles(dir, {
    "taut.toml": '[package]\nname = "fixture"\nversion = "0.1.0"\n',
    ...Object.fromEntries(Object.entries(sources).map(([file, source]) => [`src/${file}`, source])),
  });
  return dir;
}

/** Builds `dir` and returns the output folder. */
export function build(dir: string, ...args: string[]): string {
  const out = join(mkTmp("taut_ui_out_"), "dist");
  const r = run(bin, ["build", ...args, "--no-cache", "--out", out, dir]);
  assert(r.status === 0, `tautc build ${args.join(" ")} failed:\n${r.stdout}${r.stderr}`);
  return out;
}

/** Imports a built module. The caller names the exports it expects. */
export async function load<T>(out: string, file: string): Promise<T> {
  return await import(pathToFileURL(join(out, file)).href);
}

export interface Diagnostic { code: string; message: string }

/** Diagnostic codes of `tautc check`; empty for an accepted project. */
export function checkCodes(sources: Record<string, string>): string[] {
  const r = run(bin, ["check", "--json", project(sources)]);
  const report: { ok: boolean; diagnostics: Diagnostic[] } = JSON.parse(r.stdout);
  assert(report.ok === (r.status === 0), `check --json disagrees with its exit code ${r.status}: ${r.stdout}`);
  return report.ok ? [] : report.diagnostics.map((d) => d.code);
}

type Handler = NonNullable<Parameters<typeof startTestServer>[1]>;

export class Page {
  readonly browser: CdpBrowser;
  readonly server: TestHttpServer;

  constructor(browser: CdpBrowser, server: TestHttpServer) {
    this.browser = browser;
    this.server = server;
  }

  async open(path = "/"): Promise<void> {
    await this.browser.navigate(this.server.url + path);
  }

  /** Runs a self-contained function in the page. Arguments and result travel as JSON. */
  async run<A extends unknown[], R>(fn: (...args: A) => R | Promise<R>, ...args: A): Promise<R> {
    return await this.browser.evaluate<R>(`(${fn})(...${JSON.stringify(args)})`);
  }

  /** Waits until `expression` holds in the page. */
  async until(expression: string): Promise<void> {
    const done = await this.browser.evaluate<boolean>(`(async () => {
      for (let i = 0; i < 400; i++) {
        if (${expression}) return true;
        await new Promise((r) => setTimeout(r, 10));
      }
      return false;
    })()`);
    assert(done, `the page never reached: ${expression}`);
  }
}

/** Serves `dirs` (and the runtimes under /rt/) to one Chromium page. A page or console error fails the suite. */
export async function withPage(dirs: Record<string, string>, use: (page: Page) => Promise<void>, handler?: Handler): Promise<void> {
  const server = await startTestServer({ "/rt/": RT_DIR, ...dirs }, handler);
  const browser = await CdpBrowser.launch();
  try {
    await use(new Page(browser, server));
    check(browser.getErrors().length === 0, `page errors: ${browser.getErrors().join(" | ")}`);
  } finally {
    await browser.close();
    await server.close();
  }
}
