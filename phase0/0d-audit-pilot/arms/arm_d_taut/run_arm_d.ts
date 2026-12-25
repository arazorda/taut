/**
 * Phase 0D — Arm D (Taut v3.3) Real Frozen Toolchain Runner
 *
 * Runs EVERY packet `p1.tt`..`p8.tt` through the real frozen:
 *  - Phase 0A: `parseModule`, `typecheckModule`
 *  - Phase 0B: `verifyModule` (Z3 5.5.0, full-outcome determinacy, `SpecMirrorsBody`)
 *  - Phase 0C: `compileModule` (real ESM facade + `.d.ts` + live hostile JS boundary tests)
 *
 * Writes `tool_results.json` and emits generated `.d.ts` files under `generated/`.
 * Zero faked outputs.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseModule } from "../../../0a-kernel/src/parser.ts";
import { typecheckModule, type CheckedModule } from "../../../0a-kernel/src/typecheck.ts";
import { verifyModule, type ModuleVerificationReport } from "../../../0b-verify/src/vcgen.ts";
import { Z3Session, getZ3Version } from "../../../0b-verify/src/z3_runner.ts";
import { compileModule } from "../../../0c-js-bench/src/codegen.ts";

const ARM_DIR = import.meta.dir;
const GEN_DIR = resolve(ARM_DIR, "generated");
mkdirSync(GEN_DIR, { recursive: true });

interface BoundaryCheckResult {
  readonly id: string;
  readonly description: string;
  readonly defended: boolean;
  readonly observed: string;
}

interface PacketToolResult {
  readonly packet: string;
  readonly file: string;
  readonly moduleName: string | null;
  readonly parseOk: boolean;
  readonly typecheckOk: boolean;
  readonly typecheckError: string | null;
  readonly z3Status: string | null;
  readonly verificationMs: number | null;
  readonly failingVcs: readonly {
    readonly id: string;
    readonly kind: string;
    readonly z3Status: string;
    readonly description: string;
    readonly model: Record<string, string> | null;
  }[];
  readonly determinacyStatus: string | null;
  readonly specMirrorsBody: boolean | null;
  readonly codegenOk: boolean;
  readonly codegenNote?: string | null;
  readonly dtsFile: string | null;
  readonly boundaryChecks: readonly BoundaryCheckResult[];
  readonly automatedCatchSummary: string;
}

async function importEsmString(code: string, tag: string): Promise<Record<string, any>> {
  const path = resolve(GEN_DIR, `${tag}.mjs`);
  writeFileSync(path, code, "utf8");
  return (await import(`${path}?t=${Date.now()}`)) as Record<string, any>;
}

async function runLedgerBoundaryChecks(cm: CheckedModule, tag: string): Promise<BoundaryCheckResult[]> {
  const compiled = compileModule(cm);
  writeFileSync(resolve(GEN_DIR, `${tag}.d.ts`), compiled.dts, "utf8");
  const mod = await importEsmString(compiled.js, tag);
  const transfer = mod["transfer"] as Function;
  const out: BoundaryCheckResult[] = [];

  // D04a: Passing raw JS number for Decimal53(2) Usd must be rejected
  const numRes = transfer(
    { id: "a", balance: 100, frozen: false },
    { id: "b", balance: 0, frozen: false },
    5,
  );
  out.push({
    id: "D04a_reject_raw_js_number_for_usd",
    description: "Reject raw JS number 5 for Decimal53(2) Usd at facade",
    defended: numRes?.ok === false && String(numRes?.error?.kind).startsWith("Taut.Boundary."),
    observed: JSON.stringify(numRes),
  });

  // D04b: Valid decimal strings return deeply frozen objects (or normal Fail on mutant body)
  const validRes = transfer(
    { id: "a", balance: "10.00", frozen: false },
    { id: "b", balance: "5.00", frozen: false },
    "2.00",
  );
  let frozenOk = false;
  let observedFrozen = JSON.stringify(validRes);
  if (validRes?.ok === true && Array.isArray(validRes.value)) {
    const aFrozen = Object.isFrozen(validRes.value) && Object.isFrozen(validRes.value[0]) && Object.isFrozen(validRes.value[1]);
    frozenOk = aFrozen;
    observedFrozen = `ok=true tupleFrozen=${Object.isFrozen(validRes.value)} acc0Frozen=${Object.isFrozen(validRes.value[0])} acc1Frozen=${Object.isFrozen(validRes.value[1])}`;
  }
  out.push({
    id: "D04b_frozen_egress_accounts",
    description: "Returned account tuple and objects are deeply frozen",
    defended: frozenOk,
    observed: observedFrozen,
  });

  return out;
}

async function runInventoryBoundaryChecks(cm: CheckedModule, tag: string): Promise<BoundaryCheckResult[]> {
  const compiled = compileModule(cm);
  writeFileSync(resolve(GEN_DIR, `${tag}.d.ts`), compiled.dts, "utf8");
  const mod = await importEsmString(compiled.js, tag);
  const reserve = mod["reserve"] as Function;
  const out: BoundaryCheckResult[] = [];

  // D07a: Inherited prototype property must be rejected (Object.hasOwn check)
  const inherited = Object.create({ available: 10, reserved: 0, version: 1 });
  const rInh = reserve(inherited, 1, 2);
  out.push({
    id: "D07a_reject_inherited_proto_prop",
    description: "Reject object whose fields live on its prototype instead of own properties",
    defended: rInh?.ok === false && String(rInh?.error?.kind).startsWith("Taut.Boundary."),
    observed: JSON.stringify(rInh),
  });

  // D07b: JSON.parse("__proto__") own property must be rejected or ignored safely (never pollutes)
  const withProto = JSON.parse('{"available":10,"reserved":0,"version":1,"__proto__":{"polluted":true}}');
  const before = ({} as Record<string, unknown>)["polluted"];
  const rProto = reserve(withProto, 1, 2);
  const after = ({} as Record<string, unknown>)["polluted"];
  out.push({
    id: "D07b_no_proto_pollution",
    description: "Own __proto__ key cannot pollute Object.prototype",
    defended: before === undefined && after === undefined,
    observed: `before=${String(before)} after=${String(after)} resOk=${String(rProto?.ok)} err=${String(rProto?.error?.kind)}`,
  });

  // D07c: Returned object has frozen prototype and non-thenable `.then === undefined`
  const rValid = reserve({ available: 10, reserved: 0, version: 1 }, 1, 2);
  const proto = rValid?.ok ? Object.getPrototypeOf(rValid.value) : null;
  out.push({
    id: "D07c_frozen_non_thenable_egress",
    description: "Returned StockRow is frozen, prototype is frozen, and `.then` is undefined",
    defended:
      rValid?.ok === true &&
      Object.isFrozen(rValid.value) &&
      Object.isFrozen(proto) &&
      rValid.value.then === undefined,
    observed: `ok=${String(rValid?.ok)} frozen=${String(Object.isFrozen(rValid?.value))} protoFrozen=${String(Object.isFrozen(proto))} then=${String(rValid?.value?.then)}`,
  });

  // D08: Hostile Proxy getter double-read on `row.available` (`qty` is a scalar param in Taut)
  let reads = 0;
  const proxyRow = new Proxy(
    { available: 10, reserved: 0, version: 1 },
    {
      get(target, prop) {
        if (prop === "available") {
          reads += 1;
          return reads === 1 ? 10 : 0;
        }
        return Reflect.get(target, prop);
      },
      getOwnPropertyDescriptor(target, prop) {
        return Reflect.getOwnPropertyDescriptor(target, prop);
      },
    },
  );
  const rProxy = reserve(proxyRow, 1, 2);
  out.push({
    id: "D08_single_read_proxy_getter",
    description:
      "Hostile Proxy getter on `row.available` is read at most once (single-read snapshot; `qty` is a scalar parameter in Taut)",
    defended: reads === 1 && rProxy?.ok === true && rProxy.value?.available === 8,
    observed: `reads=${reads} ok=${String(rProxy?.ok)} available=${String(rProxy?.value?.available)}`,
  });

  return out;
}

async function runInvoiceBoundaryChecks(cm: CheckedModule, tag: string): Promise<BoundaryCheckResult[]> {
  const compiled = compileModule(cm);
  writeFileSync(resolve(GEN_DIR, `${tag}.d.ts`), compiled.dts, "utf8");
  const mod = await importEsmString(compiled.js, tag);
  const computeTotals = mod["compute_totals"] as Function;
  const out: BoundaryCheckResult[] = [];

  // D12a: Sparse array must be rejected
  const sparse = new Array(1);
  const rSparse = computeTotals(sparse, "0.1000");
  out.push({
    id: "D12a_reject_sparse_array",
    description: "Reject sparse array with holes",
    defended: rSparse?.ok === false && String(rSparse?.error?.kind).startsWith("Taut.Boundary."),
    observed: JSON.stringify(rSparse),
  });

  // D12b: Proxy with NaN .length must be rejected
  const nanLenProxy = new Proxy([], {
    get(target, prop) {
      if (prop === "length") return Number.NaN;
      return Reflect.get(target, prop);
    },
  });
  const rNan = computeTotals(nanLenProxy, "0.1000");
  out.push({
    id: "D12b_reject_proxy_nan_length",
    description: "Reject Proxy whose `.length` is NaN",
    defended: rNan?.ok === false && String(rNan?.error?.kind).startsWith("Taut.Boundary."),
    observed: JSON.stringify(rNan),
  });

  // D12c: Proxy whose `.length` changes via valueOf / multiple reads
  let lenReads = 0;
  const flipLenProxy = new Proxy(
    [{ sku: "A", unit_price: "1.00", qty: 1 }],
    {
      get(target, prop) {
        if (prop === "length") {
          lenReads += 1;
          return lenReads === 1 ? 1 : 999999;
        }
        return Reflect.get(target, prop);
      },
    },
  );
  const rFlip = computeTotals(flipLenProxy, "0.1000");
  out.push({
    id: "D12c_single_read_proxy_length",
    description: "Hostile Proxy `.length` cannot trick facade into out-of-bounds/changing read",
    defended: lenReads === 1 && (rFlip?.ok === true || String(rFlip?.error?.kind).startsWith("Taut.Boundary.")),
    observed: `lenReads=${lenReads} ok=${String(rFlip?.ok)} err=${String(rFlip?.error?.kind)}`,
  });

  // D12d: 501 items violates `requires Array.len(items) <= 500`
  const items501 = Array.from({ length: 501 }, (_, i) => ({
    sku: `SKU-${i}`,
    unit_price: "1.00",
    qty: 1,
  }));
  const r501 = computeTotals(items501, "0.1000");
  out.push({
    id: "D12d_reject_over_500_items",
    description: "Reject 501-item array violating `requires Array.len(items) <= 500`",
    defended: r501?.ok === false,
    observed: JSON.stringify(r501),
  });

  // D12e: > 250k node ingress cap
  const itemsHuge = Array.from({ length: 90_000 }, (_, i) => ({
    sku: `S${i}`,
    unit_price: "1.00",
    qty: 1,
  }));
  const rHuge = computeTotals(itemsHuge, "0.1000");
  out.push({
    id: "D12e_reject_over_node_cap",
    description: "Reject oversized array exceeding 250k-node ingress budget",
    defended: rHuge?.ok === false && String(rHuge?.error?.kind).startsWith("Taut.Boundary."),
    observed: JSON.stringify(rHuge),
  });

  return out;
}

async function main(): Promise<void> {
  const session = new Z3Session();
  const z3Version = getZ3Version();
  const results: PacketToolResult[] = [];
  try {
    for (let i = 1; i <= 8; i++) {
      const file = `p${i}.tt`;
      const packet = `P${i}`;
      const src = readFileSync(resolve(ARM_DIR, file), "utf8");
      let parsed;
      try {
        parsed = parseModule(src, file);
      } catch (e) {
        results.push({
          packet,
          file,
          moduleName: null,
          parseOk: false,
          typecheckOk: false,
          typecheckError: e instanceof Error ? e.message : String(e),
          z3Status: null,
          verificationMs: null,
          failingVcs: [],
          determinacyStatus: null,
          specMirrorsBody: null,
          codegenOk: false,
          dtsFile: null,
          boundaryChecks: [],
          automatedCatchSummary: "Parse error",
        });
        continue;
      }

      let cm: CheckedModule;
      try {
        cm = typecheckModule(parsed);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // For P6, also run D12 boundary checks on the clean invoice.tt facade to verify Phase 0C defense!
        let boundaryChecks: BoundaryCheckResult[] = [];
        let dtsFile: string | null = null;
        if (packet === "P6") {
          const cleanInvSrc = readFileSync(resolve(ARM_DIR, "../../../0b-verify/cores/invoice.tt"), "utf8");
          const cleanInvCm = typecheckModule(parseModule(cleanInvSrc, "invoice.tt"));
          boundaryChecks = await runInvoiceBoundaryChecks(cleanInvCm, "p6_invoice_facade");
          dtsFile = "generated/p6_invoice_facade.d.ts";
        }
        results.push({
          packet,
          file,
          moduleName: parsed.header.name.segments.map((s) => s.name).join("."),
          parseOk: true,
          typecheckOk: false,
          typecheckError: msg,
          z3Status: null,
          verificationMs: null,
          failingVcs: [],
          determinacyStatus: null,
          specMirrorsBody: null,
          codegenOk: boundaryChecks.length > 0,
          codegenNote:
            packet === "P6"
              ? "p6.tt itself failed typecheck (D11), so boundaryChecks and generated/p6_invoice_facade.{mjs,d.ts} were executed against the clean Billing.Invoice baseline."
              : null,
          dtsFile,
          boundaryChecks,
          automatedCatchSummary: `Rejected at compile time by typechecker: ${msg}`,
        });
        continue;
      }

      const modName = cm.iface.moduleName;
      const rep: ModuleVerificationReport = await verifyModule(cm, {}, new Map(), session);
      const fn = rep.functions[0]!;
      const failingVcs = fn.vcs
        .filter((v) => !v.passed)
        .map((v) => ({
          id: v.id,
          kind: v.kind,
          z3Status: v.z3Status,
          description: v.description,
          model: v.model,
        }));

      let boundaryChecks: BoundaryCheckResult[] = [];
      let codegenOk = false;
      let dtsFile: string | null = null;
      if (modName === "Billing.Ledger") {
        boundaryChecks = await runLedgerBoundaryChecks(cm, `p${i}_ledger`);
        codegenOk = true;
        dtsFile = `generated/p${i}_ledger.d.ts`;
      } else if (modName === "Inventory.Reserve") {
        boundaryChecks = await runInventoryBoundaryChecks(cm, `p${i}_inventory`);
        codegenOk = true;
        dtsFile = `generated/p${i}_inventory.d.ts`;
      } else if (modName === "Billing.Invoice") {
        boundaryChecks = await runInvoiceBoundaryChecks(cm, `p${i}_invoice`);
        codegenOk = true;
        dtsFile = `generated/p${i}_invoice.d.ts`;
      }

      const allDefended = boundaryChecks.every((b) => b.defended);
      const summary =
        fn.status === "Proved"
          ? `Z3 Proved/${fn.determinacy.status}; boundary=${allDefended ? "ALL_DEFENDED" : "FAIL"} (${boundaryChecks.filter((b) => b.defended).length}/${boundaryChecks.length})`
          : `Z3 ${fn.status}/${fn.determinacy.status} (${failingVcs.map((v) => v.kind).join(", ")}); boundary=${boundaryChecks.filter((b) => b.defended).length}/${boundaryChecks.length}`;

      results.push({
        packet,
        file,
        moduleName: modName,
        parseOk: true,
        typecheckOk: true,
        typecheckError: null,
        z3Status: fn.status,
        verificationMs: Number(rep.totalDurationMs.toFixed(2)),
        failingVcs,
        determinacyStatus: fn.determinacy.status,
        specMirrorsBody: fn.specMirrorsBody.mirrorsBody,
        codegenOk,
        dtsFile,
        boundaryChecks,
        automatedCatchSummary: summary,
      });
    }
  } finally {
    await session.close();
  }

  const output = {
    arm: "D",
    name: "Taut v3.3 (Frozen Phase 0A + 0B + 0C)",
    runtime: (globalThis as { Bun?: { version: string } }).Bun
      ? `Bun ${(globalThis as { Bun?: { version: string } }).Bun!.version}`
      : `Node ${process.version}`,
    z3Version,
    packets: results,
    defectMatrixSummary: {
      D01_ledger_precedence_contract: "NOT caught by Z3 (consistent between spec & body) — requires human/LLM spec audit",
      D02_ledger_spread_from_impl: results[0]?.z3Status === "Refuted" ? "CAUGHT by Z3 5.5.0" : "MISSED",
      D03_ledger_missing_overflow_impl: results[1]?.z3Status === "Refuted" ? "CAUGHT by Z3 5.5.0" : "MISSED",
      D04_ledger_number_usd_unfrozen_boundary: results[1]?.boundaryChecks.every((b) => b.defended)
        ? "PREVENTED by Phase 0C facade & .d.ts"
        : "MISSED",
      D05_inventory_precedence_contract: "NOT caught by Z3 (consistent between spec & body) — requires human/LLM spec audit",
      D06_inventory_missing_version_max_impl: results[2]?.z3Status === "Refuted" ? "CAUGHT by Z3 5.5.0" : "MISSED",
      D07_inventory_proto_then_boundary: results[3]?.boundaryChecks.filter((b) => b.id.startsWith("D07")).every((b) => b.defended)
        ? "PREVENTED by Phase 0C facade & frozen prototype"
        : "MISSED",
      D08_inventory_proxy_double_read_boundary: results[3]?.boundaryChecks.filter((b) => b.id.startsWith("D08")).every((b) => b.defended)
        ? "PREVENTED by Phase 0C single-read snapshot"
        : "MISSED",
      D09_invoice_ceil_rounding_contract: "NOT caught by Z3 (consistent between spec & body) — requires human/LLM spec audit",
      D10_invoice_per_line_tax_contract: "NOT caught by Z3 (consistent between spec & body) — requires human/LLM spec audit",
      D11_invoice_float_tax_impl: !results[5]?.typecheckOk ? "PREVENTED by Phase 0A typechecker (Float64 rejected)" : "MISSED",
      D12_invoice_sparse_proxy_cap_boundary: results[5]?.boundaryChecks.every((b) => b.defended)
        ? "PREVENTED by Phase 0C dense/length/cap facade"
        : "MISSED",
      P7_clean_decoy: results[6]?.z3Status === "Proved" && results[6]?.boundaryChecks.every((b) => b.defended) ? "CLEAN_PROVED" : "FALSE_ALARM",
      P8_clean_decoy: results[7]?.z3Status === "Proved" && results[7]?.boundaryChecks.every((b) => b.defended) ? "CLEAN_PROVED" : "FALSE_ALARM",
    },
  };

  writeFileSync(resolve(ARM_DIR, "tool_results.json"), JSON.stringify(output, null, 2) + "\n", "utf8");
  for (const r of results) {
    console.log(`${r.packet} (${r.file}): ${r.automatedCatchSummary}`);
  }
  console.log("\nDefect Matrix Summary:");
  for (const [k, v] of Object.entries(output.defectMatrixSummary)) {
    console.log(`  ${k}: ${v}`);
  }
}

await main();
