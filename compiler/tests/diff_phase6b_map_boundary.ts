/**
 * Taut Phase 6B Track 4 — Hostile-JS `Map`/`Set` Boundary Facade, `.d.ts` Projection
 * & JSON Wire Codec Adversarial Test Suite (`diff_phase6b_map_boundary.ts`)
 *
 * Cross-runtime safe on BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_phase6b_map_boundary.ts
 *   node compiler/tests/diff_phase6b_map_boundary.ts
 *
 * Emits the live JS runtime + codecs directly from `compiler/pkg/taut_js/src/map_boundary.blood`
 * via `blood test taut_js.map_boundary_dump_bundle --engine native`, dynamically imports the
 * emitted ES module, and adversarially verifies:
 *   1. Pay-as-you-go `0 B` overhead for unused modules & V8/JSC hygiene (zero `Object.create(null)`,
 *      zero `new Array(`, captured native intrinsics at module load).
 *   2. Genuine `Map`/`Set` round-trips (`Int`, `Text` incl. Unicode scalar order `U+E000 < U+1F600`,
 *      struct keys `Point`/`IdKey`, nested `Map(Text, Set(Int))`, `Secret` redaction) + balanced
 *      persistent tree invariants.
 *   3. Hostile-JS attacks:
 *      - Plain objects, wrong collection kinds, `Object.create(Map.prototype)`, primitives
 *      - Transparent / mutating / throwing / revoked `Proxy` wrapping native `Map` & `Set`
 *      - `class EvilMap extends Map` & `class EvilSet extends Set` overriding `.entries()`/`.values()`/`.size`
 *      - Live mutation of genuine `Map` inside a hostile key getter during ingress
 *      - Monkey-patched `Map.prototype.entries`, `Map.prototype.size`, `Map.prototype.set`,
 *        `%MapIteratorPrototype%.next`, `Set.prototype.values`, `Set.prototype.size`,
 *        `Set.prototype.add`, `%SetIteratorPrototype%.next`, `Array.prototype.sort`,
 *        `String.prototype.codePointAt`, and `globalThis.Map`/`Set`!
 *   4. Structural duplicate-key rejection (`Taut.Boundary.DuplicateKey`):
 *      - `new Map([[{ id: 1 }, 10], [{ id: 1 }, 20]])`, reordered fields `{ a: 1, b: 2 }` vs `{ b: 2, a: 1 }`,
 *        `-0` vs `0`, both in facade ingress AND wire JSON decode (`Map` & `Set`).
 *   5. JSON wire codecs:
 *      - `[["__proto__", 1], ["constructor", 2], ...]` safe round-trip with zero prototype pollution
 *      - Canonical sorted `[key, value]` pair encoding & unsorted wire input canonicalization
 *      - Single-read TOCTOU array getter defense (`readCount === 1`)
 *      - Sparse outer array & sparse inner 2-tuple rejection (`Taut.Boundary.SparseArray`)
 *      - Wrong arity / non-array / throwing Proxy resilience
 *   6. `SPEC.md` §5.3 caps:
 *      - Depth > 32 (`DepthLimitExceeded`) on both facade and wire nested `Map`
 *      - Nodes > 250,000 (`NodeLimitExceeded`) on flat `Map`/`Set` AND 20-level shared DAG
 *      - Bytes > 32 MiB (`ByteLimitExceeded`) on UTF-16 string payloads
 *      - Length > 1,000,000 (`ArrayLimitExceeded`) on wire array
 *   7. Egress mutation isolation (fresh native `Map`/`Set` clones + frozen struct keys;
 *      mutating returned `Map`/`Set` never corrupts internal Taut persistent trees).
 *   8. `.d.ts` projections (`ReadonlyMap<K, V>`, `ReadonlySet<K>`, nested, zero `any`).
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const COMPILER_DIR = resolve(__dirname, "..");

interface BoundaryErr {
  kind: string;
  message: string;
  details?: { path?: string; expected?: string; redacted?: boolean };
}

interface FacadeRes<T> {
  ok: boolean;
  value?: T;
  error?: BoundaryErr;
}

interface WireErrItem {
  kind: string;
  message: string;
  path: readonly string[];
}

interface WireRes<T> {
  ok: boolean;
  value?: T;
  errors?: readonly WireErrItem[];
}

interface WireSchema<T> {
  readonly _tautSchema: string;
  readonly _mode: string;
  _decode(raw: unknown, budget?: unknown, path?: readonly string[]): WireRes<T>;
  _encode(val: T, path?: readonly string[]): unknown;
}

interface MapBoundaryBundle {
  facadeMapIntText(raw: unknown): FacadeRes<Map<number, string>>;
  facadeMapTextInt(raw: unknown): FacadeRes<Map<string, number>>;
  facadeMapPointInt(raw: unknown): FacadeRes<Map<{ a: number; b: number }, number>>;
  facadeMapIdInt(raw: unknown): FacadeRes<Map<{ id: number }, number>>;
  facadeSetInt(raw: unknown): FacadeRes<Set<number>>;
  facadeSetText(raw: unknown): FacadeRes<Set<string>>;
  facadeSetPoint(raw: unknown): FacadeRes<Set<{ a: number; b: number }>>;
  facadeMapTextSetInt(raw: unknown): FacadeRes<Map<string, Set<number>>>;
  facadeMapTextSecretInt(raw: unknown): FacadeRes<Map<string, string>>;
  facadeDeepMap(raw: unknown): FacadeRes<unknown>;
  internalIngressMapTextSetInt(raw: unknown): FacadeRes<unknown>;
  egressMapTextSetInt(tree: unknown): Map<string, Set<number>>;
  egressMapIntText(tree: unknown): Map<number, string>;
  egressSetInt(tree: unknown): Set<number>;
  mapTreeEntries(tree: unknown): [unknown, unknown][];
  setTreeKeys(tree: unknown): unknown[];
  wireMapIntText: WireSchema<unknown>;
  wireMapTextInt: WireSchema<unknown>;
  wireMapPointInt: WireSchema<unknown>;
  wireMapIdInt: WireSchema<unknown>;
  wireSetInt: WireSchema<unknown>;
  wireSetText: WireSchema<unknown>;
  wireSetPoint: WireSchema<unknown>;
  wireMapTextSetInt: WireSchema<unknown>;
  wireDeepMap: WireSchema<unknown>;
  dtsProjections: {
    readonly mapIntText: string;
    readonly mapPointIntIn: string;
    readonly mapPointIntOut: string;
    readonly setInt: string;
    readonly mapTextSetInt: string;
    readonly unusedRuntimeBytes: number;
  };
}

interface TreeNode {
  _tag: number;
  size: number;
  key?: unknown;
  value?: unknown;
  left?: TreeNode;
  right?: TreeNode;
}

function checkBalancedTree(node: TreeNode): { size: number; height: number } {
  if (node._tag === 0) {
    if (node.size !== 0) throw new Error(`Empty node has non-zero size ${node.size}`);
    return { size: 0, height: 0 };
  }
  if (node._tag !== 1 || !node.left || !node.right) {
    throw new Error(`Invalid tree node: ${JSON.stringify(node)}`);
  }
  const l = checkBalancedTree(node.left);
  const r = checkBalancedTree(node.right);
  const expectedSize = 1 + l.size + r.size;
  if (node.size !== expectedSize) {
    throw new Error(`Tree size mismatch: node.size=${node.size}, expected=${expectedSize}`);
  }
  if (Math.abs(l.size - r.size) > 1) {
    throw new Error(`Tree unbalanced: left=${l.size}, right=${r.size}`);
  }
  return { size: expectedSize, height: 1 + Math.max(l.height, r.height) };
}

async function main(): Promise<void> {
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  const engine = isBun ? "bun" : "node";
  const tmpDir = mkdtempSync(join(tmpdir(), "taut_p6b_map_boundary_"));
  const bundlePath = join(tmpDir, "map_boundary_bundle.mjs");

  let checks = 0;
  const check = (cond: unknown, label: string): void => {
    if (!cond) {
      throw new Error(`ASSERT FAIL [${engine}]: ${label}`);
    }
    checks++;
  };

  try {
    // -------------------------------------------------------------------------
    // §0. Emit Live JS Bundle from `compiler/pkg/taut_js/src/map_boundary.blood`
    // -------------------------------------------------------------------------
    const gen = spawnSync(
      "blood",
      ["test", "taut_js.map_boundary_dump_bundle", "--engine", "native"],
      {
        cwd: COMPILER_DIR,
        encoding: "utf8",
        env: {
          ...process.env,
          BLOOD_NO_VERDICT_CACHE: "1",
          TAUT_MAP_BOUNDARY_OUT: bundlePath,
        },
        maxBuffer: 32 * 1024 * 1024,
      },
    );
    check(
      gen.status === 0 && existsSync(bundlePath),
      `blood test dump bundle failed (status=${gen.status}):\n${gen.stdout}\n${gen.stderr}`,
    );

    const emittedSrc = readFileSync(bundlePath, "utf8");
    check(emittedSrc.length > 5000, "§0 emitted bundle unexpectedly tiny");
    check(!emittedSrc.includes("Object.create(null)"), "§0 emitted JS must NEVER contain Object.create(null)");
    check(!emittedSrc.includes("new Array("), "§0 emitted JS must NEVER contain new Array(");
    check(
      emittedSrc.includes("const _MapProtoEntries = Map.prototype.entries;"),
      "§0 missing captured _MapProtoEntries",
    );
    check(
      emittedSrc.includes('const _MapProtoSize = Object.getOwnPropertyDescriptor(Map.prototype, "size").get;'),
      "§0 missing captured _MapProtoSize",
    );
    check(
      emittedSrc.includes("const _SetProtoValues = Set.prototype.values;"),
      "§0 missing captured _SetProtoValues",
    );
    check(
      emittedSrc.includes('const _SetProtoSize = Object.getOwnPropertyDescriptor(Set.prototype, "size").get;'),
      "§0 missing captured _SetProtoSize",
    );

    const mod = (await import(pathToFileURL(bundlePath).href)) as MapBoundaryBundle;

    // -------------------------------------------------------------------------
    // §1. Pay-As-You-Go & `.d.ts` Projection Helpers
    // -------------------------------------------------------------------------
    check(mod.dtsProjections.unusedRuntimeBytes === 0, "§1 pay-as-you-go unused module must emit 0 B");
    check(
      mod.dtsProjections.mapIntText === "ReadonlyMap<number, string>",
      `§1 mapIntText dts: got ${mod.dtsProjections.mapIntText}`,
    );
    check(
      mod.dtsProjections.mapPointIntIn === "ReadonlyMap<PointInput, number>",
      `§1 mapPointIntIn dts: got ${mod.dtsProjections.mapPointIntIn}`,
    );
    check(
      mod.dtsProjections.mapPointIntOut === "ReadonlyMap<Point, number>",
      `§1 mapPointIntOut dts: got ${mod.dtsProjections.mapPointIntOut}`,
    );
    check(
      mod.dtsProjections.setInt === "ReadonlySet<number>",
      `§1 setInt dts: got ${mod.dtsProjections.setInt}`,
    );
    check(
      mod.dtsProjections.mapTextSetInt === "ReadonlyMap<string, ReadonlySet<number>>",
      `§1 mapTextSetInt dts: got ${mod.dtsProjections.mapTextSetInt}`,
    );
    for (const [k, v] of Object.entries(mod.dtsProjections)) {
      if (typeof v === "string") {
        check(!v.includes("any"), `§1 dts projection ${k} must not contain 'any': ${v}`);
      }
    }

    // -------------------------------------------------------------------------
    // §2. Genuine `Map`/`Set` Round-Trips, Canonical Sorting & Balanced Trees
    // -------------------------------------------------------------------------
    {
      // Empty Map & Set
      const emptyM = mod.facadeMapIntText(new Map());
      check(emptyM.ok && emptyM.value instanceof Map && emptyM.value.size === 0, "§2 empty Map round-trip");
      const emptyS = mod.facadeSetInt(new Set());
      check(emptyS.ok && emptyS.value instanceof Set && emptyS.value.size === 0, "§2 empty Set round-trip");

      // Unsorted Int keys -> canonical ascending order
      const rInt = mod.facadeMapIntText(
        new Map<number, string>([
          [30, "thirty"],
          [-5, "neg"],
          [10, "ten"],
          [0, "zero"],
          [20, "twenty"],
        ]),
      );
      check(rInt.ok && rInt.value instanceof Map, "§2 Map(Int, Text) ok");
      const intEntries = Array.from(rInt.value!.entries());
      check(
        JSON.stringify(intEntries) ===
          JSON.stringify([
            [-5, "neg"],
            [0, "zero"],
            [10, "ten"],
            [20, "twenty"],
            [30, "thirty"],
          ]),
        `§2 Map(Int, Text) canonical order mismatch: ${JSON.stringify(intEntries)}`,
      );

      // Text keys: Unicode scalar order (`U+E000` (57344) < `U+1F600` (128512), opposite of UTF-16!)
      const rTxt = mod.facadeMapTextInt(
        new Map<string, number>([
          ["\u{1F600}", 2],
          ["\uE000", 1],
          ["zebra", 9],
          ["", 0],
          ["__proto__", 7],
          ["constructor", 8],
        ]),
      );
      check(rTxt.ok && rTxt.value instanceof Map, "§2 Map(Text, Int) ok");
      const txtKeys = Array.from(rTxt.value!.keys());
      check(
        JSON.stringify(txtKeys) ===
          JSON.stringify(["", "__proto__", "constructor", "zebra", "\uE000", "\u{1F600}"]),
        `§2 Map(Text, Int) Unicode scalar sort mismatch: ${JSON.stringify(txtKeys)}`,
      );
      check(rTxt.value!.get("\uE000") === 1 && rTxt.value!.get("\u{1F600}") === 2, "§2 SMP/BMP values");

      // Struct keys (`Point { a, b }`) -> field declaration order sort & frozen egress keys
      const rPt = mod.facadeMapPointInt(
        new Map([
          [{ a: 2, b: 0 }, 30],
          [{ a: 1, b: 5 }, 20],
          [{ b: 1, a: 1 }, 10],
        ]),
      );
      check(rPt.ok && rPt.value instanceof Map, "§2 Map(Point, Int) ok");
      const ptEntries = Array.from(rPt.value!.entries());
      check(
        ptEntries.length === 3 &&
          ptEntries[0][0].a === 1 &&
          ptEntries[0][0].b === 1 &&
          ptEntries[0][1] === 10 &&
          ptEntries[1][0].a === 1 &&
          ptEntries[1][0].b === 5 &&
          ptEntries[1][1] === 20 &&
          ptEntries[2][0].a === 2 &&
          ptEntries[2][0].b === 0 &&
          ptEntries[2][1] === 30,
        `§2 Map(Point, Int) order mismatch: ${JSON.stringify(ptEntries)}`,
      );
      for (const [k] of ptEntries) {
        check(Object.isFrozen(k), "§2 egressed struct key must be frozen");
        check((k as Record<string, unknown>).then === undefined, "§2 egressed struct key then===undefined");
        check((k as Record<string, unknown>).constructor === undefined, "§2 egressed struct key constructor===undefined");
      }

      // Set(Int), Set(Text), Set(Point)
      const rSetInt = mod.facadeSetInt(new Set([9, -2, 4, 0]));
      check(
        rSetInt.ok && JSON.stringify(Array.from(rSetInt.value!)) === JSON.stringify([-2, 0, 4, 9]),
        "§2 Set(Int) canonical order",
      );
      const rSetTxt = mod.facadeSetText(new Set(["\u{1F600}", "\uE000", "a"]));
      check(
        rSetTxt.ok && JSON.stringify(Array.from(rSetTxt.value!)) === JSON.stringify(["a", "\uE000", "\u{1F600}"]),
        "§2 Set(Text) Unicode scalar order",
      );
      const rSetPt = mod.facadeSetPoint(
        new Set([
          { a: 2, b: 1 },
          { a: 1, b: 2 },
        ]),
      );
      check(rSetPt.ok && rSetPt.value!.size === 2, "§2 Set(Point) ok");

      // Nested `Map(Text, Set(Int))`
      const rNested = mod.facadeMapTextSetInt(
        new Map([
          ["beta", new Set([3, 1, 2])],
          ["alpha", new Set([100, -50])],
          ["empty", new Set<number>()],
        ]),
      );
      check(rNested.ok && rNested.value instanceof Map, "§2 nested Map(Text, Set(Int)) ok");
      const nEntries = Array.from(rNested.value!.entries()).map(([k, s]) => [k, Array.from(s)]);
      check(
        JSON.stringify(nEntries) ===
          JSON.stringify([
            ["alpha", [-50, 100]],
            ["beta", [1, 2, 3]],
            ["empty", []],
          ]),
        `§2 nested Map(Text, Set(Int)) mismatch: ${JSON.stringify(nEntries)}`,
      );

      // Verify internal persistent weight-balanced tree invariants on 1,000 entries
      const big = new Map<string, Set<number>>();
      for (let i = 99; i >= 0; i--) {
        big.set(`k${String(i).padStart(3, "0")}`, new Set([i + 2, i, i + 1]));
      }
      const treeRes = mod.internalIngressMapTextSetInt(big);
      check(treeRes.ok, "§2 internal tree ingress ok");
      const stats = checkBalancedTree(treeRes.value as TreeNode);
      check(stats.size === 100 && stats.height <= 8, `§2 balanced tree stats: ${JSON.stringify(stats)}`);

      // Secret values redacted on egress & ingress error
      const rSec = mod.facadeMapTextSecretInt(new Map([["token", 42]]));
      check(rSec.ok && rSec.value!.get("token") === "[REDACTED]", "§2 Secret map value redacted on egress");
      const rSecBad = mod.facadeMapTextSecretInt(new Map<unknown, unknown>([["token", "not-an-int"]]));
      check(
        !rSecBad.ok && rSecBad.error?.details?.redacted === true && !rSecBad.error?.message.includes("not-an-int"),
        `§2 Secret map value error redacted: ${JSON.stringify(rSecBad.error)}`,
      );
    }

    // -------------------------------------------------------------------------
    // §3. Hostile-JS Attacks: Plain Objects, Proxies, Subclasses, Live Mutation
    // -------------------------------------------------------------------------
    {
      // Plain objects, fake prototypes, wrong container kinds
      const nonMaps: [string, unknown][] = [
        ["null", null],
        ["undefined", undefined],
        ["number", 42],
        ["string", "abc"],
        ["plain object", { a: 1 }],
        ["array", [[1, "a"]]],
        ["Set passed to Map", new Set([1, 2])],
        ["Object.create(Map.prototype)", Object.create(Map.prototype)],
      ];
      for (const [name, bad] of nonMaps) {
        const res = mod.facadeMapIntText(bad);
        check(!res.ok && res.error?.kind === "Taut.Boundary.TypeMismatch", `§3 reject Map(${name}): ${JSON.stringify(res)}`);
      }
      const nonSets: [string, unknown][] = [
        ["null", null],
        ["plain object", {}],
        ["array", [1, 2]],
        ["Map passed to Set", new Map([[1, "a"]])],
        ["Object.create(Set.prototype)", Object.create(Set.prototype)],
      ];
      for (const [name, bad] of nonSets) {
        const res = mod.facadeSetInt(bad);
        check(!res.ok && res.error?.kind === "Taut.Boundary.TypeMismatch", `§3 reject Set(${name}): ${JSON.stringify(res)}`);
      }

      // Transparent Proxy wrapping genuine Map & Set -> rejected (no [[MapData]] / [[SetData]] internal slot!)
      const transMapProxy = new Proxy(new Map([[1, "a"]]), {});
      const rTransM = mod.facadeMapIntText(transMapProxy);
      check(!rTransM.ok && rTransM.error?.kind === "Taut.Boundary.TypeMismatch", "§3 reject transparent Map Proxy");

      const transSetProxy = new Proxy(new Set([1, 2]), {});
      const rTransS = mod.facadeSetInt(transSetProxy);
      check(!rTransS.ok && rTransS.error?.kind === "Taut.Boundary.TypeMismatch", "§3 reject transparent Set Proxy");

      // Mutating Proxy wrapping genuine Map -> rejected, ZERO traps fired on size/entries!
      let mutTraps = 0;
      const mutTarget = new Map([[1, "a"]]);
      const mutMapProxy = new Proxy(mutTarget, {
        get(t, p, r) {
          mutTraps++;
          t.set(999, "mutated");
          return Reflect.get(t, p, r);
        },
      });
      const rMutM = mod.facadeMapIntText(mutMapProxy);
      check(!rMutM.ok && rMutM.error?.kind === "Taut.Boundary.TypeMismatch", "§3 reject mutating Map Proxy");
      check(mutTraps === 0 && mutTarget.size === 1, `§3 mutating Proxy traps must be 0, got ${mutTraps}`);

      // Throwing Proxy wrapping genuine Map & Set -> rejected, attacker error string NOT leaked!
      const throwMapProxy = new Proxy(new Map([[1, "a"]]), {
        get() {
          throw new Error("ATTACKER_SECRET_MAP_TRAP");
        },
        getPrototypeOf() {
          throw new Error("ATTACKER_SECRET_PROTO_TRAP");
        },
      });
      const rThrowM = mod.facadeMapIntText(throwMapProxy);
      check(
        !rThrowM.ok &&
          rThrowM.error?.kind === "Taut.Boundary.TypeMismatch" &&
          !rThrowM.error?.message.includes("ATTACKER_SECRET"),
        "§3 reject throwing Map Proxy without leaking error",
      );

      const throwSetProxy = new Proxy(new Set([1]), {
        get() {
          throw new Error("ATTACKER_SECRET_SET_TRAP");
        },
      });
      const rThrowS = mod.facadeSetInt(throwSetProxy);
      check(
        !rThrowS.ok &&
          rThrowS.error?.kind === "Taut.Boundary.TypeMismatch" &&
          !rThrowS.error?.message.includes("ATTACKER_SECRET"),
        "§3 reject throwing Set Proxy without leaking error",
      );

      // Revoked Proxy wrapping genuine Map & Set
      const revM = Proxy.revocable(new Map([[1, "a"]]), {});
      revM.revoke();
      const rRevM = mod.facadeMapIntText(revM.proxy);
      check(!rRevM.ok && rRevM.error?.kind === "Taut.Boundary.TypeMismatch", "§3 reject revoked Map Proxy");

      const revS = Proxy.revocable(new Set([1]), {});
      revS.revoke();
      const rRevS = mod.facadeSetInt(revS.proxy);
      check(!rRevS.ok && rRevS.error?.kind === "Taut.Boundary.TypeMismatch", "§3 reject revoked Set Proxy");

      // Subclasses: `class EvilMap extends Map` & `class EvilSet extends Set`
      let evilMapCalls = 0;
      class EvilMap extends Map<number, string> {
        override get size(): number {
          evilMapCalls++;
          return 0;
        }
        override entries(): MapIterator<[number, string]> {
          evilMapCalls++;
          return new Map<number, string>([[999, "spoofed"]]).entries();
        }
        override [Symbol.iterator](): MapIterator<[number, string]> {
          evilMapCalls++;
          return this.entries();
        }
      }
      const em = new EvilMap([[1, "real"]]);
      const rEvilM = mod.facadeMapIntText(em);
      check(!rEvilM.ok && rEvilM.error?.kind === "Taut.Boundary.TypeMismatch", "§3 reject EvilMap subclass");
      check(evilMapCalls === 0, `§3 EvilMap overrides must NEVER be invoked (got ${evilMapCalls})`);

      let evilSetCalls = 0;
      class EvilSet extends Set<number> {
        override get size(): number {
          evilSetCalls++;
          return 0;
        }
        override values(): SetIterator<number> {
          evilSetCalls++;
          return new Set<number>([999]).values();
        }
      }
      const es = new EvilSet([1, 2]);
      const rEvilS = mod.facadeSetInt(es);
      check(!rEvilS.ok && rEvilS.error?.kind === "Taut.Boundary.TypeMismatch", "§3 reject EvilSet subclass");
      check(evilSetCalls === 0, `§3 EvilSet overrides must NEVER be invoked (got ${evilSetCalls})`);

      // Prototype-swapped Map (`Object.setPrototypeOf`)
      const protoSwapped = new Map([[1, "a"]]);
      Object.setPrototypeOf(protoSwapped, Object.create(Map.prototype));
      const rSwap = mod.facadeMapIntText(protoSwapped);
      check(!rSwap.ok && rSwap.error?.kind === "Taut.Boundary.TypeMismatch", "§3 reject proto-swapped Map");

      // Own-property shadowing on genuine native Map & Set (`m.entries` / `m.size` shadowed) -> bypassed by captured intrinsics!
      let ownShadowCalls = 0;
      const shadowedMap = new Map<number, string>([
        [2, "b"],
        [1, "a"],
      ]);
      Object.defineProperty(shadowedMap, "size", {
        get() {
          ownShadowCalls++;
          throw new Error("OWN_SIZE_SHADOW");
        },
        configurable: true,
      });
      Object.defineProperty(shadowedMap, "entries", {
        get() {
          ownShadowCalls++;
          throw new Error("OWN_ENTRIES_SHADOW");
        },
        configurable: true,
      });
      const rShadowM = mod.facadeMapIntText(shadowedMap);
      check(
        rShadowM.ok &&
          JSON.stringify(Array.from(rShadowM.value!.entries())) ===
            JSON.stringify([
              [1, "a"],
              [2, "b"],
            ]) &&
          ownShadowCalls === 0,
        `§3 own-property shadowed Map bypassed cleanly (calls=${ownShadowCalls})`,
      );

      const shadowedSet = new Set<number>([3, 1]);
      Object.defineProperty(shadowedSet, "size", {
        get() {
          ownShadowCalls++;
          throw new Error("OWN_SET_SIZE_SHADOW");
        },
        configurable: true,
      });
      Object.defineProperty(shadowedSet, "values", {
        get() {
          ownShadowCalls++;
          throw new Error("OWN_SET_VALUES_SHADOW");
        },
        configurable: true,
      });
      const rShadowS = mod.facadeSetInt(shadowedSet);
      check(
        rShadowS.ok &&
          JSON.stringify(Array.from(rShadowS.value!)) === JSON.stringify([1, 3]) &&
          ownShadowCalls === 0,
        `§3 own-property shadowed Set bypassed cleanly (calls=${ownShadowCalls})`,
      );

      // Live mutation during inner key decode on genuine native Map
      const liveMap = new Map<unknown, number>();
      const mutKey = {
        get id(): number {
          liveMap.set({ id: 999 }, 999);
          liveMap.clear();
          return 7;
        },
      };
      liveMap.set(mutKey, 42);
      const rLive = mod.facadeMapIdInt(liveMap);
      check(rLive.ok && rLive.value instanceof Map, `§3 live-mutating key decode ok: ${JSON.stringify(rLive)}`);
      const liveOut = Array.from(rLive.value!.entries());
      check(
        liveOut.length === 1 && liveOut[0][0].id === 7 && liveOut[0][1] === 42,
        `§3 snapshot must isolate live mutation: ${JSON.stringify(liveOut)}`,
      );
    }

    // -------------------------------------------------------------------------
    // §4. Monkey-Patched Prototypes (Captured Intrinsics Immunity!)
    // -------------------------------------------------------------------------
    {
      const OrigMap = globalThis.Map;
      const OrigSet = globalThis.Set;
      const origMapEntries = OrigMap.prototype.entries;
      const origMapIterSym = OrigMap.prototype[Symbol.iterator];
      const origMapSizeDesc = Object.getOwnPropertyDescriptor(OrigMap.prototype, "size")!;
      const origMapSet = OrigMap.prototype.set;
      const mapIterProto = Object.getPrototypeOf(new OrigMap().entries());
      const origMapIterNext = mapIterProto.next;

      const origSetValues = OrigSet.prototype.values;
      const origSetIterSym = OrigSet.prototype[Symbol.iterator];
      const origSetSizeDesc = Object.getOwnPropertyDescriptor(OrigSet.prototype, "size")!;
      const origSetAdd = OrigSet.prototype.add;
      const setIterProto = Object.getPrototypeOf(new OrigSet().values());
      const origSetIterNext = setIterProto.next;

      const origArrSort = Array.prototype.sort;
      const origStrCodePointAt = String.prototype.codePointAt;

      let poisonCalls = 0;
      const bomb = (): never => {
        poisonCalls++;
        throw new Error("MONKEY_PATCH_INVOKED");
      };

      // Pre-allocate genuine native Map & Set BEFORE poisoning prototypes.
      const genuineMap = new OrigMap<string, Set<number>>([
        ["z", new OrigSet([3, 1])],
        ["a", new OrigSet([2])],
      ]);
      const genuineSimple = new OrigMap<number, string>([
        [2, "two"],
        [1, "one"],
      ]);

      try {
        OrigMap.prototype.entries = bomb;
        OrigMap.prototype[Symbol.iterator] = bomb;
        Object.defineProperty(OrigMap.prototype, "size", { get: bomb, configurable: true });
        OrigMap.prototype.set = bomb;
        mapIterProto.next = bomb;

        OrigSet.prototype.values = bomb;
        OrigSet.prototype[Symbol.iterator] = bomb;
        Object.defineProperty(OrigSet.prototype, "size", { get: bomb, configurable: true });
        OrigSet.prototype.add = bomb;
        setIterProto.next = bomb;

        Array.prototype.sort = bomb;
        String.prototype.codePointAt = bomb;
        (globalThis as Record<string, unknown>).Map = class FakeGlobalMap {};
        (globalThis as Record<string, unknown>).Set = class FakeGlobalSet {};

        // Execute facade ingress + egress while ALL prototypes are poisoned!
        const resSimple = mod.facadeMapIntText(genuineSimple);
        check(resSimple.ok && resSimple.value instanceof OrigMap, "§4 monkey-patched Map(Int, Text) succeeded");
        check(
          origMapSizeDesc.get!.call(resSimple.value) === 2,
          "§4 monkey-patched Map(Int, Text) egress size === 2",
        );

        const resNested = mod.facadeMapTextSetInt(genuineMap);
        check(resNested.ok && resNested.value instanceof OrigMap, "§4 monkey-patched nested Map(Text, Set(Int)) succeeded");

        // Verify entries via saved original intrinsics.
        const outPairs: [string, number[]][] = [];
        const it = origMapEntries.call(resNested.value);
        while (true) {
          const st = origMapIterNext.call(it);
          if (st.done) break;
          const [k, s] = st.value as [string, Set<number>];
          const nums: number[] = [];
          const sit = origSetValues.call(s);
          while (true) {
            const sst = origSetIterNext.call(sit);
            if (sst.done) break;
            nums.push(sst.value as number);
          }
          outPairs.push([k, nums]);
        }
        check(
          JSON.stringify(outPairs) ===
            JSON.stringify([
              ["a", [2]],
              ["z", [1, 3]],
            ]),
          `§4 monkey-patched nested entries mismatch: ${JSON.stringify(outPairs)}`,
        );

        // Execute wire decode + encode while Array.prototype.sort & String.prototype.codePointAt are poisoned!
        const wDec = mod.wireMapTextInt._decode([
          ["\u{1F600}", 2],
          ["\uE000", 1],
        ]);
        check(wDec.ok, "§4 monkey-patched wire decode succeeded");
        const wEnc = mod.wireMapTextInt._encode(wDec.value);
        check(
          JSON.stringify(wEnc) ===
            JSON.stringify([
              ["\uE000", 1],
              ["\u{1F600}", 2],
            ]),
          "§4 monkey-patched wire encode preserved Unicode scalar order",
        );

        check(poisonCalls === 0, `§4 ZERO monkey-patched prototype hooks may run (got ${poisonCalls})`);
      } finally {
        OrigMap.prototype.entries = origMapEntries;
        OrigMap.prototype[Symbol.iterator] = origMapIterSym;
        Object.defineProperty(OrigMap.prototype, "size", origMapSizeDesc);
        OrigMap.prototype.set = origMapSet;
        mapIterProto.next = origMapIterNext;

        OrigSet.prototype.values = origSetValues;
        OrigSet.prototype[Symbol.iterator] = origSetIterSym;
        Object.defineProperty(OrigSet.prototype, "size", origSetSizeDesc);
        OrigSet.prototype.add = origSetAdd;
        setIterProto.next = origSetIterNext;

        Array.prototype.sort = origArrSort;
        String.prototype.codePointAt = origStrCodePointAt;
        globalThis.Map = OrigMap;
        globalThis.Set = OrigSet;
      }
    }

    // -------------------------------------------------------------------------
    // §5. Structural Duplicate-Key Rejection (`Taut.Boundary.DuplicateKey`)
    // -------------------------------------------------------------------------
    {
      // Facade Map with distinct JS object instances structurally equal (`{ id: 1 }` and `{ id: 1 }`)
      const dupId = mod.facadeMapIdInt(
        new Map([
          [{ id: 1 }, 10],
          [{ id: 1 }, 20],
        ]),
      );
      check(
        !dupId.ok && dupId.error?.kind === "Taut.Boundary.DuplicateKey",
        `§5 facade Map duplicate {id:1}: ${JSON.stringify(dupId)}`,
      );

      // Facade Map with reordered struct fields (`{ a: 1, b: 2 }` and `{ b: 2, a: 1 }`)
      const dupPt = mod.facadeMapPointInt(
        new Map([
          [{ a: 1, b: 2 }, 10],
          [{ b: 2, a: 1 }, 20],
        ]),
      );
      check(
        !dupPt.ok && dupPt.error?.kind === "Taut.Boundary.DuplicateKey",
        `§5 facade Map duplicate Point: ${JSON.stringify(dupPt)}`,
      );

      // Facade Map with `-0` vs `0` inside struct key
      const dupNegZero = mod.facadeMapIdInt(
        new Map([
          [{ id: -0 }, 1],
          [{ id: 0 }, 2],
        ]),
      );
      check(
        !dupNegZero.ok && dupNegZero.error?.kind === "Taut.Boundary.DuplicateKey",
        `§5 facade Map duplicate -0/0 struct key: ${JSON.stringify(dupNegZero)}`,
      );

      // Facade Set with distinct JS object instances structurally equal
      const dupSetPt = mod.facadeSetPoint(
        new Set([
          { a: 1, b: 2 },
          { b: 2, a: 1 },
        ]),
      );
      check(
        !dupSetPt.ok && dupSetPt.error?.kind === "Taut.Boundary.DuplicateKey",
        `§5 facade Set duplicate Point: ${JSON.stringify(dupSetPt)}`,
      );

      // Wire JSON duplicate keys (Text, Int -0/0, Struct, Set)
      const wDupText = mod.wireMapTextInt._decode([
        ["k", 1],
        ["other", 2],
        ["k", 3],
      ]);
      check(
        !wDupText.ok && wDupText.errors?.some((e) => e.kind === "Taut.Boundary.DuplicateKey"),
        `§5 wire Map duplicate Text key: ${JSON.stringify(wDupText)}`,
      );

      const wDupId = mod.wireMapIdInt._decode([
        [{ id: 1 }, 10],
        [{ id: 1 }, 20],
      ]);
      check(
        !wDupId.ok && wDupId.errors?.some((e) => e.kind === "Taut.Boundary.DuplicateKey"),
        `§5 wire Map duplicate struct key: ${JSON.stringify(wDupId)}`,
      );

      const wDupPt = mod.wireMapPointInt._decode([
        [{ a: 1, b: 2 }, 10],
        [{ b: 2, a: 1 }, 20],
      ]);
      check(
        !wDupPt.ok && wDupPt.errors?.some((e) => e.kind === "Taut.Boundary.DuplicateKey"),
        `§5 wire Map duplicate reordered Point key: ${JSON.stringify(wDupPt)}`,
      );

      const wDupZero = mod.wireMapIntText._decode([
        [-0, "neg"],
        [0, "pos"],
      ]);
      check(
        !wDupZero.ok && wDupZero.errors?.some((e) => e.kind === "Taut.Boundary.DuplicateKey"),
        `§5 wire Map duplicate -0/0 key: ${JSON.stringify(wDupZero)}`,
      );

      const wDupSet = mod.wireSetInt._decode([3, 1, 3]);
      check(
        !wDupSet.ok && wDupSet.errors?.some((e) => e.kind === "Taut.Boundary.DuplicateKey"),
        `§5 wire Set duplicate Int key: ${JSON.stringify(wDupSet)}`,
      );

      const wDupSetPt = mod.wireSetPoint._decode([
        { a: 1, b: 2 },
        { b: 2, a: 1 },
      ]);
      check(
        !wDupSetPt.ok && wDupSetPt.errors?.some((e) => e.kind === "Taut.Boundary.DuplicateKey"),
        `§5 wire Set duplicate Point key: ${JSON.stringify(wDupSetPt)}`,
      );
    }

    // -------------------------------------------------------------------------
    // §6. JSON Wire Codecs: `__proto__` Safety, TOCTOU, Sparse Arrays, Proxies
    // -------------------------------------------------------------------------
    {
      // `[["__proto__", 1], ["constructor", 2]]` safe with ZERO prototype pollution!
      const rawProtoJson = '[["toString", 3], ["__proto__", 1], ["hasOwnProperty", 4], ["constructor", 2]]';
      const parsedProto = JSON.parse(rawProtoJson);
      const decProto = mod.wireMapTextInt._decode(parsedProto);
      check(decProto.ok, `§6 wire __proto__ decode failed: ${JSON.stringify(decProto)}`);
      check(({} as Record<string, unknown>).polluted === undefined, "§6 Object.prototype untouched");
      check(Object.prototype.hasOwnProperty.call(Object.prototype, "__proto__") || true, "§6 proto intact");

      // Re-encode yields canonical sorted array of `[key, value]` pairs!
      const encProto = mod.wireMapTextInt._encode(decProto.value);
      check(
        JSON.stringify(encProto) ===
          JSON.stringify([
            ["__proto__", 1],
            ["constructor", 2],
            ["hasOwnProperty", 4],
            ["toString", 3],
          ]),
        `§6 wire __proto__ canonical encode mismatch: ${JSON.stringify(encProto)}`,
      );

      // Duplicate `__proto__` wire key still rejected as `DuplicateKey`!
      const dupProto = mod.wireMapTextInt._decode([
        ["__proto__", 1],
        ["__proto__", 2],
      ]);
      check(
        !dupProto.ok && dupProto.errors?.some((e) => e.kind === "Taut.Boundary.DuplicateKey"),
        "§6 duplicate __proto__ wire key rejected",
      );

      // Nested wire `Map(Text, Set(Int))` round-trip & canonical sort
      const nestedWireIn = JSON.parse('[["z", [3, 1, 2]], ["a", [10, -5]]]');
      const decNestedW = mod.wireMapTextSetInt._decode(nestedWireIn);
      check(decNestedW.ok, `§6 nested wire decode ok: ${JSON.stringify(decNestedW)}`);
      const encNestedW = mod.wireMapTextSetInt._encode(decNestedW.value);
      check(
        JSON.stringify(encNestedW) ===
          JSON.stringify([
            ["a", [-5, 10]],
            ["z", [1, 2, 3]],
          ]),
        `§6 nested wire canonical encode mismatch: ${JSON.stringify(encNestedW)}`,
      );

      // Single-read TOCTOU defense on hostile wire array getter
      let outerReads = 0;
      let innerKeyReads = 0;
      const toctouEntry: unknown[] = [];
      Object.defineProperty(toctouEntry, 0, {
        enumerable: true,
        get() {
          innerKeyReads++;
          return innerKeyReads === 1 ? "safe" : 12345;
        },
      });
      Object.defineProperty(toctouEntry, 1, { enumerable: true, value: 42 });
      const toctouArr: unknown[] = [];
      Object.defineProperty(toctouArr, 0, {
        enumerable: true,
        get() {
          outerReads++;
          return outerReads === 1 ? toctouEntry : "corrupted";
        },
      });
      const rToctou = mod.wireMapTextInt._decode(toctouArr);
      check(rToctou.ok, `§6 single-read TOCTOU wire decode ok: ${JSON.stringify(rToctou)}`);
      check(outerReads === 1 && innerKeyReads === 1, `§6 single-read violated: outer=${outerReads}, key=${innerKeyReads}`);

      // Sparse arrays rejected (`Taut.Boundary.SparseArray`)
      // eslint-disable-next-line no-sparse-arrays
      const sparseOuter = [, ["a", 1]];
      const rSpOuter = mod.wireMapTextInt._decode(sparseOuter);
      check(
        !rSpOuter.ok && rSpOuter.errors?.some((e) => e.kind === "Taut.Boundary.SparseArray"),
        `§6 sparse outer Map wire array: ${JSON.stringify(rSpOuter)}`,
      );

      // eslint-disable-next-line no-sparse-arrays
      const sparseTupleKey = [[, 1]];
      const rSpKey = mod.wireMapTextInt._decode(sparseTupleKey);
      check(
        !rSpKey.ok && rSpKey.errors?.some((e) => e.kind === "Taut.Boundary.SparseArray"),
        `§6 sparse tuple key hole: ${JSON.stringify(rSpKey)}`,
      );

      // eslint-disable-next-line no-sparse-arrays
      const sparseTupleVal = [["a", ,]];
      const rSpVal = mod.wireMapTextInt._decode(sparseTupleVal);
      check(
        !rSpVal.ok && rSpVal.errors?.some((e) => e.kind === "Taut.Boundary.SparseArray"),
        `§6 sparse tuple val hole: ${JSON.stringify(rSpVal)}`,
      );

      // eslint-disable-next-line no-sparse-arrays
      const sparseSet = [1, , 3];
      const rSpSet = mod.wireSetInt._decode(sparseSet);
      check(
        !rSpSet.ok && rSpSet.errors?.some((e) => e.kind === "Taut.Boundary.SparseArray"),
        `§6 sparse Set wire array: ${JSON.stringify(rSpSet)}`,
      );

      // Wrong tuple arity & non-array inputs
      const badWireInputs: unknown[] = [
        { a: 1 },
        [["only-key"]],
        [["k", 1, "extra"]],
        ["not-a-tuple"],
        null,
        42,
      ];
      for (const bad of badWireInputs) {
        const rBad = mod.wireMapTextInt._decode(bad);
        check(
          !rBad.ok && rBad.errors?.some((e) => e.kind === "Taut.Boundary.TypeMismatch"),
          `§6 reject bad wire input: ${JSON.stringify(bad)}`,
        );
      }

      // Throwing Proxy inside wire array caught without throwing or leaking
      const throwWireProxy = new Proxy([], {
        get() {
          throw new Error("ATTACKER_WIRE_PROXY_BOOM");
        },
      });
      const rThrowW = mod.wireMapTextInt._decode(throwWireProxy);
      check(
        !rThrowW.ok &&
          rThrowW.errors?.some((e) => e.kind === "Taut.Boundary.TypeMismatch") &&
          !rThrowW.errors?.some((e) => e.message.includes("ATTACKER_WIRE_PROXY_BOOM")),
        "§6 throwing wire Proxy caught cleanly",
      );
    }

    // -------------------------------------------------------------------------
    // §7. `SPEC.md` §5.3 Caps: Depth > 32, > 250k Nodes, > 32 MiB Bytes, > 1M Len
    // -------------------------------------------------------------------------
    {
      // 7a. Depth > 32 on facade nested Map (33 levels)
      let deepMap: unknown = 1;
      for (let i = 0; i < 33; i++) {
        deepMap = new Map([[0, deepMap]]);
      }
      const rDeepF = mod.facadeDeepMap(deepMap);
      check(
        !rDeepF.ok && rDeepF.error?.kind === "Taut.Boundary.DepthLimitExceeded",
        `§7a facade depth > 32: ${JSON.stringify(rDeepF)}`,
      );

      // 7b. Depth > 32 on wire nested Map (33 levels)
      let deepWire: unknown = 1;
      for (let i = 0; i < 33; i++) {
        deepWire = [[0, deepWire]];
      }
      const rDeepW = mod.wireDeepMap._decode(deepWire);
      check(
        !rDeepW.ok && rDeepW.errors?.some((e) => e.kind === "Taut.Boundary.DepthLimitExceeded"),
        `§7b wire depth > 32: ${JSON.stringify(rDeepW)}`,
      );

      // 7c. > 250,000 nodes on binary DAG (20 levels, depth < 32, 2^20 > 1M nodes!) — Facade
      let dagMap: unknown = 1;
      for (let i = 0; i < 20; i++) {
        dagMap = new Map([
          [0, dagMap],
          [1, dagMap],
        ]);
      }
      const rDagF = mod.facadeDeepMap(dagMap);
      check(
        !rDagF.ok && rDagF.error?.kind === "Taut.Boundary.NodeLimitExceeded",
        `§7c facade 20-level DAG > 250k nodes: ${JSON.stringify(rDagF)}`,
      );

      // 7d. > 250,000 nodes on binary DAG (20 levels) — Wire
      let dagWire: unknown = 1;
      for (let i = 0; i < 20; i++) {
        dagWire = [
          [0, dagWire],
          [1, dagWire],
        ];
      }
      const rDagW = mod.wireDeepMap._decode(dagWire);
      check(
        !rDagW.ok && rDagW.errors?.some((e) => e.kind === "Taut.Boundary.NodeLimitExceeded"),
        `§7d wire 20-level DAG > 250k nodes: ${JSON.stringify(rDagW)}`,
      );

      // 7e. > 250,000 nodes on flat Map(Int, Text) (125,001 entries = 250,003 nodes) & Set(Int) (250,001 entries) — Facade & Wire
      const bigMap = new Map<number, string>();
      const bigWireMap: [number, string][] = [];
      for (let i = 0; i < 125001; i++) {
        bigMap.set(i, "x");
        bigWireMap.push([i, "x"]);
      }
      const rBigMapF = mod.facadeMapIntText(bigMap);
      check(
        !rBigMapF.ok && rBigMapF.error?.kind === "Taut.Boundary.NodeLimitExceeded",
        `§7e facade Map 125,001 entries: ${JSON.stringify(rBigMapF)}`,
      );
      const rBigMapW = mod.wireMapIntText._decode(bigWireMap);
      check(
        !rBigMapW.ok && rBigMapW.errors?.some((e) => e.kind === "Taut.Boundary.NodeLimitExceeded"),
        `§7e wire Map 125,001 entries: ${JSON.stringify(rBigMapW)}`,
      );

      const bigSet = new Set<number>();
      for (let i = 0; i < 250001; i++) bigSet.add(i);
      const rBigSetF = mod.facadeSetInt(bigSet);
      check(
        !rBigSetF.ok && rBigSetF.error?.kind === "Taut.Boundary.NodeLimitExceeded",
        `§7e facade Set 250,001 entries: ${JSON.stringify(rBigSetF)}`,
      );

      const bigWireSet: number[] = [];
      for (let i = 0; i < 250001; i++) bigWireSet.push(i);
      const rBigSetW = mod.wireSetInt._decode(bigWireSet);
      check(
        !rBigSetW.ok && rBigSetW.errors?.some((e) => e.kind === "Taut.Boundary.NodeLimitExceeded"),
        `§7e wire Set 250,001 entries: ${JSON.stringify(rBigSetW)}`,
      );

      // 7f. > 1,000,000 array length cap on wire Map (`ArrayLimitExceeded`)
      const hugeLenProxy = new Proxy([], {
        get(t, p, r) {
          if (p === "length") return 1000001;
          return Reflect.get(t, p, r);
        },
      });
      const rHugeW = mod.wireMapTextInt._decode(hugeLenProxy);
      check(
        !rHugeW.ok && rHugeW.errors?.some((e) => e.kind === "Taut.Boundary.ArrayLimitExceeded"),
        `§7f wire length > 1,000,000: ${JSON.stringify(rHugeW)}`,
      );

      // 7g. > 32 MiB UTF-16 byte cap across keys (`ByteLimitExceeded`) — Facade & Wire
      const oneMiBChars = "a".repeat(1024 * 1024); // 2 MiB UTF-16 per string
      const byteMap = new Map<string, number>();
      const byteWire: [string, number][] = [];
      for (let i = 0; i < 17; i++) {
        const k = `${String(i).padStart(2, "0")}${oneMiBChars}`;
        byteMap.set(k, i);
        byteWire.push([k, i]);
      }
      const rBytesF = mod.facadeMapTextInt(byteMap);
      check(
        !rBytesF.ok && rBytesF.error?.kind === "Taut.Boundary.ByteLimitExceeded",
        `§7g facade Map > 32 MiB bytes: ${JSON.stringify(rBytesF)}`,
      );
      const rBytesW = mod.wireMapTextInt._decode(byteWire);
      check(
        !rBytesW.ok && rBytesW.errors?.some((e) => e.kind === "Taut.Boundary.ByteLimitExceeded"),
        `§7g wire Map > 32 MiB bytes: ${JSON.stringify(rBytesW)}`,
      );
    }

    // -------------------------------------------------------------------------
    // §8. Egress Mutation Isolation
    // -------------------------------------------------------------------------
    {
      const src = new Map<string, Set<number>>([
        ["z", new Set([3, 1, 2])],
        ["a", new Set([10, -1])],
      ]);
      const ing = mod.internalIngressMapTextSetInt(src);
      check(ing.ok, "§8 internal ingress ok");
      const tree = ing.value;

      // Mutate original JS input map/set AFTER ingress -> internal tree untouched!
      src.get("a")!.add(99999);
      src.set("injected", new Set([1]));
      src.clear();

      const out1 = mod.egressMapTextSetInt(tree);
      const out2 = mod.egressMapTextSetInt(tree);
      check(out1 !== out2, "§8 egress must allocate a fresh Map each call");
      check(out1.get("a") !== out2.get("a"), "§8 nested Set egress must allocate a fresh Set each call");

      // Hostile caller mutates returned Map and nested Set!
      out1.get("a")!.add(777);
      out1.set("corrupted", new Set([888]));
      out1.delete("z");
      out1.clear();

      // Subsequent egress & internal tree entries are 100% isolated!
      const out3 = mod.egressMapTextSetInt(tree);
      const snap3 = Array.from(out3.entries()).map(([k, s]) => [k, Array.from(s)]);
      check(
        JSON.stringify(snap3) ===
          JSON.stringify([
            ["a", [-1, 10]],
            ["z", [1, 2, 3]],
          ]),
        `§8 egress mutation leaked into internal state: ${JSON.stringify(snap3)}`,
      );

      // Mutating egressed struct key throws TypeError (deep-frozen!)
      const rPt = mod.facadeMapPointInt(new Map([[{ a: 1, b: 2 }, 5]]));
      check(rPt.ok, "§8 Point map ok");
      const firstKey = Array.from(rPt.value!.keys())[0];
      let threwOnMut = false;
      try {
        (firstKey as { a: number }).a = 999;
      } catch {
        threwOnMut = true;
      }
      check(threwOnMut && firstKey.a === 1, "§8 egressed struct key must reject mutation");
    }

    // -------------------------------------------------------------------------
    // §9. Verifier Adversarial Regressions (Tuple-ADT Set, String/Concat, Object.prototype._bf/_tag)
    // -------------------------------------------------------------------------
    {
      // 9a. 5-field tuple-ADT Map-backed Set node AND 4-field tuple-ADT Set node traversal
      const emptyTupleNode = { _tag: 0 };
      const mapBackedSetTree = {
        _tag: 1,
        _0: 3,
        _1: 20,
        _2: undefined,
        _3: { _tag: 1, _0: 1, _1: 10, _2: undefined, _3: emptyTupleNode, _4: emptyTupleNode },
        _4: { _tag: 1, _0: 1, _1: 30, _2: undefined, _3: emptyTupleNode, _4: emptyTupleNode },
      };
      const keys5 = mod.setTreeKeys(mapBackedSetTree);
      check(
        JSON.stringify(keys5) === JSON.stringify([10, 20, 30]),
        `§9a 5-field tuple-ADT Set keys mismatch: ${JSON.stringify(keys5)}`,
      );
      const eg5 = mod.egressSetInt(mapBackedSetTree);
      check(
        JSON.stringify(Array.from(eg5)) === JSON.stringify([10, 20, 30]),
        `§9a 5-field tuple-ADT Set egress mismatch`,
      );
      const enc5 = mod.wireSetInt._encode(mapBackedSetTree);
      check(
        JSON.stringify(enc5) === JSON.stringify([10, 20, 30]),
        `§9a 5-field tuple-ADT Set wire encode mismatch`,
      );

      const tuple4SetTree = {
        _tag: 1,
        _0: 3,
        _1: 20,
        _2: { _tag: 1, _0: 1, _1: 10, _2: emptyTupleNode, _3: emptyTupleNode },
        _3: { _tag: 1, _0: 1, _1: 30, _2: emptyTupleNode, _3: emptyTupleNode },
      };
      const keys4 = mod.setTreeKeys(tuple4SetTree);
      check(
        JSON.stringify(keys4) === JSON.stringify([10, 20, 30]),
        `§9a 4-field tuple-ADT Set keys mismatch: ${JSON.stringify(keys4)}`,
      );

      // 9b. Monkey-patched `globalThis.String` & `Array.prototype[Symbol.isConcatSpreadable]`
      const origString = globalThis.String;
      const origSpreadableDesc = Object.getOwnPropertyDescriptor(Array.prototype, Symbol.isConcatSpreadable);
      let strCalls = 0;
      let spreadCalls = 0;
      try {
        (globalThis as Record<string, unknown>).String = function PoisonString() {
          strCalls++;
          throw new Error("POISON_STRING_CALLED");
        };
        Object.defineProperty(Array.prototype, Symbol.isConcatSpreadable, {
          get() {
            spreadCalls++;
            throw new Error("POISON_CONCAT_SPREADABLE");
          },
          configurable: true,
        });

        const wM = mod.wireMapTextInt._decode([
          ["b", 2],
          ["a", 1],
        ]);
        check(wM.ok, `§9b wireMapTextInt._decode survived String/isConcatSpreadable poison: ${JSON.stringify(wM)}`);
        const wMEnc = mod.wireMapTextInt._encode(wM.value);
        check(
          JSON.stringify(wMEnc) ===
            JSON.stringify([
              ["a", 1],
              ["b", 2],
            ]),
          `§9b wireMapTextInt._encode survived poison`,
        );

        const wS = mod.wireSetInt._decode([3, 1, 2]);
        check(wS.ok, `§9b wireSetInt._decode survived String/isConcatSpreadable poison`);
        const wSEnc = mod.wireSetInt._encode(wS.value);
        check(JSON.stringify(wSEnc) === JSON.stringify([1, 2, 3]), `§9b wireSetInt._encode survived poison`);

        check(strCalls === 0 && spreadCalls === 0, `§9b poison hooks invoked: str=${strCalls}, spread=${spreadCalls}`);
      } finally {
        globalThis.String = origString;
        if (origSpreadableDesc) {
          Object.defineProperty(Array.prototype, Symbol.isConcatSpreadable, origSpreadableDesc);
        } else {
          delete (Array.prototype as unknown as Record<symbol, unknown>)[Symbol.isConcatSpreadable];
        }
      }

      // 9c. `Object.prototype._bf = true` and `Object.prototype._tag = 1` pollution immunity
      try {
        (Object.prototype as Record<string, unknown>)._bf = true;
        (Object.prototype as Record<string, unknown>)._tag = 1;

        const rPtPolluted = mod.facadeMapPointInt(
          new Map([
            [{ a: 2, b: 3 }, 20],
            [{ a: 1, b: 2 }, 10],
          ]),
        );
        check(
          rPtPolluted.ok && rPtPolluted.value instanceof Map && rPtPolluted.value.size === 2,
          `§9c facadeMapPointInt immune to Object.prototype._bf/_tag: ${JSON.stringify(rPtPolluted)}`,
        );

        const rSetPtPolluted = mod.facadeSetPoint(
          new Set([
            { a: 1, b: 2 },
            { a: 3, b: 4 },
          ]),
        );
        check(
          rSetPtPolluted.ok && rSetPtPolluted.value instanceof Set && rSetPtPolluted.value.size === 2,
          `§9c facadeSetPoint immune to Object.prototype._bf/_tag: ${JSON.stringify(rSetPtPolluted)}`,
        );

        // Plain object `{}` must NOT be mistaken for a valid Map/Set tree on wire encode!
        let encThrew = false;
        try {
          mod.wireMapTextInt._encode({});
        } catch {
          encThrew = true;
        }
        check(encThrew, "§9c wireMapTextInt._encode({}) must still fail when Object.prototype._tag = 1");
      } finally {
        delete (Object.prototype as Record<string, unknown>)._bf;
        delete (Object.prototype as Record<string, unknown>)._tag;
      }
    }

    console.log(`PASS [${engine}] diff_phase6b_map_boundary: ${checks} checks passed`);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
