// TypeScript declarations for `taut-os` Host Runtime (`runtime/taut_os.mjs`).

export const FS_OK: 0;
export const FS_ERR_PATH_ESCAPE: 1;
export const FS_ERR_NOT_FOUND: 2;
export const FS_ERR_PERMISSION_DENIED: 3;
export const FS_ERR_NOT_A_DIRECTORY: 4;
export const FS_ERR_IS_A_DIRECTORY: 5;
export const FS_ERR_INVALID_ROOT: 6;
export const FS_ERR_IO: 7;

export const PROC_OK: 0;
export const PROC_ERR_SPAWN_FAILED: 1;
export const PROC_ERR_TIMED_OUT: 2;
export const PROC_ERR_ABORTED: 3;
export const PROC_ERR_INVALID_OPTION: 4;

export interface TautBytes {
  readonly data: readonly number[];
}

export interface LexicalPathResult {
  readonly ok: boolean;
  readonly segments?: readonly string[];
  readonly normalized?: string;
  readonly reason?: string;
}

export interface JailedPathResult {
  readonly ok: boolean;
  readonly err_code?: number;
  readonly message?: string;
  readonly rootReal?: string;
  readonly absPath?: string;
  readonly exists?: boolean;
  readonly normalizedRel?: string;
}

export interface RawOpenRootResult {
  readonly err_code: number;
  readonly root_id: number;
  readonly label: string;
  readonly message: string;
}

export interface RawFsStatus {
  readonly err_code: number;
  readonly message: string;
}

export interface RawFsTextResult {
  readonly err_code: number;
  readonly text: string;
  readonly message: string;
}

export interface RawFsBytesResult {
  readonly err_code: number;
  readonly bytes: TautBytes;
  readonly message: string;
}

export interface RawFsExistsResult {
  readonly err_code: number;
  readonly exists: boolean;
  readonly message: string;
}

export interface RawFsListResult {
  readonly err_code: number;
  readonly entries: readonly string[];
  readonly message: string;
}

export interface RawProcessResult {
  readonly err_code: number;
  readonly exit_code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdout_truncated: boolean;
  readonly stderr_truncated: boolean;
  readonly signal: string;
  readonly message: string;
}

export function getActiveProcessCount(): number;
export function validateLexicalRelPath(relPath: string): LexicalPathResult;
export function resolveJailedPath(rootReal: string, relPath: string): JailedPathResult;

export function live_fs_open_root(rootPath: string): RawOpenRootResult;
export function live_fs_close_root(rootId: number): void;
export function live_fs_read_text(rootId: number, relPath: string): RawFsTextResult;
export function live_fs_write_text(rootId: number, relPath: string, content: string): RawFsStatus;
export function live_fs_read_bytes(rootId: number, relPath: string): RawFsBytesResult;
export function live_fs_write_bytes(rootId: number, relPath: string, data: TautBytes): RawFsStatus;
export function live_fs_exists(rootId: number, relPath: string): RawFsExistsResult;
export function live_fs_list_dir(rootId: number, relPath: string): RawFsListResult;
export function live_fs_mkdir_p(rootId: number, relPath: string): RawFsStatus;
export function live_fs_remove(rootId: number, relPath: string): RawFsStatus;

export function live_process_run(
  signal: AbortSignal | null | undefined,
  exe: string,
  args: readonly string[],
  timeoutMs: number,
  graceMs: number,
  maxOutputBytes: number,
  cwdRootId: number,
): Promise<RawProcessResult>;

export function live_process_run_with_scope(
  signal: AbortSignal | null | undefined,
  scope: { readonly aborted?: boolean; readonly signal?: AbortSignal; onExit?: (fn: () => void | Promise<void>) => void } | null | undefined,
  exe: string,
  args: readonly string[],
  timeoutMs: number,
  graceMs: number,
  maxOutputBytes: number,
  cwdRootId: number,
): Promise<RawProcessResult>;
