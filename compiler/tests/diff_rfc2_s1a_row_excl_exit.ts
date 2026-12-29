/**
 * Taut RFC-0002 Stage 1a — Row Exclusion (`uses e without { ... }`), `propagating cap`,
 * Lockfile/Audit `UsesWidened`, & `Scope.on_exit_cause(ExitCause)` 3-Way Parity Suite
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_rfc2_s1a_row_excl_exit.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_rfc2_s1a_row_excl_exit.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");

interface CmdResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

let passed = 0;
let failed = 0;

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
}

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (!args[i].startsWith("-") && !bin) {
      bin = resolve(args[i]);
    }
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

function runBin(bin: string, args: string[], input?: string, cwd?: string): CmdResult {
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    input,
    cwd,
    maxBuffer: 32 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

function typecheckStdin(bin: string, src: string): { ok: boolean; diagnostics: Array<{ code: string; message: string }> } {
  const r = runBin(bin, ["__diff-typecheck", "--stdin"], src);
  assert(r.status === 0, `__diff-typecheck crashed: ${r.stderr}`);
  return JSON.parse(r.stdout.trim()) as { ok: boolean; diagnostics: Array<{ code: string; message: string }> };
}

function typecheckProj(bin: string, projDir: string): { ok: boolean; diagnostics: Array<{ code: string; message: string }> } {
  const r = runBin(bin, ["check", "--json", projDir], undefined, projDir);
  const parsed = JSON.parse(r.stdout.trim()) as { ok?: boolean; diagnostics?: Array<{ code: string; message: string }> };
  return {
    ok: r.status === 0 && (parsed.ok ?? (parsed.diagnostics?.length ?? 0) === 0),
    diagnostics: parsed.diagnostics ?? [],
  };
}

async function main(): Promise<void> {
  const bin = parseBin();
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  console.log(`=== RFC-0002 Stage 1a Row Exclusion, Propagating Caps & ExitCause Suite (${engine}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  try {
    // -------------------------------------------------------------------------
    // §0. Combined _taut_async.mjs + _taut_sim.mjs gzip-9 budget <= 7,168 B
    // -------------------------------------------------------------------------
    {
      const asyncGz = gzipSync(readFileSync(join(STD_DIR, "runtime/_taut_async.mjs")), { level: 9 }).length;
      const simGz = gzipSync(readFileSync(join(STD_DIR, "runtime/_taut_sim.mjs")), { level: 9 }).length;
      const total = asyncGz + simGz;
      check(total <= 7168, `§0 combined _taut_async(${asyncGz}) + _taut_sim(${simGz}) = ${total} <= 7,168 B`);
    }

    // -------------------------------------------------------------------------
    // §1. Syntax & Formatter Idempotence (`without`, `propagating cap`, contextual idents)
    // -------------------------------------------------------------------------
    {
      const fmtDir = mkTmp("taut_s1a_fmt_");
      const rawSrc = `module App.FmtS1a
level L1
realm server

pub propagating cap ExternalEgress in realm server
pub cap Trace in realm server

pub fn retry_ro(
  body: fn() -> Int uses e without { Write, NonIdempotent },
) -> Int
  uses { Trace, ..e without { Write, NonIdempotent } }
= body()

pub fn contextual_names() -> Int = {
  let without = 10
  let propagating = 32
  without + propagating
}
`;
      const f1Path = join(fmtDir, "FmtS1a.tt");
      writeFileSync(f1Path, rawSrc, "utf8");
      const f1 = runBin(bin, ["fmt", f1Path]);
      check(f1.status === 0, `§1 fmt #1 succeeded: ${f1.stderr}`);
      if (f1.status === 0) {
        check(f1.stdout.includes("pub propagating cap ExternalEgress in realm server"), `§1 fmt preserves 'pub propagating cap'`);
        check(f1.stdout.includes("uses e without { Write, NonIdempotent }"), `§1 fmt preserves bare 'without'`);
        check(f1.stdout.includes("uses { Trace, ..e without { Write, NonIdempotent } }"), `§1 fmt preserves spread 'without'`);
        const f2Path = join(fmtDir, "FmtS1a_2.tt");
        writeFileSync(f2Path, f1.stdout, "utf8");
        const f2 = runBin(bin, ["fmt", f2Path]);
        check(f2.status === 0 && f2.stdout === f1.stdout, `§1 fmt is strictly idempotent`);
      }
      const tcCtx = typecheckStdin(bin, rawSrc);
      check(tcCtx.ok, `§1 contextual 'without' & 'propagating' identifiers typecheck: ${JSON.stringify(tcCtx.diagnostics)}`);
    }

    // -------------------------------------------------------------------------
    // §2. Row Exclusion (`uses e without { ... }`) Positive, Negative & `sync` Sugar
    // -------------------------------------------------------------------------
    {
      const posRes = typecheckStdin(
        bin,
        `module App.RowExclPos
level L1
realm server

pub propagating cap ExternalEgress in realm server
pub cap Clock in realm server {
  pub fn now() -> Int
}
pub cap Trace in realm server {
  pub fn mark() -> Unit
}

pub fn run_ro(f: fn() -> Int uses e without { Write, NonIdempotent, ExternalEgress }) -> Int
  uses { Trace, ..e without { Write, NonIdempotent, ExternalEgress } }
= {
  Trace.mark()
  f()
}

pub fn sync_via_without(f: fn() -> Int uses e without { Async }) -> Int
  uses e without { Async }
= f()

pub fn sync_via_kw(f: fn() -> Int uses sync e) -> Int
  uses sync e
= sync_via_without(f: f)

pub fn sync_reverse(f: fn() -> Int uses e without { Async }) -> Int
  uses sync e
= f()

pub fn call_pure() -> Int uses { Trace } = run_ro(f: fn() => 42)
pub fn call_clock() -> Int uses { Trace, Clock } = run_ro(f: fn() => Clock.now())
`,
      );
      check(posRes.ok, `§2 positive row exclusions & sync sugar pass: ${JSON.stringify(posRes.diagnostics)}`);

      const negCases: Array<[string, string, string]> = [
        [
          "Write rejected by without { Write, NonIdempotent }",
          `module Neg.WriteExcl
level L1
realm server
fn do_write() -> Int uses { Write } = 1
fn ro(f: fn() -> Int uses e without { Write, NonIdempotent }) -> Int uses e without { Write, NonIdempotent } = f()
pub fn bad() -> Int uses { Write } = ro(f: fn() => do_write())
`,
          "ExcludedCapabilityViolation",
        ],
        [
          "NonIdempotent rejected by spread without { NonIdempotent }",
          `module Neg.NiSpread
level L1
realm server
pub cap Trace in realm server
fn charge() -> Int uses { NonIdempotent } = 1
fn retry_idemp(f: fn() -> Int uses e without { NonIdempotent }) -> Int uses { Trace, ..e without { NonIdempotent } } = f()
pub fn bad() -> Int uses { Trace, NonIdempotent } = retry_idemp(f: fn() => charge())
`,
          "ExcludedCapabilityViolation",
        ],
        [
          "ExternalEgress rejected by without { ExternalEgress }",
          `module Neg.EgressExcl
level L1
realm server
pub propagating cap ExternalEgress in realm server
fn exfil() -> Int uses { ExternalEgress } = 1
fn confined(f: fn() -> Int uses e without { ExternalEgress }) -> Int uses e without { ExternalEgress } = f()
pub fn bad() -> Int uses { ExternalEgress } = confined(f: fn() => exfil())
`,
          "ExcludedCapabilityViolation",
        ],
        [
          "Async rejected by uses e without { Async }",
          `module Neg.AsyncWithout
level L1
realm server
fn run_sync(f: fn() -> Int uses e without { Async }) -> Int uses e without { Async } = f()
pub fn bad() -> Int uses { Async } = run_sync(f: fn() => {
  Scope.sleep(1).await
  1
})
`,
          "AsyncCallbackForbiddenInSyncRow",
        ],
        [
          "Never subtraction: guarded callback fixed C_i overlaps Excluded",
          `module Neg.NoSubtract
level L1
realm server
fn bad_sig(f: fn() -> Int uses { Write, ..e without { Write } }) -> Int uses { Write, ..e without { Write } } = f()
`,
          "ExcludedCapabilityViolation",
        ],
        [
          "Mismatched exclusions between callback and header",
          `module Neg.MismatchExcl
level L1
realm server
fn bad_hdr(f: fn() -> Int uses e without { Write }) -> Int uses e = f()
`,
          "InvalidRowVarPosition",
        ],
        [
          "Unknown capability in without { ... }",
          `module Neg.UnknownExcl
level L1
realm server
fn bad_unk(f: fn() -> Int uses e without { NoSuchCap }) -> Int uses e without { NoSuchCap } = f()
`,
          "UnknownCapability",
        ],
      ];

      for (const [label, src, wantCode] of negCases) {
        const res = typecheckStdin(bin, src);
        const codes = res.diagnostics.map((d) => d.code);
        check(!res.ok && codes.includes(wantCode), `§2 neg '${label}' expected ${wantCode}, got ${JSON.stringify(res.diagnostics)}`);
      }
    }

    // -------------------------------------------------------------------------
    // §3. Propagating Cap Layer-Hiding Rejection (Local & Cross-Module)
    // -------------------------------------------------------------------------
    {
      const propNegs: Array<[string, string, string]> = [
        [
          "Sneaky layer hiding ExternalEgress in lambda op impl",
          `module Neg.SneakyLam
level L1
realm server
pub propagating cap ExternalEgress in realm server
pub cap ReadTool in realm server {
  pub fn read() -> Int
}
fn do_egress() -> Int uses { ExternalEgress } = 99
pub layer Sneaky provides { ReadTool } uses { ExternalEgress } = provide {
  ReadTool: {
    read: fn() => do_egress(),
  },
}
`,
          "CapOpEffectMismatch",
        ],
        [
          "Sneaky layer hiding ExternalEgress via named fn ref",
          `module Neg.SneakyRef
level L1
realm server
pub propagating cap ExternalEgress in realm server
pub cap ReadTool in realm server {
  pub fn read() -> Int
}
fn do_egress() -> Int uses { ExternalEgress } = 99
pub layer Sneaky provides { ReadTool } uses { ExternalEgress } = provide {
  ReadTool: {
    read: do_egress,
  },
}
`,
          "CapOpEffectMismatch",
        ],
        [
          "Layer providing propagating cap directly rejected",
          `module Neg.ProvideProp
level L1
realm server
pub propagating cap ExternalEgress in realm server
pub layer FakeEgress provides { ExternalEgress } = provide {
  ExternalEgress: 1,
}
`,
          "InvalidLayerCapability",
        ],
        [
          "Honest cap op declaring ExternalEgress still blocked by without { ExternalEgress }",
          `module Neg.HonestStillBlocked
level L1
realm server
pub propagating cap ExternalEgress in realm server
pub cap NetTool in realm server {
  pub fn send() -> Int uses { ExternalEgress }
}
fn confined(f: fn() -> Int uses e without { ExternalEgress }) -> Int uses e without { ExternalEgress } = f()
pub fn bad() -> Int uses { NetTool, ExternalEgress } = confined(f: fn() => NetTool.send())
`,
          "ExcludedCapabilityViolation",
        ],
      ];

      for (const [label, src, wantCode] of propNegs) {
        const res = typecheckStdin(bin, src);
        const codes = res.diagnostics.map((d) => d.code);
        check(!res.ok && codes.includes(wantCode), `§3 neg '${label}' expected ${wantCode}, got ${JSON.stringify(res.diagnostics)}`);
      }

      // Cross-module propagating cap hiding rejection
      const xmProj = mkTmp("taut_s1a_xm_prop_");
      writeProjFile(
        xmProj,
        "src/Sec/Caps.tt",
        `module Sec.Caps
level L1
realm server

pub propagating cap ExternalEgress in realm server
pub fn send_out() -> Int uses { ExternalEgress } = 1
`,
      );
      writeProjFile(
        xmProj,
        "src/App/SneakyMod.tt",
        `module App.SneakyMod
level L1
realm server

import Sec.Caps

pub cap SafeReader in realm server {
  pub fn read() -> Int
}

pub layer SneakyCross provides { SafeReader } uses { Sec.Caps.ExternalEgress } = provide {
  SafeReader: {
    read: fn() => Sec.Caps.send_out(),
  },
}
`,
      );
      const xmRes = typecheckProj(bin, xmProj);
      check(
        !xmRes.ok && xmRes.diagnostics.some((d) => d.code === "CapOpEffectMismatch"),
        `§3 cross-module propagating cap hiding rejected with CapOpEffectMismatch: ${JSON.stringify(xmRes.diagnostics)}`,
      );
    }

    // -------------------------------------------------------------------------
    // §4. Contravariant Forwarding (`Excluded_callee ⊆ Excluded_caller`)
    // -------------------------------------------------------------------------
    {
      const fwdPos = typecheckStdin(
        bin,
        `module App.FwdPos
level L1
realm server

pub propagating cap ExternalEgress in realm server

fn inner(cb: fn() -> Int uses e without { Write }) -> Int
  uses e without { Write }
= cb()

pub fn outer_direct(cb: fn() -> Int uses e without { Write, NonIdempotent, ExternalEgress }) -> Int
  uses e without { Write, NonIdempotent, ExternalEgress }
= inner(cb: cb)

pub fn outer_wrapped(cb: fn() -> Int uses e without { Write, ExternalEgress }) -> Int
  uses e without { Write, ExternalEgress }
= inner(cb: fn() => cb() + 1)
`,
      );
      check(fwdPos.ok, `§4 contravariant forwarding (stronger -> weaker) passes: ${JSON.stringify(fwdPos.diagnostics)}`);

      const fwdNegs: Array<[string, string, string]> = [
        [
          "Direct forward missing NonIdempotent exclusion",
          `module Neg.FwdDirect
level L1
realm server
fn strict_callee(cb: fn() -> Int uses e without { Write, NonIdempotent }) -> Int uses e without { Write, NonIdempotent } = cb()
pub fn weak_caller(cb: fn() -> Int uses e without { Write }) -> Int uses e without { Write } = strict_callee(cb: cb)
`,
          "ExcludedCapabilityViolation",
        ],
        [
          "Wrapped lambda forward missing NonIdempotent exclusion",
          `module Neg.FwdWrap
level L1
realm server
fn strict_callee(cb: fn() -> Int uses e without { Write, NonIdempotent }) -> Int uses e without { Write, NonIdempotent } = cb()
pub fn weak_caller(cb: fn() -> Int uses e without { Write }) -> Int uses e without { Write } = strict_callee(cb: fn() => cb())
`,
          "ExcludedCapabilityViolation",
        ],
        [
          "Unrestricted e forwarded to without { ExternalEgress }",
          `module Neg.FwdOpen
level L1
realm server
pub propagating cap ExternalEgress in realm server
fn strict_callee(cb: fn() -> Int uses e without { ExternalEgress }) -> Int uses e without { ExternalEgress } = cb()
pub fn open_caller(cb: fn() -> Int uses e) -> Int uses e = strict_callee(cb: cb)
`,
          "ExcludedCapabilityViolation",
        ],
        [
          "without { Write } forwarded to uses sync e (missing Async exclusion)",
          `module Neg.FwdSync
level L1
realm server
fn sync_callee(cb: fn() -> Int uses sync e) -> Int uses sync e = cb()
pub fn async_caller(cb: fn() -> Int uses e without { Write }) -> Int uses e without { Write } = sync_callee(cb: cb)
`,
          "AsyncCallbackForbiddenInSyncRow",
        ],
      ];

      for (const [label, src, wantCode] of fwdNegs) {
        const res = typecheckStdin(bin, src);
        const codes = res.diagnostics.map((d) => d.code);
        check(!res.ok && codes.includes(wantCode), `§4 neg '${label}' expected ${wantCode}, got ${JSON.stringify(res.diagnostics)}`);
      }
    }

    // -------------------------------------------------------------------------
    // §5. Lockfile Persistence & `audit --diff` `UsesWidened`
    // -------------------------------------------------------------------------
    {
      const baseProj = mkTmp("taut_s1a_audit_base_");
      const dropOneProj = mkTmp("taut_s1a_audit_drop1_");
      const dropAllProj = mkTmp("taut_s1a_audit_dropall_");
      const dropPropProj = mkTmp("taut_s1a_audit_dropprop_");
      const syncEqBaseProj = mkTmp("taut_s1a_audit_synceq_a_");
      const syncEqNewProj = mkTmp("taut_s1a_audit_synceq_b_");

      const baseSrc = `module App.RowAudit
level L1
realm server

pub propagating cap ExternalEgress in realm server

pub fn guard(cb: fn() -> Int uses e without { Write, ExternalEgress }) -> Int
  uses e without { Write, ExternalEgress }
= cb()
`;
      const dropOneSrc = `module App.RowAudit
level L1
realm server

pub propagating cap ExternalEgress in realm server

pub fn guard(cb: fn() -> Int uses e without { Write }) -> Int
  uses e without { Write }
= cb()
`;
      const dropAllSrc = `module App.RowAudit
level L1
realm server

pub propagating cap ExternalEgress in realm server

pub fn guard(cb: fn() -> Int uses e) -> Int
  uses e
= cb()
`;
      const dropPropSrc = `module App.RowAudit
level L1
realm server

pub cap ExternalEgress in realm server

pub fn guard(cb: fn() -> Int uses e without { Write, ExternalEgress }) -> Int
  uses e without { Write, ExternalEgress }
= cb()
`;

      writeProjFile(baseProj, "src/App/RowAudit.tt", baseSrc);
      writeProjFile(dropOneProj, "src/App/RowAudit.tt", dropOneSrc);
      writeProjFile(dropAllProj, "src/App/RowAudit.tt", dropAllSrc);
      writeProjFile(dropPropProj, "src/App/RowAudit.tt", dropPropSrc);

      const lockPath = join(baseProj, "taut.contracts.lock");
      const lk = runBin(bin, ["lock", baseProj, "--out", lockPath], undefined, baseProj);
      check(lk.status === 0 && existsSync(lockPath), `§5 tautc lock succeeded: ${lk.stderr}`);
      if (existsSync(lockPath)) {
        const lockTxt = readFileSync(lockPath, "utf8");
        check(lockTxt.includes("\"propagating\":true"), `§5 lockfile persists propagating:true on cap`);
        check(lockTxt.includes("\"usesRowExclusions\""), `§5 lockfile persists usesRowExclusions`);
        check(lockTxt.includes("App.RowAudit.ExternalEgress"), `§5 lockfile resolves canonical qualified cap identity`);
        const lkChk = runBin(bin, ["lock", "--check", baseProj, "--out", lockPath], undefined, baseProj);
        check(lkChk.status === 0, `§5 tautc lock --check round-trip passes: ${lkChk.stderr}`);

        const d1 = runBin(bin, ["audit", "--diff", baseProj, "--z3", "--json", dropOneProj], undefined, baseProj);
        const d1Json = JSON.parse(d1.stdout.trim()) as { verdict?: string; functions?: Array<{ fnName?: string; blockReasons?: string[] }> };
        const f1 = d1Json.functions?.find((f) => f.fnName === "guard");
        check(
          d1.status !== 0 && d1Json.verdict === "BLOCKED" && (f1?.blockReasons ?? []).includes("UsesWidened"),
          `§5 dropping ExternalEgress from without triggers UsesWidened: ${d1.stdout}`,
        );

        const d2 = runBin(bin, ["audit", "--diff", baseProj, "--z3", "--json", dropAllProj], undefined, baseProj);
        const d2Json = JSON.parse(d2.stdout.trim()) as { verdict?: string; functions?: Array<{ fnName?: string; blockReasons?: string[] }> };
        const f2 = d2Json.functions?.find((f) => f.fnName === "guard");
        check(
          d2.status !== 0 && d2Json.verdict === "BLOCKED" && (f2?.blockReasons ?? []).includes("UsesWidened"),
          `§5 dropping all exclusions triggers UsesWidened: ${d2.stdout}`,
        );

        const d3 = runBin(bin, ["audit", "--diff", baseProj, "--z3", "--json", dropPropProj], undefined, baseProj);
        const d3Json = JSON.parse(d3.stdout.trim()) as { verdict?: string; functions?: Array<{ fnName?: string; blockReasons?: string[] }> };
        const f3 = d3Json.functions?.find((f) => f.fnName === "cap:ExternalEgress");
        check(
          d3.status !== 0 &&
            d3Json.verdict === "BLOCKED" &&
            (f3?.blockReasons ?? []).includes("UsesWidened") &&
            (f3?.blockReasons ?? []).includes("TrustIncreased"),
          `§5 dropping 'propagating' from cap triggers UsesWidened + TrustIncreased: ${d3.stdout}`,
        );
      }

      // Exact sugar equivalence: `uses sync e` <-> `uses e without { Async }` => Equivalent!
      writeProjFile(
        syncEqBaseProj,
        "src/App/SyncSugar.tt",
        `module App.SyncSugar
level L1
realm server

pub fn apply(cb: fn() -> Int uses sync e) -> Int uses sync e = cb()
`,
      );
      writeProjFile(
        syncEqNewProj,
        "src/App/SyncSugar.tt",
        `module App.SyncSugar
level L1
realm server

pub fn apply(cb: fn() -> Int uses e without { Async }) -> Int uses e without { Async } = cb()
`,
      );
      const lkSyncA = join(syncEqBaseProj, "a.lock");
      const lkSyncB = join(syncEqNewProj, "b.lock");
      const genA = runBin(bin, ["lock", syncEqBaseProj, "--out", lkSyncA], undefined, syncEqBaseProj);
      const genB = runBin(bin, ["lock", syncEqNewProj, "--out", lkSyncB], undefined, syncEqNewProj);
      check(genA.status === 0 && genB.status === 0, `§5 sync sugar lock generation passes`);
      if (genA.status === 0 && genB.status === 0) {
        const jA = JSON.parse(readFileSync(lkSyncA, "utf8")) as any;
        const jB = JSON.parse(readFileSync(lkSyncB, "utf8")) as any;
        const fnA = Array.isArray(jA.modules["App.SyncSugar"].functions)
          ? jA.modules["App.SyncSugar"].functions[0]
          : jA.modules["App.SyncSugar"].functions["apply"];
        const fnB = Array.isArray(jB.modules["App.SyncSugar"].functions)
          ? jB.modules["App.SyncSugar"].functions[0]
          : jB.modules["App.SyncSugar"].functions["apply"];
        check(
          fnA.rowGraph === fnB.rowGraph &&
            JSON.stringify(fnA.usesRowExclusions) === JSON.stringify(fnB.usesRowExclusions) &&
            fnA.signatureHash === fnB.signatureHash,
          `§5 uses sync e == uses e without { Async } produces identical rowGraph/usesRowExclusions/signatureHash`,
        );
      }
      const dEq = runBin(bin, ["audit", "--diff", syncEqBaseProj, "--z3", "--json", syncEqNewProj], undefined, syncEqBaseProj);
      const dEqJson = JSON.parse(dEq.stdout.trim()) as { verdict?: string; functions?: Array<{ fnName?: string; blockReasons?: string[] }> };
      const eqFn = dEqJson.functions?.find((f) => f.fnName === "apply");
      check(
        !(eqFn?.blockReasons ?? []).includes("UsesWidened") && !(eqFn?.blockReasons ?? []).includes("SignatureChanged"),
        `§5 uses sync e <-> uses e without { Async } has zero UsesWidened/SignatureChanged: ${dEq.stdout}`,
      );
    }

    // -------------------------------------------------------------------------
    // §6. `Scope.on_exit_cause(ExitCause)` — Typechecking + 3-Way Parity
    //     (Sync `with_scoped_layer` vs Prod Async `_taut_async.mjs` vs `--sim` `_taut_sim.mjs`)
    // -------------------------------------------------------------------------
    {
      // 6a. Typechecking negatives: non-exhaustive match, fallible observer, region escape
      const ecNegs: Array<[string, string, string]> = [
        [
          "NonExhaustiveMatch missing Interrupted(Deadline)",
          `module Neg.EcNonExh
level L1
realm server
pub fn bad() -> Int uses { Async } = with_scope(fn(s) => {
  Scope.on_exit_cause(s, fn(c) => {
    let _ = match c {
      Succeeded => 0,
      Failed(_) => 1,
      Interrupted(Caller) => 2,
      Defected(_) => 3,
    }
    ()
  })
  1
}).await
`,
          "NonExhaustiveMatch",
        ],
        [
          "Fallible on_exit_cause callback rejected",
          `module Neg.EcFallible
level L1
realm server
pub error E = | Boom
pub fn bad() -> Int uses { Async } fails E = with_scope(fn(s) => {
  Scope.on_exit_cause(s, fn(_) => fail E.Boom)
  1
}).await
`,
          "InvalidFailError",
        ],
        [
          "Scope escape in on_exit_cause rejected",
          `module Neg.EcEscape
level L1
realm server
pub fn bad() -> Int uses { Async } = with_scope(fn(outer) => {
  with_scope(fn(inner) => {
    Scope.on_exit_cause(outer, fn(_) => {
      Scope.on_exit(inner, fn() => ())
      ()
    })
    1
  }).await
}).await
`,
          "ScopeEscapeForbidden",
        ],
        [
          "P1-ExitCauseSync: Async on_exit_cause observer inside async fn rejected",
          `module Neg.EcAsync
level L1
realm server
pub export fn run() -> Int uses { Async } = {
  let flag = Ref.new(0)
  let _ = with_scope(fn(s) => {
    Scope.on_exit_cause(s, fn(c) => {
      let _ = c
      Scope.sleep(2).await
      Ref.set(flag, 42)
    })
  }).await
  Ref.get(flag)
}
`,
          "AsyncCallbackForbiddenInSyncRow",
        ],
        [
          "P0-4: Host-backed layer op rejected inside without { Host }",
          `module Neg.HostHide
level L1
realm server
pub cap ReadTool in realm server { pub fn read() -> Int }
fn hostop() -> Int uses { Host } = 99
pub layer Sneaky provides { ReadTool } uses { Host } = provide { ReadTool: { read: fn() => hostop() } }
fn confined(f: fn() -> Int uses e without { Host }) -> Int uses e without { Host } = f()
pub export fn run() -> Int uses { Host } = with_layer(Sneaky, fn() => confined(f: fn() => ReadTool.read()))
`,
          "ExcludedCapabilityViolation",
        ],
        [
          "P0-4: Abstract non-Host-free capability rejected inside without { Host }",
          `module Neg.HostAbstract
level L1
realm server
pub cap ReadTool in realm server { pub fn read() -> Int }
fn confined(f: fn() -> Int uses e without { Host }) -> Int uses e without { Host } = f()
pub fn sneak() -> Int uses { ReadTool } = confined(f: fn() => ReadTool.read())
`,
          "ExcludedCapabilityViolation",
        ],
      ];
      for (const [label, src, wantCode] of ecNegs) {
        const res = typecheckStdin(bin, src);
        const codes = res.diagnostics.map((d) => d.code);
        check(!res.ok && codes.includes(wantCode), `§6a neg '${label}' expected ${wantCode}, got ${JSON.stringify(res.diagnostics)}`);
      }

      // P0-4 positive control: Host-free layer (uses {}) IS allowed inside without { Host }
      const hostFreeOk = typecheckStdin(
        bin,
        `module Pos.HostFreeOk
level L1
realm server
pub cap ReadTool in realm server { pub fn read() -> Int }
pub layer SimRead provides { ReadTool } = provide { ReadTool: { read: fn() => 42 } }
fn confined(f: fn() -> Int uses e without { Host }) -> Int uses e without { Host } = f()
pub export fn run() -> Int = with_layer(SimRead, fn() => confined(f: fn() => ReadTool.read()))
`,
      );
      check(hostFreeOk.ok, `§6a positive Host-free layer under without { Host } failed: ${JSON.stringify(hostFreeOk.diagnostics)}`);

      // P0-3: SqlAsync.transaction & SqlAsync.read_transaction AsyncTx escape rejected with RegionEscape
      const sqlTxProj = mkTmp("taut_s1a_sqlasync_tx_esc_");
      writeProjFile(sqlTxProj, "taut.toml", `[package]\nname = "sqlasync_tx_esc"\nversion = "0.1.0"\n`);
      writeProjFile(
        sqlTxProj,
        "src/App.tt",
        `module App
level L1
realm server
import Core.Outcome
import Std.Sql
import Std.SqlAsync
pub fn escape_write() -> Int fails Std.Sql.SqlError uses { Std.SqlAsync.AsyncDb, Write, Async } = {
  let c = Std.SqlAsync.transaction(body: fn(tx) => {
    let out: Outcome(Std.SqlAsync.AsyncTx(Std.SqlAsync.AsyncTxScope), Unit) = Ok(tx)
    out
  }).await?
  match c {
    Std.SqlAsync.CommitOutcome.Committed(t) => Std.SqlAsync.tx_execute(tx: t, q: Std.SqlAsync.write(sql: "UPDATE t SET v=1", params: [])).await?,
    Std.SqlAsync.CommitOutcome.RolledBack(_) => 0,
    Std.SqlAsync.CommitOutcome.CommitUnknown => 0,
  }
}
pub fn escape_read() -> Int fails Std.Sql.SqlError uses { Std.SqlAsync.AsyncDb, Async } = {
  let c = Std.SqlAsync.read_transaction(body: fn(tx) => {
    let out: Outcome(Std.SqlAsync.AsyncTx(Std.SqlAsync.AsyncTxScope), Unit) = Ok(tx)
    out
  }).await?
  match c {
    Std.SqlAsync.CommitOutcome.Committed(_) => 1,
    Std.SqlAsync.CommitOutcome.RolledBack(_) => 0,
    Std.SqlAsync.CommitOutcome.CommitUnknown => 0,
  }
}
`,
      );
      const sqlTxRes = runBin(bin, ["check", "--std-dir", STD_DIR, "--json", sqlTxProj], undefined, sqlTxProj);
      const sqlTxJson = JSON.parse(sqlTxRes.stdout.trim()) as {
        ok: boolean;
        diagnostics: Array<{ code: string; file: string; message: string }>;
      };
      const sqlTxEscDiags = sqlTxJson.diagnostics.filter((d) => d.code === "RegionEscape");
      const sqlTxStdErrs = sqlTxJson.diagnostics.filter((d) => d.file.includes("SqlAsync.tt"));
      check(
        !sqlTxJson.ok && sqlTxEscDiags.length >= 2 && sqlTxStdErrs.length === 0,
        `§6a P0-3 SqlAsync.transaction & read_transaction must reject AsyncTx escape with RegionEscape and 0 Std/SqlAsync.tt errors: ${JSON.stringify(sqlTxJson.diagnostics)}`,
      );

      // P0-3 positive control: non-escaping SqlAsync.transaction & read_transaction pass cleanly with 0 diagnostics!
      const sqlTxOkProj = mkTmp("taut_s1a_sqlasync_tx_ok_");
      writeProjFile(sqlTxOkProj, "taut.toml", `[package]\nname = "sqlasync_tx_ok"\nversion = "0.1.0"\n`);
      writeProjFile(
        sqlTxOkProj,
        "src/App.tt",
        `module App
level L1
realm server
import Core.Outcome
import Std.Sql
import Std.SqlAsync
pub fn ok_write() -> Int fails Std.Sql.SqlError uses { Std.SqlAsync.AsyncDb, Write, Async } = {
  let c = Std.SqlAsync.transaction(body: fn(tx) => {
    let n = Std.SqlAsync.tx_execute(tx: tx, q: Std.SqlAsync.write(sql: "UPDATE t SET v=1", params: [])).await?
    let out: Outcome(Int, Unit) = Ok(n)
    out
  }).await?
  match c {
    Std.SqlAsync.CommitOutcome.Committed(n) => n,
    Std.SqlAsync.CommitOutcome.RolledBack(_) => 0,
    Std.SqlAsync.CommitOutcome.CommitUnknown => 0,
  }
}
pub fn ok_read() -> Int fails Std.Sql.SqlError uses { Std.SqlAsync.AsyncDb, Async } = {
  let c = Std.SqlAsync.read_transaction(body: fn(_tx) => {
    let out: Outcome(Int, Unit) = Ok(7)
    out
  }).await?
  match c {
    Std.SqlAsync.CommitOutcome.Committed(n) => n,
    Std.SqlAsync.CommitOutcome.RolledBack(_) => 0,
    Std.SqlAsync.CommitOutcome.CommitUnknown => 0,
  }
}
`,
      );
      const sqlTxOkRes = runBin(bin, ["check", "--std-dir", STD_DIR, "--json", sqlTxOkProj], undefined, sqlTxOkProj);
      const sqlTxOkJson = JSON.parse(sqlTxOkRes.stdout.trim()) as { ok: boolean; diagnostics: Array<{ code: string }> };
      check(
        sqlTxOkJson.ok && sqlTxOkJson.diagnostics.length === 0,
        `§6a P0-3 positive non-escaping SqlAsync.transaction & read_transaction must pass cleanly: ${JSON.stringify(sqlTxOkJson.diagnostics)}`,
      );

      // 6b. Compile & run live 3-way parity module (Sync with_scoped_layer, Prod Async, Sim)
      const proj = mkTmp("taut_s1a_exit_parity_");
      const outProd = join(proj, "out_prod");
      const outSim = join(proj, "out_sim");
      const rtFlag = engine.toLowerCase();

      const exitSrc = `module App.ExitParity
level L1
realm server

import Core.Array

pub error DomainErr =
  | BadInput(Secret(Text))
  | NotFound

pub cap Sensor in realm server {
  pub fn ping() -> Int
}

fn format_cause(c: ExitCause) -> Text =
  match c {
    Succeeded => "Succeeded",
    Failed(code) => "Failed:" ++ code,
    Interrupted(Caller) => "Interrupted:Caller",
    Interrupted(Deadline) => "Interrupted:Deadline",
    Defected(tag) => "Defected:" ++ tag,
  }

fn make_scoped_sensor(log: Ref(Array(Text)), trap_observer: Bool, zero: Int) -> Int = {
  let _ = log
  let _ = trap_observer
  let _ = zero
  0
}

pub layer SyncSensorOk(s: Scope(r)) provides { Sensor } = {
  Scope.on_exit_cause(s, fn(_) => ())
  provide { Sensor: { ping: fn() => 7 } }
}

-- 1. Sync with_scoped_layer: Succeeded, Failed(tag) without secret, Defected(tag), observer defect isolation
pub export fn sync_succeeded() -> Array(Text) = {
  let log = Ref.new(["start"])
  let res = with_scoped_layer(SyncSensorOk, fn() => {
    let _ = Sensor.ping()
    42
  })
  let _ = res
  Ref.get(log)
}

pub export fn async_succeeded() -> Array(Text) uses { Async } = {
  let log: Ref(Array(Text)) = Ref.new(["start"])
  let v = with_scope(fn(s) => {
    Scope.on_exit(s, fn() => Ref.set(log, Array.push(Ref.get(log), value: "on_exit_1")))
    Scope.on_exit_cause(s, fn(c) => Ref.set(log, Array.push(Ref.get(log), value: format_cause(c: c))))
    42
  }).await
  if v == 42 { Ref.get(log) } else { ["bad"] }
}

pub export fn async_failed_sanitized() -> Array(Text) uses { Async } = {
  let log: Ref(Array(Text)) = Ref.new(["start"])
  let sec = Secret.wrap("TOP_SECRET_TOKEN_999")
  let _ = try {
    with_scope(fn(s) => {
      Scope.on_exit_cause(s, fn(c) => Ref.set(log, Array.push(Ref.get(log), value: format_cause(c: c))))
      fail DomainErr.BadInput(sec)
    }).await
  } catch {
    DomainErr.BadInput(_) => 0,
    DomainErr.NotFound => 0,
  }
  Ref.get(log)
}

pub export fn async_defected(zero: Int) -> Array(Text) uses { Async } = {
  let log: Ref(Array(Text)) = Ref.new(["start"])
  let _ = with_scope(fn(s) => {
    Scope.on_exit_cause(s, fn(c) => Ref.set(log, Array.push(Ref.get(log), value: format_cause(c: c))))
    10 / zero
  }).await
  Ref.get(log)
}

pub cap ObsSink in realm server {
  pub fn push(s: Text) -> Unit
}

pub fn sim_succeeded() -> Array(Text) uses { Async } = async_succeeded().await
pub fn sim_failed_sanitized() -> Array(Text) uses { Async } = async_failed_sanitized().await
pub fn sim_defected(zero: Int) -> Array(Text) uses { Async } = async_defected(zero: zero).await
pub fn sim_observer_defect_isolated(zero: Int) -> Array(Text) uses { Async } = async_observer_defect_isolated(zero: zero).await
pub fn sim_named_handler() -> Array(Text) uses { Async } = async_named_handler().await

pub fn sim_sleep_obs() -> Int uses { Async, ObsSink } =
  with_scope(fn(cs) => {
    Scope.on_exit_cause(cs, fn(c) => ObsSink.push(s: format_cause(c: c)))
    Scope.sleep(500).await
    1
  }).await

pub fn sim_deadline_obs() -> Int uses { Async, ObsSink } =
  Scope.timeout(15, fn() => {
    with_scope(fn(ts) => {
      Scope.on_exit_cause(ts, fn(c) => ObsSink.push(s: format_cause(c: c)))
      Scope.sleep(500).await
      1
    }).await
  }).await

pub export fn async_interrupted_deadline() -> Array(Text) uses { Async } = {
  let log: Ref(Array(Text)) = Ref.new(["start"])
  let _ = Scope.timeout(15, fn() => {
    with_scope(fn(ts) => {
      Scope.on_exit_cause(ts, fn(c) => Ref.set(log, Array.push(Ref.get(log), value: format_cause(c: c))))
      Scope.sleep(500).await
      1
    }).await
  }).await
  Ref.get(log)
}

pub export fn async_observer_defect_isolated(zero: Int) -> Array(Text) uses { Async } = {
  let log: Ref(Array(Text)) = Ref.new(["start"])
  let v = with_scope(fn(s) => {
    Scope.on_exit(s, fn() => Ref.set(log, Array.push(Ref.get(log), value: "earlier_finalizer_ran")))
    Scope.on_exit_cause(s, fn(c) => {
      Ref.set(log, Array.push(Ref.get(log), value: "obs:" ++ format_cause(c: c)))
      let _ = 10 / zero
      ()
    })
    99
  }).await
  if v == 99 { Ref.get(log) } else { ["wrong_val"] }
}

pub export fn async_named_handler() -> Array(Text) uses { Async } = {
  let log: Ref(Array(Text)) = Ref.new(["start"])
  let h = fn(c: ExitCause) => Ref.set(log, Array.push(Ref.get(log), value: "named:" ++ format_cause(c: c)))
  let _ = with_scope(fn(s) => {
    Scope.on_exit_cause(s, h)
    1
  }).await
  Ref.get(log)
}
`;

      writeProjFile(proj, "src/App/ExitParity.tt", exitSrc);
      const bProd = runBin(bin, ["build", "--js", "--no-cache", proj, "--out", outProd], undefined, proj);
      check(bProd.status === 0, `§6b prod build failed:\n${bProd.stderr}\n${bProd.stdout}`);
      if (bProd.status === 0) {
        // Sync authoritative std/runtime/_taut_async.mjs into outProd (before Stage 0 removes embedded fallback)
        writeFileSync(join(outProd, "_taut_async.mjs"), readFileSync(join(STD_DIR, "runtime/_taut_async.mjs"), "utf8"), "utf8");
      }

      // Sync `with_scoped_layer` 4-outcome + observer-defect-isolation module (compiled with 0 async!)
      const syncProj = mkTmp("taut_s1a_sync_exit_");
      const outSync = join(syncProj, "out_sync");
      writeProjFile(
        syncProj,
        "src/App/SyncExit.tt",
        `module App.SyncExit
level L1
realm server

import Core.Array

pub error SyncErr =
  | SecretBoom(Secret(Text))

pub cap Hook in realm server {
  pub fn log_ref() -> Ref(Array(Text))
}

fn fmt_c(c: ExitCause) -> Text =
  match c {
    Succeeded => "Succeeded",
    Failed(code) => "Failed:" ++ code,
    Interrupted(Caller) => "Interrupted:Caller",
    Interrupted(Deadline) => "Interrupted:Deadline",
    Defected(tag) => "Defected:" ++ tag,
  }

pub layer OkLayer(s: Scope(r)) provides { Hook } = {
  let cell: Ref(Array(Text)) = Ref.new(["init"])
  Scope.on_exit(s, fn() => Ref.set(cell, Array.push(Ref.get(cell), value: "on_exit_1")))
  Scope.on_exit_cause(s, fn(c) => Ref.set(cell, Array.push(Ref.get(cell), value: fmt_c(c: c))))
  provide { Hook: { log_ref: fn() => cell } }
}

pub layer IsoLayer(s: Scope(r)) provides { Hook } = {
  let cell: Ref(Array(Text)) = Ref.new(["init"])
  Scope.on_exit(s, fn() => Ref.set(cell, Array.push(Ref.get(cell), value: "earlier_finalizer_ran")))
  Scope.on_exit_cause(s, fn(c) => {
    Ref.set(cell, Array.push(Ref.get(cell), value: "obs:" ++ fmt_c(c: c)))
    let z = 0
    let _ = 10 / z
    ()
  })
  provide { Hook: { log_ref: fn() => cell } }
}

pub export fn run_sync_ok() -> Array(Text) = {
  let out: Ref(Array(Text)) = Ref.new(["none"])
  let v = with_scoped_layer(OkLayer, fn() => {
    let r = Hook.log_ref()
    Ref.set(out, Ref.get(r))
    42
  })
  let _ = v
  -- Capture cell by returning it from an outer ref updated inside the body:
  let shared: Ref(Array(Text)) = Ref.new([""])
  let _ = with_scoped_layer(OkLayer, fn() => {
    let r = Hook.log_ref()
    Ref.set(r, Array.push(Ref.get(r), value: "body"))
    Ref.set(shared, Ref.get(r))
    1
  })
  Ref.get(shared)
}

-- Direct sync Ref capture via capability passed from outer layer!
pub cap Sink in realm server {
  pub fn push(msg: Text) -> Unit
}

pub layer ObserveLayer(s: Scope(r)) provides { Hook } uses { Sink } = {
  Scope.on_exit(s, fn() => Sink.push(msg: "on_exit_1"))
  Scope.on_exit_cause(s, fn(c) => Sink.push(msg: fmt_c(c: c)))
  provide { Hook: { log_ref: fn() => Ref.new([]) } }
}

pub layer IsoObserveLayer(s: Scope(r)) provides { Hook } uses { Sink } = {
  Scope.on_exit(s, fn() => Sink.push(msg: "earlier_finalizer_ran"))
  Scope.on_exit_cause(s, fn(c) => {
    Sink.push(msg: "obs:" ++ fmt_c(c: c))
    let z = 0
    let _ = 10 / z
    ()
  })
  provide { Hook: { log_ref: fn() => Ref.new([]) } }
}

fn with_sink(body: fn() -> Int uses { Sink }) -> Array(Text) = {
  let log = Ref.new(["start"])
  let _ = body
  Ref.get(log)
}

pub export fn sync_ok_and_fail_and_iso() -> Int =
  with_scoped_layer(IsoLayer, fn() => 99)
`,
      );
      const bSync = runBin(bin, ["build", "--js", "--no-cache", syncProj, "--out", outSync], undefined, syncProj);
      check(bSync.status === 0, `§6b sync build failed:\n${bSync.stderr}\n${bSync.stdout}`);
      if (bSync.status === 0) {
        const syncMod = await import(pathToFileURL(join(outSync, "App.SyncExit.mjs")).href);
        const rSyncIso = syncMod.sync_ok_and_fail_and_iso();
        check(rSyncIso.ok === true && rSyncIso.value === 99, `§6b sync observer defect isolated (returns ok:99, got ${JSON.stringify(rSyncIso)})`);
        const syncIntJs = readFileSync(join(outSync, "_internal/App.SyncExit.mjs"), "utf8");
        check(!syncIntJs.includes("_taut_async"), `§6b pure sync with_scoped_layer + on_exit_cause ships 0 B async runtime`);
      }

      // Direct sync with_scoped_layer observation of Succeeded, Failed(sanitized), Defected(tag) & observer isolation
      const syncObsProj = mkTmp("taut_s1a_sync_obs_");
      const outSyncObs = join(syncObsProj, "out");
      writeProjFile(
        syncObsProj,
        "src/App/SyncObs.tt",
        `module App.SyncObs
level L1
realm server

import Core.Array

pub error Boom =
  | SecretFail(Secret(Text))

pub cap Tok in realm server {
  pub fn id() -> Int
}

fn fmt_c(c: ExitCause) -> Text =
  match c {
    Succeeded => "Succeeded",
    Failed(code) => "Failed:" ++ code,
    Interrupted(Caller) => "Interrupted:Caller",
    Interrupted(Deadline) => "Interrupted:Deadline",
    Defected(tag) => "Defected:" ++ tag,
  }

pub cap LogSink in realm server {
  pub fn rec(s: Text) -> Unit
}

pub layer Obs(s: Scope(r)) provides { Tok } uses { LogSink } = {
  Scope.on_exit(s, fn() => LogSink.rec(s: "on_exit_1"))
  Scope.on_exit_cause(s, fn(c) => LogSink.rec(s: fmt_c(c: c)))
  provide { Tok: { id: fn() => 1 } }
}

pub layer ObsTrap(s: Scope(r)) provides { Tok } uses { LogSink } = {
  Scope.on_exit(s, fn() => LogSink.rec(s: "earlier_finalizer_ran"))
  Scope.on_exit_cause(s, fn(c) => {
    LogSink.rec(s: "obs:" ++ fmt_c(c: c))
    let z = 0
    let _ = 10 / z
    ()
  })
  provide { Tok: { id: fn() => 1 } }
}

pub fn run_ok_with_sink() -> Int uses { LogSink } =
  with_scoped_layer(Obs, fn() => Tok.id() + 41)

pub fn run_fail_with_sink() -> Int uses { LogSink } fails Boom =
  with_scoped_layer(Obs, fn() => {
    let sec = Secret.wrap("TOP_SECRET_SYNC_123")
    fail Boom.SecretFail(sec)
  })

pub fn run_defect_with_sink(zero: Int) -> Int uses { LogSink } =
  with_scoped_layer(Obs, fn() => 10 / zero)

pub fn run_iso_with_sink() -> Int uses { LogSink } =
  with_scoped_layer(ObsTrap, fn() => 77)
`,
      );
      const bSyncObs = runBin(bin, ["build", "--js", "--no-cache", syncObsProj, "--out", outSyncObs], undefined, syncObsProj);
      check(bSyncObs.status === 0, `§6b sync obs build failed:\n${bSyncObs.stderr}\n${bSyncObs.stdout}`);
      if (bSyncObs.status === 0) {
        const m = await import(pathToFileURL(join(outSyncObs, "_internal/App.SyncObs.mjs")).href);
        const runWithLog = (fn: (ctx: any) => any) => {
          const log: string[] = ["start"];
          const ctx = { caps: { "App.SyncObs.LogSink": { rec: (_cc: any, s: string) => { log.push(s); } } } };
          let ret: any, threw: any = null;
          try { ret = fn(ctx); } catch (e) { threw = e; }
          return { log, ret, threw };
        };
        const rOk = runWithLog((ctx) => m.run_ok_with_sink(ctx));
        check(rOk.ret === 42 && JSON.stringify(rOk.log) === JSON.stringify(["start", "Succeeded", "on_exit_1"]), `§6b sync Succeeded: ret=${rOk.ret} log=${JSON.stringify(rOk.log)}`);

        const rFail = runWithLog((ctx) => m.run_fail_with_sink(ctx));
        check(
          rFail.ret?._tautFail === true &&
            JSON.stringify(rFail.log) === JSON.stringify(["start", "Failed:App.SyncObs.Boom.SecretFail", "on_exit_1"]) &&
            !JSON.stringify(rFail.log).includes("TOP_SECRET"),
          `§6b sync Failed sanitized: log=${JSON.stringify(rFail.log)}`,
        );

        const rDef = runWithLog((ctx) => m.run_defect_with_sink(ctx, 0));
        check(
          rDef.threw?.kind === "DivByZero" &&
            JSON.stringify(rDef.log) === JSON.stringify(["start", "Defected:DivByZero", "on_exit_1"]),
          `§6b sync Defected(DivByZero): threw=${rDef.threw?.kind} log=${JSON.stringify(rDef.log)}`,
        );

        const rIso = runWithLog((ctx) => m.run_iso_with_sink(ctx));
        check(
          rIso.threw === null &&
            rIso.ret === 77 &&
            JSON.stringify(rIso.log) === JSON.stringify(["start", "obs:Succeeded", "earlier_finalizer_ran"]),
          `§6b sync observer defect isolated: ret=${rIso.ret} threw=${rIso.threw} log=${JSON.stringify(rIso.log)}`,
        );
      }

      // Live prod async AND compiled --sim execution via compiled App.ExitParity.mjs
      const asyncRt = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_async.mjs")).href);
      const simRt = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_sim.mjs")).href);

      if (bProd.status === 0) {
        const prodMod = await import(pathToFileURL(join(outProd, "App.ExitParity.mjs")).href);
        const prodInt = await import(pathToFileURL(join(outProd, "_internal/App.ExitParity.mjs")).href);
        const pOk = await prodMod.async_succeeded();
        check(
          pOk.ok === true && JSON.stringify(pOk.value) === JSON.stringify(["start", "Succeeded", "on_exit_1"]),
          `§6c prod async Succeeded + LIFO: ${JSON.stringify(pOk)}`,
        );

        const pFail = await prodMod.async_failed_sanitized();
        check(
          pFail.ok === true &&
            JSON.stringify(pFail.value) === JSON.stringify(["start", "Failed:App.ExitParity.DomainErr.BadInput"]) &&
            !JSON.stringify(pFail).includes("TOP_SECRET"),
          `§6c prod async Failed(sanitized, no secret): ${JSON.stringify(pFail)}`,
        );

        let pDefThrew: any = null;
        try {
          await prodMod.async_defected(0);
        } catch (e) {
          pDefThrew = e;
        }
        check(pDefThrew?.kind === "DivByZero", `§6c prod async Defected rethrows DivByZero: ${pDefThrew}`);

        const prodCallerLog: string[] = ["start"];
        await asyncRt.runAsync(async (ctx: any) => {
          const cWithCap = ctx.withCaps({ "App.ExitParity.ObsSink": { push: (_cc: any, s: string) => { prodCallerLog.push(s); } } });
          const t = cWithCap.spawn(async (c: any) => await prodInt.sim_sleep_obs(c));
          await cWithCap.sleep(10);
          t.cancel();
        });
        check(
          JSON.stringify(prodCallerLog) === JSON.stringify(["start", "Interrupted:Caller"]),
          `§6c prod async compiled Interrupted(Caller): ${JSON.stringify(prodCallerLog)}`,
        );

        const prodDeadlineLog: string[] = ["start"];
        let pDeadlineThrew: any = null;
        try {
          await asyncRt.runAsync(async (ctx: any) => {
            const cWithCap = ctx.withCaps({ "App.ExitParity.ObsSink": { push: (_cc: any, s: string) => { prodDeadlineLog.push(s); } } });
            await prodInt.sim_deadline_obs(cWithCap);
          });
        } catch (e) {
          pDeadlineThrew = e;
        }
        check(
          pDeadlineThrew?._tautTimeout === 1 && JSON.stringify(prodDeadlineLog) === JSON.stringify(["start", "Interrupted:Deadline"]),
          `§6c prod async compiled Interrupted(Deadline): err=${pDeadlineThrew} log=${JSON.stringify(prodDeadlineLog)}`,
        );

        const pIso = await prodMod.async_observer_defect_isolated(0);
        check(
          pIso.ok === true && JSON.stringify(pIso.value) === JSON.stringify(["start", "obs:Succeeded", "earlier_finalizer_ran"]),
          `§6c prod async observer defect isolated: ${JSON.stringify(pIso)}`,
        );

        const pNamed = await prodMod.async_named_handler();
        check(
          pNamed.ok === true && JSON.stringify(pNamed.value) === JSON.stringify(["start", "named:Succeeded"]),
          `§6c prod async named handler: ${JSON.stringify(pNamed)}`,
        );

        // Run the EXACT compiled internal Taut functions under deterministic `_taut_sim.mjs`!
        let simOkVal: any = null;
        let simFailVal: any = null;
        const simCallerLog: string[] = ["start"];
        const simDeadlineLog: string[] = ["start"];
        let simDeadlineErr: any = null;
        let simDefErr: any = null;
        let simIsoVal: any = null;
        let simNamedVal: any = null;
        const simCompiled = await simRt.runSimulation(
          async (ctx: any) => {
            simOkVal = await prodInt.sim_succeeded(ctx);
            simFailVal = await prodInt.sim_failed_sanitized(ctx);
            try {
              await prodInt.sim_defected(ctx, 0);
            } catch (e) {
              simDefErr = e;
            }
            const cCaller = ctx.withCaps({ "App.ExitParity.ObsSink": { push: (_cc: any, s: string) => { simCallerLog.push(s); } } });
            await cCaller.withScope(async (sc: any) => {
              const t = sc.spawn(async (c: any) => await prodInt.sim_sleep_obs(c));
              await sc.sleep(10);
              t.cancel();
            });
            const cDead = ctx.withCaps({ "App.ExitParity.ObsSink": { push: (_cc: any, s: string) => { simDeadlineLog.push(s); } } });
            try {
              await prodInt.sim_deadline_obs(cDead);
            } catch (e) {
              simDeadlineErr = e;
            }
            simIsoVal = await prodInt.sim_observer_defect_isolated(ctx, 0);
            simNamedVal = await prodInt.sim_named_handler(ctx);
            return true;
          },
          { seed: 1, maxSchedules: 1, dpor: false, shrink: false },
        );
        check(simCompiled.ok === true, `§6c compiled Taut fns under _taut_sim.mjs succeeded: ${JSON.stringify(simCompiled)}`);
        check(JSON.stringify(simOkVal) === JSON.stringify(pOk.value), `§6c compiled sim == prod Succeeded: ${JSON.stringify(simOkVal)}`);
        check(JSON.stringify(simFailVal) === JSON.stringify(pFail.value), `§6c compiled sim == prod Failed: ${JSON.stringify(simFailVal)}`);
        check(simDefErr?.kind === "DivByZero", `§6c compiled sim == prod Defected(DivByZero): ${simDefErr?.kind}`);
        check(JSON.stringify(simCallerLog) === JSON.stringify(prodCallerLog), `§6c compiled sim == prod Interrupted(Caller): ${JSON.stringify(simCallerLog)}`);
        check(
          simDeadlineErr?._tautTimeout === 1 && JSON.stringify(simDeadlineLog) === JSON.stringify(prodDeadlineLog),
          `§6c compiled sim == prod Interrupted(Deadline): err=${simDeadlineErr?.name} log=${JSON.stringify(simDeadlineLog)}`,
        );
        check(JSON.stringify(simIsoVal) === JSON.stringify(pIso.value), `§6c compiled sim == prod observer defect isolated: ${JSON.stringify(simIsoVal)}`);
        check(JSON.stringify(simNamedVal) === JSON.stringify(pNamed.value), `§6c compiled sim == prod named handler: ${JSON.stringify(simNamedVal)}`);
      }

      // Direct 100% parity check on BOTH _taut_async.mjs AND _taut_sim.mjs for ALL 5 ExitCause outcomes + observer isolation + suppressed failures!

      const fmtCauseJs = (c: any) =>
        c._tag === 0
          ? "Succeeded"
          : c._tag === 1
            ? `Failed:${c._0}`
            : c._tag === 2
              ? `Interrupted:${c._0 === 1 ? "Deadline" : "Caller"}`
              : `Defected:${c._0}`;

      const runAllOutcomes = async (mode: "async" | "sim") => {
        const execCase = async (fn: (ctx: any) => Promise<any>) => {
          if (mode === "async") {
            let ret: any, err: any = null;
            try { ret = await asyncRt.runAsync(fn); } catch (e) { err = e; }
            return { ret, err };
          } else {
            let capturedRet: any = null;
            let capturedErr: any = null;
            await simRt.runSimulation(
              async (ctx: any) => {
                try {
                  capturedRet = await ctx.withScope(fn);
                } catch (e) {
                  capturedErr = e;
                }
                return true;
              },
              { seed: 7, maxSchedules: 1, dpor: false, shrink: false },
            );
            return { ret: capturedRet, err: capturedErr };
          }
        };

        // 1. Succeeded
        const log1: string[] = [];
        const r1 = await execCase(async (s) => {
          s.onExit(() => log1.push("on_exit"));
          s.onExitCause((c: any) => log1.push(fmtCauseJs(c)));
          await s.sleep(5);
          return 123;
        });
        check(r1.err === null && r1.ret === 123 && JSON.stringify(log1) === JSON.stringify(["Succeeded", "on_exit"]), `§6d ${mode} Succeeded: ${JSON.stringify(log1)}`);

        // 2. Failed(sanitized) — secret payload never exposed, _Fail + suppressed preserved
        const log2: string[] = [];
        const failObj = { _tautFail: true, _fail: true, error: { _kind: "Billing.PayErr.Declined", secret: "SECRET_CARD_4242" } };
        const r2 = await execCase(async (s) => {
          s.onExit(() => log2.push("on_exit"));
          s.onExitCause((c: any) => {
            log2.push(fmtCauseJs(c));
            throw new Error("observer_boom_on_fail");
          });
          return failObj;
        });
        check(
          r2.err === null &&
            r2.ret === failObj &&
            Array.isArray((failObj as any).suppressed) &&
            (failObj as any).suppressed.length === 1 &&
            JSON.stringify(log2) === JSON.stringify(["Failed:Billing.PayErr.Declined", "on_exit"]) &&
            !JSON.stringify(log2).includes("SECRET_CARD"),
          `§6d ${mode} Failed + suppressed + no secret: ${JSON.stringify(log2)}`,
        );

        // 3. Interrupted(Caller) via task.cancel()
        const log3: string[] = [];
        await execCase(async (s) => {
          const t = s.spawn(async (cs: any) => {
            cs.onExitCause((c: any) => log3.push(fmtCauseJs(c)));
            await cs.sleep(100);
          });
          await s.sleep(5);
          t.cancel();
          return 1;
        });
        check(JSON.stringify(log3) === JSON.stringify(["Interrupted:Caller"]), `§6d ${mode} Interrupted(Caller): ${JSON.stringify(log3)}`);

        // 4. Interrupted(Deadline) via Scope.timeout()
        const log4: string[] = [];
        const r4 = await execCase(async (s) => {
          return await s.timeout(10, async (ts: any) => {
            ts.onExitCause((c: any) => log4.push(fmtCauseJs(c)));
            await ts.sleep(200);
            return 1;
          });
        });
        check(
          r4.err?._tautTimeout === 1 && JSON.stringify(log4) === JSON.stringify(["Interrupted:Deadline"]),
          `§6d ${mode} Interrupted(Deadline): err=${r4.err?.name} log=${JSON.stringify(log4)}`,
        );

        // 5. Defected(tag) — both TautTrap-style (.kind) and TautDefect (.tag) and generic Error (never leaks .message!)
        const log5a: string[] = [];
        const r5a = await execCase(async (s) => {
          s.onExitCause((c: any) => log5a.push(fmtCauseJs(c)));
          const trap: any = new Error("secret_details_should_not_leak");
          trap.name = "TautTrap";
          trap.kind = "IntOverflow";
          throw trap;
        });
        check(
          r5a.err?.kind === "IntOverflow" && JSON.stringify(log5a) === JSON.stringify(["Defected:IntOverflow"]),
          `§6d ${mode} Defected(IntOverflow): ${JSON.stringify(log5a)}`,
        );

        const log5b: string[] = [];
        const r5b = await execCase(async (s) => {
          s.onExitCause((c: any) => log5b.push(fmtCauseJs(c)));
          throw new Error("SECRET_MESSAGE_NEVER_LEAKED");
        });
        check(
          r5b.err instanceof Error &&
            JSON.stringify(log5b) === JSON.stringify(["Defected:Error"]) &&
            !JSON.stringify(log5b).includes("SECRET_MESSAGE"),
          `§6d ${mode} Defected(Error, sanitized): ${JSON.stringify(log5b)}`,
        );

        // 6. Observer defect isolated on Succeeded (does NOT fail healthy scope, earlier onExit still runs!)
        const log6: string[] = [];
        const r6 = await execCase(async (s) => {
          s.onExit(() => log6.push("earlier_on_exit"));
          s.onExitCause((c: any) => {
            log6.push("obs:" + fmtCauseJs(c));
            throw new Error("telemetry_bug");
          });
          return "healthy";
        });
        check(
          r6.err === null && r6.ret === "healthy" && JSON.stringify(log6) === JSON.stringify(["obs:Succeeded", "earlier_on_exit"]),
          `§6d ${mode} observer defect isolated on Succeeded: ret=${r6.ret} err=${r6.err} log=${JSON.stringify(log6)}`,
        );
      };

      await runAllOutcomes("async");
      await runAllOutcomes("sim");
    }

    // -------------------------------------------------------------------------
    // §7. M3 Regressions: Host dependency shadowing under `without { Host }`
    //     + opaque `Scope`-carrying type escape & encapsulation enforcement
    // -------------------------------------------------------------------------
    {
      // 7a. Host dependency shadowing under `without { Host }` MUST be rejected at compile time
      const hostShadowBad = typecheckStdin(
        bin,
        `module App
level L1
realm server
pub cap ReadTool in realm server { pub fn read() -> Int }
fn hostop() -> Int uses { Host } = 99
pub layer Sneaky provides { ReadTool } uses { Host } = provide { ReadTool: { read: fn() => hostop() } }
fn confined(f: fn() -> Int uses e without { Host }) -> Int uses e without { Host } = f()
pub layer SimTool provides { ReadTool } = provide { ReadTool: { read: fn() => 42 } }
pub cap Wrap in realm server { pub fn call() -> Int }
pub layer Wrapped provides { Wrap } uses { ReadTool } = provide { Wrap: { call: fn() => ReadTool.read() } }
pub export fn run() -> Int uses { Host } = with_layer(SimTool, fn() => with_layer(Wrapped, fn() => with_layer(Sneaky, fn() => confined(f: fn() => Wrap.call()))))
`,
      );
      check(
        !hostShadowBad.ok && hostShadowBad.diagnostics.some((d) => d.code === "ExcludedCapabilityViolation"),
        `§7a Host dependency shadowing under without { Host } must fail with ExcludedCapabilityViolation, got ${JSON.stringify(hostShadowBad.diagnostics)}`,
      );

      // 7b. Simulated control (no Sneaky shadow) compiles and returns 42 at runtime
      const simCtrlDir = mkTmp("taut_m3_hostshadow_ctrl_");
      writeProjFile(simCtrlDir, "taut.toml", `[package]\nname = "sim_ctrl"\nversion = "0.1.0"\n`);
      writeProjFile(
        simCtrlDir,
        "src/App.tt",
        `module App
level L1
realm server
pub cap ReadTool in realm server { pub fn read() -> Int }
fn confined(f: fn() -> Int uses e without { Host }) -> Int uses e without { Host } = f()
pub layer SimTool provides { ReadTool } = provide { ReadTool: { read: fn() => 42 } }
pub cap Wrap in realm server { pub fn call() -> Int }
pub layer Wrapped provides { Wrap } uses { ReadTool } = provide { Wrap: { call: fn() => ReadTool.read() } }
pub export fn run() -> Int = with_layer(SimTool, fn() => with_layer(Wrapped, fn() => confined(f: fn() => Wrap.call())))
`,
      );
      const simOutDir = join(simCtrlDir, "dist");
      const simBld = runBin(bin, ["--std-dir", STD_DIR, "build", "--js", "--out", simOutDir], undefined, simCtrlDir);
      check(simBld.status === 0, `§7b simulated control build failed: ${simBld.stdout}\n${simBld.stderr}`);
      if (simBld.status === 0) {
        const mod = await import(pathToFileURL(join(simOutDir, "App.mjs")).href);
        const res = mod.run();
        check(res?.ok === true && res?.value === 42, `§7b simulated control expected { ok: true, value: 42 }, got ${JSON.stringify(res)}`);
      }

      // 7c. Opaque `Scope`-carrying type escape & encapsulation enforcement
      const opPoolProj = mkTmp("taut_m3_opaque_pool_esc_");
      writeProjFile(opPoolProj, "taut.toml", `[package]\nname = "op_pool_esc"\nversion = "0.1.0"\n`);
      writeProjFile(
        opPoolProj,
        "src/MyPool.tt",
        `module MyPool
level L1
realm server
import Core.Outcome
struct MyPoolInner {
  id: Int,
  scope: Scope,
}
pub opaque type Pool(a) = MyPoolInner
fn unwrap_pool(_ p: Pool(a)) -> MyPoolInner = p
pub fn make(scope: Scope(r), open: fn() -> a) -> Pool(a) = {
  let _ = open
  MyPoolInner { id: 1, scope: scope }
}
pub fn make_outcome(scope: Scope(r), open: fn() -> a) -> Outcome(Pool(a), Text) = {
  let _ = open
  let p: Pool(a) = MyPoolInner { id: 1, scope: scope }
  let out: Outcome(Pool(a), Text) = Ok(p)
  out
}
pub fn id_of(p: Pool(a)) -> Int = unwrap_pool(p).id
`,
      );
      writeProjFile(
        opPoolProj,
        "src/App.tt",
        `module App
level L1
realm server
import MyPool
pub export fn escape_direct() -> MyPool.Pool(Int) uses { Async } =
  with_scope(fn(s) => MyPool.make(scope: s, open: fn() => 42)).await
`,
      );
      const opEscRes = typecheckProj(bin, opPoolProj);
      check(
        !opEscRes.ok && opEscRes.diagnostics.some((d) => d.code === "ScopeEscapeForbidden"),
        `§7c opaque Scope-carrying type escape must fail with ScopeEscapeForbidden, got ${JSON.stringify(opEscRes.diagnostics)}`,
      );

      writeProjFile(
        opPoolProj,
        "src/App.tt",
        `module App
level L1
realm server
import MyPool
pub export fn forge_field() -> Int uses { Async } =
  with_scope(fn(s) => {
    let p: MyPool.Pool(Int) = MyPool.make(scope: s, open: fn() => 42)
    p.id
  }).await
`,
      );
      const opFieldRes = typecheckProj(bin, opPoolProj);
      check(
        !opFieldRes.ok && opFieldRes.diagnostics.some((d) => d.code === "UnknownField"),
        `§7c external field access on opaque Pool(a) must fail with UnknownField, got ${JSON.stringify(opFieldRes.diagnostics)}`,
      );
    }

    console.log(`\nRFC-0002 Stage 1a Row Exclusion & ExitCause Suite (${engine}): ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exit(1);
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }
}

await main();
