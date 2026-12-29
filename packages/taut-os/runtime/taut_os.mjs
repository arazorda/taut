/**
 * Taut Tier-2 First-Party Package — `taut-os` Host Runtime (`runtime/taut_os.mjs`)
 *
 * Zero npm dependencies; uses only Node/Bun built-in `node:fs`, `node:path`,
 * and `node:child_process`.
 *
 * Security invariants:
 *   1. `RootDir`-jailed filesystem: every relative path undergoes BOTH strict
 *      lexical validation (rejecting empty, NUL, `\`, leading `/`, Windows
 *      drive letters, and any `..` segment) AND component-by-component
 *      `realpathSync` / `lstatSync` containment checks against the canonical
 *      `RootDir` realpath. Symlink escapes (existing files, parent dirs, and
 *      dangling symlinks pointing outside `RootDir`) fail with `ERR_PATH_ESCAPE`.
 *   2. Safe subprocess execution: ALWAYS spawns with `{ shell: false }`,
 *      bounded stdout/stderr capture with explicit byte cap (`maxOutputBytes`)
 *      preserving stream draining (no pipe deadlock), and clean termination
 *      (`SIGTERM` -> `graceMs` -> `SIGKILL`) on both timeout and `Scope(r)`
 *      `AbortSignal` cancellation.
 */

import { spawn } from "node:child_process";
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";

const O_NOFOLLOW = fsConstants?.O_NOFOLLOW ?? 0;

const DEFAULT_SAFE_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TMPDIR",
  "TMP",
  "TEMP",
  "TZ",
  "SYSTEMROOT",
  "COMSPEC",
  "WINDIR",
  "PATHEXT",
];

function buildSafeChildEnv(explicitEnv) {
  if (explicitEnv && typeof explicitEnv === "object") {
    const out = Object.create(null);
    for (const [k, v] of Object.entries(explicitEnv)) {
      if (typeof k === "string" && k.length > 0 && !k.includes("\0") && v != null) {
        const sv = String(v);
        if (!sv.includes("\0")) out[k] = sv;
      }
    }
    return out;
  }
  const src = typeof process !== "undefined" && process.env ? process.env : {};
  const out = Object.create(null);
  for (const key of DEFAULT_SAFE_ENV_KEYS) {
    if (typeof src[key] === "string") out[key] = src[key];
  }
  return out;
}

const TEXT_DECODER_LOSSY = new TextDecoder("utf-8", { fatal: false });

class TautOsBytes extends Uint8Array {
  get data() {
    const n = this.length;
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = this[i];
    return out;
  }
}

const EMPTY_BYTES = new TautOsBytes(0);
try {
  Object.freeze(EMPTY_BYTES);
} catch {
  // Engines that disallow freezing 0-length typed arrays still cannot mutate length 0.
}

// FsError codes matching `TautOs.Fs.FsError`
export const FS_OK = 0;
export const FS_ERR_PATH_ESCAPE = 1;
export const FS_ERR_NOT_FOUND = 2;
export const FS_ERR_PERMISSION_DENIED = 3;
export const FS_ERR_NOT_A_DIRECTORY = 4;
export const FS_ERR_IS_A_DIRECTORY = 5;
export const FS_ERR_INVALID_ROOT = 6;
export const FS_ERR_IO = 7;

// ProcessError codes matching `TautOs.Process.ProcessError`
export const PROC_OK = 0;
export const PROC_ERR_SPAWN_FAILED = 1;
export const PROC_ERR_TIMED_OUT = 2;
export const PROC_ERR_ABORTED = 3;
export const PROC_ERR_INVALID_OPTION = 4;

// RootDir handle registry (private to host runtime; handles cannot be forged)
let _nextRootId = 1;
const _roots = new Map();
let _activeChildren = 0;

export function getActiveProcessCount() {
  return _activeChildren;
}

// ---------------------------------------------------------------------------
// 1. Lexical + Realpath Containment Validator (`RootDir` Jailing)
// ---------------------------------------------------------------------------

