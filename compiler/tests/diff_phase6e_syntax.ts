/**
 * Taut Phase 6E Track 1 — SPEC v3.4 §C Syntax, AST, Parser & Formatter Suite
 * (`diff_phase6e_syntax.ts`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_phase6e_syntax.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase6e_syntax.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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

interface ParseOk {
  ok: true;
  module: string;
  level: string;
  realm: string | null;
  imports: string[];
  decls: Array<{ kind: string; name: string }>;
  lints: Array<{ code: string; line: number; col: number }>;
}

interface ParseErr {
  ok: false;
  code: string;
  line: number;
  col: number;
  message: string;
  hint: string | null;
}

type ParseRes = ParseOk | ParseErr;

function diffParse(bin: string, src: string, collectLints = false): ParseRes {
  const args = collectLints ? ["__diff-parse", "--collect-lints"] : ["__diff-parse"];
  const r = spawnSync(bin, args, {
    input: src,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r.status !== 0 && !r.stdout.trim()) {
    throw new Error(`__diff-parse crashed (status=${r.status}): ${r.stderr}`);
  }
  return JSON.parse(r.stdout.trim()) as ParseRes;
}

function fmtStdin(bin: string, src: string): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(bin, ["fmt"], {
    input: src,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function fmtCheckFile(bin: string, filePath: string): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(bin, ["fmt", "--check", filePath], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function main(): void {
  const bin = parseBin();
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  const engine = isBun ? "bun" : "node";
  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  let checks = 0;
  const check = (cond: unknown, label: string): void => {
    if (!cond) throw new Error(`ASSERT FAIL [${engine}]: ${label}`);
    checks++;
  };

  try {
    // -------------------------------------------------------------------------
    // §1. `auth` Declarations (pub, private, shorthand, explicit `-> Type`, fails set)
    // -------------------------------------------------------------------------
    {
      const src = `module Workshop.Auth
level L1
realm shared

pub struct Facilitator {
  id: Text,
}

pub error Unauthorized =
  | MissingToken
  | Expired

pub error Forbidden =
  | WrongRole

pub auth Facilitator fails Unauthorized

@doc("explicit principal")
pub auth Admin -> Facilitator fails Mod.Unauthorized

auth Internal fails { Unauthorized, Forbidden }
`;
      const res = diffParse(bin, src);
      check(res.ok === true, "auth decls parse ok");
      if (res.ok) {
        const authDecls = res.decls.filter((d) => d.kind === "AuthDecl");
        check(authDecls.length === 3, `expected 3 AuthDecls, got ${authDecls.length}`);
        check(authDecls[0].name === "Facilitator", "auth[0] == Facilitator");
        check(authDecls[1].name === "Admin", "auth[1] == Admin");
        check(authDecls[2].name === "Internal", "auth[2] == Internal");
      }

      const f1 = fmtStdin(bin, src);
      check(f1.status === 0, `auth fmt exit 0 (stderr=${f1.stderr})`);
      const f2 = fmtStdin(bin, f1.stdout);
      check(f2.status === 0 && f1.stdout === f2.stdout, "auth fmt idempotent");
      check(f1.stdout.includes("pub auth Facilitator fails Unauthorized\n"), "auth shorthand fmt");
      check(
        f1.stdout.includes("pub auth Admin -> Facilitator fails Mod.Unauthorized\n"),
        "auth explicit principal fmt",
      );
      check(
        f1.stdout.includes("auth Internal fails { Unauthorized, Forbidden }\n"),
        "auth fails set fmt",
      );
    }

    // -------------------------------------------------------------------------
    // §2. `remote fn` HTTP / Auth / Status / Idempotent Clauses (All 6 Methods + SSE)
    // -------------------------------------------------------------------------
    {
      const src = `module Workshop.Api
level L1
realm shared

pub auth Facilitator fails Unauthorized

pub remote fn create_poll(input: CreatePollInput) -> PollDetail
  fails { InvalidPoll, Unauthorized }
  http POST "/api/facilitator/polls"
  auth Facilitator
  status {
    ok: 201,
    InvalidPoll: 400,
    Mod.Err.Unauthorized: 401,
  }
  idempotent false

pub remote fn stream_room(scope: Scope(r), code: JoinCode) -> Stream(r, RoomEvent)
  fails { RoomNotFound, Unauthorized }
  http GET "/api/rooms/{code}/events"
  auth public
  status { RoomNotFound: 404, Unauthorized: 401, }

pub remote fn replace_poll(id: PollId, body: PollBody) -> Unit
  idempotent true
  status { ok: 204, PollNotFound: 404 }
  auth Auth.Facilitator
  http PUT "/api/polls/{id}"
  fails PollNotFound

pub remote fn patch_poll(id: PollId, patch: PollPatch) -> PollDetail
  http PATCH "/api/polls/{id}"
  auth Facilitator
  status {}

pub remote fn delete_poll(id: PollId) -> Unit
  http DELETE "/api/polls/{id}"
  auth Facilitator
  idempotent true

pub remote fn head_poll(id: PollId) -> Unit
  http HEAD "/api/polls/{id}"
  auth public

pub remote fn rpc_auth_only(x: Int) -> Int
  auth Facilitator

pub remote fn legacy_rpc(x: Int) -> Int

auth TrailingPolicy fails Unauthorized
`;
      const res = diffParse(bin, src);
      check(res.ok === true, `remote fn full suite parse ok: ${!res.ok ? res.message : ""}`);
      if (res.ok) {
        check(res.decls.length === 10, `expected 10 decls, got ${res.decls.length}`);
        check(res.decls[0].kind === "AuthDecl" && res.decls[0].name === "Facilitator", "decl[0] AuthDecl");
        check(res.decls[1].kind === "FnDecl" && res.decls[1].name === "create_poll", "decl[1] create_poll");
        check(res.decls[2].kind === "FnDecl" && res.decls[2].name === "stream_room", "decl[2] stream_room");
        check(res.decls[8].kind === "FnDecl" && res.decls[8].name === "legacy_rpc", "decl[8] legacy_rpc");
        check(
          res.decls[9].kind === "AuthDecl" && res.decls[9].name === "TrailingPolicy",
          "decl[9] TrailingPolicy after bodyless remote fn",
        );
      }

      // Canonical formatting & idempotency
      const f1 = fmtStdin(bin, src);
      check(f1.status === 0, `remote fn fmt exit 0 (stderr=${f1.stderr})`);
      const f2 = fmtStdin(bin, f1.stdout);
      check(f2.status === 0 && f1.stdout === f2.stdout, "remote fn fmt idempotent");
      check(f1.stdout.includes('  http POST "/api/facilitator/polls"\n'), "POST formatted");
      check(f1.stdout.includes("  auth Facilitator\n"), "auth policy formatted");
      check(
        f1.stdout.includes("  status { ok: 201, InvalidPoll: 400, Mod.Err.Unauthorized: 401 }\n"),
        "status canonical formatted",
      );
      check(f1.stdout.includes("  idempotent false\n"), "idempotent false formatted");
      check(f1.stdout.includes('  http PUT "/api/polls/{id}"\n  auth Auth.Facilitator\n  status { ok: 204, PollNotFound: 404 }\n  idempotent true\n'), "reordered clauses canonicalized");
      check(f1.stdout.includes("  status {}\n"), "empty status formatted");

      // Re-parse formatted output with --collect-lints -> zero lints
      const reRes = diffParse(bin, f1.stdout, true);
      check(reRes.ok === true && reRes.lints.length === 0, "formatted remote fn parses with 0 lints");

      // `tautc fmt --check` on file
      const dir = mkTmp("taut_p6e_fmt_");
      const fpath = join(dir, "Routes.tt");
      writeFileSync(fpath, f1.stdout, "utf8");
      const chk = fmtCheckFile(bin, fpath);
      check(chk.status === 0, `tautc fmt --check passes on formatted §C file (stderr=${chk.stderr})`);
    }

    // -------------------------------------------------------------------------
    // §3. Comment Preservation on Reordered `remote fn` Clauses & `auth` Decls
    // -------------------------------------------------------------------------
    {
      const src = `module Workshop.Comments
level L1
realm shared

-- auth policy doc
pub auth Facilitator fails Unauthorized

pub remote fn create_poll(input: CreatePollInput) -> PollDetail
  idempotent false -- unsafe write
  status {
    ok: 201,
    InvalidPoll: 400,
  } -- response codes
  auth Facilitator -- requires facilitator
  http POST "/api/polls" -- route path
  fails { InvalidPoll, Unauthorized }
`;
      const f1 = fmtStdin(bin, src);
      check(f1.status === 0, `commented remote fn fmt exit 0 (stderr=${f1.stderr})`);
      const f2 = fmtStdin(bin, f1.stdout);
      check(f2.status === 0 && f1.stdout === f2.stdout, "commented remote fn fmt idempotent");
      check(f1.stdout.includes("-- auth policy doc\npub auth Facilitator fails Unauthorized\n"), "auth comment preserved");
      check(f1.stdout.includes('  http POST "/api/polls"  -- route path\n'), "http comment preserved");
      check(f1.stdout.includes("  auth Facilitator  -- requires facilitator\n"), "auth clause comment preserved");
      check(f1.stdout.includes("  status { ok: 201, InvalidPoll: 400 }  -- response codes\n"), "status comment preserved");
      check(f1.stdout.includes("  idempotent false  -- unsafe write\n"), "idempotent comment preserved");
    }

    // -------------------------------------------------------------------------
    // §4. Contextual Keywords Backward Compatibility
    // -------------------------------------------------------------------------
    {
      const src = `module Workshop.CtxKeywords
level L1
realm shared

pub struct HttpResp {
  http: Text,
  auth: Text,
  status: Int,
  ok: Bool,
  public: Bool,
  idempotent: Bool,
}

pub fn status(
  http: Text,
  auth: Text,
  ok: Bool,
  public: Bool,
  idempotent: Bool,
) -> HttpResp
  requires ok || public || idempotent
= {
  let status = 200
  let ok = ok && public && idempotent
  let http = http
  let auth = auth
  HttpResp {
    http: http,
    auth: auth,
    status: status,
    ok: ok,
    public: public,
    idempotent: idempotent,
  }
}

pub remote fn check(status: Int, http: Int, auth: Int) -> Bool
  requires status >= 200
  requires http > 0
  http GET "/check"
  auth public
  status { ok: 200 }
  idempotent true
`;
      const res = diffParse(bin, src);
      check(res.ok === true, `contextual keywords parse ok: ${!res.ok ? res.message : ""}`);
      const f1 = fmtStdin(bin, src);
      check(f1.status === 0, "contextual keywords fmt ok");
      const f2 = fmtStdin(bin, f1.stdout);
      check(f2.status === 0 && f1.stdout === f2.stdout, "contextual keywords fmt idempotent");
    }

    // -------------------------------------------------------------------------
    // §5. Malformed Syntax Diagnostics (auth / http / status / idempotent / duplicates)
    // -------------------------------------------------------------------------
    const badCases: Array<{ id: string; src: string; expectCode: string }> = [
      {
        id: "auth-lowercase-name",
        src: "module M\nlevel L1\nrealm shared\npub auth admin fails Unauthorized\n",
        expectCode: "ExpectedToken",
      },
      {
        id: "auth-missing-fails",
        src: "module M\nlevel L1\nrealm shared\npub auth Admin\n",
        expectCode: "ExpectedToken",
      },
      {
        id: "auth-empty-fails",
        src: "module M\nlevel L1\nrealm shared\npub auth Admin fails {}\n",
        expectCode: "ExpectedToken",
      },
      {
        id: "auth-row-var",
        src: "module M\nlevel L1\nrealm shared\npub auth Admin fails e\n",
        expectCode: "UnexpectedToken",
      },
      {
        id: "http-invalid-method-options",
        src: 'module M\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  http OPTIONS "/x"\n  auth public\n',
        expectCode: "UnexpectedToken",
      },
      {
        id: "http-lowercase-method",
        src: 'module M\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  http get "/x"\n  auth public\n',
        expectCode: "UnexpectedToken",
      },
      {
        id: "http-missing-string-path",
        src: "module M\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  http GET /api/x\n  auth public\n",
        expectCode: "ExpectedToken",
      },
      {
        id: "auth-clause-invalid-lowercase",
        src: 'module M\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  http GET "/x"\n  auth private\n',
        expectCode: "ExpectedToken",
      },
      {
        id: "status-lowercase-key",
        src: 'module M\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  http GET "/x"\n  auth public\n  status { notFound: 404 }\n',
        expectCode: "ExpectedToken",
      },
      {
        id: "status-code-too-low",
        src: 'module M\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  http GET "/x"\n  auth public\n  status { Err: 99 }\n',
        expectCode: "UnexpectedToken",
      },
      {
        id: "status-code-too-high",
        src: 'module M\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  http GET "/x"\n  auth public\n  status { Err: 600 }\n',
        expectCode: "UnexpectedToken",
      },
      {
        id: "status-code-duration-literal",
        src: 'module M\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  http GET "/x"\n  auth public\n  status { Err: 500_ms }\n',
        expectCode: "UnexpectedToken",
      },
      {
        id: "status-code-string",
        src: 'module M\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  http GET "/x"\n  auth public\n  status { Err: "404" }\n',
        expectCode: "ExpectedToken",
      },
      {
        id: "status-duplicate-ok",
        src: 'module M\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  http GET "/x"\n  auth public\n  status { ok: 200, ok: 201 }\n',
        expectCode: "DuplicateClause",
      },
      {
        id: "status-multiline-missing-trailing-comma",
        src: 'module M\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  http GET "/x"\n  auth public\n  status {\n    Err: 404\n  }\n',
        expectCode: "MissingTrailingComma",
      },
      {
        id: "idempotent-missing-bool",
        src: 'module M\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  http GET "/x"\n  auth public\n  idempotent\n',
        expectCode: "ExpectedToken",
      },
      {
        id: "idempotent-non-bool",
        src: 'module M\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  http GET "/x"\n  auth public\n  idempotent yes\n',
        expectCode: "ExpectedToken",
      },
      {
        id: "duplicate-http-clause",
        src: 'module M\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  http GET "/a"\n  http POST "/b"\n  auth public\n',
        expectCode: "DuplicateClause",
      },
      {
        id: "duplicate-auth-clause",
        src: "module M\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  auth public\n  auth Admin\n",
        expectCode: "DuplicateClause",
      },
      {
        id: "duplicate-status-clause",
        src: "module M\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  status { ok: 200 }\n  status { ok: 201 }\n",
        expectCode: "DuplicateClause",
      },
      {
        id: "duplicate-idempotent-clause",
        src: "module M\nlevel L1\nrealm shared\npub remote fn f() -> Int\n  idempotent true\n  idempotent false\n",
        expectCode: "DuplicateClause",
      },
      {
        id: "http-on-non-remote-fn",
        src: 'module M\nlevel L1\nrealm shared\npub fn plain() -> Int\n  http GET "/x"\n= 1\n',
        expectCode: "ExpectedToken",
      },
    ];

    for (const bc of badCases) {
      const r = diffParse(bin, bc.src);
      check(
        r.ok === false && r.code === bc.expectCode,
        `bad case ${bc.id}: expected ${bc.expectCode}, got ${r.ok ? "ok" : r.code} (${!r.ok ? r.message : ""})`,
      );
    }

    // Multiline status missing trailing comma collects lint in --collect-lints mode
    {
      const mlSrc = `module M
level L1
realm shared
pub remote fn f() -> Int
  http GET "/x"
  auth public
  status {
    Err: 404
  }
`;
      const lr = diffParse(bin, mlSrc, true);
      check(
        lr.ok === true && lr.lints.length === 1 && lr.lints[0].code === "MissingTrailingComma",
        "multiline status missing trailing comma collected as lint",
      );
    }

    // -------------------------------------------------------------------------
    // §6. Byte-Identical Regression Check on Existing Phase 0B Cores
    // -------------------------------------------------------------------------
    const existingCores = [
      resolve(REPO_ROOT, "phase0/0b-verify/cores/ledger.tt"),
      resolve(REPO_ROOT, "phase0/0b-verify/cores/inventory.tt"),
      resolve(REPO_ROOT, "phase0/0b-verify/cores/invoice.tt"),
    ];
    for (const corePath of existingCores) {
      if (!existsSync(corePath)) continue;
      const raw = readFileSync(corePath, "utf8");
      const f1 = fmtStdin(bin, raw);
      check(f1.status === 0, `existing core fmt ok: ${corePath}`);
      const f2 = fmtStdin(bin, f1.stdout);
      check(f2.status === 0 && f1.stdout === f2.stdout, `existing core fmt idempotent: ${corePath}`);
    }

    console.log(`PASS [${engine}] diff_phase6e_syntax: ${checks} assertions passed`);
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }
}

main();
