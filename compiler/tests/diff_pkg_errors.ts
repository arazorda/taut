/** `taut-errors`: stack frames back to `.tt` lines, no secrets in reports, and a reporter that never fails its caller. */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { buildCauseEvent, createErrorReporter, createSourceMapRegistry, decodeVlq, encodeVlq, formatSentryEnvelope, formatWebhookPayload,
  parseStackFrames, sanitizeUrl, toClientSafeError } from "../../packages/taut-errors/runtime/taut_errors.mjs";
import { assert, check, mkTmp, parseBin, run, writeFiles } from "./helpers/harness.ts";

const same = (name: string, got: unknown, want: unknown): void =>
  check(isDeepStrictEqual(got, want), `${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);

for (const [value, text] of [[0, "A"], [1, "C"], [-1, "D"], [16, "gB"], [-999, "v+B"], [-1048576, "hgggC"]] as const) {
  same(`VLQ ${value}`, [encodeVlq(value), decodeVlq(text)], [text, { value, nextIndex: text.length }]);
}
for (const [engine, stack] of [
  ["V8", "Error: boom\n    at f (/srv/App.mjs:10:5)\n    at /srv/main.mjs:2:1"],
  ["JSC", "f@/srv/App.mjs:10:5\n@/srv/main.mjs:2:1"],
] as const) {
  const [top, next] = parseStackFrames(stack).map(({ fn, file, line, column }) => ({ fn, file, line, column }));
  same(`${engine} frame`, top, { fn: "f", file: "/srv/App.mjs", line: 10, column: 5 });
  same(`${engine} anonymous frame`, [next?.file, next?.line, next?.column], ["/srv/main.mjs", 2, 1]);
}

const dir = mkTmp();
writeFiles(dir, {
  "taut.toml": '[package]\nname = "faulty"\nversion = "0.1.0"\n',
  "src/App/Faulty.tt": `module App.Faulty
realm server

pub export fn divide(by: Int) -> Int
= 100 / by
`,
});
const built = run(parseBin(), ["build", "--js", "--sourcemap", "--no-cache", dir, "--out", join(dir, "dist")]);
assert(built.status === 0, `build: ${built.stdout}${built.stderr}`);
const sourceMaps = createSourceMapRegistry();
for (const file of ["App.Faulty.mjs", "_internal/App.Faulty.mjs"]) {
  sourceMaps.register(join(dir, "dist", file), readFileSync(join(dir, "dist", `${file}.map`), "utf8"));
}
const module: { divide(by: number): unknown } = await import(pathToFileURL(join(dir, "dist/App.Faulty.mjs")).href);
let trap = new Error("divide(0) did not trap");
try { module.divide(0); } catch (error) { if (error instanceof Error) trap = error; }
const frame = sourceMaps.resolveStack(trap.stack ?? "").find((f) => f.mapped);
check(frame?.sourceFile?.endsWith("src/App/Faulty.tt") && frame.sourceLine === 4, `trap maps to its function: ${JSON.stringify(frame)}`);

const secret = "sk_live_registered";
const leaky = Object.assign(new Error(`boom ${secret}`, { cause: trap }), {
  name: `Custom_${secret}`, stack: trap.stack, suppressed: [{ name: `N_${secret}`, message: `M_${secret}` }],
});
const wrapped = { _tautSecret: true, value: "leak_wrapped" };
const event = buildCauseEvent({
  error: leaky,
  exitCause: { tag: "Failed", _0: `CODE_${secret}` },
  message: `at https://admin:leak_password@db using Bearer leak_bearer1234567890 and ${secret}`,
  traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
  request: {
    method: "POST",
    url: `https://api.example/callback?token=leak_query&k=${secret}#t=leak_fragment`,
    headers: new Headers({
      authorization: "Bearer leak_header", cookie: "s=leak_cookie", "x-api-key": "leak_key", "x-csrf-token": "leak_csrf",
      referer: "https://app.example/reset?t=leak_referer", "x-note": secret, "x-request-id": "req-42",
    }),
  },
  breadcrumbs: [{ url: "https://pay.example/?k=leak_crumb", message: secret, data: { url: "/auth?code=leak_data", token: "leak_token" } }],
  tags: { note: secret, api_key: "leak_tag" },
  extra: { nested: { value: secret, wrapped } },
}, { serviceName: `svc_${secret}`, secretValues: [secret], sourceMaps });
const reporter = createErrorReporter({ secretValues: [secret], autoFlush: false });
const request = { method: "GET", url: "/x?t=leak_prebuilt", headers: {} };
const prebuilt = reporter.capture({ ...event, message: secret, tags: { note: secret }, request });
const envelope = formatSentryEnvelope(event);
for (const [name, text] of Object.entries({
  event: JSON.stringify(event), envelope, webhook: formatWebhookPayload(event), prebuilt: JSON.stringify(prebuilt.event),
})) same(`secrets in the ${name}`, [...text.matchAll(/leak_\w+|sk_live_registered/g)].map(String), []);
same("what stays readable", [event.request, event.exit_cause.code], [
  { method: "POST", url: "https://api.example/callback",
    headers: { referer: "https://app.example/reset", "x-note": "Secret(<redacted>)", "x-request-id": "req-42" } },
  "CODE_Secret(<redacted>)",
]);
same("password in a URL", sanitizeUrl("https://u:pw@host/p?a=1#b"), "https://u:Secret(<redacted>)@host/p");
same("the client sees only ids", toClientSafeError(event), { error: "InternalServerError", event_id: event.event_id, trace_id: event.trace_id });

