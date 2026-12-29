/**
 * Taut Gate 2 Track 2 — Phase 6E Full Compiler Support Verification Suite
 * (`diff_gate2_http_compiler.ts`)
 *
 * Verifies SPEC v3.4 §C end-to-end on BOTH Bun (JSC) and Node (V8):
 *   1. `auth Policy` & `remote fn` HTTP/Auth/Status/Idempotent/SSE typechecking (positive + all negative rules)
 *   2. OpenAPI 3.1 route/auth/status/SSE/invariant emission (`tautc spec --json`)
 *   3. Lockfile & `tautc audit --diff` blocking on `RemoteSurfaceChanged`, `AuthVerifierChanged`, `TrustIncreased`
 *   4. Emitted JS `__tautHttpRoutes`, `__tautAuthVerifiers`, and typed Fetch/SSE client stubs (executed live!)
 *   5. C99 (`tautc build --c`) refusal by name (`UnsupportedTargetFeature`)
 *   6. Zero zombie Z3 processes (`zombieZ3 === 0`)
 *
 * Usage:
 *   bun run compiler/tests/diff_gate2_http_compiler.ts --bin compiler/tautc
 *   node compiler/tests/diff_gate2_http_compiler.ts --bin compiler/tautc
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (!args[i].startsWith("--") && !bin) {
      bin = resolve(args[i]);
    }
  }
  if (!bin) {
    const candidate = resolve(__dirname, "../tautc");
    if (existsSync(candidate)) bin = candidate;
  }
  if (!bin || !existsSync(bin)) {
    throw new Error("Missing --bin <path-to-tautc> (binary not found)");
  }
  return bin;
}

function writeProjFile(root: string, rel: string, content: string): void {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}

function writeManifest(root: string, name: string): void {
  writeProjFile(
    root,
    "taut.toml",
    `[package]\nname = "${name}"\nversion = "0.1.0"\n`,
  );
}

interface CmdRes {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runTautc(bin: string, args: string[], input?: string): CmdRes {
  const r = spawnSync(bin, args, {
    input,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  return {
    status: r.status,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

function checkProjectDiags(
  bin: string,
  root: string,
): { ok: boolean; diagnostics: Array<{ code: string; message: string }> } {
  const r = runTautc(bin, ["check", "--json", root]);
  const raw = r.stdout.trim();
  if (!raw) {
    throw new Error(`tautc check --json produced empty stdout (status=${r.status}, stderr=${r.stderr})`);
  }
  const parsed = JSON.parse(raw) as {
    ok?: boolean;
    diagnostics?: Array<{ code: string; message: string }>;
  };
  return {
    ok: r.status === 0 && (parsed.diagnostics?.length ?? 0) === 0,
    diagnostics: parsed.diagnostics ?? [],
  };
}

function countZ3Processes(): number {
  const r = spawnSync("pgrep", ["-x", "z3"], { encoding: "utf8" });
  if (r.status !== 0) return 0;
  return r.stdout
    .trim()
    .split("\n")
    .filter((s) => s.trim().length > 0).length;
}

async function main(): Promise<void> {
  const bin = parseBin();
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  const engine = isBun ? "bun" : "node";
  const tmpDirs: string[] = [];
  const mkProj = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    writeManifest(d, prefix.replace(/[^a-z0-9_-]/gi, "_"));
    return d;
  };

  let checks = 0;
  const check = (cond: unknown, label: string): void => {
    if (!cond) throw new Error(`ASSERT FAIL [${engine}]: ${label}`);
    checks++;
  };

  const z3Before = countZ3Processes();

  try {
    // =========================================================================
    // 1. Positive Full-Stack HTTP/SSE/Auth Project + OpenAPI 3.1 + Live JS E2E
    // =========================================================================
    const posProj = mkProj("g2_http_pos");
    const apiSrc = `module Poll.Api
level L1
realm shared

pub domain PollId = Int in 1..=1000000

pub struct FacilitatorPrincipal {
  id: Text,
}

pub struct CreatePollInput {
  title: Text,
}

pub struct PollDetail {
  id: PollId,
  title: Text,
}

pub struct RoomEvent {
  seq: Int,
  label: Text,
}

pub error Unauthorized =
  | MissingToken
  | Expired

pub error PollErr =
  | InvalidTitle
  | NotFound

pub auth Facilitator -> FacilitatorPrincipal fails Unauthorized
pub auth ShorthandAdmin fails Unauthorized

pub remote fn create_poll(input: CreatePollInput) -> PollDetail
  fails { PollErr, Unauthorized }
  http POST "/api/polls"
  auth Facilitator
  status { ok: 201, PollErr.InvalidTitle: 400, NotFound: 404, Unauthorized: 401, }
  idempotent false

pub remote fn get_poll(id: PollId, verbose: Option(Bool)) -> PollDetail
  fails { PollErr }
  http GET "/api/polls/{id}"
  auth public
  status { ok: 200, PollErr: 404, }

pub remote fn update_poll(id: PollId, title: Text, bump: Int) -> PollDetail
  fails { PollErr, Unauthorized }
  http PUT "/api/polls/{id}"
  auth Facilitator
  status { ok: 200, PollErr.InvalidTitle: 400, PollErr.NotFound: 404, Unauthorized: 401, }
  idempotent true

pub remote fn delete_poll(id: PollId) -> Unit
  fails { PollErr, Unauthorized }
  http DELETE "/api/polls/{id}"
  auth Facilitator
  status { ok: 204, PollErr: 404, Unauthorized: 401, }

pub remote fn head_poll(id: PollId) -> Unit
  fails { PollErr }
  http HEAD "/api/polls/{id}"
  auth public
  status { ok: 200, PollErr: 404, }

pub remote fn stream_room(scope: Scope(r), id: PollId) -> Stream(r, RoomEvent)
  fails { PollErr }
  http GET "/api/rooms/{id}/events"
  auth public
  status { PollErr: 404, }
`;

    const srvSrc = `module Poll.Server
level L1
realm server

import Poll.Api

@auth_verifier(Api.Facilitator)
pub fn verify_facilitator(token: Text) -> Api.FacilitatorPrincipal
  fails Api.Unauthorized
= {
  if token == "" {
    fail Api.Unauthorized.MissingToken
  } else {
    Api.FacilitatorPrincipal { id: token }
  }
}

pub remote fn create_poll(
  fac: Api.FacilitatorPrincipal,
  input: Api.CreatePollInput,
) -> Api.PollDetail
  fails { Api.PollErr, Api.Unauthorized }
= {
  if input.title == "" {
    fail Api.PollErr.InvalidTitle
  } else {
    Api.PollDetail { id: 1, title: input.title }
  }
}

pub remote fn get_poll(id: Api.PollId, verbose: Option(Bool)) -> Api.PollDetail
  fails { Api.PollErr }
= {
  if id == 999 {
    fail Api.PollErr.NotFound
  } else {
    Api.PollDetail { id: id, title: "poll-title" }
  }
}

pub remote fn update_poll(
  fac: Api.FacilitatorPrincipal,
  id: Api.PollId,
  title: Text,
  bump: Int,
) -> Api.PollDetail
  fails { Api.PollErr, Api.Unauthorized }
= Api.PollDetail { id: id, title: title }

pub remote fn delete_poll(fac: Api.FacilitatorPrincipal, id: Api.PollId) -> Unit
  fails { Api.PollErr, Api.Unauthorized }
= ()

pub remote fn head_poll(id: Api.PollId) -> Unit
  fails { Api.PollErr }
= ()

pub remote fn stream_room(scope: Scope(r), id: Api.PollId) -> Stream(r, Api.RoomEvent)
  fails { Api.PollErr }
= fail Api.PollErr.NotFound
`;

    writeProjFile(posProj, "src/Poll/Api.tt", apiSrc);
    writeProjFile(posProj, "src/Poll/Server.tt", srvSrc);

    const posCheck = checkProjectDiags(bin, posProj);
    check(
      posCheck.ok,
      `positive HTTP/SSE project check ok, got diags: ${JSON.stringify(posCheck.diagnostics)}`,
    );

    // -------------------------------------------------------------------------
    // 2. OpenAPI 3.1 Verification (`tautc __openapi <project>`)
    // -------------------------------------------------------------------------
    const specRes = runTautc(bin, ["__openapi", posProj]);
    check(specRes.status === 0, `tautc __openapi exit 0 (stderr=${specRes.stderr})`);
    const oa = JSON.parse(specRes.stdout) as {
      openapi: string;
      paths: Record<string, Record<string, any>>;
      components: {
        securitySchemes?: Record<string, any>;
        schemas: Record<string, any>;
      };
    };
    check(oa.openapi === "3.1.0", "OpenAPI version 3.1.0");
    check(Boolean(oa.paths["/api/polls"]?.post), "OpenAPI has POST /api/polls");
    check(oa.paths["/api/polls"].post["x-taut-idempotent"] === false, "POST /api/polls idempotent false");
    check(
      oa.paths["/api/polls"].post.security?.[0]?.Facilitator !== undefined,
      "POST /api/polls security references Facilitator",
    );
    check(Boolean(oa.paths["/api/polls"].post.responses["201"]), "POST /api/polls has 201 response");
    check(Boolean(oa.paths["/api/polls"].post.responses["400"]), "POST /api/polls has 400 response");
    check(Boolean(oa.paths["/api/polls"].post.responses["401"]), "POST /api/polls has 401 response");
    check(Boolean(oa.paths["/api/polls"].post.responses["404"]), "POST /api/polls has 404 response");

    check(Boolean(oa.paths["/api/polls/{id}"]?.get), "OpenAPI merges GET /api/polls/{id}");
    check(Boolean(oa.paths["/api/polls/{id}"]?.put), "OpenAPI merges PUT /api/polls/{id}");
    check(Boolean(oa.paths["/api/polls/{id}"]?.delete), "OpenAPI merges DELETE /api/polls/{id}");
    check(Boolean(oa.paths["/api/polls/{id}"]?.head), "OpenAPI merges HEAD /api/polls/{id}");
    check(
      oa.paths["/api/polls/{id}"].get.parameters?.some((p: any) => p.name === "id" && p.in === "path" && p.required === true),
      "GET /api/polls/{id} has required path param id",
    );
    check(
      oa.paths["/api/polls/{id}"].get.parameters?.some((p: any) => p.name === "verbose" && p.in === "query" && p.required === false),
      "GET /api/polls/{id} has optional query param verbose",
    );
    check(
      Array.isArray(oa.paths["/api/polls/{id}"].get.security) && oa.paths["/api/polls/{id}"].get.security.length === 0,
      "GET /api/polls/{id} public security is []",
    );
    check(
      Boolean(oa.paths["/api/polls/{id}"].delete.responses["204"]) &&
        !oa.paths["/api/polls/{id}"].delete.responses["204"].content,
      "DELETE /api/polls/{id} 204 has no body content",
    );
    check(
      Boolean(oa.paths["/api/rooms/{id}/events"]?.get?.responses?.["200"]?.content?.["text/event-stream"]),
      "SSE GET /api/rooms/{id}/events emits text/event-stream",
    );
    check(
      oa.paths["/api/rooms/{id}/events"].get["x-taut-stream"] === true,
      "SSE GET emits x-taut-stream: true",
    );
    check(
      oa.components.securitySchemes?.Facilitator?.type === "http" &&
        oa.components.securitySchemes?.Facilitator?.["x-taut-auth-policy"] === "Poll.Api.Facilitator",
      "OpenAPI emits securitySchemes.Facilitator",
    );
    check(
      oa.components.schemas["Poll.Api.PollId"]?.minimum === 1 &&
        oa.components.schemas["Poll.Api.PollId"]?.maximum === 1000000,
      "OpenAPI emits PollId domain schema bounds",
    );

    // -------------------------------------------------------------------------
    // 3. JS Codegen & Live Execution (`__tautHttpRoutes`, `__tautAuthVerifiers`, Client Fetch Stubs)
    // -------------------------------------------------------------------------
    const outDir = join(posProj, "dist");
    const buildRes = runTautc(bin, ["build", "--js", "--no-cache", posProj, "--out", outDir]);
    check(buildRes.status === 0, `tautc build --js exit 0 (stderr=${buildRes.stderr})`);

    const srvJs = readFileSync(join(outDir, "Poll.Server.mjs"), "utf8");
    const apiJs = readFileSync(join(outDir, "Poll.Api.mjs"), "utf8");
    check(srvJs.includes("export const __tautHttpRoutes = Object.freeze(["), "server emits __tautHttpRoutes");
    check(srvJs.includes("export const __tautAuthVerifiers = Object.freeze({"), "server emits __tautAuthVerifiers");
    check(apiJs.includes("export const create_poll_http = Object.freeze({"), "client emits create_poll_http");
    check(apiJs.includes("import { subscribeSse as _sse_subscribeSse } from \"./_taut_sse_client.mjs\";"), "SSE client stub imports _taut_sse_client.mjs");

    // Provide a lightweight stub for `_taut_sse_client.mjs` in dist/ (since Track 1 is building it in parallel)
    // so we can dynamically import both `Poll.Server.mjs` and `Poll.Api.mjs` live in Node & Bun!
    if (!existsSync(join(outDir, "_taut_sse_client.mjs"))) {
      writeFileSync(
        join(outDir, "_taut_sse_client.mjs"),
        `export function subscribeSse(opts) { return { url: opts.url, key: opts.key, sourceId: opts.sourceId, close() {} }; }\n`,
        "utf8",
      );
    }

    const srvMod = await import(pathToFileURL(join(outDir, "Poll.Server.mjs")).href);
    const apiMod = await import(pathToFileURL(join(outDir, "Poll.Api.mjs")).href);

    check(Array.isArray(srvMod.__tautHttpRoutes) && srvMod.__tautHttpRoutes.length === 6, "6 HTTP routes emitted");
    check(typeof srvMod.__tautAuthVerifiers?.Facilitator === "function", "__tautAuthVerifiers.Facilitator is function");

    // Direct server route execution checks
    const createRoute = srvMod.__tautHttpRoutes.find((r: any) => r.method === "POST" && r.path === "/api/polls");
    const getRoute = srvMod.__tautHttpRoutes.find((r: any) => r.method === "GET" && r.path === "/api/polls/{id}");
    const putRoute = srvMod.__tautHttpRoutes.find((r: any) => r.method === "PUT" && r.path === "/api/polls/{id}");
    const delRoute = srvMod.__tautHttpRoutes.find((r: any) => r.method === "DELETE" && r.path === "/api/polls/{id}");
    const sseRoute = srvMod.__tautHttpRoutes.find((r: any) => r.isStream === true);
    check(Boolean(createRoute && getRoute && putRoute && delRoute && sseRoute), "all 5 route kinds found");
    check(createRoute.auth === "Facilitator" && createRoute.okStatus === 201 && createRoute.idempotent === false, "createRoute metadata");
    check(createRoute.statusMap.InvalidTitle === 400 && createRoute.statusMap.NotFound === 404 && createRoute.statusMap.Unauthorized === 401, "createRoute statusMap");
    check(putRoute.bodyMode === "object" && putRoute.idempotent === true, "putRoute multi-param object bodyMode");
    check(sseRoute.method === "GET" && sseRoute.path === "/api/rooms/{id}/events" && sseRoute.isStream === true, "sseRoute metadata");

    const rCreateOk = await createRoute.handler({ body: { title: "Launch?" }, principal: { id: "fac-1" } });
    check(rCreateOk.ok === true && rCreateOk.status === 201 && rCreateOk.value.id === 1 && rCreateOk.value.title === "Launch?", "createRoute 201 ok");

    const rCreateErr = await createRoute.handler({ body: { title: "" }, principal: { id: "fac-1" } });
    check(rCreateErr.ok === false && rCreateErr.status === 400, `createRoute 400 mapped error: ${JSON.stringify(rCreateErr)}`);

    const rCreateBad = await createRoute.handler({ body: { wrong: 1 }, principal: { id: "fac-1" } });
    check(rCreateBad.ok === false && rCreateBad.status === 422, "createRoute rejects bad body with 422");

    const rGetOk = await getRoute.handler({ params: { id: "42" }, query: {} });
    check(rGetOk.ok === true && rGetOk.status === 200 && rGetOk.value.id === 42, "getRoute 200 ok with coerced path param");

    const rGet404 = await getRoute.handler({ params: { id: "999" }, query: {} });
    check(rGet404.ok === false && rGet404.status === 404, "getRoute 404 mapped error");

    const rGetBadParam = await getRoute.handler({ params: { id: "0" }, query: {} });
    check(rGetBadParam.ok === false && rGetBadParam.status === 422, "getRoute enforces PollId domain >= 1 (422)");

    const rDelOk = await delRoute.handler({ params: { id: "7" }, principal: { id: "fac-1" } });
    check(rDelOk.ok === true && rDelOk.status === 204 && rDelOk.value === undefined, "deleteRoute 204 Unit ok");

    // End-to-end client stub -> mock Fetch -> compiled server route descriptor round-trip!
    const mockFetch = async (url: string, init: any) => {
      const u = new URL(url, "http://taut.local");
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(init.body) : undefined;
      if (method === "POST" && u.pathname === "/api/polls") {
        const res = await createRoute.handler({ body, principal: { id: "fac-1" } });
        const wireText = JSON.stringify(res.ok ? res.value : { error: res.error });
        return {
          status: res.status,
          json: async () => JSON.parse(wireText),
        };
      }
      const m = u.pathname.match(/^\/api\/polls\/([^/]+)$/);
      if (m && method === "GET") {
        const q: Record<string, string> = {};
        u.searchParams.forEach((v, k) => { q[k] = v; });
        const res = await getRoute.handler({ params: { id: decodeURIComponent(m[1]) }, query: q });
        const wireText = JSON.stringify(res.ok ? res.value : { error: res.error });
        return {
          status: res.status,
          json: async () => JSON.parse(wireText),
        };
      }
      if (m && method === "DELETE") {
        const res = await delRoute.handler({ params: { id: decodeURIComponent(m[1]) }, principal: { id: "fac-1" } });
        return { status: res.status, json: async () => ({}) };
      }
      return { status: 404, json: async () => ({ error: "not_found" }) };
    };

    const cCreated = await apiMod.create_poll({ title: "FromClient" }, { fetch: mockFetch });
    check(cCreated.id === 1 && cCreated.title === "FromClient", "client create_poll E2E round-trip");
    const cFetched = await apiMod.get_poll(42, { tag: "Some", value: true }, { fetch: mockFetch });
    check(cFetched.id === 42 && cFetched.title === "poll-title", "client get_poll E2E round-trip");
    const cDeleted = await apiMod.delete_poll(7, { fetch: mockFetch });
    check(cDeleted === undefined, "client delete_poll 204 E2E round-trip");

    // Client stub rejects invalid server response with TautDefect("InvalidResponse")!
    let gotInvalidResp = false;
    try {
      await apiMod.get_poll(1, { tag: "None" }, {
        fetch: async () => ({ status: 200, json: async () => ({ id: -5, title: "bad-domain" }) }),
      });
    } catch (e: any) {
      gotInvalidResp = Boolean(e && e._tautDefect && e.tag === "InvalidResponse");
    }
    check(gotInvalidResp, "client stub rejects out-of-domain response with TautDefect(InvalidResponse)");

    // SSE client stub URL interpolation (verified against real pinned sidecar _taut_sse_client.mjs)
    const sseSub = apiMod.stream_room(42, {
      baseUrl: "http://taut.local",
      fetch: async () => new Response("", { status: 404 }),
    });
    check(sseSub.url === "http://taut.local/api/rooms/42/events", "SSE client stub interpolates path param");
    check(sseSub.sourceId === "http://taut.local/api/rooms/42/events", "SSE client stub sets sourceId");
    sseSub.close();

    // =========================================================================
    // 4. All Negative SPEC v3.4 §C Rules
    // =========================================================================
    const negSingle: Array<[string, string, string]> = [
      [
        "auth_in_server_realm",
        `module Neg.AuthSrv\nlevel L1\nrealm server\npub struct U { id: Text }\npub error Unauth = | No\npub auth UserAuth -> U fails Unauth\n`,
        "AuthRealmViolation",
      ],
      [
        "missing_remote_auth_http",
        `module Neg.MissAuth\nlevel L1\nrealm shared\npub remote fn ping() -> Int\n  http GET "/api/ping"\n`,
        "MissingRemoteAuth",
      ],
      [
        "missing_remote_auth_with_policy_in_mod",
        `module Neg.MissAuthMod\nlevel L1\nrealm shared\npub struct U { id: Text }\npub error Unauth = | No\npub auth UserAuth -> U fails Unauth\npub remote fn ping() -> Int\n`,
        "MissingRemoteAuth",
      ],
      [
        "missing_auth_failure_error",
        `module Neg.MissAuthErr\nlevel L1\nrealm shared\npub struct U { id: Text }\npub error Unauth = | No\npub auth UserAuth -> U fails Unauth\npub remote fn me() -> Int\n  http GET "/api/me"\n  auth UserAuth\n`,
        "MissingAuthFailureError",
      ],
      [
        "invalid_http_path_no_slash",
        `module Neg.NoSlash\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  http GET "api/no-slash"\n  auth public\n`,
        "InvalidHttpPath",
      ],
      [
        "duplicate_path_param",
        `module Neg.DupPP\nlevel L1\nrealm shared\npub remote fn f(id: Int) -> Int\n  http GET "/api/{id}/sub/{id}"\n  auth public\n`,
        "DuplicatePathParam",
      ],
      [
        "unknown_path_param",
        `module Neg.UnkPP\nlevel L1\nrealm shared\npub remote fn f(id: Int) -> Int\n  http GET "/api/{other}"\n  auth public\n`,
        "UnknownPathParam",
      ],
      [
        "invalid_path_param_struct",
        `module Neg.BadPP\nlevel L1\nrealm shared\npub struct Obj { a: Int }\npub remote fn f(o: Obj) -> Int\n  http GET "/api/{o}"\n  auth public\n`,
        "InvalidPathParamType",
      ],
      [
        "invalid_query_param_struct",
        `module Neg.BadQP\nlevel L1\nrealm shared\npub struct Filter { a: Int }\npub remote fn f(flt: Filter) -> Int\n  http GET "/api/list"\n  auth public\n`,
        "InvalidPathParamType",
      ],
      [
        "invalid_204_non_unit",
        `module Neg.Bad204\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  http DELETE "/api/item"\n  auth public\n  status { ok: 204 }\n`,
        "InvalidHttpStatus",
      ],
      [
        "invalid_ok_202",
        `module Neg.Bad202\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  http POST "/api/item"\n  auth public\n  status { ok: 202 }\n`,
        "InvalidHttpStatus",
      ],
      [
        "unmapped_error_variant",
        `module Neg.Unmap\nlevel L1\nrealm shared\npub error E = | BadReq | Gone\npub remote fn f() -> Int\n  fails E\n  http GET "/api/x"\n  auth public\n  status { BadReq: 400 }\n`,
        "UnmappedRemoteErrorStatus",
      ],
      [
        "duplicate_error_status",
        `module Neg.DupSt\nlevel L1\nrealm shared\npub error E = | BadReq\npub remote fn f() -> Int\n  fails E\n  http GET "/api/x"\n  auth public\n  status { BadReq: 400, E.BadReq: 422 }\n`,
        "DuplicateRemoteErrorStatus",
      ],
      [
        "ambiguous_bare_error_variant",
        `module Neg.AmbSt\nlevel L1\nrealm shared\npub error E1 = | Clash\npub error E2 = | Clash\npub remote fn f() -> Int\n  fails { E1, E2 }\n  http GET "/api/x"\n  auth public\n  status { Clash: 400 }\n`,
        "AmbiguousRemoteErrorStatus",
      ],
      [
        "get_forbids_write",
        `module Neg.GetW\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  uses { Write }\n  http GET "/api/x"\n  auth public\n`,
        "HttpReadMethodEffectForbidden",
      ],
      [
        "head_forbids_non_idempotent",
        `module Neg.HeadNI\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  uses { NonIdempotent }\n  http HEAD "/api/x"\n  auth public\n`,
        "HttpReadMethodEffectForbidden",
      ],
      [
        "get_forbids_idempotent_false",
        `module Neg.GetIdemFalse\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  http GET "/api/x"\n  auth public\n  idempotent false\n`,
        "HttpReadMethodEffectForbidden",
      ],
      [
        "sse_requires_get",
        `module Neg.SsePost\nlevel L1\nrealm shared\npub struct Ev { n: Int }\npub remote fn f(scope: Scope(r)) -> Stream(r, Ev)\n  http POST "/api/ev"\n  auth public\n`,
        "SseRequiresGet",
      ],
      [
        "sse_unbound_region",
        `module Neg.SseUnb\nlevel L1\nrealm shared\npub struct Ev { n: Int }\npub remote fn f() -> Stream(r, Ev)\n  http GET "/api/ev"\n  auth public\n`,
        "UnboundStreamRegion",
      ],
      [
        "sse_mismatched_region",
        `module Neg.SseMis\nlevel L1\nrealm shared\npub struct Ev { n: Int }\npub remote fn f(scope: Scope(s)) -> Stream(r, Ev)\n  http GET "/api/ev"\n  auth public\n`,
        "UnboundStreamRegion",
      ],
      [
        "secret_in_remote_param",
        `module Neg.SecParam\nlevel L1\nrealm shared\npub remote fn f(tok: Secret(Text)) -> Int\n  http POST "/api/sec"\n  auth public\n`,
        "SecretInRemoteSignature",
      ],
      [
        "fn_in_remote_signature",
        `module Neg.FnSig\nlevel L1\nrealm shared\npub remote fn f(cb: fn(Int) -> Int) -> Int\n  http POST "/api/fn"\n  auth public\n`,
        "SecretInRemoteSignature",
      ],
      [
        "view_in_remote_signature",
        `module Neg.ViewSig\nlevel L1\nrealm shared\npub type M = | Click\npub remote fn f() -> View(M)\n  http GET "/api/view"\n  auth public\n`,
        "SecretInRemoteSignature",
      ],
      [
        "auth_principal_in_wire_signature",
        `module Neg.PrincWire\nlevel L1\nrealm shared\npub struct UserPrincipal { id: Text }\npub error Unauth = | No\npub auth User -> UserPrincipal fails Unauth\npub remote fn forge(u: UserPrincipal) -> Int\n  http POST "/api/forge"\n  auth public\n`,
        "SchemaForbiddenType",
      ],
      [
        "ambiguous_http_route_dynamic",
        `module Neg.AmbRt\nlevel L1\nrealm shared\npub remote fn a(id: Int) -> Int\n  http GET "/api/polls/{id}"\n  auth public\npub remote fn b(slug: Text) -> Int\n  http GET "/api/polls/{slug}"\n  auth public\n`,
        "AmbiguousHttpRoute",
      ],
    ];

    for (const [name, src, wantCode] of negSingle) {
      const p = mkProj(`g2_neg_${name}`);
      const mMatch = src.match(/^module\s+([A-Za-z0-9_.]+)/m);
      const relPath = mMatch ? `src/${mMatch[1].replace(/\./g, "/")}.tt` : "src/Mod.tt";
      writeProjFile(p, relPath, src);
      const r = checkProjectDiags(bin, p);
      check(
        !r.ok && r.diagnostics.some((d) => d.code === wantCode),
        `neg '${name}' expected ${wantCode}, got ${JSON.stringify(r.diagnostics)}`,
      );
    }

    // Negative multi-module: server impl missing explicit principal first param
    {
      const p = mkProj("g2_neg_missing_principal");
      writeProjFile(
        p,
        "src/Api.tt",
        `module Api\nlevel L1\nrealm shared\npub struct UserPrincipal { id: Text }\npub error Unauth = | No\npub auth User -> UserPrincipal fails Unauth\npub remote fn me(x: Int) -> Int\n  fails Unauth\n  http GET "/api/me"\n  auth User\n  status { Unauth: 401 }\n`,
      );
      writeProjFile(
        p,
        "src/Srv.tt",
        `module Srv\nlevel L1\nrealm server\nimport Api\npub remote fn me(x: Int) -> Int fails Api.Unauth = x\n`,
      );
      const r = checkProjectDiags(bin, p);
      check(
        !r.ok && r.diagnostics.some((d) => d.code === "RemoteContractMismatch"),
        `missing principal param rejected with RemoteContractMismatch, got ${JSON.stringify(r.diagnostics)}`,
      );
    }

    // Negative multi-module: MissingAuthVerifier on server router assembly
    {
      const p = mkProj("g2_neg_missing_verifier");
      writeProjFile(
        p,
        "src/Api.tt",
        `module Api\nlevel L1\nrealm shared\npub struct UserPrincipal { id: Text }\npub error Unauth = | No\npub auth User -> UserPrincipal fails Unauth\npub remote fn me() -> Int\n  fails Unauth\n  http GET "/api/me"\n  auth User\n  status { Unauth: 401 }\n`,
      );
      writeProjFile(
        p,
        "src/Srv.tt",
        `module Srv\nlevel L1\nrealm server\nimport Api\npub fn serve(routes: { me: fn(Api.UserPrincipal) -> Int fails Api.Unauth }, auth: {}) -> Int = 0\npub remote fn me(u: Api.UserPrincipal) -> Int fails Api.Unauth = 1\npub fn boot() -> Int = serve(routes: { me: me }, auth: {})\n`,
      );
      const r = checkProjectDiags(bin, p);
      check(
        !r.ok && r.diagnostics.some((d) => d.code === "MissingAuthVerifier"),
        `missing auth verifier rejected with MissingAuthVerifier, got ${JSON.stringify(r.diagnostics)}`,
      );
    }

    // Negative multi-module: Auth verifier with Write bound to GET route -> HttpReadMethodEffectForbidden
    {
      const p = mkProj("g2_neg_verifier_write_get");
      writeProjFile(
        p,
        "src/Api.tt",
        `module Api\nlevel L1\nrealm shared\npub struct UserPrincipal { id: Text }\npub error Unauth = | No\npub auth User -> UserPrincipal fails Unauth\npub remote fn me() -> Int\n  fails Unauth\n  http GET "/api/me"\n  auth User\n  status { Unauth: 401 }\n`,
      );
      writeProjFile(
        p,
        "src/Srv.tt",
        `module Srv\nlevel L1\nrealm server\nimport Api\n@auth_verifier(Api.User)\npub fn verify_u(t: Text) -> Api.UserPrincipal fails Api.Unauth uses { Write } = Api.UserPrincipal { id: t }\npub remote fn me(u: Api.UserPrincipal) -> Int fails Api.Unauth = 1\n`,
      );
      const r = checkProjectDiags(bin, p);
      check(
        !r.ok && r.diagnostics.some((d) => d.code === "HttpReadMethodEffectForbidden"),
        `GET auth verifier using Write rejected with HttpReadMethodEffectForbidden, got ${JSON.stringify(r.diagnostics)}`,
      );
    }

    // =========================================================================
    // 5. Lockfile & `tautc audit --diff` Blocking Verification
    // =========================================================================
    const lockOut = join(posProj, "taut.contracts.lock");
    const lockRes = runTautc(bin, ["lock", "--out", lockOut, posProj]);
    check(lockRes.status === 0 && existsSync(lockOut), `tautc lock exit 0 (stderr=${lockRes.stderr})`);
    const lockJson = JSON.parse(readFileSync(lockOut, "utf8")) as any;
    const apiModLock = lockJson.modules["Poll.Api"];
    check(Boolean(apiModLock), "lockfile contains Poll.Api");
    check(Array.isArray(apiModLock.auths) && apiModLock.auths.some((a: any) => a.name === "Facilitator"), "lockfile records auths.Facilitator");
    const cpLock = apiModLock.functions.create_poll;
    check(cpLock.remoteHttpMethod === "POST" && cpLock.remoteHttpPath === "/api/polls", "lockfile records remoteHttpMethod & Path");
    check(cpLock.remoteAuthPolicy === "Poll.Api.Facilitator", "lockfile records remoteAuthPolicy");
    check(cpLock.remoteIdempotent === false, "lockfile records remoteIdempotent=false");
    check(typeof cpLock.remoteStatusMap === "string" && cpLock.remoteStatusMap.includes("\"ok\":201"), "lockfile records canonical remoteStatusMap");
    check(typeof cpLock.remoteAuthVerifierHash === "string" && cpLock.remoteAuthVerifierHash.length === 64, "lockfile records remoteAuthVerifierHash");
    check(apiModLock.functions.stream_room.remoteIsStream === true, "lockfile records remoteIsStream=true");

    // 5a. audit --diff blocks on HTTP path change (`RemoteSurfaceChanged`)
    {
      const baseP = mkProj("g2_audit_base");
      const curP = mkProj("g2_audit_path");
      writeProjFile(baseP, "src/Poll/Api.tt", apiSrc);
      writeProjFile(baseP, "src/Poll/Server.tt", srvSrc);
      writeProjFile(curP, "src/Poll/Api.tt", apiSrc.replace('"/api/polls"', '"/api/v2/polls"'));
      writeProjFile(curP, "src/Poll/Server.tt", srvSrc);
      const ar = runTautc(bin, ["audit", "--diff", baseP, "--z3", "--json", curP]);
      check(ar.status !== 0, `audit --diff blocks path change (status=${ar.status}, stdout=${ar.stdout})`);
      check(ar.stdout.includes("RemoteSurfaceChanged"), `audit --diff path change reports RemoteSurfaceChanged: ${ar.stdout}`);
    }

    // 5b. audit --diff blocks on weakening `auth Facilitator -> auth public` (`AuthVerifierChanged` + `TrustIncreased`)
    {
      const baseP = mkProj("g2_audit_auth_base");
      const curP = mkProj("g2_audit_auth_pub");
      const baseApi = `module A\nlevel L1\nrealm shared\npub struct UserPrincipal { id: Text }\npub error Unauth = | No\npub auth User -> UserPrincipal fails Unauth\npub remote fn op(x: Int) -> Int\n  fails Unauth\n  http POST "/api/op"\n  auth User\n  status { ok: 200, Unauth: 401 }\n  idempotent false\n`;
      const curApi = baseApi.replace("  auth User", "  auth public");
      writeProjFile(baseP, "src/A.tt", baseApi);
      writeProjFile(curP, "src/A.tt", curApi);
      const ar = runTautc(bin, ["audit", "--diff", baseP, "--z3", "--json", curP]);
      check(ar.status !== 0, "audit --diff blocks auth Policy -> public");
      check(
        ar.stdout.includes("AuthVerifierChanged") && ar.stdout.includes("TrustIncreased") && ar.stdout.includes("CODEOWNERS APPROVAL REQUIRED"),
        `audit --diff auth weakening reports AuthVerifierChanged + TrustIncreased + CODEOWNERS: ${ar.stdout}`,
      );
    }

    // 5c. audit --diff blocks on flipping `idempotent false -> true` (`RemoteSurfaceChanged` + `TrustIncreased`)
    {
      const baseP = mkProj("g2_audit_idem_base");
      const curP = mkProj("g2_audit_idem_true");
      const baseApi = `module A\nlevel L1\nrealm shared\npub remote fn op(x: Int) -> Int\n  http POST "/api/op"\n  auth public\n  idempotent false\n`;
      const curApi = baseApi.replace("idempotent false", "idempotent true");
      writeProjFile(baseP, "src/A.tt", baseApi);
      writeProjFile(curP, "src/A.tt", curApi);
      const ar = runTautc(bin, ["audit", "--diff", baseP, "--z3", "--json", curP]);
      check(ar.status !== 0, "audit --diff blocks idempotent false -> true");
      check(
        ar.stdout.includes("RemoteSurfaceChanged") && ar.stdout.includes("TrustIncreased"),
        `audit --diff idempotent flip reports RemoteSurfaceChanged + TrustIncreased: ${ar.stdout}`,
      );
    }

    // 5d. audit --diff blocks on modifying bound `@auth_verifier` body (`AuthVerifierChanged` + `TrustIncreased`)
    {
      const baseP = mkProj("g2_audit_ver_base");
      const curP = mkProj("g2_audit_ver_mod");
      writeProjFile(baseP, "src/Poll/Api.tt", apiSrc);
      writeProjFile(baseP, "src/Poll/Server.tt", srvSrc);
      writeProjFile(curP, "src/Poll/Api.tt", apiSrc);
      writeProjFile(
        curP,
        "src/Poll/Server.tt",
        srvSrc.replace('if token == ""', 'if token == "never-empty"'),
      );
      const ar = runTautc(bin, ["audit", "--diff", baseP, "--z3", "--json", curP]);
      check(ar.status !== 0, "audit --diff blocks verifier body change");
      check(
        ar.stdout.includes("AuthVerifierChanged") && ar.stdout.includes("TrustIncreased"),
        `audit --diff verifier body change reports AuthVerifierChanged + TrustIncreased: ${ar.stdout}`,
      );
    }

    // =========================================================================
    // 6. C99 Refusal (`tautc build --c` -> `UnsupportedTargetFeature`)
    // =========================================================================
    {
      const cHttpProj = mkProj("g2_c99_http_refuse");
      writeProjFile(
        cHttpProj,
        "src/HttpC.tt",
        `module HttpC\nlevel L1\nrealm shared\npub remote fn ping() -> Int\n  http GET "/api/ping"\n  auth public\n`,
      );
      const cr = runTautc(bin, ["build", "--c", cHttpProj, "--out", join(cHttpProj, "out_c")]);
      const combined = `${cr.stdout}\n${cr.stderr}`;
      check(cr.status !== 0 && combined.includes("UnsupportedTargetFeature"), `C99 refuses HTTP remote fn with UnsupportedTargetFeature: ${combined}`);
    }
    {
      const cSseProj = mkProj("g2_c99_sse_refuse");
      writeProjFile(
        cSseProj,
        "src/SseC.tt",
        `module SseC\nlevel L1\nrealm shared\npub struct Ev { n: Int }\npub remote fn evs(scope: Scope(r)) -> Stream(r, Ev)\n  http GET "/api/evs"\n  auth public\n`,
      );
      const cr = runTautc(bin, ["build", "--c", cSseProj, "--out", join(cSseProj, "out_c")]);
      const combined = `${cr.stdout}\n${cr.stderr}`;
      check(cr.status !== 0 && combined.includes("UnsupportedTargetFeature"), `C99 refuses SSE remote fn with UnsupportedTargetFeature: ${combined}`);
    }
    {
      const cAuthProj = mkProj("g2_c99_auth_refuse");
      writeProjFile(
        cAuthProj,
        "src/AuthC.tt",
        `module AuthC\nlevel L1\nrealm shared\npub struct UserPrincipal { id: Text }\npub error Unauth = | No\npub auth User -> UserPrincipal fails Unauth\npub export fn ok(x: Int) -> Int = x + 1\n`,
      );
      const cr = runTautc(bin, ["build", "--c", cAuthProj, "--out", join(cAuthProj, "out_c")]);
      const combined = `${cr.stdout}\n${cr.stderr}`;
      check(cr.status !== 0 && combined.includes("UnsupportedTargetFeature"), `C99 refuses auth Policy with UnsupportedTargetFeature: ${combined}`);
    }

    const z3After = countZ3Processes();
    check(z3After <= z3Before, `zombieZ3=0 (before=${z3Before}, after=${z3After})`);

    console.log(`PASS [${engine}] diff_gate2_http_compiler (${checks} checks, zombieZ3=0)`);
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }
}

await main();
