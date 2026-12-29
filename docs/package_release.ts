#!/usr/bin/env node
/**
 * Taut SDK Release Packager (`docs/package_release.ts`).
 *
 * Packages a self-contained offline Taut SDK prefix:
 *   <out-prefix>/
 *     bin/tautc
 *     std/                      (verified against std/manifest.json)
 *     share/taut/catalog/       (verified against share/taut/catalog/manifest.json)
 *     share/taut/skill/         (SKILL.md, std.sig, pkg.sig, runtime.sig)
 *     share/taut/packages/      (all 21 official packages & JS tools, excluding caches/scratch)
 *
 * Usage (Node >= 24 or Bun >= 1.4):
 *   bun docs/package_release.ts --bin <path-to-tautc> --out <out-prefix> [--force]
 *   node docs/package_release.ts --bin <path-to-tautc> --out <out-prefix> [--force]
 */

import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");

const EXCLUDED_DIRS = new Set<string>([
  ".blood",
  ".git",
  ".taut-cache",
  ".taut",
  "node_modules",
  "dist",
  "tmp",
  "scratch",
  "__pycache__",
]);

const EXCLUDED_FILES = new Set<string>([".DS_Store", ".keep"]);

function utf8LexCompare(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function sha256Hex(buf: Uint8Array | string): string {
  return createHash("sha256").update(buf).digest("hex");
}

function copyTreeFiltered(srcDir: string, dstDir: string): number {
  mkdirSync(dstDir, { recursive: true });
  let count = 0;
  const entries = readdirSync(srcDir).sort(utf8LexCompare);
  for (const name of entries) {
    if (EXCLUDED_FILES.has(name)) continue;
    const srcPath = join(srcDir, name);
    const st = lstatSync(srcPath);
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing to package symlink: ${srcPath}`);
    }
    const dstPath = join(dstDir, name);
    if (st.isDirectory()) {
      if (EXCLUDED_DIRS.has(name)) continue;
      count += copyTreeFiltered(srcPath, dstPath);
    } else if (st.isFile()) {
      if (name.endsWith(".tmp") || name.endsWith(".bak") || name.endsWith(".swp")) continue;
      copyFileSync(srcPath, dstPath);
      count++;
    }
  }
  return count;
}

interface ManifestFile {
  path: string;
  bytes: number;
  sha256: string;
}

function verifyStdIntegrity(stdDir: string): { sha256: string; files: number } {
  const manifestPath = join(stdDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`Integrity check failed: missing ${manifestPath}`);
  }
  const raw = readFileSync(manifestPath);
  const manifest = JSON.parse(raw.toString("utf8")) as {
    format_version: number;
    files: ManifestFile[];
  };
  if (manifest.format_version !== 1 || !Array.isArray(manifest.files)) {
    throw new Error(`Invalid std/manifest.json format in ${stdDir}`);
  }
  for (const f of manifest.files) {
    const abs = join(stdDir, f.path);
    if (!existsSync(abs)) {
      throw new Error(`Missing std file in packaged prefix: ${f.path}`);
    }
    const buf = readFileSync(abs);
    if (buf.byteLength !== f.bytes) {
      throw new Error(`Size mismatch for std/${f.path}: ${buf.byteLength} != ${f.bytes}`);
    }
    const h = sha256Hex(buf);
    if (h !== f.sha256) {
      throw new Error(`SHA-256 mismatch for std/${f.path}`);
    }
  }
  return { sha256: sha256Hex(raw), files: manifest.files.length };
}

function verifyCatalogIntegrity(
  catalogDir: string,
  expectedStdSha256: string,
): { catalog_sha256: string; files: number } {
  const manifestPath = join(catalogDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`Integrity check failed: missing ${manifestPath}`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    format_version: number;
    std_sha256: string;
    catalog_sha256: string;
    files: ManifestFile[];
  };
  if (manifest.format_version !== 1 || !Array.isArray(manifest.files)) {
    throw new Error(`Invalid catalog/manifest.json format in ${catalogDir}`);
  }
  if (manifest.std_sha256 !== expectedStdSha256) {
    throw new Error(
      `Catalog std_sha256 (${manifest.std_sha256}) != packaged std/manifest.json (${expectedStdSha256})`,
    );
  }
  const sortedFiles = [...manifest.files].sort((a, b) => utf8LexCompare(a.path, b.path));
  for (const f of sortedFiles) {
    const abs = join(catalogDir, f.path);
    if (!existsSync(abs)) {
      throw new Error(`Missing catalog file in packaged prefix: ${f.path}`);
    }
    const buf = readFileSync(abs);
    if (buf.byteLength !== f.bytes) {
      throw new Error(`Size mismatch for catalog/${f.path}: ${buf.byteLength} != ${f.bytes}`);
    }
    const h = sha256Hex(buf);
    if (h !== f.sha256) {
      throw new Error(`SHA-256 mismatch for catalog/${f.path}`);
    }
  }
  const preimage =
    "taut-catalog-v1\n" + sortedFiles.map((f) => `${f.path}\t${f.bytes}\t${f.sha256}\n`).join("");
  const computed = sha256Hex(Buffer.from(preimage, "utf8"));
  if (computed !== manifest.catalog_sha256) {
    throw new Error(
      `Catalog canonical digest mismatch: computed ${computed} != manifest ${manifest.catalog_sha256}`,
    );
  }
  return { catalog_sha256: computed, files: sortedFiles.length };
}

function parseArgs(argv: string[]): { binPath: string; outPrefix: string; force: boolean } {
  let binPath = "";
  let outPrefix = "";
  let force = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--bin" && i + 1 < argv.length) {
      binPath = resolve(argv[++i]);
    } else if (a === "--out" && i + 1 < argv.length) {
      outPrefix = resolve(argv[++i]);
    } else if (a === "--force") {
      force = true;
    } else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node docs/package_release.ts --bin <path-to-tautc> --out <out-prefix> [--force]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  if (!binPath) throw new Error("Missing required --bin <path-to-tautc>");
  if (!outPrefix) throw new Error("Missing required --out <out-prefix>");
  return { binPath, outPrefix, force };
}

function main(): void {
  const { binPath, outPrefix, force } = parseArgs(process.argv.slice(2));

  if (!existsSync(binPath) || !statSync(binPath).isFile()) {
    throw new Error(`tautc binary not found: ${binPath}`);
  }
  const srcStd = join(REPO_ROOT, "std");
  const srcCatalog = join(REPO_ROOT, "share/taut/catalog");
  const srcSkill = join(REPO_ROOT, "share/taut/skill");
  const srcPackages = join(REPO_ROOT, "packages");

  for (const [label, p] of [
    ["std/", srcStd],
    ["share/taut/catalog/", srcCatalog],
    ["share/taut/skill/", srcSkill],
    ["packages/", srcPackages],
  ]) {
    if (!existsSync(p)) {
      throw new Error(`Missing required source directory ${label}: ${p}`);
    }
  }

  if (existsSync(outPrefix)) {
    if (!force) {
      throw new Error(`Output prefix already exists: ${outPrefix} (pass --force to replace)`);
    }
    rmSync(outPrefix, { recursive: true, force: true });
  }

  // 1. Copy bin/tautc
  const dstBinDir = join(outPrefix, "bin");
  const dstBin = join(dstBinDir, "tautc");
  mkdirSync(dstBinDir, { recursive: true });
  copyFileSync(binPath, dstBin);
  chmodSync(dstBin, 0o755);

  // 2. Copy std/ (only manifest.json + Core/ + Std/ + runtime/ + tmi/)
  const dstStd = join(outPrefix, "std");
  mkdirSync(dstStd, { recursive: true });
  copyFileSync(join(srcStd, "manifest.json"), join(dstStd, "manifest.json"));
  let stdCopied = 1;
  for (const sub of ["Core", "Std", "runtime", "tmi"]) {
    const subSrc = join(srcStd, sub);
    if (existsSync(subSrc)) {
      stdCopied += copyTreeFiltered(subSrc, join(dstStd, sub));
    }
  }

  // 3. Copy share/taut/{catalog, skill, packages}
  const dstCatalog = join(outPrefix, "share/taut/catalog");
  const dstSkill = join(outPrefix, "share/taut/skill");
  const dstPackages = join(outPrefix, "share/taut/packages");

  const catalogCopied = copyTreeFiltered(srcCatalog, dstCatalog);
  const skillCopied = copyTreeFiltered(srcSkill, dstSkill);

  mkdirSync(dstPackages, { recursive: true });
  const pkgNames = readdirSync(srcPackages, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => e.name)
    .sort(utf8LexCompare);
  if (pkgNames.length !== 21) {
    throw new Error(`Expected 21 official packages in packages/, found ${pkgNames.length}`);
  }
  let pkgFilesCopied = 0;
  for (const pkg of pkgNames) {
    pkgFilesCopied += copyTreeFiltered(join(srcPackages, pkg), join(dstPackages, pkg));
  }

  // 4. Integrity verification on the packaged output prefix
  const stdCheck = verifyStdIntegrity(dstStd);
  const catalogCheck = verifyCatalogIntegrity(dstCatalog, stdCheck.sha256);

  for (const reqSkill of ["SKILL.md", "std.sig", "pkg.sig", "runtime.sig"]) {
    if (!existsSync(join(dstSkill, reqSkill))) {
      throw new Error(`Missing packaged skill file: share/taut/skill/${reqSkill}`);
    }
  }
  const binStat = statSync(dstBin);
  if ((binStat.mode & 0o111) === 0) {
    throw new Error(`Packaged bin/tautc is not executable: ${dstBin}`);
  }

  console.log(
    JSON.stringify(
      {
        status: "PACKAGED",
        prefix: outPrefix,
        bin_bytes: binStat.size,
        std_sha256: stdCheck.sha256,
        std_files_verified: stdCheck.files,
        std_files_copied: stdCopied,
        catalog_sha256: catalogCheck.catalog_sha256,
        catalog_files_verified: catalogCheck.files,
        catalog_files_copied: catalogCopied,
        skill_files_copied: skillCopied,
        packages_count: pkgNames.length,
        package_files_copied: pkgFilesCopied,
      },
      null,
      2,
    ),
  );
}

main();
