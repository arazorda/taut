// Strict TypeScript declarations for `_taut_auth.mjs` (passwords and session cookies of a server).

export function password_hash_raw(password: string): Promise<string>;
export function password_verify_raw(password: string, isKnown: boolean, stored: string): Promise<boolean>;
export function password_is_outdated(stored: string): boolean;

/** Sets a new session cookie on the answer to the current request and returns the key to store. */
export function session_start(maxAgeSeconds: number): string;
/** The key of the current request's session, or "". */
export function session_key(): string;
export function session_clear(): void;
