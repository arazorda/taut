#!/usr/bin/env node
/**
 * Deterministic Taut Offline Capability Catalog & Skill Generator (`docs/build_catalog.ts`).
 *
 * Works identically on BOTH Node (>= 24) and Bun (>= 1.4):
 *   bun docs/build_catalog.ts
 *   node docs/build_catalog.ts --check
 *   bun docs/build_catalog.ts --check
 *
 * Extracts ground-truth data directly from:
 *   - compiler/pkg/taut_core/src/intrinsics.blood (all 134 intrinsics)
 *   - compiler/pkg/taut_core/src/html_registry.blood (HTML5/SVG element counts)
 *   - std/manifest.json (std_sha256 + all 25 runtime units & exports)
 *   - std/Core/*.tt, std/Std/*.tt (recursive), std/runtime/*.d.ts
 *   - packages/* (all 19 Taut packages + 2 standalone JS tools)
 *   - docs/topics.tsv, docs/topics/*.md, docs/aliases.tsv, docs/recipes/*.md
 *
 * Generates deterministically:
 *   - share/taut/catalog/{index.tsv,aliases.tsv,topics.tsv,topics/*.md,recipes/*.md,manifest.json}
 *   - share/taut/skill/{SKILL.md,std.sig,pkg.sig,runtime.sig}
 *   - CAPABILITIES.md (repo root, <= 1,000 tokens)
 */

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");

const COMPILER_VERSION = "1.0.0";
const SKILL_MAX_BYTES = 8192;
const CAPABILITIES_MAX_BYTES = 4000;

interface IndexEntry {
  id: string;
  kind:
    | "intrinsic"
    | "std"
    | "pkg"
    | "package"
    | "tool"
    | "runtime"
    | "emitted"
    | "cmd"
    | "topic"
    | "recipe"
    | "host";
  status: "shipped" | "not-shipped";
  realm: "shared" | "client" | "server" | "host" | "cli" | "sim";
  summary: string;
  import_or_cmd: string;
  signature: string;
  keywords: string;
  related: string;
  file_or_example: string;
}

interface TopicMeta {
  id: string;
  max_bytes: number;
  title: string;
  summary: string;
  content: string;
}

interface AliasEntry {
  alias: string;
  targets: string[];
  note: string;
}

interface ParsedIntrinsic {
  variant: string;
  module: string;
  name: string;
  kind: string;
  arity: number;
  uses_flags: string;
  contract_only: boolean;
  trust_tier: string;
  c99_supported: boolean;
  doc: string;
}

interface ParsedDecl {
  module: string;
  level: string;
  realm: "shared" | "client" | "server";
  declKind: string;
  name: string;
  signature: string;
  summary: string;
  relPath: string;
  pkgName: string | null;
}

interface RuntimeUnitManifest {
  id: string;
  path: string;
  specifier: string;
  is_sim: boolean;
  deps: string[];
  exports: string[];
}

interface StdManifest {
  format_version: number;
  taut_spec_version: string;
  files: { path: string; sha256: string; bytes: number }[];
  runtime_units: RuntimeUnitManifest[];
}

type RuntimeClass = "host" | "compiler" | "sim";

const HOST_RUNTIME_UNITS = new Set<string>([
  "dom",
  "http",
  "http_client",
  "http_server",
  "hydrate",
  "router",
  "rpc",
  "server",
  "sse_client",
  "ssr",
  "storage",
  "ui",
]);

const RUNTIME_UNIT_SUMMARIES: Record<string, string> = {
  async: "Compiler-backing structured concurrency FiberContext & runAsync runtime",
  batch: "Compiler-backing request batching runtime for Std.Batch",
  bytes: "Compiler-backing immutable Uint8Array byte buffer runtime for Core.Bytes",
  cache: "Compiler-backing bounded TTL/LRU cache runtime for Std.Cache",
  coord: "Compiler-backing async coordination primitives (gate, race, semaphore, supervisor)",
  core: "Compiler-backing core checked arithmetic, arrays, boundary ingress/egress & traps",
  dom: "Public Direct Block-DOM host runtime (mountDirect, defineWidget, patch*)",
  http: "Public typed HTTP JSON codec & fetch/sim transport runtime for Std.Http",
  http_client: "Public SSRF-protected outbound HTTP client runtime (validateUrlSsrf, liveRequest)",
  http_server: "Public Fetch HTTP/SSE server runtime (serveModules, createTautHttpServer, createSseResponse, checkCsrf)",
  hydrate: "Public in-place DOM hydration & pre-hydration input preservation JS runtime (hydrateDirect on compiled <view>Block with clean mismatch fallback, capturePreHydrationInputs, restorePreHydrationInputs, hydrateCursor, applyStreamedHole, resumeRegions)",
  outbox: "Compiler-backing transactional outbox row decoder runtime for Std.Outbox",
  pool: "Compiler-backing bounded resource pool runtime for Std.Pool",
  router: "Public JS host Baseline 2026 Navigation API + History/Hash fallback router (createRouter; no .tt history/location wrapper yet)",
  rpc: "Public typed wire RPC client/handler & bounded JSON codec runtime (createRemoteClient, createRemoteHandler)",
  server: "Public server lifecycle, graceful drain & W3C traceparent runtime (createServerLifecycle, deferTask)",
  services: "Compiler-backing live/sim clock, random, config, crypto/JWT, logging, metrics & tracing services",
  sim: "Simulation-only deterministic DPOR fiber scheduler (runSimulation, SimFiberContext)",
  sim_e2e: "Simulation-only browser-boundary interleaving & trace shrinking harness (runInterruptedSim, shrinkTrace)",
  sql: "Compiler-backing SQLite & Durable Object SQL storage driver + read-only validator runtime",
  sse_client: "Public typed Server-Sent Events client runtime with reconnection (subscribeSse)",
  ssr: "Public JS host two-phase streaming SSR & manual region helpers (renderToString, renderPageStream, createSsrResponse, wrapResumableRegion; compiler resumability emission is not-shipped)",
  storage: "Public JS host versioned IndexedDB/memory snapshot + transactional outbox store (createVersionedStore; no .tt localStorage wrapper yet)",
  stream: "Compiler-backing bounded channels, pubsub, keyed feeds & async streams runtime",
  ui: "Public React 19 adapter & controller runtime (createReactApp, createTautController, renderToHtmlString)",
};

const CORE_INTRINSIC_MODULES = new Set<string>([
  "Text",
  "Int",
  "Int32",
  "WrapInt32",
  "Float64",
  "Decimal",
  "Array",
  "ArrayBuilder",
  "Outcome",
]);

