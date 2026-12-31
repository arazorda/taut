import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { edit, bin, here, lspBatch, read, type Suite } from "./harness.ts";

export async function editor({ packageDir }: Suite) {
  const editor = packageDir("editor");
  const editorUri = pathToFileURL(join(editor, "src/Live.tt")).href;
  const editorText = 'module Live\nrealm shared\npub fn echo(x: Int) -> Int = x\nrule "echo" for n: Int { echo(x: n) == n }\n';
  const frames = [
    { id: 1, method: "initialize", params: { rootUri: pathToFileURL(editor).href, capabilities: {} } },
    { method: "textDocument/didOpen", params: { textDocument: { uri: editorUri, text: editorText, version: 1 } } },
    { method: "textDocument/didChange", params: { textDocument: { uri: editorUri, version: 3 }, contentChanges: [{ text: edit(editorText, ["== n", "== false"]) }] } },
    { method: "textDocument/didChange", params: { textDocument: { uri: editorUri, version: 2 }, contentChanges: [{ text: "obsolete" }] } },
    { method: "textDocument/didChange", params: { textDocument: { uri: editorUri, version: 4 }, contentChanges: [{ text: editorText }] } },
    { id: 2, method: "textDocument/codeLens", params: { textDocument: { uri: editorUri } } },
    { id: 4, method: "textDocument/formatting", params: { textDocument: { uri: editorUri } } },
    { id: 3, method: "shutdown" }, { method: "exit" },
  ];
  const messages = lspBatch(editor, frames);
  const diagnostics = messages.filter(m => m.method === "textDocument/publishDiagnostics").map(m => m.params);
  assert.deepEqual(diagnostics.map(d => d.version), [1, 3, 4]);
  assert.deepEqual(diagnostics.map(d => d.diagnostics.length > 0), [false, true, false]);
  const lens = JSON.stringify(messages.find(m => m.id === 2).result);
  assert.match(lens, /realm shared · Unchecked/);
  assert.doesNotMatch(lens, /L3|Proved/);
  const formatted = messages.find(m => m.id === 4).result[0].newText;
  assert.match(formatted, /module Live\nrealm shared\n\npub fn echo/);
  assert.ok(formatted.endsWith('rule "echo" for n: Int { echo(x: n) == n }\n'));

  // Hold one real proof in flight. Cancellation must reap the solver,
  // keep codeLens responsive, and suppress stale reports. A different
  // unsaved buffer must take precedence over the unchanged disk file.
  if (process.platform !== "win32") {
    const gate = join(editor, "slow-z3");
    const marker = join(editor, "entered");
    writeFileSync(gate, `#!/bin/sh
if [ "$1" = "-in" ] && mkdir "$EDITOR_GATE" 2>/dev/null; then
  echo $$ > "$EDITOR_GATE/pid"
  exec sleep 30
fi
exec "$EDITOR_Z3" "$@"
`, { mode: 0o755 });
    writeFileSync(join(editor, "src/Live.tt"), editorText);
    const server = spawn(bin, ["lsp", "--stdio", "--std-dir", resolve(here, "../../std")], {
      cwd: editor, env: { ...process.env, Z3_PATH: gate, EDITOR_GATE: marker, EDITOR_Z3: process.env.Z3_PATH || "z3" },
    });
    const pending: any[] = [];
    let buffer = Buffer.alloc(0);
    let stderr = "";
    server.stderr.on("data", (chunk) => { stderr += chunk; });
    server.stdout.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const split = buffer.indexOf("\r\n\r\n");
        if (split < 0) break;
        const len = Number(buffer.subarray(0, split).toString().split(": ")[1]);
        const end = split + 4 + len;
        if (buffer.length < end) break;
        pending.push(JSON.parse(buffer.subarray(split + 4, end).toString()));
        buffer = buffer.subarray(end);
      }
    });
    const send = (msg: object) => {
      const data = JSON.stringify({ jsonrpc: "2.0", ...msg });
      server.stdin.write("Content-Length: " + Buffer.byteLength(data) + "\r\n\r\n" + data);
    };
    async function until(predicate: () => boolean) {
      const until = Date.now() + 8000;
      while (!predicate()) {
        assert.ok(Date.now() < until && server.exitCode === null,
          JSON.stringify([stderr, ...pending.map(m => [m.method, m.id, m.params?.phase])]));
        await new Promise<void>(r => setTimeout(r, 10));
      }
    }
    const previews = () => pending.filter(m => m.method === "taut/verification").map(m => m.params);
    const change = (version: number, text: string) => send({ method: "textDocument/didChange",
      params: { textDocument: { uri: editorUri, version }, contentChanges: [{ text }] } });
    try {
      send({ id: 1, method: "initialize", params: { rootUri: pathToFileURL(editor).href, capabilities: {} } });
      send({ method: "textDocument/didOpen", params: { textDocument: { uri: editorUri, version: 1, text: editorText } } });
      await until(() => existsSync(join(marker, "pid")) && read(join(marker, "pid")).trim() !== "");
      const pid = Number(read(join(marker, "pid")).trim());
      assert.deepEqual(previews().map(r => r.phase), ["test"]);
      send({ id: 2, method: "textDocument/codeLens", params: { textDocument: { uri: editorUri } } });
      await until(() => pending.some(r => r.id === 2));
      change(3, edit(editorText, ["== n", "!= n"]));
      change(2, editorText);
      await until(() => previews().some(r => r.phase === "verify"));
      await until(() => {
        try { process.kill(pid, 0); return false; }
        catch (e: any) { return e.code === "ESRCH"; }
      });
      const current = previews();
      assert.deepEqual(current.map(r => [r.documents[0].version, r.phase]), [[1, "test"], [3, "test"], [3, "verify"]]);
      assert.ok(current.every(r => r.preview && r.result.preview && r.key.length === 64));
      assert.equal(current[1].key, current[2].key);
      assert.notEqual(current[0].key, current[2].key);
      assert.equal(current[2].result.rules[0].status, "Refuted");
      change(4, editorText);
      await until(() => previews().some(r => r.documents[0].version === 4 && r.phase === "verify"));
      const restored = previews().at(-1)!;
      assert.equal(restored.key, current[0].key);
      assert.equal(restored.result.rules[0].status, "Proved");
      const titles = (id: number) => pending.find(m => m.id === id).result.map((l: any) => l.command.title);
      const lenses = async (id: number) => {
        send({ id, method: "textDocument/codeLens", params: { textDocument: { uri: editorUri } } });
        await until(() => pending.some(r => r.id === id));
        return titles(id);
      };
      assert.deepEqual(await lenses(5), ["realm shared · 1 of 1 rules proved", "Proved safe", "Proved"]);
      change(5, editorText + "\n");
      assert.deepEqual(await lenses(6), ["realm shared · Stale (re-checking)", "Stale (re-checking)", "Stale (re-checking)"]);
      assert.equal(read(join(editor, "src/Live.tt")), editorText);
      assert.ok(!existsSync(join(editor, ".taut-cache")));
      send({ id: 3, method: "shutdown" });
      send({ method: "exit" });
      server.stdin.end();
      await until(() => server.exitCode !== null);
      assert.equal(server.exitCode, 0);
    } finally {
      if (server.exitCode === null) server.kill();
    }
  }
}
