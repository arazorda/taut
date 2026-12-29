import type { IncomingMessage } from "node:http";

export declare const WS_CLOSE_CODES: Readonly<{
  NORMAL: 1000;
  GOING_AWAY: 1001;
  PROTOCOL_ERROR: 1002;
  UNSUPPORTED_DATA: 1003;
  INVALID_PAYLOAD: 1007;
  POLICY_VIOLATION: 1008;
  MESSAGE_TOO_BIG: 1009;
  INTERNAL_ERROR: 1011;
  HEARTBEAT_TIMEOUT: 4000;
  SLOW_CONSUMER: 4001;
  UNAUTHORIZED: 4003;
}>;

export declare const OVERFLOW_POLICY: Readonly<{
  Suspend: "Suspend";
  DropOldest: "DropOldest";
  DropNewest: "DropNewest";
  Fail: "Fail";
}>;

export type OverflowPolicyValue = (typeof OVERFLOW_POLICY)[keyof typeof OVERFLOW_POLICY];

export declare const DEFAULT_MAX_FRAME_BYTES: 65536;
export declare const DEFAULT_MAX_FRAGMENTS_PER_MESSAGE: 64;
export declare const DEFAULT_HIGH_WATER_MARK_BYTES: 16384;
export declare const DO_MAX_ATTACHMENT_BYTES: 2048;

export interface SchemaLike<T = unknown> {
  _decode?(raw: unknown): { ok: true; value: T } | { ok: false; errors?: unknown[] };
  _encode?(val: T): { ok: true; value: unknown } | { ok: false; error?: unknown; errors?: unknown[] };
  decode?(raw: unknown): { ok: true; value: T } | { ok: false };
  encode?(val: T): { ok: true; value: unknown } | { ok: false };
}

export interface WsScope {
  readonly signal: AbortSignal;
  readonly closed: boolean;
  readonly aborted: boolean;
  onClose(fn: () => void | Promise<void>): void;
  abort(reason?: unknown): Promise<void>;
  close(): Promise<void>;
}

export interface OutboundStats {
  sent: number;
  droppedOldest: number;
  droppedNewest: number;
  failedFull: number;
  highWaterMark: number;
  queued: number;
  capacity: number;
  closed: boolean;
  backpressured: boolean;
  bufferedAmount: number;
}

export interface ScopedWsConnection<InMsg = unknown, OutMsg = unknown> {
  readonly mode: "ScopedLongLived";
  readonly scope: WsScope;
  readonly principal: unknown;
  trySend(msg: OutMsg): { ok: boolean; status: string; reason?: string };
  send(msg: OutMsg): Promise<{ ok: boolean; status: string; reason?: string }>;
  flushOutbound(maxItems?: number): number;
  onMessage(fn: (msg: InMsg, bytes: number) => void): void;
  onClose(fn: (info: { code: number; reason: string }) => void): void;
  onError(fn: (err: unknown) => void): void;
  recordPong(): void;
  close(code?: number, reason?: string): void;
  isClosed(): boolean;
  closeInfo(): { code: number; reason: string } | null;
  outboundStats(): OutboundStats;
}

export interface ScopedWsOptions<InMsg = unknown, OutMsg = unknown> {
  scope?: WsScope;
  parentSignal?: AbortSignal | null;
  principal?: unknown;
  inSchema?: SchemaLike<InMsg> | null;
  outSchema?: SchemaLike<OutMsg> | null;
  maxFrameBytes?: number;
  maxFragmentsPerMessage?: number;
  maxOutboundQueue?: number;
  highWaterMarkBytes?: number;
  overflowPolicy?: OverflowPolicyValue;
  maxFramesPerSec?: number;
  heartbeatIntervalMs?: number;
  maxMissedPongs?: number;
  sendHeartbeat?: () => boolean | void;
  autoFlush?: boolean;
  now?: () => number;
}

export interface ScopedWsServerOptions<InMsg = unknown, OutMsg = unknown> extends ScopedWsOptions<InMsg, OutMsg> {
  host?: string;
  port?: number;
  maxConnections?: number;
  allowedOrigins?: string[];
  authorizeUpgrade?: (req: IncomingMessage) => Promise<{ ok: boolean; status?: number; reason?: string; principal?: unknown }> | { ok: boolean; status?: number; reason?: string; principal?: unknown };
  onConnection?: (conn: ScopedWsConnection<InMsg, OutMsg>, req: IncomingMessage) => void;
}

export interface ScopedWsServer {
  readonly port: number;
  readonly url: string;
  activeCount(): number;
  close(): Promise<void>;
}

export interface AttachmentCodec<T = unknown> {
  readonly maxBytes: number;
  encode(value: T): { ok: true; serialized: unknown; bytes: number } | { ok: false; reason: string; errors?: unknown[] };
  decode(raw: unknown): { ok: true; value: T } | { ok: false; reason: string; errors?: unknown[] };
}