const INTRINSIC_SIGNATURES: Record<string, string> = {
  "Core.Text.is_empty": "fn(Text) -> Bool",
  "Core.Text.utf16_len": "fn(Text) -> Int",
  "Core.Text.utf8_byte_len": "fn(Text) -> Int",
  "Core.Text.scalar_count": "fn(Text) -> Int",
  "Core.Text.compare_scalar": "fn(Text, Text) -> Int",
  "Core.Text.compare_utf16": "fn(Text, Text) -> Int",
  "Core.Text.trim": "fn(Text) -> Text",
  "Core.Text.trim_start": "fn(Text) -> Text",
  "Core.Text.trim_end": "fn(Text) -> Text",
  "Core.Text.split": "fn(Text, Text) -> Array(Text)",
  "Core.Text.split_once": "fn(Text, Text) -> Option((Text, Text))",
  "Core.Text.lines": "fn(Text) -> Array(Text)",
  "Core.Text.join": "fn(Array(Text), Text) -> Text",
  "Core.Text.contains": "fn(Text, Text) -> Bool",
  "Core.Text.starts_with": "fn(Text, Text) -> Bool",
  "Core.Text.ends_with": "fn(Text, Text) -> Bool",
  "Core.Text.replace_all": "fn(Text, Text, Text) -> Text",
  "Core.Text.repeat": "fn(Text, Int) -> Text",
  "Core.Text.has_whitespace": "fn(Text) -> Bool",
  "Core.Text.to_lower_ascii": "fn(Text) -> Text",
  "Core.Text.to_upper_ascii": "fn(Text) -> Text",
  "Core.Text.scalars": "fn(Text) -> Array(Int)",
  "Core.Text.from_scalars": "fn(Array(Int)) -> Text",
  "Core.Text.slice_utf16": "fn(Text, Int, Int) -> Option(Text)",
  "Core.Text.index_of_utf16": "fn(Text, Text) -> Option(Int)",
  "Core.Text.pad_start_scalars": "fn(Text, Int, Text) -> Text",
  "Core.Int.MIN": "const Int = -9007199254740991",
  "Core.Int.MAX": "const Int = 9007199254740991",
  "Core.Int.div_euclid": "fn(Int, Int) -> Int",
  "Core.Int.rem_euclid": "fn(Int, Int) -> Int",
  "Core.Int.abs": "fn(Int) -> Int",
  "Core.Int.min": "fn(Int, Int) -> Int",
  "Core.Int.max": "fn(Int, Int) -> Int",
  "Core.Int.clamp": "fn(Int, Int, Int) -> Int",
  "Core.Int.parse": "fn(Text) -> Option(Int)",
  "Core.Int.to_text": "fn(Int) -> Text",
  "Core.Int.pow": "fn(Int, Int) -> Int",
  "Core.Int32.MIN": "const Int32 = -2147483648",
  "Core.Int32.MAX": "const Int32 = 2147483647",
  "Core.WrapInt32.MIN": "const WrapInt32 = -2147483648",
  "Core.WrapInt32.MAX": "const WrapInt32 = 2147483647",
  "Core.WrapInt32.from_int": "fn(Int) -> WrapInt32",
  "Core.WrapInt32.to_int": "fn(WrapInt32) -> Int",
  "Core.WrapInt32.not": "fn(WrapInt32) -> WrapInt32",
  "Core.WrapInt32.and": "fn(WrapInt32, WrapInt32) -> WrapInt32",
  "Core.WrapInt32.or": "fn(WrapInt32, WrapInt32) -> WrapInt32",
  "Core.WrapInt32.xor": "fn(WrapInt32, WrapInt32) -> WrapInt32",
  "Core.WrapInt32.shl": "fn(WrapInt32, Int) -> WrapInt32",
  "Core.WrapInt32.shr": "fn(WrapInt32, Int) -> WrapInt32",
  "Core.WrapInt32.ushr": "fn(WrapInt32, Int) -> WrapInt32",
  "Core.Float64.total_cmp": "fn(Float64, Float64) -> Int",
  "Core.Decimal.mul_int": "fn(Decimal53(s), Int) -> Decimal53(s)",
  "Core.Decimal.mul": "fn(Decimal53(s1), Decimal53(s2), to: Scale, round: RoundingMode) -> Decimal53(Scale)",
  "Core.Decimal.div": "fn(Decimal53(s1), divisor: Decimal53(s2), to: Scale, round: RoundingMode) -> Decimal53(Scale)",
  "Core.Decimal.decimal_string_schema": "fn(scale: Int) -> Schema(Decimal53(scale))",
  "Core.Decimal.parse": "fn(Text, Int) -> Option(Decimal53(s))",
  "Core.Decimal.to_text": "fn(Decimal53(s)) -> Text",
  "Core.Decimal.abs": "fn(Decimal53(s)) -> Decimal53(s)",
  "Core.Decimal.min": "fn(Decimal53(s), Decimal53(s)) -> Decimal53(s)",
  "Core.Decimal.max": "fn(Decimal53(s), Decimal53(s)) -> Decimal53(s)",
  "Core.Decimal.compare": "fn(Decimal53(s), Decimal53(s)) -> Int",
  "Core.Array.MAX_LEN": "const Int = 4294967295",
  "Core.Array.len": "fn(Array(a)) -> Int",
  "Core.Array.get": "fn(Array(a), Int) -> a",
  "Core.Array.set": "fn(Array(a), Int, value: a) -> Array(a)",
  "Core.Array.push": "fn(Array(a), value: a) -> Array(a)",
  "Core.Array.concat": "fn(Array(a), Array(a)) -> Array(a)",
  "Core.Array.slice": "fn(Array(a), start: Int, end: Int) -> Array(a)",
  "Core.Array.contains": "fn(Array(a), a) -> Bool",
  "Core.Array.map": "fn(Array(a), fn(a) -> b) -> Array(b)",
  "Core.Array.try_map": "fn(Array(a), fn(a) -> b fails E) -> Array(b) fails E",
  "Core.Array.map_seq_async": "fn(Array(a), fn(a) -> b uses { Async }) -> Array(b) uses { Async }",
  "Core.Array.map_par_async": "fn(Array(a), Int, fn(a) -> b uses { Async }) -> Array(b) uses { Async }",
  "Core.Array.fold": "fn(Array(a), init: b, step: fn(b, a) -> b) -> b",
  "Core.Array.sum_by": "contract fn(Array(a), fn(a) -> Int) -> Int",
  "Core.Array.prefix_sum_by": "contract fn(Array(a), Int, fn(a) -> Int) -> Int",
  "Core.Array.all": "fn(Array(a), fn(a) -> Bool) -> Bool",
  "Core.Array.count_by": "fn(Array(a), fn(a) -> Bool) -> Int",
  "Core.Array.build": "fn(fn(ArrayBuilder(r, a)) -> Unit) -> Array(a)",
  "Core.Array.filter": "fn(Array(a), fn(a) -> Bool) -> Array(a)",
  "Core.Array.filter_map": "fn(Array(a), fn(a) -> Option(b)) -> Array(b)",
  "Core.Array.flat_map": "fn(Array(a), fn(a) -> Array(b)) -> Array(b)",
  "Core.Array.find": "fn(Array(a), fn(a) -> Bool) -> Option(a)",
  "Core.Array.find_index": "fn(Array(a), fn(a) -> Bool) -> Option(Int)",
  "Core.Array.any": "fn(Array(a), fn(a) -> Bool) -> Bool",
  "Core.Array.index_of": "fn(Array(a), a) -> Option(Int)",
  "Core.Array.first": "fn(Array(a)) -> Option(a)",
  "Core.Array.last": "fn(Array(a)) -> Option(a)",
  "Core.Array.take": "fn(Array(a), Int) -> Array(a)",
  "Core.Array.drop": "fn(Array(a), Int) -> Array(a)",
  "Core.Array.reverse": "fn(Array(a)) -> Array(a)",
  "Core.Array.sort_by": "fn(Array(a), fn(a) -> k) -> Array(a)",
  "Core.Array.zip": "fn(Array(a), Array(b)) -> Array((a, b))",
  "Core.Array.dedupe_by": "fn(Array(a), fn(a) -> k) -> Array(a)",
  "Core.Array.partition": "fn(Array(a), fn(a) -> Bool) -> (Array(a), Array(a))",
  "Core.Array.group_by": "fn(Array(a), fn(a) -> k) -> Array((k, Array(a)))",
  "Core.Array.is_permutation_of": "fn(Array(a), Array(a)) -> Bool",
  "Core.ArrayBuilder.push": "fn(ArrayBuilder(r, a), a) -> Unit",
  "Core.ArrayBuilder.len": "fn(ArrayBuilder(r, a)) -> Int",
  "Core.Outcome.attempt": "fn(fn() -> a fails E) -> Outcome(a, E)",
  "Scope.spawn": "fn(Scope(r), fn() -> a uses { Async }) -> Task(r, a) uses { Async }",
  "Scope.on_abort": "fn(Scope(r), fn() -> Unit) -> Unit",
  "Scope.on_exit": "fn(Scope(r), fn() -> Unit) -> Unit",
  "Scope.on_exit_cause": "fn(Scope(r), fn(ExitCause) -> Unit) -> Unit",
  "Scope.sleep": "fn(Int) -> Unit uses { Async }",
  "Scope.timeout": "fn(Int, fn() -> a uses { Async }) -> Option(a) uses { Async }",
  "Scope.step_read": "fn(Text, fn() -> a) -> a uses { Async }",
  "Scope.step_write": "fn(Text, fn() -> a) -> a uses { Async, Write }",
  "Task.join": "fn(Task(r, a)) -> a uses { Async }",
  "Schedule.retry": "fn(Int, fn() -> a fails E) -> a fails E",
  "Ref.new": "fn(a) -> Ref(a)",
  "Ref.get": "fn(Ref(a)) -> a",
  "Ref.set": "fn(Ref(a), a) -> Unit",
  "Assert.that": "fn(Bool, Text) -> Unit",
  "Secret.wrap": "fn(a) -> Secret(a)",
  "Secret.expose": "fn(Secret(a)) -> a",
  "Debug.show": "fn(a) -> Text",
  "Json.decode_string": "fn(Text, Schema(a)) -> Outcome(a, DecodeError)",
  "Sql.query": "fn(StaticText, Array(SqlParam)) -> SqlQuery",
  "Html.trusted": "fn(StaticText) -> TrustedHtml",
  "Shell.arg": "fn(StaticText) -> ShellArg",
  "Url.parse_literal": "fn(StaticText) -> Url",
  "Url.parse": "fn(Text) -> Option(Url)",
  "ClassList.of": "fn(StaticText) -> ClassList",
  "ClassList.from": "fn(Array(Text)) -> ClassList",
  "ClassList.join": "fn(ClassList, ClassList) -> ClassList",
  "View.fragment": "fn(Array(View(m))) -> View(m)",
  "View.map": "fn(View(a), fn(a) -> b) -> View(b)",
  "View.empty": "const View(Never)",
  "ImgAlt.Description": "ctor(Text) -> ImgAlt",
  "with_scope": "special fn(fn(Scope(r)) -> a uses { Async }) -> a uses { Async }",
  "with_layer": "special fn(Layer, fn() -> a) -> a",
  "text": "special fn(Text) -> View(Never)",
  "use_lemma": "contract special fn(LemmaCall) -> Unit",
};

interface PackageMetadata {
  name: string;
  kind: "package" | "tool";
  category: string;
  realm: "shared" | "server" | "cli";
  summary: string;
  keywords: string;
  related: string;
}

const PACKAGE_META: Record<string, PackageMetadata> = {
  "taut-ui-kit": {
    name: "taut-ui-kit",
    kind: "package",
    category: "UI, Browser & Local-First",
    realm: "shared",
    summary: "2026 Baseline <dialog closedby=any>, popover, commandfor, and Z3-proved Dialog/Menu/Popover/Tabs/Toast statecharts (0 B React)",
    keywords: "ui,modal,dialog,dropdown,menu,popover,tabs,toast,radix,overlay,a11y",
    related: "topic.browser,topic.packages,recipe.packages",
  },
  "taut-local": {
    name: "taut-local",
    kind: "package",
    category: "UI, Browser & Local-First",
    realm: "shared",
    summary: "Offline-first transactional outbox, merge/reconcile surviving ITP eviction, and bfcache-safe multi-tab leader deduplication",
    keywords: "offline,sync,outbox,multi-tab,locks,bfcache,itp,eviction,local-first",
    related: "Std.Ui.Storage.LocalState,runtime.storage,topic.browser,recipe.offline",
  },
  "taut-intl": {
    name: "taut-intl",
    kind: "package",
    category: "UI, Browser & Local-First",
    realm: "shared",
    summary: "BCP-47 locale, IANA timezone & ISO-4217 currency validation with capability-scoped LiveIntl and deterministic SimIntl",
    keywords: "i18n,intl,locale,timezone,currency,plural,formatting,collator",
    related: "pkg.taut-money,topic.packages,topic.testing",
  },
  "taut-money": {
    name: "taut-money",
    kind: "package",
    category: "Data, SQL & Money",
    realm: "shared",
    summary: "Z3-proved penny-conserving even/weighted monetary splits (Hamilton largest-remainder), double-entry ledger, Wasm/C99/JS kernel",
    keywords: "money,currency,cents,allocation,split,ledger,accounting,tax,discount,decimal",
    related: "Core.Decimal.mul,topic.packages,recipe.packages",
  },
  "taut-sql-pg": {
    name: "taut-sql-pg",
    kind: "package",
    category: "Data, SQL & Money",
    realm: "server",
    summary: "Async PostgreSQL Std.SqlAsync.AsyncDb driver (LivePg + deterministic SimPg), read-only SQL lexer, and transactional outbox",
    keywords: "postgres,postgresql,pg,sql,database,asyncdb,simpg,outbox,transactions",
    related: "Std.SqlAsync.AsyncDb,Std.Outbox.OutboxRecord,topic.packages",
  },
  "taut-sql-check": {
    name: "taut-sql-check",
    kind: "package",
    category: "Data, SQL & Money",
    realm: "cli",
    summary: "Honest external SQLite DDL & query verifier (bun:sqlite/node:sqlite) with Sql.when branch enumeration and nullability analysis",
    keywords: "sqlite,sql,ddl,migrations,verifier,query,nullability,check",
    related: "Std.Sql.Db,cmd.check,topic.testing,recipe.packages",
  },
  "taut-ws": {
    name: "taut-ws",
    kind: "package",
    category: "Networking, Edge & Scheduling",
    realm: "shared",
    summary: "Typed schema-validated WebSockets separating Scope(r) long-lived sockets from Durable Object hibernatable sockets",
    keywords: "websocket,ws,realtime,streaming,durable-objects,hibernation,protocol",
    related: "topic.http,topic.packages",
  },
  "taut-edge": {
    name: "taut-edge",
    kind: "package",
    category: "Networking, Edge & Scheduling",
    realm: "shared",
    summary: "103 Early Hints, Cache-Tag/Surrogate-Key, fail-closed Speculation-Rules, and causal read-after-write adapters (LSN/D1/LiteFS)",
    keywords: "edge,cache,cdn,early-hints,speculation-rules,causal,lsn,d1,litefs",
    related: "Std.Ui.Ssr.derive_cache_policy,topic.ssr,topic.packages",
  },
  "taut-cron": {
    name: "taut-cron",
    kind: "package",
    category: "Networking, Edge & Scheduling",
    realm: "shared",
    summary: "Z3-proved 5-field Vixie cron parser/scheduler, fencing-token leader leases, and deterministic --sim runner",
    keywords: "cron,schedule,timer,lease,leader,fencing,jobs,recurring",
    related: "Std.Schedule.Schedule,topic.testing,topic.packages",
  },
  "taut-otel": {
    name: "taut-otel",
    kind: "package",
    category: "Observability & Error Reporting",
    realm: "shared",
    summary: "Zero-dependency OTLP/HTTP JSON v1 telemetry split across shared/client/server realms with fail-closed relay caps",
    keywords: "otel,opentelemetry,otlp,traces,logs,telemetry,observability",
    related: "Std.Trace.SpanContext,Std.Log.LogLevel,topic.packages",
  },
  "taut-prom": {
    name: "taut-prom",
    kind: "package",
    category: "Observability & Error Reporting",
    realm: "server",
    summary: "Prometheus 0.0.4 & OpenMetrics 1.0 text exposition from Std.Metrics snapshots, PoolStats, and CacheStats",
    keywords: "prometheus,openmetrics,metrics,scraping,observability,counters,histograms",
    related: "Std.Metrics.Metrics,topic.packages",
  },
  "taut-errors": {
    name: "taut-errors",
    kind: "package",
    category: "Observability & Error Reporting",
    realm: "server",
    summary: "Server-only structured ExitCause defect reporting with Source Map v3 Base64-VLQ .tt stack resolution",
    keywords: "errors,defects,sourcemap,vlq,stacktrace,reporting,sentry,exitcause",
    related: "topic.packages,topic.audit",
  },
  "taut-ai": {
    name: "taut-ai",
    kind: "package",
    category: "AI Agents & MCP",
    realm: "shared",
    summary: "Capability-sandboxed AI agent guardrails, Z3-proved approval/budget machines, opaque permits, and deterministic SimLanguageModel",
    keywords: "ai,llm,agents,guardrails,permits,budget,approval,simlanguagemodel",
    related: "pkg.taut-mcp,topic.testing,topic.packages",
  },
  "taut-mcp": {
    name: "taut-mcp",
    kind: "package",
    category: "AI Agents & MCP",
    realm: "server",
    summary: "Typed, schema-validated Model Context Protocol (MCP) JSON-RPC 2.0 servers and clients (depends on taut-ai)",
    keywords: "mcp,json-rpc,protocol,tools,agents,ai,server,client",
    related: "pkg.taut-ai,tool.taut-devtools,topic.packages",
  },
  "taut-cli": {
    name: "taut-cli",
    kind: "package",
    category: "CLI, OS, Parsing & Testing",
    realm: "shared",
    summary: "Declarative typed CLI arguments, flags, subcommands, deterministic --help, and Levenshtein typo suggestions",
    keywords: "cli,args,flags,subcommands,help,parser,terminal",
    related: "topic.packages",
  },
  "taut-os": {
    name: "taut-os",
    kind: "package",
    category: "CLI, OS, Parsing & Testing",
    realm: "server",
    summary: "Capability-scoped RootDir-jailed filesystem, KV store, Z3-proved lexical path validation, process runner, and --sim layers",
    keywords: "os,fs,filesystem,path,kv,process,sandbox,rootdir,traversal",
    related: "topic.testing,topic.packages",
  },
  "taut-regex": {
    name: "taut-regex",
    kind: "package",
    category: "CLI, OS, Parsing & Testing",
    realm: "shared",
    summary: "Guaranteed linear-time O(n*m) Thompson two-list NFA regular expression engine (zero ReDoS, identical JS + C99)",
    keywords: "regex,regexp,nfa,thompson,pattern,redos,matching,text",
    related: "Core.Text.contains,topic.packages",
  },
  "taut-prop": {
    name: "taut-prop",
    kind: "package",
    category: "CLI, OS, Parsing & Testing",
    realm: "shared",
    summary: "Schema-driven deterministic property testing, type-directed shrinking, and Z3 boundary/inhabitation witness seeding",
    keywords: "property,testing,fuzz,quickcheck,shrinking,generators,z3,witness",
    related: "cmd.test,cmd.mutate-spec,topic.testing,topic.packages",
  },
  "taut-dts-gen": {
    name: "taut-dts-gen",
    kind: "package",
    category: "CLI, OS, Parsing & Testing",
    realm: "cli",
    summary: "Zero-dependency CLI & library generating strict zero-any TypeScript .d.ts files directly from .tt modules",
    keywords: "typescript,dts,types,declarations,abi,interop",
    related: "cmd.build,topic.packages",
  },
  "taut-devtools": {
    name: "taut-devtools",
    kind: "tool",
    category: "Standalone JS Tools",
    realm: "cli",
    summary: "Zero-React MCP JSON-RPC 2.0 server (taut_discover, taut_docs, taut_query, audit) and Trace Inspector",
    keywords: "devtools,mcp,inspector,trace,audit,discover,server,cli",
    related: "cmd.tool,cmd.docs,cmd.audit,topic.audit,recipe.packages",
  },
  "taut-import-openapi": {
    name: "taut-import-openapi",
    kind: "tool",
    category: "Standalone JS Tools",
    realm: "cli",
    summary: "Zero-dependency OpenAPI 3.1 and GraphQL -> clean .tt Std.Http client code generators",
    keywords: "openapi,swagger,graphql,codegen,import,client,http",
    related: "cmd.tool,cmd.openapi,topic.http,recipe.packages",
  },
};

