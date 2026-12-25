import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { parseModule } from "../../0a-kernel/src/parser.ts";
import { typecheckModule, typecheckProgram } from "../../0a-kernel/src/typecheck.ts";
import {
  type OutcomeValue,
  type TautValue,
  runModuleFn,
  runProgramFn,
  vArray,
  vBool,
  vDecimal53,
  vDomain,
  vInt,
  vOpaque,
  vStruct,
  vText,
} from "../../0a-kernel/src/interpreter.ts";
import { formatDecimal53 } from "../../0a-kernel/src/numerics.ts";
import { type CompiledModuleOutput, compileModule, compileProgram } from "../src/codegen.ts";

// ============================================================================
// Helpers: Compile & Dynamically Load Emitted ESM Modules
// ============================================================================

const CORES_DIR = join(import.meta.dir, "../../0b-verify/cores");

async function compileAndLoad(src: string): Promise<{
  readonly compiled: CompiledModuleOutput;
  readonly mod: Record<string, unknown>;
  readonly checked: ReturnType<typeof typecheckModule>;
}> {
  const ast = parseModule(src);
  const checked = typecheckModule(ast);
  const compiled = compileModule(checked);
  const url = `data:text/javascript;base64,${Buffer.from(compiled.js, "utf8").toString("base64")}`;
  const mod = (await import(url)) as Record<string, unknown>;
  return { compiled, mod, checked };
}

function loadCoreSource(name: "ledger" | "inventory" | "invoice"): string {
  return readFileSync(join(CORES_DIR, `${name}.tt`), "utf8");
}

/** Converts ReferenceInterpreter `TautValue` to plain JS boundary value for differential checks. */
function interpValToJs(v: TautValue): unknown {
  switch (v.kind) {
    case "Int":
    case "Int32":
    case "WrapInt32":
    case "Float64":
    case "FiniteFloat":
      return v.value;
    case "BigInt":
      return v.value;
    case "Bool":
    case "Text":
      return v.value;
    case "Unit":
      return undefined;
    case "Decimal53":
      return formatDecimal53(v.coeff, v.scale);
    case "Domain":
      if (v.inner.kind === "Decimal53") {
        return formatDecimal53(v.inner.coeff, v.inner.scale);
      }
      if (v.inner.kind === "DecimalBig") {
        return v.inner.coeff.toString();
      }
      return v.inner.value;
    case "Opaque":
      return interpValToJs(v.inner);
    case "Struct": {
      const obj: Record<string, unknown> = {};
      for (const [k, fv] of v.fields) {
        obj[k] = interpValToJs(fv);
      }
      return obj;
    }
    case "Tuple":
      return v.elements.map(interpValToJs);
    case "Array":
      return v.elements.map(interpValToJs);
    case "Variant": {
      const kind = `${v.ownerModule}.${v.ownerName}.${v.variant}`;
      if (v.payload.kind === "Nullary") {
        return { kind, details: {} };
      }
      if (v.payload.kind === "Tuple") {
        return { kind, details: v.payload.args.map(interpValToJs) };
      }
      const det: Record<string, unknown> = {};
      for (const [k, fv] of v.payload.fields) {
        det[k] = interpValToJs(fv);
      }
      return { kind, details: det };
    }
    default:
      throw new Error(`Unsupported interpreter value kind: ${v.kind}`);
  }
}

function assertDifferentialOutcome(
  jsOut: { ok: boolean; value?: unknown; error?: { kind: string; details: unknown } },
  interpOut: OutcomeValue,
): void {
  expect(jsOut.ok).toBe(interpOut.ok);
  if (interpOut.ok) {
    expect(JSON.parse(JSON.stringify(jsOut.value))).toEqual(interpValToJs(interpOut.value));
  } else {
    const expectedErr = interpValToJs(interpOut.error) as { kind: string; details: unknown };
    expect(jsOut.error?.kind).toBe(expectedErr.kind);
    expect(JSON.parse(JSON.stringify(jsOut.error?.details))).toEqual(expectedErr.details);
  }
}

// ============================================================================
// 1. Codegen Invariants & Strict .d.ts Verification (All 3 Real Cores)
// ============================================================================

