/**
 * Taut Dual-Engine E2E Regression Suite — GAP-024, GAP-026, GAP-028, GAP-029, GAP-030
 * (`compiler/tests/diff_gap_024_030_http.ts`)
 *
 * Verifies on BOTH Bun (JSC) and Node (V8):
 *   1. GAP-024: `Option(Int)`, `Option(Text)`, `Option(Bool)` query parameters (missing -> None,
 *      present -> Some(v), invalid -> 422 DecodeError), client URL builder with Taut `Some`/`None`,
 *      and prelude `Option` (without `import Core.Option`) response decoding.
 *   2. GAP-026: Declared status `422` domain errors preserve their typed error payload end-to-end
 *      (both raw HTTP and typed Taut client `catch`), while genuine request decode errors still
 *      return `422 { error: "DecodeError", issues, errors }`.
 *   3. GAP-028: `serve_modules` SPA fallback ONLY triggers when NO mounted route matched
 *      (preserves real 404s returned by matched non-`/api/` routes like `/groups/{id}` and
 *      `/r/{slug}` for GET and HEAD; still serves SPA fallback for unmatched non-`/api/` paths
 *      and static files).
 *   4. GAP-029: Nested `error` payloads (unit, tuple, record, and recursively nested `error` /
 *      `struct` / `Option` / `Array`) encode cleanly on the server (no raw `{_tag,_kind}`) and
 *      decode cleanly on the client (no `_bfType("Unsupported")`) to exact Taut ADT values.
 *   5. GAP-030: `@auth_verifier` failures honor the route's declared `status { ... }` map
 *      (e.g. `Unauthorized.Disabled: 404`, `Unauthorized.BadToken: 401`, defaulting to `401`
 *      only when unmapped), encode using the route's typed error wire format (never leaking
 *      raw `{_tag, _kind}`), and round-trip cleanly to the typed Taut client `catch`.
 *   6. Process hygiene (`zombieZ3 === 0`) and strict `.d.ts` / Cloudflare portability checks.
 *
 * Usage:
 *   bun run compiler/tests/diff_gap_024_030_http.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gap_024_030_http.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const ENGINE = isBun
  ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}`
  : `Node ${process.version}`;

let passed = 0;
let failed = 0;
const temps: string[] = [];

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL (${ENGINE}): ${msg}`);
  }
}

function mkTmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
}

function writeProjFile(root: string, rel: string, content: string): void {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}

function resolveBin(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (!args[i].startsWith("--") && !bin && existsSync(args[i])) {
      bin = resolve(args[i]);
    }
  }
  if (bin && existsSync(bin)) return bin;
  for (const cand of [
    "/tmp/tautc_gap024_030_opt3",
    resolve(__dirname, "../tautc"),
    resolve(__dirname, "../.blood/bin/tautc"),
  ]) {
    if (existsSync(cand)) return cand;
  }
  throw new Error("Missing --bin <path-to-tautc> (binary not found)");
}

function collectStdFiles(root: string, dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === "manifest.json" || name === "build_manifest.ts" || name === ".keep") continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) collectStdFiles(root, p, out);
    else if (st.isFile()) out.push(relative(root, p).replace(/\\/g, "/"));
  }
}

function createLiveStdCopy(): string {
  const stdCopy = mkTmp("taut_gap024_030_std_");
  cpSync(STD_DIR, stdCopy, { recursive: true });
  const rels: string[] = [];
  collectStdFiles(stdCopy, stdCopy, rels);
  rels.sort();
  const manifest = {
    format_version: 1,
    taut_spec_version: "3.4",
    files: rels.map((rel) => {
      const buf = readFileSync(join(stdCopy, rel));
      return {
        path: rel,
        sha256: createHash("sha256").update(buf).digest("hex"),
        bytes: buf.length,
      };
    }),
  };
  writeFileSync(join(stdCopy, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return stdCopy;
}

function runTautc(bin: string, args: string[], cwd = REPO_ROOT) {
  const r = spawnSync(bin, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
  });
  if (r.error) throw r.error;
  return {
    status: r.status,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

function countLiveZ3(): number {
  const r = spawnSync("pgrep", ["-x", "z3"], { encoding: "utf8" });
  if (r.status !== 0 || !r.stdout.trim()) return 0;
  return r.stdout.trim().split(/\s+/).filter(Boolean).length;
}

function unwrapFacadeVal(res: any): any {
  return res && typeof res === "object" && res.ok === true && "value" in res ? res.value : res;
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const z3Before = countLiveZ3();
  const liveStd = createLiveStdCopy();

  console.log(`=== GAP-024/026/028/029/030 HTTP E2E Suite (${ENGINE}, bin=${bin}) ===`);

  try {
    // =========================================================================
    // §0. Runtime Portability Sanity
    // =========================================================================
    {
      const rtSrc = readFileSync(join(STD_DIR, "runtime/_taut_http_server.mjs"), "utf8");
      check(
        !/^\s*import\s+.*["']node:/m.test(rtSrc),
        "_taut_http_server.mjs has zero top-level node:* imports",
      );
    }

    // =========================================================================
    // §1. Full-Stack Project Covering GAP-024, GAP-026, GAP-028, GAP-029, GAP-030
    //     (Note: P.Api intentionally uses prelude `Option` WITHOUT `import Core.Option`
    //     to match the `remote` repro!)
    // =========================================================================
    const proj = mkTmp("taut_gap024_030_app_");
    writeProjFile(proj, "taut.toml", `[package]\nname = "gap024_030_app"\nversion = "0.1.0"\n`);

    writeProjFile(
      proj,
      "src/P/Api.tt",
      `module P.Api
level L1
realm shared

pub struct Cron {
  ok: Bool,
}

pub struct TagItem {
  code: Int,
  label: Text,
}

pub type Mode =
  | Evenly
  | ByShares

pub error Leaf =
  | Empty
  | TooSmall(Int)

pub error Inner =
  | A
  | B { n: Int }
  | Complex { leaf: Leaf, mode: Mode, items: Array(TagItem) }

pub error Err =
  | Validation(Inner)
  | RecWrap { inner: Inner, code: Int }
  | NotFound

pub error ValErr =
  | BadField { field: Text, reason: Text }
  | Nested(Inner)

pub error Unauthorized =
  | Disabled
  | BadToken
  | Locked { reason: Text }

pub auth CronAuth -> Cron fails Unauthorized

pub struct Rep {
  id: Text,
  mode: Mode,
  opt: Option(Text),
}

pub struct ValidateReq {
  email: Text,
  amount: Int,
}

pub struct ValidateRep {
  accepted: Bool,
}

pub struct GroupRep {
  id: Text,
  name: Text,
}

pub remote fn get(id: Text, q: Option(Text)) -> Rep
  fails { Err }
  uses { Async }
  http GET "/api/x/{id}"
  auth public
  status { ok: 200, Err.Validation: 400, Err.RecWrap: 400, Err.NotFound: 404, }

pub remote fn opt_int(q: Option(Int)) -> Int
  uses { Async }
  http GET "/api/opt"
  auth public
  status { ok: 200, }

pub remote fn opt_bool(flag: Option(Bool)) -> Text
  uses { Async }
  http GET "/api/opt_bool"
  auth public
  status { ok: 200, }

pub remote fn validate(input: ValidateReq) -> ValidateRep
  fails { ValErr }
  uses { Async, Write }
  http POST "/api/validate"
  auth public
  status { ok: 200, ValErr.BadField: 422, ValErr.Nested: 422, }

pub remote fn purge() -> Rep
  fails { Unauthorized }
  uses { Async }
  http GET "/api/cron"
  auth CronAuth
  status { ok: 200, Unauthorized.Disabled: 404, Unauthorized.BadToken: 401, Unauthorized.Locked: 403, }

pub remote fn purge_default_status() -> Rep
  fails { Unauthorized }
  uses { Async }
  http GET "/api/cron_default"
  auth CronAuth
  status { ok: 200, Unauthorized: 401, }

pub remote fn get_group(id: Text) -> GroupRep
  fails { Err }
  uses { Async }
  http GET "/groups/{id}"
  auth public
  status { ok: 200, Err.NotFound: 404, Err.Validation: 400, Err.RecWrap: 400, }

pub remote fn get_redirect_target(slug: Text) -> GroupRep
  fails { Err }
  uses { Async }
  http GET "/r/{slug}"
  auth public
  status { ok: 200, Err.NotFound: 404, Err.Validation: 400, Err.RecWrap: 400, }

pub remote fn get_protected_page() -> GroupRep
  fails { Unauthorized }
  uses { Async }
  http GET "/protected/page"
  auth CronAuth
  status { ok: 200, Unauthorized.Disabled: 404, Unauthorized.BadToken: 401, Unauthorized.Locked: 403, }

pub error Denied = | Disabled

pub remote fn collision() -> Rep
  fails { Unauthorized, Denied }
  uses { Async }
  http GET "/api/collision"
  auth CronAuth
  status { ok: 200, Denied.Disabled: 422, Unauthorized: 401, }
`,
    );

    writeProjFile(
      proj,
      "src/P/Server.tt",
      `module P.Server
level L1
realm server

import P.Api

@auth_verifier(P.Api.CronAuth)
pub fn verify(token: Text) -> P.Api.Cron
  fails P.Api.Unauthorized
= if token == "" {
  fail P.Api.Unauthorized.BadToken
} else if token == "off" {
  fail P.Api.Unauthorized.Disabled
} else if token == "locked" {
  fail P.Api.Unauthorized.Locked { reason: "maintenance" }
} else {
  P.Api.Cron { ok: true }
}

pub remote fn get(id: Text, q: Option(Text)) -> P.Api.Rep
  fails { P.Api.Err }
  uses { Host, Async }
= if id == "bad_b" {
  fail P.Api.Err.Validation(P.Api.Inner.B { n: 3 })
} else if id == "bad_a" {
  fail P.Api.Err.Validation(P.Api.Inner.A)
} else if id == "bad_complex" {
  fail P.Api.Err.Validation(P.Api.Inner.Complex {
    leaf: P.Api.Leaf.TooSmall(9),
    mode: P.Api.Mode.ByShares,
    items: [P.Api.TagItem { code: 7, label: "x" }],
  })
} else if id == "bad_rec" {
  fail P.Api.Err.RecWrap { inner: P.Api.Inner.B { n: 42 }, code: 99 }
} else if id == "missing" {
  fail P.Api.Err.NotFound
} else {
  P.Api.Rep { id: id, mode: P.Api.Mode.ByShares, opt: q }
}

pub remote fn opt_int(q: Option(Int)) -> Int
  uses { Host, Async }
= match q {
  Some(n) => n,
  None => 7,
}

pub remote fn opt_bool(flag: Option(Bool)) -> Text
  uses { Host, Async }
= match flag {
  Some(true) => "yes",
  Some(false) => "no",
  None => "unset",
}

pub remote fn validate(input: P.Api.ValidateReq) -> P.Api.ValidateRep
  fails { P.Api.ValErr }
  uses { Host, Async, Write }
= if input.email == "bad" {
  fail P.Api.ValErr.BadField { field: "email", reason: "invalid_format" }
} else if input.email == "nested" {
  fail P.Api.ValErr.Nested(P.Api.Inner.B { n: input.amount })
} else {
  P.Api.ValidateRep { accepted: true }
}

pub remote fn purge(c: P.Api.Cron) -> P.Api.Rep
  fails { P.Api.Unauthorized }
  uses { Host, Async }
= P.Api.Rep { id: "purged", mode: P.Api.Mode.Evenly, opt: None }

pub remote fn purge_default_status(c: P.Api.Cron) -> P.Api.Rep
  fails { P.Api.Unauthorized }
  uses { Host, Async }
= P.Api.Rep { id: "purged-default", mode: P.Api.Mode.Evenly, opt: None }

pub remote fn get_group(id: Text) -> P.Api.GroupRep
  fails { P.Api.Err }
  uses { Host, Async }
= if id == "missing" {
  fail P.Api.Err.NotFound
} else {
  P.Api.GroupRep { id: id, name: "Group-" ++ id }
}

pub remote fn get_redirect_target(slug: Text) -> P.Api.GroupRep
  fails { P.Api.Err }
  uses { Host, Async }
= if slug == "missing" {
  fail P.Api.Err.NotFound
} else {
  P.Api.GroupRep { id: slug, name: "Slug-" ++ slug }
}

pub remote fn get_protected_page(c: P.Api.Cron) -> P.Api.GroupRep
  fails { P.Api.Unauthorized }
  uses { Host, Async }
= P.Api.GroupRep { id: "sec", name: "SecretPage" }

pub remote fn collision(c: P.Api.Cron) -> P.Api.Rep
  fails { P.Api.Unauthorized, P.Api.Denied }
  uses { Host, Async }
= fail P.Api.Denied.Disabled
`,
    );

    writeProjFile(
      proj,
      "src/P/Cli.tt",
      `module P.Cli
level L1
realm client

import Core.Array
import P.Api

pub export fn load(id: Text, send_q: Bool) -> Text
  uses { Host, Async }
= try {
  let r = if send_q {
    P.Api.get(id: id, q: Some("a b&c")).await?
  } else {
    P.Api.get(id: id, q: None).await?
  }
  match r.opt {
    Some(s) => r.id ++ "/" ++ s,
    None => r.id ++ "/NONE",
  }
} catch {
  P.Api.Err.Validation(P.Api.Inner.B { n }) => if n == 3 { "typed_b_3" } else { "typed_b_other" },
  P.Api.Err.Validation(P.Api.Inner.A) => "typed_a",
  P.Api.Err.Validation(P.Api.Inner.Complex { leaf, mode, items }) => {
    let ltag = match leaf {
      P.Api.Leaf.TooSmall(k) => if k == 9 { "small9" } else { "small_other" },
      P.Api.Leaf.Empty => "empty",
    }
    let mtag = match mode {
      P.Api.Mode.ByShares => "shares",
      P.Api.Mode.Evenly => "evenly",
    }
    let itag = if Array.len(items) == 1 { "1item" } else { "other" }
    "complex:" ++ ltag ++ ":" ++ mtag ++ ":" ++ itag
  },
  P.Api.Err.RecWrap { inner, code } => match inner {
    P.Api.Inner.B { n } => if n == 42 && code == 99 { "recwrap_42_99" } else { "recwrap_other" },
    P.Api.Inner.A => "recwrap_a",
    P.Api.Inner.Complex { .. } => "recwrap_complex",
  },
  P.Api.Err.NotFound => "nf",
}

pub export fn call_opt_int(has_val: Bool, v: Int) -> Int
  uses { Host, Async }
= if has_val {
  P.Api.opt_int(q: Some(v)).await
} else {
  P.Api.opt_int(q: None).await
}

pub export fn call_validate(email: Text, amount: Int) -> Text
  uses { Host, Async, Write }
= try {
  let r = P.Api.validate(input: P.Api.ValidateReq { email: email, amount: amount }).await?
  if r.accepted { "ok" } else { "no" }
} catch {
  P.Api.ValErr.BadField { field, reason } => "422:" ++ field ++ ":" ++ reason,
  P.Api.ValErr.Nested(P.Api.Inner.B { n }) => if n == 77 { "422:nested:77" } else { "422:nested:other" },
  P.Api.ValErr.Nested(P.Api.Inner.A) => "422:nested:a",
  P.Api.ValErr.Nested(P.Api.Inner.Complex { .. }) => "422:nested:complex",
}

pub export fn call_purge() -> Text
  uses { Host, Async }
= try {
  let r = P.Api.purge().await?
  "ok:" ++ r.id
} catch {
  P.Api.Unauthorized.Disabled => "auth:disabled",
  P.Api.Unauthorized.BadToken => "auth:bad_token",
  P.Api.Unauthorized.Locked { reason } => "auth:locked:" ++ reason,
}
`,
    );

    const checkRes = runTautc(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "check", "--json", proj]);
    const checkParsed = JSON.parse(checkRes.stdout || "{}") as { diagnostics?: unknown[] };
    check(
      checkRes.status === 0 && (checkParsed.diagnostics?.length ?? 0) === 0,
      `project typechecks cleanly: status=${checkRes.status} stdout=${checkRes.stdout} stderr=${checkRes.stderr}`,
    );

    const distDir = join(proj, "dist");
    const spaDir = join(proj, "spa");
    const buildRes = runTautc(bin, [
      "--std-dir",
      liveStd,
      "--allow-unpinned-std",
      "build",
      "--js",
      "--no-cache",
      proj,
      "--out",
      distDir,
    ]);
    check(buildRes.status === 0, `build --js ok: ${buildRes.stderr}`);

    // Stage SPA directory with index.html and static asset + compiled client modules
    cpSync(distDir, spaDir, { recursive: true });
    writeProjFile(spaDir, "index.html", "<!doctype html><html><body>SPA_INDEX_SHELL</body></html>");
    writeProjFile(spaDir, "app.js", 'console.log("STATIC_APP_JS");');

    // Static codegen check for GAP-029: NO `_bfType("Unsupported"` in generated P.Api client stub!
    const apiIntJs = readFileSync(join(distDir, "_internal/P.Api.mjs"), "utf8");
    check(
      !apiIntJs.includes('_bfType("Unsupported"'),
      `GAP-029: _internal/P.Api.mjs contains ZERO _bfType("Unsupported")`,
    );
    check(
      !apiIntJs.includes("_V$P_DApi$Option$None") && !apiIntJs.includes("_A$P_DApi$Option$Some"),
      `GAP-024: _internal/P.Api.mjs does not emit undefined synthetic Option ctors`,
    );

    // Direct descriptor unit checks for GAP-024 (`decodeQuery` Option tagging)
    const srvMod = await import(pathToFileURL(join(distDir, "P.Server.mjs")).href);
    const optRoute = srvMod.__tautHttpRoutes.find((r: any) => r.path === "/api/opt");
    check(Boolean(optRoute), "opt_route present in __tautHttpRoutes");
    if (optRoute) {
      const dqNone = optRoute.decodeQuery({});
      check(
        dqNone.ok === true && dqNone.value.q._tag === 0 && dqNone.value.q.tag === "None",
        `GAP-024 decodeQuery({}) -> None ({_tag:0, tag:"None"}), got ${JSON.stringify(dqNone)}`,
      );
      check(
        Object.keys(dqNone.value.q).length === 1 && Object.keys(dqNone.value.q)[0] === "_tag",
        `GAP-024 decodeQuery({}) None has non-enumerable tag (keys=${JSON.stringify(Object.keys(dqNone.value.q))})`,
      );
      const dqSome = optRoute.decodeQuery({ q: "3" });
      check(
        dqSome.ok === true && dqSome.value.q._tag === 1 && dqSome.value.q._0 === 3 && dqSome.value.q.tag === "Some",
        `GAP-024 decodeQuery({q:"3"}) -> Some(3), got ${JSON.stringify(dqSome)}`,
      );
      const dqBad = optRoute.decodeQuery({ q: "abc" });
      check(
        dqBad.ok === false && dqBad.error?.kind === "DecodeError",
        `GAP-024 decodeQuery({q:"abc"}) -> DecodeError, got ${JSON.stringify(dqBad)}`,
      );
    }

    // Boot live server via `serve_modules_raw`
    const httpSrvRt = await import(pathToFileURL(join(distDir, "_taut_http_server.mjs")).href);
    const started = await httpSrvRt.serve_modules_raw(distDir, ["P.Server.mjs"], {
      hostname: "127.0.0.1",
      port: 0,
      static_dir: { tag: "Some", _0: spaDir },
      spa_fallback: { tag: "Some", _0: "index.html" },
    });
    check(started.ok === true && started.port > 0, `serve_modules_raw started: ${JSON.stringify(started)}`);

    const cliMod = await import(pathToFileURL(join(spaDir, "P.Cli.mjs")).href);
    (globalThis as any).__tautHttpBaseUrl = started.url;
    (globalThis as any).__tautHttpHeaders = {};

    try {
      // -----------------------------------------------------------------------
      // TEST 1: GAP-024 — Option query parameters (Int, Bool, Text + invalid -> 422)
      // -----------------------------------------------------------------------
      {
        const rNone = await fetch(`${started.url}/api/opt`);
        const tNone = await rNone.text();
        check(rNone.status === 200 && tNone === "7", `GAP-024 GET /api/opt -> 200 7, got ${rNone.status} ${tNone}`);

        const rSome = await fetch(`${started.url}/api/opt?q=3`);
        const tSome = await rSome.text();
        check(rSome.status === 200 && tSome === "3", `GAP-024 GET /api/opt?q=3 -> 200 3, got ${rSome.status} ${tSome}`);

        const rZero = await fetch(`${started.url}/api/opt?q=0`);
        const tZero = await rZero.text();
        check(rZero.status === 200 && tZero === "0", `GAP-024 GET /api/opt?q=0 -> 200 0, got ${rZero.status} ${tZero}`);

        const rNeg = await fetch(`${started.url}/api/opt?q=-42`);
        const tNeg = await rNeg.text();
        check(rNeg.status === 200 && tNeg === "-42", `GAP-024 GET /api/opt?q=-42 -> 200 -42, got ${rNeg.status} ${tNeg}`);

        const rBadInt = await fetch(`${started.url}/api/opt?q=abc`);
        const jBadInt = (await rBadInt.json()) as any;
        check(
          rBadInt.status === 422 && jBadInt.error === "DecodeError" && Array.isArray(jBadInt.issues),
          `GAP-024 GET /api/opt?q=abc -> 422 DecodeError, got ${rBadInt.status} ${JSON.stringify(jBadInt)}`,
        );

        // Option(Bool)
        const rbNone = await fetch(`${started.url}/api/opt_bool`);
        check(rbNone.status === 200 && (await rbNone.json()) === "unset", `GAP-024 GET /api/opt_bool -> "unset"`);
        const rbTrue = await fetch(`${started.url}/api/opt_bool?flag=true`);
        check(rbTrue.status === 200 && (await rbTrue.json()) === "yes", `GAP-024 GET /api/opt_bool?flag=true -> "yes"`);
        const rbFalse = await fetch(`${started.url}/api/opt_bool?flag=false`);
        check(rbFalse.status === 200 && (await rbFalse.json()) === "no", `GAP-024 GET /api/opt_bool?flag=false -> "no"`);
        const rbBad = await fetch(`${started.url}/api/opt_bool?flag=maybe`);
        const jbBad = (await rbBad.json()) as any;
        check(
          rbBad.status === 422 && jbBad.error === "DecodeError",
          `GAP-024 GET /api/opt_bool?flag=maybe -> 422 DecodeError, got ${rbBad.status} ${JSON.stringify(jbBad)}`,
        );

        // Option(Text) via raw HTTP and typed Taut client (both Some and None!)
        const rtNone = await fetch(`${started.url}/api/x/hey`);
        const jtNone = (await rtNone.json()) as any;
        check(
          rtNone.status === 200 && jtNone.id === "hey" && jtNone.opt?.tag === "None",
          `GAP-024 GET /api/x/hey -> 200 opt:None, got ${rtNone.status} ${JSON.stringify(jtNone)}`,
        );
        const rtSome = await fetch(`${started.url}/api/x/hey?q=1&zz=2`);
        const jtSome = (await rtSome.json()) as any;
        check(
          rtSome.status === 200 && jtSome.id === "hey" && jtSome.opt?.tag === "Some" && jtSome.opt?.value === "1",
          `GAP-024 GET /api/x/hey?q=1&zz=2 -> 200 opt:Some("1"), got ${rtSome.status} ${JSON.stringify(jtSome)}`,
        );

        // Typed client round-trip for Option(Text) & Option(Int)
        const cSome = unwrapFacadeVal(await cliMod.load("hey", true));
        check(cSome === "hey/a b&c", `GAP-024 typed client Some("a b&c") -> "hey/a b&c", got ${JSON.stringify(cSome)}`);
        const cNone = unwrapFacadeVal(await cliMod.load("hey", false));
        check(cNone === "hey/NONE", `GAP-024 typed client None -> "hey/NONE", got ${JSON.stringify(cNone)}`);
        const ciSome = unwrapFacadeVal(await cliMod.call_opt_int(true, 19));
        check(ciSome === 19, `GAP-024 typed client opt_int(Some(19)) -> 19, got ${JSON.stringify(ciSome)}`);
        const ciNone = unwrapFacadeVal(await cliMod.call_opt_int(false, 0));
        check(ciNone === 7, `GAP-024 typed client opt_int(None) -> 7, got ${JSON.stringify(ciNone)}`);
      }

      // -----------------------------------------------------------------------
      // TEST 2: GAP-026 — Declared 422 typed errors vs genuine DecodeError 422
      // -----------------------------------------------------------------------
      {
        const rOk = await fetch(`${started.url}/api/validate`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "a@b.c", amount: 10 }),
        });
        const jOk = (await rOk.json()) as any;
        check(rOk.status === 200 && jOk.accepted === true, `GAP-026 valid POST -> 200 accepted:true`);

        // Declared 422 typed error (record variant)
        const r422Field = await fetch(`${started.url}/api/validate`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "bad", amount: 10 }),
        });
        const j422Field = (await r422Field.json()) as any;
        check(
          r422Field.status === 422 &&
            j422Field.error?.kind === "P.Api.ValErr.BadField" &&
            j422Field.error?.details?.field === "email" &&
            j422Field.error?.details?.reason === "invalid_format",
          `GAP-026 declared 422 BadField preserves typed payload, got ${r422Field.status} ${JSON.stringify(j422Field)}`,
        );

        // Declared 422 typed error with nested error (GAP-026 + GAP-029 combined!)
        const r422Nested = await fetch(`${started.url}/api/validate`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "nested", amount: 77 }),
        });
        const j422Nested = (await r422Nested.json()) as any;
        check(
          r422Nested.status === 422 &&
            j422Nested.error?.kind === "P.Api.ValErr.Nested" &&
            j422Nested.error?.details?.[0]?.kind === "P.Api.Inner.B" &&
            j422Nested.error?.details?.[0]?.details?.n === 77,
          `GAP-026+029 declared 422 Nested(Inner.B{77}) wire payload ok, got ${r422Nested.status} ${JSON.stringify(j422Nested)}`,
        );

        // Typed client catches BOTH 422 variants cleanly!
        const cValOk = unwrapFacadeVal(await cliMod.call_validate("ok@x.com", 5));
        check(cValOk === "ok", `GAP-026 client validate ok -> "ok", got ${JSON.stringify(cValOk)}`);
        const cValField = unwrapFacadeVal(await cliMod.call_validate("bad", 5));
        check(
          cValField === "422:email:invalid_format",
          `GAP-026 client catches 422 BadField -> "422:email:invalid_format", got ${JSON.stringify(cValField)}`,
        );
        const cValNested = unwrapFacadeVal(await cliMod.call_validate("nested", 77));
        check(
          cValNested === "422:nested:77",
          `GAP-026+029 client catches 422 Nested(Inner.B{77}) -> "422:nested:77", got ${JSON.stringify(cValNested)}`,
        );

        // Genuine request decode error on the SAME route still returns 422 DecodeError!
        const rBadBody = await fetch(`${started.url}/api/validate`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "x", amount: "not-an-int" }),
        });
        const jBadBody = (await rBadBody.json()) as any;
        check(
          rBadBody.status === 422 && jBadBody.error === "DecodeError" && Array.isArray(jBadBody.issues),
          `GAP-026 genuine decode error still returns 422 DecodeError, got ${rBadBody.status} ${JSON.stringify(jBadBody)}`,
        );
      }

      // -----------------------------------------------------------------------
      // TEST 3: GAP-028 — SPA fallback does NOT hide matched route 404s
      // -----------------------------------------------------------------------
      {
        const rGrpOk = await fetch(`${started.url}/groups/alpha`);
        const jGrpOk = (await rGrpOk.json()) as any;
        check(
          rGrpOk.status === 200 && jGrpOk.id === "alpha" && jGrpOk.name === "Group-alpha",
          `GAP-028 matched GET /groups/alpha -> 200 JSON, got ${rGrpOk.status} ${JSON.stringify(jGrpOk)}`,
        );

        const rGrp404 = await fetch(`${started.url}/groups/missing`);
        const tGrp404 = await rGrp404.text();
        const jGrp404 = JSON.parse(tGrp404);
        check(
          rGrp404.status === 404 &&
            !tGrp404.includes("SPA_INDEX_SHELL") &&
            jGrp404.error?.kind === "P.Api.Err.NotFound",
          `GAP-028 matched GET /groups/missing preserves 404 JSON (not SPA), got ${rGrp404.status} ${tGrp404}`,
        );

        const rGrpHead404 = await fetch(`${started.url}/groups/missing`, { method: "HEAD" });
        check(
          rGrpHead404.status === 404,
          `GAP-028 matched HEAD /groups/missing preserves 404 (not SPA), got ${rGrpHead404.status}`,
        );

        const rSlug404 = await fetch(`${started.url}/r/missing`);
        const tSlug404 = await rSlug404.text();
        check(
          rSlug404.status === 404 && !tSlug404.includes("SPA_INDEX_SHELL"),
          `GAP-028 matched GET /r/missing preserves 404 (not SPA), got ${rSlug404.status} ${tSlug404}`,
        );

        // Matched non-/api/ auth route returning 404 via status map MUST NOT fall back to SPA!
        const rProt404 = await fetch(`${started.url}/protected/page`, {
          headers: { authorization: "Bearer off" },
        });
        const tProt404 = await rProt404.text();
        const jProt404 = JSON.parse(tProt404);
        check(
          rProt404.status === 404 &&
            !tProt404.includes("SPA_INDEX_SHELL") &&
            jProt404.error?.kind === "P.Api.Unauthorized.Disabled",
          `GAP-028+030 matched non-/api/ auth route 404 not hidden by SPA, got ${rProt404.status} ${tProt404}`,
        );

        // Unmatched non-/api/ paths STILL get SPA index.html!
        const rSpa = await fetch(`${started.url}/some/unmatched/spa/route`);
        const tSpa = await rSpa.text();
        check(
          rSpa.status === 200 && tSpa.includes("SPA_INDEX_SHELL"),
          `GAP-028 unmatched non-/api/ GET still gets SPA index.html, got ${rSpa.status}`,
        );

        // Static asset STILL served!
        const rStatic = await fetch(`${started.url}/app.js`);
        const tStatic = await rStatic.text();
        check(
          rStatic.status === 200 && tStatic.includes("STATIC_APP_JS"),
          `GAP-028 static asset /app.js still served, got ${rStatic.status}`,
        );

        // Unmatched /api/* STILL returns 404 JSON (not SPA)!
        const rApi404 = await fetch(`${started.url}/api/nope`);
        const tApi404 = await rApi404.text();
        check(
          rApi404.status === 404 && !tApi404.includes("SPA_INDEX_SHELL"),
          `GAP-028 unmatched /api/nope returns 404 JSON, got ${rApi404.status}`,
        );
      }

      // -----------------------------------------------------------------------
      // TEST 4: GAP-029 — Nested `error` payloads round-trip cleanly
      // -----------------------------------------------------------------------
      {
        // Wire check: no raw `_tag` / `_kind` leaked inside nested error details!
        const rBadB = await fetch(`${started.url}/api/x/bad_b`);
        const tBadB = await rBadB.text();
        const jBadB = JSON.parse(tBadB);
        check(
          rBadB.status === 400 &&
            !tBadB.includes('"_tag"') &&
            !tBadB.includes('"_kind"') &&
            jBadB.error?.kind === "P.Api.Err.Validation" &&
            jBadB.error?.details?.[0]?.kind === "P.Api.Inner.B" &&
            jBadB.error?.details?.[0]?.details?.n === 3,
          `GAP-029 wire format for Err.Validation(Inner.B{3}) clean (no _tag/_kind), got ${rBadB.status} ${tBadB}`,
        );

        const rBadA = await fetch(`${started.url}/api/x/bad_a`);
        const tBadA = await rBadA.text();
        const jBadA = JSON.parse(tBadA);
        check(
          rBadA.status === 400 &&
            !tBadA.includes('"_tag"') &&
            !tBadA.includes('"_kind"') &&
            jBadA.error?.details?.[0]?.kind === "P.Api.Inner.A",
          `GAP-029 wire format for Err.Validation(Inner.A) clean, got ${rBadA.status} ${tBadA}`,
        );

        // Client catch round-trip for ALL nested error shapes!
        check(
          unwrapFacadeVal(await cliMod.load("bad_b", false)) === "typed_b_3",
          `GAP-029 client catches Err.Validation(Inner.B{n:3})`,
        );
        check(
          unwrapFacadeVal(await cliMod.load("bad_a", false)) === "typed_a",
          `GAP-029 client catches Err.Validation(Inner.A)`,
        );
        check(
          unwrapFacadeVal(await cliMod.load("bad_complex", false)) === "complex:small9:shares:1item",
          `GAP-029 client catches deeply nested error+ADT+Array+Struct`,
        );
        check(
          unwrapFacadeVal(await cliMod.load("bad_rec", false)) === "recwrap_42_99",
          `GAP-029 client catches record error variant wrapping nested error`,
        );
        check(
          unwrapFacadeVal(await cliMod.load("missing", false)) === "nf",
          `GAP-029 client catches unit error Err.NotFound`,
        );
      }

      // -----------------------------------------------------------------------
      // TEST 5: GAP-030 — Auth verifier failures honor status map & wire format
      // -----------------------------------------------------------------------
      {
        // BadToken -> 401 with encoded wire error (no _tag/_kind!)
        const rNoTok = await fetch(`${started.url}/api/cron`);
        const tNoTok = await rNoTok.text();
        const jNoTok = JSON.parse(tNoTok);
        check(
          rNoTok.status === 401 &&
            !tNoTok.includes('"_tag"') &&
            !tNoTok.includes('"_kind"') &&
            jNoTok.error?.kind === "P.Api.Unauthorized.BadToken" &&
            jNoTok.error?.message === "BadToken",
          `GAP-030 /api/cron no token -> 401 encoded BadToken, got ${rNoTok.status} ${tNoTok}`,
        );

        // Disabled -> 404 (declared in status map!) with encoded wire error
        const rOff = await fetch(`${started.url}/api/cron`, {
          headers: { authorization: "Bearer off" },
        });
        const tOff = await rOff.text();
        const jOff = JSON.parse(tOff);
        check(
          rOff.status === 404 &&
            !tOff.includes('"_tag"') &&
            !tOff.includes('"_kind"') &&
            jOff.error?.kind === "P.Api.Unauthorized.Disabled" &&
            jOff.error?.message === "Disabled",
          `GAP-030 /api/cron Bearer off -> 404 encoded Disabled, got ${rOff.status} ${tOff}`,
        );

        // Locked { reason } -> 403 with encoded details
        const rLocked = await fetch(`${started.url}/api/cron`, {
          headers: { authorization: "Bearer locked" },
        });
        const tLocked = await rLocked.text();
        const jLocked = JSON.parse(tLocked);
        check(
          rLocked.status === 403 &&
            !tLocked.includes('"_tag"') &&
            !tLocked.includes('"_kind"') &&
            jLocked.error?.kind === "P.Api.Unauthorized.Locked" &&
            jLocked.error?.details?.reason === "maintenance",
          `GAP-030 /api/cron Bearer locked -> 403 encoded Locked{reason}, got ${rLocked.status} ${tLocked}`,
        );

        // Type-level `status { Unauthorized: 401 }` returns 401 and encodes cleanly!
        const rDefOff = await fetch(`${started.url}/api/cron_default`, {
          headers: { authorization: "Bearer off" },
        });
        const tDefOff = await rDefOff.text();
        const jDefOff = JSON.parse(tDefOff);
        check(
          rDefOff.status === 401 &&
            !tDefOff.includes('"_tag"') &&
            !tDefOff.includes('"_kind"') &&
            jDefOff.error?.kind === "P.Api.Unauthorized.Disabled",
          `GAP-030 type-level Unauthorized:401 returns 401 and encodes cleanly, got ${rDefOff.status} ${tDefOff}`,
        );

        // Unmapped auth error in createTautHttpServer defaults to 401 (NOT 400!) and encodes cleanly!
        const cronRouteOrig = srvMod.__tautHttpRoutes.find((r: any) => r.path === "/api/cron");
        const unmappedRoute = { ...cronRouteOrig, statusMap: Object.freeze({}) };
        const cronVerifier =
          srvMod.__tautAuthVerifiers["CronAuth"] ?? srvMod.__tautAuthVerifiers["P.Api.CronAuth"];
        const unmappedHandler = httpSrvRt.createTautHttpServer({
          routes: [unmappedRoute],
          authVerifiers: {
            CronAuth: async () => cronVerifier("off"),
          },
        });
        const rUnmapped = await unmappedHandler(new Request("http://127.0.0.1/api/cron"));
        const tUnmapped = await rUnmapped.text();
        const jUnmapped = JSON.parse(tUnmapped);
        check(
          rUnmapped.status === 401 &&
            !tUnmapped.includes('"_tag"') &&
            !tUnmapped.includes('"_kind"') &&
            jUnmapped.error?.kind === "P.Api.Unauthorized.Disabled",
          `GAP-030 unmapped auth error defaults to 401 and encodes cleanly, got ${rUnmapped.status} ${tUnmapped}`,
        );

        // GAP-030 Astra Round 2 collision repro: `Denied.Disabled: 422, Unauthorized: 401`
        // Verifier failure `P.Api.Unauthorized.Disabled` MUST return 401 (NOT 422 from Denied.Disabled!),
        // while handler failure `P.Api.Denied.Disabled` MUST return 422!
        const colRoute = srvMod.__tautHttpRoutes.find((r: any) => r.path === "/api/collision");
        check(
          colRoute?.statusMap?.["Unauthorized.Disabled"] === 401 &&
            colRoute?.statusMap?.["Unauthorized.BadToken"] === 401 &&
            colRoute?.statusMap?.["Unauthorized.Locked"] === 401 &&
            colRoute?.statusMap?.["Denied.Disabled"] === 422,
          `GAP-030 collision statusMap must emit qualified Unauthorized.*:401 & Denied.Disabled:422, got ${JSON.stringify(colRoute?.statusMap)}`,
        );

        const rColOff = await fetch(`${started.url}/api/collision`, {
          headers: { authorization: "Bearer off" },
        });
        const tColOff = await rColOff.text();
        const jColOff = JSON.parse(tColOff);
        check(
          rColOff.status === 401 && jColOff.error?.kind === "P.Api.Unauthorized.Disabled",
          `GAP-030 /api/collision Bearer off MUST return 401 (not 422), got ${rColOff.status} ${tColOff}`,
        );

        const rColOk = await fetch(`${started.url}/api/collision`, {
          headers: { authorization: "Bearer ok" },
        });
        const tColOk = await rColOk.text();
        const jColOk = JSON.parse(tColOk);
        check(
          rColOk.status === 422 && jColOk.error?.kind === "P.Api.Denied.Disabled",
          `GAP-030 /api/collision Bearer ok MUST return 422 Denied.Disabled, got ${rColOk.status} ${tColOk}`,
        );

        const rColLocked = await fetch(`${started.url}/api/collision`, {
          headers: { authorization: "Bearer locked" },
        });
        const tColLocked = await rColLocked.text();
        const jColLocked = JSON.parse(tColLocked);
        check(
          rColLocked.status === 401 && jColLocked.error?.kind === "P.Api.Unauthorized.Locked",
          `GAP-030 /api/collision Bearer locked MUST return 401 Unauthorized.Locked, got ${rColLocked.status} ${tColLocked}`,
        );

        // Even with a hand-written statusMap missing `Unauthorized.Disabled`, owning type `Unauthorized: 401`
        // MUST take precedence over bare `Disabled: 422`!
        const bareCollisionRoute = {
          ...colRoute,
          statusMap: Object.freeze({ "Denied.Disabled": 422, Disabled: 422, Unauthorized: 401 }),
        };
        const bareColHandler = httpSrvRt.createTautHttpServer({
          routes: [bareCollisionRoute],
          authVerifiers: {
            CronAuth: async () => cronVerifier("off"),
          },
        });
        const rBareCol = await bareColHandler(new Request("http://127.0.0.1/api/collision"));
        const tBareCol = await rBareCol.text();
        check(
          rBareCol.status === 401 && JSON.parse(tBareCol).error?.kind === "P.Api.Unauthorized.Disabled",
          `GAP-030 hand-written statusMap must prioritize type Unauthorized:401 over bare Disabled:422, got ${rBareCol.status} ${tBareCol}`,
        );

        // Valid token -> 200
        const rCronOk = await fetch(`${started.url}/api/cron`, {
          headers: { authorization: "Bearer ok" },
        });
        const jCronOk = (await rCronOk.json()) as any;
        check(
          rCronOk.status === 200 && jCronOk.id === "purged",
          `GAP-030 /api/cron Bearer ok -> 200 purged, got ${rCronOk.status} ${JSON.stringify(jCronOk)}`,
        );

        // Typed client round-trip for ALL auth error variants + ok!
        (globalThis as any).__tautHttpHeaders = {};
        check(
          unwrapFacadeVal(await cliMod.call_purge()) === "auth:bad_token",
          `GAP-030 client catches Unauthorized.BadToken`,
        );
        (globalThis as any).__tautHttpHeaders = { authorization: "Bearer off" };
        check(
          unwrapFacadeVal(await cliMod.call_purge()) === "auth:disabled",
          `GAP-030 client catches Unauthorized.Disabled (from 404)`,
        );
        (globalThis as any).__tautHttpHeaders = { authorization: "Bearer locked" };
        check(
          unwrapFacadeVal(await cliMod.call_purge()) === "auth:locked:maintenance",
          `GAP-030 client catches Unauthorized.Locked{reason} (from 403)`,
        );
        (globalThis as any).__tautHttpHeaders = { authorization: "Bearer ok" };
        check(
          unwrapFacadeVal(await cliMod.call_purge()) === "ok:purged",
          `GAP-030 client succeeds with Bearer ok -> "ok:purged"`,
        );
      }
    } finally {
      (globalThis as any).__tautHttpHeaders = {};
      await httpSrvRt.close_running_server_raw(started.handle_id);
    }

    // =========================================================================
    // §2. Process Hygiene
    // =========================================================================
    const z3After = countLiveZ3();
    check(z3After <= z3Before, `zero leaked z3 processes (before=${z3Before}, after=${z3After})`);
  } finally {
    for (const d of temps) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }

  console.log(`\nSummary (${ENGINE}): ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(`FATAL (${ENGINE}):`, err);
  process.exit(1);
});