function utf8LexCompare(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function sha256Hex(buf: Uint8Array | string): string {
  return createHash("sha256").update(buf).digest("hex");
}

function sanitizeTsvCell(s: string): string {
  return s.replace(/[\t\r\n]+/g, " ").replace(/\s{2,}/g, " ").trim();
}

function walkFiles(dir: string, predicate: (rel: string) => boolean): string[] {
  const out: string[] = [];
  const rec = (cur: string): void => {
    const entries = readdirSync(cur, { withFileTypes: true });
    entries.sort((a, b) => utf8LexCompare(a.name, b.name));
    for (const ent of entries) {
      if (ent.name === "." || ent.name === ".." || ent.name === ".DS_Store") continue;
      const abs = join(cur, ent.name);
      const rel = relative(dir, abs).split("\\").join("/");
      if (ent.isDirectory()) {
        rec(abs);
      } else if (ent.isFile() && predicate(rel)) {
        out.push(rel);
      }
    }
  };
  if (existsSync(dir)) rec(dir);
  out.sort(utf8LexCompare);
  return out;
}

// ---------------------------------------------------------------------------
// 1. Parse all 134 intrinsics from compiler/pkg/taut_core/src/intrinsics.blood
// ---------------------------------------------------------------------------
function parseIntrinsics(): ParsedIntrinsic[] {
  const src = readFileSync(
    join(REPO_ROOT, "compiler/pkg/taut_core/src/intrinsics.blood"),
    "utf8",
  );
  const countMatch = src.match(/pub const INTRINSIC_COUNT:\s*u64\s*=\s*(\d+)u64/);
  if (!countMatch) {
    throw new Error("Could not find INTRINSIC_COUNT in intrinsics.blood");
  }
  const expectedCount = Number(countMatch[1]);

  const rows: ParsedIntrinsic[] = [];
  const re =
    /IntrinsicId\.([A-Za-z0-9_]+)\s*=>\s*mk_entry\(\s*id,\s*"([^"]*)",\s*"([^"]*)",\s*IntrinsicKind\.([A-Za-z]+),\s*(\d+)u32,\s*([^,]+),\s*(true|false),\s*TrustModel\.([A-Za-z]+),\s*(TrustTier\.[A-Za-z]+(?:\("[^"]*"\))?),\s*(true|false),\s*"([^"]*)",\s*"((?:[^"\\]|\\.)*)"\s*\)/g;

  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    rows.push({
      variant: m[1],
      module: m[2],
      name: m[3],
      kind: m[4],
      arity: Number(m[5]),
      uses_flags: m[6].trim(),
      contract_only: m[7] === "true",
      trust_tier: m[9],
      c99_supported: m[10] === "true",
      doc: m[12].replace(/\\"/g, '"').replace(/\\\\/g, "\\"),
    });
  }

  if (rows.length !== expectedCount) {
    throw new Error(
      `Intrinsic count mismatch: parsed ${rows.length}, expected INTRINSIC_COUNT=${expectedCount}`,
    );
  }
  return rows;
}

function intrinsicCanonicalId(intr: ParsedIntrinsic): string {
  if (!intr.module) return intr.name;
  if (CORE_INTRINSIC_MODULES.has(intr.module)) {
    return `Core.${intr.module}.${intr.name}`;
  }
  return `${intr.module}.${intr.name}`;
}

function intrinsicRealm(intr: ParsedIntrinsic): "shared" | "server" {
  if (intr.module === "Sql" || intr.module === "Shell") return "server";
  return "shared";
}

function intrinsicImport(intr: ParsedIntrinsic): string {
  if (!intr.module) return "(built-in special form)";
  if (CORE_INTRINSIC_MODULES.has(intr.module)) return `import Core.${intr.module}`;
  return `(built-in ${intr.module})`;
}

// ---------------------------------------------------------------------------
// 2. Parse HTML5 / SVG closed registry counts from html_registry.blood
// ---------------------------------------------------------------------------
function parseHtmlRegistryCounts(): { htmlElems: number; svgElems: number; events: number } {
  const src = readFileSync(
    join(REPO_ROOT, "compiler/pkg/taut_core/src/html_registry.blood"),
    "utf8",
  );
  const htmlSet = new Set<string>();
  const svgSet = new Set<string>();
  const eventSet = new Set<string>();

  const elemFnMatch = src.match(/pub fn lookup_html_elem[\s\S]*?^\}/m);
  if (elemFnMatch) {
    const body = elemFnMatch[0];
    const blocks = body.split("if ");
    for (const blk of blocks.slice(1)) {
      const isSvg = blk.includes("ElemMode.Svg");
      const target = isSvg ? svgSet : htmlSet;
      for (const pm of blk.matchAll(/in_pipe_list\(name,\s*"\|([^"]+)\|"\)/g)) {
        for (const tag of pm[1].split("|")) if (tag) target.add(tag);
      }
      for (const eqm of blk.matchAll(/name\s*==\s*"([a-z0-9]+)"/g)) {
        target.add(eqm[1]);
      }
    }
  }

  const evFnMatch = src.match(/pub fn lookup_html_event[\s\S]*?^\}/m);
  if (evFnMatch) {
    const body = evFnMatch[0];
    for (const pm of body.matchAll(/in_pipe_list\(attr_lower,\s*"\|([^"]+)\|"\)/g)) {
      for (const ev of pm[1].split("|")) if (ev) eventSet.add(ev);
    }
    for (const eqm of body.matchAll(/attr_lower\s*==\s*"([a-z0-9_]+)"/g)) {
      eventSet.add(eqm[1]);
    }
  }

  return { htmlElems: htmlSet.size, svgElems: svgSet.size, events: eventSet.size };
}

// ---------------------------------------------------------------------------
// 3. Parse multiline public declarations from .tt files (std/ and packages/)
// ---------------------------------------------------------------------------
function extractTtDecls(
  absPath: string,
  relPath: string,
  pkgName: string | null,
): { module: string; level: string; realm: "shared" | "client" | "server"; decls: ParsedDecl[] } {
  const src = readFileSync(absPath, "utf8");
  const lines = src.split(/\r?\n/);

  let modName = "";
  let level = "L1";
  let realm: "shared" | "client" | "server" = "shared";
  for (const line of lines.slice(0, 40)) {
    const mm = line.match(/^module\s+([A-Za-z0-9_.]+)/);
    if (mm) modName = mm[1];
    const lm = line.match(/^level\s+(L[0-3])/);
    if (lm) level = lm[1];
    const rm = line.match(/^realm\s+(shared|client|server)/);
    if (rm) realm = rm[1] as "shared" | "client" | "server";
  }

  const decls: ParsedDecl[] = [];
  const pubHeaderRe =
    /^pub\s+(export\s+fn|remote\s+fn|export\s+machine|export\s+app|opaque\s+type|fn|view|struct|type|error|domain|cap|layer|machine|app|auth|spec|proof|let|const)\s+([A-Za-z_][A-Za-z0-9_]*)/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const hm = line.match(pubHeaderRe);
    if (!hm) continue;

    const declKind = hm[1].replace(/\s+/g, " ");
    const name = hm[2];

    // Collect preceding doc comments (skipping @annotations immediately above pub)
    let cIdx = i - 1;
    while (cIdx >= 0 && lines[cIdx].trim().startsWith("@")) {
      cIdx--;
    }
    const commentLines: string[] = [];
    while (cIdx >= 0 && lines[cIdx].trim().startsWith("--")) {
      const txt = lines[cIdx].trim().replace(/^--+\s*/, "");
      if (txt && !/^[-=]{4,}$/.test(txt)) {
        commentLines.unshift(txt);
      }
      cIdx--;
    }
    const summary =
      commentLines.length > 0
        ? sanitizeTsvCell(commentLines.slice(0, 2).join(" ")).slice(0, 180)
        : `${declKind} ${modName}.${name}`;

    // Collect multiline signature cleanly
    const sigParts: string[] = [];
    if (
      declKind === "fn" ||
      declKind === "export fn" ||
      declKind === "remote fn" ||
      declKind === "view"
    ) {
      let parenDepth = 0;
      for (let j = i; j < lines.length && j < i + 30; j++) {
        const raw = lines[j];
        const trimmed = raw.trim();
        if (j > i && trimmed === "") break;
        if (
          j > i &&
          parenDepth <= 0 &&
          /^(requires|ensures|decreases|invariant)\b/.test(trimmed)
        ) {
          break;
        }
        // Check for `=` body start at parenDepth === 0
        let stopLine = false;
        let cutIdx = raw.length;
        let d = parenDepth;
        for (let k = 0; k < raw.length; k++) {
          const ch = raw[k];
          if (ch === "(") d++;
          else if (ch === ")") d = Math.max(0, d - 1);
          else if (ch === "=" && d === 0) {
            const prev = k > 0 ? raw[k - 1] : " ";
            const next = k + 1 < raw.length ? raw[k + 1] : " ";
            if (prev !== "=" && prev !== "!" && prev !== "<" && prev !== ">" && next !== "=" && next !== ">") {
              cutIdx = k;
              stopLine = true;
              break;
            }
          }
        }
        const piece = raw.slice(0, cutIdx).trim();
        if (piece) sigParts.push(piece);
        parenDepth = d;
        if (stopLine) break;
        // Single-line header ending before body on next line starting with `=`
        if (parenDepth === 0 && j + 1 < lines.length && lines[j + 1].trim().startsWith("=")) {
          break;
        }
      }
    } else if (declKind === "type" || declKind === "error") {
      sigParts.push(line.trim());
      for (let j = i + 1; j < lines.length && j < i + 16; j++) {
        const trimmed = lines[j].trim();
        if (trimmed.startsWith("|")) {
          sigParts.push(trimmed);
        } else {
          break;
        }
      }
    } else if (declKind === "struct") {
      let braceDepth = 0;
      for (let j = i; j < lines.length && j < i + 20; j++) {
        const trimmed = lines[j].trim();
        if (!trimmed || trimmed.startsWith("--")) continue;
        sigParts.push(trimmed);
        for (const ch of trimmed) {
          if (ch === "{") braceDepth++;
          else if (ch === "}") braceDepth--;
        }
        if (braceDepth <= 0 && sigParts.join(" ").includes("{")) break;
      }
    } else {
      sigParts.push(line.trim().replace(/\s*\{\s*$/, ""));
    }

    let sig = sanitizeTsvCell(sigParts.join(" "))
      .replace(/\(\s+/g, "(")
      .replace(/\s+\)/g, ")")
      .replace(/,\s*\)/g, ")")
      .replace(/\{\s+/g, "{ ")
      .replace(/\s+\}/g, " }");
    if (sig.length > 220) {
      sig = `${sig.slice(0, 217)}...`;
    }

    decls.push({
      module: modName,
      level,
      realm,
      declKind,
      name,
      signature: sig,
      summary,
      relPath,
      pkgName,
    });
  }

  return { module: modName, level, realm, decls };
}