/**
 * Validates a relative path lexically (mirroring L3-proved `TautOs.Path.normalize_rel`).
 * Returns `{ ok: true, segments: string[], normalized: string }` or `{ ok: false, reason: string }`.
 */
export function validateLexicalRelPath(relPath) {
  if (typeof relPath !== "string" || relPath.length === 0) {
    return { ok: false, reason: "empty relative path" };
  }
  for (let i = 0; i < relPath.length; i++) {
    const code = relPath.charCodeAt(i);
    if (code === 0) {
      return { ok: false, reason: "NUL byte forbidden in path" };
    }
    if (code === 92) {
      return { ok: false, reason: "backslash forbidden in path" };
    }
  }
  if (relPath.startsWith("/")) {
    return { ok: false, reason: "absolute path forbidden inside RootDir" };
  }
  if (
    relPath.length >= 2 &&
    ((relPath.charCodeAt(0) >= 65 && relPath.charCodeAt(0) <= 90) ||
      (relPath.charCodeAt(0) >= 97 && relPath.charCodeAt(0) <= 122)) &&
    relPath.charCodeAt(1) === 58
  ) {
    return { ok: false, reason: "Windows drive letter forbidden inside RootDir" };
  }
  const rawSegs = relPath.split("/");
  const cleanSegs = [];
  for (const seg of rawSegs) {
    if (seg === "..") {
      return { ok: false, reason: "parent traversal '..' forbidden inside RootDir" };
    }
    if (seg.length === 0 || seg === ".") continue;
    cleanSegs.push(seg);
  }
  return {
    ok: true,
    segments: cleanSegs,
    normalized: cleanSegs.length === 0 ? "." : cleanSegs.join("/"),
  };
}

function isWithinRoot(rootReal, candidateAbs) {
  const prefix = rootReal.endsWith(sep) ? rootReal : rootReal + sep;
  return candidateAbs === rootReal || candidateAbs.startsWith(prefix);
}

/**
 * Resolves `relPath` against canonical `rootReal`, verifying BOTH lexical safety
 * AND component-by-component symlink/realpath containment inside `rootReal`.
 *
 * Catches:
 *  - `../../etc/passwd`, absolute `/etc/passwd`, `C:\...`, `\`, NUL bytes
 *  - Existing symlink files pointing outside `rootReal`
 *  - Existing symlink ancestor directories pointing outside `rootReal`
 *  - Dangling symlinks whose resolved target leaves `rootReal`
 *  - Prefix-collision paths (`/tmp/root` vs `/tmp/root2/secret`)
 */
