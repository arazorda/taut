#!/usr/bin/env node
/**
 * Regenerates canonical `std/manifest.json` with deterministic UTF-8 sorted relative paths
 * and SHA-256 digests over every `.tt`, `.mjs`, `.d.ts`, and `.tmi` artifact under `std/`.
 *
 * Works under both Bun and Node:
 *   bun run std/build_manifest.ts [--pin] [--check] [--dir <path>]
 *   node std/build_manifest.ts [--pin] [--check] [--dir <path>]
 *
 * Options:
 *   --dir <path>   Sidecar directory (defaults to this script's directory)
 *   --pin          Also updates `PINNED_STD_SHA256` in `compiler/pkg/taut_core/src/std_sidecar.blood`
 *   --check        Exits non-zero if `manifest.json` or `PINNED_STD_SHA256` is out of date
 */

import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const SIDECAR_BLOOD = resolve(REPO_ROOT, "compiler/pkg/taut_core/src/std_sidecar.blood");
const ALLOWED_ROOTS = ["Core", "Std", "runtime", "tmi"] as const;
const ALLOWED_EXTS = [".tt", ".mjs", ".d.ts", ".tmi"] as const;

interface ManifestFileEntry {
  path: string;
  sha256: string;
  bytes: number;
}

interface StdManifest {
  format_version: number;
  taut_spec_version: string;
  files: ManifestFileEntry[];
}

function sha256Hex(buf: Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

function utf8LexCompare(a: string, b: string): number {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return Buffer.compare(ab, bb);
}

function walkSubdir(baseDir: string, relPrefix: string, out: ManifestFileEntry[]): void {
  const fullDir = join(baseDir, relPrefix);
  if (!existsSync(fullDir)) return;
  const st = lstatSync(fullDir);
  if (st.isSymbolicLink()) {
    throw new Error(`Refusing symlink directory in sidecar: ${relPrefix}`);
  }
  if (!st.isDirectory()) return;

  const entries = readdirSync(fullDir);
  entries.sort(utf8LexCompare);
  for (const name of entries) {
    if (name === "." || name === ".." || name === ".keep" || name === ".DS_Store") continue;
    const rel = `${relPrefix}/${name}`;
    const abs = join(baseDir, rel);
    const est = lstatSync(abs);
    if (est.isSymbolicLink()) {
      throw new Error(`Refusing symlink in sidecar: ${rel}`);
    }
    if (est.isDirectory()) {
      walkSubdir(baseDir, rel, out);
    } else if (est.isFile()) {
      if (!ALLOWED_EXTS.some((ext) => name.endsWith(ext))) {
        throw new Error(`Unexpected non-artifact file in sidecar: ${rel}`);
      }
      const bytes = readFileSync(abs);
      out.push({
        path: rel,
        sha256: sha256Hex(bytes),
        bytes: bytes.byteLength,
      });
    }
  }
}

function buildManifestJson(stdDir: string): { json: string; sha256: string; manifest: StdManifest } {
  const files: ManifestFileEntry[] = [];
  for (const root of ALLOWED_ROOTS) {
    walkSubdir(stdDir, root, files);
  }
  files.sort((a, b) => utf8LexCompare(a.path, b.path));
  const manifest: StdManifest = {
    format_version: 1,
    taut_spec_version: "3.4",
    files,
  };
  const json = `${JSON.stringify(manifest, null, 2)}\n`;
  const sha256 = sha256Hex(Buffer.from(json, "utf8"));
  return { json, sha256, manifest };
}

function main(): void {
  const args = process.argv.slice(2);
  let stdDir = __dirname;
  let pin = false;
  let checkOnly = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--dir" && i + 1 < args.length) {
      stdDir = resolve(args[++i]);
    } else if (a === "--pin") {
      pin = true;
    } else if (a === "--check") {
      checkOnly = true;
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }

  const { json, sha256, manifest } = buildManifestJson(stdDir);
  const manifestPath = join(stdDir, "manifest.json");

  if (checkOnly) {
    if (!existsSync(manifestPath)) {
      console.error(`FAIL: missing ${manifestPath}`);
      process.exit(1);
    }
    const existing = readFileSync(manifestPath, "utf8");
    if (existing !== json) {
      console.error(`FAIL: ${manifestPath} is out of date (run std/build_manifest.ts --pin)`);
      process.exit(1);
    }
    if (existsSync(SIDECAR_BLOOD)) {
      const bloodSrc = readFileSync(SIDECAR_BLOOD, "utf8");
      const m = bloodSrc.match(/pub const PINNED_STD_SHA256: str = "([0-9a-f]{64})"/);
      if (!m || m[1] !== sha256) {
        console.error(
          `FAIL: PINNED_STD_SHA256 in std_sidecar.blood (${m?.[1] ?? "missing"}) != manifest sha256 (${sha256})`,
        );
        process.exit(1);
      }
    }
    console.log(JSON.stringify({ status: "OK", files: manifest.files.length, manifest_sha256: sha256 }));
    return;
  }

  writeFileSync(manifestPath, json, "utf8");

  if (pin) {
    if (!existsSync(SIDECAR_BLOOD)) {
      throw new Error(`Cannot --pin: ${SIDECAR_BLOOD} does not exist`);
    }
    const bloodSrc = readFileSync(SIDECAR_BLOOD, "utf8");
    const updated = bloodSrc.replace(
      /pub const PINNED_STD_SHA256: str = "[0-9a-f]{0,64}"/,
      `pub const PINNED_STD_SHA256: str = "${sha256}"`,
    );
    if (!updated.includes(`pub const PINNED_STD_SHA256: str = "${sha256}"`)) {
      throw new Error(`Failed to update PINNED_STD_SHA256 in ${SIDECAR_BLOOD}`);
    }
    writeFileSync(SIDECAR_BLOOD, updated, "utf8");
  }

  console.log(
    JSON.stringify({
      status: "WRITTEN",
      manifest: manifestPath,
      files: manifest.files.length,
      manifest_sha256: sha256,
      pinned: pin,
    }),
  );
}

main();
