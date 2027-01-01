// `Std.Host.Password` and `Std.Host.Session`: the recipe `recipe.auth`, built as written and used over HTTP.
import { scryptSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { assert, check, mkTmp, parseBin, run, TESTS_DIR, writeFiles } from "./helpers/harness.ts";

const bin = parseBin();
const project = mkTmp();
const recipe = readFileSync(join(TESTS_DIR, "../../docs/recipes/auth.md"), "utf8");
const [api, server] = [...recipe.matchAll(/```taut\n([^]*?)```/g)].map(m => m[1]!);
writeFiles(project, {
  "src/App/Api.tt": api!,
  "src/App/Server.tt": server!,
  "src/App/Shop.tt": `module App.Shop
realm shared
pub struct Buyer { key: Text }
pub error ShopError = | NoBuyer
pub auth Session -> Buyer fails ShopError
pub remote fn cart() -> Text
  fails { ShopError }
  http GET "/api/cart"
  auth Session
  status { ok: 200, ShopError: 401 }
`,
  "src/App/ShopServer.tt": `module App.ShopServer
realm server
import App.Shop
import Std.Host.Password
import Std.Host.Session
@auth_verifier(App.Shop.Session)
pub fn find_buyer(_token: Text) -> App.Shop.Buyer fails App.Shop.ShopError uses { Host }
= match Std.Host.Session.current() { Some(key) => App.Shop.Buyer { key: key }, None => fail App.Shop.ShopError.NoBuyer }
pub remote fn cart(buyer: App.Shop.Buyer) -> Text fails { App.Shop.ShopError } = buyer.key
pub export fn hashed(password: Text) -> Text uses { Host, Async } = Std.Host.Password.hash(Secret.wrap(password)).await
pub export fn matches(password: Text, stored: Text) -> Bool uses { Async } = Std.Host.Password.verify(Secret.wrap(password), stored: Some(stored)).await
pub export fn is_old(stored: Text) -> Bool = Std.Host.Password.is_outdated(stored)
pub export fn started() -> Text uses { Host, Write } = Std.Host.Session.start(max_age_seconds: 1)
`,
});

interface Reply {
  status: number;
  body: { value?: { tag?: string; value?: string }; error?: { message?: string } };
  cookie: string | undefined;
  cache: string | null;
}
type Result<T> = { ok: true; value: T };

const builds: Array<[kind: string, flags: string[]]> = [["separate runtime files", []], ["one linked runtime file", ["--link-runtime"]]];
for (const [i, [kind, flags]] of builds.entries()) {
  const dist = join(project, `dist${i}`);
  const built = run(bin, ["build", "--js", "--no-cache", ...flags, "--out", dist, project]);
  assert(built.status === 0, `build failed: ${built.stdout}${built.stderr}`);
  const load = async <T>(file: string): Promise<T> => await import(pathToFileURL(join(dist, file)).href) as T;
  // The recipe opens `app.db` in the working directory.
  process.chdir(mkTmp());
  const migrated = await (await load<{ migrate(): Result<void> }>("App.Server.mjs")).migrate();
  check(migrated.ok, `${kind}: migrate`);
  const { serveModules } = await import("../../std/runtime/_taut_http_server.mjs");

  for (const origin of ["http://app.test", "https://app.test"]) {
    const at = `${kind}, ${origin}`;
    const isSecure = origin.startsWith("https:");
    const running = await serveModules(dist, ["App.Server", "App.ShopServer"], { port: 0, allowedOrigin: origin });
    try {
      const call = async (fn: string, args: object, cookie = "", from = origin): Promise<Reply> => {
        const headers = { "content-type": "application/json", origin: from, ...(cookie ? { cookie } : {}) };
        const body = JSON.stringify({ fn: `App.Api.${fn}`, args });
        const res = await fetch(`${running.url}/_taut/rpc/App.Api/${fn}`, { method: "POST", headers, body });
        return { status: res.status, body: await res.json() as Reply["body"], cookie: res.headers.getSetCookie()[0], cache: res.headers.get("cache-control") };
      };
      const who = async (cookie?: string): Promise<string | undefined> => (await call("who", {}, cookie)).body.value?.value;
      const failure = async (fn: string, args: object): Promise<string | undefined> => {
        const r = await call(fn, args);
        check(r.cookie === undefined, `${at}: a refused ${fn} sets no cookie`);
        return r.body.error?.message;
      };
      const person = { name: `ann ${origin}`, password: "correct horse battery" };

      check(await who() === undefined, `${at}: nobody is signed in at first`);
      check(await failure("sign_up", { ...person, password: "short" }) === "PasswordTooShort", `${at}: a short password`);
      const up = await call("sign_up", person);
      const [, name, secret, attributes] = /^([^=]+)=([^;]*); (.*)$/.exec(up.cookie ?? "") ?? [];
      check(name === (isSecure ? "__Host-session" : "session") && /^[\w-]{43}$/.test(secret ?? ""), `${at}: the cookie: ${up.cookie}`);
      check(attributes === `Path=/; Max-Age=604800; HttpOnly; SameSite=Lax${isSecure ? "; Secure" : ""}`, `${at}: its attributes: ${attributes}`);
      check(up.cache === "no-store", `${at}: an answer with a cookie is not cached`);
      const first = `${name}=${secret}`;
      check(await who(first) === person.name, `${at}: the cookie signs in`);
      check(await failure("sign_up", person) === "NameTaken", `${at}: a name is taken once`);
      check(await failure("sign_in", { ...person, password: "correct horse batterY" }) === "WrongNameOrPassword", `${at}: a wrong password`);
      check(await failure("sign_in", { ...person, name: "nobody" }) === "WrongNameOrPassword", `${at}: an unknown name`);

      const second = (await call("sign_in", person, first)).cookie!.split(";")[0]!;
      check(second !== first && await who(second) === person.name, `${at}: signing in again gives a new secret`);
      check((await call("who", {}, second, "https://evil.test")).status === 403, `${at}: a call from another origin is refused`);
      for (const bad of [`${name}=`, `${name}=${"A".repeat(43)}`, `${name}=${secret}x`, `other=${secret}`]) {
        check(await who(bad) === undefined, `${at}: '${bad}' signs nobody in`);
      }

      const page = async (cookie: string) => {
        const res = await fetch(`${running.url}/me`, { headers: { cookie } });
        return [await res.text(), res.headers.get("cache-control")];
      };
      check(JSON.stringify(await page(second)) === JSON.stringify([person.name, "no-store"]), `${at}: a page knows who asks and is not cached`);
      const cart = async (cookie: string) => {
        const res = await fetch(`${running.url}/api/cart`, { headers: { cookie } });
        return [res.status, await res.json()] as [number, unknown];
      };
      const [status, key] = await cart(second);
      check(status === 200 && typeof key === "string" && /^[0-9a-f]{64}$/.test(key) && !second.includes(key), `${at}: a verifier reads the key, not the secret: ${status} ${JSON.stringify(key)}`);
      check((await cart("x=y"))[0] === 401, `${at}: a route with auth refuses a request without a session`);

      // Requests that run at the same time keep their own session.
      const names = await Promise.all(Array.from({ length: 60 }, (_, n) => who([first, second, "x=y"][n % 3])));
      check(names.every((found, n) => found === (n % 3 === 2 ? undefined : person.name)), `${at}: 60 requests at once`);

      const out = await call("sign_out", {}, second);
      check(/^(?:__Host-)?session=; Path=\/; Max-Age=0;/.test(out.cookie ?? ""), `${at}: signing out clears the cookie: ${out.cookie}`);
      check(await who(second) === undefined, `${at}: a copy of the cookie is worthless after signing out`);
      check(await who(first) === person.name, `${at}: the session of another browser goes on`);
    } finally {
      await running.close();
    }
  }

  const shop = await load<{
    hashed(password: string): Promise<Result<string>>;
    matches(password: string, stored: string): Promise<Result<boolean>>;
    is_old(stored: string): Result<boolean>;
    started(): unknown;
  }>("App.ShopServer.mjs");
  const [composed, decomposed] = ["pa\u015bword", "pas\u0301word"];
  const [a, b] = [(await shop.hashed(decomposed)).value, (await shop.hashed(decomposed)).value];
  check(a !== b && a.startsWith("$scrypt$ln=15,r=8,p=3$"), `${kind}: each hash has its own salt: ${a} ${b}`);
  check((await shop.matches(composed, a)).value, `${kind}: both Unicode spellings of a password match`);
  check(!(await shop.matches("password", a)).value && !shop.is_old(a).value, `${kind}: another password does not`);
  const [salt, hash] = a.split("$").slice(3).map(part => Buffer.from(part, "base64"));
  const expected = scryptSync(composed, salt!, 32, { N: 32768, r: 8, p: 3, maxmem: 2 ** 27 });
  check(expected.equals(hash!), `${kind}: the hash is plain scrypt`);
  const zeros = Buffer.alloc(16);
  const unpadded = (bytes: Buffer) => bytes.toString("base64").replace(/=+$/, "");
  const weak = `$scrypt$ln=10,r=8,p=1$${unpadded(zeros)}$${unpadded(scryptSync("old", zeros, 32, { N: 1024, r: 8, p: 1 }))}`;
  check((await shop.matches("old", weak)).value && shop.is_old(weak).value, `${kind}: an older, cheaper hash still works and is reported`);
  for (const bad of ["", "$2b$10$abc", a.slice(0, -1), a.replace("ln=15", "ln=31"), a.replace("p=3", "p=0")]) {
    const refused = await shop.matches("x", bad).then(() => false, () => true);
    check(refused, `${kind}: '${bad}' is not a hash`);
  }
  let outside = "";
  try {
    shop.started();
  } catch (err) {
    outside = String(err);
  }
  check(outside.includes("needs a request"), `${kind}: a session outside a request: ${outside}`);
}