export function resolveJailedPath(rootReal, relPath) {
  const lex = validateLexicalRelPath(relPath);
  if (!lex.ok) {
    return { ok: false, err_code: FS_ERR_PATH_ESCAPE, message: `PathEscape: ${lex.reason}` };
  }

  let canonicalRoot;
  try {
    canonicalRoot = realpathSync(rootReal);
  } catch (e) {
    return {
      ok: false,
      err_code: FS_ERR_INVALID_ROOT,
      message: `InvalidRoot: ${String(e?.message ?? e)}`,
    };
  }

  let currentReal = canonicalRoot;
  let missingIdx = -1;

  for (let i = 0; i < lex.segments.length; i++) {
    const seg = lex.segments[i];
    const nextCandidate = join(currentReal, seg);
    if (!isWithinRoot(canonicalRoot, nextCandidate)) {
      return {
        ok: false,
        err_code: FS_ERR_PATH_ESCAPE,
        message: `PathEscape: segment '${seg}' leaves RootDir`,
      };
    }

    let lst;
    try {
      lst = lstatSync(nextCandidate);
    } catch (e) {
      if (e && e.code === "ENOENT") {
        missingIdx = i;
        break;
      }
      return mapNodeFsError(e);
    }

    if (lst.isSymbolicLink()) {
      let resolved;
      try {
        resolved = realpathSync(nextCandidate);
      } catch (e) {
        // Dangling symlink: inspect link target and reject any escape outside root!
        try {
          const linkTarget = readlinkSync(nextCandidate);
          const resolvedLink = isAbsolute(linkTarget)
            ? resolve(linkTarget)
            : resolve(dirname(nextCandidate), linkTarget);
          if (!isWithinRoot(canonicalRoot, resolvedLink)) {
            return {
              ok: false,
              err_code: FS_ERR_PATH_ESCAPE,
              message: `PathEscape: symlink '${relPath}' targets outside RootDir`,
            };
          }
          // Even a dangling symlink inside root is unsafe to follow blindly across missing targets
          return {
            ok: false,
            err_code: FS_ERR_PATH_ESCAPE,
            message: `PathEscape: dangling symlink '${relPath}' rejected`,
          };
        } catch {
          return {
            ok: false,
            err_code: FS_ERR_PATH_ESCAPE,
            message: `PathEscape: unresolvable symlink '${relPath}'`,
          };
        }
      }
      if (!isWithinRoot(canonicalRoot, resolved)) {
        return {
          ok: false,
          err_code: FS_ERR_PATH_ESCAPE,
          message: `PathEscape: symlink '${relPath}' escapes RootDir`,
        };
      }
      currentReal = resolved;
    } else {
      let resolved;
      try {
        resolved = realpathSync(nextCandidate);
      } catch (e) {
        return mapNodeFsError(e);
      }
      if (!isWithinRoot(canonicalRoot, resolved)) {
        return {
          ok: false,
          err_code: FS_ERR_PATH_ESCAPE,
          message: `PathEscape: '${relPath}' resolves outside RootDir`,
        };
      }
      currentReal = resolved;
    }
  }

  let finalPath = currentReal;
  if (missingIdx >= 0) {
    for (let i = missingIdx; i < lex.segments.length; i++) {
      finalPath = join(finalPath, lex.segments[i]);
    }
  }
  const normalizedAbs = resolve(finalPath);
  if (!isWithinRoot(canonicalRoot, normalizedAbs)) {
    return {
      ok: false,
      err_code: FS_ERR_PATH_ESCAPE,
      message: `PathEscape: '${relPath}' resolves outside RootDir`,
    };
  }

  return {
    ok: true,
    rootReal: canonicalRoot,
    absPath: normalizedAbs,
    exists: missingIdx === -1,
    normalizedRel: lex.normalized,
  };
}

/**
 * Validates parent directories of `relPath` strictly inside `rootReal` WITHOUT
 * resolving the final leaf component. Used by `live_fs_remove` so removing a
 * symlink unlinks the symlink itself instead of following it into its target!
 */
function resolveJailedParentForLeaf(rootReal, relPath) {
  const lex = validateLexicalRelPath(relPath);
  if (!lex.ok) {
    return { ok: false, err_code: FS_ERR_PATH_ESCAPE, message: `PathEscape: ${lex.reason}` };
  }
  if (lex.segments.length === 0) {
    return {
      ok: false,
      err_code: FS_ERR_PATH_ESCAPE,
      message: "PathEscape: cannot remove RootDir root itself",
    };
  }

  let canonicalRoot;
  try {
    canonicalRoot = realpathSync(rootReal);
  } catch (e) {
    return {
      ok: false,
      err_code: FS_ERR_INVALID_ROOT,
      message: `InvalidRoot: ${String(e?.message ?? e)}`,
    };
  }

  let currentReal = canonicalRoot;
  for (let i = 0; i < lex.segments.length - 1; i++) {
    const seg = lex.segments[i];
    const nextCandidate = join(currentReal, seg);
    if (!isWithinRoot(canonicalRoot, nextCandidate)) {
      return {
        ok: false,
        err_code: FS_ERR_PATH_ESCAPE,
        message: `PathEscape: segment '${seg}' leaves RootDir`,
      };
    }

    let lst;
    try {
      lst = lstatSync(nextCandidate);
    } catch (e) {
      return mapNodeFsError(e);
    }

    let resolved;
    try {
      resolved = realpathSync(nextCandidate);
    } catch (e) {
      if (lst.isSymbolicLink()) {
        return {
          ok: false,
          err_code: FS_ERR_PATH_ESCAPE,
          message: `PathEscape: symlink ancestor in '${relPath}' rejected`,
        };
      }
      return mapNodeFsError(e);
    }
    if (!isWithinRoot(canonicalRoot, resolved)) {
      return {
        ok: false,
        err_code: FS_ERR_PATH_ESCAPE,
        message: `PathEscape: ancestor '${seg}' escapes RootDir`,
      };
    }
    currentReal = resolved;
  }

  const leaf = lex.segments[lex.segments.length - 1];
  const leafPath = join(currentReal, leaf);
  if (!isWithinRoot(canonicalRoot, leafPath) || leafPath === canonicalRoot) {
    return {
      ok: false,
      err_code: FS_ERR_PATH_ESCAPE,
      message: `PathEscape: '${relPath}' leaves RootDir`,
    };
  }
  return { ok: true, rootReal: canonicalRoot, leafPath };
}