describe("Phase 0C Codegen Structural Invariants & Strict .d.ts", () => {
  test("compiles all 3 cores with zero Object.create(null), zero new Array(n), private _fn$raw, and zero `any` in .d.ts", async () => {
    const expectedExports: Record<"ledger" | "inventory" | "invoice", string[]> = {
      ledger: ["transfer"],
      inventory: ["reserve"],
      invoice: ["compute_totals"],
    };

    for (const core of ["ledger", "inventory", "invoice"] as const) {
      const { compiled, mod } = await compileAndLoad(loadCoreSource(core));

      // Module-private _fn$raw is NEVER exported!
      expect(Object.keys(mod)).toEqual(expectedExports[core]);
      expect(compiled.js).not.toMatch(/export\s+(?:function|const|let|var)\s+_fn\$/);
      expect(compiled.dts).not.toContain("$raw");

      // SPEC §6.2 #1 & #2: NEVER Object.create(null), NEVER new Array(n)
      expect(compiled.js).not.toContain("Object.create(null)");
      expect(compiled.js).not.toContain("new Array(");

      // Strict .d.ts: zero `any`
      expect(compiled.dts).not.toMatch(/\bany\b/);
    }
  });

  test("generated .d.ts files pass strict tsc --noEmit and enforce nominal brand separation", () => {
    const dir = mkdtempSync(join(tmpdir(), "taut-dts-check-"));
    try {
      for (const core of ["ledger", "inventory", "invoice"] as const) {
        const compiled = compileModule(typecheckModule(parseModule(loadCoreSource(core))));
        writeFileSync(join(dir, `${core}.d.ts`), compiled.dts, "utf8");
      }

      // Valid strict TypeScript consumer testing branded outputs & discriminated Outcome unions
      const consumerTs = `
import { transfer, type Usd, type Account, type TransferError } from "./ledger.ts";
import { reserve, type StockRow, type Units } from "./inventory.ts";
import { compute_totals, type InvoiceTotals, type TaxRate } from "./invoice.ts";

const r1 = transfer(
  { id: "acct-a", balance: "100.00", frozen: false },
  { id: "acct-b", balance: "25.00", frozen: false },
  "10.00",
);
if (r1.ok) {
  const [nextFrom, nextTo]: readonly [Account, Account] = r1.value;
  const bal: Usd = nextFrom.balance;
  // Re-passing branded outputs back into transfer works seamlessly:
  const r2 = transfer(nextFrom, nextTo, bal);
  void r2;
  // @ts-expect-error Nominal brand separation: Usd is NOT assignable to TaxRate!
  const badTax: TaxRate = bal;
  void badTax;
} else {
  if (r1.error.kind === "Billing.Ledger.TransferError.InsufficientFunds") {
    const avail: Usd = r1.error.details.available;
    void avail;
  } else if (r1.error.kind === "Billing.Ledger.TransferError.SameAccount") {
    const _e: TransferError = r1.error;
    void _e;
  }
}

const rInv = reserve({ available: 10, reserved: 2, version: 0 }, 0, 3);
if (rInv.ok) {
  const nextRow: StockRow = rInv.value;
  const avail: Units = nextRow.available;
  void avail;
}

const rTot = compute_totals([{ sku: "SKU-1", unit_price: "19.99", qty: 2 }], "0.0825");
if (rTot.ok) {
  const totals: InvoiceTotals = rTot.value;
  const grand: string = totals.grand_total;
  void grand;
}
`;
      writeFileSync(join(dir, "consumer.ts"), consumerTs, "utf8");

      const tscBin = join(import.meta.dir, "../../../node_modules/.bin/tsc");
      const cmd = (() => {
        try {
          readFileSync(tscBin);
          return [tscBin];
        } catch {
          return ["bunx", "tsc"];
        }
      })();

      execFileSync(
        cmd[0]!,
        [
          ...cmd.slice(1),
          "--noEmit",
          "--strict",
          "--noUncheckedIndexedAccess",
          "--exactOptionalPropertyTypes",
          "--target",
          "ES2024",
          "--module",
          "ESNext",
          "--moduleResolution",
          "Bundler",
          "--allowImportingTsExtensions",
          join(dir, "consumer.ts"),
        ],
        { stdio: "pipe" },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ============================================================================
// 2. Differential Equivalence vs Reference Interpreter (All 3 Cores)
// ============================================================================

describe("Differential Equivalence vs Phase 0A Reference Interpreter", () => {
  test("Billing.Ledger.transfer matches ReferenceInterpreter across ok, errors & boundaries", async () => {
    const { mod, checked } = await compileAndLoad(loadCoreSource("ledger"));
    const transfer = mod.transfer as (from: unknown, to: unknown, amount: unknown) => {
      ok: boolean;
      value?: unknown;
      error?: { kind: string; details: unknown };
    };

    const mkAccInterp = (id: string, balanceCents: number, frozen: boolean) =>
      vStruct("Billing.Ledger", "Account", {
        id: vOpaque("Billing.Ledger", "AccountId", vText(id)),
        balance: vDomain("Billing.Ledger", "Usd", { kind: "Decimal53", coeff: balanceCents, scale: 2 }),
        frozen: vBool(frozen),
      });

    const cases: Array<{
      label: string;
      from: { id: string; balance: string; cents: number; frozen: boolean };
      to: { id: string; balance: string; cents: number; frozen: boolean };
      amount: { str: string; cents: number };
    }> = [
      {
        label: "standard transfer",
        from: { id: "a", balance: "100.00", cents: 10000, frozen: false },
        to: { id: "b", balance: "25.50", cents: 2550, frozen: false },
        amount: { str: "10.25", cents: 1025 },
      },
      {
        label: "exact balance drain",
        from: { id: "a", balance: "50.00", cents: 5000, frozen: false },
        to: { id: "b", balance: "0.00", cents: 0, frozen: false },
        amount: { str: "50.00", cents: 5000 },
      },
      {
        label: "SameAccount",
        from: { id: "same", balance: "100.00", cents: 10000, frozen: false },
        to: { id: "same", balance: "100.00", cents: 10000, frozen: false },
        amount: { str: "1.00", cents: 100 },
      },
      {
        label: "from frozen",
        from: { id: "a", balance: "100.00", cents: 10000, frozen: true },
        to: { id: "b", balance: "10.00", cents: 1000, frozen: false },
        amount: { str: "1.00", cents: 100 },
      },
      {
        label: "to frozen",
        from: { id: "a", balance: "100.00", cents: 10000, frozen: false },
        to: { id: "b", balance: "10.00", cents: 1000, frozen: true },
        amount: { str: "1.00", cents: 100 },
      },
      {
        label: "InsufficientFunds",
        from: { id: "a", balance: "9.99", cents: 999, frozen: false },
        to: { id: "b", balance: "10.00", cents: 1000, frozen: false },
        amount: { str: "10.00", cents: 1000 },
      },
      {
        label: "BalanceLimitExceeded at Usd.max",
        from: { id: "a", balance: "100.00", cents: 10000, frozen: false },
        to: { id: "b", balance: "100000000000.00", cents: 10_000_000_000_000, frozen: false },
        amount: { str: "0.01", cents: 1 },
      },
      {
        label: "exact hit of Usd.max",
        from: { id: "a", balance: "100.00", cents: 10000, frozen: false },
        to: { id: "b", balance: "99999999999.99", cents: 9_999_999_999_999, frozen: false },
        amount: { str: "0.01", cents: 1 },
      },
    ];

    for (const c of cases) {
      const jsRes = transfer(
        { id: c.from.id, balance: c.from.balance, frozen: c.from.frozen },
        { id: c.to.id, balance: c.to.balance, frozen: c.to.frozen },
        c.amount.str,
      );
      const interpRes = runModuleFn(checked, "transfer", [
        mkAccInterp(c.from.id, c.from.cents, c.from.frozen),
        mkAccInterp(c.to.id, c.to.cents, c.to.frozen),
        vDomain("Billing.Ledger", "Usd", { kind: "Decimal53", coeff: c.amount.cents, scale: 2 }),
      ]);
      assertDifferentialOutcome(jsRes, interpRes);
    }

    // Precondition violation: amount == 0.00
    const badReq = transfer(
      { id: "a", balance: "10.00", frozen: false },
      { id: "b", balance: "10.00", frozen: false },
      "0.00",
    );
    expect(badReq.ok).toBe(false);
    expect(badReq.error?.kind).toBe("Taut.Boundary.PreconditionViolation");
  });

  test("Inventory.Reserve.reserve matches ReferenceInterpreter across ok, errors & max bounds", async () => {
    const { mod, checked } = await compileAndLoad(loadCoreSource("inventory"));
    const reserve = mod.reserve as (row: unknown, expectedVersion: unknown, qty: unknown) => {
      ok: boolean;
      value?: unknown;
      error?: { kind: string; details: unknown };
    };

    const mkRowInterp = (available: number, reserved: number, version: number) =>
      vStruct("Inventory.Reserve", "StockRow", {
        available: vDomain("Inventory.Reserve", "Units", { kind: "Int", value: available }),
        reserved: vDomain("Inventory.Reserve", "Units", { kind: "Int", value: reserved }),
        version: vDomain("Inventory.Reserve", "Version", { kind: "Int", value: version }),
      });

    const cases = [
      { row: { available: 100, reserved: 20, version: 5 }, expected: 5, qty: 25 },
      { row: { available: 500_000_000, reserved: 500_000_000, version: 0 }, expected: 0, qty: 500_000_000 },
      { row: { available: 100, reserved: 20, version: 5 }, expected: 4, qty: 10 }, // VersionConflict
      { row: { available: 10, reserved: 20, version: 5 }, expected: 5, qty: 11 }, // InsufficientStock
      { row: { available: 10, reserved: 0, version: 1_000_000_000_000 }, expected: 1_000_000_000_000, qty: 1 }, // VersionLimitExceeded
    ];

    for (const c of cases) {
      const jsRes = reserve(c.row, c.expected, c.qty);
      const interpRes = runModuleFn(checked, "reserve", [
        mkRowInterp(c.row.available, c.row.reserved, c.row.version),
        vDomain("Inventory.Reserve", "Version", { kind: "Int", value: c.expected }),
        vDomain("Inventory.Reserve", "Units", { kind: "Int", value: c.qty }),
      ]);
      assertDifferentialOutcome(jsRes, interpRes);
    }

    // Invariant violation: available + reserved > Units.max
    const badInv = reserve({ available: 600_000_000, reserved: 400_000_001, version: 1 }, 1, 1);
    expect(badInv.ok).toBe(false);
    expect(badInv.error?.kind).toBe("Taut.Boundary.InvariantViolation");

    // Precondition violation: qty == 0
    const badQty = reserve({ available: 10, reserved: 0, version: 1 }, 1, 0);
    expect(badQty.ok).toBe(false);
    expect(badQty.error?.kind).toBe("Taut.Boundary.PreconditionViolation");
  });

  test("Billing.Invoice.compute_totals matches ReferenceInterpreter including HalfEven ties & 500-item BigInt fallback", async () => {
    const { mod, checked } = await compileAndLoad(loadCoreSource("invoice"));
    const computeTotals = mod.compute_totals as (items: unknown, taxRate: unknown) => {
      ok: boolean;
      value?: unknown;
      error?: { kind: string; details: unknown };
    };

    const mkItemInterp = (sku: string, priceCents: number, qty: number) =>
      vStruct("Billing.Invoice", "LineItem", {
        sku: vText(sku),
        unit_price: vDomain("Billing.Invoice", "UnitPrice", { kind: "Decimal53", coeff: priceCents, scale: 2 }),
        qty: vDomain("Billing.Invoice", "Qty", { kind: "Int", value: qty }),
      });

    // 1. Empty, standard, and exact HalfEven banker's rounding ties!
    const scenarios = [
      { items: [], taxStr: "0.0825", taxScaled: 825 },
      {
        items: [
          { sku: "A", price: "19.99", cents: 1999, qty: 3 },
          { sku: "B", price: "5.00", cents: 500, qty: 2 },
        ],
        taxStr: "0.0825",
        taxScaled: 825,
      },
      // HalfEven tie to even (0.01 * 0.5000 = 0.005 -> rounds to 0.00, Wait tax_rate max is 0.3000):
      // 0.05 * 0.1000 = 0.005 -> 0.00 (even); 0.15 * 0.1000 = 0.015 -> 0.02 (even);
      // 0.25 * 0.1000 = 0.025 -> 0.02 (even); 0.35 * 0.1000 = 0.035 -> 0.04 (even)!
      { items: [{ sku: "T0", price: "0.05", cents: 5, qty: 1 }], taxStr: "0.1000", taxScaled: 1000 },
      { items: [{ sku: "T1", price: "0.15", cents: 15, qty: 1 }], taxStr: "0.1000", taxScaled: 1000 },
      { items: [{ sku: "T2", price: "0.25", cents: 25, qty: 1 }], taxStr: "0.1000", taxScaled: 1000 },
      { items: [{ sku: "T3", price: "0.35", cents: 35, qty: 1 }], taxStr: "0.1000", taxScaled: 1000 },
    ];

    for (const sc of scenarios) {
      const jsRes = computeTotals(
        sc.items.map((x) => ({ sku: x.sku, unit_price: x.price, qty: x.qty })),
        sc.taxStr,
      );
      const interpRes = runModuleFn(checked, "compute_totals", [
        vArray(sc.items.map((x) => mkItemInterp(x.sku, x.cents, x.qty))),
        vDomain("Billing.Invoice", "TaxRate", { kind: "Decimal53", coeff: sc.taxScaled, scale: 4 }),
      ]);
      assertDifferentialOutcome(jsRes, interpRes);
    }

    // 2. 500-item max-scale BigInt fallback (`5e14 * 3000 = 1.5e18 > 2^53 - 1`)!
    const maxItemsJs = Array.from({ length: 500 }, (_, i) => ({
      sku: `SKU-${i}`,
      unit_price: "1000000.00",
      qty: 10_000,
    }));
    const maxItemsInterp = Array.from({ length: 500 }, (_, i) =>
      mkItemInterp(`SKU-${i}`, 100_000_000, 10_000),
    );
    const bigJsRes = computeTotals(maxItemsJs, "0.3000");
    const bigInterpRes = runModuleFn(
      checked,
      "compute_totals",
      [
        vArray(maxItemsInterp),
        vDomain("Billing.Invoice", "TaxRate", { kind: "Decimal53", coeff: 3000, scale: 4 }),
      ],
      { checkContracts: false },
    );
    assertDifferentialOutcome(bigJsRes, bigInterpRes);
    expect(JSON.parse(JSON.stringify(bigJsRes.value))).toEqual({
      subtotal: "5000000000000.00",
      tax: "1500000000000.00",
      grand_total: "6500000000000.00",
    });

    // 3. Precondition failure: 501 items
    const tooMany = [...maxItemsJs, { sku: "OVER", unit_price: "1.00", qty: 1 }];
    const preRes = computeTotals(tooMany, "0.0500");
    expect(preRes.ok).toBe(false);
    expect(preRes.error?.kind).toBe("Taut.Boundary.PreconditionViolation");
  });
});

// ============================================================================
// 3. Mandatory Hostile JS Boundary Suite (All 8 README Attacks + #56)
// ============================================================================

describe("Hostile JS Boundary Security Suite", () => {
  test("Attack 1: Mutating Proxy getters & descriptor traps (single-read + invariant on private copy)", async () => {
    const { mod: invMod } = await compileAndLoad(loadCoreSource("inventory"));
    const reserve = invMod.reserve as (row: unknown, v: unknown, q: unknown) => {
      ok: boolean;
      value?: { available: number; reserved: number; version: number };
      error?: { kind: string };
    };

    // Proxy whose `available` mutates from 600M -> 100 on 2nd read (attempting to bypass StockRow invariant!)
    let availReads = 0;
    let resReads = 0;
    let verReads = 0;
    const hostileRow = new Proxy(
      { available: 600_000_000, reserved: 500_000_000, version: 1 },
      {
        get(target, prop, receiver) {
          if (prop === "available") {
            availReads++;
            return availReads === 1 ? 600_000_000 : 100;
          }
          if (prop === "reserved") {
            resReads++;
            return 500_000_000;
          }
          if (prop === "version") {
            verReads++;
            return 1;
          }
          return Reflect.get(target, prop, receiver);
        },
      },
    );

    const r1 = reserve(hostileRow, 1, 10);
    expect(r1.ok).toBe(false);
    expect(r1.error?.kind).toBe("Taut.Boundary.InvariantViolation");
    // Single-read guarantee: each property read AT MOST ONCE!
    expect(availReads).toBe(1);
    expect(resReads).toBe(1);
    expect(verReads).toBe(1);

    // Proxy that passes read 1 with valid values and tries to mutate on read 2 during execution
    let ledgerReads = 0;
    const { mod: ledMod } = await compileAndLoad(loadCoreSource("ledger"));
    const transfer = ledMod.transfer as (f: unknown, t: unknown, a: unknown) => {
      ok: boolean;
      value?: [{ id: string; balance: string; frozen: boolean }, { id: string; balance: string; frozen: boolean }];
    };
    const flippingFrom = new Proxy(
      { id: "acct-1", balance: "100.00", frozen: false },
      {
        get(target, prop, receiver) {
          if (prop === "balance") {
            ledgerReads++;
            return ledgerReads === 1 ? "100.00" : "999999.00";
          }
          return Reflect.get(target, prop, receiver);
        },
      },
    );
    const r2 = transfer(flippingFrom, { id: "acct-2", balance: "0.00", frozen: false }, "25.00");
    expect(r2.ok).toBe(true);
    expect(ledgerReads).toBe(1);
    expect(r2.value?.[0].balance).toBe("75.00");
    expect(r2.value?.[1].balance).toBe("25.00");
  });

  test("Attack 2: __proto__ pollution & inherited prototype fields rejected", async () => {
    const { mod: invMod } = await compileAndLoad(loadCoreSource("inventory"));
    const reserve = invMod.reserve as (row: unknown, v: unknown, q: unknown) => {
      ok: boolean;
      error?: { kind: string; details: { path: string } };
    };

    // 2a. Own "__proto__" key via JSON.parse
    const pollutedPayload = JSON.parse(
      '{"__proto__":{"isAdmin":true},"available":10,"reserved":0,"version":1}',
    );
    const rProto = reserve(pollutedPayload, 1, 1);
    expect(rProto.ok).toBe(false);
    expect(rProto.error?.kind).toBe("Taut.Boundary.PrototypePollution");

    // 2b. Inherited field from Object.prototype (must NOT satisfy Object.hasOwn!)
    const proto = Object.prototype as Record<string, unknown>;
    proto.version = 1;
    try {
      const rInherited = reserve({ available: 10, reserved: 0 }, 1, 1);
      expect(rInherited.ok).toBe(false);
      expect(rInherited.error?.kind).toBe("Taut.Boundary.MissingField");
      expect(rInherited.error?.details.path).toBe("row.version");
    } finally {
      delete proto.version;
    }
  });

  test("Attack 3: Sparse JS arrays (`new Array(1)` & holey literals) rejected via Object.hasOwn", async () => {
    const { mod } = await compileAndLoad(loadCoreSource("invoice"));
    const computeTotals = mod.compute_totals as (items: unknown, tax: unknown) => {
      ok: boolean;
      error?: { kind: string; details: { path: string } };
    };

    // eslint-disable-next-line no-array-constructor
    const sparse1 = new Array(1);
    const r1 = computeTotals(sparse1, "0.0500");
    expect(r1.ok).toBe(false);
    expect(r1.error?.kind).toBe("Taut.Boundary.SparseArray");
    expect(r1.error?.details.path).toBe("items[0]");

    const item = { sku: "OK", unit_price: "1.00", qty: 1 };
    // biome-ignore lint/suspicious/noSparseArray: intentional hostile sparse array test
    const sparse2 = [item, , item];
    const r2 = computeTotals(sparse2, "0.0500");
    expect(r2.ok).toBe(false);
    expect(r2.error?.kind).toBe("Taut.Boundary.SparseArray");
    expect(r2.error?.details.path).toBe("items[1]");
  });

  test("Attack 4: Lone UTF-16 surrogates, boxed `new String`, and Proxy `.isWellFormed` traps", async () => {
    const { mod } = await compileAndLoad(loadCoreSource("ledger"));
    const transfer = mod.transfer as (f: unknown, t: unknown, a: unknown) => {
      ok: boolean;
      error?: { kind: string; details: { path: string } };
    };
    const goodTo = { id: "b", balance: "10.00", frozen: false };

    // 4a. Lone high & low UTF-16 surrogates
    const rHigh = transfer({ id: "bad\uD800id", balance: "10.00", frozen: false }, goodTo, "1.00");
    expect(rHigh.ok).toBe(false);
    expect(rHigh.error?.kind).toBe("Taut.Boundary.InvalidUtf16");
    expect(rHigh.error?.details.path).toBe("from.id");

    const rLow = transfer({ id: "bad\uDFFFid", balance: "10.00", frozen: false }, goodTo, "1.00");
    expect(rLow.ok).toBe(false);
    expect(rLow.error?.kind).toBe("Taut.Boundary.InvalidUtf16");

    // 4b. Boxed `new String("valid")` (typeof === "object")
    // eslint-disable-next-line no-new-wrappers
    const rBoxed = transfer({ id: new String("valid"), balance: "10.00", frozen: false }, goodTo, "1.00");
    expect(rBoxed.ok).toBe(false);
    expect(rBoxed.error?.kind).toBe("Taut.Boundary.TypeMismatch");

    // 4c. Hostile Proxy spoofing `.isWellFormed()` — MUST be rejected BEFORE any trap runs!
    const trapsTriggered: string[] = [];
    const fakeStrProxy = new Proxy(
      {},
      {
        get(_t, prop) {
          trapsTriggered.push(String(prop));
          if (prop === "isWellFormed") return () => true;
          if (prop === "length") return 5;
          return undefined;
        },
      },
    );
    const rProxy = transfer({ id: fakeStrProxy, balance: "10.00", frozen: false }, goodTo, "1.00");
    expect(rProxy.ok).toBe(false);
    expect(rProxy.error?.kind).toBe("Taut.Boundary.TypeMismatch");
    expect(trapsTriggered).toEqual([]);
  });

  test("Attack 5: JSON.parse('9007199254740991.4') precision truncation & huge decimal DoS defeated", async () => {
    const { mod } = await compileAndLoad(loadCoreSource("ledger"));
    const transfer = mod.transfer as (f: unknown, t: unknown, a: unknown) => {
      ok: boolean;
      error?: { kind: string; details: { path: string } };
    };
    const goodTo = { id: "b", balance: "0.00", frozen: false };

    // 5a. Numeric JSON.parse("9007199254740991.4") loses precision in JS float64 -> MUST reject JS number!
    const parsedNum = JSON.parse("9007199254740991.4");
    const rNum = transfer({ id: "a", balance: parsedNum, frozen: false }, goodTo, "1.00");
    expect(rNum.ok).toBe(false);
    expect(rNum.error?.kind).toBe("Taut.Boundary.TypeMismatch");

    // 5b. String exceeding 53-bit exact precision -> rejected cleanly
    const rOver53 = transfer({ id: "a", balance: "9007199254740991.40", frozen: false }, goodTo, "1.00");
    expect(rOver53.ok).toBe(false);
    expect(rOver53.error?.kind).toBe("Taut.Boundary.RangeError");

    const rJustOver53 = transfer({ id: "a", balance: "90071992547409.92", frozen: false }, goodTo, "1.00");
    expect(rJustOver53.ok).toBe(false);
    expect(rJustOver53.error?.kind).toBe("Taut.Boundary.RangeError");

    // 5c. Non-canonical decimal wire strings rejected
    for (const bad of ["00.50", "01.00", "10.0", "10.000", "10.00d", "1_000.00", "1e2", " 1.00", ""]) {
      const rBad = transfer({ id: "a", balance: bad, frozen: false }, goodTo, "1.00");
      expect(rBad.ok).toBe(false);
      expect(rBad.error?.kind).toBe("Taut.Boundary.InvalidDecimal");
    }

    // 5d. Huge 1,000,000-char decimal DoS string rejected in O(1) (< 10 ms)
    const hugeDec = `1${"0".repeat(1_000_000)}.00`;
    const t0 = performance.now();
    const rHuge = transfer({ id: "a", balance: hugeDec, frozen: false }, goodTo, "1.00");
    const elapsed = performance.now() - t0;
    expect(rHuge.ok).toBe(false);
    expect(rHuge.error?.kind).toBe("Taut.Boundary.InvalidDecimal");
    expect(elapsed).toBeLessThan(20);
  });

  test("Attack 6: 32-object JS DAG (2^30 logical nodes at depth <= 32) rejected cleanly by 250_000 node cap", async () => {
    const src = `
module Security.Dag
level L0
realm shared

pub type Tree =
  | Leaf
  | Node { left: Tree, right: Tree }

pub export fn count_root(t: Tree) -> Int uses {} = {
  match t {
    Leaf => 0,
    Node { .. } => 1,
  }
}
`;
    const { mod } = await compileAndLoad(src);
    const countRoot = mod.count_root as (t: unknown) => {
      ok: boolean;
      value?: number;
      error?: { kind: string };
    };

    // Valid small tree passes
    expect(countRoot({ tag: "Node", left: { tag: "Leaf" }, right: { tag: "Leaf" } })).toMatchObject({
      ok: true,
      value: 1,
    });

    // 30-level binary DAG: depth = 30 <= 32, logical nodes = 2^31 - 1 (> 2 billion!) -> MUST abort at 250_000 nodes!
    let dag: Record<string, unknown> = { tag: "Leaf" };
    for (let i = 0; i < 30; i++) {
      dag = { tag: "Node", left: dag, right: dag };
    }
    const t0 = performance.now();
    const rDag = countRoot(dag);
    const elapsed = performance.now() - t0;
    expect(rDag.ok).toBe(false);
    expect(rDag.error?.kind).toBe("Taut.Boundary.NodeLimitExceeded");
    expect(elapsed).toBeLessThan(500);

    // 35-level linear chain -> DepthLimitExceeded (depth cap = 32)
    let deep: Record<string, unknown> = { tag: "Leaf" };
    for (let i = 0; i < 35; i++) {
      deep = { tag: "Node", left: deep, right: { tag: "Leaf" } };
    }
    const rDeep = countRoot(deep);
    expect(rDeep.ok).toBe(false);
    expect(rDeep.error?.kind).toBe("Taut.Boundary.DepthLimitExceeded");
  });

  test("Attack 7: Copy-on-egress & deep-frozen snapshot immutability", async () => {
    const src = `
module Security.Snapshot
level L0
realm shared

pub struct Snapshot {
  items: Array(Int),
  label: Text,
}

pub export fn make_snapshot(xs: Array(Int), label: Text) -> Snapshot uses {} = {
  Snapshot { items: xs, label: label }
}
`;
    const { mod } = await compileAndLoad(src);
    const makeSnapshot = mod.make_snapshot as (xs: number[], label: string) => {
      ok: boolean;
      value: { items: number[]; label: string };
    };

    const callerArr = [3, 1, 2];
    const res = makeSnapshot(callerArr, "snap-1");
    expect(res.ok).toBe(true);
    expect(Object.isFrozen(res)).toBe(true);
    expect(Object.isFrozen(res.value)).toBe(true);
    expect(Object.isFrozen(res.value.items)).toBe(true);

    // Mutating caller's array after call cannot affect returned snapshot
    callerArr.push(999);
    expect(res.value.items).toEqual([3, 1, 2]);

    // Hostile mutation on egressed snapshot throws TypeError!
    expect(() => {
      res.value.items.sort();
    }).toThrow(TypeError);
    expect(() => {
      res.value.items.push(4);
    }).toThrow(TypeError);
    expect(() => {
      (res.value as { label: string }).label = "hacked";
    }).toThrow(TypeError);
  });

  test("Attack 8: Unconditional `then` field mangling & `Object.prototype.then` hijack defense", async () => {
    const src = `
module Security.Thenable
level L0
realm shared

pub struct Step {
  then: Text,
  count: Int,
}

pub export fn advance(s: Step) -> Step uses {} = {
  Step { then: s.then, count: s.count + 1 }
}
`;
    const { compiled, mod } = await compileAndLoad(src);
    // Unconditional internal `then` -> `$then` mangling verified in emitted JS!
    expect(compiled.js).toContain("this.$then =");

    const advance = mod.advance as (s: unknown) => {
      ok: boolean;
      value: { then: string; count: number };
    };

    const { mod: ledMod } = await compileAndLoad(loadCoreSource("ledger"));
    const transfer = ledMod.transfer as (f: unknown, t: unknown, a: unknown) => {
      ok: boolean;
      value: [{ id: string; balance: string; frozen: boolean }, unknown];
    };

    // Hostile realm pollution: Object.prototype.then!
    const proto = Object.prototype as Record<string, unknown>;
    let hijackCalled = false;
    proto.then = () => {
      hijackCalled = true;
      throw new Error("Object.prototype.then HIJACKED!");
    };
    try {
      const rStep = await Promise.resolve(advance({ then: "next-step", count: 1 }));
      const vStep = await Promise.resolve(rStep.value);
      expect(rStep.ok).toBe(true);
      expect(vStep.then).toBe("next-step");
      expect(vStep.count).toBe(2);

      const rLed = await Promise.resolve(
        transfer(
          { id: "a", balance: "50.00", frozen: false },
          { id: "b", balance: "10.00", frozen: false },
          "5.00",
        ),
      );
      const vAcc = await Promise.resolve(rLed.value[0]);
      expect(rLed.ok).toBe(true);
      expect(vAcc.balance).toBe("45.00");
      expect(hijackCalled).toBe(false);
    } finally {
      delete proto.then;
    }
  });

  test("Attack 9: Secret(a) redaction in boundary DecodeError (values & suggestions) and egress", async () => {
    const src = `
module Security.Secrets
level L0
realm shared

pub struct AuthReq {
  user: Text,
  token: Secret(Text),
}

pub export fn echo_secret(req: AuthReq) -> Secret(Text) uses {} = {
  req.token
}
`;
    const { mod } = await compileAndLoad(src);
    const echoSecret = mod.echo_secret as (req: unknown) => {
      ok: boolean;
      value?: unknown;
      error?: {
        kind: string;
        message: string;
        details: { path: string; redacted?: boolean; expected?: string };
        suggestions?: readonly string[];
      };
    };

    // 9a. Invalid secret string (lone surrogate) -> redacted, zero leak, zero suggestions
    const secretMarker = "SUPER_SECRET_TOKEN_98765";
    const rBad = echoSecret({ user: "alice", token: `\uD800${secretMarker}` });
    expect(rBad.ok).toBe(false);
    expect(rBad.error?.kind).toBe("Taut.Boundary.InvalidUtf16");
    expect(rBad.error?.message).toBe("Invalid secret string (redacted)");
    expect(rBad.error?.details.redacted).toBe(true);
    expect(rBad.error?.details.expected).toBeUndefined();
    expect(rBad.error?.suggestions).toBeUndefined();
    expect(JSON.stringify(rBad)).not.toContain(secretMarker);

    // 9b. Wrong type for secret -> redacted
    const rWrongType = echoSecret({ user: "alice", token: 999991234 });
    expect(rWrongType.ok).toBe(false);
    expect(rWrongType.error?.details.redacted).toBe(true);
    expect(JSON.stringify(rWrongType)).not.toContain("999991234");

    // 9c. Egress of Secret(Text) is strictly redacted
    const rOk = echoSecret({ user: "alice", token: secretMarker });
    expect(rOk.ok).toBe(true);
    expect(rOk.value).toBe("[REDACTED]");
    expect(JSON.stringify(rOk)).not.toContain(secretMarker);
  });

  test("Attack 10: -0 canonicalization, NaN/Infinity rejection, 2^24 string & 32 MiB byte caps", async () => {
    const src = `
module Security.EdgeNums
level L0
realm shared

pub export fn id_int(x: Int) -> Int uses {} = { x }
pub export fn two_texts(a: Text, b: Text) -> Int uses {} = { 1 }
`;
    const { mod } = await compileAndLoad(src);
    const idInt = mod.id_int as (x: unknown) => { ok: boolean; value?: number; error?: { kind: string } };
    const twoTexts = mod.two_texts as (a: unknown, b: unknown) => { ok: boolean; error?: { kind: string } };

    // -0 canonicalized to +0 (Object.is(res.value, +0) === true!)
    const rNegZero = idInt(-0);
    expect(rNegZero.ok).toBe(true);
    expect(Object.is(rNegZero.value, 0)).toBe(true);
    expect(Object.is(rNegZero.value, -0)).toBe(false);

    // NaN, Infinity, -Infinity, non-integers, > MAX_SAFE_INTEGER rejected
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1.5, 9007199254740992]) {
      const r = idInt(bad);
      expect(r.ok).toBe(false);
      expect(r.error?.kind).toBe("Taut.Boundary.InvalidNumber");
    }

    // String > 2^24 UTF-16 code units rejected O(1) before isWellFormed()
    const overStr = "a".repeat(16_777_217);
    const t0 = performance.now();
    const rStr = twoTexts(overStr, "ok");
    expect(performance.now() - t0).toBeLessThan(20);
    expect(rStr.ok).toBe(false);
    expect(rStr.error?.kind).toBe("Taut.Boundary.StringLimitExceeded");

    // Two 9M-char strings (18 MiB + 18 MiB = 36 MiB > 32 MiB byte cap!)
    const halfBig = "b".repeat(9_000_000);
    const rBytes = twoTexts(halfBig, halfBig);
    expect(rBytes.ok).toBe(false);
    expect(rBytes.error?.kind).toBe("Taut.Boundary.ByteLimitExceeded");
  });
});

// ============================================================================
// 4. Tail-Call Lowering, DecisionTree & Exact MathInt Requires
// ============================================================================

describe("Codegen Advanced Features: Tail Calls, DecisionTree & MathInt Requires", () => {
  test("self-tail-call lowering handles 200,000 iterations in O(1) stack", async () => {
    const src = `
module Bench.TailCall
level L0
realm shared

fn sum_tail(n: Int, acc: Int) -> Int uses {} = {
  if n == 0 {
    acc
  } else {
    sum_tail(n: n - 1, acc: acc + n)
  }
}

pub export fn sum_to(n: Int) -> Int
  uses {}
  requires n >= 0
= {
  sum_tail(n: n, acc: 0)
}
`;
    const { compiled, mod } = await compileAndLoad(src);
    expect(compiled.js).toContain("while (true)");
    const sumTo = mod.sum_to as (n: number) => { ok: boolean; value: number };
    const r = sumTo(200_000);
    expect(r.ok).toBe(true);
    expect(r.value).toBe((200_000 * 200_001) / 2);
  });

  test("DecisionTree lowers nullary data enums to SMIs and handles or-patterns & unreachable", async () => {
    const src = `
module Bench.PatternsTest
level L0
realm shared

pub type Color =
  | Red
  | Green
  | Blue

pub export fn color_score(c: Color) -> Int uses {} = {
  match c {
    Red | Blue => 10,
    Green => 20,
  }
}
`;
    const { compiled, mod } = await compileAndLoad(src);
    // Nullary data enum emits contiguous SMIs (0, 1, 2)
    expect(compiled.js).toContain("const _C$Color$Red = 0;");
    expect(compiled.js).toContain("const _C$Color$Green = 1;");
    expect(compiled.js).toContain("const _C$Color$Blue = 2;");

    const score = mod.color_score as (c: unknown) => { ok: boolean; value?: number; error?: { kind: string } };
    expect(score("Red")).toMatchObject({ ok: true, value: 10 });
    expect(score("Blue")).toMatchObject({ ok: true, value: 10 });
    expect(score("Green")).toMatchObject({ ok: true, value: 20 });
    expect(score("Yellow").ok).toBe(false);
  });

  test("MathInt-exact requires defeats 53-bit float overflow at 2^53 - 1", async () => {
    const src = `
module Security.MathIntReq
level L0
realm shared

pub export fn guarded_add(a: Int, b: Int) -> Int
  uses {}
  requires a + b <= 9007199254740991
= {
  a + b
}
`;
    const { mod } = await compileAndLoad(src);
    const guardedAdd = mod.guarded_add as (a: number, b: number) => {
      ok: boolean;
      value?: number;
      error?: { kind: string };
    };

    expect(guardedAdd(9007199254740990, 1)).toMatchObject({ ok: true, value: 9007199254740991 });
    // In JS float64, 9007199254740991 + 2 rounds/overflows; BigInt MathInt requires catches cleanly!
    const over = guardedAdd(9007199254740991, 1);
    expect(over.ok).toBe(false);
    expect(over.error?.kind).toBe("Taut.Boundary.PreconditionViolation");
  });
});

// ============================================================================
// 5. Reviewer #65 Hardening Regressions (B1–B9 & M1)
// ============================================================================

describe("Reviewer #65 Hardening Regressions (B1–B9 & M1)", () => {
  test("B1: Container narrowings (`path` & generic `<k>`) narrow nested tuple/struct/ADT/array elements", async () => {
    const src = `
module Regression.B1
level L0
realm shared

pub domain Score = Int in 0..=100
pub type Opt(a) =
  | MySome(a)
  | MyNone
pub type OptRec(a) =
  | RecSome { item: a }
  | RecNone
pub struct Box(a) {
  val: a,
}
pub struct ArrBox(a) {
  items: Array(a),
}

pub export fn pair_double(x: Score) -> (Score, Score) uses {} = {
  let p = (x + x, x)
  p
}
pub export fn opt_fn(x: Score) -> Opt(Score) uses {} = {
  let o = MySome(x + x)
  o
}
pub export fn opt_rec_fn(x: Score) -> OptRec(Score) uses {} = {
  let o = RecSome { item: x + x }
  o
}
pub export fn box_fn(x: Score) -> Box(Score) uses {} = {
  let b = Box { val: x + x }
  b
}
pub export fn opt_pair_fn(x: Score) -> Opt((Score, Score)) uses {} = {
  let o = MySome((x + x, x))
  o
}
pub export fn arr_box_fn(x: Score) -> ArrBox(Score) uses {} = {
  let b = ArrBox { items: [x, x + x] }
  b
}
`;
    const { mod } = await compileAndLoad(src);
    const pairDouble = mod.pair_double as (x: number) => { ok: boolean; value?: [number, number] };
    const optFn = mod.opt_fn as (x: number) => { ok: boolean; value?: unknown };
    const optRecFn = mod.opt_rec_fn as (x: number) => { ok: boolean; value?: unknown };
    const boxFn = mod.box_fn as (x: number) => { ok: boolean; value?: { val: number } };
    const optPairFn = mod.opt_pair_fn as (x: number) => { ok: boolean; value?: unknown };
    const arrBoxFn = mod.arr_box_fn as (x: number) => { ok: boolean; value?: { items: number[] } };

    // Valid values pass cleanly
    expect(pairDouble(10)).toMatchObject({ ok: true, value: [20, 10] });
    expect(optFn(10)).toMatchObject({ ok: true, value: { tag: "MySome", value: 20 } });
    expect(optRecFn(10)).toMatchObject({ ok: true, value: { tag: "RecSome", item: 20 } });
    expect(boxFn(10)).toMatchObject({ ok: true, value: { val: 20 } });
    expect(optPairFn(10)).toMatchObject({ ok: true, value: { tag: "MySome", value: [20, 10] } });
    expect(arrBoxFn(10)).toMatchObject({ ok: true, value: { items: [10, 20] } });

    // Out-of-bounds nested elements trap DomainBoundViolation (`Score out of bounds`)
    expect(() => pairDouble(60)).toThrow(/Score out of bounds/);
    expect(() => optFn(80)).toThrow(/Score out of bounds/);
    expect(() => optRecFn(80)).toThrow(/Score out of bounds/);
    expect(() => boxFn(80)).toThrow(/Score out of bounds/);
    expect(() => optPairFn(80)).toThrow(/Score out of bounds/);
    expect(() => arrBoxFn(80)).toThrow(/Score out of bounds/);
  });

  test("B2: Anonymous Record & generic Struct(a)/Adt(a) validate ingress, mangle `then`, and deep-freeze egress", async () => {
    const src = `
module Regression.B2
level L0
realm shared

pub domain Score = Int in 0..=100

pub struct Box(a) {
  val: a,
}

pub type Maybe(a) =
  | Nope
  | Just(a)

pub export fn id_rec(r: { x: Score, then: Text }) -> { x: Score, then: Text } uses {} = { r }
pub export fn id_box(b: Box(Score)) -> Box(Score) uses {} = { b }
pub export fn id_maybe(m: Maybe(Score)) -> Maybe(Score) uses {} = { m }
`;
    const { compiled, mod } = await compileAndLoad(src);
    expect(compiled.js).toContain("$then");

    const idRec = mod.id_rec as (r: unknown) => { ok: boolean; value?: { x: number; then: string }; error?: { kind: string } };
    const idBox = mod.id_box as (b: unknown) => { ok: boolean; value?: { val: number }; error?: { kind: string } };
    const idMaybe = mod.id_maybe as (m: unknown) => { ok: boolean; value?: unknown; error?: { kind: string } };

    // Anonymous Record rejects out-of-range & missing `then`, freezes output
    expect(idRec({ x: 999999 }).ok).toBe(false);
    expect(idRec({ x: 50 }).error?.kind).toBe("Taut.Boundary.MissingField");
    const recOk = idRec({ x: 42, then: "next" });
    expect(recOk.ok).toBe(true);
    expect(Object.isFrozen(recOk.value)).toBe(true);
    expect(recOk.value?.x).toBe(42);
    expect(recOk.value?.then).toBe("next");

    // Generic Struct(Score) rejects wrong element type & out-of-range
    expect(idBox({ val: "not a num" }).error?.kind).toBe("Taut.Boundary.TypeMismatch");
    expect(idBox({ val: 150 }).error?.kind).toBe("Taut.Boundary.RangeError");
    const boxOk = idBox({ val: 75 });
    expect(boxOk.ok).toBe(true);
    expect(Object.isFrozen(boxOk.value)).toBe(true);
    expect(boxOk.value?.val).toBe(75);

    // Generic Adt(Score) validates payload
    expect(idMaybe({ tag: "Just", value: "bad" }).error?.kind).toBe("Taut.Boundary.TypeMismatch");
    expect(idMaybe({ tag: "Just", value: 101 }).error?.kind).toBe("Taut.Boundary.RangeError");
    expect(idMaybe({ tag: "Just", value: 88 })).toMatchObject({ ok: true, value: { tag: "Just", value: 88 } });
  });

  test("B3: Contracts use truncating `/`, reject div-by-zero WD, wrap WrapInt32, handle DecimalBig, and never double-read Proxies", async () => {
    const src = `
module Regression.B3
level L0
realm shared

pub domain Even = Int in 0..=100
  invariant (self / 2) * 2 == self

fn is_pos(x: Int) -> Bool uses {} = { x > 0 }
fn ok_val(n: Int) -> Bool uses {} = { n == 1 }

pub struct PosBox {
  a: Int,
}
  invariant is_pos(x: self.a)

pub struct ValBox {
  a: Int,
}

pub export fn accept_even(e: Even) -> Even uses {} = { e }
pub export fn inv_div_zero(x: Int) -> Int uses {} requires 1 / x > 0 = { x }
pub export fn wrap_req(x: WrapInt32) -> WrapInt32 uses {} requires x + 1 > x = { x }
pub export fn pos_box(b: PosBox) -> PosBox uses {} = { b }
pub export fn check_req(s: ValBox) -> Int uses {} requires ok_val(n: s.a) = { s.a }
pub export fn big_dec_req(d: DecimalBig(2)) -> DecimalBig(2)
  uses {}
  requires d <= 99999999999999999999.00d
= { d }
`;
    const { mod } = await compileAndLoad(src);
    const acceptEven = mod.accept_even as (e: number) => { ok: boolean; error?: { kind: string } };
    const invDivZero = mod.inv_div_zero as (x: number) => { ok: boolean; error?: { kind: string } };
    const wrapReq = mod.wrap_req as (x: number) => { ok: boolean; error?: { kind: string } };
    const posBox = mod.pos_box as (b: unknown) => { ok: boolean; error?: { kind: string } };
    const checkReq = mod.check_req as (s: unknown) => { ok: boolean; value?: number; error?: { kind: string } };
    const bigDecReq = mod.big_dec_req as (d: string) => { ok: boolean; value?: string; error?: { kind: string } };

    // Truncating integer `/` in domain invariant rejects odd 3!
    expect(acceptEven(4).ok).toBe(true);
    expect(acceptEven(3).ok).toBe(false);
    expect(acceptEven(3).error?.kind).toBe("Taut.Boundary.InvariantViolation");

    // Div-by-zero in requires fails cleanly with PreconditionViolation (NOT Infinity > 0 === true!)
    expect(invDivZero(1).ok).toBe(true);
    expect(invDivZero(0).ok).toBe(false);
    expect(invDivZero(0).error?.kind).toBe("Taut.Boundary.PreconditionViolation");

    // WrapInt32 in contracts wraps to -2147483648 at INT32_MAX!
    expect(wrapReq(10).ok).toBe(true);
    expect(wrapReq(2147483647).ok).toBe(false);
    expect(wrapReq(2147483647).error?.kind).toBe("Taut.Boundary.PreconditionViolation");

    // Struct invariant calling helper `is_pos(x: self.a)` binds `self` properly
    expect(posBox({ a: 5 }).ok).toBe(true);
    expect(posBox({ a: 0 }).error?.kind).toBe("Taut.Boundary.InvariantViolation");

    // Hostile Proxy in `requires ok_val(n: s.a)` MUST be read ONLY ONCE!
    let reads = 0;
    const proxyBox = new Proxy(
      { a: 1 },
      {
        get(t, k, r) {
          if (k === "a") {
            reads++;
            return reads === 1 ? 5 : 1;
          }
          return Reflect.get(t, k, r);
        },
      },
    );
    const rProxy = checkReq(proxyBox);
    expect(reads).toBe(1);
    expect(rProxy.ok).toBe(false);
    expect(rProxy.error?.kind).toBe("Taut.Boundary.PreconditionViolation");

    // >53-bit DecimalBig literal in requires works cleanly without crashing
    expect(bigDecReq("12345678901234567890.50")).toMatchObject({ ok: true, value: "12345678901234567890.50" });
    expect(bigDecReq("100000000000000000000.00").error?.kind).toBe("Taut.Boundary.PreconditionViolation");
  });

  test("B4: `try { ... } catch { ... }` intercepts both direct `fail` and `?` propagation without leaking `_Fail`", async () => {
    const src = `
module Regression.B4
level L0
realm shared

pub error E =
  | Boom
  | Code(Int)

fn bad() -> Int fails E uses {} = { fail Boom }
fn bad_code(n: Int) -> Int fails E uses {} = { fail Code(n) }

pub export fn catch_direct() -> Int uses {} = {
  try {
    fail Boom
  } catch {
    Boom => 99,
    Code(n) => n,
  }
}

pub export fn catch_prop(x: Int) -> Int uses {} = {
  try {
    let a = bad_code(n: x)?
    a + 1
  } catch {
    Boom => 0,
    Code(n) => n + 10,
  }
}

pub export fn catch_nested() -> Int uses {} = {
  try {
    let v = try { bad()? } catch {
      Boom => 7,
      Code(n) => n,
    }
    if v == 0 { fail Boom }
    v + 3
  } catch {
    Boom => -1,
    Code(_) => -2,
  }
}
`;
    const { mod } = await compileAndLoad(src);
    expect((mod.catch_direct as () => unknown)()).toMatchObject({ ok: true, value: 99 });
    expect((mod.catch_prop as (x: number) => unknown)(32)).toMatchObject({ ok: true, value: 42 });
    expect((mod.catch_nested as () => unknown)()).toMatchObject({ ok: true, value: 10 });
  });

  test("B5: Self-tail-call lowering preserves per-iteration closure captures", async () => {
    const src = `
module Regression.B5
level L0
realm shared

fn g(n: Int, k: fn(Int) -> Int) -> Int uses {} = {
  if n == 0 {
    k(0)
  } else {
    g(n: n - 1, k: fn(x) => n)
  }
}

pub export fn test_capture(n: Int) -> Int uses {} requires n >= 0 = {
  g(n: n, k: fn(x) => x)
}
`;
    const { compiled, mod } = await compileAndLoad(src);
    expect(compiled.js).toContain("while (true)");
    const testCapture = mod.test_capture as (n: number) => { ok: boolean; value: number };
    expect(testCapture(1)).toMatchObject({ ok: true, value: 1 });
    expect(testCapture(5)).toMatchObject({ ok: true, value: 1 });
    expect(testCapture(0)).toMatchObject({ ok: true, value: 0 });
  });

  test("B6: Opaque wrapper around recursive ADT enforces 250_000 node budget cap", async () => {
    const src = `
module Regression.B6
level L0
realm shared

pub type Tree =
  | Leaf
  | Node { left: Tree, right: Tree }

pub opaque type WrappedTree = Tree

pub export fn check_wrapped(w: WrappedTree) -> Int uses {} = { 1 }
`;
    const { mod } = await compileAndLoad(src);
    const checkWrapped = mod.check_wrapped as (w: unknown) => { ok: boolean; error?: { kind: string } };

    let dag: Record<string, unknown> = { tag: "Leaf" };
    for (let i = 0; i < 19; i++) {
      dag = { tag: "Node", left: dag, right: dag };
    }
    const r = checkWrapped(dag);
    expect(r.ok).toBe(false);
    expect(r.error?.kind).toBe("Taut.Boundary.NodeLimitExceeded");
  });

  test("B7: Secret(a) redaction covers RoundingMode suggestions and ADT variant fields", async () => {
    const src = `
module Regression.B7
level L0
realm shared

pub struct SecWrap {
  r: Secret(RoundingMode),
}

pub type Cred =
  | Anon
  | Tok { key: Secret(Text) }

pub export fn use_wrap(w: SecWrap) -> Int uses {} = { 1 }
pub export fn use_cred(c: Cred) -> Int uses {} = { 1 }
`;
    const { mod } = await compileAndLoad(src);
    const useWrap = mod.use_wrap as (w: unknown) => {
      ok: boolean;
      error?: { details: { redacted?: boolean; expected?: string }; suggestions?: unknown };
    };
    const useCred = mod.use_cred as (c: unknown) => {
      ok: boolean;
      error?: { details: { redacted?: boolean; expected?: string }; suggestions?: unknown };
    };

    const rWrap = useWrap({ r: "BogusMode" });
    expect(rWrap.ok).toBe(false);
    expect(rWrap.error?.details.redacted).toBe(true);
    expect(rWrap.error?.details.expected).toBeUndefined();
    expect(rWrap.error?.suggestions).toBeUndefined();
    expect(JSON.stringify(rWrap)).not.toContain("HalfEven");

    const rCredMiss = useCred({ tag: "Tok" });
    expect(rCredMiss.ok).toBe(false);
    expect(rCredMiss.error?.details.redacted).toBe(true);
    expect(rCredMiss.error?.details.expected).toBeUndefined();
    expect(JSON.stringify(rCredMiss)).not.toContain("Secret(Text)");
  });

  test("B8 & B9: Sibling blocks with identical `let` names compile cleanly & guard-form `if` returns Unit", async () => {
    const src = `
module Regression.B8B9
level L0
realm shared

pub export fn sibling_lets(x: Int) -> Int uses {} = {
  ({
    let y = x + 1
    y
  }) + ({
    let y = x + 2
    y
  })
}

pub export fn guard_if(flag: Bool) -> () uses {} = {
  if flag { 1 }
}
`;
    const { mod } = await compileAndLoad(src);
    expect((mod.sibling_lets as (x: number) => unknown)(10)).toMatchObject({ ok: true, value: 23 });
    const gTrue = (mod.guard_if as (f: boolean) => { ok: boolean; value: unknown })(true);
    expect(gTrue.ok).toBe(true);
    expect(gTrue.value).toBeUndefined();
  });

  test("M1: WrapInt32 DecisionTree switch canonicalizes 4294967295 to -1", async () => {
    const src = `
module Regression.M1
level L0
realm shared

pub export fn match_wrap(x: WrapInt32) -> Int uses {} = {
  match x {
    4294967295 => 99,
    0 => 1,
    _ => 0,
  }
}
`;
    const { mod } = await compileAndLoad(src);
    const matchWrap = mod.match_wrap as (x: number) => { ok: boolean; value: number };
    expect(matchWrap(-1)).toMatchObject({ ok: true, value: 99 });
    expect(matchWrap(0)).toMatchObject({ ok: true, value: 1 });
    expect(matchWrap(42)).toMatchObject({ ok: true, value: 0 });
  });
});

// ============================================================================
// 6. Phase 0C Hardening Regressions (#104: B1–B7, M1–M10, Minors, Diff Fuzz)
// ============================================================================

describe("Phase 0C Hardening Regressions (#104)", () => {
  test("B1: Injective tyKey prevents collision between ((Int,Int,Int),Int) and ((Int,Int),Int,Int)", async () => {
    const src = `
module Hardening.B1
level L0
realm shared

pub export fn pair_a(x: ((Int, Int, Int), Int)) -> Int uses {} = {
  x.0.0 + x.0.1 + x.0.2 + x.1
}

pub export fn pair_b(x: ((Int, Int), Int, Int)) -> Int uses {} = {
  x.0.0 + x.0.1 + x.1 + x.2
}

pub export fn rec_a(x: { a: { b: Int }, c: Int }) -> Int uses {} = {
  x.a.b + x.c
}

pub export fn rec_b(x: { a_b: Int, c: Int }) -> Int uses {} = {
  x.a_b + x.c
}
`;
    const { mod } = await compileAndLoad(src);
    expect((mod.pair_a as (x: unknown) => unknown)([[1, 2, 3], 4])).toMatchObject({ ok: true, value: 10 });
    expect((mod.pair_b as (x: unknown) => unknown)([[1, 2], 3, 4])).toMatchObject({ ok: true, value: 10 });
    expect((mod.pair_a as (x: unknown) => { ok: boolean })([[1, 2], 3, 4]).ok).toBe(false);
    expect((mod.pair_b as (x: unknown) => { ok: boolean })([[1, 2, 3], 4]).ok).toBe(false);
    expect((mod.rec_a as (x: unknown) => unknown)({ a: { b: 5 }, c: 6 })).toMatchObject({ ok: true, value: 11 });
    expect((mod.rec_b as (x: unknown) => unknown)({ a_b: 5, c: 6 })).toMatchObject({ ok: true, value: 11 });
  });

  test("B2: Fail-closed export signature validation rejects TypeVar, Fn, Error, and ArrayBuilder", () => {
    const badFnSrc = `
module Hardening.B2Fn
level L0
realm shared

pub export fn takes_fn(f: fn(Int) -> Int) -> Int uses {} = { f(1) }
`;
    expect(() => compileModule(typecheckModule(parseModule(badFnSrc)))).toThrow(/forbidden in export/i);

    const badPolySrc = `
module Hardening.B2Poly
level L0
realm shared

pub export fn id(x: a) -> a uses {} = { x }
`;
    expect(() => compileModule(typecheckModule(parseModule(badPolySrc)))).toThrow(/forbidden in export|type variable/i);

    const badErrSrc = `
module Hardening.B2Err
level L0
realm shared

pub error MyErr = | Boom
pub export fn ret_err() -> MyErr uses {} = { Boom }
`;
    expect(() => compileModule(typecheckModule(parseModule(badErrSrc)))).toThrow(/forbidden in export/i);
  });

  test("B2 & M3: compileProgram handles multi-module Money.Row vs local Row with zero raw exports", async () => {
    const moneyMod = parseModule(`
module Money
level L0
realm shared

pub domain Cents = Int in 0..=1000000
pub struct Row {
  amount: Cents,
}
pub type Dir =
  | Up
  | Down
pub error MoneyErr =
  | Negative

pub fn double_row(r: Row) -> Row uses {} = {
  Row { amount: r.amount * 2 }
}

pub fn check_dir(d: Dir) -> Int uses {} = {
  match d {
    Up => 1,
    Down => -1,
  }
}
`);
    const appMod = parseModule(`
module App.Main
level L0
realm shared

import Money

pub struct Row {
  label: Text,
  count: Int,
}

pub export fn combine(m: Money.Row, r: Row, d: Money.Dir) -> (Money.Row, Row, Int)
  fails Money.MoneyErr
  uses {}
= {
  if m.amount > 100000 { fail Negative }
  let doubled = Money.double_row(r: m)
  (doubled, Row { label: r.label, count: r.count + 1 }, Money.check_dir(d: d))
}
`);
    const prog = typecheckProgram([moneyMod, appMod]);
    const outs = compileProgram(prog);
    const appOut = outs.get("App.Main")!;
    expect(appOut.js).not.toMatch(/export\s+.*\$raw/);
    const url = `data:text/javascript;base64,${Buffer.from(appOut.js, "utf8").toString("base64")}`;
    const mod = (await import(url)) as Record<string, (...args: unknown[]) => { ok: boolean; value?: unknown; error?: { kind: string } }>;

    const okRes = mod.combine!({ amount: 50 }, { label: "ok", count: 2 }, "Up");
    expect(okRes.ok).toBe(true);
    expect(JSON.parse(JSON.stringify(okRes.value))).toEqual([
      { amount: 100 },
      { label: "ok", count: 3 },
      1,
    ]);

    const badLocal = mod.combine!({ amount: 50 }, { amount: 50 }, "Up");
    expect(badLocal.ok).toBe(false);
    expect(badLocal.error?.kind).toBe("Taut.Boundary.MissingField");

    const errRes = mod.combine!({ amount: 200000 }, { label: "x", count: 1 }, "Down");
    expect(errRes.ok).toBe(false);
    expect(errRes.error?.kind).toBe("Money.MoneyErr.Negative");

    // Verify generated .d.ts passes strict tsc --noEmit standalone
    const dir = mkdtempSync(join(tmpdir(), "taut-0c-m3-"));
    try {
      const dtsPath = join(dir, "app.d.ts");
      writeFileSync(dtsPath, appOut.dts, "utf8");
      execFileSync("bunx", ["tsc", "--noEmit", "--strict", dtsPath], { stdio: "pipe" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("B3: All egress and wrapper class prototypes are frozen with constructor: undefined", async () => {
    const src = `
module Hardening.B3
level L0
realm shared

pub struct Boxed { x: Int }
pub type Item =
  | Empty
  | Named { label: Text }
pub error BoxErr =
  | Bad { code: Int }

pub export fn get_struct(x: Int) -> Boxed uses {} = { Boxed { x: x } }
pub export fn get_adt(flag: Bool) -> Item uses {} = {
  if flag { Named { label: "hi" } } else { Empty }
}
pub export fn fail_it(code: Int) -> Int fails BoxErr uses {} = { fail Bad { code: code } }
`;
    const { mod } = await compileAndLoad(src);
    const r1 = (mod.get_struct as (x: number) => { ok: true; value: { x: number } })(7);
    const r2 = (mod.get_adt as (f: boolean) => { ok: true; value: { tag: string } })(true);
    const r3 = (mod.fail_it as (c: number) => { ok: false; error: { kind: string; details: { code: number } } })(9);

    for (const obj of [r1, r1.value, r2, r2.value, r3, r3.error, r3.error.details]) {
      const proto = Object.getPrototypeOf(obj) as Record<string, unknown>;
      expect(Object.isFrozen(proto)).toBe(true);
      expect(proto.constructor).toBeUndefined();
      expect(() => {
        "use strict";
        proto.hijacked = 123;
      }).toThrow(TypeError);
    }
  });

  test("B4: Node cap counts scalar elements, length validated once, and multi-string struct/ADT enforce 32 MiB byte cap", async () => {
    const arrSrc = `
module Hardening.B4Arr
level L0
realm shared
import Core.Array

pub export fn sum_matrix(m: Array(Array(Int))) -> Int uses {} = {
  Array.len(m)
}
`;
    const arrMod = (await compileAndLoad(arrSrc)).mod;
    const sumMatrix = arrMod.sum_matrix as (m: unknown) => { ok: boolean; error?: { kind: string } };

    // 100 refs to a 1M-element array must hit NodeLimitExceeded (250k) cleanly!
    const million = Array.from({ length: 1_000_000 }, () => 1);
    const hundredRefs = Array.from({ length: 100 }, () => million);
    const res100 = sumMatrix(hundredRefs);
    expect(res100.ok).toBe(false);
    expect(res100.error?.kind).toBe("Taut.Boundary.NodeLimitExceeded");

    // NaN / negative / stateful valueOf Proxy `.length` rejected!
    let readCount = 0;
    const fakeArr = new Proxy([], {
      get(target, prop, receiver) {
        if (prop === "length") {
          readCount++;
          return {
            valueOf() {
              return readCount === 1 ? 10 : 99_999_999;
            },
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const resProxyLen = sumMatrix([fakeArr]);
    expect(resProxyLen.ok).toBe(false);
    expect(resProxyLen.error?.kind).toBe("Taut.Boundary.ArrayLimitExceeded");

    // Multi-string struct enforces 32 MiB byte cap!
    const twoSrc = `
module Hardening.B4Bytes
level L0
realm shared
import Core.Text

pub struct Two {
  a: Text,
  b: Text,
  c: Text,
  d: Text,
}

pub type Msg =
  | One(Text)

pub struct MsgPair {
  m1: Msg,
  m2: Msg,
}

pub export fn take_two(t: Two) -> Int uses {} = { Text.utf16_len(t.a) }
pub export fn take_pair(p: MsgPair) -> Int uses {} = { 1 }
`;
    const twoMod = (await compileAndLoad(twoSrc)).mod;
    const chunk5M = "a".repeat(5_000_000); // 10 MB UTF-16 each -> 40 MB > 32 MiB
    const rTwo = (twoMod.take_two as (x: unknown) => { ok: boolean; error?: { kind: string } })({
      a: chunk5M, b: chunk5M, c: chunk5M, d: chunk5M,
    });
    expect(rTwo.ok).toBe(false);
    expect(rTwo.error?.kind).toBe("Taut.Boundary.ByteLimitExceeded");

    const chunk10M = "b".repeat(10_000_000); // 20 MB each -> 40 MB > 32 MiB
    const rPair = (twoMod.take_pair as (x: unknown) => { ok: boolean; error?: { kind: string } })({
      m1: { tag: "One", value: chunk10M },
      m2: { tag: "One", value: chunk10M },
    });
    expect(rPair.ok).toBe(false);
    expect(rPair.error?.kind).toBe("Taut.Boundary.ByteLimitExceeded");
  });

  test("B5: Local ADT variant named Floor resolves before RoundingMode.Floor", async () => {
    const src = `
module Hardening.B5
level L0
realm shared

pub type Op =
  | Add
  | Sub
  | Floor

pub export fn get_floor() -> Op uses {} = { Floor }
pub export fn is_floor(op: Op) -> Bool uses {} = {
  match op {
    Add => false,
    Sub => false,
    Floor => true,
  }
}
`;
    const { mod } = await compileAndLoad(src);
    expect((mod.get_floor as () => unknown)()).toMatchObject({ ok: true, value: "Floor" });
    expect((mod.is_floor as (o: string) => unknown)("Floor")).toMatchObject({ ok: true, value: true });
    expect((mod.is_floor as (o: string) => unknown)("Add")).toMatchObject({ ok: true, value: false });
  });

  test("B6: for-loop body tail expression executes for traps/side effects", async () => {
    const src = `
module Hardening.B6
level L0
realm shared
import Core.Array

fn chk(x: Int) -> Int
  uses {}
  requires x > 0
= { x }

pub export fn check_all(xs: Array(Int)) -> Int uses {} = {
  for x in xs {
    chk(x: x)
  }
  Array.len(xs)
}
`;
    const { mod } = await compileAndLoad(src);
    const checkAll = mod.check_all as (xs: number[]) => { ok: boolean; value?: number };
    expect(checkAll([1, 2, 3])).toMatchObject({ ok: true, value: 3 });
    let trappedKind = "";
    try {
      checkAll([1, 0, 3]);
    } catch (e) {
      trappedKind = (e as { kind?: string }).kind ?? "";
    }
    expect(trappedKind).toBe("PreconditionViolation");
  });

  test("B7: Uniform exact BigInt contracts handle 2^53 - 1 + 1, _c$fn helpers, and stdlib builtins", async () => {
    const src = `
module Hardening.B7
level L0
realm shared
import Core.Array
import Core.Int

fn add_one(x: Int) -> Int uses {} = { x + 1 }

pub export fn big_req(x: Int) -> Int
  uses {}
  requires x + 1 == 9007199254740991 + 1 && add_one(x: x) == 9007199254740991 + 1
= { x }

pub export fn builtin_req(xs: Array(Int), d: Int) -> Int
  uses {}
  requires
    Array.all(xs, fn(v) => v > 0) &&
    Array.contains(xs, 2) &&
    Array.get(xs, 0) == 1 &&
    Int.div_euclid(lhs: -7, rhs: 3) == -3 &&
    Int.rem_euclid(lhs: -7, rhs: 3) == 2 &&
    d > 0
= {
  let y = Array.len(xs)
  y
}

pub export fn match_req(x: Int) -> Int
  uses {}
  requires {
    let t = (x, x + 1)
    match t.0 {
      0 => false,
      _ => t.1 == x + 1,
    }
  }
= { x }
`;
    const { mod } = await compileAndLoad(src);
    expect((mod.big_req as (x: number) => unknown)(9007199254740991)).toMatchObject({
      ok: true,
      value: 9007199254740991,
    });
    expect((mod.big_req as (x: number) => { ok: boolean; error?: { kind: string } })(10).error?.kind).toBe(
      "Taut.Boundary.PreconditionViolation",
    );
    expect((mod.builtin_req as (xs: number[], d: number) => unknown)([1, 2, 3], 1)).toMatchObject({
      ok: true,
      value: 3,
    });
    expect((mod.builtin_req as (xs: number[], d: number) => { ok: boolean })([1, -2, 3], 1).ok).toBe(false);
    expect((mod.match_req as (x: number) => unknown)(5)).toMatchObject({ ok: true, value: 5 });
    expect((mod.match_req as (x: number) => { ok: boolean })(0).ok).toBe(false);
  });

  test("M1: Strict left-to-right CBV spills (1 / z) before f()?", async () => {
    const src = `
module Hardening.M1Cbv
level L0
realm shared

pub error E = | Boom

fn f() -> Int fails E uses {} = { fail Boom }

pub export fn run(z: Int) -> Int fails E uses {} = {
  (1 / z) + f()?
}
`;
    const { mod } = await compileAndLoad(src);
    const run = mod.run as (z: number) => { ok: boolean; error?: { kind: string } };
    let trapKind = "";
    try {
      run(0);
    } catch (e) {
      trapKind = (e as { kind?: string }).kind ?? "";
    }
    expect(trapKind).toBe("DivByZero");
    expect(run(1)).toMatchObject({ ok: false, error: { kind: "Hardening.M1Cbv.E.Boom" } });
  });

  test("M2: Internal callee requires traps PreconditionViolation", async () => {
    const src = `
module Hardening.M2
level L0
realm shared

fn positive(x: Int) -> Int
  uses {}
  requires x > 0
= { x * 2 }

pub export fn caller(x: Int) -> Int uses {} = {
  positive(x: x)
}
`;
    const { mod } = await compileAndLoad(src);
    const caller = mod.caller as (x: number) => unknown;
    expect(caller(5)).toMatchObject({ ok: true, value: 10 });
    let trapKind = "";
    try {
      caller(0);
    } catch (e) {
      trapKind = (e as { kind?: string }).kind ?? "";
    }
    expect(trapKind).toBe("PreconditionViolation");
  });

  test("M4: Piped self-tail-call runs 100,000 steps in O(1) stack", async () => {
    const src = `
module Hardening.M4
level L0
realm shared

fn lp(n: Int, a: Int) -> Int uses {} = {
  if n == 0 {
    a
  } else {
    (n - 1) |> lp(a: a + 1)
  }
}

pub export fn run(n: Int) -> Int uses {} = { lp(n: n, a: 0) }
`;
    const { compiled, mod } = await compileAndLoad(src);
    expect(compiled.js).toContain("while (true)");
    expect((mod.run as (n: number) => unknown)(100_000)).toMatchObject({ ok: true, value: 100_000 });
  });

  test("M5: Top-level lets emit in topological order (topLevelLetOrder)", async () => {
    const src = `
module Hardening.M5
level L0
realm shared

let a: Int = b + 1
let b: Int = 41

pub export fn get_a() -> Int uses {} = { a }
`;
    const { mod } = await compileAndLoad(src);
    expect((mod.get_a as () => unknown)()).toMatchObject({ ok: true, value: 42 });
  });

  test("M6: ADT variant field named `tag` never clobbers discriminant", async () => {
    const src = `
module Hardening.M6
level L0
realm shared

pub type Info =
  | Ci { tag: Text, count: Int }

pub export fn echo(i: Info) -> Info uses {} = { i }
`;
    const { mod } = await compileAndLoad(src);
    const res = (mod.echo as (i: unknown) => { ok: true; value: { tag: string; $tag: string; count: number } })({
      tag: "Ci",
      $tag: "evil",
      count: 3,
    });
    expect(res.ok).toBe(true);
    expect(res.value.tag).toBe("Ci");
    expect(res.value.$tag).toBe("evil");
    expect(res.value.count).toBe(3);
  });

  test("M7: JS reserved export name (`delete`) works via quoted export & `export fn then` is rejected", async () => {
    const srcDel = `
module Hardening.M7Del
level L0
realm shared

pub export fn delete(x: Int) -> Int uses {} = { x - 1 }
`;
    const { mod } = await compileAndLoad(srcDel);
    expect((mod["delete"] as (x: number) => unknown)(5)).toMatchObject({ ok: true, value: 4 });

    const srcThen = `
module Hardening.M7Then
level L0
realm shared

pub export fn then(x: Int) -> Int uses {} = { x }
`;
    expect(() => compileModule(typecheckModule(parseModule(srcThen)))).toThrow(/then.*forbidden/i);
  });

  test("M8: .d.ts parenthesizes union brands, resolves Order/OrderInput collision, emits private types, and escapes TS params", () => {
    const src = `
module Hardening.M8
level L0
realm shared

pub domain HugeId = BigInt in 0..=999999999999999999999999999999
struct SecretHelper { v: Int }
pub struct Order { id: HugeId }
pub struct OrderInput { raw: Text }

pub export fn handle(o: Order, oi: OrderInput, string: Int, default: Int, u1: Int, u2: Int) -> (HugeId, Order, OrderInput, SecretHelper)
  uses {}
= {
  let h = SecretHelper { v: string + default + u1 + u2 }
  (o.id, o, oi, h)
}
`;
    const compiled = compileModule(typecheckModule(parseModule(src)));
    expect(compiled.dts).toContain("(bigint | string) &");
    const dir = mkdtempSync(join(tmpdir(), "taut-0c-m8-"));
    try {
      const dtsPath = join(dir, "m8.d.ts");
      const consumerPath = join(dir, "consumer.ts");
      writeFileSync(dtsPath, compiled.dts, "utf8");
      writeFileSync(
        consumerPath,
        `import { handle, type Order, type OrderInput } from "./m8.ts";
const _check = handle({ id: "123" }, { raw: "ok" }, 1, 2, 3, 4);
const _t: typeof _check extends { ok: true; value: readonly [unknown, Order, OrderInput] } | { ok: false } ? true : false = true;
void _t;
`,
        "utf8",
      );
      execFileSync("bunx", ["tsc", "--noEmit", "--strict", "--exactOptionalPropertyTypes", dtsPath], {
        stdio: "pipe",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("M9: Multiple `_` wildcard lambda params emit unique _unused0, _unused1", async () => {
    const src = `
module Hardening.M9
level L0
realm shared

pub export fn run() -> Int uses {} = {
  let f = fn(_: Int, _: Int) => 42
  f(1, 2)
}
`;
    const { mod } = await compileAndLoad(src);
    expect((mod.run as () => unknown)()).toMatchObject({ ok: true, value: 42 });
  });

  test("M10: Array.build constructs packed arrays with private #items ArrayBuilder", async () => {
    const src = `
module Hardening.M10
level L0
realm shared
import Core.Array

pub export fn make_seq(n: Int) -> Array(Int) uses {} = {
  Array.build(fn(b) => {
    ArrayBuilder.push(b, 10)
    ArrayBuilder.push(b, ArrayBuilder.len(b) + 20)
    ArrayBuilder.push(b, n)
  })
}
`;
    const { mod } = await compileAndLoad(src);
    const res = (mod.make_seq as (n: number) => { ok: true; value: number[] })(99);
    expect(res.ok).toBe(true);
    expect(JSON.parse(JSON.stringify(res.value))).toEqual([10, 21, 99]);
  });

  test("Minors: 100k linked list iterative egress succeeds & revoked Proxy returns BoundaryError", async () => {
    const listSrc = `
module Hardening.List
level L0
realm shared

pub type List =
  | Nil
  | Cons(Int, List)

fn build_list(n: Int, acc: List) -> List uses {} = {
  if n == 0 {
    acc
  } else {
    build_list(n: n - 1, acc: Cons(n, acc))
  }
}

pub export fn make_list(n: Int) -> List uses {} = {
  build_list(n: n, acc: Nil)
}
`;
    const listMod = (await compileAndLoad(listSrc)).mod;
    const res = (listMod.make_list as (n: number) => { ok: true; value: { tag: string; values?: [number, unknown] } })(100_000);
    expect(res.ok).toBe(true);
    expect(res.value.tag).toBe("Cons");
    let cur = res.value;
    let count = 0;
    while (cur.tag === "Cons") {
      count++;
      cur = cur.values![1] as { tag: string; values?: [number, unknown] };
    }
    expect(count).toBe(100_000);

    // Revoked Proxy ingress returns Taut.Boundary.TypeMismatch (never uncaught TypeError)!
    const boxSrc = `
module Hardening.Proxy
level L0
realm shared

pub struct Box { a: Int }
pub export fn take_box(b: Box) -> Int uses {} = { b.a }
`;
    const boxMod = (await compileAndLoad(boxSrc)).mod;
    const { proxy, revoke } = Proxy.revocable({ a: 1 }, {});
    revoke();
    const pr = (boxMod.take_box as (b: unknown) => { ok: boolean; error?: { kind: string } })(proxy);
    expect(pr.ok).toBe(false);
    expect(pr.error?.kind).toBe("Taut.Boundary.TypeMismatch");
  });

  test("Program-level differential fuzz: compiled JS matches ReferenceInterpreter across 200 seeded cases", async () => {
    const pureFuzzSrc = `
module Hardening.Fuzz
level L0
realm shared
import Core.Decimal

pub domain Price = Decimal53(2) in 0.00d..=10000000.00d
pub domain Rate = Decimal53(4) in 0.0000d..=1.0000d
pub domain Qty = Int in 0..=1000

pub error CalcErr =
  | ZeroQty
  | TooHigh { total: Price }

pub struct OrderLine {
  price: Price,
  qty: Qty,
}

pub export fn calc(line: OrderLine, rate: Rate, round_up: Bool) -> Price
  fails CalcErr
  uses {}
= {
  if line.qty == 0 { fail ZeroQty }
  let gross = Decimal.mul_int(line.price, line.qty)
  let net = if round_up {
    Price.from_decimal(Decimal.mul(gross, rate, to: 2, round: Ceil))
  } else {
    Price.from_decimal(Decimal.mul(gross, rate, to: 2, round: HalfEven))
  }
  if net > 50000.00d {
    fail TooHigh { total: net }
  } else {
    net
  }
}
`;
    const { mod, checked } = await compileAndLoad(pureFuzzSrc);
    const calcJs = mod.calc as (l: unknown, r: string, u: boolean) => { ok: boolean; value?: unknown; error?: { kind: string; details: unknown } };

    // Simple deterministic LCG PRNG
    let seed = 0x12345678;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };

    for (let i = 0; i < 200; i++) {
      const priceC = next() % 50_000;
      const qty = i % 19 === 0 ? 0 : (next() % 200) + 1;
      const rateC = next() % 10_001;
      const roundUp = (next() & 1) === 1;

      const priceStr = formatDecimal53(priceC, 2);
      const rateStr = formatDecimal53(rateC, 4);

      const jsOut = calcJs({ price: priceStr, qty }, rateStr, roundUp);
      const interpOut = runModuleFn(checked, "calc", [
        vStruct("Hardening.Fuzz", "OrderLine", {
          price: vDomain("Hardening.Fuzz", "Price", vDecimal53(priceC, 2)),
          qty: vDomain("Hardening.Fuzz", "Qty", vInt(qty)),
        }),
        vDomain("Hardening.Fuzz", "Rate", vDecimal53(rateC, 4)),
        vBool(roundUp),
      ]);
      assertDifferentialOutcome(jsOut, interpOut);
    }
  });
});

// ============================================================================
// 7. Phase 0C Final Freeze Polish (#136: N1–N5 & Should-Fixes)
// ============================================================================

describe("Phase 0C Final Freeze Polish (#136)", () => {
  test("N1 & N2: Recursive egress keeps parent/child cases isolated & deduplicates _OutIter* classes across roots", async () => {
    const src = `
module Freeze.N1N2
level L0
realm shared
import Core.Array

pub type Opt(a) = | None | Some(a)
pub struct Node { id: Int, kids: Array(Node) }
pub type Json =
  | Null
  | Num(Int)
  | Arr(Array(Json))
  | Obj { entries: Array((Text, Json)) }
pub struct Tree { v: Int, l: Opt(Tree), r: Opt(Tree) }

pub export fn make_node(x: Int) -> Node uses {} = {
  Node { id: x, kids: [Node { id: x + 1, kids: [] }, Node { id: x + 2, kids: [] }] }
}
pub export fn find_node(x: Int) -> Opt(Node) uses {} = {
  Some(Node { id: x, kids: [Node { id: x + 9, kids: [] }] })
}
pub export fn make_json(x: Int) -> Json uses {} = {
  Arr([Num(x), Null, Obj { entries: [("k", Num(2))] }])
}
pub export fn make_tree(x: Int) -> Tree uses {} = {
  Tree { v: x, l: Some(Tree { v: 2, l: None, r: None }), r: None }
}
pub export fn nested_opt(x: Int) -> Opt(Opt(Int)) uses {} = {
  Some(Some(x))
}
`;
    const { mod } = await compileAndLoad(src);
    expect(JSON.parse(JSON.stringify((mod.make_node as (x: number) => { value: unknown })(1).value))).toEqual({
      id: 1,
      kids: [{ id: 2, kids: [] }, { id: 3, kids: [] }],
    });
    expect(JSON.parse(JSON.stringify((mod.find_node as (x: number) => { value: unknown })(1).value))).toEqual({
      tag: "Some",
      value: { id: 1, kids: [{ id: 10, kids: [] }] },
    });
    expect(JSON.parse(JSON.stringify((mod.make_json as (x: number) => { value: unknown })(7).value))).toEqual({
      tag: "Arr",
      value: [{ tag: "Num", value: 7 }, { tag: "Null" }, { tag: "Obj", entries: [["k", { tag: "Num", value: 2 }]] }],
    });
    expect(JSON.parse(JSON.stringify((mod.make_tree as (x: number) => { value: unknown })(1).value))).toEqual({
      v: 1,
      l: { tag: "Some", value: { v: 2, l: { tag: "None" }, r: { tag: "None" } } },
      r: { tag: "None" },
    });
    expect(JSON.parse(JSON.stringify((mod.nested_opt as (x: number) => { value: unknown })(42).value))).toEqual({
      tag: "Some",
      value: { tag: "Some", value: 42 },
    });
  });

  test("N3: Type-driven BigInt contracts avoid 3n != 3 and enforce callee requires & return domain/invariant", async () => {
    const util = parseModule(`
module FreezeUtil
level L0
realm shared

pub fn inc(x: Int) -> Int uses {} = { x + 1 }
`);
    const main = parseModule(`
module Freeze.N3
level L0
realm shared
import FreezeUtil

pub domain Small = Int in 0..=10
fn sm(x: Int) -> Small uses {} = { Small.from_int(x) }
fn pos(x: Int) -> Int uses {} requires x > 0 = { x }

pub struct S {
  v: Int,
} invariant (if self.v > 0 { self.v + 1 } else { 0 }) != 3

pub export fn req_if(x: Int) -> Int
  uses {}
  requires (if x > 0 { x + 1 } else { x }) != 3
= { x }

pub export fn req_imp(x: Int) -> Int
  uses {}
  requires FreezeUtil.inc(x: x) != 3
= { x }

pub export fn req_match(x: Int) -> Int
  uses {}
  requires (match x { 0 => 0, _ => x + 1 }) != 3
= { x }

pub export fn mk_s(x: Int) -> S uses {} = { S { v: x } }
pub export fn req_sm(x: Int) -> Int uses {} requires sm(x: x) >= 0 = { x }
pub export fn req_pos(x: Int) -> Int uses {} requires pos(x: x) < 5 = { x }
`);
    const prog = typecheckProgram([util, main]);
    const out = compileProgram(prog).get("Freeze.N3")!;
    const mod = (await import(`data:text/javascript;base64,${Buffer.from(out.js, "utf8").toString("base64")}`)) as Record<
      string,
      (x: unknown) => { ok: boolean; error?: { kind: string } }
    >;

    expect(mod.req_if!(2).ok).toBe(false);
    expect(mod.req_if!(3).ok).toBe(true);
    expect(mod.req_imp!(2).ok).toBe(false);
    expect(mod.req_imp!(3).ok).toBe(true);
    expect(mod.req_match!(2).ok).toBe(false);
    expect(mod.req_match!(3).ok).toBe(true);
    expect(() => mod.mk_s!(2)).toThrow();
    expect(mod.mk_s!(3).ok).toBe(true);
    expect(mod.req_sm!(100).ok).toBe(false);
    expect(mod.req_sm!(5).ok).toBe(true);
    expect(mod.req_pos!(-3).ok).toBe(false);
    expect(mod.req_pos!(3).ok).toBe(true);
  });

  test("N4: Qualified ErrorSet instanceof and imported lets/domain bounds in contracts", async () => {
    const money = parseModule(`
module A.Money
level L0
realm shared

pub domain Usd = Int in 0..=10
pub error Bad = | Neg | Big { n: Int }
pub let lim: Int = 7
pub fn chk(x: Int) -> Int fails Bad uses {} = { if x < 0 { fail Neg } x }
`);
    const app = parseModule(`
module Freeze.N4
level L0
realm shared
import A.Money

pub error Bad = | Zero
fn g(x: Int) -> Int fails { Money.Bad, Bad } uses {} = {
  if x == 0 { fail Zero }
  Money.chk(x: x)?
}
pub export fn run_err(x: Int) -> Int uses {} = {
  try { g(x: x)? } catch {
    Neg => -1,
    Big { n } => n,
    Zero => 0,
  }
}
pub export fn req_lim(x: Int) -> Int uses {} requires x < Money.lim = { x }
pub export fn req_max(u: Money.Usd) -> Money.Usd uses {} requires u < Money.Usd.max = { u }
`);
    const out = compileProgram(typecheckProgram([money, app])).get("Freeze.N4")!;
    const mod = (await import(`data:text/javascript;base64,${Buffer.from(out.js, "utf8").toString("base64")}`)) as Record<
      string,
      (x: number) => { ok: boolean; value?: number }
    >;

    expect(mod.run_err!(5)).toMatchObject({ ok: true, value: 5 });
    expect(mod.run_err!(0)).toMatchObject({ ok: true, value: 0 });
    expect(mod.run_err!(-5)).toMatchObject({ ok: true, value: -1 });
    expect(mod.req_lim!(3).ok).toBe(true);
    expect(mod.req_lim!(7).ok).toBe(false);
    expect(mod.req_max!(3).ok).toBe(true);
    expect(mod.req_max!(10).ok).toBe(false);
  });

  test("N5: Fields named `constructor` succeed on structs, records, ADTs, and errors", async () => {
    const src = `
module Freeze.N5
level L0
realm shared

pub struct S { constructor: Int }
pub type V = | A { constructor: Int } | B
pub error E = | Bad { constructor: Int }

pub export fn st(x: Int) -> S uses {} = { S { constructor: x } }
pub export fn rec(x: Int) -> { constructor: Int } uses {} = { { constructor: x } }
pub export fn ad(x: Int) -> V uses {} = { A { constructor: x } }
pub export fn er(x: Int) -> Int fails E uses {} = { fail Bad { constructor: x } }
`;
    const { mod } = await compileAndLoad(src);
    expect((mod.st as (x: number) => { ok: true; value: { constructor: number } })(1).value.constructor).toBe(1);
    expect((mod.rec as (x: number) => { ok: true; value: { constructor: number } })(2).value.constructor).toBe(2);
    expect((mod.ad as (x: number) => { ok: true; value: { tag: string; constructor: number } })(3).value.constructor).toBe(3);
    expect((mod.er as (x: number) => { ok: false; error: { details: { constructor: number } } })(4).error.details.constructor).toBe(4);
  });

  test("Should-Fixes: CBV fold/compare, exact trap kinds, _inInt export clash, A.B vs A_B, .d.ts shadowing, iterative eq, BigInt byte cap", async () => {
    // 1. CBV eval order on Array.fold & Text.compare_scalar
    const cbvSrc = `
module Freeze.Cbv
level L0
realm shared
import Core.Array
import Core.Text

pub error E = | Boom
fn f() -> Int fails E uses {} = { fail Boom }
fn t() -> Text fails E uses {} = { fail Boom }
fn tz(z: Int) -> Text uses {} = { if 1 / z > 0 { "a" } else { "b" } }
fn xs(z: Int) -> Array(Int) uses {} = { [1 / z] }
pub export fn fo(z: Int) -> Int fails E uses {} = { Array.fold(xs(z: z), init: f()?, step: fn(a, x) => a + x) }
pub export fn cs(z: Int) -> Int fails E uses {} = { Text.compare_scalar(lhs: tz(z: z), rhs: t()?) }
pub export fn cu(z: Int) -> Int fails E uses {} = { Text.compare_utf16(lhs: tz(z: z), rhs: t()?) }
`;
    const cbvMod = (await compileAndLoad(cbvSrc)).mod;
    for (const fnName of ["fo", "cs", "cu"]) {
      let kind = "";
      try { (cbvMod[fnName] as (z: number) => unknown)(0); } catch (e) { kind = (e as { kind?: string }).kind ?? ""; }
      expect(kind).toBe("DivByZero");
    }

    // 2. Cold trap-kind precision: IntOverflow / DecimalOverflow vs DomainBoundViolation
    const trapSrc = `
module Freeze.Traps
level L0
realm shared

pub domain D = Int in 0..=100
pub domain M = Decimal53(2) in 0.00d..=100.00d
pub export fn b(x: Int) -> D uses {} = { D.from_int(x + 1) }
pub export fn d(x: Decimal53(2)) -> M uses {} = { M.from_decimal(x + x) }
`;
    const trapMod = (await compileAndLoad(trapSrc)).mod;
    const trapKindOf = (fn: () => unknown): string => {
      try { fn(); return ""; } catch (e) { return (e as { kind?: string }).kind ?? ""; }
    };
    expect(trapKindOf(() => (trapMod.b as (x: number) => unknown)(9007199254740991))).toBe("IntOverflow");
    expect(trapKindOf(() => (trapMod.b as (x: number) => unknown)(200))).toBe("DomainBoundViolation");
    expect(trapKindOf(() => (trapMod.d as (x: string) => unknown)("90071992547409.91"))).toBe("DecimalOverflow");

    // 3. Underscore export name `_inInt` never clashes with runtime helper
    const underSrc = `
module Freeze.Under
level L0
realm shared
import Core.Array

pub struct S { a: Int, b: Array(Int) }
pub export fn _inInt(x: S) -> Int uses {} = { x.a + 1 }
`;
    const underMod = (await compileAndLoad(underSrc)).mod;
    expect((underMod._inInt as (x: unknown) => unknown)({ a: 1, b: [] })).toMatchObject({ ok: true, value: 2 });

    // 4. Injective module prefix: A.B vs A_B
    const abDot = parseModule(`module A.B\nlevel L0\nrealm shared\npub struct R { a: Int }\npub fn m(x: Int) -> R uses {} = { R { a: x } }`);
    const abUnd = parseModule(`module A_B\nlevel L0\nrealm shared\npub struct R { b: Int }\npub fn m(x: Int) -> R uses {} = { R { b: x } }`);
    const abMain = parseModule(`module Freeze.AB\nlevel L0\nrealm shared\nimport A.B\nimport A_B\npub export fn f(x: Int) -> Int uses {} = { B.m(x: x).a + A_B.m(x: x).b }`);
    const abOut = compileProgram(typecheckProgram([abDot, abUnd, abMain])).get("Freeze.AB")!;
    const abMod = (await import(`data:text/javascript;base64,${Buffer.from(abOut.js, "utf8").toString("base64")}`)) as { f: (x: number) => unknown };
    expect(abMod.f(10)).toMatchObject({ ok: true, value: 20 });

    // 5. BigInt string byte cap + iterative _tautEq on 100k list
    const biSrc = `
module Freeze.BI
level L0
realm shared
import Core.Array

pub export fn big(xs: Array(BigInt)) -> Int uses {} = { Array.len(xs) }
pub type Lst = | End | Cons(Int, Lst)
fn go(n: Int, acc: Lst) -> Lst uses {} = { if n == 0 { acc } else { go(n: n - 1, acc: Cons(n, acc)) } }
pub export fn eq(n: Int) -> Bool uses {} = { go(n: n, acc: End) == go(n: n, acc: End) }
`;
    const biMod = (await compileAndLoad(biSrc)).mod;
    const hugeStr = "9".repeat(1024);
    expect((biMod.big as (xs: string[]) => { ok: boolean; error?: { kind: string } })(Array(20_000).fill(hugeStr))).toMatchObject({
      ok: false,
      error: { kind: "Taut.Boundary.ByteLimitExceeded" },
    });
    expect((biMod.eq as (n: number) => unknown)(100_000)).toMatchObject({ ok: true, value: true });

    // 6. .d.ts shadowing (`Record`, `Readonly`) and colliding param escaping (`string`, `string_`)
    const dtsSrc = `
module Freeze.Dts
level L0
realm shared

pub struct Record { a: Int }
pub struct Readonly { b: Int }
pub error E = | Nope
pub export fn f(r: Record, ro: Readonly, string: Int, string_: Int) -> (Record, Readonly) fails E uses {} = { (r, ro) }
`;
    const dtsOut = compileModule(typecheckModule(parseModule(dtsSrc)));
    const dir = mkdtempSync(join(tmpdir(), "taut-0c-s4-"));
    try {
      const p = join(dir, "s4.d.ts");
      writeFileSync(p, dtsOut.dts, "utf8");
      execFileSync("bunx", ["tsc", "--noEmit", "--strict", p], { stdio: "pipe" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("N3 residual (#150): FieldExpr on call result, let-bound call result, and destructured tuple bindings never mix 3n === 3", async () => {
    const utilAst = parseModule(`
module Util
level L0
realm shared

pub fn inc(x: Int) -> Int uses {} = { x + 1 }
`);
    const pdAst = parseModule(`
module Freeze.C3
level L0
realm shared
import Util
import Core.Array

pub struct S { v: Int }
fn mk(x: Int) -> S uses {} = { S { v: x + 1 } }

pub export fn a(x: Int) -> Int uses {} requires (if x > 0 { x + 1 } else { x }) == 3 = { x }
pub export fn b(x: Int) -> Int uses {} requires (x + 1, 2).0 == 3 = { x }
pub export fn c(x: Int) -> Int uses {} requires mk(x: x).v == 3 = { x }
pub export fn d(x: Int) -> Int uses {} requires Util.inc(x: x) == 3 = { x }
pub export fn e(x: Int) -> Int uses {} requires { let y = x + 1
  y } == 3 = { x }
pub export fn f(x: Int) -> Int uses {} requires (match x { 0 => 0, _ => x + 1 }) == 3 = { x }
pub export fn g(x: Int) -> Int uses {} requires [x + 1, 2][0] == 3 = { x }
pub export fn h(x: Int) -> Int uses {} requires { let s = mk(x: x)
  s.v == 3 } = { x }
pub export fn i(x: Int) -> Int uses {} requires { let (p, q) = (x + 1, x)
  p == 3 } = { x }
`);
    const prog = typecheckProgram([utilAst, pdAst]);
    const art = compileProgram(prog);
    const dir = mkdtempSync(join(tmpdir(), "taut-0c-c3-"));
    try {
      writeFileSync(join(dir, "Util.mjs"), art.get("Util")!.js, "utf8");
      writeFileSync(join(dir, "C3.mjs"), art.get("Freeze.C3")!.js.replaceAll("./Util.js", "./Util.mjs"), "utf8");
      const mod = (await import(join(dir, "C3.mjs"))) as Record<string, (x: number) => { ok: boolean; value?: number; error?: { kind: string } }>;
      for (const k of "abcdefghi") {
        expect(mod[k]!(2)).toMatchObject({ ok: true, value: 2 });
        expect(mod[k]!(3)).toMatchObject({ ok: false, error: { kind: "Taut.Boundary.PreconditionViolation" } });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("Perf regressions (#150): invoice avoids BigInt(items.length) & redundant inner narrow; inventory flat facade preserves all defenses", async () => {
    const invoiceOut = compileModule(typecheckModule(parseModule(readFileSync(join(CORES_DIR, "invoice.tt"), "utf8"))));
    expect(invoiceOut.js).not.toContain("BigInt(items.length)");
    expect(invoiceOut.js).toContain("_acc0 = _narrow$InvoiceUsd(acc + (item.unit_price * item.qty));");

    const invOut = compileModule(typecheckModule(parseModule(readFileSync(join(CORES_DIR, "inventory.tt"), "utf8"))));
    expect(invOut.js).not.toContain("const _res = _fn$reserve$raw(");
    const invMod = (await import(`data:text/javascript;base64,${Buffer.from(invOut.js, "utf8").toString("base64")}`)) as {
      reserve: (row: unknown, expected_version: unknown, qty: unknown) => { ok: boolean; value?: { available: number; reserved: number; version: number }; error?: { kind: string } };
    };

    // Int64-ish Version > 2^31 still accepted by Int32-first fast path
    const bigVer = 10_000_000_000;
    const okBig = invMod.reserve({ available: 50, reserved: 10, version: bigVer }, bigVer, 5);
    expect(okBig).toMatchObject({ ok: true, value: { available: 45, reserved: 15, version: bigVer + 1 } });
    expect(Object.isFrozen(okBig)).toBe(true);
    expect(Object.isFrozen(okBig.value)).toBe(true);
    expect(Object.getPrototypeOf(okBig).constructor).toBeUndefined();
    expect(Object.getPrototypeOf(okBig.value).constructor).toBeUndefined();

    // Non-integer Version rejected
    expect(invMod.reserve({ available: 50, reserved: 10, version: 1.5 }, 1.5, 5).ok).toBe(false);
    // Invariant violation rejected
    expect(invMod.reserve({ available: 900_000_000, reserved: 200_000_000, version: 1 }, 1, 5)).toMatchObject({
      ok: false,
      error: { kind: "Taut.Boundary.InvariantViolation" },
    });
    // Precondition violation rejected
    expect(invMod.reserve({ available: 50, reserved: 10, version: 1 }, 1, 0)).toMatchObject({
      ok: false,
      error: { kind: "Taut.Boundary.PreconditionViolation" },
    });
    // Error variants
    expect(invMod.reserve({ available: 50, reserved: 10, version: 2 }, 1, 5)).toMatchObject({
      ok: false,
      error: { kind: "Inventory.Reserve.ReserveError.VersionConflict" },
    });
    expect(invMod.reserve({ available: 3, reserved: 10, version: 1 }, 1, 5)).toMatchObject({
      ok: false,
      error: { kind: "Inventory.Reserve.ReserveError.InsufficientStock" },
    });
    expect(invMod.reserve({ available: 50, reserved: 10, version: 1_000_000_000_000 }, 1_000_000_000_000, 5)).toMatchObject({
      ok: false,
      error: { kind: "Inventory.Reserve.ReserveError.VersionLimitExceeded" },
    });
    // Mutating getter read strictly once (single-read defense intact)
    let reads = 0;
    const hostileRow = {
      get available() {
        reads++;
        return reads === 1 ? 50 : -999;
      },
      reserved: 10,
      version: 1,
    };
    const rHostile = invMod.reserve(hostileRow, 1, 5);
    expect(reads).toBe(1);
    expect(rHostile).toMatchObject({ ok: true, value: { available: 45, reserved: 15, version: 2 } });
  });

  test("Opus freeze blockers (#190): R1 whole-self invariant, R2 whole-param requires, N3-residual inv/match, N5 recursive constructor", async () => {
    // R1: whole `self` in hoisted struct invariant (must NOT reference `pDec` before allocation!)
    const r1Src = `
module Freeze190.R1
level L0
realm shared

pub struct Q { a: Int, b: Int } invariant self != Q { a: 0, b: 0 }
pub export fn f(q: Q) -> Int uses {} = { q.a + q.b }
`;
    const r1Mod = (await compileAndLoad(r1Src)).mod;
    const r1f = r1Mod.f as (q: unknown) => { ok: boolean; value?: number; error?: { kind: string } };
    expect(r1f({ a: 1, b: 2 })).toMatchObject({ ok: true, value: 3 });
    expect(r1f({ a: 0, b: 0 })).toMatchObject({ ok: false, error: { kind: "Taut.Boundary.InvariantViolation" } });

    // R2: whole flat struct param in `requires` (must NOT skip `_p0` declaration!)
    const r2Src = `
module Freeze190.R2
level L0
realm shared

pub struct Row { a: Int, b: Int }
fn chk(r: Row) -> Bool uses {} = { r.a > 0 }
pub export fn f1(row: Row) -> Row uses {} requires chk(r: row) = { Row { a: row.a, b: row.b } }
pub export fn f2(row: Row) -> Row uses {} requires row != Row { a: 0, b: 0 } = { Row { a: row.a, b: row.b } }
pub export fn f3(row: Row) -> Row uses {} requires (match row { Row { a: 0, .. } => false, _ => true }) = { Row { a: row.a, b: row.b } }
`;
    const r2Mod = (await compileAndLoad(r2Src)).mod;
    for (const fnName of ["f1", "f2", "f3"]) {
      const fn = r2Mod[fnName] as (r: unknown) => { ok: boolean; value?: { a: number; b: number }; error?: { kind: string } };
      expect(fn({ a: 5, b: 6 })).toMatchObject({ ok: true, value: { a: 5, b: 6 } });
      expect(fn({ a: 0, b: 0 })).toMatchObject({ ok: false, error: { kind: "Taut.Boundary.PreconditionViolation" } });
    }

    // N3 residual: contract-mode struct invariants (_checkInvC$) + contract-mode match literal BigInt
    const n3Src = `
module Freeze190.N3
level L0
realm shared

pub struct A2 { v: Int } invariant self.v > 0
pub struct A3 { v: Int } invariant self.v == 3
fn mk2(x: Int) -> A2 uses {} = { A2 { v: x + 1 } }
fn mk3(x: Int) -> A3 uses {} = { A3 { v: x + 1 } }

pub export fn lit_inv(x: Int) -> Int uses {} requires A2 { v: x + 1 }.v > 0 = { x }
pub export fn fn_inv(x: Int) -> Int uses {} requires mk2(x: x).v > 0 = { x }
pub export fn eq_inv(x: Int) -> Int uses {} requires mk3(x: x).v == 3 = { x }
pub export fn match_big(x: Int) -> Int uses {} requires (match x + 1 { 3 => true, _ => false }) = { x }
`;
    const n3Mod = (await compileAndLoad(n3Src)).mod;
    expect((n3Mod.lit_inv as (x: number) => unknown)(0)).toMatchObject({ ok: true, value: 0 });
    expect((n3Mod.lit_inv as (x: number) => unknown)(-1)).toMatchObject({ ok: false, error: { kind: "Taut.Boundary.PreconditionViolation" } });
    expect((n3Mod.fn_inv as (x: number) => unknown)(0)).toMatchObject({ ok: true, value: 0 });
    expect((n3Mod.fn_inv as (x: number) => unknown)(-1)).toMatchObject({ ok: false, error: { kind: "Taut.Boundary.PreconditionViolation" } });
    expect((n3Mod.eq_inv as (x: number) => unknown)(2)).toMatchObject({ ok: true, value: 2 });
    expect((n3Mod.eq_inv as (x: number) => unknown)(1)).toMatchObject({ ok: false, error: { kind: "Taut.Boundary.PreconditionViolation" } });
    expect((n3Mod.match_big as (x: number) => unknown)(2)).toMatchObject({ ok: true, value: 2 });
    expect((n3Mod.match_big as (x: number) => unknown)(3)).toMatchObject({ ok: false, error: { kind: "Taut.Boundary.PreconditionViolation" } });

    // N5 residual: recursive struct & ADT with `constructor` (and `__proto__`) fields in iterative egress
    const n5Src = `
module Freeze190.N5
level L0
realm shared
import Core.Array

pub struct S { constructor: Int, ks: Array(S) }
pub type T = | Node { constructor: Int, next: T } | End
pub export fn mk_s(x: Int) -> S uses {} = { S { constructor: x, ks: [S { constructor: x + 1, ks: [] }] } }
pub export fn mk_t(x: Int) -> T uses {} = { Node { constructor: x, next: Node { constructor: x + 1, next: End } } }
`;
    const n5Mod = (await compileAndLoad(n5Src)).mod;
    const rs = (n5Mod.mk_s as (x: number) => { ok: boolean; value: { constructor: number; ks: Array<{ constructor: number; ks: unknown[] }> } })(7);
    expect(rs.ok).toBe(true);
    expect(rs.value.constructor).toBe(7);
    expect(rs.value.ks[0]!.constructor).toBe(8);
    expect(Object.isFrozen(rs.value)).toBe(true);
    expect(Object.getOwnPropertyDescriptor(rs.value, "constructor")?.writable).toBe(false);
    expect(Object.getOwnPropertyDescriptor(rs.value, "constructor")?.configurable).toBe(false);

    const rt = (n5Mod.mk_t as (x: number) => { ok: boolean; value: { tag: string; constructor: number; next: { tag: string; constructor: number } } })(9);
    expect(rt.ok).toBe(true);
    expect(rt.value.constructor).toBe(9);
    expect(rt.value.next.constructor).toBe(10);
    expect(Object.isFrozen(rt.value)).toBe(true);
    expect(Object.getOwnPropertyDescriptor(rt.value, "constructor")?.writable).toBe(false);
  });
});