// ---------------------------------------------------------------------------
// 4. Parse runtime .d.ts signatures for runtime.sig & host index entries
// ---------------------------------------------------------------------------
function parseRuntimeDtsSignatures(unitId: string): Map<string, string> {
  const sigs = new Map<string, string>();
  const dtsName = unitId === "core" ? "_taut_runtime.d.ts" : `_taut_${unitId}.d.ts`;
  const dtsPath = join(REPO_ROOT, "std/runtime", dtsName);
  if (!existsSync(dtsPath)) return sigs;

  const src = readFileSync(dtsPath, "utf8");
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fm = line.match(/^export\s+declare\s+(function|const)\s+([A-Za-z0-9_]+)/);
    if (!fm) continue;
    const exportName = fm[2];
    const parts: string[] = [line.trim()];
    let j = i;
    while (!parts[parts.length - 1].endsWith(";") && j + 1 < lines.length && j < i + 15) {
      j++;
      parts.push(lines[j].trim());
    }
    const collapsed = sanitizeTsvCell(parts.join(" "))
      .replace(/^export\s+declare\s+/, "")
      .replace(/\(\s+/g, "(")
      .replace(/\s+\)/g, ")")
      .replace(/,\s*\)/g, ")")
      .replace(/;$/, "");
    sigs.set(exportName, collapsed);
  }
  return sigs;
}

// ---------------------------------------------------------------------------
// 5. Parse docs/topics.tsv & docs/topics/*.md & docs/aliases.tsv & docs/recipes/*.md
// ---------------------------------------------------------------------------
function loadTopics(): TopicMeta[] {
  const tsvPath = join(REPO_ROOT, "docs/topics.tsv");
  const lines = readFileSync(tsvPath, "utf8").split(/\r?\n/);
  const topics: TopicMeta[] = [];
  for (const line of lines) {
    if (!line.trim() || line.startsWith("#")) continue;
    const cols = line.split("\t");
    if (cols.length !== 4) {
      throw new Error(`Invalid docs/topics.tsv row (expected 4 TAB cols): ${line}`);
    }
    const [id, maxBytesStr, title, summary] = cols;
    const max_bytes = Number(maxBytesStr);
    if (!Number.isInteger(max_bytes) || max_bytes <= 0) {
      throw new Error(`Invalid max_bytes for topic '${id}': ${maxBytesStr}`);
    }
    const mdPath = join(REPO_ROOT, "docs/topics", `${id}.md`);
    if (!existsSync(mdPath)) {
      throw new Error(`Missing topic card file: docs/topics/${id}.md`);
    }
    const content = readFileSync(mdPath, "utf8");
    const actualBytes = Buffer.byteLength(content, "utf8");
    if (actualBytes > max_bytes) {
      throw new Error(
        `Topic '${id}' exceeds byte budget: ${actualBytes} B > ${max_bytes} B (docs/topics/${id}.md)`,
      );
    }
    topics.push({ id, max_bytes, title, summary, content });
  }
  return topics;
}

function loadAliases(): AliasEntry[] {
  const tsvPath = join(REPO_ROOT, "docs/aliases.tsv");
  const lines = readFileSync(tsvPath, "utf8").split(/\r?\n/);
  const aliases: AliasEntry[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    if (!line.trim() || line.startsWith("#")) continue;
    const cols = line.split("\t");
    if (cols.length !== 3) {
      throw new Error(`Invalid docs/aliases.tsv row (expected 3 TAB cols): ${line}`);
    }
    const [alias, targetsCsv, note] = cols;
    if (seen.has(alias)) {
      throw new Error(`Duplicate alias in docs/aliases.tsv: '${alias}'`);
    }
    seen.add(alias);
    const targets = targetsCsv
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    if (targets.length === 0) {
      throw new Error(`Alias '${alias}' has no targets`);
    }
    aliases.push({ alias, targets, note });
  }
  if (aliases.length < 60) {
    throw new Error(`Expected >= 60 curated aliases in docs/aliases.tsv, found ${aliases.length}`);
  }
  return aliases;
}

