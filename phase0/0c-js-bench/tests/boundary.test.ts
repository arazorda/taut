import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { parseModule } from "../../0a-kernel/src/parser.ts";
import { typecheckModule } from "../../0a-kernel/src/typecheck.ts";
import {
  type OutcomeValue,
  type TautValue,
  runModuleFn,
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
import { type CompiledModuleOutput, compileModule } from "../src/codegen.ts";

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
