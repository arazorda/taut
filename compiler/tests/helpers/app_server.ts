/** Runs a built app behind its own server, and opens it in Chrome. */
import { check } from "./harness.ts";
import { CdpBrowser } from "./browser_cdp.ts";
import { Page } from "./ui_project.ts";
import { spawn } from "node:child_process";
import { join } from "node:path";

/** Runs `dist/start.mjs` while `use` runs. Its output is part of every failure. */
export async function serving(dir: string, use: (url: string, log: () => string) => Promise<void>, env: NodeJS.ProcessEnv = {}): Promise<void> {
  const child = spawn(process.execPath, [join(dir, "dist/start.mjs")], { env: { ...process.env, PORT: "0", ...env } });
  let output = "";
  let ended = false;
  const exit = new Promise<number | null>((done) => child.on("exit", (code) => { ended = true; done(code); }));
  const url = await new Promise<string>((done, fail) => {
    const read = (chunk: Buffer) => {
      output += chunk;
      const found = /Listening on (\S+)/.exec(output);
      if (found) done(found[1]);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    void exit.then(() => fail(new Error(`start.mjs ended: ${output}`)));
  });
  try {
    await use(url, () => output);
  } finally {
    if (!ended) child.kill("SIGTERM");
    check((await exit) === 0, `SIGTERM closes the server: ${output}`);
  }
}

/** Opens the app in Chrome. An error of the page that does not match `expected` fails the suite. */
export async function inChrome(url: string, use: (page: Page) => Promise<void>, expected?: RegExp): Promise<void> {
  const browser = await CdpBrowser.launch();
  try {
    await use(new Page(browser, { url, port: 0, close: async () => {} }));
    const errors = browser.getErrors().filter((error) => !expected?.test(error));
    check(errors.length === 0, `page errors: ${errors.join(" | ")}`);
  } finally {
    await browser.close();
  }
}