function loadRecipes(): { id: string; title: string; content: string }[] {
  const dir = join(REPO_ROOT, "docs/recipes");
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort(utf8LexCompare);
  return files.map((file) => {
    const id = file.slice(0, -".md".length);
    const content = readFileSync(join(dir, file), "utf8");
    const firstHeading = content.match(/^#\s+(.+)$/m);
    const title = firstHeading ? firstHeading[1].trim() : `Recipe: ${id}`;
    return { id, title, content };
  });
}

// ---------------------------------------------------------------------------
// 6. Static catalog records: Emitted symbols, CLI commands, NOT SHIPPED
// ---------------------------------------------------------------------------
function buildEmittedEntries(): IndexEntry[] {
  return [
    {
      id: "emitted.viewSsr",
      kind: "emitted",
      status: "shipped",
      realm: "shared",
      summary: "Compiler-emitted Direct-Bytes HTML SSR string function for every pub view <name> (0 B VDOM/React)",
      import_or_cmd: "import { <view>Ssr } from './dist/<Mod>.mjs'",
      signature: "export function <view>Ssr(...args): string",
      keywords: "ssr,html,server rendered html,view,direct bytes,emitted",
      related: "emitted.__tautSsrMeta,runtime.ssr.renderToString,topic.ssr,recipe.ssr",
      file_or_example: "recipes/ssr.md",
    },
    {
      id: "emitted.viewBlock",
      kind: "emitted",
      status: "shipped",
      realm: "client",
      summary: "Compiler-emitted flat monomorphic Direct Block-DOM factory (create/hydrate/patch/destroy) for every pub view <name>; supports in-place SSR hydration via hydrateDirect",
      import_or_cmd: "import { <view>Block } from './dist/<Mod>.mjs'",
      signature: "export function <view>Block(): DomBlock",
      keywords: "dom,block,hydrate,hydration,hydrateDirect,view,client,emitted",
      related: "runtime.hydrate.hydrateDirect,ssr.compiled_hydration,runtime.dom.mountDirect,topic.ssr,recipe.ssr",
      file_or_example: "recipes/ssr.md",
    },
    {
      id: "emitted.__tautSsrMeta",
      kind: "emitted",
      status: "shipped",
      realm: "shared",
      summary: "Compiler-emitted frozen SSR region metadata (Static/Resumable/Eager classification & read masks) on view modules",
      import_or_cmd: "import { __tautSsrMeta } from './dist/<Mod>.mjs'",
      signature: "export const __tautSsrMeta: Readonly<{ module: string; views: Record<string, SsrViewMeta> }>",
      keywords: "ssr,meta,resumability,islands,regions,static,emitted",
      related: "Std.Ui.Ssr.RegionKind,runtime.ssr.wrapResumableRegion,topic.ssr",
      file_or_example: "recipes/ssr.md",
    },
    {
      id: "emitted.__tautHttpRoutes",
      kind: "emitted",
      status: "shipped",
      realm: "server",
      summary: "Compiler-emitted frozen HTTP/SSE route descriptors for pub remote fn implementations (streaming Stream(r,T) routes carry isStream:true)",
      import_or_cmd: "import { __tautHttpRoutes } from './dist/<ServerMod>.mjs'",
      signature: "export const __tautHttpRoutes: readonly HttpRouteDescriptor[]",
      keywords: "http,routes,remote fn,sse,streaming,isStream,server,emitted",
      related: "Std.HttpServer.serve_modules,runtime.http_server.serveModules,emitted.__tautAuthVerifiers,topic.http",
      file_or_example: "recipes/fullstack.md",
    },
    {
      id: "emitted.__tautAuthVerifiers",
      kind: "emitted",
      status: "shipped",
      realm: "server",
      summary: "Compiler-emitted frozen map of @auth_verifier(Policy) verifier functions for HTTP/SSE server routes",
      import_or_cmd: "import { __tautAuthVerifiers } from './dist/<ServerMod>.mjs'",
      signature: "export const __tautAuthVerifiers: Readonly<Record<string, AuthVerifier>>",
      keywords: "auth,verifier,security,principal,http,server,emitted",
      related: "emitted.__tautHttpRoutes,runtime.http_server.createTautHttpServer,topic.http",
      file_or_example: "topics/http.md",
    },
    {
      id: "emitted.__tautSseRoutes",
      kind: "emitted",
      status: "shipped",
      realm: "server",
      summary: "Optional hand-written JS host-module export convention accepted by _taut_http_server.mjs serveModules (NOT emitted by tautc; compiled SSE routes live in __tautHttpRoutes with isStream:true)",
      import_or_cmd: "export const __tautSseRoutes = [ ... ] // hand-written JS host module",
      signature: "export const __tautSseRoutes?: readonly HttpRouteDescriptor[]",
      keywords: "sse,server sent events,routes,host contract,serveModules,hand-written",
      related: "emitted.__tautHttpRoutes,runtime.http_server.serveModules,topic.traps,topic.http",
      file_or_example: "topics/http.md",
    },
    {
      id: "ssr.compiled_hydration",
      kind: "host",
      status: "shipped",
      realm: "client",
      summary: "Compiled-view in-place DOM hydration is SHIPPED: emitted <view>Block (_dom$...) implements .hydrate(...), and hydrateDirect adopts SSR DOM nodes in-place (preserving identity & pre-hydration inputs) with clean zero-duplication fallback on mismatch",
      import_or_cmd: "import { hydrateDirect } from './dist/_taut_hydrate.mjs'; hydrateDirect(rootEl, controller, pageBlock)",
      signature: "hydrateDirect(rootEl, controller, <view>Block, opts?) -> { adoptedInPlace: boolean, destroy() }",
      keywords: "hydration,hydrate,hydrateDirect,ssr,in-place,dom,shipped",
      related: "runtime.hydrate.hydrateDirect,emitted.viewBlock,runtime.hydrate.capturePreHydrationInputs,topic.ssr,recipe.ssr",
      file_or_example: "recipes/ssr.md",
    },
  ];
}

function buildNotShippedEntries(): IndexEntry[] {
  return [
    {
      id: "host.clipboard",
      kind: "host",
      status: "not-shipped",
      realm: "client",
      summary: "Browser Clipboard API (navigator.clipboard) is NOT SHIPPED in std/ 1.0.0; wrap via foreign npm browser host adapter",
      import_or_cmd: "foreign npm './clipboard_host.mjs' as ClipboardRt",
      signature: "NOT SHIPPED (1.0.0) — see recipes/ffi.md for capability-scoped LiveClipboard + SimClipboard",
      keywords: "clipboard,copy,paste,navigator.clipboard,browser,not shipped,ffi",
      related: "topic.traps,topic.ffi,recipe.ffi",
      file_or_example: "recipes/ffi.md",
    },
    {
      id: "host.history",
      kind: "host",
      status: "not-shipped",
      realm: "client",
      summary: "Browser window.history / location has NO .tt wrapper in 1.0.0; wire JS host runtime _taut_router.mjs (createRouter) with pure Std.Ui.Router or foreign npm",
      import_or_cmd: "[build] runtime_units = [\"router\"] -> import { createRouter } from './dist/_taut_router.mjs'",
      signature: "NOT SHIPPED in .tt (1.0.0) — use JS host _taut_router.mjs + Std.Ui.Router",
      keywords: "history,location,window.history,pushstate,popstate,browser,router,not shipped",
      related: "runtime.router.createRouter,Std.Ui.Router.NavState,topic.browser,recipe.router",
      file_or_example: "recipes/router.md",
    },
    {
      id: "host.local_storage",
      kind: "host",
      status: "not-shipped",
      realm: "client",
      summary: "Browser localStorage / sessionStorage has NO .tt wrapper in 1.0.0; wire JS host runtime _taut_storage.mjs (createVersionedStore) with pure Std.Ui.Storage or foreign npm",
      import_or_cmd: "[build] runtime_units = [\"storage\"] -> import { createVersionedStore } from './dist/_taut_storage.mjs'",
      signature: "NOT SHIPPED in .tt (1.0.0) — use JS host _taut_storage.mjs + Std.Ui.Storage",
      keywords: "localstorage,sessionstorage,storage,browser,indexeddb,not shipped",
      related: "runtime.storage.createVersionedStore,Std.Ui.Storage.LocalState,topic.browser,recipe.offline",
      file_or_example: "recipes/offline.md",
    },
    {
      id: "ssr.compiler_resumability",
      kind: "host",
      status: "not-shipped",
      realm: "shared",
      summary: "Compiler-emitted resumability (data-taut-region, moduleRef, lazy chunk splitting) is NOT SHIPPED (1.0.0); wrapResumableRegion/resumeRegions are manual JS runtime helpers only",
      import_or_cmd: "import { wrapResumableRegion } from './dist/_taut_ssr.mjs' // manual JS helper only",
      signature: "NOT SHIPPED in compiler (1.0.0) — runtime-only JS helpers in _taut_ssr.mjs & _taut_hydrate.mjs",
      keywords: "resumability,islands,lazy,data-taut-region,moduleRef,qwik,ssr,not shipped",
      related: "runtime.ssr.wrapResumableRegion,runtime.hydrate.resumeRegions,emitted.__tautSsrMeta,topic.ssr",
      file_or_example: "recipes/ssr.md",
    },
  ];
}

function buildCliCommandEntries(): IndexEntry[] {
  const cmds: [string, string, string, string, string][] = [
    ["init", "tautc init [<dir>] [--template core|async|ui|spa|fullstack] [--agents] [--no-agent-files]", "Scaffold a Taut project with AGENTS.md/CLAUDE.md onboarding", "init,scaffold,template,fullstack,spa,new", "topic.overview,topic.fullstack,recipe.fullstack"],
    ["check", "tautc check [--fix] [--locked] [--emit-sql-manifest <path>] [--json] [<dir>]", "Parse, resolve, typecheck, and enforce realms/effects/sinks", "check,typecheck,lint,fix,sql manifest", "topic.overview,pkg.taut-sql-check"],
    ["verify", "tautc verify [--ci] [--rlimit <N>] [--seed <N>] [--json] [<path>]", "Run deterministic Z3 SMT verification with offline .tmi FP7 caching", "verify,z3,smt,proof,contracts,ci", "topic.verification,cmd.mutate-spec"],
    ["test", "tautc test [--sim] [--dpor] [--shrink] [--faults] [--runtime bun|node] [--json] [<dir>]", "Run inline test blocks or deterministic DPOR+shrinking simulate tests", "test,simulate,dpor,shrink,faults,bun,node", "topic.testing,pkg.taut-prop"],
    ["build", "tautc build [--js|--spa|--c|--native|--wasm] [--verified] [--opt] [--link-runtime] [--runtime-unit <id>] [--out <dir>]", "Compile Taut to ES Modules + .d.mts + _taut_artifacts.json, SPA, C99, native binary, or WebAssembly", "build,compile,js,spa,c99,native,wasm,runtime_units,bundle", "topic.overview,topic.fullstack,topic.ssr"],
    ["run", "tautc run <dir> --fn <Mod.fn> [--args <json>] [--json]", "Execute a Taut function directly via the reference interpreter", "run,exec,interp,eval", "topic.overview"],
    ["fmt", "tautc fmt [--check|--write] [<path>]", "Format Taut .tt source files canonically", "fmt,format,style", "topic.overview"],
    ["audit", "tautc audit [--interactions] [--witnesses] [--filmstrip] [--separated] [--ci --diff <base>] [--json] [<path>]", "Inspect UI interactions, witnesses, filmstrips, wire ABI, and Z3 semantic contract diffs", "audit,interactions,witnesses,filmstrip,separated,diff,ci,review", "topic.audit,cmd.query"],
    ["query", "tautc query [--emitted|--lowered|--cost] <pattern> [--json] [<dir>]", "Search your project declarations (multiline signatures), emitted JS symbols, Core IR, and costs", "query,search,project,emitted,lowered,cost,symbols", "topic.audit,cmd.docs"],
    ["docs", "tautc docs [<id...>|\"<query>\"] [-s <query>] [--kind <k>] [--realm <r>] [--example] [--json]", "Offline Taut capability map, topic cards, stdlib/package/runtime search, and runnable recipes", "docs,help,search,catalog,discover,topics,recipes", "topic.overview,cmd.skill,cmd.tool"],
    ["add", "tautc add <pkg...> [--dry-run] [--json] [--project <dir>]", "Vendor official offline Taut packages into .taut/vendor/ (with transitive deps) and update taut.toml + taut.lock", "add,install,vendor,package,dependencies", "topic.packages,recipe.packages"],
    ["doctor", "tautc doctor [--json]", "Diagnose tautc realpath, pinned std/, share/taut/{catalog,packages,skill}, z3, node, and bun", "doctor,diagnose,health,stdlib,install,path", "topic.overview,topic.traps"],
    ["lock", "tautc lock [--deps|--contracts] [--check] [--json] [<path>]", "Generate or verify taut.lock dependency hashes and contract lockfiles", "lock,lockfile,sha256,deps,contracts", "topic.verification,topic.audit"],
    ["mutate-spec", "tautc mutate-spec [--max-mutants <N>] [--seed <N>] [--json] <path>", "Mutation-test function bodies against Z3 ensures contracts to detect weak specs", "mutate-spec,mutation testing,spec,contracts,z3", "topic.verification,topic.testing"],
    ["import-jsx", "tautc import-jsx [--module <Mod>] [--json] <file.jsx|.tsx>", "Migrate JSX/TSX components into hole-emitting Taut View(M) code", "import-jsx,jsx,tsx,react,migrate,view", "topic.idioms"],
    ["lsp", "tautc lsp [--stdio]", "Start the native Taut Language Server Protocol 3.17 server for editors", "lsp,editor,ide,diagnostics,hover", "topic.overview"],
    ["openapi", "tautc openapi [<dir>]", "Emit an OpenAPI 3.1 JSON specification from pub remote fn declarations", "openapi,swagger,http,api,schema,export", "topic.http,tool.taut-import-openapi"],
    ["spec", "tautc spec --json", "Print machine-readable Taut compiler spec, backends, capabilities, CLI commands, and catalog metadata", "spec,version,backends,capabilities,json", "cmd.docs,cmd.doctor"],
    ["skill", "tautc skill path [--json]", "Print path to installed share/taut/skill/SKILL.md and agent install instructions", "skill,agent,claude,codex,cursor,antigravity", "cmd.docs,topic.overview"],
    ["tool", "tautc tool path <taut-devtools|taut-import-openapi> [--json]", "Print path to bundled standalone JS CLI tools", "tool,devtools,mcp,openapi,graphql", "tool.taut-devtools,tool.taut-import-openapi,recipe.packages"],
    ["cache", "tautc cache clean [<dir>] [--json]", "Clean incremental build and verification caches", "cache,clean,reset", "topic.overview"],
  ];

  return cmds.map(([name, usage, summary, keywords, related]) => ({
    id: `cmd.${name}`,
    kind: "cmd",
    status: "shipped",
    realm: "cli",
    summary,
    import_or_cmd: usage,
    signature: usage,
    keywords,
    related,
    file_or_example: "topics/overview.md",
  }));
}

// ---------------------------------------------------------------------------
// 7. Build SKILL.md, *.sig grep indexes, and CAPABILITIES.md
// ---------------------------------------------------------------------------
function buildSkillMd(counts: Record<string, number>, topics: TopicMeta[]): string {
  const topicLines = topics
    .map((t) => `- \`tautc docs ${t.id}\` — ${t.summary}`)
    .join("\n");

  const md = `---
name: taut
description: Author, verify, test, audit, and ship Taut applications (Z3-verified L0-L3 language compiling to boundary-safe JS/ESM, SPA, C99, native, and Wasm).
---

# Taut Engineering Skill

## Cold-Start Rule (NEVER GUESS)
Before writing helper functions, adding npm dependencies, or claiming Taut lacks a feature:
1. Run \`tautc docs "<task or keyword>"\` (or \`tautc docs -s "<query>"\`) to search the offline catalog (${counts.intrinsics} intrinsics, ${counts.std_decls} stdlib decls, ${counts.packages} official packages, ${counts.tools} JS tools, ${counts.runtime_units} runtime units).
2. Check your own project declarations and emitted JS symbols with \`tautc query <pattern>\` and \`tautc query --emitted\`.
3. Only an explicit \`NOT SHIPPED\` result (such as \`host.clipboard\`) means a capability is absent — and its entry links the exact \`foreign npm\` recipe.
4. For fast offline symbol grepping, inspect sibling indexes in this skill directory:
   - \`std.sig\` (${counts.intrinsics + counts.std_decls} Core/Std signatures)
   - \`pkg.sig\` (${counts.pkg_decls} official package signatures across ${counts.packages} packages)
   - \`runtime.sig\` (${counts.runtime_units} runtime units & host/compiler/sim exports)

## Edit / Verify / Ship Loop
\`\`\`sh
tautc check                              # parse, resolve, typecheck, realm & sink checks
tautc verify --ci                        # Z3 SMT contracts + offline .tmi FP7 proof cache
tautc test                               # unit tests (add --sim --dpor --shrink for simulate)
tautc build --js --verified --opt        # emit dist/*.mjs + .d.mts + dist/_taut_artifacts.json
tautc audit --ci --diff main             # verify contracts not weakened & wire ABI intact
\`\`\`

## Write | Not Table (TS / JS / React / Rust -> Taut)
| Write (Taut) | Not (TS / JS / Rust) |
|---|---|
| \`Array.len(xs)\` | \`xs.length\` / \`Array.size(xs)\` |
| \`Array.push(xs, value: x)\` | \`xs.push(x)\` |
| \`Array.set(xs, i, value: x)\` | \`xs[i] = x\` |
| \`Array.fold(xs, init: 0, step: fn(a, x) => ...)\` | \`xs.reduce(...)\` |
| \`Array.find_index(xs, p)\` / \`Array.contains(xs, x)\` | \`xs.findIndex(p)\` / \`xs.includes(x)\` |
| \`Text.utf16_len(s)\` / \`Text.scalar_count(s)\` | \`s.length\` / \`Text.len(s)\` |
| \`a ++ b\` | \`a + b\` (strings) |
| \`f(x).await\` | \`await f(x)\` |
| \`Decimal.mul(a, b, to: 2, round: HalfEven)\` | float \`*\` on money |
| \`input(kind: "text", input_mode: "decimal", ...)\` | \`<input type="number">\` |
| \`table() { tbody() { tr() { ... } } }\` | \`table() { tr() { ... } }\` |
| \`machine\` + \`View(Msg)\` | \`useState\` / \`useEffect\` |
| \`ClassList.of("btn")\` + \`style_vars\` | raw \`style\` / \`innerHTML\` |

## Full-Stack Map (\`tautc init --template fullstack\`)
- **Domain** (\`L3 shared\`): \`domain\` bounds, \`opaque\` types, struct \`invariant\`s, pure math
- **Machine** (\`L3 shared\`): split-channel \`machine\` (\`ui_msg\`, \`server_msg\`, \`cmd\`, \`on_ui\`, \`on_server\`)
- **Api** (\`L1 shared\`): \`pub auth\`, \`pub remote fn\` HTTP/SSE contracts + wire errors
- **Server** (\`L1 server\`): \`@auth_verifier\`, \`remote fn\` handlers (emits \`__tautHttpRoutes\` + \`__tautAuthVerifiers\`)
- **View** (\`L2 shared\`): \`pub view\` (emits \`<view>Ssr\`, \`<view>Block\`, \`__tautSsrMeta\`)
- **Client** (\`L1 client\`): \`pub export app\` + thin JS host (\`_taut_hydrate.mjs\`, \`_taut_router.mjs\`, \`_taut_storage.mjs\`)
- **Materialize host runtimes in \`taut.toml\`:** \`[build] runtime_units = ["ssr", "hydrate", "router", "storage", "http_server"]\`

## Honesty Reminders (Zero Overclaiming!)
- **Compiled-view in-place hydration:** **SHIPPED** — emitted \`<view>Block\` (\`_dom$...\`) implements \`.hydrate(...)\`; \`hydrateDirect(rootEl, controller, pageBlock)\` adopts SSR DOM nodes in-place (preserving node identity & pre-hydration input edits) with clean zero-duplication fallback on mismatch.
- **Compiler resumability:** **NOT SHIPPED** — \`wrapResumableRegion\`/\`resumeRegions\` are manual JS runtime helpers only (no compiler \`data-taut-region\` / lazy chunk emission yet).
- **\`serve_modules\` & SSE:** \`Std.HttpServer.serve_modules\` mounts HTTP/SSE + static/SPA routes only (call \`<view>Ssr\` from JS host glue). Compiled \`Stream(r, T)\` routes live in \`__tautHttpRoutes\` (\`isStream: true\`); \`__tautSseRoutes\` is an optional hand-written JS export.
- **Browser APIs in \`.tt\`:** \`host.clipboard\`, \`host.history\`, and \`host.local_storage\` have NO \`.tt\` wrappers yet — use JS host units (\`_taut_router.mjs\`, \`_taut_storage.mjs\`) or \`foreign npm\` (\`tautc docs recipe.ffi\`).

## Topic Cards (\`tautc docs <topic>\`)
${topicLines}
`;

  const byteLen = Buffer.byteLength(md, "utf8");
  if (byteLen > SKILL_MAX_BYTES) {
    throw new Error(`SKILL.md exceeds 8 KiB budget: ${byteLen} B > ${SKILL_MAX_BYTES} B`);
  }
  return md;
}

function buildCapabilitiesMd(
  counts: Record<string, number>,
  htmlCounts: { htmlElems: number; svgElems: number; events: number },
  runtimeUnits: RuntimeUnitManifest[],
  stdModules: string[],
): string {
  const hostUnits = runtimeUnits
    .filter((u) => !u.is_sim && HOST_RUNTIME_UNITS.has(u.id))
    .map((u) => `\`${u.id}\``)
    .join(", ");
  const compilerUnits = runtimeUnits
    .filter((u) => !u.is_sim && !HOST_RUNTIME_UNITS.has(u.id))
    .map((u) => `\`${u.id}\``)
    .join(", ");
  const simUnits = runtimeUnits
    .filter((u) => u.is_sim)
    .map((u) => `\`${u.id}\``)
    .join(", ");

  const coreMods = stdModules.filter((m) => m.startsWith("Core.")).map((m) => m.slice(5));
  const uiMods = stdModules.filter((m) => m.startsWith("Std.Ui.")).map((m) => m.slice(7));
  const stdOther = stdModules
    .filter((m) => m.startsWith("Std.") && !m.startsWith("Std.Ui."))
    .map((m) => m.slice(4));

  const md = `<!-- AUTO-GENERATED by docs/build_catalog.ts — DO NOT EDIT BY HAND -->
# Taut ${COMPILER_VERSION} Capability Inventory

> Discover everything offline: run \`tautc docs\` (capability map), \`tautc docs "<task>"\` (search), or \`tautc query <pat>\` (your project). Only \`NOT SHIPPED\` means absent.

## 1. Compiler Backends & Verification Surfaces
- **Backends:** Reference interpreter (\`run\`), ES Modules + \`.d.mts\` + VLQ sourcemaps (\`--js\`), zero-React static SPA (\`--spa\`), C99 (\`--c\`), standalone libc-only binary (\`--native\`), WebAssembly 1.0 MVP (\`--wasm\`).
- **Verification & Audit:** \`L0\`–\`L3\` levels, Z3 SMT (\`verify --ci\`) with \`.tmi\` FP7 proof cache, spec mutation (\`mutate-spec\`), deterministic DPOR + shrinking (\`test --sim --dpor --shrink --faults\`), UI witnesses/interactions/filmstrips & separated semantic+wire diffs (\`audit --ci --diff\`), LSP 3.17 (\`lsp\`), OpenAPI 3.1 export (\`openapi\`), JSX migration (\`import-jsx\`).
- **Compiled View & HTTP Exports:** \`<view>Ssr\`, \`<view>Block\` (with in-place SSR \`.hydrate()\` via \`hydrateDirect\`), \`__tautSsrMeta\`, \`__tautHttpRoutes\` (\`isStream: true\` for SSE), \`__tautAuthVerifiers\` (plus hand-written JS \`__tautSseRoutes\` host convention in \`serveModules\`). Closed HTML5/SVG view registry: ${htmlCounts.htmlElems} HTML elements, ${htmlCounts.svgElems} SVG elements, ${htmlCounts.events} typed events.

## 2. Standard Library & Intrinsics (${counts.intrinsics} Intrinsics · ${counts.std_decls} Public Decls)
- **\`Core.*\` (${coreMods.length}):** ${coreMods.join(", ")}
- **\`Std.Ui.*\` (${uiMods.length}):** ${uiMods.join(", ")}
- **\`Std.*\` (${stdOther.length}):** ${stdOther.join(", ")}

## 3. Runtime Units (${runtimeUnits.length} Total — Materialize Host Units via \`[build] runtime_units\`)
- **Public Host (${runtimeUnits.filter((u) => !u.is_sim && HOST_RUNTIME_UNITS.has(u.id)).length}):** ${hostUnits}
- **Compiler-Backing (${runtimeUnits.filter((u) => !u.is_sim && !HOST_RUNTIME_UNITS.has(u.id)).length}):** ${compilerUnits}
- **Simulation-Only (${runtimeUnits.filter((u) => u.is_sim).length}):** ${simUnits}

## 4. Official Packages & Tools (${counts.packages} Taut Packages + ${counts.tools} JS Tools — \`tautc add <pkg>\`)
- **UI, Browser & Local-First:** \`taut-ui-kit\`, \`taut-local\`, \`taut-intl\`
- **Data, SQL & Money:** \`taut-money\`, \`taut-sql-pg\`, \`taut-sql-check\`
- **Networking, Edge & Scheduling:** \`taut-ws\`, \`taut-edge\`, \`taut-cron\`
- **Observability & Error Reporting:** \`taut-otel\`, \`taut-prom\`, \`taut-errors\`
- **AI Agents & MCP:** \`taut-ai\`, \`taut-mcp\` (transitive dep on \`taut-ai\`)
- **CLI, OS, Parsing & Testing:** \`taut-cli\`, \`taut-os\`, \`taut-regex\`, \`taut-prop\`, \`taut-dts-gen\`
- **Standalone JS Tools (\`tautc tool path <name>\`):** \`taut-devtools\` (MCP server + Trace Inspector), \`taut-import-openapi\` (OpenAPI 3.1 & GraphQL -> \`.tt\`)

## 5. Explicit Non-Shipped & Honesty Notes (1.0.0)
- **\`ssr.compiled_hydration\`:** **SHIPPED** — compiled \`<view>Block\` implements \`.hydrate(...)\`; \`hydrateDirect\` adopts SSR DOM nodes in-place with clean zero-duplication fallback on mismatch (\`recipes/ssr.md\`).
- **\`ssr.compiler_resumability\`:** **NOT SHIPPED** — \`wrapResumableRegion\`/\`resumeRegions\` are manual JS runtime helpers only (no compiler chunk emission yet).
- **\`Std.HttpServer.serve_modules\`:** Mounts HTTP/SSE + static/SPA only (\`<view>Ssr\` is called from JS host glue). \`__tautSseRoutes\` is an optional hand-written JS export; compiled SSE routes use \`__tautHttpRoutes\` (\`isStream: true\`).
- **Browser \`.tt\` APIs (\`host.clipboard\`, \`host.history\`, \`host.local_storage\`):** **NOT SHIPPED** in \`.tt\` — wire \`_taut_router.mjs\` / \`_taut_storage.mjs\` or \`foreign npm\` (\`recipes/ffi.md\`).
`;

  const byteLen = Buffer.byteLength(md, "utf8");
  if (byteLen > CAPABILITIES_MAX_BYTES) {
    throw new Error(
      `CAPABILITIES.md exceeds budget (~1,000 tokens / ${CAPABILITIES_MAX_BYTES} B): ${byteLen} B`,
    );
  }
  return md;
}

// ---------------------------------------------------------------------------
// Main deterministic build / --check
// ---------------------------------------------------------------------------
function main(): void {
  const args = process.argv.slice(2);
  let checkOnly = false;
  let pinCatalog = false;
  for (const a of args) {
    if (a === "--check") checkOnly = true;
    else if (a === "--pin") pinCatalog = true;
    else throw new Error(`Unknown argument: ${a}`);
  }

  // Load std/manifest.json & compute std_sha256
  const stdManifestPath = join(REPO_ROOT, "std/manifest.json");
  const stdManifestRaw = readFileSync(stdManifestPath);
  const stdSha256 = sha256Hex(stdManifestRaw);
  const stdManifest = JSON.parse(stdManifestRaw.toString("utf8")) as StdManifest;
  const runtimeUnits = [...stdManifest.runtime_units].sort((a, b) => utf8LexCompare(a.id, b.id));
  if (runtimeUnits.length !== 25) {
    throw new Error(`Expected 25 runtime units in std/manifest.json, found ${runtimeUnits.length}`);
  }

  // Load authored topics, aliases, recipes
  const topics = loadTopics();
  const aliases = loadAliases();
  const recipes = loadRecipes();

  // Extract intrinsics & HTML registry
  const intrinsics = parseIntrinsics();
  const htmlCounts = parseHtmlRegistryCounts();

  // Extract std/Core/*.tt & std/Std/**/*.tt declarations
  const stdTtFiles = walkFiles(join(REPO_ROOT, "std"), (rel) =>
    (rel.startsWith("Core/") || rel.startsWith("Std/")) && rel.endsWith(".tt"),
  );
  const stdDecls: ParsedDecl[] = [];
  const stdModuleSet = new Set<string>();
  for (const rel of stdTtFiles) {
    const parsed = extractTtDecls(join(REPO_ROOT, "std", rel), `std/${rel}`, null);
    if (parsed.module) stdModuleSet.add(parsed.module);
    stdDecls.push(...parsed.decls);
  }
  const stdModules = Array.from(stdModuleSet).sort(utf8LexCompare);

  // Extract packages/* declarations & verify all 21 packages exist
  const pkgDirs = readdirSync(join(REPO_ROOT, "packages"), { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => e.name)
    .sort(utf8LexCompare);

  if (pkgDirs.length !== 21) {
    throw new Error(`Expected 21 packages in packages/, found ${pkgDirs.length}`);
  }
  for (const p of pkgDirs) {
    if (!PACKAGE_META[p]) {
      throw new Error(`Missing PACKAGE_META entry for packages/${p}`);
    }
  }

  const pkgDecls: ParsedDecl[] = [];
  for (const pkgName of pkgDirs) {
    const srcDir = join(REPO_ROOT, "packages", pkgName, "src");
    if (!existsSync(srcDir)) continue;
    const ttFiles = walkFiles(srcDir, (rel) => rel.endsWith(".tt"));
    for (const rel of ttFiles) {
      const parsed = extractTtDecls(
        join(srcDir, rel),
        `packages/${pkgName}/src/${rel}`,
        pkgName,
      );
      pkgDecls.push(...parsed.decls);
    }
  }

  // Assemble index entries (deduplicated by canonical ID)
  const entryMap = new Map<string, IndexEntry>();
  const addEntry = (e: IndexEntry): void => {
    if (entryMap.has(e.id)) {
      throw new Error(`Duplicate catalog index ID: '${e.id}'`);
    }
    entryMap.set(e.id, {
      ...e,
      summary: sanitizeTsvCell(e.summary),
      import_or_cmd: sanitizeTsvCell(e.import_or_cmd),
      signature: sanitizeTsvCell(e.signature),
      keywords: sanitizeTsvCell(e.keywords),
      related: sanitizeTsvCell(e.related),
      file_or_example: sanitizeTsvCell(e.file_or_example),
    });
  };

  // 1) Intrinsics (134)
  for (const intr of intrinsics) {
    const id = intrinsicCanonicalId(intr);
    const sig =
      INTRINSIC_SIGNATURES[id] ??
      `${intr.kind.toLowerCase()} ${id} (arity ${intr.arity})`;
    const kwParts = [intr.module.toLowerCase(), intr.name.toLowerCase(), "intrinsic"];
    if (intr.contract_only) kwParts.push("contract", "z3");
    if (intr.c99_supported) kwParts.push("c99", "native");
    addEntry({
      id,
      kind: "intrinsic",
      status: "shipped",
      realm: intrinsicRealm(intr),
      summary: intr.doc,
      import_or_cmd: intrinsicImport(intr),
      signature: sig,
      keywords: kwParts.filter(Boolean).join(","),
      related: "topic.std",
      file_or_example: "compiler/pkg/taut_core/src/intrinsics.blood",
    });
  }

  // 2) Stdlib .tt decls
  for (const d of stdDecls) {
    const id = `${d.module}.${d.name}`;
    if (entryMap.has(id)) continue; // skip if already registered as intrinsic
    addEntry({
      id,
      kind: "std",
      status: "shipped",
      realm: d.realm,
      summary: d.summary,
      import_or_cmd: `import ${d.module}`,
      signature: d.signature,
      keywords: `${d.module.toLowerCase()},${d.name.toLowerCase()},${d.declKind},${d.level.toLowerCase()}`,
      related: d.module.startsWith("Std.Ui.") ? "topic.browser,topic.std" : "topic.std",
      file_or_example: d.relPath,
    });
  }

  // 3) Package & tool summary entries (21)
  let pkgCount = 0;
  let toolCount = 0;
  for (const pkgName of pkgDirs) {
    const meta = PACKAGE_META[pkgName];
    if (meta.kind === "package") pkgCount++;
    else toolCount++;
    addEntry({
      id: `${meta.kind === "package" ? "pkg" : "tool"}.${pkgName}`,
      kind: meta.kind,
      status: "shipped",
      realm: meta.realm,
      summary: meta.summary,
      import_or_cmd:
        meta.kind === "package" ? `tautc add ${pkgName}` : `tautc tool path ${pkgName}`,
      signature: `${meta.kind} ${pkgName} (${meta.category})`,
      keywords: `${pkgName},${meta.keywords}`,
      related: meta.related,
      file_or_example: `packages/${pkgName}/README.md`,
    });
  }

  // 4) Package .tt public decls
  for (const d of pkgDecls) {
    const id = `${d.module}.${d.name}`;
    if (entryMap.has(id)) continue;
    addEntry({
      id,
      kind: "pkg",
      status: "shipped",
      realm: d.realm,
      summary: d.summary,
      import_or_cmd: `tautc add ${d.pkgName} && import ${d.module}`,
      signature: d.signature,
      keywords: `${d.pkgName},${d.module.toLowerCase()},${d.name.toLowerCase()},${d.declKind}`,
      related: `pkg.${d.pkgName},topic.packages`,
      file_or_example: d.relPath,
    });
  }

  // 5) Runtime units (25) + public host/sim_e2e runtime exports
  let runtimeExportEntries = 0;
  const runtimeSigLines: string[] = [
    "# Taut Runtime Units & Exports Grep Index (auto-generated from std/manifest.json + std/runtime/*.d.ts)",
    "# Format: [<class:host|compiler|sim>] <unit_id> (<specifier>) :: <export_signature>",
    "",
  ];

  for (const u of runtimeUnits) {
    const cls: RuntimeClass = u.is_sim
      ? "sim"
      : HOST_RUNTIME_UNITS.has(u.id)
        ? "host"
        : "compiler";
    const dtsSigs = parseRuntimeDtsSignatures(u.id);
    const depsStr = u.deps.length > 0 ? ` deps=[${u.deps.join(",")}]` : "";
    const topExports = u.exports.slice(0, 8).join(", ");
    addEntry({
      id: `runtime.${u.id}`,
      kind: "runtime",
      status: "shipped",
      realm: cls === "sim" ? "sim" : "host",
      summary: `[${cls}] ${RUNTIME_UNIT_SUMMARIES[u.id] ?? u.path} (${u.exports.length} exports${depsStr})`,
      import_or_cmd:
        cls === "host"
          ? `[build] runtime_units = ["${u.id}"] -> import from "./dist/${u.specifier}"`
          : `std/${u.path}`,
      signature: `runtime_unit ${u.id} [${cls}] exports(${u.exports.length}): ${topExports}${u.exports.length > 8 ? ", ..." : ""}`,
      keywords: `runtime,${u.id},${cls},${u.specifier},${u.exports.slice(0, 12).join(",").toLowerCase()}`,
      related: cls === "host" ? "topic.fullstack,topic.ssr,topic.browser,topic.http" : "topic.testing",
      file_or_example: `std/${u.path}`,
    });

    for (const exp of u.exports) {
      const sig = dtsSigs.get(exp) ?? exp;
      runtimeSigLines.push(`[${cls}] ${u.id} (${u.specifier}) :: ${sig}`);

      if (cls === "host" || u.id === "sim_e2e") {
        // Expose non-internal host exports directly in index.tsv
        if (!exp.startsWith("_") && !/^[ls][IRS]$/.test(exp) && !/^h_[a-z]+$/.test(exp)) {
          runtimeExportEntries++;
          addEntry({
            id: `runtime.${u.id}.${exp}`,
            kind: "runtime",
            status: "shipped",
            realm: cls === "sim" ? "sim" : "host",
            summary: `[${cls}] ${u.specifier} export '${exp}'`,
            import_or_cmd: `import { ${exp} } from "./dist/${u.specifier}"`,
            signature: sig,
            keywords: `runtime,${u.id},${exp.toLowerCase()},${cls}`,
            related: `runtime.${u.id}`,
            file_or_example: `std/${u.path}`,
          });
        }
      }
    }
  }

  // 6) Emitted symbols, NOT SHIPPED, CLI commands, topics, recipes
  const emittedEntries = buildEmittedEntries();
  for (const e of emittedEntries) addEntry(e);

  const notShippedEntries = buildNotShippedEntries();
  for (const e of notShippedEntries) addEntry(e);

  const cmdEntries = buildCliCommandEntries();
  for (const e of cmdEntries) addEntry(e);

  for (const t of topics) {
    addEntry({
      id: `topic.${t.id}`,
      kind: "topic",
      status: "shipped",
      realm: "shared",
      summary: `${t.title}: ${t.summary}`,
      import_or_cmd: `tautc docs ${t.id}`,
      signature: `topic ${t.id} (<= ${t.max_bytes} B)`,
      keywords: `topic,${t.id},${t.title.toLowerCase()}`,
      related: "topic.overview",
      file_or_example: `topics/${t.id}.md`,
    });
  }

  for (const r of recipes) {
    addEntry({
      id: `recipe.${r.id}`,
      kind: "recipe",
      status: "shipped",
      realm: "shared",
      summary: r.title,
      import_or_cmd: `tautc docs recipe.${r.id}`,
      signature: `recipe ${r.id}`,
      keywords: `recipe,example,guide,${r.id}`,
      related: `topic.${r.id === "offline" || r.id === "router" || r.id === "forms" ? "browser" : r.id}`,
      file_or_example: `recipes/${r.id}.md`,
    });
  }

  // Validate every alias target resolves to a real index entry!
  for (const a of aliases) {
    for (const target of a.targets) {
      if (!entryMap.has(target)) {
        throw new Error(
          `Broken alias target in docs/aliases.tsv: alias '${a.alias}' references unknown id '${target}'`,
        );
      }
    }
  }

  // Sort index entries deterministically by UTF-8 lex id
  const sortedEntries = Array.from(entryMap.values()).sort((a, b) => utf8LexCompare(a.id, b.id));

  // Build index.tsv
  const indexLines = [
    "# id\tkind\tstatus\trealm\tsummary\timport_or_cmd\tsignature\tkeywords\trelated\tfile_or_example",
  ];
  for (const e of sortedEntries) {
    const row = [
      e.id,
      e.kind,
      e.status,
      e.realm,
      e.summary,
      e.import_or_cmd,
      e.signature,
      e.keywords,
      e.related,
      e.file_or_example,
    ];
    if (row.some((c) => /[\t\r\n]/.test(c))) {
      throw new Error(`Unsanitized whitespace in index row '${e.id}'`);
    }
    indexLines.push(row.join("\t"));
  }
  const indexTsv = `${indexLines.join("\n")}\n`;

  // Canonicalize topics.tsv and aliases.tsv
  const topicsTsvLines = ["# id\tmax_bytes\ttitle\tsummary"];
  for (const t of topics) {
    topicsTsvLines.push([t.id, String(t.max_bytes), t.title, t.summary].join("\t"));
  }
  const topicsTsv = `${topicsTsvLines.join("\n")}\n`;

  const aliasesTsvLines = ["# alias\ttargets_csv\tnote"];
  for (const a of [...aliases].sort((x, y) => utf8LexCompare(x.alias, y.alias))) {
    aliasesTsvLines.push([a.alias, a.targets.join(","), a.note].join("\t"));
  }
  const aliasesTsv = `${aliasesTsvLines.join("\n")}\n`;

  // Build catalog files map (relative to share/taut/catalog/)
  const catalogFiles = new Map<string, string>();
  catalogFiles.set("index.tsv", indexTsv);
  catalogFiles.set("aliases.tsv", aliasesTsv);
  catalogFiles.set("topics.tsv", topicsTsv);
  for (const t of topics) {
    catalogFiles.set(`topics/${t.id}.md`, t.content);
  }
  for (const r of recipes) {
    catalogFiles.set(`recipes/${r.id}.md`, r.content);
  }

  // Compute canonical sorted file manifest & catalog_sha256
  // Formula synced with disc-docs-core (board #273-#274):
  //   sha256("taut-catalog-v1\n" + sorted "<path>\t<bytes>\t<sha256>\n")
  const manifestFileEntries = Array.from(catalogFiles.keys())
    .sort(utf8LexCompare)
    .map((relPath) => {
      const buf = Buffer.from(catalogFiles.get(relPath)!, "utf8");
      return {
        path: relPath,
        bytes: buf.byteLength,
        sha256: sha256Hex(buf),
      };
    });

  const digestPreimage =
    "taut-catalog-v1\n" +
    manifestFileEntries.map((f) => `${f.path}\t${f.bytes}\t${f.sha256}\n`).join("");
  const catalogSha256 = sha256Hex(Buffer.from(digestPreimage, "utf8"));

  const counts = {
    intrinsics: intrinsics.length,
    std_decls: stdDecls.length,
    pkg_decls: pkgDecls.length,
    packages: pkgCount,
    tools: toolCount,
    runtime_units: runtimeUnits.length,
    runtime_exports: runtimeExportEntries,
    emitted: emittedEntries.length,
    commands: cmdEntries.length,
    topics: topics.length,
    recipes: recipes.length,
    not_shipped: notShippedEntries.length,
    aliases: aliases.length,
    total_index_entries: sortedEntries.length,
  };

  const catalogManifest = {
    format_version: 1,
    compiler_version: COMPILER_VERSION,
    std_sha256: stdSha256,
    catalog_sha256: catalogSha256,
    counts,
    files: manifestFileEntries,
  };
  catalogFiles.set("manifest.json", `${JSON.stringify(catalogManifest, null, 2)}\n`);

  // Build skill grep indexes: std.sig, pkg.sig, runtime.sig, SKILL.md
  const stdSigLines = [
    "# Taut Core & Stdlib Public Signature Grep Index (auto-generated)",
    "# Format: <id> :: <signature>",
    "",
  ];
  for (const e of sortedEntries) {
    if (e.kind === "intrinsic" || e.kind === "std") {
      stdSigLines.push(`${e.id} :: ${e.signature}`);
    }
  }
  const stdSig = `${stdSigLines.join("\n")}\n`;

  const pkgSigLines = [
    "# Taut Official Packages Public Signature Grep Index (auto-generated)",
    "# Format: [<pkg>] <id> :: <signature>",
    "",
  ];
  for (const d of [...pkgDecls].sort((a, b) =>
    utf8LexCompare(`${a.pkgName}:${a.module}.${a.name}`, `${b.pkgName}:${b.module}.${b.name}`),
  )) {
    pkgSigLines.push(`[${d.pkgName}] ${d.module}.${d.name} :: ${d.signature}`);
  }
  const pkgSig = `${pkgSigLines.join("\n")}\n`;

  const runtimeSig = `${runtimeSigLines.join("\n")}\n`;
  const skillMd = buildSkillMd(counts, topics);
  const capabilitiesMd = buildCapabilitiesMd(counts, htmlCounts, runtimeUnits, stdModules);

  // Assemble ALL generated output files (relative to REPO_ROOT)
  const allOutputs = new Map<string, string>();
  for (const [rel, content] of catalogFiles.entries()) {
    allOutputs.set(`share/taut/catalog/${rel}`, content);
  }
  allOutputs.set("share/taut/skill/SKILL.md", skillMd);
  allOutputs.set("share/taut/skill/std.sig", stdSig);
  allOutputs.set("share/taut/skill/pkg.sig", pkgSig);
  allOutputs.set("share/taut/skill/runtime.sig", runtimeSig);
  allOutputs.set("CAPABILITIES.md", capabilitiesMd);

  const sortedOutPaths = Array.from(allOutputs.keys()).sort(utf8LexCompare);

  if (checkOnly) {
    const errors: string[] = [];
    for (const rel of sortedOutPaths) {
      const abs = join(REPO_ROOT, rel);
      const expected = allOutputs.get(rel)!;
      if (!existsSync(abs)) {
        errors.push(`MISSING: ${rel}`);
        continue;
      }
      const actual = readFileSync(abs, "utf8");
      if (actual !== expected) {
        errors.push(
          `DRIFT: ${rel} (actual ${Buffer.byteLength(actual, "utf8")} B != expected ${Buffer.byteLength(expected, "utf8")} B)`,
        );
      }
    }
    // Verify no stray files exist under share/taut/catalog or share/taut/skill
    for (const dirRel of ["share/taut/catalog", "share/taut/skill"]) {
      const onDisk = walkFiles(join(REPO_ROOT, dirRel), () => true);
      for (const f of onDisk) {
        const fullRel = `${dirRel}/${f}`;
        if (!allOutputs.has(fullRel)) {
          errors.push(`STRAY FILE: ${fullRel}`);
        }
      }
    }
    // Verify PINNED_CATALOG_SHA256 in compiler/pkg/taut_core/src/catalog.blood matches
    const catalogBloodPath = join(REPO_ROOT, "compiler/pkg/taut_core/src/catalog.blood");
    if (existsSync(catalogBloodPath)) {
      const bloodSrc = readFileSync(catalogBloodPath, "utf8");
      const m = bloodSrc.match(/pub const PINNED_CATALOG_SHA256:\s*str\s*=\s*"([0-9a-f]{0,64})"/);
      if (!m || m[1] !== catalogSha256) {
        errors.push(
          `PINNED_CATALOG_SHA256 in catalog.blood (${m?.[1] || "<empty>"}) != catalog_sha256 (${catalogSha256})`,
        );
      }
    }
    if (errors.length > 0) {
      for (const err of errors) console.error(`FAIL: ${err}`);
      console.error("Run `bun docs/build_catalog.ts --pin` (or `node docs/build_catalog.ts --pin`) to regenerate.");
      process.exit(1);
    }
    console.log(
      JSON.stringify(
        {
          status: "OK",
          catalog_sha256: catalogSha256,
          std_sha256: stdSha256,
          counts,
          sizes: {
            "SKILL.md": Buffer.byteLength(skillMd, "utf8"),
            "CAPABILITIES.md": Buffer.byteLength(capabilitiesMd, "utf8"),
            "index.tsv": Buffer.byteLength(indexTsv, "utf8"),
            "std.sig": Buffer.byteLength(stdSig, "utf8"),
            "pkg.sig": Buffer.byteLength(pkgSig, "utf8"),
            "runtime.sig": Buffer.byteLength(runtimeSig, "utf8"),
          },
        },
        null,
        2,
      ),
    );
    return;
  }

  // Clean and write generated directories so no stale files remain
  for (const dirRel of ["share/taut/catalog", "share/taut/skill"]) {
    const absDir = join(REPO_ROOT, dirRel);
    if (existsSync(absDir)) rmSync(absDir, { recursive: true, force: true });
    mkdirSync(absDir, { recursive: true });
  }

  for (const rel of sortedOutPaths) {
    const abs = join(REPO_ROOT, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, allOutputs.get(rel)!, "utf8");
  }

  // Sanity stat check
  for (const rel of sortedOutPaths) {
    const st = statSync(join(REPO_ROOT, rel));
    if (!st.isFile()) throw new Error(`Failed to write ${rel}`);
  }

  if (pinCatalog) {
    const catalogBloodPath = join(REPO_ROOT, "compiler/pkg/taut_core/src/catalog.blood");
    if (!existsSync(catalogBloodPath)) {
      throw new Error(`Cannot --pin: ${catalogBloodPath} does not exist`);
    }
    const bloodSrc = readFileSync(catalogBloodPath, "utf8");
    const updated = bloodSrc.replace(
      /pub const PINNED_CATALOG_SHA256:\s*str\s*=\s*"[0-9a-f]{0,64}"/,
      `pub const PINNED_CATALOG_SHA256: str = "${catalogSha256}"`,
    );
    if (!updated.includes(`pub const PINNED_CATALOG_SHA256: str = "${catalogSha256}"`)) {
      throw new Error(`Failed to update PINNED_CATALOG_SHA256 in ${catalogBloodPath}`);
    }
    writeFileSync(catalogBloodPath, updated, "utf8");
  }

  console.log(
    JSON.stringify(
      {
        status: "WRITTEN",
        catalog_sha256: catalogSha256,
        std_sha256: stdSha256,
        counts,
        sizes: {
          "SKILL.md": Buffer.byteLength(skillMd, "utf8"),
          "CAPABILITIES.md": Buffer.byteLength(capabilitiesMd, "utf8"),
          "index.tsv": Buffer.byteLength(indexTsv, "utf8"),
          "std.sig": Buffer.byteLength(stdSig, "utf8"),
          "pkg.sig": Buffer.byteLength(pkgSig, "utf8"),
          "runtime.sig": Buffer.byteLength(runtimeSig, "utf8"),
        },
      },
      null,
      2,
    ),
  );
}

main();
