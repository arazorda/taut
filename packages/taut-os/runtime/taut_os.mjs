// Taut Tier-2 First-Party Package — `taut-os` Host Runtime (`runtime/taut_os.mjs`).
// Zero npm deps; RootDir-jailed FS (`O_NOFOLLOW` + component realpath checks) & safe `shell: false` subprocesses.

import { spawn } from "node:child_process";
import {
  closeSync, constants as fsConstants, fstatSync, lstatSync, mkdirSync, openSync,
  readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, unlinkSync, writeSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";

const O_NOFOLLOW = fsConstants?.O_NOFOLLOW ?? 0;
const TEXT_DECODER_LOSSY = new TextDecoder("utf-8", { fatal: false });

const DEFAULT_SAFE_ENV_KEYS = [
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE",
  "TERM", "TMPDIR", "TMP", "TEMP", "TZ", "SYSTEMROOT", "COMSPEC", "WINDIR", "PATHEXT",
];

function buildSafeChildEnv(explicitEnv) {
  const out = Object.create(null);
  if (explicitEnv && typeof explicitEnv === "object") {
    for (const [k, v] of Object.entries(explicitEnv)) {
      if (typeof k === "string" && k.length > 0 && !k.includes("\0") && v != null) {
        const sv = String(v);
        if (!sv.includes("\0")) out[k] = sv;
      }
    }
    return out;
  }
  const src = typeof process !== "undefined" && process.env ? process.env : {};
  for (const key of DEFAULT_SAFE_ENV_KEYS) if (typeof src[key] === "string") out[key] = src[key];
  return out;
}

class TautOsBytes extends Uint8Array {
  get data() {
    const out = new Array(this.length);
    for (let i = 0; i < this.length; i++) out[i] = this[i];
    return out;
  }
}

const EMPTY_BYTES = new TautOsBytes(0);
try { Object.freeze(EMPTY_BYTES); } catch {}

export const FS_OK = 0;
export const FS_ERR_PATH_ESCAPE = 1;
export const FS_ERR_NOT_FOUND = 2;
export const FS_ERR_PERMISSION_DENIED = 3;
export const FS_ERR_NOT_A_DIRECTORY = 4;
export const FS_ERR_IS_A_DIRECTORY = 5;
export const FS_ERR_INVALID_ROOT = 6;
export const FS_ERR_IO = 7;

export const PROC_OK = 0;
export const PROC_ERR_SPAWN_FAILED = 1;
export const PROC_ERR_TIMED_OUT = 2;
export const PROC_ERR_ABORTED = 3;
export const PROC_ERR_INVALID_OPTION = 4;

let _nextRootId = 1;
const _roots = new Map();
let _activeChildren = 0;

export const getActiveProcessCount = () => _activeChildren;

// ---------------------------------------------------------------------------
// 1. Lexical + Realpath Containment Validator (`RootDir` Jailing)
// ---------------------------------------------------------------------------

export function validateLexicalRelPath(relPath) {
  if (typeof relPath !== "string" || relPath.length === 0) return { ok: false, reason: "empty relative path" };
  if (relPath.includes("\0")) return { ok: false, reason: "NUL byte forbidden in path" };
  if (relPath.includes("\\")) return { ok: false, reason: "backslash forbidden in path" };
  if (relPath.startsWith("/")) return { ok: false, reason: "absolute path forbidden inside RootDir" };
  if (/^[A-Za-z]:/.test(relPath)) return { ok: false, reason: "Windows drive letter forbidden inside RootDir" };
  const cleanSegs = [];
  for (const seg of relPath.split("/")) {
    if (seg === "..") return { ok: false, reason: "parent traversal '..' forbidden inside RootDir" };
    if (seg.length > 0 && seg !== ".") cleanSegs.push(seg);
  }
  return { ok: true, segments: cleanSegs, normalized: cleanSegs.length === 0 ? "." : cleanSegs.join("/") };
}

const isWithinRoot = (rootReal, candidateAbs) => {
  const prefix = rootReal.endsWith(sep) ? rootReal : rootReal + sep;
  return candidateAbs === rootReal || candidateAbs.startsWith(prefix);
};

const escapeErr = (msg) => ({ ok: false, err_code: FS_ERR_PATH_ESCAPE, message: `PathEscape: ${msg}` });

function mapNodeFsError(e) {
  const code = e && typeof e === "object" ? e.code : "";
  const msg = String(e?.message ?? e);
  if (code === "ELOOP") return escapeErr(msg);
  if (code === "ENOENT") return { ok: false, err_code: FS_ERR_NOT_FOUND, message: msg };
  if (code === "EACCES" || code === "EPERM") return { ok: false, err_code: FS_ERR_PERMISSION_DENIED, message: msg };
  if (code === "ENOTDIR") return { ok: false, err_code: FS_ERR_NOT_A_DIRECTORY, message: msg };
  if (code === "EISDIR") return { ok: false, err_code: FS_ERR_IS_A_DIRECTORY, message: msg };
  return { ok: false, err_code: FS_ERR_IO, message: msg };
}

function walkJailedSegments(rootReal, segments, relPath, allowMissing) {
  let canonicalRoot;
  try { canonicalRoot = realpathSync(rootReal); }
  catch (e) { return { ok: false, err_code: FS_ERR_INVALID_ROOT, message: `InvalidRoot: ${String(e?.message ?? e)}` }; }

  let currentReal = canonicalRoot;
  let missingIdx = -1;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const nextCandidate = join(currentReal, seg);
    if (!isWithinRoot(canonicalRoot, nextCandidate)) return escapeErr(`segment '${seg}' leaves RootDir`);

    let lst;
    try { lst = lstatSync(nextCandidate); }
    catch (e) {
      if (allowMissing && e?.code === "ENOENT") { missingIdx = i; break; }
      return mapNodeFsError(e);
    }

    let resolved;
    try {
      resolved = realpathSync(nextCandidate);
    } catch (e) {
      if (lst.isSymbolicLink()) {
        try {
          const linkTarget = readlinkSync(nextCandidate);
          const targetAbs = isAbsolute(linkTarget) ? resolve(linkTarget) : resolve(dirname(nextCandidate), linkTarget);
          if (!isWithinRoot(canonicalRoot, targetAbs)) return escapeErr(`symlink '${relPath}' targets outside RootDir`);
          return escapeErr(`dangling symlink '${relPath}' rejected`);
        } catch {
          return escapeErr(`unresolvable symlink '${relPath}'`);
        }
      }
      return mapNodeFsError(e);
    }
    if (!isWithinRoot(canonicalRoot, resolved)) {
      return escapeErr(lst.isSymbolicLink() ? `symlink '${relPath}' escapes RootDir` : `'${relPath}' resolves outside RootDir`);
    }
    currentReal = resolved;
  }
  return { ok: true, canonicalRoot, currentReal, missingIdx };
}

