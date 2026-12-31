import { spawnSync } from "node:child_process";
import { existsSync, rmSync, statSync } from "node:fs";

export const MAX_OPT3_BYTES = 12 * 1024 * 1024;
export const MAX_OPTZ_BYTES = 8 * 1024 * 1024;

export function checkLibcOnly(bin: string): { libcOnly: boolean; libs: string[] } {
  const mac = process.platform === "darwin";
  const r = spawnSync(mac ? "otool" : "ldd", mac ? ["-L", bin] : [bin], { encoding: "utf8", timeout: 15_000 });
  if (r.status !== 0) return { libcOnly: false, libs: [] };
  const libs = r.stdout.split("\n").slice(mac ? 1 : 0).map(l => l.trim().split(/\s+/)[0]!).filter(Boolean);
  const allowed = mac
    ? /^\/usr\/lib\/libSystem\.B\.dylib$/
    : /^(?:lib(?:c|m|pthread|dl|rt)\.so(?:\.\d+)*|linux-vdso\.so\.\d+|(?:.*\/)?ld-linux[\w.-]*\.so\.\d+)$/;
  return { libcOnly: libs.length > 0 && libs.every(lib => allowed.test(lib)), libs };
}

/** The older gates run suites with the optimized binary and also measure the compact build. */
export function buildRelease(blood: string, cwd: string, bin: string, opt: "3" | "z") {
  const maxBinBytes = opt === "3" ? MAX_OPT3_BYTES : MAX_OPTZ_BYTES;
  const args = ["build", "--release", "--opt", opt, "--lto", "thin", "taut_driver.main", "-o", bin];
  const timed = process.platform === "darwin";
  rmSync(bin, { force: true });
  const start = performance.now();
  const r = spawnSync(timed ? "/usr/bin/time" : blood, timed ? ["-l", blood, ...args] : args,
    { cwd, encoding: "utf8", timeout: 300_000 });
  const elapsedMs = performance.now() - start;
  const rss = r.stderr?.match(/(\d+)\s+maximum resident set size/);
  const peakRssBytes = rss ? Number(rss[1]) : null;
  const binBytes = r.status === 0 && existsSync(bin) ? statSync(bin).size : 0;
  const buildOk = binBytes > 0;
  const sizeOk = buildOk && binBytes <= maxBinBytes;
  const { libcOnly, libs } = buildOk ? checkLibcOnly(bin) : { libcOnly: false, libs: [] };
  const info = {
    buildOk, buildElapsedMs: Number(elapsedMs.toFixed(1)), binBytes, maxBinBytes, sizeOk,
    binMiB: Number((binBytes / 1048576).toFixed(2)), peakRssBytes,
    peakRssMiB: peakRssBytes ? Number((peakRssBytes / 1048576).toFixed(1)) : null,
    libcOnly, libs,
  };
  const detail = buildOk
    ? `${binBytes} B (${info.binMiB} MiB), headroom=${maxBinBytes - binBytes} B, libcOnly=${libcOnly}`
    : `exit=${r.status}: ${String(r.error ?? (r.stderr || r.stdout)).slice(0, 240)}`;
  const step = { name: `release --opt ${opt} (<= ${maxBinBytes / 1048576} MiB libc-only)`, ok: sizeOk && libcOnly, elapsedMs, detail };
  return { info, step };
}