function readFileNoFollow(absPath, encoding) {
  const fd = openSync(absPath, fsConstants.O_RDONLY | O_NOFOLLOW);
  try {
    const st = fstatSync(fd);
    if (st.isDirectory()) {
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
  const fd = openSync(
    absPath,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | O_NOFOLLOW,
    0o666,
  );
  try {
    const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    let offset = 0;
    while (offset < buf.byteLength) {
      const written = writeSync(fd, buf, offset, buf.byteLength - offset);
      if (written <= 0) break;
      offset += written;
    }
  } finally {
    closeSync(fd);
  }
}

function mapNodeFsError(e) {
  const code = e && typeof e === "object" ? e.code : "";
  const msg = String(e?.message ?? e);
  if (code === "ELOOP") return { ok: false, err_code: FS_ERR_PATH_ESCAPE, message: `PathEscape: ${msg}` };
  if (code === "ENOENT") return { ok: false, err_code: FS_ERR_NOT_FOUND, message: msg };
  if (code === "EACCES" || code === "EPERM") {
    return { ok: false, err_code: FS_ERR_PERMISSION_DENIED, message: msg };
  }
  if (code === "ENOTDIR") return { ok: false, err_code: FS_ERR_NOT_A_DIRECTORY, message: msg };
  if (code === "EISDIR") return { ok: false, err_code: FS_ERR_IS_A_DIRECTORY, message: msg };
  return { ok: false, err_code: FS_ERR_IO, message: msg };
}

function getRootEntry(rootId) {
  if (!Number.isSafeInteger(rootId) || !_roots.has(rootId)) {
    return null;
  }
  return _roots.get(rootId);
}

function toUint8Array(bytesObj) {
  if (bytesObj instanceof Uint8Array) return bytesObj;
  if (bytesObj && typeof bytesObj === "object" && Array.isArray(bytesObj.data)) {
    const out = new Uint8Array(bytesObj.data.length);
    for (let i = 0; i < bytesObj.data.length; i++) {
      out[i] = bytesObj.data[i] & 0xff;
    }
    return out;
  }
  return new Uint8Array(0);
}

function fromUint8Array(u8) {
  if (!(u8 instanceof Uint8Array) || u8.byteLength === 0) return EMPTY_BYTES;
  const out = new TautOsBytes(u8.byteLength);
  out.set(u8);
  return out;
}

// ---------------------------------------------------------------------------
// 2. Live Fs Operations (Called by `TautOs.Fs.LiveFs`, `uses { Host }`)
// ---------------------------------------------------------------------------

export function live_fs_open_root(rootPath) {
  if (typeof rootPath !== "string" || rootPath.length === 0 || rootPath.includes("\0")) {
    return {
      err_code: FS_ERR_INVALID_ROOT,
      root_id: 0,
      label: "",
      message: "InvalidRoot: root path must be a non-empty string without NUL bytes",
    };
  }
  try {
    const real = realpathSync(rootPath);
    const st = statSync(real);
    if (!st.isDirectory()) {
      return {
        err_code: FS_ERR_NOT_A_DIRECTORY,
        root_id: 0,
        label: "",
        message: `NotADirectory: '${rootPath}' is not a directory`,
      };
    }
    const id = _nextRootId++;
    _roots.set(id, { rootReal: real, label: rootPath });
    return { err_code: FS_OK, root_id: id, label: rootPath, message: "" };
  } catch (e) {
    const mapped = mapNodeFsError(e);
    return { err_code: mapped.err_code, root_id: 0, label: "", message: mapped.message };
  }
}

export function live_fs_close_root(rootId) {
  _roots.delete(rootId);
}

export function live_fs_read_text(rootId, relPath) {
  const entry = getRootEntry(rootId);
  if (!entry) {
    return { err_code: FS_ERR_INVALID_ROOT, text: "", message: "InvalidRoot: unknown RootDir handle" };
  }
  const r = resolveJailedPath(entry.rootReal, relPath);
  if (!r.ok) return { err_code: r.err_code, text: "", message: r.message };
  if (!r.exists) {
    return { err_code: FS_ERR_NOT_FOUND, text: "", message: `NotFound: '${relPath}'` };
  }
  try {
    const text = readFileNoFollow(r.absPath, "utf8");
    return { err_code: FS_OK, text, message: "" };
  } catch (e) {
    const mapped = mapNodeFsError(e);
    return { err_code: mapped.err_code, text: "", message: mapped.message };
  }
}

export function live_fs_write_text(rootId, relPath, content) {
  const entry = getRootEntry(rootId);
  if (!entry) {
    return { err_code: FS_ERR_INVALID_ROOT, message: "InvalidRoot: unknown RootDir handle" };
  }
  const r = resolveJailedPath(entry.rootReal, relPath);
  if (!r.ok) return { err_code: r.err_code, message: r.message };
  if (r.absPath === r.rootReal) {
    return { err_code: FS_ERR_IS_A_DIRECTORY, message: "IsADirectory: cannot write to RootDir itself" };
  }
  try {
    writeFileNoFollow(r.absPath, String(content));
    return { err_code: FS_OK, message: "" };
  } catch (e) {
    const mapped = mapNodeFsError(e);
    return { err_code: mapped.err_code, message: mapped.message };
  }
}

export function live_fs_read_bytes(rootId, relPath) {
  const entry = getRootEntry(rootId);
  if (!entry) {
    return {
      err_code: FS_ERR_INVALID_ROOT,
      bytes: EMPTY_BYTES,
      message: "InvalidRoot: unknown RootDir handle",
    };
  }
  const r = resolveJailedPath(entry.rootReal, relPath);
  if (!r.ok) return { err_code: r.err_code, bytes: EMPTY_BYTES, message: r.message };
  if (!r.exists) {
    return { err_code: FS_ERR_NOT_FOUND, bytes: EMPTY_BYTES, message: `NotFound: '${relPath}'` };
  }
  try {
    const buf = readFileNoFollow(r.absPath);
    return { err_code: FS_OK, bytes: fromUint8Array(buf), message: "" };
  } catch (e) {
    const mapped = mapNodeFsError(e);
    return { err_code: mapped.err_code, bytes: EMPTY_BYTES, message: mapped.message };
  }
}

export function live_fs_write_bytes(rootId, relPath, data) {
  const entry = getRootEntry(rootId);
  if (!entry) {
    return { err_code: FS_ERR_INVALID_ROOT, message: "InvalidRoot: unknown RootDir handle" };
  }
  const r = resolveJailedPath(entry.rootReal, relPath);
  if (!r.ok) return { err_code: r.err_code, message: r.message };
  if (r.absPath === r.rootReal) {
    return { err_code: FS_ERR_IS_A_DIRECTORY, message: "IsADirectory: cannot write to RootDir itself" };
  }
  try {
    writeFileNoFollow(r.absPath, toUint8Array(data));
    return { err_code: FS_OK, message: "" };
  } catch (e) {
    const mapped = mapNodeFsError(e);
    return { err_code: mapped.err_code, message: mapped.message };
  }
}

export function live_fs_exists(rootId, relPath) {
  const entry = getRootEntry(rootId);
  if (!entry) {
    return {
      err_code: FS_ERR_INVALID_ROOT,
      exists: false,
      message: "InvalidRoot: unknown RootDir handle",
    };
  }
  const r = resolveJailedPath(entry.rootReal, relPath);
  if (!r.ok) return { err_code: r.err_code, exists: false, message: r.message };
  return { err_code: FS_OK, exists: r.exists, message: "" };
}

export function live_fs_list_dir(rootId, relPath) {
  const entry = getRootEntry(rootId);
  if (!entry) {
    return {
      err_code: FS_ERR_INVALID_ROOT,
      entries: [],
      message: "InvalidRoot: unknown RootDir handle",
    };
  }
  const r = resolveJailedPath(entry.rootReal, relPath);
  if (!r.ok) return { err_code: r.err_code, entries: [], message: r.message };
  if (!r.exists) {
    return { err_code: FS_ERR_NOT_FOUND, entries: [], message: `NotFound: '${relPath}'` };
  }
  try {
    const names = readdirSync(r.absPath).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return { err_code: FS_OK, entries: names, message: "" };
  } catch (e) {
    const mapped = mapNodeFsError(e);
    return { err_code: mapped.err_code, entries: [], message: mapped.message };
  }
}

export function live_fs_mkdir_p(rootId, relPath) {
  const entry = getRootEntry(rootId);
  if (!entry) {
    return { err_code: FS_ERR_INVALID_ROOT, message: "InvalidRoot: unknown RootDir handle" };
  }
  const r = resolveJailedPath(entry.rootReal, relPath);
  if (!r.ok) return { err_code: r.err_code, message: r.message };
  try {
    mkdirSync(r.absPath, { recursive: true });
    return { err_code: FS_OK, message: "" };
  } catch (e) {
    const mapped = mapNodeFsError(e);
    return { err_code: mapped.err_code, message: mapped.message };
  }
}

export function live_fs_remove(rootId, relPath) {
  const entry = getRootEntry(rootId);
  if (!entry) {
    return { err_code: FS_ERR_INVALID_ROOT, message: "InvalidRoot: unknown RootDir handle" };
  }
  const r = resolveJailedParentForLeaf(entry.rootReal, relPath);
  if (!r.ok) return { err_code: r.err_code, message: r.message };
  try {
    const lst = lstatSync(r.leafPath);
    if (lst.isSymbolicLink()) {
      unlinkSync(r.leafPath);
    } else if (lst.isDirectory()) {
      rmSync(r.leafPath, { recursive: true, force: false });
    } else {
      unlinkSync(r.leafPath);
    }
    return { err_code: FS_OK, message: "" };
  } catch (e) {
    const mapped = mapNodeFsError(e);
    return { err_code: mapped.err_code, message: mapped.message };
  }
}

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
      if (collected >= cap) {
        if (buf.length > 0) truncated = true;
        return;
      }
      const remaining = cap - collected;
      if (buf.length <= remaining) {
        chunks.push(buf);
        collected += buf.length;
      } else {
        chunks.push(buf.subarray(0, remaining));
        collected += remaining;
        truncated = true;
      }
    },
    text() {
      if (chunks.length === 0) return "";
      const total = new Uint8Array(collected);
      let off = 0;
      for (const c of chunks) {
        total.set(c, off);
        off += c.length;
      }
      return TEXT_DECODER_LOSSY.decode(total);
    },
    isTruncated() {
      return truncated;
    },
  };
}