export function resolveJailedPath(rootReal, relPath) {
  const lex = validateLexicalRelPath(relPath);
  if (!lex.ok) return escapeErr(lex.reason);
  const walked = walkJailedSegments(rootReal, lex.segments, relPath, true);
  if (!walked.ok) return walked;
  let finalPath = walked.currentReal;
  if (walked.missingIdx >= 0) {
    for (let i = walked.missingIdx; i < lex.segments.length; i++) finalPath = join(finalPath, lex.segments[i]);
  }
  const normalizedAbs = resolve(finalPath);
  if (!isWithinRoot(walked.canonicalRoot, normalizedAbs)) return escapeErr(`'${relPath}' resolves outside RootDir`);
  return { ok: true, rootReal: walked.canonicalRoot, absPath: normalizedAbs, exists: walked.missingIdx === -1, normalizedRel: lex.normalized };
}

function resolveJailedParentForLeaf(rootReal, relPath) {
  const lex = validateLexicalRelPath(relPath);
  if (!lex.ok) return escapeErr(lex.reason);
  if (lex.segments.length === 0) return escapeErr("cannot remove RootDir root itself");
  const walked = walkJailedSegments(rootReal, lex.segments.slice(0, -1), relPath, false);
  if (!walked.ok) return walked;
  const leafPath = join(walked.currentReal, lex.segments[lex.segments.length - 1]);
  if (!isWithinRoot(walked.canonicalRoot, leafPath) || leafPath === walked.canonicalRoot) {
    return escapeErr(`'${relPath}' leaves RootDir`);
  }
  return { ok: true, rootReal: walked.canonicalRoot, leafPath };
}

