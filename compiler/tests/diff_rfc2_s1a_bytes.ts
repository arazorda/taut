/**
 * Taut RFC-0002 Stage 1a (`R0-8b`) — Native `Uint8Array`-Backed `Core.Bytes`
 * Functional Parity, Immutability, Service Compatibility & 16 MiB Performance Suite
 * (`diff_rfc2_s1a_bytes.ts`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_rfc2_s1a_bytes.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_rfc2_s1a_bytes.ts --bin <path-to-tautc>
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
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");
const ENGINE = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";

let passed = 0;
let failed = 0;

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL (${ENGINE}): ${msg}`);
  }
}

function checkThrows(fn: () => unknown, expectedKind: string, msg: string): void {
  let threw = false;
  let kind = "";
  try {
    const r = fn() as { ok?: boolean } | undefined;
    if (r && typeof r === "object" && r.ok === false) {
      threw = true;
      kind = expectedKind;
    }
  } catch (e: unknown) {
    threw = true;
    kind = String((e as { kind?: unknown; name?: unknown })?.kind ?? (e as { name?: unknown })?.name ?? "");
  }
  check(threw && (!expectedKind || kind.includes(expectedKind)), `${msg} (threw=${threw}, kind=${kind})`);
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT FAIL (${ENGINE}): ${msg}`);
}

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    }
  }
  if (!bin) {
    for (const cand of [
      resolve(__dirname, "../tautc"),
      resolve(__dirname, "../taut_driver"),
      "/tmp/tautc_s0_opt3",
      "/tmp/tautc-s0-rfc2",
    ]) {
      if (existsSync(cand)) {
        bin = cand;
        break;
      }
    }
  }
  if (!bin || !existsSync(bin)) {
    throw new Error("Missing --bin <path-to-tautc> (binary not found)");
  }
  return bin;
}

function runBin(bin: string, args: string[], cwd?: string) {
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    cwd,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

function createTempUpdatedStd(baseTmp: string): string {
  const stdCopy = join(baseTmp, "std_live");
  cpSync(STD_DIR, stdCopy, { recursive: true });
  const manifestPath = join(stdCopy, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    format_version: number;
    taut_spec_version: string;
    files: Array<{ path: string; sha256: string; bytes: number }>;
  };
  for (const entry of manifest.files) {
    const abs = join(stdCopy, entry.path);
    const buf = readFileSync(abs);
    entry.sha256 = createHash("sha256").update(buf).digest("hex");
    entry.bytes = buf.length;
  }
  for (const extra of ["runtime/_taut_bytes.mjs", "runtime/_taut_bytes.d.ts"]) {
    if (!manifest.files.some((f) => f.path === extra)) {
      const buf = readFileSync(join(stdCopy, extra));
      manifest.files.push({
        path: extra,
        sha256: createHash("sha256").update(buf).digest("hex"),
        bytes: buf.length,
      });
    }
  }
  manifest.files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return stdCopy;
}

function medianMs(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

async function main(): Promise<void> {
  const bin = parseBin();
  console.log(`=== RFC-0002 Stage 1a Core.Bytes Uint8Array Suite (${ENGINE}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  const baseTmp = mkTmp("taut_s1a_bytes_");
  const liveStd = createTempUpdatedStd(baseTmp);

  try {
    // -------------------------------------------------------------------------
    // §0. Format check, runtime size, realm shared & zero unused overhead
    // -------------------------------------------------------------------------
    {
      const fmtRes = runBin(bin, ["fmt", "--check", join(STD_DIR, "Core/Bytes.tt")]);
      check(fmtRes.status === 0, `§0 tautc fmt --check std/Core/Bytes.tt failed: ${fmtRes.stdout}\n${fmtRes.stderr}`);

      const bytesTt = readFileSync(join(STD_DIR, "Core/Bytes.tt"), "utf8");
      check(bytesTt.includes("module Core.Bytes"), "§0 Core/Bytes.tt must declare module Core.Bytes");
      check(bytesTt.includes("level L3"), "§0 Core/Bytes.tt must stay level L3");
      check(bytesTt.includes("realm shared"), "§0 Core/Bytes.tt must stay realm shared");

      const rtBuf = readFileSync(join(STD_DIR, "runtime/_taut_bytes.mjs"));
      const gzLen = gzipSync(rtBuf, { level: 9 }).length;
      check(existsSync(join(STD_DIR, "runtime/_taut_bytes.d.ts")), "§0 missing std/runtime/_taut_bytes.d.ts");
      check(gzLen <= 5120, `§0 _taut_bytes.mjs gzip-9 unexpectedly large: ${gzLen} B`);

      // Non-Bytes project must NOT import _taut_bytes.mjs
      const pureProj = mkTmp("taut_s1a_pure_");
      const pureOut = join(pureProj, "out");
      writeProjFile(
        pureProj,
        "src/App/NoBytes.tt",
        `module App.NoBytes
level L3
realm shared
pub export fn inc(x: Int) -> Int = x + 1
`,
      );
      const bp = runBin(bin, [
        "--std-dir",
        liveStd,
        "--allow-unpinned-std",
        "build",
        "--js",
        "--no-cache",
        pureProj,
        "--out",
        pureOut,
      ]);
      check(bp.status === 0, `§0 pure project build failed: ${bp.stderr}`);
      const pureJs = readFileSync(join(pureOut, "_internal/App.NoBytes.mjs"), "utf8");
      check(!pureJs.includes("_taut_bytes.mjs"), "§0 pure project must NOT import _taut_bytes.mjs");

      console.log(`  [§0] fmt --check, level L3/realm shared, _taut_bytes.mjs (${rtBuf.length} B raw / ${gzLen} B gz9, ${ENGINE}): OK`);
    }

    // -------------------------------------------------------------------------
    // §1. Compiled Taut Parity Suite (`Core.Bytes` + `realm client` + `realm server`)
    // -------------------------------------------------------------------------
    const proj = mkTmp("taut_s1a_full_");
    const outDir = join(proj, "out");
    writeProjFile(proj, "taut.toml", `[package]\nname = "bytes_s1a"\nversion = "0.1.0"\n`);

    // Client-realm pure L3 consumer proving `Core.Bytes` works in `realm client` & `uses {}`!
    writeProjFile(
      proj,
      "src/App/ClientBytes.tt",
      `module App.ClientBytes
level L3
realm client

import Core.Bytes

pub export fn client_roundtrip_utf8(s: Text) -> Outcome(Text, Core.Bytes.BytesError) =
  Core.Bytes.to_utf8(b: Core.Bytes.from_utf8(s: s))
`,
    );

    // Server-realm full parity + Std.Crypto + Std.Random integration harness
    writeProjFile(
      proj,
      "src/App/BytesHarness.tt",
      `module App.BytesHarness
level L1
realm server

import Core.Array
import Core.Bytes
import Core.Text
import Std.Clock
import Std.Random
import Std.Crypto

pub export fn b_empty_info() -> (Int, Bool, Array(Int), Text, Text) = {
  let e = Core.Bytes.empty()
  (
    Core.Bytes.len(b: e),
    Core.Bytes.is_empty(b: e),
    Core.Bytes.to_array(b: e),
    Core.Bytes.to_hex(b: e),
    Core.Bytes.to_base64url(b: e),
  )
}

pub export fn b_from_to_array(xs: Array(Int)) -> Array(Int) =
  Core.Bytes.to_array(b: Core.Bytes.from_array(data: xs))

pub export fn b_len(xs: Array(Int)) -> Int =
  Core.Bytes.len(b: Core.Bytes.from_array(data: xs))

pub export fn b_is_empty(xs: Array(Int)) -> Bool =
  Core.Bytes.is_empty(b: Core.Bytes.from_array(data: xs))

pub export fn b_get(xs: Array(Int), idx: Int) -> Int =
  Core.Bytes.get(b: Core.Bytes.from_array(data: xs), idx: idx)

pub export fn b_concat(a: Array(Int), b: Array(Int)) -> Array(Int) =
  Core.Bytes.to_array(b: Core.Bytes.concat(a: Core.Bytes.from_array(data: a), b: Core.Bytes.from_array(data: b)))

pub export fn b_slice(xs: Array(Int), start: Int, end: Int) -> Array(Int) =
  Core.Bytes.to_array(b: Core.Bytes.slice(b: Core.Bytes.from_array(data: xs), start: start, end: end))

pub export fn b_byte_slice(xs: Array(Int), start: Int, end: Int) -> Array(Int) =
  Core.Bytes.to_array(b: Core.Bytes.byte_slice(b: Core.Bytes.from_array(data: xs), start: start, end: end))

pub export fn b_nested_byte_slice_hex(xs: Array(Int), s1: Int, e1: Int, s2: Int, e2: Int) -> (Text, Text, Bool) = {
  let b0 = Core.Bytes.from_array(data: xs)
  let v1 = Core.Bytes.byte_slice(b: b0, start: s1, end: e1)
  let v2 = Core.Bytes.byte_slice(b: v1, start: s2, end: e2)
  let cp = Core.Bytes.slice(b: b0, start: s1 + s2, end: s1 + e2)
  (
    Core.Bytes.to_hex(b: v2),
    Core.Bytes.to_base64url(b: v2),
    Core.Bytes.equal_constant_time(a: v2, b: cp),
  )
}

pub export fn b_eq_ct(a: Array(Int), b: Array(Int)) -> Bool =
  Core.Bytes.equal_constant_time(a: Core.Bytes.from_array(data: a), b: Core.Bytes.from_array(data: b))

pub export fn b_to_hex(xs: Array(Int)) -> Text =
  Core.Bytes.to_hex(b: Core.Bytes.from_array(data: xs))

pub export fn b_from_hex(raw: Text) -> Array(Int) fails Core.Bytes.BytesError =
  Core.Bytes.to_array(b: Core.Bytes.from_hex(raw: raw)?)

pub export fn b_to_b64url(xs: Array(Int)) -> Text =
  Core.Bytes.to_base64url(b: Core.Bytes.from_array(data: xs))

pub export fn b_from_b64url(raw: Text) -> Array(Int) fails Core.Bytes.BytesError =
  Core.Bytes.to_array(b: Core.Bytes.from_base64url(raw: raw)?)

pub export fn b_utf8_roundtrip(s: Text) -> Outcome(Text, Core.Bytes.BytesError) =
  Core.Bytes.to_utf8(b: Core.Bytes.from_utf8(s: s))

pub export fn b_utf8_decode_raw(xs: Array(Int)) -> Outcome(Text, Core.Bytes.BytesError) =
  Core.Bytes.to_utf8(b: Core.Bytes.from_array(data: xs))

pub export fn b_from_transferred_roundtrip(xs: Array(Int)) -> Array(Int) =
  Core.Bytes.to_array(b: Core.Bytes.from_transferred(b: Core.Bytes.from_array(data: xs)))

-- Boundary ingress/egress checks for struct Bytes
pub export fn b_accept_struct(b: Core.Bytes.Bytes) -> Int =
  Core.Bytes.len(b: b)

pub export fn b_return_struct(xs: Array(Int)) -> Core.Bytes.Bytes =
  Core.Bytes.from_array(data: xs)

-- Std.Crypto & Std.Random interoperability (zero modification to _taut_services.mjs!)
pub export fn crypto_sha256_utf8(s: Text) -> Text uses { Async } =
  with_layer(Std.Crypto.SimCrypto, fn() => {
    let digest = Std.Crypto.sha256(data: Core.Bytes.from_utf8(s: s)).await
    Core.Bytes.to_hex(b: digest)
  })

pub export fn crypto_hmac_utf8(key: Text, msg: Text) -> Text uses { Async } =
  with_layer(Std.Crypto.SimCrypto, fn() => {
    let sk = Secret.wrap(Core.Bytes.from_utf8(s: key))
    let mac = Std.Crypto.hmac_sha256(key: sk, data: Core.Bytes.from_utf8(s: msg)).await
    Core.Bytes.to_hex(b: mac)
  })

pub export fn crypto_jwt_roundtrip(secret_txt: Text, payload_json: Text) -> Std.Crypto.JwtClaims uses { Async } fails Std.Crypto.CryptoError =
  with_layer(Std.Clock.SimClock, fn() => {
    with_layer(Std.Crypto.SimCrypto, fn() => {
      let sk = Secret.wrap(Core.Bytes.from_utf8(s: secret_txt))
      let tok = Std.Crypto.sign_jwt_hs256(secret: sk, payload_json: payload_json).await?
      Std.Crypto.verify_jwt_hs256(
        token: tok,
        secret: sk,
        opts: Std.Crypto.JwtVerifyOptions {
          allowed_algs: [Std.Crypto.JwtAlg.HS256],
          expected_iss: "https://taut.test",
          expected_aud: "s1a",
          clock_skew_seconds: 0,
        },
      ).await?
    })
  })

pub export fn random_bytes_interop() -> (Int, Int, Bool) fails Std.Random.RandomError =
  with_layer(Std.Random.SimRandom, fn() => {
    let rb = Std.Random.Random.bytes(n: 32)?
    let transferred = Core.Bytes.from_transferred(b: rb)
    let hex = Core.Bytes.to_hex(b: transferred)
    (
      Core.Bytes.len(b: rb),
      Text.utf16_len(hex),
      Core.Bytes.equal_constant_time(a: rb, b: transferred),
    )
  })
`,
    );

    const chk = runBin(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "check", "--json", proj]);
    check(chk.status === 0, `§1 harness check failed: ${chk.stdout}\n${chk.stderr}`);
    const bld = runBin(bin, [
      "--std-dir",
      liveStd,
      "--allow-unpinned-std",
      "build",
      "--js",
      "--no-cache",
      proj,
      "--out",
      outDir,
    ]);
    check(bld.status === 0, `§1 harness build failed: ${bld.stdout}\n${bld.stderr}`);
    assert(bld.status === 0, "Cannot continue without successful JS build");

    // Stage `_taut_bytes.mjs` into outDir (until Stage 1a compiler integration wires it into taut_cache).
    cpSync(join(STD_DIR, "runtime/_taut_bytes.mjs"), join(outDir, "_taut_bytes.mjs"));
    if (!existsSync(join(outDir, "_taut_services.mjs"))) {
      cpSync(join(STD_DIR, "runtime/_taut_services.mjs"), join(outDir, "_taut_services.mjs"));
    }

    const mod = await import(pathToFileURL(join(outDir, "App.BytesHarness.mjs")).href);
    const clientMod = await import(pathToFileURL(join(outDir, "App.ClientBytes.mjs")).href);
    const bytesRt = await import(pathToFileURL(join(outDir, "_taut_bytes.mjs")).href);
    const svc = await import(pathToFileURL(join(outDir, "_taut_services.mjs")).href);

    // 1a. empty, from_array, to_array, len, is_empty, get, concat, slice, byte_slice
    {
      const emp = mod.b_empty_info();
      check(
        emp.ok &&
          emp.value[0] === 0 &&
          emp.value[1] === true &&
          emp.value[2].length === 0 &&
          emp.value[3] === "" &&
          emp.value[4] === "",
        `§1a empty_info mismatch: ${JSON.stringify(emp)}`,
      );
      check(bytesRt.empty() instanceof Uint8Array, "§1a empty() must be instanceof Uint8Array");

      const all256 = Array.from({ length: 256 }, (_, i) => i);
      const rt256 = mod.b_from_to_array(all256);
      check(rt256.ok && JSON.stringify(rt256.value) === JSON.stringify(all256), "§1a 0..255 array round-trip");
      check(mod.b_len(all256).value === 256 && mod.b_is_empty(all256).value === false, "§1a len/is_empty");
      check(mod.b_get(all256, 0).value === 0 && mod.b_get(all256, 255).value === 255, "§1a get boundaries");

      // Out-of-bounds get traps
      for (const badIdx of [-1, 3, 999]) {
        checkThrows(() => mod.b_get([10, 20, 30], badIdx), "IndexOutOfBounds", `§1a get([10,20,30], ${badIdx}) must trap`);
      }
      checkThrows(() => mod.b_get([], 0), "IndexOutOfBounds", "§1a get([], 0) must trap");

      // Invalid byte values in from_array trap
      for (const badArr of [[-1], [256], [1, 2, 300]]) {
        checkThrows(() => mod.b_from_to_array(badArr), "PreconditionViolation", `§1a from_array(${JSON.stringify(badArr)}) must reject invalid byte`);
      }

      // concat
      check(JSON.stringify(mod.b_concat([], []).value) === "[]", "§1a concat empty+empty");
      check(JSON.stringify(mod.b_concat([], [1, 2]).value) === "[1,2]", "§1a concat empty+nonempty");
      check(JSON.stringify(mod.b_concat([1, 2], []).value) === "[1,2]", "§1a concat nonempty+empty");
      check(JSON.stringify(mod.b_concat([1, 2], [3, 4, 5]).value) === "[1,2,3,4,5]", "§1a concat nonempty+nonempty");

      // slice & byte_slice + nested unaligned byte_slice
      check(JSON.stringify(mod.b_slice([10, 20, 30, 40, 50], 1, 4).value) === "[20,30,40]", "§1a slice mid");
      check(JSON.stringify(mod.b_slice([10, 20, 30], 2, 2).value) === "[]", "§1a slice empty");
      check(JSON.stringify(mod.b_byte_slice([10, 20, 30, 40, 50], 1, 4).value) === "[20,30,40]", "§1a byte_slice mid");
      check(JSON.stringify(mod.b_byte_slice([10, 20, 30], 0, 3).value) === "[10,20,30]", "§1a byte_slice full");

      const nested = mod.b_nested_byte_slice_hex([0, 1, 2, 0xde, 0xad, 0xbe, 0xef, 9, 10], 1, 8, 2, 6);
      check(
        nested.ok && nested.value[0] === "deadbeef" && nested.value[1] === "3q2-7w" && nested.value[2] === true,
        `§1a nested unaligned byte_slice mismatch: ${JSON.stringify(nested)}`,
      );

      // Out-of-bounds slice & byte_slice traps
      for (const [s, e] of [
        [-1, 2],
        [2, 1],
        [0, 5],
        [4, 4],
      ]) {
        checkThrows(() => mod.b_slice([1, 2, 3], s, e), "IndexOutOfBounds", `§1a slice(${s},${e}) must trap`);
        checkThrows(() => mod.b_byte_slice([1, 2, 3], s, e), "IndexOutOfBounds", `§1a byte_slice(${s},${e}) must trap`);
      }

      // Constant-time equality (including word-aligned >=4B, unaligned, tail bytes, diff positions)
      check(mod.b_eq_ct([], []).value === true, "§1a eq_ct empty");
      check(mod.b_eq_ct([1, 2, 3, 4, 5, 6, 7], [1, 2, 3, 4, 5, 6, 7]).value === true, "§1a eq_ct 7B equal");
      check(mod.b_eq_ct([1, 2, 3, 4, 5, 6, 7], [9, 2, 3, 4, 5, 6, 7]).value === false, "§1a eq_ct diff first");
      check(mod.b_eq_ct([1, 2, 3, 4, 5, 6, 7], [1, 2, 3, 9, 5, 6, 7]).value === false, "§1a eq_ct diff mid");
      check(mod.b_eq_ct([1, 2, 3, 4, 5, 6, 7], [1, 2, 3, 4, 5, 6, 9]).value === false, "§1a eq_ct diff last");
      check(mod.b_eq_ct([1, 2, 3, 4], [1, 2, 3]).value === false, "§1a eq_ct diff len");

      // Hex vectors + invalid cases
      check(mod.b_to_hex([0x00, 0x0f, 0xde, 0xad, 0xbe, 0xef]).value === "000fdeadbeef", "§1a to_hex");
      const fh = mod.b_from_hex("000FdeadBEEF");
      check(fh.ok && JSON.stringify(fh.value) === "[0,15,222,173,190,239]", `§1a from_hex case-insensitive: ${JSON.stringify(fh)}`);
      const hex256 = mod.b_to_hex(all256).value;
      check(JSON.stringify(mod.b_from_hex(hex256).value) === JSON.stringify(all256), "§1a hex 0..255 round-trip");
      for (const badHex of ["a", "abc", "zz", "0g", "0G", "0x00", " 00", "00 ", "00\n", "éé"]) {
        const r = mod.b_from_hex(badHex);
        check(
          !r.ok && String(r.error?.kind).includes("InvalidHex"),
          `§1a from_hex(${JSON.stringify(badHex)}) must fail InvalidHex: ${JSON.stringify(r)}`,
        );
      }

      // RFC 4648 §5 unpadded base64url vectors + invalid cases
      const b64Cases: Array<[number[], string]> = [
        [[], ""],
        [[102], "Zg"],
        [[102, 111], "Zm8"],
        [[102, 111, 111], "Zm9v"],
        [[102, 111, 111, 98], "Zm9vYg"],
        [[102, 111, 111, 98, 97], "Zm9vYmE"],
        [[102, 111, 111, 98, 97, 114], "Zm9vYmFy"],
        [[0xfb, 0xff, 0xfe], "-__-"],
      ];
      for (const [arr, expected] of b64Cases) {
        const enc = mod.b_to_b64url(arr);
        check(enc.ok && enc.value === expected, `§1a to_base64url(${JSON.stringify(arr)}) expected ${expected}`);
        const dec = mod.b_from_b64url(expected);
        check(dec.ok && JSON.stringify(dec.value) === JSON.stringify(arr), `§1a from_base64url(${expected})`);
      }
      const b64_256 = mod.b_to_b64url(all256).value;
      check(JSON.stringify(mod.b_from_b64url(b64_256).value) === JSON.stringify(all256), "§1a b64url 0..255 round-trip");
      for (const badB64 of ["Zg==", "Zm8=", "a", "Zm9+", "Zm9/", "Zh", "Zm9", "Zm 9v", "Zm\n9v", "Zm\t9v", "Zm\v9v", "Zm\u00a0v"]) {
        const r = mod.b_from_b64url(badB64);
        check(
          !r.ok && String(r.error?.kind).includes("InvalidBase64Url"),
          `§1a from_base64url(${JSON.stringify(badB64)}) must fail InvalidBase64Url: ${JSON.stringify(r)}`,
        );
      }

      // UTF-8 round-trip (ASCII, multibyte, emoji, NUL, leading BOM U+FEFF) + realm client!
      for (const txt of ["", "hello world", "café λ", "日本語 €", "🚀🎉🦀", "a\0b", "\uFEFFleading-bom"]) {
        const r = mod.b_utf8_roundtrip(txt);
        check(r.ok && r.value?.ok === true && r.value.value === txt, `§1a utf8 round-trip(${JSON.stringify(txt)}): ${JSON.stringify(r)}`);
        const cr = clientMod.client_roundtrip_utf8(txt);
        check(cr.ok && cr.value?.ok === true && cr.value.value === txt, `§1a realm client utf8 round-trip(${JSON.stringify(txt)})`);
      }

      // Invalid UTF-8 sequences MUST return Outcome Fail(InvalidUtf8) cleanly
      const badUtf8s: number[][] = [
        [0x80], // lone continuation
        [0xc2], // truncated 2-byte
        [0xe2, 0x82], // truncated 3-byte
        [0xf0, 0x9f, 0x9a], // truncated 4-byte
        [0xc0, 0xaf], // overlong '/'
        [0xe0, 0x80, 0xaf], // overlong 3-byte
        [0xed, 0xa0, 0x80], // UTF-16 high surrogate
        [0xf4, 0x90, 0x80, 0x80], // > U+10FFFF
        [0xff], // invalid lead
      ];
      for (const seq of badUtf8s) {
        const r = mod.b_utf8_decode_raw(seq);
        const errKind = String(r.value?.error?._kind ?? r.value?.error?.kind ?? "");
        check(
          r.ok && r.value?.ok === false && errKind.includes("InvalidUtf8"),
          `§1a to_utf8(${JSON.stringify(seq)}) must return Fail(InvalidUtf8), got ${JSON.stringify(r)}`,
        );
      }

      // from_transferred Taut round-trip
      check(
        JSON.stringify(mod.b_from_transferred_roundtrip([7, 8, 9]).value) === "[7,8,9]",
        "§1a from_transferred Taut round-trip",
      );

      console.log(`  [§1] Full functional parity (empty/array/get/concat/slice/byte_slice/ct_eq/hex/b64url/utf8/client, ${ENGINE}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. Strict Immutability, Defensive Copies & JS Boundary Compatibility
    // -------------------------------------------------------------------------
    {
      // Mutating input JS array after from_array does NOT mutate Bytes
      const srcArr = [1, 2, 3, 4];
      const b1 = bytesRt.from_array(srcArr);
      srcArr[0] = 99;
      check(bytesRt.get(b1, 0) === 1, "§2 from_array must defensively copy input Array");

      // Mutating output JS array from to_array does NOT mutate Bytes
      const outArr = bytesRt.to_array(b1);
      outArr[0] = 88;
      check(bytesRt.get(b1, 0) === 1, "§2 to_array must defensively copy output Array");

      // Mutating lazy `.data` getter array does NOT mutate Bytes
      const lazyData = b1.data;
      lazyData[1] = 77;
      check(bytesRt.get(b1, 1) === 2, "§2 lazy .data getter must return defensive copy");

      // Defensive copy Uint8Array helpers
      const rawU8 = new Uint8Array([10, 20, 30, 40]);
      const bCopy = bytesRt.from_u8_copy(rawU8);
      rawU8[0] = 250;
      check(bytesRt.get(bCopy, 0) === 10, "§2 from_u8_copy must defensively copy input Uint8Array");
      const outU8 = bytesRt.to_u8_copy(bCopy);
      outU8[0] = 251;
      check(bytesRt.get(bCopy, 0) === 10, "§2 to_u8_copy must defensively copy output Uint8Array");

      // Zero-copy transfer vs defensive slice vs zero-copy byte_slice buffer identity
      const owned = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
      const transferred = bytesRt.from_transferred(owned);
      check(transferred instanceof Uint8Array && transferred.buffer === owned.buffer, "§2 from_transferred must be zero-copy on owned Uint8Array");
      const independentSlice = bytesRt.slice(transferred, 2, 6);
      check(independentSlice.buffer !== transferred.buffer, "§2 slice must allocate independent backing ArrayBuffer");
      const zeroCopyView = bytesRt.byte_slice(transferred, 2, 6);
      check(zeroCopyView.buffer === transferred.buffer && zeroCopyView.byteOffset === 2 && zeroCopyView.byteLength === 4, "§2 byte_slice must share backing ArrayBuffer zero-copy");

      // SharedArrayBuffer passed to from_transferred MUST be defensively copied
      if (typeof SharedArrayBuffer !== "undefined") {
        const sab = new SharedArrayBuffer(4);
        const sabView = new Uint8Array(sab);
        sabView.set([5, 6, 7, 8]);
        const safeBytes = bytesRt.from_transferred(sabView);
        sabView[0] = 200;
        check(bytesRt.get(safeBytes, 0) === 5 && safeBytes.buffer instanceof ArrayBuffer, "§2 SharedArrayBuffer must be defensively copied for immutability");
      }

      // Struct Bytes JS boundary ingress/egress checks
      check(mod.b_accept_struct({ data: [1, 2, 3] }).value === 3, "§2 facade struct ingress accepts valid { data: [...] }");
      check(!mod.b_accept_struct({ data: [256] }).ok, "§2 facade struct ingress rejects byte 256");
      check(!mod.b_accept_struct({ data: [-1] }).ok, "§2 facade struct ingress rejects byte -1");
      const retStruct = mod.b_return_struct([4, 5, 6]);
      check(retStruct.ok && JSON.stringify(retStruct.value.data) === "[4,5,6]", `§2 facade struct egress returns frozen { data }: ${JSON.stringify(retStruct)}`);

      // Legacy { data: number[] } interop inside _taut_bytes.mjs
      check(bytesRt.equal_constant_time(b1, { data: [1, 2, 3, 4] }) === true, "§2 equal_constant_time accepts legacy { data: number[] }");
      check(bytesRt.to_hex({ data: [0xde, 0xad] }) === "dead", "§2 to_hex accepts legacy { data: number[] }");

      console.log(`  [§2] Strict immutability, SharedArrayBuffer copy, zero-copy transfer/view & facade parity (${ENGINE}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. Seamless Std.Crypto, Std.Random & Std.Sql Interop (0 edits to _taut_services/_taut_sql!)
    // -------------------------------------------------------------------------
    {
      const shaEmpty = await mod.crypto_sha256_utf8("");
      check(
        shaEmpty.ok && shaEmpty.value === "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        `§3 SHA-256("") mismatch: ${JSON.stringify(shaEmpty)}`,
      );
      const shaAbc = await mod.crypto_sha256_utf8("abc");
      check(
        shaAbc.ok && shaAbc.value === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        `§3 SHA-256("abc") mismatch: ${JSON.stringify(shaAbc)}`,
      );
      const hmac2 = await mod.crypto_hmac_utf8("Jefe", "what do ya want for nothing?");
      check(
        hmac2.ok && hmac2.value === "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
        `§3 RFC 4231 HMAC-SHA256 mismatch: ${JSON.stringify(hmac2)}`,
      );

      const NOW_MS = 1710000000000;
      const NOW_SEC = 1710000000;
      svc.resetAllSimServices({ seed: 1, startMs: NOW_MS });
      const jwtRes = await mod.crypto_jwt_roundtrip(
        "taut-s1a-bytes-jwt-secret-key-256!",
        JSON.stringify({ sub: "u1", iss: "https://taut.test", aud: "s1a", nbf: NOW_SEC - 10, exp: NOW_SEC + 300 }),
      );
      check(jwtRes.ok && jwtRes.value.sub === "u1", `§3 JWT HS256 round-trip failed: ${JSON.stringify(jwtRes)}`);

      const randRes = mod.random_bytes_interop();
      check(
        randRes.ok && randRes.value[0] === 32 && randRes.value[1] === 64 && randRes.value[2] === true,
        `§3 Std.Random.bytes <-> Core.Bytes interop failed: ${JSON.stringify(randRes)}`,
      );

      // Verify 16 MiB TautBytes passes zero-copy into WebCrypto SHA-256 via _taut_services.mjs!
      const raw16 = new Uint8Array(16 * 1024 * 1024);
      for (let i = 0; i < raw16.length; i++) raw16[i] = (i * 31 + 17) & 0xff;
      const expectedSha16 = createHash("sha256").update(raw16).digest("hex");
      const b16 = bytesRt.from_transferred(raw16);
      const svcDigest = await svc.sim_crypto_sha256(b16);
      check(bytesRt.to_hex(svcDigest) === expectedSha16, "§3 16 MiB TautBytes SHA-256 via _taut_services.mjs must match node:crypto");

      // Verify _taut_sql.mjs SqlParam.Bytes accepts TautBytes zero-copy!
      const sqlRt = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_sql.mjs")).href);
      const opened = sqlRt.sql_open_memory();
      check(opened.err_code === 0 && opened.conn_id > 0, `§3 _taut_sql.mjs open_memory failed: ${JSON.stringify(opened)}`);
      const connId = opened.conn_id;
      const dbCap = sqlRt.sql_make_db_cap(connId);
      const mkTbl = dbCap.raw_execute(null, "CREATE TABLE blobs (id INTEGER PRIMARY KEY, body BLOB)", []);
      check(mkTbl.err_code === 0, `§3 _taut_sql.mjs CREATE TABLE failed: ${JSON.stringify(mkTbl)}`);
      const ins = dbCap.raw_execute(null, "INSERT INTO blobs (id, body) VALUES (?, ?)", [
        { tag: "Int", value: 1 },
        { tag: "Bytes", value: bytesRt.from_utf8("sql-blob-ok") },
      ]);
      check(ins.err_code === 0 && ins.changes === 1, `§3 _taut_sql.mjs BLOB insert failed: ${JSON.stringify(ins)}`);
      const qRes = sqlRt.sql_query_read_all(
        connId,
        "SELECT length(body) AS n FROM blobs WHERE body = ?",
        [],
        [{ tag: "Bytes", value: bytesRt.from_utf8("sql-blob-ok") }],
        { _decode: (row: { n: number }) => ({ ok: true, value: row }) },
      );
      sqlRt.sql_close_conn(connId);
      check(qRes.err_code === 0 && qRes.count === 1, `§3 _taut_sql.mjs BLOB read match failed: ${JSON.stringify(qRes)}`);

      console.log(`  [§3] Std.Crypto (incl. 16 MiB SHA-256), Std.Random & Std.Sql zero-copy interop (${ENGINE}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. 16 MiB Performance & Memory Cliff Benchmark (Target: core ops <= 5 ms)
    // -------------------------------------------------------------------------
    {
      const N = 16 * 1024 * 1024; // 16 MiB
      const HALF = N >>> 1;
      const seedA = new Uint8Array(N);
      for (let i = 0; i < N; i++) seedA[i] = (i * 131 + 7) & 0xff;
      const seedB = new Uint8Array(seedA);
      const seedDiffLast = new Uint8Array(seedA);
      seedDiffLast[N - 1] ^= 0x01;

      const bA = bytesRt.from_transferred(seedA);
      const bB = bytesRt.from_transferred(seedB);
      const bDiff = bytesRt.from_transferred(seedDiffLast);
      const half1 = bytesRt.byte_slice(bA, 0, HALF);
      const half2 = bytesRt.byte_slice(bA, HALF, N);

      // Warm up JIT cleanly before timing
      for (let w = 0; w < 3; w++) {
        const s = bytesRt.byte_slice(bA, 1024, N - 1024);
        const c = bytesRt.concat(half1, half2);
        const sl = bytesRt.slice(bA, 0, N);
        if (!bytesRt.equal_constant_time(c, sl) || bytesRt.len(s) !== N - 2048) {
          throw new Error("warmup sanity check failed");
        }
      }

      // Measure zero-GC-spike heap delta for a single 16 MiB zero-copy transfer + byte_slice + eq_ct
      const singleBuf = new Uint8Array(N);
      const heapBefore = process.memoryUsage().heapUsed;
      const singleTr = bytesRt.from_transferred(singleBuf);
      const singleView = bytesRt.byte_slice(singleTr, 128, N - 128);
      const singleEq = bytesRt.equal_constant_time(singleView, singleView);
      const heapAfterZeroCopy = process.memoryUsage().heapUsed;
      const heapDeltaMb = (heapAfterZeroCopy - heapBefore) / (1024 * 1024);
      check(singleEq === true && bytesRt.len(singleView) === N - 256, "§4 single zero-copy 16 MiB check");

      const tTransfer: number[] = [];
      const tByteSlice: number[] = [];
      const tSlice: number[] = [];
      const tConcat: number[] = [];
      const tEqSame: number[] = [];
      const tEqDiff: number[] = [];

      const RUNS = 5;
      for (let r = 0; r < RUNS; r++) {
        const fresh = new Uint8Array(N);
        let t0 = performance.now();
        const tr = bytesRt.from_transferred(fresh);
        let t1 = performance.now();
        tTransfer.push(t1 - t0);
        check(bytesRt.len(tr) === N, "§4 transferred len == 16 MiB");

        t0 = performance.now();
        const bs = bytesRt.byte_slice(bA, 64, N - 64);
        t1 = performance.now();
        tByteSlice.push(t1 - t0);
        check(bytesRt.len(bs) === N - 128, "§4 byte_slice len");

        t0 = performance.now();
        const sl = bytesRt.slice(bA, 0, N);
        t1 = performance.now();
        tSlice.push(t1 - t0);
        check(bytesRt.len(sl) === N, "§4 slice len");

        t0 = performance.now();
        const cat = bytesRt.concat(half1, half2);
        t1 = performance.now();
        tConcat.push(t1 - t0);
        check(bytesRt.len(cat) === N, "§4 concat len");

        t0 = performance.now();
        const eq1 = bytesRt.equal_constant_time(bA, bB);
        t1 = performance.now();
        tEqSame.push(t1 - t0);
        check(eq1 === true, "§4 16 MiB equal_constant_time equal");

        t0 = performance.now();
        const eq2 = bytesRt.equal_constant_time(bA, bDiff);
        t1 = performance.now();
        tEqDiff.push(t1 - t0);
        check(eq2 === false, "§4 16 MiB equal_constant_time last-byte diff");
      }

      const medTransfer = medianMs(tTransfer);
      const medByteSlice = medianMs(tByteSlice);
      const medSlice = medianMs(tSlice);
      const medConcat = medianMs(tConcat);
      const medEqSame = medianMs(tEqSame);
      const medEqDiff = medianMs(tEqDiff);

      // 16 MiB hex, base64url, and UTF-8 round-trip timings + exactness
      let th0 = performance.now();
      const hex16 = bytesRt.to_hex(bA);
      let th1 = performance.now();
      const hexDec = bytesRt.from_hex_raw(hex16);
      let th2 = performance.now();
      check(hexDec.err_code === 0 && bytesRt.equal_constant_time(hexDec.bytes, bA), "§4 16 MiB hex round-trip exact");

      let tb0 = performance.now();
      const b64_16 = bytesRt.to_base64url(bA);
      let tb1 = performance.now();
      const b64Dec = bytesRt.from_base64url_raw(b64_16);
      let tb2 = performance.now();
      check(b64Dec.err_code === 0 && bytesRt.equal_constant_time(b64Dec.bytes, bA), "§4 16 MiB base64url round-trip exact");

      const utf8Str16 = "taut-bytes-utf8!".repeat(1024 * 1024); // 16 MiB ASCII text
      let tu0 = performance.now();
      const u8FromStr = bytesRt.from_utf8(utf8Str16);
      let tu1 = performance.now();
      const u8ToStr = bytesRt.to_utf8_raw(u8FromStr);
      let tu2 = performance.now();
      check(u8ToStr.err_code === 0 && u8ToStr.value.length === N && u8ToStr.value.startsWith("taut-bytes-utf8!"), "§4 16 MiB UTF-8 round-trip exact");

      // Performance gates (eliminating the 50 ms / 134 MB Array(Int) cliff!)
      check(medTransfer <= 5.0, `§4 16 MiB from_transferred must be <= 5 ms (got ${medTransfer.toFixed(3)} ms)`);
      check(medByteSlice <= 5.0, `§4 16 MiB byte_slice must be <= 5 ms (got ${medByteSlice.toFixed(3)} ms)`);
      check(medSlice <= 5.0, `§4 16 MiB slice must be <= 5 ms (got ${medSlice.toFixed(3)} ms)`);
      check(medConcat <= 5.0, `§4 16 MiB concat must be <= 5 ms (got ${medConcat.toFixed(3)} ms)`);
      check(medEqSame <= 5.0, `§4 16 MiB equal_constant_time(same) must be <= 5 ms (got ${medEqSame.toFixed(3)} ms)`);
      check(medEqDiff <= 5.0, `§4 16 MiB equal_constant_time(diff) must be <= 5 ms (got ${medEqDiff.toFixed(3)} ms)`);
      check(heapDeltaMb < 8, `§4 16 MiB zero-copy round-trip must avoid 134 MB JS-heap spike (delta=${heapDeltaMb.toFixed(2)} MB)`);

      console.log(
        `  [§4] 16 MiB timings (${ENGINE}): ` +
          `transfer=${medTransfer.toFixed(3)}ms, byte_slice=${medByteSlice.toFixed(3)}ms, ` +
          `slice=${medSlice.toFixed(2)}ms, concat=${medConcat.toFixed(2)}ms, ` +
          `eq_ct=${medEqSame.toFixed(2)}ms/${medEqDiff.toFixed(2)}ms, ` +
          `hex=${(th1 - th0).toFixed(2)}ms/${(th2 - th1).toFixed(2)}ms, ` +
          `b64url=${(tb1 - tb0).toFixed(2)}ms/${(tb2 - tb1).toFixed(2)}ms, ` +
          `utf8=${(tu1 - tu0).toFixed(2)}ms/${(tu2 - tu1).toFixed(2)}ms, ` +
          `jsHeapDelta=${heapDeltaMb.toFixed(2)}MB`,
      );
    }

    // -------------------------------------------------------------------------
    // §5. Portable Pure-JS Fallback Codec Parity (Browsers/Workers without ES2025/Buffer)
    // -------------------------------------------------------------------------
    {
      const fbSrc = readFileSync(join(STD_DIR, "runtime/_taut_bytes.mjs"), "utf8")
        .replace(/const HAS_NATIVE_TO_HEX = .*/, "const HAS_NATIVE_TO_HEX = false;")
        .replace(/const HAS_NATIVE_FROM_HEX = .*/, "const HAS_NATIVE_FROM_HEX = false;")
        .replace(/const HAS_NATIVE_TO_B64 = .*/, "const HAS_NATIVE_TO_B64 = false;")
        .replace(/const HAS_NATIVE_FROM_B64 = .*/, "const HAS_NATIVE_FROM_B64 = false;")
        .replace(/const HAS_BUFFER = .*/, "const HAS_BUFFER = false;");
      const fbPath = join(baseTmp, "_taut_bytes_fallback.mjs");
      writeFileSync(fbPath, fbSrc, "utf8");
      const fb = await import(pathToFileURL(fbPath).href);

      for (const n of [0, 1, 2, 3, 4, 5, 6, 7, 15, 16, 17, 4095, 4096, 4097, 12288, 12289]) {
        const arr = Array.from({ length: n }, (_, i) => (i * 73 + 19) & 0xff);
        const b = fb.from_array(arr);
        const hx = fb.to_hex(b);
        const dh = fb.from_hex_raw(hx.toUpperCase());
        check(dh.err_code === 0 && fb.equal_constant_time(b, dh.bytes), `§5 fallback hex round-trip len=${n}`);
        const b64 = fb.to_base64url(b);
        const db = fb.from_base64url_raw(b64);
        check(db.err_code === 0 && fb.equal_constant_time(b, db.bytes), `§5 fallback b64url round-trip len=${n}`);
      }
      for (const badHex of ["a", "abc", "zz", "0x00", " 00", "00\n", "éé"]) {
        check(fb.from_hex_raw(badHex).err_code === 1, `§5 fallback hex rejects ${JSON.stringify(badHex)}`);
      }
      for (const badB64 of ["Zg==", "a", "Zm9+", "Zm9/", "Zh", "Zm9", "Zm 9v", "Zm\n9v", "Zm\u00a0v"]) {
        check(fb.from_base64url_raw(badB64).err_code === 2, `§5 fallback b64url rejects ${JSON.stringify(badB64)}`);
      }
      console.log(`  [§5] Portable pure-JS fallback hex & base64url codecs (${ENGINE}): OK`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\n=== RFC-0002 Stage 1a Core.Bytes Suite (${ENGINE}): ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