export interface DoWebSocketLike {
  send(data: string | ArrayBuffer | Uint8Array): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

export interface DoContextLike {
  acceptWebSocket(ws: DoWebSocketLike, tags?: string[]): void;
  getWebSockets?(tag?: string): DoWebSocketLike[];
  setWebSocketAutoResponse?(pair: { request: string; response: string }): void;
}

export interface HibernatableWsHandler<InMsg = unknown, OutMsg = unknown, Attachment = unknown> {
  readonly mode: "DoHibernatable";
  readonly preservesInMemoryScope: false;
  accept(ctx: DoContextLike, ws: DoWebSocketLike, initialAttachment: Attachment, tags?: string[]): { ok: boolean; attachmentBytes?: number; reason?: string };
  webSocketMessage(ws: DoWebSocketLike, rawMessage: string | Uint8Array | ArrayBuffer): Promise<{ ok: boolean; closeCode?: number; reason?: string }>;
  webSocketClose(ws: DoWebSocketLike, code: number, reason?: string, wasClean?: boolean): Promise<void>;
  webSocketError(ws: DoWebSocketLike, error: unknown): Promise<void>;
}

export declare function isSendableCloseCode(code: number): boolean;
export declare function sanitizeCloseCode(code: number): number;
export declare function decodeSchemaFrame<T = unknown>(
  schema: SchemaLike<T> | null | undefined,
  rawPayload: string | Uint8Array | ArrayBuffer,
  opts?: { maxFrameBytes?: number; maxJsonDepth?: number },
): { ok: true; value: T; bytes: number } | { ok: false; closeCode: number; reason: string; errors?: unknown[] };
export declare function encodeSchemaFrame<T = unknown>(
  schema: SchemaLike<T> | null | undefined,
  value: T,
  opts?: { maxFrameBytes?: number },
): { ok: true; text: string; bytes: number } | { ok: false; reason: string; errors?: unknown[] };
export declare function createWsScope(parentSignal?: AbortSignal | null): WsScope;
export declare function createScopedWsConnection<InMsg = unknown, OutMsg = unknown>(
  transport: unknown,
  opts?: ScopedWsOptions<InMsg, OutMsg>,
): ScopedWsConnection<InMsg, OutMsg>;
export declare function startScopedWsServer<InMsg = unknown, OutMsg = unknown>(
  opts?: ScopedWsServerOptions<InMsg, OutMsg>,
): Promise<ScopedWsServer>;
export declare function connectScopedWs<InMsg = unknown, OutMsg = unknown>(
  url: string,
  opts?: ScopedWsOptions<InMsg, OutMsg> & { protocols?: string | string[] },
): Promise<ScopedWsConnection<InMsg, OutMsg>>;
export declare function createAttachmentCodec<T = unknown>(
  attachmentSchema?: SchemaLike<T> | null,
  opts?: { maxAttachmentBytes?: number },
): AttachmentCodec<T>;
export declare function createHibernatableWsHandler<InMsg = unknown, OutMsg = unknown, Attachment = unknown>(opts?: {
  inSchema?: SchemaLike<InMsg> | null;
  outSchema?: SchemaLike<OutMsg> | null;
  attachmentSchema?: SchemaLike<Attachment> | null;
  attachmentCodec?: AttachmentCodec<Attachment>;
  maxFrameBytes?: number;
  maxAttachmentBytes?: number;
  autoPingPong?: boolean;
  onMessage?: (ctx: {
    ws: DoWebSocketLike;
    message: InMsg;
    attachment: Attachment;
    send: (outMsg: OutMsg) => { ok: boolean; bytes?: number; reason?: string };
    setAttachment: (next: Attachment) => { ok: boolean; bytes?: number; reason?: string };
    close: (code?: number, reason?: string) => void;
  }) => Promise<Attachment | void> | Attachment | void;
  onClose?: (ctx: { ws: DoWebSocketLike; code: number; reason: string; wasClean: boolean; attachment: Attachment | null }) => Promise<void> | void;
  onError?: (ctx: { ws: DoWebSocketLike; error: unknown; attachment: Attachment | null }) => Promise<void> | void;
}): HibernatableWsHandler<InMsg, OutMsg, Attachment>;
export declare function createMockHibernatingDoRuntime(): {
  ctx: DoContextLike;
  createSocket(): DoWebSocketLike & { _id: number; _tags: string[]; _sent: string[]; readonly _closed: { code: number; reason: string } | null };
  getAutoResponse(): { request: string; response: string } | null;
  simulateHibernation(): Array<DoWebSocketLike & { _id: number; _tags: string[]; _sent: string[]; readonly _closed: { code: number; reason: string } | null }>;
};