const [, itemHeader, body] = envelope.split("\n");
same("envelope length in bytes", JSON.parse(itemHeader!), { type: "event", content_type: "application/json", length: Buffer.byteLength(body!) });
interface SentryEvent { exception: { values: Array<{ stacktrace: { frames: Array<{ filename: string; lineno: number }> } }> } }
const frames = (JSON.parse(body!) as SentryEvent).exception.values[0]!.stacktrace.frames;
check(frames.some((f) => f.filename.endsWith("Faulty.tt") && f.lineno === 4), `envelope frames point at Taut source: ${JSON.stringify(frames)}`);

const received: Array<[type: string | undefined, body: string]> = [];
let status = 200;
const collector = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  received.push([req.headers["content-type"], Buffer.concat(chunks).toString()]);
  res.writeHead(status).end();
});
await new Promise<void>((done) => { collector.listen(0, "127.0.0.1", done); });
const endpoint = `http://127.0.0.1:${(collector.address() as AddressInfo).port}/`;
try {
  const sentry = createErrorReporter({ endpoint, format: "sentry", maxQueueSize: 2, autoFlush: false });
  same("a success is not an error", sentry.captureExitCause({ tag: "Succeeded" }).reason, "SucceededSkipped");
  same("a full queue drops", ["a", "b", "c"].map((message) => sentry.capture({ message }).reason), ["Enqueued", "Enqueued", "QueueFullDropped"]);
  same("export", (await sentry.flushAsync()).stats,
    { captured: 2, exported: 2, droppedFull: 1, failedExports: 0, skippedSucceeded: 1, queued: 0, closed: false });
  same("envelope type", received.map(([type]) => type), ["application/x-sentry-envelope", "application/x-sentry-envelope"]);

  const webhook = createErrorReporter({ endpoint, autoFlush: false });
  webhook.capture({ message: "one" });
  await webhook.flushAsync();
  same("webhook schema", JSON.parse(received.at(-1)![1]).schema, "taut.error.v1");
  status = 503;
  webhook.capture({ message: "two" });
  const down = await webhook.flushAsync();
  same("a dead collector is only counted", [down.ok, down.stats.exported, down.stats.failedExports], [true, 1, 1]);
} finally {
  collector.close();
}
