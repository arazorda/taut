// Passwords (`Std.Host.Password`) and session cookies (`Std.Host.Session`) of a server.
// It has no `import`, because a linked build puts it inside a function.
const { AsyncLocalStorage } = process.getBuiltinModule("node:async_hooks");
const { createHash, randomBytes, scrypt, timingSafeEqual } = process.getBuiltinModule("node:crypto");

// ---------------------------------------------------------------------------
// Passwords
// ---------------------------------------------------------------------------

// The OWASP setting for scrypt that needs 32 MiB for each running hash.
const COST = { ln: 15, r: 8, p: 3 };
const SALT_BYTES = 16;
const HASH_BYTES = 32;
const STORED = /^\$scrypt\$ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/]{22})\$([A-Za-z0-9+/]{43})$/;

const unpadded = (bytes) => bytes.toString("base64").replace(/=+$/, "");

/** scrypt of the password. Spellings that Unicode treats as the same text give the same hash. */
function derive(password, salt, { ln, r, p }) {
  const options = { N: 2 ** ln, r, p, maxmem: 2 ** ln * r * 256 };
  return new Promise((resolve, reject) => {
    scrypt(password.normalize("NFKC"), salt, HASH_BYTES, options, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

function parseStored(stored) {
  const [, ln, r, p, salt, hash] = STORED.exec(stored) ?? [];
  const cost = { ln: Number(ln), r: Number(r), p: Number(p) };
  // The limits bound what a tampered row can make the server spend.
  if (!hash || cost.ln < 1 || cost.ln > 20 || cost.r < 1 || cost.r > 16 || cost.p < 1 || cost.p > 16) {
    throw new Error("Std.Host.Password: the stored text is not a hash made by 'hash'");
  }
  return { cost, salt: Buffer.from(salt, "base64"), hash: Buffer.from(hash, "base64") };
}

export async function password_hash_raw(password) {
  const salt = randomBytes(SALT_BYTES);
  const hash = await derive(password, salt, COST);
  return `$scrypt$ln=${COST.ln},r=${COST.r},p=${COST.p}$${unpadded(salt)}$${unpadded(hash)}`;
}

export async function password_verify_raw(password, isKnown, stored) {
  if (!isKnown) {
    await derive(password, Buffer.alloc(SALT_BYTES), COST);
    return false;
  }
  const { cost, salt, hash } = parseStored(stored);
  return timingSafeEqual(await derive(password, salt, cost), hash);
}

export function password_is_outdated(stored) {
  const { ln, r, p } = parseStored(stored).cost;
  return 2 ** ln * r * p < 2 ** COST.ln * COST.r * COST.p;
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

// The server answers each request inside this store once a program has loaded it. They meet on `globalThis`, because
// the server and the program may come from different builds.
const requests = (globalThis.__tautRequests ??= new AsyncLocalStorage());

// Browsers accept a `__Host-` cookie only over HTTPS and only from this very host, so no subdomain can plant one.
const cookieName = (isSecure) => (isSecure ? "__Host-session" : "session");
const keyOf = (secret) => createHash("sha256").update(secret).digest("hex");

function currentRequest(use) {
  const request = requests.getStore();
  if (!request) throw new Error(`Std.Host.Session.${use} needs a request that the server is answering`);
  return request;
}

function setSession(use, secret, maxAgeSeconds) {
  const request = currentRequest(use);
  if (request.isAnswered) throw new Error(`Std.Host.Session.${use}: the headers of the answer are already sent`);
  const secure = request.isSecure ? "; Secure" : "";
  request.setCookie = `${cookieName(request.isSecure)}=${secret}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=Lax${secure}`;
  request.session = secret;
}

export function session_start(maxAgeSeconds) {
  if (!Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds < 1) throw new RangeError("A session lasts at least 1 second");
  const secret = randomBytes(32).toString("base64url");
  setSession("start", secret, maxAgeSeconds);
  return keyOf(secret);
}

export function session_key() {
  const request = currentRequest("current");
  request.isPersonal = true;
  const secret = request.session ?? request.cookies[cookieName(request.isSecure)] ?? "";
  return /^[A-Za-z0-9_-]{43}$/.test(secret) ? keyOf(secret) : "";
}

export function session_clear() {
  setSession("clear", "", 0);
}
