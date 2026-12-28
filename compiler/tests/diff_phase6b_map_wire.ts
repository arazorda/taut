/**
 * Taut Phase 6B Track 5 — End-to-End Wired Map/Set Hostile-JS Boundary,
 * JSON Wire Codecs, `<Type>.schema` Eligibility & `.d.ts` Projection Suite
 * (`diff_phase6b_map_wire.ts`)
 *
 * Runs cleanly on BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_phase6b_map_wire.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase6b_map_wire.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const engine = isBun ? "bun" : "node";

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    }
  }
  if (!bin && process.env.TAUTC_BIN) {
    bin = resolve(process.env.TAUTC_BIN);
  }
  if (!bin) {
    const candidate = resolve(__dirname, "../tautc");
    if (existsSync(candidate)) bin = candidate;
  }
  if (!bin || !existsSync(bin)) {
    throw new Error("Missing --bin <path-to-tautc> (binary not found)");
  }
  return bin;
}

function runCmd(cmd: string, args: string[], cwd?: string) {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    cwd,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

function preparePinnedStdDir(tmpRoot: string): string {
  const manifestPath = join(STD_DIR, "manifest.json");
  const pinned = join(tmpRoot, "std_pinned");
  mkdirSync(pinned, { recursive: true });
  cpSync(manifestPath, join(pinned, "manifest.json"));
  const mf = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    files: Array<{ path: string }>;
  };
  for (const entry of mf.files) {
    const src = join(STD_DIR, entry.path);
    const dst = join(pinned, entry.path);
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(src, dst);
  }
  return pinned;
}

/**
 * Stages verbatim `std/Core/{Option,Map,Set}.tt` into `projDir/src/Std/Core/*.tt`,
 * rewriting only the module/import header prefix (`Core.*` -> `Std.Core.*`) so every
 * type definition, contract, and function runs verbatim without modifying `std/manifest.json`.
 */
function stageStdCollections(projDir: string): void {
  for (const mod of ["Option", "Map", "Set"]) {
    const raw = readFileSync(join(STD_DIR, `Core/${mod}.tt`), "utf8");
    let staged = raw.replace(`module Core.${mod}`, `module Std.Core.${mod}`);
    for (const dep of ["Option", "Outcome", "Map", "Set"]) {
      staged = staged.replaceAll(`import Core.${dep}`, `import Std.Core.${dep}`);
    }
    writeProjFile(projDir, `src/Std/Core/${mod}.tt`, staged);
  }
}

