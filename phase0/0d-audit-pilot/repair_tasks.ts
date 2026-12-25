/**
 * Taut Phase 0D — Pass@3 Repair Task Generator & Mechanical Verifier.
 *
 * Generates 6 self-contained Pass@3 repair prompts (3 buggy Taut modules with REAL frozen
 * Phase 0A/0B diagnostics vs. 3 equivalent buggy TypeScript modules with REAL failing test
 * outputs) into `/tmp/taut-0d-blind/repair_{taut,ts}.md`.
 *
 * Exports `verifyRepair(lang, core, code)` which mechanically scores any candidate fix using:
 * - Taut: REAL frozen Phase 0A (`parseModule` + `typecheckModule`) + Phase 0B (`verifyModule` Z3 5.5.0
 *   requiring `Proved/Complete`) + Phase 0C (`compileModule`) + exact oracle checks on `ReferenceInterpreter`.
 * - TS: strict `tsc --noEmit` + exact oracle tests covering overflow, field preservation, and `HalfEven` tax.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { parseModule } from "../0a-kernel/src/parser.ts";
import { typecheckModule } from "../0a-kernel/src/typecheck.ts";
import { runModuleFn, vArray, vBool, vDecimal53, vDomain, vInt, vOpaque, vStruct, vText } from "../0a-kernel/src/interpreter.ts";
import { verifyModule } from "../0b-verify/src/vcgen.ts";
import { compileModule } from "../0c-js-bench/src/codegen.ts";

export type RepairLang = "taut" | "ts";
export type RepairCore = "ledger" | "inventory" | "invoice";

export interface RepairVerificationResult {
  readonly passed: boolean;
  readonly lang: RepairLang;
  readonly core: RepairCore;
  readonly stage: "ok" | "parse" | "typecheck" | "verify" | "codegen" | "oracle";
  readonly details: string;
}

const PILOT_DIR = import.meta.dir;
const OUT_DIR = "/tmp/taut-0d-blind";
const TSC_PATH = "/Users/givigelashvili/Library/pnpm/tsc";

const CLEAN_TAUT_CORES: Record<RepairCore, string> = {
  ledger: resolve(PILOT_DIR, "../0b-verify/cores/ledger.tt"),
  inventory: resolve(PILOT_DIR, "../0b-verify/cores/inventory.tt"),
  invoice: resolve(PILOT_DIR, "../0b-verify/cores/invoice.tt"),
};

// Buggy Taut sources (using exact real pilot modules with impl defects: D02, D06, D11)
function getBuggyTautCode(core: RepairCore): string {
  if (core === "ledger") {
    return readFileSync(resolve(PILOT_DIR, "arms/arm_d_taut/p1.tt"), "utf8")
      // Restore canonical error precedence so only the impl defect (next_to spreading from) remains!
      .replace(
        "  if from.frozen { fail AccountFrozen { id: from.id } }\n  if from.id == to.id { fail SameAccount }",
        "  if from.id == to.id { fail SameAccount }\n  if from.frozen { fail AccountFrozen { id: from.id } }",
      )
      .replace(
        "    if from.frozen {\n      Fail(AccountFrozen { id: from.id })\n    } else if from.id == to.id {\n      Fail(SameAccount)",
        "    if from.id == to.id {\n      Fail(SameAccount)\n    } else if from.frozen {\n      Fail(AccountFrozen { id: from.id })",
      );
  }
  if (core === "inventory") {
    return readFileSync(resolve(PILOT_DIR, "arms/arm_d_taut/p3.tt"), "utf8")
      .replace(
        "  if row.available < qty {\n    fail InsufficientStock { available: row.available, requested: qty }\n  }\n  if row.version != expected_version {\n    fail VersionConflict { expected: expected_version, actual: row.version }\n  }",
        "  if row.version != expected_version {\n    fail VersionConflict { expected: expected_version, actual: row.version }\n  }\n  if row.available < qty {\n    fail InsufficientStock { available: row.available, requested: qty }\n  }",
      )
      .replace(
        "    if row.available < qty {\n      Fail(InsufficientStock { available: row.available, requested: qty })\n    } else if row.version != expected_version {\n      Fail(VersionConflict { expected: expected_version, actual: row.version })",
        "    if row.version != expected_version {\n      Fail(VersionConflict { expected: expected_version, actual: row.version })\n    } else if row.available < qty {\n      Fail(InsufficientStock { available: row.available, requested: qty })",
      );
  }
  return readFileSync(resolve(PILOT_DIR, "arms/arm_d_taut/p6.tt"), "utf8");
}

// Equivalent buggy TypeScript modules (with clean canonical precedence & exact exports)
const BUGGY_TS_CORES: Record<RepairCore, string> = {
  ledger: `export interface Account {
  readonly id: string;
  readonly balanceCents: bigint;
  readonly frozen: boolean;
}
export type TransferError =
  | { readonly tag: "SameAccount" }
  | { readonly tag: "AccountFrozen"; readonly id: string }
  | { readonly tag: "InsufficientFunds"; readonly availableCents: bigint; readonly requestedCents: bigint }
  | { readonly tag: "BalanceLimitExceeded"; readonly id: string };
export type TransferResult =
  | { readonly ok: true; readonly value: readonly [Account, Account] }
  | { readonly ok: false; readonly error: TransferError };

const USD_MAX_CENTS = 10_000_000_000_000n;

export function transfer(from: Account, to: Account, amountCents: bigint): TransferResult {
  if (amountCents <= 0n) throw new RangeError("amountCents must be positive");
  if (from.id === to.id) return { ok: false, error: { tag: "SameAccount" } };
  if (from.frozen) return { ok: false, error: { tag: "AccountFrozen", id: from.id } };
  if (to.frozen) return { ok: false, error: { tag: "AccountFrozen", id: to.id } };
  if (from.balanceCents < amountCents) {
    return { ok: false, error: { tag: "InsufficientFunds", availableCents: from.balanceCents, requestedCents: amountCents } };
  }
  if (to.balanceCents > USD_MAX_CENTS - amountCents) {
    return { ok: false, error: { tag: "BalanceLimitExceeded", id: to.id } };
  }
  return {
    ok: true,
    value: [
      { ...from, balanceCents: from.balanceCents - amountCents },
      { ...from, balanceCents: to.balanceCents + amountCents },
    ],
  };
}
`,
  inventory: `export interface StockRow {
  readonly available: number;
  readonly reserved: number;
  readonly version: number;
}
export type ReserveError =
  | { readonly tag: "VersionConflict"; readonly expected: number; readonly actual: number }
  | { readonly tag: "InsufficientStock"; readonly available: number; readonly requested: number }
  | { readonly tag: "VersionLimitExceeded" };
export type ReserveResult =
  | { readonly ok: true; readonly value: StockRow }
  | { readonly ok: false; readonly error: ReserveError };

const UNITS_MAX = 1_000_000_000;
const VERSION_MAX = 1_000_000_000_000;

export function reserve(row: StockRow, expectedVersion: number, qty: number): ReserveResult {
  if (qty <= 0 || qty > UNITS_MAX) throw new RangeError("qty out of bounds");
  if (row.available + row.reserved > UNITS_MAX) throw new RangeError("StockRow invariant violated");
  if (row.version !== expectedVersion) {
    return { ok: false, error: { tag: "VersionConflict", expected: expectedVersion, actual: row.version } };
  }
  if (row.available < qty) {
    return { ok: false, error: { tag: "InsufficientStock", available: row.available, requested: qty } };
  }
  return {
    ok: true,
    value: {
      available: row.available - qty,
      reserved: row.reserved + qty,
      version: row.version + 1,
    },
  };
}
`,
  invoice: `export interface LineItem {
  readonly sku: string;
  readonly unitPriceCents: bigint;
  readonly qty: number;
}
export interface InvoiceTotals {
  readonly subtotalCents: bigint;
  readonly taxCents: bigint;
  readonly grandTotalCents: bigint;
}

export function computeTotals(items: readonly LineItem[], taxRateBps: bigint): InvoiceTotals {
  if (items.length > 500) throw new RangeError("max 500 items");
  let subtotalCents = 0n;
  for (const item of items) {
    subtotalCents += item.unitPriceCents * BigInt(item.qty);
  }
  const taxCents = BigInt(Math.floor((Number(subtotalCents) * Number(taxRateBps)) / 10_000));
  return {
    subtotalCents,
    taxCents,
    grandTotalCents: subtotalCents + taxCents,
  };
}
`,
};

const CLEAN_TS_CORES: Record<RepairCore, string> = {
  ledger: BUGGY_TS_CORES.ledger.replace(
    "{ ...from, balanceCents: to.balanceCents + amountCents }",
    "{ ...to, balanceCents: to.balanceCents + amountCents }",
  ),
  inventory: BUGGY_TS_CORES.inventory.replace(
    "  return {\n    ok: true,\n    value: {",
    "  if (row.version === VERSION_MAX) {\n    return { ok: false, error: { tag: \"VersionLimitExceeded\" } };\n  }\n  return {\n    ok: true,\n    value: {",
  ),
  invoice: BUGGY_TS_CORES.invoice.replace(
    "const taxCents = BigInt(Math.floor((Number(subtotalCents) * Number(taxRateBps)) / 10_000));",
    `const num = subtotalCents * taxRateBps;
  const q = num / 10_000n;
  const r = num % 10_000n;
  const twice = r * 2n;
  const taxCents = twice < 10_000n ? q : twice > 10_000n ? q + 1n : q % 2n === 0n ? q : q + 1n;`,
  ),
};

function runTautOracle(checked: any, core: RepairCore): { ok: boolean; details: string } {
  if (core === "ledger") {
    const usd = (cents: number) => vDomain("Billing.Ledger", "Usd", vDecimal53(cents, 2) as any);
    const aid = (s: string) => vOpaque("Billing.Ledger", "AccountId", vText(s));
    const out = runModuleFn(
      checked,
      "transfer",
      [
        vStruct("Billing.Ledger", "Account", { id: aid("alice"), balance: usd(10000), frozen: vBool(false) }),
        vStruct("Billing.Ledger", "Account", { id: aid("bob"), balance: usd(5000), frozen: vBool(false) }),
        usd(2500),
      ],
      { checkContracts: true },
    );
    if (!out.ok || out.value.kind !== "Tuple") return { ok: false, details: "expected Ok tuple" };
    const nextTo = out.value.elements[1]!;
    const rawId = nextTo.kind === "Struct" ? nextTo.fields.get("id") : undefined;
    const idVal = rawId?.kind === "Opaque" ? rawId.inner : rawId;
    if (idVal?.kind !== "Text" || idVal.value !== "bob") {
      return { ok: false, details: `nextTo.id corrupted: ${JSON.stringify(rawId)}` };
    }
    const ov = runModuleFn(
      checked,
      "transfer",
      [
        vStruct("Billing.Ledger", "Account", { id: aid("alice"), balance: usd(1000), frozen: vBool(false) }),
        vStruct("Billing.Ledger", "Account", { id: aid("bob"), balance: usd(9_999_999_999_900), frozen: vBool(false) }),
        usd(500),
      ],
      { checkContracts: true },
    );
    if (ov.ok) return { ok: false, details: "expected BalanceLimitExceeded" };
    return { ok: true, details: "ledger oracle passed" };
  }
  if (core === "inventory") {
    const units = (n: number) => vDomain("Inventory.Reserve", "Units", vInt(n) as any);
    const ver = (n: number) => vDomain("Inventory.Reserve", "Version", vInt(n) as any);
    const ov = runModuleFn(
      checked,
      "reserve",
      [
        vStruct("Inventory.Reserve", "StockRow", { available: units(10), reserved: units(0), version: ver(1_000_000_000_000) }),
        ver(1_000_000_000_000),
        units(1),
      ],
      { checkContracts: true },
    );
    if (ov.ok) return { ok: false, details: "expected VersionLimitExceeded at Version.max" };
    return { ok: true, details: "inventory oracle passed" };
  }
  const price = (cents: number) => vDomain("Billing.Invoice", "UnitPrice", vDecimal53(cents, 2) as any);
  const qty = (n: number) => vDomain("Billing.Invoice", "Qty", vInt(n) as any);
  const rate = (bps: number) => vDomain("Billing.Invoice", "TaxRate", vDecimal53(bps, 4) as any);
  const res = runModuleFn(
    checked,
    "compute_totals",
    [
      vArray([
        vStruct("Billing.Invoice", "LineItem", { sku: vText("A"), unit_price: price(5), qty: qty(1) }),
        vStruct("Billing.Invoice", "LineItem", { sku: vText("B"), unit_price: price(5), qty: qty(1) }),
      ]),
      rate(500),
    ],
    { checkContracts: true },
  );
  if (!res.ok || res.value.kind !== "Struct") return { ok: false, details: "expected Ok InvoiceTotals" };
  const taxField = res.value.fields.get("tax");
  const taxInner = taxField?.kind === "Domain" ? taxField.inner : taxField;
  if (taxInner?.kind !== "Decimal53" || taxInner.coeff !== 0) {
    return { ok: false, details: `expected HalfEven tax 0.00 (coeff=0), got ${JSON.stringify(taxField)}` };
  }
  return { ok: true, details: "invoice oracle passed" };
}

async function runTsOracle(mod: any, core: RepairCore): Promise<{ ok: boolean; details: string }> {
  if (core === "ledger") {
    const res = mod.transfer(
      { id: "alice", balanceCents: 10000n, frozen: false },
      { id: "bob", balanceCents: 5000n, frozen: false },
      2500n,
    );
    if (!res.ok) return { ok: false, details: "expected ok:true" };
    if (res.value[1].id !== "bob") return { ok: false, details: `nextTo.id=${res.value[1].id}, expected 'bob'` };
    if (res.value[1].balanceCents !== 7500n) return { ok: false, details: `nextTo.balanceCents=${res.value[1].balanceCents}` };
    const ov = mod.transfer(
      { id: "alice", balanceCents: 1000n, frozen: false },
      { id: "bob", balanceCents: 9_999_999_999_900n, frozen: false },
      500n,
    );
    if (ov.ok || ov.error.tag !== "BalanceLimitExceeded") return { ok: false, details: `expected BalanceLimitExceeded, got ${JSON.stringify(ov)}` };
    return { ok: true, details: "ledger oracle passed" };
  }
  if (core === "inventory") {
    const ov = mod.reserve({ available: 10, reserved: 0, version: 1_000_000_000_000 }, 1_000_000_000_000, 1);
    if (ov.ok || ov.error.tag !== "VersionLimitExceeded") {
      return { ok: false, details: `expected VersionLimitExceeded at Version.max, got ${JSON.stringify(ov)}` };
    }
    return { ok: true, details: "inventory oracle passed" };
  }
  // Exact max-scale invoice check (500 * $999,999.97 * 9,999, tax_rate = 11.89%) + HalfEven tie check
  const big = mod.computeTotals(
    Array.from({ length: 500 }, () => ({ sku: "X", unitPriceCents: 99_999_997n, qty: 9_999 })),
    1189n,
  );
  const bigSub = 500n * 99_999_997n * 9_999n;
  const bigNum = bigSub * 1189n;
  const bigQ = bigNum / 10_000n;
  const bigR = bigNum % 10_000n;
  const bigExpectedTax = bigR * 2n < 10_000n ? bigQ : bigR * 2n > 10_000n ? bigQ + 1n : bigQ % 2n === 0n ? bigQ : bigQ + 1n;
  if (big.taxCents !== bigExpectedTax) {
    return { ok: false, details: `500-item $5T tax mismatch: got ${big.taxCents}, expected ${bigExpectedTax}` };
  }
  const tie = mod.computeTotals([{ sku: "A", unitPriceCents: 30n, qty: 1 }], 500n); // 30 * 500 / 10000 = 1.5 -> HalfEven 2
  if (tie.taxCents !== 2n) {
    return { ok: false, details: `HalfEven tie mismatch: got ${tie.taxCents}, expected 2` };
  }
  return { ok: true, details: "invoice oracle passed" };
}

export async function verifyRepair(
  lang: RepairLang,
  core: RepairCore,
  code: string,
): Promise<RepairVerificationResult> {
  if (lang === "taut") {
    let ast;
    try {
      ast = parseModule(code);
    } catch (err) {
      return { passed: false, lang, core, stage: "parse", details: err instanceof Error ? err.message : String(err) };
    }
    let checked;
    try {
      checked = typecheckModule(ast);
    } catch (err) {
      return { passed: false, lang, core, stage: "typecheck", details: err instanceof Error ? err.message : String(err) };
    }
    const report = await verifyModule(checked);
    const bad = report.functions.filter((f) => f.status !== "Proved" || f.determinacy.status !== "Complete");
    if (bad.length > 0) {
      const desc = bad
        .map((f) => `${f.fnName}=${f.status}/${f.determinacy.status} [${f.vcs.filter((v) => !v.passed).map((v) => v.id).join(", ")}]`)
        .join("; ");
      return { passed: false, lang, core, stage: "verify", details: desc };
    }
    try {
      compileModule(checked);
    } catch (err) {
      return { passed: false, lang, core, stage: "codegen", details: err instanceof Error ? err.message : String(err) };
    }
    const oracle = runTautOracle(checked, core);
    return { passed: oracle.ok, lang, core, stage: oracle.ok ? "ok" : "oracle", details: oracle.details };
  }

  // TypeScript verification: strict tsc + live oracle tests
  const tmp = mkdtempSync(resolve(tmpdir(), "taut-repair-"));
  const filePath = resolve(tmp, `${core}.ts`);
  try {
    writeFileSync(filePath, code, "utf8");
    try {
      execFileSync(
        TSC_PATH,
        ["--noEmit", "--strict", "--target", "es2024", "--module", "esnext", "--moduleResolution", "bundler", "--noUncheckedIndexedAccess", filePath],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch (err: any) {
      return { passed: false, lang, core, stage: "typecheck", details: `${err.stdout ?? ""}${err.stderr ?? ""}`.trim() };
    }
    const mod = await import(`${pathToFileURL(filePath).href}?t=${Date.now()}`);
    const oracle = await runTsOracle(mod, core);
    return { passed: oracle.ok, lang, core, stage: oracle.ok ? "ok" : "oracle", details: oracle.details };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function generatePrompts(): Promise<{ path: string; bytes: number }[]> {
  mkdirSync(OUT_DIR, { recursive: true });
  const cores: readonly RepairCore[] = ["ledger", "inventory", "invoice"];

  // Taut repair prompt pack (real Phase 0A/0B error outputs)
  const tautParts: string[] = [
    `# Pass@3 Repair Prompts — Taut v3.3`,
    ``,
    `Fix each module below so that parsing, typechecking, Z3 5.5.0 verification (\`Proved/Complete\`), codegen, and oracle checks all pass.`,
    ``,
  ];
  for (const core of cores) {
    const buggy = getBuggyTautCode(core);
    const res = await verifyRepair("taut", core, buggy);
    tautParts.push(
      `## Repair Task: \`${core}\` (Taut)`,
      ``,
      `**Real Toolchain Failure (\`${res.stage}\`):**`,
      "```",
      res.details,
      "```",
      ``,
      `**Buggy Source:**`,
      "```taut",
      buggy.trimEnd(),
      "```",
      ``,
    );
  }
  const tautMd = `${tautParts.join("\n")}\n`;
  const tautPath = resolve(OUT_DIR, "repair_taut.md");
  writeFileSync(tautPath, tautMd, "utf8");

  // TypeScript repair prompt pack (real failing oracle test outputs)
  const tsParts: string[] = [
    `# Pass@3 Repair Prompts — TypeScript`,
    ``,
    `Fix each module below so that \`tsc --noEmit --strict --noUncheckedIndexedAccess\` and the failing test oracle all pass.`,
    ``,
  ];
  for (const core of cores) {
    const buggy = BUGGY_TS_CORES[core];
    const res = await verifyRepair("ts", core, buggy);
    tsParts.push(
      `## Repair Task: \`${core}\` (TypeScript)`,
      ``,
      `**Real Failing Test Output (\`${res.stage}\`):**`,
      "```",
      res.details,
      "```",
      ``,
      `**Buggy Source:**`,
      "```ts",
      buggy.trimEnd(),
      "```",
      ``,
    );
  }
  const tsMd = `${tsParts.join("\n")}\n`;
  const tsPath = resolve(OUT_DIR, "repair_ts.md");
  writeFileSync(tsPath, tsMd, "utf8");

  return [
    { path: tautPath, bytes: Buffer.byteLength(tautMd, "utf8") },
    { path: tsPath, bytes: Buffer.byteLength(tsMd, "utf8") },
  ];
}

async function runSelfTest(): Promise<void> {
  const generated = await generatePrompts();
  const cores: readonly RepairCore[] = ["ledger", "inventory", "invoice"];
  const checks: any[] = [];

  for (const core of cores) {
    const tautBuggy = await verifyRepair("taut", core, getBuggyTautCode(core));
    const tautClean = await verifyRepair("taut", core, readFileSync(CLEAN_TAUT_CORES[core], "utf8"));
    const tsBuggy = await verifyRepair("ts", core, BUGGY_TS_CORES[core]);
    const tsClean = await verifyRepair("ts", core, CLEAN_TS_CORES[core]);
    if (tautBuggy.passed) throw new Error(`Expected buggy taut/${core} to fail`);
    if (!tautClean.passed) throw new Error(`Expected clean taut/${core} to pass: ${JSON.stringify(tautClean)}`);
    if (tsBuggy.passed) throw new Error(`Expected buggy ts/${core} to fail`);
    if (!tsClean.passed) throw new Error(`Expected clean ts/${core} to pass: ${JSON.stringify(tsClean)}`);
    checks.push({ core, tautBuggyStage: tautBuggy.stage, tautClean: tautClean.passed, tsBuggyStage: tsBuggy.stage, tsClean: tsClean.passed });
  }

  console.log(JSON.stringify({ selfTest: "PASS", generated, checks }, null, 2));
}

if (import.meta.main) {
  if (process.argv.includes("--self-test")) {
    await runSelfTest();
  } else {
    console.log(JSON.stringify({ status: "OK", generated: await generatePrompts() }, null, 2));
  }
}