/**
 * Spawns a child process directly (`shell: false`) with bounded stdout/stderr
 * capture, timeout enforcement, and `AbortSignal` / `Scope(r)` cancellation
 * (`SIGTERM` -> `graceMs` -> `SIGKILL`).
 *
 * Signature matches `foreign fn ... via Promise cancel AbortSignal`:
 * `signal` is injected as arg 0 by `_ctx.callForeign`.
 */
export function live_process_run(
  signal,
  exe,
  args,
  timeoutMs,
  graceMs,
  maxOutputBytes,
  cwdRootId,
  env,
) {
  return live_process_run_with_scope(
    signal,
    null,
    exe,
    args,
    timeoutMs,
    graceMs,
    maxOutputBytes,
    cwdRootId,
    env,
  );
}

/**
 * Scope-bound variant: also registers a `Scope.onExit` finalizer awaiting
 * child process termination (`SIGTERM` -> `graceMs` -> `SIGKILL`) so zero
 * orphan processes survive `with_scope` exit.
 */
export function live_process_run_with_scope(
  signal,
  scope,
  exe,
  args,
  timeoutMs,
  graceMs,
  maxOutputBytes,
  cwdRootId,
  env,
) {
  const makeErr = (err_code, message, stdout = "", stderr = "", stdout_truncated = false, stderr_truncated = false) => ({
    err_code,
    exit_code: -1,
    stdout,
    stderr,
    stdout_truncated,
    stderr_truncated,
    signal: "",
    message,
  });

  if (typeof exe !== "string" || exe.length === 0 || exe.includes("\0")) {
    return Promise.resolve(makeErr(PROC_ERR_INVALID_OPTION, "executable must be non-empty without NUL bytes"));
  }
  if (!Array.isArray(args)) {
    return Promise.resolve(makeErr(PROC_ERR_INVALID_OPTION, "args must be an array"));
  }
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 0) {
    return Promise.resolve(makeErr(PROC_ERR_INVALID_OPTION, "max_output_bytes must be >= 0"));
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0) {
    return Promise.resolve(makeErr(PROC_ERR_INVALID_OPTION, "timeout_ms must be >= 0"));
  }
  if (!Number.isSafeInteger(graceMs) || graceMs < 0) {
    return Promise.resolve(makeErr(PROC_ERR_INVALID_OPTION, "grace_ms must be >= 0"));
  }

  let cwd;
  if (Number.isSafeInteger(cwdRootId) && cwdRootId > 0) {
    const entry = getRootEntry(cwdRootId);
    if (!entry) {
      return Promise.resolve(makeErr(PROC_ERR_INVALID_OPTION, "invalid cwd RootDir handle"));
    }
    cwd = entry.rootReal;
  }

  if (signal?.aborted || scope?.aborted || scope?.signal?.aborted) {
    return Promise.resolve(makeErr(PROC_ERR_ABORTED, "aborted before spawn"));
  }

  const strArgs = args.map((a) => String(a));
  for (const a of strArgs) {
    if (a.includes("\0")) {
      return Promise.resolve(makeErr(PROC_ERR_INVALID_OPTION, "NUL byte forbidden in process argument"));
    }
  }

  return new Promise((resolvePromise) => {
    const outCol = createBoundedCollector(maxOutputBytes);
    const errCol = createBoundedCollector(maxOutputBytes);

    const isPosix = process.platform !== "win32";
    const childEnv = buildSafeChildEnv(env);
    let child;
    try {
      child = spawn(exe, strArgs, {
        shell: false,
        detached: isPosix,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: childEnv,
        ...(cwd ? { cwd } : {}),
      });
    } catch (e) {
      resolvePromise(makeErr(PROC_ERR_SPAWN_FAILED, String(e?.message ?? e)));
      return;
    }

    _activeChildren++;
    let settled = false;
    let exited = false;
    let killing = false;
    let timedOut = false;
    let aborted = false;
    let exitCode = -1;
    let exitSignal = null;
    let timeoutTimer = null;
    let graceTimer = null;
    let drainTimer = null;
    let resolveClosed;
    const closedPromise = new Promise((r) => {
      resolveClosed = r;
    });

    const cleanupTimersAndListeners = () => {
      if (timeoutTimer !== null) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      if (graceTimer !== null) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      if (drainTimer !== null) {
        clearTimeout(drainTimer);
        drainTimer = null;
      }
      if (signal && onSignalAbort) {
        signal.removeEventListener("abort", onSignalAbort);
      }
    };

    const killGroup = (sig) => {
      if (isPosix && typeof child.pid === "number" && child.pid > 0) {
        try {
          process.kill(-child.pid, sig);
          return;
        } catch {
          // Process group may already have exited; fall through to direct child.kill.
        }
      }
      try {
        child.kill(sig);
      } catch {
        // process may already have exited
      }
    };

    const settleFromExit = (code, termSignal) => {
      const stdout = outCol.text();
      const stderr = errCol.text();
      const stdout_truncated = outCol.isTruncated();
      const stderr_truncated = errCol.isTruncated();
      if (timedOut) {
        finish({
          err_code: PROC_ERR_TIMED_OUT,
          exit_code: typeof code === "number" ? code : -1,
          stdout,
          stderr,
          stdout_truncated,
          stderr_truncated,
          signal: termSignal ? String(termSignal) : "SIGTERM",
          message: `process timed out after ${timeoutMs}ms`,
        });
        return;
      }
      if (aborted) {
        finish({
          err_code: PROC_ERR_ABORTED,
          exit_code: typeof code === "number" ? code : -1,
          stdout,
          stderr,
          stdout_truncated,
          stderr_truncated,
          signal: termSignal ? String(termSignal) : "SIGTERM",
          message: "process aborted by Scope cancellation",
        });
        return;
      }
      finish({
        err_code: PROC_OK,
        exit_code: typeof code === "number" ? code : -1,
        stdout,
        stderr,
        stdout_truncated,
        stderr_truncated,
        signal: termSignal ? String(termSignal) : "",
        message: "",
      });
    };

    const scheduleForceDrain = (delayMs) => {
      if (drainTimer !== null || settled) return;
      drainTimer = setTimeout(() => {
        drainTimer = null;
        if (!settled) {
          try { child.stdout?.destroy(); } catch {}
          try { child.stderr?.destroy(); } catch {}
          settleFromExit(exitCode, exitSignal);
        }
      }, delayMs);
      if (typeof drainTimer.unref === "function") drainTimer.unref();
    };

    const killEscalating = () => {
      if (settled) return closedPromise;
      if (!killing) {
        killing = true;
        killGroup("SIGTERM");
        const effectiveGrace = graceMs > 0 ? graceMs : 50;
        graceTimer = setTimeout(() => {
          graceTimer = null;
          if (!settled) {
            killGroup("SIGKILL");
            scheduleForceDrain(150);
          }
        }, effectiveGrace);
        if (typeof graceTimer.unref === "function") graceTimer.unref();
      }
      return closedPromise;
    };

    const onSignalAbort = () => {
      aborted = true;
      void killEscalating();
    };

    if (signal && typeof signal.addEventListener === "function") {
      signal.addEventListener("abort", onSignalAbort, { once: true });
    }

    if (scope && typeof scope.onExit === "function") {
      scope.onExit(async () => {
        if (!settled) {
          aborted = true;
          await killEscalating();
        }
      });
    }

    if (timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        timeoutTimer = null;
        if (!settled) {
          timedOut = true;
          void killEscalating();
        }
      }, timeoutMs);
      if (typeof timeoutTimer.unref === "function") timeoutTimer.unref();
    }

    if (child.stdout) {
      child.stdout.on("data", (chunk) => outCol.push(chunk));
    }
    if (child.stderr) {
      child.stderr.on("data", (chunk) => errCol.push(chunk));
    }

    const finish = (result) => {
      if (settled) return;
      settled = true;
      exited = true;
      _activeChildren = Math.max(0, _activeChildren - 1);
      cleanupTimersAndListeners();
      resolveClosed();
      resolvePromise(result);
    };

    child.once("error", (err) => {
      finish(
        makeErr(
          PROC_ERR_SPAWN_FAILED,
          String(err?.message ?? err),
          outCol.text(),
          errCol.text(),
          outCol.isTruncated(),
          errCol.isTruncated(),
        ),
      );
    });

    child.once("exit", (code, termSignal) => {
      exited = true;
      exitCode = typeof code === "number" ? code : -1;
      exitSignal = termSignal;
      if (timedOut || aborted) {
        // Re-signal process group in case leader exited before grandchildren, then settle promptly
        // even if an escaped grandchild holds inherited stdio open.
        killGroup("SIGKILL");
        scheduleForceDrain(25);
      }
    });

    child.once("close", (code, termSignal) => {
      settleFromExit(code, termSignal);
    });
  });
}