async function main(): Promise<void> {
  const bin = parseBin();
  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  let checks = 0;
  const check = (cond: unknown, label: string): void => {
    checks++;
    if (!cond) throw new Error(`ASSERT FAIL [${engine} #${checks}]: ${label}`);
  };

  try {
    const pinnedStd = preparePinnedStdDir(mkTmp("taut_p6b_std_"));
    // =========================================================================
    // §1. Full End-to-End Compiled Taut Module with Map & Set Facades,
    //     Domain/Struct Invariants, Nested Structs/ADTs, Schemas & `.d.ts`
    // =========================================================================
    const proj = mkTmp("taut_p6b_map_wire_");
    const out = join(proj, "dist");
    stageStdCollections(proj);

    writeProjFile(
      proj,
      "src/App/WireMap.tt",
      `module App.WireMap
level L1
realm shared

import Core.Text
import Std.Core.Option
import Std.Core.Map
import Std.Core.Set

pub domain EvenQty = Int in 2..=100
  invariant self % 2 == 0

@derive(Schema)
pub opaque type TagId = Text
  invariant !Text.is_empty(self)

pub struct Item {
  id: TagId,
  qty: EvenQty,
  lo: Int,
  hi: Int,
}
  invariant self.lo <= self.hi

pub struct KeyPair {
  a: Int,
  b: Text,
}

pub struct Portfolio {
  name: Text,
  scores: Map.Map(Text, Int),
  items: Map.Map(Text, Item),
  tags: Set.Set(Text),
}

pub type Payload =
  | Empty
  | WithMap(Map.Map(Int, Set.Set(Text)))

pub type DeepTree =
  | Leaf(Int)
  | Branch(Map.Map(Text, DeepTree))

pub struct SecretCfg {
  name: Text,
  tokens: Map.Map(Text, Secret(Text)),
}

-- 1. Map(Int, Text) ingress -> Taut Map ops -> egress
pub export fn map_int_text_add(m: Map.Map(Int, Text), k: Int, v: Text) -> Map.Map(Int, Text) = {
  Map.insert(m, key: k, value: v)
}

pub export fn map_int_text_lookup(m: Map.Map(Int, Text), k: Int) -> Option.Option(Text) = {
  Map.get(m, key: k)
}

pub export fn map_int_text_size(m: Map.Map(Int, Text)) -> Int = {
  Map.size(m)
}

-- 2. Map(Text, DomainStruct) with Domain + Opaque + Struct invariants
pub export fn map_text_item_echo(m: Map.Map(Text, Item)) -> Map.Map(Text, Item) = m

-- 3. Map(KeyPair, Int) for structural duplicate-key attack testing
pub export fn map_struct_key_sum(m: Map.Map(KeyPair, Int)) -> Int = {
  Map.fold(m, init: 0, step: fn(acc, _k, v) => acc + v)
}

pub export fn map_struct_key_echo(m: Map.Map(KeyPair, Int)) -> Map.Map(KeyPair, Int) = m

-- 4. Set(Int) & Set(KeyPair) ingress -> Taut Set ops -> egress
pub export fn set_int_insert_and_check(s: Set.Set(Int), x: Int) -> (Set.Set(Int), Bool, Int) = {
  let s2 = Set.insert(s, value: x)
  (s2, Set.contains(s2, value: x), Set.size(s2))
}

pub export fn set_struct_key_echo(s: Set.Set(KeyPair)) -> Set.Set(KeyPair) = s

-- 5. Nested Map/Set inside structs, ADTs, and recursive trees
pub export fn portfolio_roundtrip(p: Portfolio) -> Portfolio = p
pub export fn payload_roundtrip(p: Payload) -> Payload = p
pub export fn tree_roundtrip(t: DeepTree) -> DeepTree = t

-- 6. Secret values in Map on JS facade (redacted errors & "[REDACTED]" egress)
pub export fn map_secret_echo(m: Map.Map(Text, Secret(Int))) -> Map.Map(Text, Secret(Int)) = m

-- 7. Top-level pub let Map for egress mutation-isolation testing
pub let seed_map: Map.Map(Int, Text) = Map.insert(Map.insert(Map.empty(), key: 2, value: "two"), key: 1, value: "one")
pub let seed_set: Set.Set(Int) = Set.insert(Set.insert(Set.empty(), value: 20), value: 10)

pub export fn get_seed_map() -> Map.Map(Int, Text) = seed_map
pub export fn get_seed_set() -> Set.Set(Int) = seed_set

-- 8. Wire Schemas & Json.decode_string
pub export fn get_map_text_int_schema() -> Schema(Map.Map(Text, Int)) = Map.Map.schema(Text.schema, Int.schema)
pub export fn get_set_int_schema() -> Schema(Set.Set(Int)) = Set.Set.schema(Int.schema)
pub export fn get_set_text_schema() -> Schema(Set.Set(Text)) = Set.Set.schema(Text.schema)
pub export fn get_map_struct_schema() -> Schema(Map.Map(KeyPair, Item)) = Map.Map.schema(KeyPair.schema, Item.schema)
pub export fn get_portfolio_schema() -> Schema(Portfolio) = Portfolio.schema
pub export fn get_tree_schema() -> Schema(DeepTree) = DeepTree.schema
pub export fn get_secret_cfg_schema() -> ConfigSchema(SecretCfg) = ConfigSchema(SecretCfg)

pub export fn decode_map_json(raw: Text) -> Map.Map(Text, Int) = {
  Json.decode_string(Map.Map.schema(Text.schema, Int.schema), raw)
}

pub export fn decode_set_json(raw: Text) -> Set.Set(Int) = {
  Json.decode_string(Set.Set.schema(Int.schema), raw)
}

pub export fn decode_portfolio_json(raw: Text) -> Portfolio = {
  Json.decode_string(Portfolio.schema, raw)
}
`,
    );

    const b1 = runCmd(bin, ["build", "--js", "--no-cache", "--std-dir", pinnedStd, proj, "--out", out]);
    check(b1.status === 0, `§1 build failed:\n${b1.stdout}\n${b1.stderr}`);

    // Verify generated JS has ZERO Object.create(null) / new Array( in Map/Set boundary code
    // and emits map_boundary runtime ONCE (no duplicate const declarations!).
    const facJs = readFileSync(join(out, "App.WireMap.mjs"), "utf8");
    const intJs = readFileSync(join(out, "_internal/App.WireMap.mjs"), "utf8");
    check(facJs.includes("const _NativeMap = Map;"), "§1 facade must emit map_boundary runtime once");
    check(
      facJs.indexOf("const _NativeMap = Map;") === facJs.lastIndexOf("const _NativeMap = Map;"),
      "§1 facade must NOT duplicate map_boundary runtime across multiple export fns",
    );
    check(!facJs.includes("new Array("), "§1 facade must not emit new Array(");
    check(!intJs.includes("new Array("), "§1 internal JS must not emit new Array(");

    // =========================================================================
    // §2. `.d.ts` Projections (`ReadonlyMap<K, V>`, `ReadonlySet<K>`, 0 `any`)
    // =========================================================================
    const dts = readFileSync(join(out, "App.WireMap.d.ts"), "utf8");
    check(dts.includes("ReadonlyMap<number, string>"), `§2 .d.ts missing ReadonlyMap<number, string>:\n${dts}`);
    check(dts.includes("ReadonlyMap<string, ItemInput>"), `§2 .d.ts missing ReadonlyMap<string, ItemInput>`);
    check(dts.includes("ReadonlyMap<string, Item>"), `§2 .d.ts missing ReadonlyMap<string, Item>`);
    check(dts.includes("ReadonlySet<number>"), `§2 .d.ts missing ReadonlySet<number>`);
    check(dts.includes("ReadonlySet<string>"), `§2 .d.ts missing ReadonlySet<string>`);
    check(
      dts.includes("ReadonlyMap<number, ReadonlySet<string>>"),
      `§2 .d.ts missing nested ReadonlyMap<number, ReadonlySet<string>>`,
    );
    check(
      dts.includes('"Taut.Boundary.DuplicateKey"'),
      "§2 .d.ts BoundaryErrorKind missing Taut.Boundary.DuplicateKey",
    );
    check(!/\bany\b/.test(dts), "§2 .d.ts must contain zero `any` types");
    check(
      !dts.includes("Std.Core.Map.mjs") && !dts.includes("Std.Core.Set.mjs"),
      `§2 .d.ts must NOT emit spurious Map/Set imports:\n${dts}`,
    );

    // Import compiled module!
    const mod = await import(pathToFileURL(join(out, "App.WireMap.mjs")).href);

    // =========================================================================
    // §3. End-to-End `export fn` Facade Ingress & Egress
    // =========================================================================
    {
      // 3a. Map(Int, Text) round-trip + canonical ascending sort order
      const r1 = mod.map_int_text_add(
        new Map([
          [30, "thirty"],
          [10, "ten"],
        ]),
        20,
        "twenty",
      );
      check(r1.ok && r1.value instanceof Map, "§3a map_int_text_add returns native Map");
      check(
        JSON.stringify([...r1.value.entries()]) === JSON.stringify([[10, "ten"], [20, "twenty"], [30, "thirty"]]),
        `§3a canonical sorted entries failed: ${JSON.stringify([...r1.value.entries()])}`,
      );

      // Taut Map.get & Map.size work on ingress-constructed persistent BST
      const rLook = mod.map_int_text_lookup(r1.value, 20);
      check(
        rLook.ok && rLook.value.tag === "Some" && rLook.value.value === "twenty",
        `§3a Map.get on ingress map failed: ${JSON.stringify(rLook)}`,
      );
      const rMiss = mod.map_int_text_lookup(r1.value, 99);
      check(rMiss.ok && rMiss.value.tag === "None", "§3a Map.get miss returns None");
      const rSz = mod.map_int_text_size(r1.value);
      check(rSz.ok && rSz.value === 3, "§3a Map.size returns 3");

      // 3b. Map(Text, DomainStruct) valid + invariant rejections
      const validItem = { id: "sku-1", qty: 4, lo: 1, hi: 10 };
      const rItem = mod.map_text_item_echo(new Map([["b", validItem], ["a", { id: "sku-0", qty: 2, lo: 0, hi: 5 }]]));
      check(rItem.ok && rItem.value instanceof Map, "§3b map_text_item_echo ok");
      check(
        JSON.stringify([...rItem.value.keys()]) === JSON.stringify(["a", "b"]) &&
          rItem.value.get("b").qty === 4 &&
          Object.isFrozen(rItem.value.get("b")),
        "§3b sorted keys and deep-frozen struct values",
      );

      // Domain invariant violation inside Map value (odd qty = 5)
      const rBadDom = mod.map_text_item_echo(new Map([["k", { id: "sku-1", qty: 5, lo: 1, hi: 10 }]]));
      check(
        !rBadDom.ok && rBadDom.error.kind === "Taut.Boundary.InvariantViolation",
        `§3b odd EvenQty inside Map value must fail with InvariantViolation: ${JSON.stringify(rBadDom)}`,
      );
      // Opaque invariant violation inside Map value (empty TagId)
      const rBadOp = mod.map_text_item_echo(new Map([["k", { id: "", qty: 4, lo: 1, hi: 10 }]]));
      check(
        !rBadOp.ok && rBadOp.error.kind === "Taut.Boundary.InvariantViolation",
        `§3b empty TagId inside Map value must fail with InvariantViolation: ${JSON.stringify(rBadOp)}`,
      );
      // Struct cross-field invariant violation (lo > hi)
      const rBadSt = mod.map_text_item_echo(new Map([["k", { id: "sku-1", qty: 4, lo: 20, hi: 10 }]]));
      check(
        !rBadSt.ok && rBadSt.error.kind === "Taut.Boundary.InvariantViolation",
        `§3b lo > hi inside Map value must fail with InvariantViolation: ${JSON.stringify(rBadSt)}`,
      );

      // 3c. Set(Int) ingress -> Taut Set.insert / Set.contains / Set.size -> egress
      const rSet = mod.set_int_insert_and_check(new Set([30, 10]), 20);
      check(
        rSet.ok &&
          rSet.value[0] instanceof Set &&
          JSON.stringify([...rSet.value[0].values()]) === "[10,20,30]" &&
          rSet.value[1] === true &&
          rSet.value[2] === 3,
        `§3c set_int_insert_and_check failed`,
      );

      // 3d. Nested Map/Set inside structs, ADTs, and recursive trees
      const portIn = {
        name: "main",
        scores: new Map([["z", 1], ["a", 2]]),
        items: new Map([["first", validItem]]),
        tags: new Set(["beta", "alpha"]),
      };
      const rPort = mod.portfolio_roundtrip(portIn);
      check(
        rPort.ok &&
          rPort.value.scores instanceof Map &&
          JSON.stringify([...rPort.value.scores.entries()]) === JSON.stringify([["a", 2], ["z", 1]]) &&
          rPort.value.tags instanceof Set &&
          JSON.stringify([...rPort.value.tags.values()]) === JSON.stringify(["alpha", "beta"]) &&
          rPort.value.items.get("first").id === "sku-1",
        "§3d portfolio_roundtrip nested Map/Set inside struct",
      );

      const rPay = mod.payload_roundtrip({
        tag: "WithMap",
        value: new Map([
          [2, new Set(["y", "x"])],
          [1, new Set(["a"])],
        ]),
      });
      check(
        rPay.ok &&
          rPay.value.tag === "WithMap" &&
          rPay.value.value instanceof Map &&
          JSON.stringify([...rPay.value.value.keys()]) === "[1,2]" &&
          rPay.value.value.get(2) instanceof Set &&
          JSON.stringify([...rPay.value.value.get(2).values()]) === '["x","y"]',
        "§3d payload_roundtrip nested Map(Int, Set(Text)) inside ADT",
      );

      const rTree = mod.tree_roundtrip({
        tag: "Branch",
        value: new Map([
          ["right", { tag: "Leaf", value: 2 }],
          ["left", { tag: "Leaf", value: 1 }],
        ]),
      });
      check(
        rTree.ok &&
          rTree.value.tag === "Branch" &&
          rTree.value.value instanceof Map &&
          JSON.stringify([...rTree.value.value.keys()]) === '["left","right"]' &&
          rTree.value.value.get("left").value === 1,
        "§3d recursive ADT containing Map",
      );

      // 3e. Egress mutation isolation (cloned native Map/Set cannot corrupt Taut state)
      const sm1 = mod.get_seed_map().value;
      check(sm1 instanceof Map && sm1.size === 2, "§3e seed_map initial size 2");
      sm1.set(999, "hacked");
      sm1.delete(1);
      const sm2 = mod.get_seed_map().value;
      check(
        sm2 instanceof Map &&
          sm2.size === 2 &&
          sm2.get(1) === "one" &&
          !sm2.has(999),
        "§3e mutating returned Map must NOT corrupt Taut internal persistent state",
      );

      const ss1 = mod.get_seed_set().value;
      check(ss1 instanceof Set && ss1.size === 2, "§3e seed_set initial size 2");
      ss1.add(999);
      ss1.clear();
      const ss2 = mod.get_seed_set().value;
      check(
        ss2 instanceof Set && ss2.size === 2 && ss2.has(10) && ss2.has(20),
        "§3e mutating returned Set must NOT corrupt Taut internal persistent state",
      );
      check(mod.seed_map instanceof Map && mod.seed_map.get(1) === "one", "§3e pub let seed_map egressed as native Map");
      check(mod.seed_set instanceof Set && mod.seed_set.has(10), "§3e pub let seed_set egressed as native Set");

      // 3f. Secret values in Map on JS facade
      const rSecOk = mod.map_secret_echo(new Map([["k1", 42]]));
      check(
        rSecOk.ok && rSecOk.value instanceof Map && rSecOk.value.get("k1") === "[REDACTED]",
        "§3f Map(Text, Secret(Int)) egresses [REDACTED]",
      );
      const rSecBad = mod.map_secret_echo(new Map([["k1", "not-an-int"]]));
      check(
        !rSecBad.ok && rSecBad.error.details.redacted === true && !rSecBad.error.message.includes("not-an-int"),
        `§3f Map(Text, Secret(Int)) redacts error: ${JSON.stringify(rSecBad)}`,
      );
    }

    // =========================================================================
    // §4. Hostile JS Attacks Against Real Compiled `export fn` Facades
    // =========================================================================
    {
      // 4a. Proxy wrapping Map & Set (both pass-through and throwing traps)
      const mapProxy = new Proxy(new Map([[1, "a"]]), {});
      const rMapProxy = mod.map_int_text_size(mapProxy);
      check(
        !rMapProxy.ok && rMapProxy.error.kind === "Taut.Boundary.TypeMismatch",
        `§4a Proxy(Map) must be rejected: ${JSON.stringify(rMapProxy)}`,
      );

      const throwingMapProxy = new Proxy(new Map(), {
        get() {
          throw new Error("attacker-secret-leak");
        },
        getPrototypeOf() {
          throw new Error("attacker-proto-boom");
        },
      });
      const rThrowProxy = mod.map_int_text_size(throwingMapProxy);
      check(
        !rThrowProxy.ok &&
          rThrowProxy.error.kind === "Taut.Boundary.TypeMismatch" &&
          !rThrowProxy.error.message.includes("attacker"),
        "§4a throwing Proxy(Map) trapped cleanly without inspecting attacker error",
      );

      const setProxy = new Proxy(new Set([1, 2]), {});
      const rSetProxy = mod.set_int_insert_and_check(setProxy, 3);
      check(
        !rSetProxy.ok && rSetProxy.error.kind === "Taut.Boundary.TypeMismatch",
        `§4a Proxy(Set) must be rejected: ${JSON.stringify(rSetProxy)}`,
      );

      // 4b. Map & Set subclasses overriding entries()/values()/[Symbol.iterator]/size
      class EvilMap extends Map<number, string> {
        override get size() {
          return 0;
        }
        override entries() {
          return [[999, "spoofed"]][Symbol.iterator]() as MapIterator<[number, string]>;
        }
        override [Symbol.iterator]() {
          return this.entries();
        }
      }
      const rEvilMap = mod.map_int_text_size(new EvilMap([[1, "a"]]));
      check(
        !rEvilMap.ok && rEvilMap.error.kind === "Taut.Boundary.TypeMismatch",
        `§4b Map subclass must be rejected: ${JSON.stringify(rEvilMap)}`,
      );

      class EvilSet extends Set<number> {
        override get size() {
          return 0;
        }
        override values() {
          return [999][Symbol.iterator]() as SetIterator<number>;
        }
        override [Symbol.iterator]() {
          return this.values();
        }
      }
      const rEvilSet = mod.set_int_insert_and_check(new EvilSet([1]), 2);
      check(
        !rEvilSet.ok && rEvilSet.error.kind === "Taut.Boundary.TypeMismatch",
        `§4b Set subclass must be rejected: ${JSON.stringify(rEvilSet)}`,
      );

      // 4c. Plain objects / arrays / null rejected as Map / Set
      for (const bad of [null, undefined, 42, "str", [], { a: 1 }, new Set([1])]) {
        const r = mod.map_int_text_size(bad);
        check(!r.ok && r.error.kind === "Taut.Boundary.TypeMismatch", `§4c non-Map rejected`);
      }
      for (const bad of [null, undefined, 42, "str", [], { a: 1 }, new Map([[1, "a"]])]) {
        const r = mod.set_int_insert_and_check(bad, 1);
        check(!r.ok && r.error.kind === "Taut.Boundary.TypeMismatch", `§4c non-Set rejected`);
      }

      // 4d. Structurally duplicate struct keys in Map & Set -> Taut.Boundary.DuplicateKey
      const dupMap = new Map([
        [{ a: 1, b: "k" }, 10],
        [{ a: 2, b: "m" }, 20],
        [{ a: 1, b: "k" }, 30], // distinct JS object identity, structurally duplicate!
      ]);
      const rDupMap = mod.map_struct_key_sum(dupMap);
      check(
        !rDupMap.ok && rDupMap.error.kind === "Taut.Boundary.DuplicateKey",
        `§4d structurally duplicate struct key in Map must fail with DuplicateKey: ${JSON.stringify(rDupMap)}`,
      );

      const distinctMap = new Map([
        [{ a: 2, b: "z" }, 20],
        [{ a: 1, b: "a" }, 10],
      ]);
      const rDistinct = mod.map_struct_key_echo(distinctMap);
      check(
        rDistinct.ok &&
          rDistinct.value instanceof Map &&
          JSON.stringify([...rDistinct.value.entries()]) === JSON.stringify([[{ a: 1, b: "a" }, 10], [{ a: 2, b: "z" }, 20]]),
        "§4d distinct struct keys sorted canonically",
      );

      const dupSet = new Set([
        { a: 7, b: "dup" },
        { a: 7, b: "dup" },
      ]);
      const rDupSet = mod.set_struct_key_echo(dupSet);
      check(
        !rDupSet.ok && rDupSet.error.kind === "Taut.Boundary.DuplicateKey",
        `§4d structurally duplicate struct key in Set must fail with DuplicateKey: ${JSON.stringify(rDupSet)}`,
      );

      // 4e. Object.prototype pollution & Map.prototype/Set.prototype/Array.prototype tampering AFTER load
      const origMapEntries = Map.prototype.entries;
      const origSetValues = Set.prototype.values;
      const origArrSort = Array.prototype.sort;
      try {
        (Object.prototype as Record<string, unknown>).__taut_polluted = 12345;
        Map.prototype.entries = () => {
          throw new Error("tampered Map.prototype.entries");
        };
        Set.prototype.values = () => {
          throw new Error("tampered Set.prototype.values");
        };
        Array.prototype.sort = () => {
          throw new Error("tampered Array.prototype.sort");
        };

        const rPollutedMap = mod.map_int_text_add(new Map([[2, "b"], [1, "a"]]), 3, "c");
        check(
          rPollutedMap.ok && rPollutedMap.value instanceof Map && rPollutedMap.value.size === 3,
          `§4e captured intrinsics survive Map.prototype/Array.prototype/Object.prototype tampering: ${JSON.stringify(rPollutedMap)}`,
        );

        const rPollutedSet = mod.set_int_insert_and_check(new Set([5, 1]), 3);
        check(
          rPollutedSet.ok && rPollutedSet.value[0] instanceof Set && rPollutedSet.value[2] === 3,
          "§4e captured intrinsics survive Set.prototype/Array.prototype/Object.prototype tampering",
        );
      } finally {
        delete (Object.prototype as Record<string, unknown>).__taut_polluted;
        Map.prototype.entries = origMapEntries;
        Set.prototype.values = origSetValues;
        Array.prototype.sort = origArrSort;
      }

      // 4f. Boundary caps: depth > 32 & node count > 250,000
      let deepTree: unknown = { tag: "Leaf", value: 1 };
      for (let i = 0; i < 34; i++) {
        deepTree = { tag: "Branch", value: new Map([["n", deepTree]]) };
      }
      const rDeep = mod.tree_roundtrip(deepTree);
      check(
        !rDeep.ok && rDeep.error.kind === "Taut.Boundary.DepthLimitExceeded",
        `§4f depth > 32 must fail with DepthLimitExceeded: ${JSON.stringify(rDeep)}`,
      );

      const bigMap = new Map<number, string>();
      for (let i = 0; i < 126_000; i++) bigMap.set(i, "x");
      const rBig = mod.map_int_text_size(bigMap);
      check(
        !rBig.ok && rBig.error.kind === "Taut.Boundary.NodeLimitExceeded",
        `§4f Map exceeding 250k node cap must fail with NodeLimitExceeded: ${JSON.stringify(rBig)}`,
      );
    }

    // =========================================================================
    // §5. `<Type>.schema` JSON Wire Codecs & `Json.decode_string` Round-Trip
    // =========================================================================
    {
      const mapSc = mod.get_map_text_int_schema().value;
      const setIntSc = mod.get_set_int_schema().value;
      const setTextSc = mod.get_set_text_schema().value;
      const mapStructSc = mod.get_map_struct_schema().value;
      const portSc = mod.get_portfolio_schema().value;
      const treeSc = mod.get_tree_schema().value;
      const cfgSc = mod.get_secret_cfg_schema().value;

      // 5a. Map(Text, Int) schema round-trip INCLUDING __proto__/constructor/toString keys!
      const protoPayload = [
        ["toString", 3],
        ["__proto__", 1],
        ["constructor", 2],
        ["hasOwnProperty", 4],
        ["alpha", 0],
      ];
      const dProto = mapSc._decode(protoPayload);
      check(dProto.ok, `§5a __proto__/constructor/toString Map decode ok: ${JSON.stringify(dProto)}`);
      const eProto = mapSc._encode(dProto.value);
      check(
        JSON.stringify(eProto) ===
          JSON.stringify([
            ["__proto__", 1],
            ["alpha", 0],
            ["constructor", 2],
            ["hasOwnProperty", 4],
            ["toString", 3],
          ]),
        `§5a canonical sorted wire pairs with __proto__: ${JSON.stringify(eProto)}`,
      );
      check(({} as Record<string, unknown>).polluted === undefined, "§5a zero prototype pollution");

      // Also verify `_encode` works directly on native JS Map (egress output!)
      const eNativeMap = mapSc._encode(new Map([["z", 9], ["__proto__", 1], ["a", 2]]));
      check(
        JSON.stringify(eNativeMap) === JSON.stringify([["__proto__", 1], ["a", 2], ["z", 9]]),
        `§5a _encode accepts native JS Map and sorts canonically: ${JSON.stringify(eNativeMap)}`,
      );

      // End-to-end Json.decode_string inside Taut for Map(Text, Int) with __proto__!
      const jMapRes = mod.decode_map_json(JSON.stringify([["__proto__", 7], ["constructor", 8], ["a", 1]]));
      check(
        jMapRes.ok &&
          jMapRes.value instanceof Map &&
          jMapRes.value.get("__proto__") === 7 &&
          jMapRes.value.get("constructor") === 8 &&
          jMapRes.value.get("a") === 1,
        "§5a Json.decode_string(Map.Map.schema(...)) with __proto__/constructor keys",
      );

      // 5b. Set(Int) & Set(Text) schema round-trip (including __proto__!)
      const dSet = setIntSc._decode([30, 10, 20]);
      check(dSet.ok, "§5b Set(Int) schema decode ok");
      check(JSON.stringify(setIntSc._encode(dSet.value)) === "[10,20,30]", "§5b Set(Int) sorted wire array");
      check(JSON.stringify(setIntSc._encode(new Set([5, 1, 3]))) === "[1,3,5]", "§5b Set(Int) _encode native JS Set");

      const dSetProto = setTextSc._decode(["toString", "__proto__", "constructor"]);
      check(
        dSetProto.ok &&
          JSON.stringify(setTextSc._encode(dSetProto.value)) === JSON.stringify(["__proto__", "constructor", "toString"]),
        "§5b Set(Text) with __proto__/constructor/toString round-trip",
      );

      const jSetRes = mod.decode_set_json("[9, 3, 6]");
      check(
        jSetRes.ok && jSetRes.value instanceof Set && JSON.stringify([...jSetRes.value.values()]) === "[3,6,9]",
        "§5b Json.decode_string(Set.Set.schema(Int.schema))",
      );

      // 5c. Portfolio struct containing Map + DomainStruct + Set via schema & Json.decode_string
      const portWire = {
        name: "desk",
        scores: [["b", 2], ["a", 1]],
        items: [["k1", { id: "id-1", qty: 6, lo: 1, hi: 5 }]],
        tags: ["z", "__proto__", "a"],
      };
      const dPort = portSc._decode(portWire);
      check(dPort.ok, `§5c Portfolio.schema._decode ok: ${JSON.stringify(dPort)}`);
      const ePort = portSc._encode(dPort.value);
      check(
        ePort.name === "desk" &&
          JSON.stringify(ePort.scores) === JSON.stringify([["a", 1], ["b", 2]]) &&
          JSON.stringify(ePort.tags) === JSON.stringify(["__proto__", "a", "z"]),
        `§5c Portfolio.schema._encode canonical round-trip: ${JSON.stringify(ePort)}`,
      );

      const jPortRes = mod.decode_portfolio_json(JSON.stringify(portWire));
      check(
        jPortRes.ok &&
          jPortRes.value.scores instanceof Map &&
          jPortRes.value.tags instanceof Set &&
          jPortRes.value.tags.has("__proto__") &&
          jPortRes.value.items.get("k1").qty === 6,
        "§5c Json.decode_string(Portfolio.schema) end-to-end",
      );

      // 5d. Negative decode tests on Map & Set wire schemas
      // Non-array (JSON object instead of sorted [k, v] pairs)
      const dObj = mapSc._decode({ a: 1 });
      check(!dObj.ok && dObj.errors[0].kind === "Taut.Boundary.TypeMismatch", "§5d object rejected for Map wire");

      // Bad tuple arity
      const dBadLen = mapSc._decode([["a"]]);
      check(!dBadLen.ok && dBadLen.errors[0].kind === "Taut.Boundary.TypeMismatch", "§5d 1-tuple rejected for Map wire");
      const dBadLen3 = mapSc._decode([["a", 1, 2]]);
      check(!dBadLen3.ok && dBadLen3.errors[0].kind === "Taut.Boundary.TypeMismatch", "§5d 3-tuple rejected for Map wire");

      // Sparse array holes
      // eslint-disable-next-line no-sparse-arrays
      const sparseMap = [, ["a", 1]];
      const dSparseM = mapSc._decode(sparseMap);
      check(!dSparseM.ok && dSparseM.errors[0].kind === "Taut.Boundary.SparseArray", "§5d sparse Map array rejected");
      // eslint-disable-next-line no-sparse-arrays
      const sparseSet = [1, , 3];
      const dSparseS = setIntSc._decode(sparseSet);
      check(!dSparseS.ok && dSparseS.errors[0].kind === "Taut.Boundary.SparseArray", "§5d sparse Set array rejected");

      // Duplicate keys (primitive & structural struct keys)
      const dDupM = mapSc._decode([["a", 1], ["b", 2], ["a", 3]]);
      check(
        !dDupM.ok && dDupM.errors.some((e: { kind: string }) => e.kind === "Taut.Boundary.DuplicateKey"),
        `§5d duplicate Map wire key rejected: ${JSON.stringify(dDupM)}`,
      );
      const dDupS = setIntSc._decode([1, 2, 1]);
      check(
        !dDupS.ok && dDupS.errors.some((e: { kind: string }) => e.kind === "Taut.Boundary.DuplicateKey"),
        "§5d duplicate Set wire key rejected",
      );
      const dDupStruct = mapStructSc._decode([
        [{ a: 1, b: "x" }, { id: "i1", qty: 4, lo: 1, hi: 2 }],
        [{ a: 1, b: "x" }, { id: "i2", qty: 6, lo: 1, hi: 2 }],
      ]);
      check(
        !dDupStruct.ok && dDupStruct.errors.some((e: { kind: string }) => e.kind === "Taut.Boundary.DuplicateKey"),
        `§5d structurally duplicate struct key in Map wire rejected: ${JSON.stringify(dDupStruct)}`,
      );

      // Domain & struct invariant violation inside Map wire value
      const dInvM = mapStructSc._decode([
        [{ a: 1, b: "x" }, { id: "i1", qty: 5, lo: 1, hi: 2 }], // odd EvenQty!
      ]);
      check(
        !dInvM.ok && dInvM.errors.some((e: { kind: string }) => e.kind === "Taut.Boundary.InvariantViolation"),
        `§5d domain invariant violation in Map wire value rejected: ${JSON.stringify(dInvM)}`,
      );

      // Json.decode_string traps on duplicate key in Map JSON
      let dupTrapped = false;
      try {
        mod.decode_map_json('[["a", 1], ["a", 2]]');
      } catch (e: unknown) {
        dupTrapped = (e as { kind?: string })?.kind === "JsonDecodeError";
      }
      check(dupTrapped, "§5d Json.decode_string traps on duplicate Map key");

      // Depth > 32 in wire Map schema
      let deepWire: unknown = { tag: "Leaf", value: 1 };
      for (let i = 0; i < 34; i++) {
        deepWire = { tag: "Branch", value: [["n", deepWire]] };
      }
      const dDeepWire = treeSc._decode(deepWire);
      check(
        !dDeepWire.ok && dDeepWire.errors.some((e: { kind: string }) => e.kind === "Taut.Boundary.DepthLimitExceeded"),
        "§5d wire Map depth > 32 rejected",
      );

      // 5e. ConfigSchema(SecretCfg) allows Map(Text, Secret(Text)) decode-only with redaction!
      check(cfgSc._mode === "config_decode", "§5e ConfigSchema mode is config_decode");
      const dCfgOk = cfgSc._decode({ name: "prod", tokens: [["api", "sk-secret"]] });
      check(dCfgOk.ok, "§5e ConfigSchema decodes Map(Text, Secret(Text))");
      const dCfgBad = cfgSc._decode({ name: "prod", tokens: [["api", 12345]] });
      check(
        !dCfgBad.ok && dCfgBad.errors[0].message.includes("redacted"),
        `§5e ConfigSchema redacts Secret value error inside Map: ${JSON.stringify(dCfgBad)}`,
      );
      let cfgEncThrew = false;
      try {
        cfgSc._encode(dCfgOk.value);
      } catch (e: unknown) {
        cfgEncThrew = (e as { kind?: string })?.kind === "ConfigSchemaEncodeForbidden";
      }
      check(cfgEncThrew, "§5e ConfigSchema._encode throws ConfigSchemaEncodeForbidden");
    }

    // =========================================================================
    // §6. Compile-Time Rejections: `Secret` & Trusted Sinks inside `Map`/`Set`
    // =========================================================================
    {
      const negCases: Array<{ name: string; body: string; expectCode: string }> = [
        {
          name: "SecretValInMapSchema",
          body: `pub struct Bad { m: Map.Map(Text, Secret(Int)) }\npub export fn s() -> Schema(Bad) = Bad.schema`,
          expectCode: "SecretInSchema",
        },
        {
          name: "SecretKeyInMapSchema",
          body: `pub struct Bad { m: Map.Map(Secret(Text), Int) }\npub export fn s() -> Schema(Bad) = Bad.schema`,
          expectCode: "SecretInSchema",
        },
        {
          name: "SecretInSetSchema",
          body: `pub struct Bad { s: Set.Set(Secret(Text)) }\npub export fn f() -> Schema(Bad) = Bad.schema`,
          expectCode: "SecretInSchema",
        },
        {
          name: "SecretKeyInConfigSchemaMap",
          body: `pub struct Bad { m: Map.Map(Secret(Text), Int) }\npub export fn f() -> ConfigSchema(Bad) = ConfigSchema(Bad)`,
          expectCode: "SecretInSchema",
        },
        {
          name: "StaticTextInMapSchema",
          body: `pub struct Bad { m: Map.Map(Text, StaticText) }\npub fn f() -> Unit = { let _ = Bad.schema\n () }`,
          expectCode: "SchemaForbiddenType",
        },
        {
          name: "StaticTextInSetSchema",
          body: `pub struct Bad { s: Set.Set(StaticText) }\npub fn f() -> Unit = { let _ = Bad.schema\n () }`,
          expectCode: "SchemaForbiddenType",
        },
        {
          name: "AuthPrincipalInMapSchema",
          body: `pub struct AuthPrincipal { sub: Text }\npub struct Bad { m: Map.Map(Text, AuthPrincipal) }\npub fn f() -> Unit = { let _ = Bad.schema\n () }`,
          expectCode: "SchemaForbiddenType",
        },
        {
          name: "UrlInSetSchema",
          body: `pub struct Bad { s: Set.Set(Url) }\npub fn f() -> Unit = { let _ = Bad.schema\n () }`,
          expectCode: "SchemaForbiddenType",
        },
      ];

      for (const nc of negCases) {
        const np = mkTmp(`taut_p6b_neg_${nc.name}_`);
        stageStdCollections(np);
        writeProjFile(
          np,
          `src/App/${nc.name}.tt`,
          `module App.${nc.name}\nlevel L1\nrealm shared\nimport Std.Core.Map\nimport Std.Core.Set\n\n${nc.body}\n`,
        );
        const r = runCmd(bin, ["check", "--std-dir", pinnedStd, np]);
        const combined = `${r.stdout}\n${r.stderr}`;
        check(
          r.status !== 0 && combined.includes(nc.expectCode),
          `§6 ${nc.name}: expected compile error ${nc.expectCode}, got status=${r.status}:\n${combined}`,
        );
      }
    }

    // =========================================================================
    // §7. Strict 0 B Overhead Check on Non-Map/Set Modules
    // =========================================================================
    {
      const pureProj = mkTmp("taut_p6b_pure_zero_");
      const pureOut = join(pureProj, "dist");
      writeProjFile(
        pureProj,
        "src/App/PureMath.tt",
        `module App.PureMath
level L1
realm shared

pub struct Pair {
  x: Int,
  y: Int,
}

pub export fn add(a: Int, b: Int) -> Int = a + b
pub export fn make_pair(x: Int, y: Int) -> Pair = Pair { x: x, y: y }
pub export fn get_pair_schema() -> Schema(Pair) = Pair.schema
`,
      );
      const bp = runCmd(bin, ["build", "--js", "--no-cache", "--std-dir", pinnedStd, pureProj, "--out", pureOut]);
      check(bp.status === 0, `§7 pure build failed:\n${bp.stdout}\n${bp.stderr}`);

      const pureFac = readFileSync(join(pureOut, "App.PureMath.mjs"), "utf8");
      const pureInt = readFileSync(join(pureOut, "_internal/App.PureMath.mjs"), "utf8");
      const pureDts = readFileSync(join(pureOut, "App.PureMath.d.ts"), "utf8");

      for (const sym of [
        "_NativeMap",
        "_NativeSet",
        "_MapProto",
        "_SetProto",
        "_mbIngressMap",
        "_mbIngressSet",
        "_mbEgressMap",
        "_mbEgressSet",
        "_scMb$$",
        "_jmbEntries",
      ]) {
        check(!pureFac.includes(sym), `§7 0 B overhead violated: App.PureMath.mjs contains ${sym}`);
        check(!pureInt.includes(sym), `§7 0 B overhead violated: _internal/App.PureMath.mjs contains ${sym}`);
      }
      check(!pureDts.includes("ReadonlyMap") && !pureDts.includes("ReadonlySet"), "§7 pure .d.ts has no Map/Set refs");
    }

    console.log(`PASS [${engine}]: diff_phase6b_map_wire (${checks} checks)`);
  } finally {
    for (const d of tmpDirs) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
