#!/usr/bin/env node
/**
 * Regenerates canonical `std/manifest.json` with deterministic UTF-8 sorted relative paths,
 * SHA-256 digests over every `.tt`, `.mjs`, `.d.ts`, and `.tmi` artifact under `std/`,
 * and validated `runtime_units` metadata for the Stage 1a Single Runtime Linker (`_taut_rt.<hash>.mjs`).
 *
 * Works under both Bun and Node:
 *   bun run std/build_manifest.ts [--pin] [--check] [--dir <path>]
 *   node std/build_manifest.ts [--pin] [--check] [--dir <path>]
 *
 * Options:
 *   --dir <path>   Sidecar directory (defaults to this script's directory)
 *   --pin          Also updates `PINNED_STD_SHA256` in `compiler/pkg/taut_core/src/std_sidecar.blood`
 *                  and, in this repository's `taut.contracts.lock` files, every copy of the previous pin
 *   --check        Exits non-zero if `manifest.json` or `PINNED_STD_SHA256` is out of date
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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

interface RuntimeUnitEntry {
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
  files: ManifestFileEntry[];
  runtime_units: RuntimeUnitEntry[];
}

function sha256Hex(buf: Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

function utf8LexCompare(a: string, b: string): number {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return Buffer.compare(ab, bb);
}

function runtimeIdForFileName(name: string): string {
  if (name === "_taut_runtime.mjs") return "core";
  if (name.startsWith("_taut_") && name.endsWith(".mjs")) {
    return name.slice("_taut_".length, -".mjs".length);
  }
  return name.replace(/\.mjs$/, "").replace(/[^A-Za-z0-9_]/g, "_");
}

function runtimeSpecifierForFileName(name: string): string {
  return name === "_taut_runtime.mjs" ? "_runtime.mjs" : name;
}

function extractRelativeRuntimeDeps(src: string): string[] {
  const deps = new Set<string>();
  const re = /^\s*import\s+[\s\S]*?from\s+["']\.\/(_taut_[A-Za-z0-9_]+\.mjs)["']/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    deps.add(runtimeIdForFileName(m[1]));
  }
  return Array.from(deps).sort(utf8LexCompare);
}

function validateRuntimeGraph(units: RuntimeUnitEntry[]): void {
  const byId = new Map<string, RuntimeUnitEntry>();
  for (const u of units) {
    if (!/^[a-z][a-z0-9_]*$/.test(u.id)) {
      throw new Error(`Invalid runtime unit id '${u.id}' for ${u.path}`);
    }
    if (byId.has(u.id)) {
      throw new Error(`Duplicate runtime unit id '${u.id}'`);
    }
    byId.set(u.id, u);
  }
  // Verify all deps exist, no prod unit depends on a sim unit, and graph is acyclic.
  const state = new Map<string, number>(); // 0=unvisited, 1=visiting, 2=done
  const dfs = (id: string, stack: string[]): void => {
    const st = state.get(id) ?? 0;
    if (st === 2) return;
    if (st === 1) {
      throw new Error(`Circular runtime unit dependency: ${[...stack, id].join(" -> ")}`);
    }
    state.set(id, 1);
    const u = byId.get(id)!;
    for (const depId of u.deps) {
      const dep = byId.get(depId);
      if (!dep) {
        throw new Error(`Runtime unit '${u.id}' depends on missing unit '${depId}'`);
      }
      if (!u.is_sim && dep.is_sim) {
        throw new Error(`Production runtime unit '${u.id}' must not depend on sim unit '${depId}'`);
      }
      dfs(depId, [...stack, id]);
    }
    state.set(id, 2);
  };
  for (const u of units) {
    dfs(u.id, []);
  }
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

async function buildRuntimeUnits(stdDir: string, files: ManifestFileEntry[]): Promise<RuntimeUnitEntry[]> {
  const units: RuntimeUnitEntry[] = [];
  for (const f of files) {
    if (!f.path.startsWith("runtime/") || !f.path.endsWith(".mjs")) continue;
    const fileName = f.path.slice("runtime/".length);
    if (fileName.includes("/")) continue;
    const abs = join(stdDir, f.path);
    const src = readFileSync(abs, "utf8");
    const id = runtimeIdForFileName(fileName);
    const specifier = runtimeSpecifierForFileName(fileName);
    const isSim = fileName === "_taut_sim.mjs" || fileName === "_taut_sim_e2e.mjs";
    const deps = extractRelativeRuntimeDeps(src);
    const mod = (await import(`${pathToFileURL(abs).href}?t=${f.sha256.slice(0, 12)}`)) as Record<string, unknown>;
    const exportsList = Object.keys(mod)
      .filter((k) => k !== "default")
      .sort(utf8LexCompare);
    units.push({
      id,
      path: f.path,
      specifier,
      is_sim: isSim,
      deps,
      exports: exportsList,
    });
  }
  units.sort((a, b) => utf8LexCompare(a.id, b.id));
  validateRuntimeGraph(units);
  return units;
}

async function buildManifestJson(stdDir: string): Promise<{ json: string; sha256: string; manifest: StdManifest }> {
  const files: ManifestFileEntry[] = [];
  for (const root of ALLOWED_ROOTS) {
    walkSubdir(stdDir, root, files);
  }
  files.sort((a, b) => utf8LexCompare(a.path, b.path));
  const runtime_units = await buildRuntimeUnits(stdDir, files);
  const manifest: StdManifest = {
    format_version: 1,
    taut_spec_version: "3.4",
    files,
    runtime_units,
  };
  const json = `${JSON.stringify(manifest, null, 2)}\n`;
  const sha256 = sha256Hex(Buffer.from(json, "utf8"));
  return { json, sha256, manifest };
}

async function main(): Promise<void> {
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

  const { json, sha256, manifest } = await buildManifestJson(stdDir);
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
    console.log(
      JSON.stringify({
        status: "OK",
        files: manifest.files.length,
        runtime_units: manifest.runtime_units.length,
        manifest_sha256: sha256,
      }),
    );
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
    const previous = /PINNED_STD_SHA256: str = "([0-9a-f]{64})"/.exec(bloodSrc)?.[1];
    if (previous && previous !== sha256) {
      const locks = execFileSync("git", ["ls-files", "-z", "*taut.contracts.lock"], { cwd: REPO_ROOT, encoding: "utf8" });
      for (const path of locks.split("\0").filter(Boolean).map((name) => join(REPO_ROOT, name))) {
        const text = readFileSync(path, "utf8");
        if (text.includes(previous)) writeFileSync(path, text.replaceAll(previous, sha256), "utf8");
      }
    }
  }

  console.log(
    JSON.stringify({
      status: "WRITTEN",
      manifest: manifestPath,
      files: manifest.files.length,
      runtime_units: manifest.runtime_units.length,
      manifest_sha256: sha256,
      pinned: pin,
    }),
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