function readFileNoFollow(absPath, encoding) {
  const fd = openSync(absPath, fsConstants.O_RDONLY | O_NOFOLLOW);
  try {
    if (fstatSync(fd).isDirectory()) {
      const err = new Error(`EISDIR: illegal operation on a directory, read '${absPath}'`);
      err.code = "EISDIR";
      throw err;
    }
    return encoding ? readFileSync(fd, encoding) : readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function writeFileNoFollow(absPath, data) {
  const fd = openSync(absPath, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | O_NOFOLLOW, 0o666);
  try {
    const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    for (let offset = 0; offset < buf.byteLength;) {
      const written = writeSync(fd, buf, offset, buf.byteLength - offset);
      if (written <= 0) break;
      offset += written;
    }
  } finally {
    closeSync(fd);
  }
}

const getRootEntry = (rootId) => (Number.isSafeInteger(rootId) ? _roots.get(rootId) ?? null : null);

function toUint8Array(bytesObj) {
  if (bytesObj instanceof Uint8Array) return bytesObj;
  if (Array.isArray(bytesObj?.data)) return Uint8Array.from(bytesObj.data, (x) => x & 0xff);
  return new Uint8Array(0);
}

function fromUint8Array(u8) {
  if (!(u8 instanceof Uint8Array) || u8.byteLength === 0) return EMPTY_BYTES;
  const out = new TautOsBytes(u8.byteLength);
  out.set(u8);
  return out;
}

// ---------------------------------------------------------------------------
// 2. Live Fs Operations
// ---------------------------------------------------------------------------

export function live_fs_open_root(rootPath) {
  if (typeof rootPath !== "string" || rootPath.length === 0 || rootPath.includes("\0")) {
    return { err_code: FS_ERR_INVALID_ROOT, root_id: 0, label: "", message: "InvalidRoot: root path must be a non-empty string without NUL bytes" };
  }
  try {
    const real = realpathSync(rootPath);
    if (!statSync(real).isDirectory()) {
      return { err_code: FS_ERR_NOT_A_DIRECTORY, root_id: 0, label: "", message: `NotADirectory: '${rootPath}' is not a directory` };
    }
    const id = _nextRootId++;
    _roots.set(id, { rootReal: real, label: rootPath });
    return { err_code: FS_OK, root_id: id, label: rootPath, message: "" };
  } catch (e) {
    const mapped = mapNodeFsError(e);
    return { err_code: mapped.err_code, root_id: 0, label: "", message: mapped.message };
  }
}

export const live_fs_close_root = (rootId) => { _roots.delete(rootId); };

function runJailedFs(rootId, relPath, emptyFields, { requireExists = false, forbidRoot = false, resolveParentOnly = false }, fn) {
  const entry = getRootEntry(rootId);
  if (!entry) return { err_code: FS_ERR_INVALID_ROOT, ...emptyFields, message: "InvalidRoot: unknown RootDir handle" };
  const r = resolveParentOnly ? resolveJailedParentForLeaf(entry.rootReal, relPath) : resolveJailedPath(entry.rootReal, relPath);
  if (!r.ok) return { err_code: r.err_code, ...emptyFields, message: r.message };
  if (requireExists && !r.exists) return { err_code: FS_ERR_NOT_FOUND, ...emptyFields, message: `NotFound: '${relPath}'` };
  if (forbidRoot && r.absPath === r.rootReal) return { err_code: FS_ERR_IS_A_DIRECTORY, ...emptyFields, message: "IsADirectory: cannot write to RootDir itself" };
  try {
    return { err_code: FS_OK, ...fn(r), message: "" };
  } catch (e) {
    const mapped = mapNodeFsError(e);
    return { err_code: mapped.err_code, ...emptyFields, message: mapped.message };
  }
}

export const live_fs_read_text = (rootId, relPath) =>
  runJailedFs(rootId, relPath, { text: "" }, { requireExists: true }, (r) => ({ text: readFileNoFollow(r.absPath, "utf8") }));

export const live_fs_write_text = (rootId, relPath, content) =>
  runJailedFs(rootId, relPath, {}, { forbidRoot: true }, (r) => { writeFileNoFollow(r.absPath, String(content)); return {}; });

export const live_fs_read_bytes = (rootId, relPath) =>
  runJailedFs(rootId, relPath, { bytes: EMPTY_BYTES }, { requireExists: true }, (r) => ({ bytes: fromUint8Array(readFileNoFollow(r.absPath)) }));

export const live_fs_write_bytes = (rootId, relPath, data) =>
  runJailedFs(rootId, relPath, {}, { forbidRoot: true }, (r) => { writeFileNoFollow(r.absPath, toUint8Array(data)); return {}; });

export const live_fs_exists = (rootId, relPath) =>
  runJailedFs(rootId, relPath, { exists: false }, {}, (r) => ({ exists: r.exists }));

export const live_fs_list_dir = (rootId, relPath) =>
  runJailedFs(rootId, relPath, { entries: [] }, { requireExists: true }, (r) => ({
    entries: readdirSync(r.absPath).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  }));

export const live_fs_mkdir_p = (rootId, relPath) =>
  runJailedFs(rootId, relPath, {}, {}, (r) => { mkdirSync(r.absPath, { recursive: true }); return {}; });

export const live_fs_remove = (rootId, relPath) =>
  runJailedFs(rootId, relPath, {}, { resolveParentOnly: true }, (r) => {
    const lst = lstatSync(r.leafPath);
    if (!lst.isSymbolicLink() && lst.isDirectory()) rmSync(r.leafPath, { recursive: true, force: false });
    else unlinkSync(r.leafPath);
    return {};
  });

// ---------------------------------------------------------------------------
// 3. Live Process Execution (`shell: false`, Bounded Capture, Clean Kill)
// ---------------------------------------------------------------------------

function createBoundedCollector(maxBytes) {
  const cap = Math.max(0, Math.trunc(maxBytes));
  const chunks = [];
  let collected = 0;
  let truncated = false;
  return {
    push(chunk) {
      const buf = chunk instanceof Uint8Array ? chunk : Buffer.from(chunk);
      if (collected >= cap) { if (buf.length > 0) truncated = true; return; }
      const rem = cap - collected;
      chunks.push(buf.length <= rem ? buf : buf.subarray(0, rem));
      if (buf.length > rem) truncated = true;
      collected += Math.min(buf.length, rem);
    },
    text() {
      if (chunks.length === 0) return "";
      const total = new Uint8Array(collected);
      let off = 0;
      for (const c of chunks) { total.set(c, off); off += c.length; }
      return TEXT_DECODER_LOSSY.decode(total);
    },
    isTruncated: () => truncated,
  };
}

export function live_process_run(signal, exe, args, timeoutMs, graceMs, maxOutputBytes, cwdRootId, env) {
  return live_process_run_with_scope(signal, null, exe, args, timeoutMs, graceMs, maxOutputBytes, cwdRootId, env);
}

export function live_process_run_with_scope(signal, scope, exe, args, timeoutMs, graceMs, maxOutputBytes, cwdRootId, env) {
  const makeErr = (err_code, message, stdout = "", stderr = "", stdout_truncated = false, stderr_truncated = false) => ({
    err_code, exit_code: -1, stdout, stderr, stdout_truncated, stderr_truncated, signal: "", message,
  });

  if (typeof exe !== "string" || exe.length === 0 || exe.includes("\0")) return Promise.resolve(makeErr(PROC_ERR_INVALID_OPTION, "executable must be non-empty without NUL bytes"));
  if (!Array.isArray(args)) return Promise.resolve(makeErr(PROC_ERR_INVALID_OPTION, "args must be an array"));
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 0) return Promise.resolve(makeErr(PROC_ERR_INVALID_OPTION, "max_output_bytes must be >= 0"));
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0) return Promise.resolve(makeErr(PROC_ERR_INVALID_OPTION, "timeout_ms must be >= 0"));
  if (!Number.isSafeInteger(graceMs) || graceMs < 0) return Promise.resolve(makeErr(PROC_ERR_INVALID_OPTION, "grace_ms must be >= 0"));

  let cwd;
  if (Number.isSafeInteger(cwdRootId) && cwdRootId > 0) {
    const entry = getRootEntry(cwdRootId);
    if (!entry) return Promise.resolve(makeErr(PROC_ERR_INVALID_OPTION, "invalid cwd RootDir handle"));
    cwd = entry.rootReal;
  }
  if (signal?.aborted || scope?.aborted || scope?.signal?.aborted) return Promise.resolve(makeErr(PROC_ERR_ABORTED, "aborted before spawn"));

  const strArgs = args.map(String);
  if (strArgs.some((a) => a.includes("\0"))) return Promise.resolve(makeErr(PROC_ERR_INVALID_OPTION, "NUL byte forbidden in process argument"));

  return new Promise((resolvePromise) => {
    const outCol = createBoundedCollector(maxOutputBytes);
    const errCol = createBoundedCollector(maxOutputBytes);
    const isPosix = process.platform !== "win32";
    let child;
    try {
      child = spawn(exe, strArgs, {
        shell: false, detached: isPosix, windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"], env: buildSafeChildEnv(env), ...(cwd ? { cwd } : {}),
      });
    } catch (e) {
      return resolvePromise(makeErr(PROC_ERR_SPAWN_FAILED, String(e?.message ?? e)));
    }

    _activeChildren++;
    let settled = false, killing = false, timedOut = false, aborted = false;
    let exitCode = -1, exitSignal = null;
    let timeoutTimer = null, graceTimer = null, drainTimer = null;
    let resolveClosed;
    const closedPromise = new Promise((r) => { resolveClosed = r; });

    const killGroup = (sig) => {
      if (isPosix && typeof child.pid === "number" && child.pid > 0) {
        try { process.kill(-child.pid, sig); return; } catch {}
      }
      try { child.kill(sig); } catch {}
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      _activeChildren = Math.max(0, _activeChildren - 1);
      if (timeoutTimer !== null) { clearTimeout(timeoutTimer); timeoutTimer = null; }
      if (graceTimer !== null) { clearTimeout(graceTimer); graceTimer = null; }
      if (drainTimer !== null) { clearTimeout(drainTimer); drainTimer = null; }
      signal?.removeEventListener?.("abort", onSignalAbort);
      resolveClosed();
      resolvePromise(result);
    };

    const settleFromExit = (code, termSignal) => {
      const base = {
        exit_code: typeof code === "number" ? code : -1,
        stdout: outCol.text(),
        stderr: errCol.text(),
        stdout_truncated: outCol.isTruncated(),
        stderr_truncated: errCol.isTruncated(),
      };
      if (timedOut) finish({ ...base, err_code: PROC_ERR_TIMED_OUT, signal: termSignal ? String(termSignal) : "SIGTERM", message: `process timed out after ${timeoutMs}ms` });
      else if (aborted) finish({ ...base, err_code: PROC_ERR_ABORTED, signal: termSignal ? String(termSignal) : "SIGTERM", message: "process aborted by Scope cancellation" });
      else finish({ ...base, err_code: PROC_OK, signal: termSignal ? String(termSignal) : "", message: "" });
    };

    const scheduleForceDrain = (delayMs) => {
      if (drainTimer !== null || settled) return;
      drainTimer = setTimeout(() => {
        drainTimer = null;
        if (settled) return;
        try { child.stdout?.destroy(); } catch {}
        try { child.stderr?.destroy(); } catch {}
        settleFromExit(exitCode, exitSignal);
      }, delayMs);
      drainTimer.unref?.();
    };

    const killEscalating = () => {
      if (settled) return closedPromise;
      if (!killing) {
        killing = true;
        killGroup("SIGTERM");
        graceTimer = setTimeout(() => {
          graceTimer = null;
          if (!settled) { killGroup("SIGKILL"); scheduleForceDrain(150); }
        }, graceMs > 0 ? graceMs : 50);
        graceTimer.unref?.();
      }
      return closedPromise;
    };

    const onSignalAbort = () => { aborted = true; void killEscalating(); };
    signal?.addEventListener?.("abort", onSignalAbort, { once: true });
    scope?.onExit?.(async () => { if (!settled) { aborted = true; await killEscalating(); } });

    if (timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        timeoutTimer = null;
        if (!settled) { timedOut = true; void killEscalating(); }
      }, timeoutMs);
      timeoutTimer.unref?.();
    }

    child.stdout?.on("data", (chunk) => outCol.push(chunk));
    child.stderr?.on("data", (chunk) => errCol.push(chunk));
    child.once("error", (err) => finish(makeErr(PROC_ERR_SPAWN_FAILED, String(err?.message ?? err), outCol.text(), errCol.text(), outCol.isTruncated(), errCol.isTruncated())));
    child.once("exit", (code, termSignal) => {
      exitCode = typeof code === "number" ? code : -1;
      exitSignal = termSignal;
      if (timedOut || aborted) { killGroup("SIGKILL"); scheduleForceDrain(25); }
    });
    child.once("close", settleFromExit);
  });
}
