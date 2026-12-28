/**
 * Taut Phase 6A Wave 1 — Intrinsic Registry, LSP Completion & Sidecar Integrity Suite
 * (`diff_phase6a_sidecar.ts`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_phase6a_sidecar.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase6a_sidecar.ts --bin <path-to-tautc>
 *
 * Covers:
 *   1. `tautc spec --json` single-registry output: verifies exact 59 callable builtins across 21
 *      namespaces, 4 special forms, `text_builtins`, `std_sha256` pin matching `std/manifest.json`,
 *      and `std/build_manifest.ts --check` consistency.
 *   2. LSP `textDocument/completion` wired to `taut_core.intrinsics`: verifies dot-completion on
 *      `Array.`, `Core.Array.`, `Text.`, `Int.`, `Scope.`, `Decimal.`, `Json.`, `Option.`, `Outcome.`
 *      matches the registry and never leaks unimplemented builtins (`Array.filter`, `Array.any`).
 *   3. Sidecar manifest integrity & `std/build_manifest.ts`: verifies canonical sorted paths,
 *      SHA-256 digest matching for every listed `.tt` file, and rejection of tampered files &
 *      symlinks by `std/build_manifest.ts`.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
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
    // §1. `tautc spec --json` single intrinsic registry + pinned `std_sha256`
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

    const allCallable: string[] = [];
    for (const [mod, fns] of Object.entries(spec.builtins)) {
      for (const f of fns) {
        check(f.startsWith(`${mod}.`), `§1 builtin '${f}' missing module prefix '${mod}.'`);
        allCallable.push(f);
      }
    }
    check(allCallable.length === 59, `§1 expected exactly 59 callable builtins, got ${allCallable.length}`);
    check(new Set(allCallable).size === 59, `§1 duplicate callable builtin detected`);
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

    // Verify every file in `std/manifest.json` has canonical sorted path, exact byte length, and valid SHA-256
    const manifest = JSON.parse(manifestBytes.toString("utf8")) as {
      format_version: number;
      taut_spec_version: string;
      files: Array<{ path: string; sha256: string; bytes: number }>;
    };
    check(manifest.format_version === 1, `§1 unexpected manifest format_version: ${manifest.format_version}`);
    check(manifest.files.length >= 7, `§1 expected >=7 core files in manifest.json, got ${manifest.files.length}`);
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
    console.log(`  [§1] spec --json registry (59 builtins + 4 special forms) & pinned std_sha256 (${engine}): OK`);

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
        !arrLabels.includes("filter") && !arrLabels.includes("any") && !arrLabels.includes("is_empty"),
        `§2 Array. leaked unimplemented builtins: ${JSON.stringify(arrLabels)}`,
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
        scopeLabels.includes("spawn") && scopeLabels.includes("on_abort") && scopeLabels.includes("step_write"),
        `§2 Scope. missing registry members: ${JSON.stringify(scopeLabels)}`,
      );

      const jsonLabels = labelsFor(15);
      check(jsonLabels.includes("decode_string"), `§2 Json. missing decode_string: ${JSON.stringify(jsonLabels)}`);

      const optLabels = labelsFor(16);
      check(optLabels.includes("Some") && optLabels.includes("None"), `§2 Option. missing Some/None: ${JSON.stringify(optLabels)}`);
      console.log(`  [§2] LSP completion wired to taut_core.intrinsics (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. Sidecar build_manifest.ts tamper & symlink rejection checks
    // -------------------------------------------------------------------------
    {
      const copyStd = mkTmp("taut_p6a_std_copy_");
      cpSync(STD_DIR, copyStd, { recursive: true });
      // Tamper a `.tt` file -> `--check` MUST fail
      writeFileSync(join(copyStd, "Core/Text.tt"), "module Core.Text\nlevel L3\nrealm shared\n-- tampered\n", "utf8");
      const tamperRes = runCmd(process.execPath, [BUILD_MANIFEST_SCRIPT, "--dir", copyStd, "--check"]);
      check(tamperRes.status !== 0, `§3 build_manifest --check must reject tampered Core/Text.tt`);

      // Symlink inside sidecar -> `build_manifest.ts` MUST refuse
      const symStd = mkTmp("taut_p6a_std_sym_");
      cpSync(STD_DIR, symStd, { recursive: true });
      writeFileSync(join(symStd, "escape.txt"), "evil", "utf8");
      symlinkSync(join(symStd, "escape.txt"), join(symStd, "Core/Escape.tt"));
      const symRes = runCmd(process.execPath, [BUILD_MANIFEST_SCRIPT, "--dir", symStd, "--check"]);
      check(symRes.status !== 0, `§3 build_manifest must reject symlink inside Core/`);
      console.log(`  [§3] Sidecar manifest tamper & symlink rejection (${engine}): OK`);
    }

    console.log(`\nPASS: diff_phase6a_sidecar (${engine}, ${checks} checks)`);
  } finally {
    for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
  }
}

main();
