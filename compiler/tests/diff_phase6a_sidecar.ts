/**
 * Taut Phase 6A Wave 2A — Intrinsic Registry, Externalized Sidecar Runtime,
 * CLI `--std-dir`/`--allow-unpinned-std`, FP#7 Partitioning & C99 Refusals Suite
 * (`diff_phase6a_sidecar.ts`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_phase6a_sidecar.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase6a_sidecar.ts --bin <path-to-tautc>
 *
 * Covers:
 *   1. `tautc spec --json` single-registry output: verifies exact 60 callable builtins (including
 *      `Scope.on_exit`) across 21 namespaces, 4 special forms, `text_builtins`, `std_sha256` pin
 *      matching `std/manifest.json` (14 artifacts: 7 `Core/*.tt` + 7 `runtime/*`), and
 *      `std/build_manifest.ts --check` consistency.
 *   2. LSP `textDocument/completion` wired to `taut_core.intrinsics`: verifies dot-completion on
 *      `Array.`, `Core.Array.`, `Text.`, `Int.`, `Scope.` (including `on_exit`), `Json.`, `Option.`.
 *   3. Sidecar `std/build_manifest.ts` tamper (`.tt` & `.mjs`) & symlink rejection.
 *   4. CLI `--std-dir` happy path (global & subcommand placement), externalized runtime byte-for-byte
 *      fidelity (`_runtime.mjs`, `_taut_async.mjs`, `--runtime-check-specs`), zero writes to `std/`,
 *      and `StdlibIntegrityError` on tampered `.tt`, tampered `.mjs`, unhashed file, or symlink escape.
 *   5. `--allow-unpinned-std` accepted locally (proving custom sidecar runtime bytes flow from the
 *      verified in-memory `StdSnapshot` into emitted JS) and HARD-REJECTED under `--ci` for
 *      `verify --ci`, `build --verified --ci`, and `audit --ci`.
 *   6. `std_sha256` & `unpinned-<sha256>` FP#7 cache partitioning in `tautc verify` driven directly
 *      from `StdSnapshot`.
 *   7. Registry-driven C99 named `UnsupportedTargetFeature` refusals from `intrinsics.blood` across
 *      unsupported intrinsics (zero generic `"Unsupported or unresolved call target"` messages).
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
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");
const BUILD_MANIFEST_SCRIPT = resolve(STD_DIR, "build_manifest.ts");

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
}

function sha256Hex(buf: Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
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

function runCmd(cmd: string, args: string[], input?: string, cwd?: string) {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    input,
    cwd,
    maxBuffer: 32 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

function lspFrame(obj: unknown): string {
  const body = JSON.stringify(obj);
  const len = Buffer.byteLength(body, "utf8");
  return `Content-Length: ${len}\r\n\r\n${body}`;
}

function parseLspFrames(raw: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const buf = Buffer.from(raw, "utf8");
  let off = 0;
  while (off < buf.length) {
    const hdrEnd = buf.indexOf("\r\n\r\n", off);
    if (hdrEnd < 0) break;
    const hdr = buf.subarray(off, hdrEnd).toString("utf8");
    const m = hdr.match(/Content-Length:\s*(\d+)/i);
    if (!m) break;
    const len = Number(m[1]);
    const bodyStart = hdrEnd + 4;
    const bodyEnd = bodyStart + len;
    if (bodyEnd > buf.length) break;
    out.push(JSON.parse(buf.subarray(bodyStart, bodyEnd).toString("utf8")) as Record<string, unknown>);
    off = bodyEnd;
  }
  return out;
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
    assert(cond, label);
    checks++;
  };

  try {
    // -------------------------------------------------------------------------
    // §1. `tautc spec --json` single intrinsic registry (incl. Scope.on_exit) & pinned `std_sha256`
    // -------------------------------------------------------------------------
    const specProc = runCmd(bin, ["spec", "--json"]);
    check(specProc.status === 0, `§1 spec --json failed: ${specProc.stderr}`);
    const spec = JSON.parse(specProc.stdout.trim()) as {
      language: string;
      spec_version: string;
      compiler: string;
      compiler_version: string;
      phase: string;
      std_sha256: string;
      special_forms: string[];
      text_builtins: string[];
      builtins: Record<string, string[]>;
    };

    check(spec.language === "Taut" && spec.spec_version === "3.3", `§1 language/spec_version mismatch`);
    check(spec.compiler === "tautc" && spec.compiler_version === "1.0.0", `§1 compiler version mismatch`);
    check(
      JSON.stringify(spec.special_forms) === JSON.stringify(["with_scope", "with_layer", "text", "use_lemma"]),
      `§1 special_forms mismatch: ${JSON.stringify(spec.special_forms)}`,
    );
    check(
      JSON.stringify(spec.text_builtins) === JSON.stringify(spec.builtins.Text),
      `§1 text_builtins must match builtins.Text`,
    );
    check(
      Array.isArray(spec.builtins.Scope) && spec.builtins.Scope.includes("Scope.on_exit"),
      `§1 Scope.on_exit missing from spec --json builtins.Scope: ${JSON.stringify(spec.builtins.Scope)}`,
    );

    const allCallable: string[] = [];
    for (const [mod, fns] of Object.entries(spec.builtins)) {
      for (const f of fns) {
        check(f.startsWith(`${mod}.`), `§1 builtin '${f}' missing module prefix '${mod}.'`);
        allCallable.push(f);
      }
    }
    check(allCallable.length === 122, `§1 expected exactly 122 callable builtins, got ${allCallable.length}`);
    check(new Set(allCallable).size === 122, `§1 duplicate callable builtin detected`);
    check(!spec.builtins.ImgAlt.includes("ImgAlt.Decorative"), `§1 ImgAlt.Decorative must not appear in callable builtins`);

    // Verify `spec.std_sha256` matches actual SHA-256 of `std/manifest.json`
    const manifestPath = join(STD_DIR, "manifest.json");
    check(existsSync(manifestPath), `§1 missing ${manifestPath}`);
    const manifestBytes = readFileSync(manifestPath);
    const actualManifestSha = sha256Hex(manifestBytes);
    check(
      spec.std_sha256 === actualManifestSha,
      `§1 spec.std_sha256 (${spec.std_sha256}) != sha256(std/manifest.json) (${actualManifestSha})`,
    );

    // Run `std/build_manifest.ts --check` on active engine (Bun or Node)
    const bmCheck = runCmd(process.execPath, [BUILD_MANIFEST_SCRIPT, "--check"]);
    check(bmCheck.status === 0, `§1 build_manifest.ts --check failed on ${engine}: ${bmCheck.stdout}\n${bmCheck.stderr}`);

    // Verify every file in `std/manifest.json` (14 Core/*.tt + 44 Std/**/*.tt + 50 runtime/* = 108 files)
    const manifest = JSON.parse(manifestBytes.toString("utf8")) as {
      format_version: number;
      taut_spec_version: string;
      files: Array<{ path: string; sha256: string; bytes: number }>;
      runtime_units?: Array<{ id: string; path: string; specifier: string; is_sim: boolean; deps: string[]; exports: string[] }>;
    };
    check(manifest.format_version === 1, `§1 unexpected manifest format_version: ${manifest.format_version}`);
    check(manifest.files.length === 108, `§1 expected 108 files in manifest.json, got ${manifest.files.length}`);
    check(
      Array.isArray(manifest.runtime_units) && manifest.runtime_units.length === 25,
      `§1 expected 25 runtime_units in manifest.json, got ${manifest.runtime_units?.length}`,
    );
    const expectedRuntimePaths = [
      "runtime/_taut_async.d.ts",
      "runtime/_taut_async.mjs",
      "runtime/_taut_batch.d.ts",
      "runtime/_taut_batch.mjs",
      "runtime/_taut_bytes.d.ts",
      "runtime/_taut_bytes.mjs",
      "runtime/_taut_cache.d.ts",
      "runtime/_taut_cache.mjs",
      "runtime/_taut_coord.d.ts",
      "runtime/_taut_coord.mjs",
      "runtime/_taut_dom.d.ts",
      "runtime/_taut_dom.mjs",
      "runtime/_taut_http.d.ts",
      "runtime/_taut_http.mjs",
      "runtime/_taut_http_client.d.ts",
      "runtime/_taut_http_client.mjs",
      "runtime/_taut_http_server.d.ts",
      "runtime/_taut_http_server.mjs",
      "runtime/_taut_hydrate.d.ts",
      "runtime/_taut_hydrate.mjs",
      "runtime/_taut_outbox.d.ts",
      "runtime/_taut_outbox.mjs",
      "runtime/_taut_pool.d.ts",
      "runtime/_taut_pool.mjs",
      "runtime/_taut_router.d.ts",
      "runtime/_taut_router.mjs",
      "runtime/_taut_rpc.d.ts",
      "runtime/_taut_rpc.mjs",
      "runtime/_taut_runtime.d.ts",
      "runtime/_taut_runtime.mjs",
      "runtime/_taut_server.d.ts",
      "runtime/_taut_server.mjs",
      "runtime/_taut_services.d.ts",
      "runtime/_taut_services.mjs",
      "runtime/_taut_sim.d.ts",
      "runtime/_taut_sim.mjs",
      "runtime/_taut_sim_e2e.d.ts",
      "runtime/_taut_sim_e2e.mjs",
      "runtime/_taut_sql.d.ts",
      "runtime/_taut_sql.mjs",
      "runtime/_taut_sse_client.d.ts",
      "runtime/_taut_sse_client.mjs",
      "runtime/_taut_ssr.d.ts",
      "runtime/_taut_ssr.mjs",
      "runtime/_taut_storage.d.ts",
      "runtime/_taut_storage.mjs",
      "runtime/_taut_stream.d.ts",
      "runtime/_taut_stream.mjs",
      "runtime/_taut_ui.d.ts",
      "runtime/_taut_ui.mjs",
    ];
    const manifestPathSet = new Set(manifest.files.map((f) => f.path));
    for (const rp of expectedRuntimePaths) {
      check(manifestPathSet.has(rp), `§1 manifest.json missing externalized runtime '${rp}'`);
    }
    for (const sp of ["Core/Map.tt", "Core/Set.tt", "Core/Time.tt", "Core/Bytes.tt", "Core/WrapInt32.tt", "Std/Sql.tt", "Std/Stream.tt", "Std/Clock.tt", "Std/Trace.tt", "Std/Http.tt", "Std/HttpServer.tt", "Std/Host/Client.tt", "Std/Host/ClientHttp.tt", "Std/Host/Server.tt", "Std/Host/ServerHttp.tt", "Std/Ui/OpKey.tt", "Std/Ui/Pending.tt", "Std/Ui/Resource.tt", "Std/Ui/Router.tt", "Std/Ui/Form.tt", "Std/Ui/Gesture.tt", "Std/Ui/Surface.tt", "Std/Ui/Storage.tt", "Std/Ui/Sim.tt", "Std/Ui/VirtualList.tt", "Std/Ui/Ssr.tt"]) {
      check(manifestPathSet.has(sp), `§1 manifest.json missing std module '${sp}'`);
    }
    let prevPath = "";
    for (const entry of manifest.files) {
      check(!entry.path.startsWith("/") && !entry.path.includes(".."), `§1 non-canonical path: ${entry.path}`);
      if (prevPath !== "") {
        check(Buffer.compare(Buffer.from(prevPath), Buffer.from(entry.path)) < 0, `§1 unsorted manifest path: ${entry.path}`);
      }
      prevPath = entry.path;
      const fbytes = readFileSync(join(STD_DIR, entry.path));
      check(fbytes.byteLength === entry.bytes, `§1 byte length mismatch for ${entry.path}`);
      check(sha256Hex(fbytes) === entry.sha256, `§1 sha256 mismatch for ${entry.path}`);
    }
    console.log(`  [§1] spec --json registry (122 builtins incl. Scope.on_exit/on_exit_cause & WrapInt32) & 108-file pinned std_sha256 (${engine}): OK`);

    // -------------------------------------------------------------------------
    // §2. LSP dot-completion wired directly to `taut_core.intrinsics`
    // -------------------------------------------------------------------------
    {
      const lspProj = mkTmp("taut_p6a_lsp_");
      mkdirSync(join(lspProj, "src"), { recursive: true });
      const filePath = join(lspProj, "src/Comp.tt");
      const src = [
        "module Comp",
        "level L1",
        "realm shared",
        "pub fn a() -> Int = Array.",
        "pub fn b() -> Int = Core.Array.",
        "pub fn c() -> Int = Text.",
        "pub fn d() -> Int = Int.",
        "pub fn e() -> Int = Scope.",
        "pub fn f() -> Int = Json.",
        "pub fn g() -> Int = Option.",
        "",
      ].join("\n");
      writeFileSync(filePath, src, "utf8");
      const rootUri = pathToFileURL(lspProj).href;
      const fileUri = pathToFileURL(filePath).href;

      const reqs = [
        lspFrame({ jsonrpc: "2.0", id: 1, method: "initialize", params: { rootUri, capabilities: {} } }),
        lspFrame({ jsonrpc: "2.0", method: "initialized", params: {} }),
        lspFrame({
          jsonrpc: "2.0",
          method: "textDocument/didOpen",
          params: { textDocument: { uri: fileUri, languageId: "taut", version: 1, text: src } },
        }),
        lspFrame({ jsonrpc: "2.0", id: 10, method: "textDocument/completion", params: { textDocument: { uri: fileUri }, position: { line: 3, character: 26 } } }),
        lspFrame({ jsonrpc: "2.0", id: 11, method: "textDocument/completion", params: { textDocument: { uri: fileUri }, position: { line: 4, character: 31 } } }),
        lspFrame({ jsonrpc: "2.0", id: 12, method: "textDocument/completion", params: { textDocument: { uri: fileUri }, position: { line: 5, character: 25 } } }),
        lspFrame({ jsonrpc: "2.0", id: 13, method: "textDocument/completion", params: { textDocument: { uri: fileUri }, position: { line: 6, character: 24 } } }),
        lspFrame({ jsonrpc: "2.0", id: 14, method: "textDocument/completion", params: { textDocument: { uri: fileUri }, position: { line: 7, character: 26 } } }),
        lspFrame({ jsonrpc: "2.0", id: 15, method: "textDocument/completion", params: { textDocument: { uri: fileUri }, position: { line: 8, character: 25 } } }),
        lspFrame({ jsonrpc: "2.0", id: 16, method: "textDocument/completion", params: { textDocument: { uri: fileUri }, position: { line: 9, character: 27 } } }),
        lspFrame({ jsonrpc: "2.0", id: 99, method: "shutdown", params: null }),
        lspFrame({ jsonrpc: "2.0", method: "exit", params: null }),
      ].join("");

      const lspProc = runCmd(bin, ["lsp", "--stdio"], reqs);
      check(lspProc.status === 0, `§2 tautc lsp --stdio failed: ${lspProc.stderr}`);
      const msgs = parseLspFrames(lspProc.stdout);
      const byId = new Map<number, Record<string, unknown>>();
      for (const m of msgs) {
        if (typeof m.id === "number") byId.set(m.id, m);
      }
      const labelsFor = (id: number): string[] => {
        const resp = byId.get(id);
        assert(resp !== undefined, `§2 missing LSP response id=${id}`);
        const res = resp.result as { items: Array<{ label: string }> };
        return res.items.map((it) => it.label);
      };

      const arrLabels = labelsFor(10);
      const coreArrLabels = labelsFor(11);
      check(JSON.stringify(arrLabels) === JSON.stringify(coreArrLabels), `§2 Array. vs Core.Array. completion mismatch`);
      check(
        arrLabels.includes("map") &&
          arrLabels.includes("fold") &&
          arrLabels.includes("try_map") &&
          arrLabels.includes("MAX_LEN"),
        `§2 Array. missing expected registry members: ${JSON.stringify(arrLabels)}`,
      );
      check(
        arrLabels.includes("filter") && arrLabels.includes("any") && !arrLabels.includes("is_empty"),
        `§2 Array. P1 registry members mismatch: ${JSON.stringify(arrLabels)}`,
      );

      const textLabels = labelsFor(12);
      check(
        textLabels.includes("is_empty") && textLabels.includes("utf16_len") && textLabels.includes("compare_utf16"),
        `§2 Text. missing registry members: ${JSON.stringify(textLabels)}`,
      );
      check(!textLabels.includes("concat"), `§2 Text. must not advertise unavailable Text.concat`);

      const intLabels = labelsFor(13);
      check(
        intLabels.includes("MIN") && intLabels.includes("MAX") && intLabels.includes("div_euclid") && intLabels.includes("rem_euclid"),
        `§2 Int. missing registry members: ${JSON.stringify(intLabels)}`,
      );

      const scopeLabels = labelsFor(14);
      check(
        scopeLabels.includes("spawn") &&
          scopeLabels.includes("on_abort") &&
          scopeLabels.includes("on_exit") &&
          scopeLabels.includes("step_write"),
        `§2 Scope. missing registry members (incl. on_exit): ${JSON.stringify(scopeLabels)}`,
      );

      const jsonLabels = labelsFor(15);
      check(jsonLabels.includes("decode_string"), `§2 Json. missing decode_string: ${JSON.stringify(jsonLabels)}`);

      const optLabels = labelsFor(16);
      check(optLabels.includes("Some") && optLabels.includes("None"), `§2 Option. missing Some/None: ${JSON.stringify(optLabels)}`);
      console.log(`  [§2] LSP completion wired to taut_core.intrinsics incl. Scope.on_exit (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. Sidecar build_manifest.ts tamper & symlink rejection checks
    // -------------------------------------------------------------------------
    {
      const copyStd = mkTmp("taut_p6a_std_copy_");
      cpSync(STD_DIR, copyStd, { recursive: true });
      writeFileSync(join(copyStd, "Core/Text.tt"), "module Core.Text\nlevel L3\nrealm shared\n-- tampered\n", "utf8");
      const tamperTt = runCmd(process.execPath, [BUILD_MANIFEST_SCRIPT, "--dir", copyStd, "--check"]);
      check(tamperTt.status !== 0, `§3 build_manifest --check must reject tampered Core/Text.tt`);

      const copyStd2 = mkTmp("taut_p6a_std_copy2_");
      cpSync(STD_DIR, copyStd2, { recursive: true });
      writeFileSync(join(copyStd2, "runtime/_taut_async.mjs"), "// tampered\n", "utf8");
      const tamperMjs = runCmd(process.execPath, [BUILD_MANIFEST_SCRIPT, "--dir", copyStd2, "--check"]);
      check(tamperMjs.status !== 0, `§3 build_manifest --check must reject tampered runtime/_taut_async.mjs`);

      const symStd = mkTmp("taut_p6a_std_sym_");
      cpSync(STD_DIR, symStd, { recursive: true });
      writeFileSync(join(symStd, "escape.txt"), "evil", "utf8");
      symlinkSync(join(symStd, "escape.txt"), join(symStd, "Core/Escape.tt"));
      const symRes = runCmd(process.execPath, [BUILD_MANIFEST_SCRIPT, "--dir", symStd, "--check"]);
      check(symRes.status !== 0, `§3 build_manifest must reject symlink inside Core/`);
      console.log(`  [§3] Sidecar manifest tamper (.tt/.mjs) & symlink rejection (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. CLI `--std-dir` happy path, externalized runtimes & tamper -> StdlibIntegrityError
    // -------------------------------------------------------------------------
    {
      const stdCopy = mkTmp("taut_p6a_cli_std_");
      cpSync(STD_DIR, stdCopy, { recursive: true });
      const proj = mkTmp("taut_p6a_cli_proj_");
      writeProjFile(
        proj,
        "src/App/Demo.tt",
        `module App.Demo
level L3
realm shared

pub export fn inc(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }
= x + 1

pub fn async_demo() -> Int uses { Async } = {
  with_scope(fn(sc) => {
    Scope.on_exit(sc, fn() => ())
    let t = Scope.spawn(sc, fn() => Scope.step_read("k", fn() => 42).await)
    t.await
  }).await
}
`,
      );

      // 4a. Happy path with subcommand `--std-dir`
      const out1 = join(proj, "out1");
      const b1 = runCmd(bin, ["build", "--js", "--std-dir", stdCopy, proj, "--out", out1]);
      check(b1.status === 0, `§4a build --js --std-dir failed: ${b1.stdout}\n${b1.stderr}`);
      check(
        readFileSync(join(out1, "_runtime.mjs")).equals(readFileSync(join(STD_DIR, "runtime/_taut_runtime.mjs"))),
        `§4a emitted _runtime.mjs must match std/runtime/_taut_runtime.mjs byte-for-byte`,
      );
      check(
        readFileSync(join(out1, "_taut_async.mjs")).equals(readFileSync(join(STD_DIR, "runtime/_taut_async.mjs"))),
        `§4a emitted _taut_async.mjs must match std/runtime/_taut_async.mjs byte-for-byte`,
      );

      // 4b. Global flag placement + `--runtime-check-specs`
      const out2 = join(proj, "out2");
      const b2 = runCmd(bin, ["--std-dir", stdCopy, "build", "--js", "--no-cache", "--runtime-check-specs", proj, "--out", out2]);
      check(b2.status === 0, `§4b global --std-dir build failed: ${b2.stdout}\n${b2.stderr}`);
      const rtTrue = readFileSync(join(out2, "_runtime.mjs"), "utf8");
      const rtFalse = readFileSync(join(STD_DIR, "runtime/_taut_runtime.mjs"), "utf8");
      check(
        rtTrue === rtFalse.replace("// mode: runtime-check-specs=false\n", "// mode: runtime-check-specs=true\n"),
        `§4b --runtime-check-specs _runtime.mjs must differ ONLY in mode header line`,
      );

      // Verify zero writes into `stdCopy`
      const bmAfter = runCmd(process.execPath, [BUILD_MANIFEST_SCRIPT, "--dir", stdCopy, "--check"]);
      check(bmAfter.status === 0, `§4b tautc must never write into std sidecar dir`);

      // 4c. Tampered `.tt` -> StdlibIntegrityError on build, check, verify, audit
      const origTextTt = readFileSync(join(stdCopy, "Core/Text.tt"), "utf8");
      writeFileSync(join(stdCopy, "Core/Text.tt"), `${origTextTt}-- tampered\n`, "utf8");
      for (const [label, cmdArgs] of [
        ["build", ["build", "--js", "--std-dir", stdCopy, proj, "--out", join(proj, "out_bad_tt")]],
        ["check", ["check", "--std-dir", stdCopy, proj]],
        ["verify", ["verify", "--std-dir", stdCopy, proj]],
        ["audit", ["audit", "--std-dir", stdCopy, proj]],
      ] as Array<[string, string[]]>) {
        const r = runCmd(bin, cmdArgs);
        const all = `${r.stdout}\n${r.stderr}`;
        check(
          r.status !== 0 && all.includes("StdlibIntegrityError") && all.includes("Core/Text.tt"),
          `§4c ${label} must fail with StdlibIntegrityError on tampered Core/Text.tt, got rc=${r.status}:\n${all}`,
        );
      }
      writeFileSync(join(stdCopy, "Core/Text.tt"), origTextTt, "utf8");

      // 4d. Tampered `.mjs` -> StdlibIntegrityError
      const origAsyncMjs = readFileSync(join(stdCopy, "runtime/_taut_async.mjs"), "utf8");
      writeFileSync(join(stdCopy, "runtime/_taut_async.mjs"), `${origAsyncMjs}// tampered\n`, "utf8");
      const rBadMjs = runCmd(bin, ["build", "--js", "--std-dir", stdCopy, proj, "--out", join(proj, "out_bad_mjs")]);
      const allBadMjs = `${rBadMjs.stdout}\n${rBadMjs.stderr}`;
      check(
        rBadMjs.status !== 0 && allBadMjs.includes("StdlibIntegrityError") && allBadMjs.includes("runtime/_taut_async.mjs"),
        `§4d build must fail with StdlibIntegrityError on tampered _taut_async.mjs, got rc=${rBadMjs.status}:\n${allBadMjs}`,
      );
      writeFileSync(join(stdCopy, "runtime/_taut_async.mjs"), origAsyncMjs, "utf8");

      // 4e. Symlink escape in sidecar -> StdlibIntegrityError
      const outsideFile = join(proj, "outside.tt");
      writeFileSync(outsideFile, origTextTt, "utf8");
      unlinkSync(join(stdCopy, "Core/Text.tt"));
      symlinkSync(outsideFile, join(stdCopy, "Core/Text.tt"));
      const rSym = runCmd(bin, ["build", "--js", "--std-dir", stdCopy, proj, "--out", join(proj, "out_bad_sym")]);
      check(
        rSym.status !== 0 && `${rSym.stdout}\n${rSym.stderr}`.includes("StdlibIntegrityError"),
        `§4e symlink inside std sidecar must fail with StdlibIntegrityError:\n${rSym.stdout}\n${rSym.stderr}`,
      );
      unlinkSync(join(stdCopy, "Core/Text.tt"));
      writeFileSync(join(stdCopy, "Core/Text.tt"), origTextTt, "utf8");

      // 4f. Unhashed `.tt` dropped in sidecar -> StdlibIntegrityError
      writeFileSync(join(stdCopy, "Core/Evil.tt"), "module Core.Evil\nlevel L3\nrealm shared\n", "utf8");
      const rUnhashed = runCmd(bin, ["check", "--std-dir", stdCopy, proj]);
      check(
        rUnhashed.status !== 0 && `${rUnhashed.stdout}\n${rUnhashed.stderr}`.includes("StdlibIntegrityError"),
        `§4f unhashed Core/Evil.tt must fail with StdlibIntegrityError:\n${rUnhashed.stdout}\n${rUnhashed.stderr}`,
      );
      unlinkSync(join(stdCopy, "Core/Evil.tt"));
      console.log(`  [§4] CLI --std-dir happy path, runtime fidelity & StdlibIntegrityError checks (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §5 & §6. `--allow-unpinned-std` (local OK, `--ci` hard-reject) & FP#7 std_sha256 partitioning
    // -------------------------------------------------------------------------
    {
      const pinnedStd = mkTmp("taut_p6a_pinned_std_");
      cpSync(STD_DIR, pinnedStd, { recursive: true });

      const unpinnedStd = mkTmp("taut_p6a_unpinned_std_");
      cpSync(STD_DIR, unpinnedStd, { recursive: true });
      const marker = "// custom-unpinned-sidecar-runtime-marker\n";
      const origRt = readFileSync(join(unpinnedStd, "runtime/_taut_runtime.mjs"), "utf8");
      writeFileSync(join(unpinnedStd, "runtime/_taut_runtime.mjs"), `${origRt}${marker}`, "utf8");
      // Regenerate manifest.json for unpinnedStd (valid internal hashes, different root SHA-256!)
      const regen = runCmd(process.execPath, [BUILD_MANIFEST_SCRIPT, "--dir", unpinnedStd]);
      check(regen.status === 0, `§5 failed to regenerate unpinned manifest: ${regen.stderr}`);
      const unpinnedManifestSha = sha256Hex(readFileSync(join(unpinnedStd, "manifest.json")));
      check(unpinnedManifestSha !== actualManifestSha, `§5 unpinned manifest sha must differ from pinned sha`);

      const proj = mkTmp("taut_p6a_verify_proj_");
      writeProjFile(
        proj,
        "src/App/Math.tt",
        `module App.Math
level L3
realm shared

pub export fn add1(x: Int) -> Int
  requires x >= 0
  requires x < 100
  ensures match outcome { Ok(r) => r == x + 1, Fail(_) => false }
= x + 1
`,
      );

      // 5a. Mismatched root hash rejected WITHOUT `--allow-unpinned-std`
      const rNoFlag = runCmd(bin, ["build", "--js", "--std-dir", unpinnedStd, proj, "--out", join(proj, "out_noflag")]);
      check(
        rNoFlag.status !== 0 && `${rNoFlag.stdout}\n${rNoFlag.stderr}`.includes("StdlibIntegrityError"),
        `§5a mismatched root hash must fail without --allow-unpinned-std:\n${rNoFlag.stdout}\n${rNoFlag.stderr}`,
      );

      // 5b. Accepted locally WITH `--allow-unpinned-std`, and emitted `_runtime.mjs` comes from `StdSnapshot`!
      const outUnpinned = join(proj, "out_unpinned");
      const rLocal = runCmd(bin, ["build", "--js", "--std-dir", unpinnedStd, "--allow-unpinned-std", proj, "--out", outUnpinned]);
      check(rLocal.status === 0, `§5b local --allow-unpinned-std build failed:\n${rLocal.stdout}\n${rLocal.stderr}`);
      const emittedRt = readFileSync(join(outUnpinned, "_runtime.mjs"), "utf8");
      check(
        emittedRt.includes(marker),
        `§5b emitted _runtime.mjs must come from verified in-memory StdSnapshot (missing marker)`,
      );

      // 5c. `--allow-unpinned-std` HARD-REJECTED under `--ci` AND unconditionally under `tautc audit`!
      const auditPinnedOk = runCmd(bin, ["audit", "--std-dir", pinnedStd, proj]);
      check(auditPinnedOk.status === 0, `§5c audit with pinned --std-dir must succeed:\n${auditPinnedOk.stdout}\n${auditPinnedOk.stderr}`);
      const ciCases: Array<[string, string[]]> = [
        ["verify --ci (with --std-dir)", ["verify", "--ci", "--std-dir", unpinnedStd, "--allow-unpinned-std", proj]],
        ["verify --ci (no --std-dir)", ["verify", "--ci", "--allow-unpinned-std", proj]],
        ["build --verified --ci (with --std-dir)", ["build", "--js", "--verified", "--ci", "--std-dir", unpinnedStd, "--allow-unpinned-std", proj, "--out", join(proj, "out_ci1")]],
        ["build --verified --ci (no --std-dir)", ["build", "--js", "--verified", "--ci", "--allow-unpinned-std", proj, "--out", join(proj, "out_ci2")]],
        ["audit --ci (with --std-dir)", ["audit", "--ci", "--std-dir", unpinnedStd, "--allow-unpinned-std", proj]],
        ["audit --ci (no --std-dir)", ["audit", "--ci", "--allow-unpinned-std", proj]],
        ["audit (with --std-dir, no --ci)", ["audit", "--std-dir", unpinnedStd, "--allow-unpinned-std", proj]],
        ["audit (no --std-dir, no --ci)", ["audit", "--allow-unpinned-std", proj]],
      ];
      for (const [label, cArgs] of ciCases) {
        const r = runCmd(bin, cArgs);
        const all = `${r.stdout}\n${r.stderr}`;
        check(
          r.status !== 0 && all.includes("StdlibIntegrityError") && all.includes("--ci"),
          `§5c ${label} must hard-reject --allow-unpinned-std with StdlibIntegrityError, got rc=${r.status}:\n${all}`,
        );
      }

      // 6. `std_sha256` & `unpinned-<sha256>` FP#7 cache partitioning in `tautc verify`
      const cacheDir = join(proj, "fp7-cache");
      const vPinCold = runCmd(bin, ["verify", "--cache-dir", cacheDir, "--std-dir", pinnedStd, "--json", proj]);
      check(vPinCold.status === 0, `§6 pinned cold verify failed: ${vPinCold.stdout}\n${vPinCold.stderr}`);
      const jPinCold = JSON.parse(vPinCold.stdout.trim()) as { allProved: boolean; cache_hits: number; cache_misses: number };
      check(jPinCold.allProved && jPinCold.cache_hits === 0 && jPinCold.cache_misses === 1, `§6 pinned cold expected 0/1: ${vPinCold.stdout}`);
      check(existsSync(join(cacheDir, "fp7", actualManifestSha)), `§6 pinned partition dir fp7/${actualManifestSha} must exist`);

      const vPinWarm = runCmd(bin, ["verify", "--cache-dir", cacheDir, "--std-dir", pinnedStd, "--json", proj]);
      check(vPinWarm.status === 0, `§6 pinned warm verify failed: ${vPinWarm.stdout}\n${vPinWarm.stderr}`);
      const jPinWarm = JSON.parse(vPinWarm.stdout.trim()) as { allProved: boolean; cache_hits: number; cache_misses: number };
      check(jPinWarm.allProved && jPinWarm.cache_hits === 1 && jPinWarm.cache_misses === 0, `§6 pinned warm expected 1/0: ${vPinWarm.stdout}`);

      // Switching to unpinned sidecar on the SAME cacheDir MUST isolate into `unpinned-<sha256>` namespace!
      const vUnpinCold = runCmd(bin, ["verify", "--cache-dir", cacheDir, "--std-dir", unpinnedStd, "--allow-unpinned-std", "--json", proj]);
      check(vUnpinCold.status === 0, `§6 unpinned cold verify failed: ${vUnpinCold.stdout}\n${vUnpinCold.stderr}`);
      const jUnpinCold = JSON.parse(vUnpinCold.stdout.trim()) as { allProved: boolean; cache_hits: number; cache_misses: number };
      check(jUnpinCold.allProved && jUnpinCold.cache_hits === 0 && jUnpinCold.cache_misses === 1, `§6 unpinned cold expected 0/1: ${vUnpinCold.stdout}`);

      const fp7Partitions = readdirSync(join(cacheDir, "fp7")).sort();
      check(fp7Partitions.length === 2, `§6 expected 2 isolated fp7 partitions (pinned vs unpinned), got: ${JSON.stringify(fp7Partitions)}`);

      // Second unpinned run hits cache
      const vUnpinWarm = runCmd(bin, ["verify", "--cache-dir", cacheDir, "--std-dir", unpinnedStd, "--allow-unpinned-std", "--json", proj]);
      const jUnpinWarm = JSON.parse(vUnpinWarm.stdout.trim()) as { allProved: boolean; cache_hits: number; cache_misses: number };
      check(jUnpinWarm.allProved && jUnpinWarm.cache_hits === 1 && jUnpinWarm.cache_misses === 0, `§6 unpinned warm expected 1/0: ${vUnpinWarm.stdout}`);

      // Switching back to pinned sidecar STILL hits pinned cache (zero cross-poisoning)
      const vPinStillWarm = runCmd(bin, ["verify", "--cache-dir", cacheDir, "--std-dir", pinnedStd, "--json", proj]);
      const jPinStillWarm = JSON.parse(vPinStillWarm.stdout.trim()) as { allProved: boolean; cache_hits: number; cache_misses: number };
      check(jPinStillWarm.allProved && jPinStillWarm.cache_hits === 1 && jPinStillWarm.cache_misses === 0, `§6 pinned still warm expected 1/0: ${vPinStillWarm.stdout}`);
      console.log(`  [§5-§6] --allow-unpinned-std (local OK / --ci rejected) & FP#7 std_sha256 partitioning (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §7. Registry-driven C99 named UnsupportedTargetFeature refusals
    // -------------------------------------------------------------------------
    {
      const c99Cases: Array<[string, string, string]> = [
        ["Float64.total_cmp", `module T.C\nlevel L1\nimport Core.Float64\npub fn f(a: Float64, b: Float64) -> Int = Float64.total_cmp(lhs: a, rhs: b)\n`, "Float64.total_cmp"],
        ["Array.build", `module T.C\nlevel L1\nimport Core.Array\nimport Core.ArrayBuilder\npub fn f() -> Array(Int) = Array.build(fn(b: ArrayBuilder(Int)) => b.push(1))\n`, "Array.build"],
        ["Assert.that", `module T.C\nlevel L1\npub fn f(x: Int) -> Unit = Assert.that(x > 0, "pos")\n`, "Assert.that"],
        ["Schedule.retry", `module T.C\nlevel L1\npub fn f() -> Int = Schedule.retry(2, fn() => 1)\n`, "Schedule.retry"],
        ["Url.parse_literal", `module T.C\nlevel L1\npub fn f() -> Int = { let _ = Url.parse_literal("https://example.com")\n 1 }\n`, "Url.parse_literal"],
        ["ClassList.of", `module T.C\nlevel L1\npub fn f() -> Int = { let _ = ClassList.of("btn")\n 1 }\n`, "ClassList.of"],
        ["Debug.show", `module T.C\nlevel L1\npub fn f() -> Text = Debug.show(1)\n`, "Debug.show"],
        ["Sql.query", `module T.C\nlevel L1\npub fn f() -> StaticText = Sql.query("SELECT 1")\n`, "Sql.query"],
        ["Html.trusted", `module T.C\nlevel L1\npub fn f() -> StaticText = Html.trusted("<p>ok</p>")\n`, "Html.trusted"],
        ["Shell.arg", `module T.C\nlevel L1\npub fn f() -> StaticText = Shell.arg("--ok")\n`, "Shell.arg"],
        ["Json.decode_string", `module T.C\nlevel L1\npub fn f(s: Schema(Int, Text, Text), r: Text) -> Int = Json.decode_string(s, r)\n`, "Json.decode_string"],
        ["Decimal.decimal_string_schema", `module T.C\nlevel L1\npub fn f() -> Schema(Decimal53(2), Text, Text) = Decimal.decimal_string_schema(2)\n`, "Decimal.decimal_string_schema"],
        ["with_layer", `module T.C\nlevel L1\npub cap C\npub layer L provides { C } = { C: 1, }\npub fn f() -> Int = with_layer(L, fn() => 1)\n`, "with_layer"],
      ];

      for (const [label, src, wantName] of c99Cases) {
        const cp = mkTmp("taut_p6a_c99_");
        const co = join(cp, "out");
        writeProjFile(cp, "src/T/C.tt", src);
        const cr = runCmd(bin, ["build", "--c", "--no-cache", cp, "--out", co]);
        const outAll = `${cr.stdout}\n${cr.stderr}`;
        check(
          cr.status !== 0 &&
            outAll.includes("UnsupportedTargetFeature") &&
            outAll.includes(wantName) &&
            !outAll.includes("Unsupported or unresolved call target"),
          `§7 C99 refusal for ${label} must report named UnsupportedTargetFeature('${wantName}') without generic fallback, got rc=${cr.status}:\n${outAll}`,
        );
      }
      console.log(`  [§7] Registry-driven C99 named UnsupportedTargetFeature refusals (${c99Cases.length} intrinsics, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §8. Pay-as-you-go sidecar runtimes (`_taut_services.mjs`, `_taut_stream.mjs`, `_taut_sql.mjs`)
    // -------------------------------------------------------------------------
    {
      // Pure project: 0 B of _taut_services.mjs, _taut_stream.mjs, _taut_sql.mjs emitted
      const pureProj = mkTmp("taut_p6a_paygo_pure_");
      const pureOut = join(pureProj, "out");
      writeProjFile(pureProj, "src/App/Pure.tt", "module App.Pure\nlevel L3\nrealm shared\npub export fn inc(x: Int) -> Int = x + 1\n");
      const bp = runCmd(bin, ["--std-dir", STD_DIR, "build", "--js", "--no-cache", pureProj, "--out", pureOut]);
      check(bp.status === 0, `§8 pure build failed: ${bp.stderr}`);
      check(!existsSync(join(pureOut, "_taut_services.mjs")), "§8 pure build must NOT copy _taut_services.mjs");
      check(!existsSync(join(pureOut, "_taut_stream.mjs")), "§8 pure build must NOT copy _taut_stream.mjs");
      check(!existsSync(join(pureOut, "_taut_sql.mjs")), "§8 pure build must NOT copy _taut_sql.mjs");

      // Project importing _taut_sql.mjs ONLY copies _taut_sql.mjs (not services/stream)
      const sqlProj = mkTmp("taut_p6a_paygo_sql_");
      const sqlOut = join(sqlProj, "out");
      writeProjFile(
        sqlProj,
        "src/App/SqlUse.tt",
        `module App.SqlUse
level L1
realm server
foreign npm "../_taut_sql.mjs" as SqlRt
@pure_foreign
foreign fn SqlRt.sha256Hex(s: Text) -> Text
  access read
  idempotent true
pub export fn digest(s: Text) -> Text = SqlRt.sha256Hex(s: s)
`,
      );
      const bs = runCmd(bin, ["--std-dir", STD_DIR, "build", "--js", sqlProj, "--out", sqlOut]);
      check(bs.status === 0, `§8 sql build failed: ${bs.stderr}`);
      check(existsSync(join(sqlOut, "_taut_sql.mjs")), "§8 sql build must copy _taut_sql.mjs from verified sidecar");
      check(!existsSync(join(sqlOut, "_taut_services.mjs")), "§8 sql build must NOT copy unused _taut_services.mjs");
      check(!existsSync(join(sqlOut, "_taut_stream.mjs")), "§8 sql build must NOT copy unused _taut_stream.mjs");
      check(
        readFileSync(join(sqlOut, "_taut_sql.mjs"), "utf8") === readFileSync(join(STD_DIR, "runtime/_taut_sql.mjs"), "utf8"),
        "§8 copied _taut_sql.mjs must match verified sidecar byte-for-byte",
      );
      // Warm incremental rebuild retains _taut_sql.mjs
      const bsWarm = runCmd(bin, ["--std-dir", STD_DIR, "build", "--js", sqlProj, "--out", sqlOut]);
      check(bsWarm.status === 0 && existsSync(join(sqlOut, "_taut_sql.mjs")), "§8 warm incremental build keeps _taut_sql.mjs");
      console.log(`  [§8] Pay-as-you-go sidecar runtimes (0 B pure, exact copy when imported, ${engine}): OK`);
    }

    console.log(`\nPASS: diff_phase6a_sidecar (${engine}, ${checks} checks)`);
  } finally {
    for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
  }
}

main();
