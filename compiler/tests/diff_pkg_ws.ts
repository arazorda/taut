/** `taut-ws`: the WebSocket server against real sockets, outbound queue policies, heartbeats and hibernation. */
import { once } from "node:events";
import { connect } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { connectScopedWs, createAttachmentCodec, createHibernatableWsHandler, createMockHibernatingDoRuntime, createScopedWsConnection,
  createWsScope, type OverflowPolicyValue, sanitizeCloseCode, type SchemaLike, type ScopedWsConnection, type ScopedWsServerOptions,
  startScopedWsServer } from "../../packages/taut-ws/runtime/taut_ws.mjs";
import { check } from "./helpers/harness.ts";

const same = (name: string, got: unknown, want: unknown): void =>
  check(isDeepStrictEqual(got, want), `${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
async function until(done: () => unknown): Promise<void> {
  for (let i = 0; i < 500 && !done(); i++) await sleep(10);
}

interface Echo { text: string; count: number }
const schema: SchemaLike<Echo> = {
  _decode(raw) {
    const { text, count } = Object(raw) as Partial<Echo>;
    return typeof text === "string" && typeof count === "number" ? { ok: true, value: { text, count } } : { ok: false };
  },
  _encode: (value) => ({ ok: true, value }),
};

const handshake = (extra: string[] = []): string => ["GET / HTTP/1.1", "Host: 127.0.0.1", "Upgrade: websocket", "Connection: Upgrade",
  "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", ...extra, "", ""].join("\r\n");
/** A masked client frame; the payload is empty or short. */
const frame = (first: number, payload = ""): Buffer =>
  Buffer.from([first, 0x80 | payload.length, 1, 2, 3, 4, ...Buffer.from(payload).map((byte, i) => byte ^ [1, 2, 3, 4][i % 4]!)]);

interface Session { status: string; close: { code: number; reason: string } | null }
/** Opens a raw connection to a fresh server, writes `frames`, and waits until the server closes it. */
async function session(options: ScopedWsServerOptions<Echo, Echo>, frames: Buffer[], headers: string[] = []): Promise<Session> {
  let conn: ScopedWsConnection<Echo, Echo> | undefined;
  const server = await startScopedWsServer<Echo, Echo>({ ...options, onConnection(c, req) { conn = c; options.onConnection?.(c, req); } });
  const socket = connect(server.port, "127.0.0.1").on("error", () => {});
  socket.write(handshake(headers));
  const [response] = await once(socket, "data") as [Buffer];
  if (frames.length) socket.write(Buffer.concat(frames));
  if (conn && frames.length) await until(() => conn?.isClosed());
  const close = conn?.closeInfo() ?? null;
  socket.destroy();
  await server.close();
  return { status: response.toString().split(" ")[1]!, close };
}

const authorize = (req: { headers: { authorization?: string } }) =>
  req.headers.authorization === "Bearer ok" ? { ok: true, principal: "ada" } : { ok: false, status: 401 };
const origin = "Origin: https://app.example";
for (const [name, headers, status] of [
  ["no credentials", [origin], "401"],
  ["foreign origin", ["Authorization: Bearer ok", "Origin: https://evil.example"], "403"],
  ["allowed", ["Authorization: Bearer ok", origin], "101"],
] as const) {
  const { status: got } = await session({ authorizeUpgrade: authorize, allowedOrigins: ["https://app.example"] }, [], [...headers]);
  same(`upgrade, ${name}`, got, status);
}

const [TEXT, PART, CONTINUE, PING] = [0x81, 0x01, 0x00, 0x89];
for (const [name, options, frames, close] of [
  ["frame too large", { maxFrameBytes: 16 }, [frame(TEXT, JSON.stringify({ text: "aaaaaaaaaaaa", count: 1 }))], 1009],
  ["message outside the schema", {}, [frame(TEXT, '{"text":1}')], 1007],
  ["empty continuation flood", { maxFragmentsPerMessage: 8, maxFramesPerSec: 1000 },
    [frame(PART), ...Array.from({ length: 200 }, () => frame(CONTINUE))], "1009 TooManyFragments"],
  ["ping flood", { maxFramesPerSec: 10 }, Array.from({ length: 30 }, () => frame(PING)), "1008 RateLimitExceeded"],
] as Array<[string, ScopedWsServerOptions<Echo, Echo>, Buffer[], number | string]>) {
  const { close: got } = await session({ inSchema: schema, ...options }, frames);
  same(`close, ${name}`, typeof close === "number" ? got?.code : `${got?.code} ${got?.reason}`, close);
}
same("reserved close codes are never sent", [1000, 1005, 1006, 1009, 1015, 4000].map(sanitizeCloseCode), [1000, 1000, 1000, 1009, 1000, 4000]);

// About 100 MB: more than any kernel keeps for a socket, so that the queue has to refuse the rest.
const BURST = 200_000;
const burst = { ok: 0, FailedFull: 0 };
await session({ maxOutboundQueue: 2, highWaterMarkBytes: 1024, overflowPolicy: "Fail", onConnection(conn) {
  for (let i = 0; i < BURST; i++) burst[conn.trySend({ text: "x".repeat(512), count: i }).ok ? "ok" : "FailedFull"]++;
} }, []);
check(burst.FailedFull > BURST / 2, `a peer that does not read cannot grow the queue: ${JSON.stringify(burst)}`);

{
  const order: string[] = [];
  const server = await startScopedWsServer<Echo, Echo>({ inSchema: schema, outSchema: schema, onConnection(conn) {
    conn.scope.onClose(() => { order.push("server"); });
    conn.onMessage(({ text, count }) => { conn.trySend({ text: `echo:${text}`, count }); });
  } });
  const scope = createWsScope();
  scope.onClose(() => { order.push("outer"); });
  scope.onClose(() => { order.push("inner"); });
  // A WebSocket client cannot send pings, so missing pongs say nothing about the peer.
  const heartbeat = { heartbeatIntervalMs: 5, maxMissedPongs: 2 };
  const client = await connectScopedWs<Echo, Echo>(server.url, { scope, inSchema: schema, outSchema: schema, ...heartbeat });
  await sleep(100);
  same("a client without pings stays open", client.closeInfo(), null);
  const replies: Echo[] = [];
  client.onMessage((message) => { replies.push(message); });
  for (const count of [1, 2]) await client.send({ text: "hi", count });
  await until(() => replies.length === 2);
  same("round trip", replies, [{ text: "echo:hi", count: 1 }, { text: "echo:hi", count: 2 }]);
  await scope.close();
  await until(() => order.length === 3);
  same("closing the scope closes both ends", [client.isClosed(), order], [true, ["inner", "outer", "server"]]);
  await server.close();
}

/** Accepts one message, then reports a full buffer until `drain`. */
function slowTransport() {
  const sent: number[] = [];
  let resume = (): void => {};
  return { sent, drain: () => resume(), tx: {
    sendText(text: string) { sent.push((JSON.parse(text) as { i: number }).i); return false; },
    onDrain(callback: () => void) { resume = callback; }, onMessage() {}, close() {},
  } };
}
for (const [policy, statuses, delivered] of [
  ["Fail", ["Enqueued", "Enqueued", "Enqueued", "FailedFull", "FailedFull"], [0, 1, 2]],
  ["DropOldest", ["Enqueued", "Enqueued", "Enqueued", "DroppedOldest", "DroppedOldest"], [0, 3, 4]],
  ["DropNewest", ["Enqueued", "Enqueued", "Enqueued", "DroppedNewest", "DroppedNewest"], [0, 1, 2]],
] as Array<[OverflowPolicyValue, string[], number[]]>) {
  const { sent, drain, tx } = slowTransport();
  const conn = createScopedWsConnection(tx, { maxOutboundQueue: 2, overflowPolicy: policy });
  const got = [0, 1, 2, 3, 4].map((i) => conn.trySend({ i }).status);
  const beforeDrain = [...sent];
  for (let i = 0; i < 4; i++) drain();
  same(`policy ${policy}`, [got, beforeDrain, sent], [statuses, [0], delivered]);
  conn.close();
}
{
  const { sent, drain, tx } = slowTransport();
  const conn = createScopedWsConnection(tx, { maxOutboundQueue: 2, overflowPolicy: "Suspend" });
  for (const i of [0, 1, 2]) await conn.send({ i });
  let resumed = false;
  const last = conn.send({ i: 3 }).then(() => { resumed = true; });
  await sleep(5);
  same("Suspend waits while the queue is full", resumed, false);
  drain();
  await last;
  for (let i = 0; i < 3; i++) drain();
  same("Suspend keeps the order", sent, [0, 1, 2, 3]);
  conn.close();
}
{
  const sent: string[] = [];
  const tx = { bufferedAmount: 0, send(text: string) { sent.push(text); this.bufferedAmount += text.length; }, addEventListener() {}, close() {} };
  const conn = createScopedWsConnection(tx, { maxOutboundQueue: 2, highWaterMarkBytes: 5, overflowPolicy: "Fail" });
  const statuses = [1000, 2, 3, 4].map((n) => conn.trySend({ n }).status);
  same("bufferedAmount pauses sending", [statuses, sent.length], [["Enqueued", "Enqueued", "Enqueued", "FailedFull"], 1]);
  await until(() => { tx.bufferedAmount = 0; return sent.length === 3; });
  same("sending resumes", sent, ['{"n":1000}', '{"n":2}', '{"n":3}']);
  conn.close();
}
for (const [name, transport, options] of [
  ["transport pings", { sendText() {}, ping() {}, close() {} }, {}],
  ["application pings", { send() {}, addEventListener() {}, close() {} }, { sendHeartbeat: () => true }],
] as const) {
  const conn = createScopedWsConnection(transport, { heartbeatIntervalMs: 5, maxMissedPongs: 2, ...options });
  await until(() => conn.isClosed());
  same(`a silent peer is closed, ${name}`, conn.closeInfo()?.code, 4000);
}

const handler = () => createHibernatableWsHandler<Echo, Echo, Echo>({
  inSchema: schema, outSchema: schema, attachmentSchema: schema, maxFrameBytes: 64,
  onMessage({ message, attachment, send }) {
    const count = attachment.count + message.count;
    send({ text: attachment.text, count });
    return { ...attachment, count };
  },
});
const runtime = createMockHibernatingDoRuntime();
const awake = handler();
const before = runtime.createSocket();
same("accept", awake.accept(runtime.ctx, before, { text: "room", count: 0 }).ok, true);
await awake.webSocketMessage(before, '{"text":"","count":1}');
const [after] = runtime.simulateHibernation();
await handler().webSocketMessage(after!, '{"text":"","count":2}');
same("state survives hibernation in the attachment", after!._sent, ['{"text":"room","count":1}', '{"text":"room","count":3}']);
await handler().webSocketMessage(after!, JSON.stringify({ text: "x".repeat(64), count: 1 }));
same("hibernatable frame too large", after!._closed?.code, 1009);
same("attachment over 2048 bytes", createAttachmentCodec(schema).encode({ text: "x".repeat(2048), count: 0 }).ok, false);
