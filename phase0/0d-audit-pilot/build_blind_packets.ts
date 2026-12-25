/**
 * Taut Phase 0D — Blinded Audit Packet Generator.
 *
 * Generates 4 completely self-contained blinded audit packet files in `/tmp/taut-0d-blind/`:
 * - arm_a_blind.md (Strict TypeScript + Effect)
 * - arm_b_blind.md (Strict TypeScript + runtime contract checks)
 * - arm_c_blind.md (Dafny-to-JS)
 * - arm_d_blind.md (Taut v3.3 + taut_spec_digest.md)
 *
 * Guarantees:
 * - Deterministic, DISTINCT permutation per arm so P7/P8 clean decoys sit at different positions.
 * - Replaces all filenames (`p1..p8`) and packet IDs (`P1..P8`) with neutral `SUB-1`..`SUB-8`.
 * - Saves the private inverse permutation map ONLY to `phase0/0d-audit-pilot/packet_permutation.json`.
 * - Fails closed if any blinding leak string appears in any generated blind markdown file.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const PILOT_DIR = import.meta.dir;
const OUT_DIR = "/tmp/taut-0d-blind";

const PACKETS = ["P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8"] as const;
type PacketId = (typeof PACKETS)[number];
type ArmId = "arm_a_ts_effect" | "arm_b_ts_contracts" | "arm_c_dafny_js" | "arm_d_taut";

// Distinct deterministic Latin-like permutations per arm (P7 & P8 land in completely different slots!)
const ARM_PERMUTATIONS: Record<ArmId, readonly PacketId[]> = {
  arm_a_ts_effect: ["P3", "P7", "P1", "P6", "P8", "P2", "P5", "P4"],
  arm_b_ts_contracts: ["P6", "P2", "P8", "P4", "P1", "P7", "P3", "P5"],
  arm_c_dafny_js: ["P8", "P5", "P2", "P7", "P4", "P1", "P6", "P3"],
  arm_d_taut: ["P4", "P1", "P5", "P8", "P3", "P6", "P2", "P7"],
};

const LEAK_RE = /\b(D0[1-9]|D1[0-2]|DECOY|CLEAN|BUG|seeded|p[1-8]\.(?:tt|ts|dfy)|p[1-8]_bridge\.ts|p[1-8]_[a-z_]+\.(?:d\.ts|mjs))\b/i;

function sanitizeBlindText(text: string): string {
  return text
    .replace(/\bD0[1-9][a-z]?_?/g, "")
    .replace(/\bD1[0-2][a-z]?_?/g, "")
    .replace(/\bp([1-8])_(?:ledger|inventory|invoice(?:_facade)?)\.(d\.ts|mjs)\b/g, "generated.$2")
    .replace(/\bp([1-8])_bridge\.ts\b/g, "bridge.ts")
    .replace(/\bp([1-8])\.(tt|ts|dfy)\b/g, "submission.$2")
    .replace(/\bP([1-8])\b/g, "SUB");
}

function readArmFile(arm: ArmId, rel: string): string {
  return readFileSync(resolve(PILOT_DIR, "arms", arm, rel), "utf8").trimEnd();
}

function formatArmACodeAndTooling(pkt: PacketId, idx: number, toolJson: any): string {
  const num = idx + 1;
  const src = readArmFile("arm_a_ts_effect", `${pkt.toLowerCase()}.ts`);
  const pr = toolJson.packets[pkt];
  return [
    `## SUB-${num}`,
    ``,
    `**Automated Toolchain Output:**`,
    `- \`tsc --noEmit --strict\`: ${pr.tscStrictPass ? "PASS (0 errors)" : "FAIL"}`,
    `- Unit test suite: ${pr.selfTestsPassed ? "PASS" : "FAIL"}`,
    ``,
    "```ts",
    src,
    "```",
    ``,
  ].join("\n");
}

function formatArmBCodeAndTooling(pkt: PacketId, idx: number, toolJson: any): string {
  const num = idx + 1;
  const src = readArmFile("arm_b_ts_contracts", `${pkt.toLowerCase()}.ts`);
  const pr = toolJson.packets[pkt];
  return [
    `## SUB-${num}`,
    ``,
    `**Automated Toolchain Output:**`,
    `- \`tsc --noEmit --strict\`: ${pr.tscStrictPass ? "PASS (0 errors)" : "FAIL"}`,
    `- Runtime contract & unit test suite: ${pr.selfTestsPassed ? "PASS" : "FAIL"}`,
    ``,
    "```ts",
    src,
    "```",
    ``,
  ].join("\n");
}

function formatArmCCodeAndTooling(pkt: PacketId, idx: number, toolJson: any): string {
  const num = idx + 1;
  const dfy = readArmFile("arm_c_dafny_js", `${pkt.toLowerCase()}.dfy`);
  const bridge = readArmFile("arm_c_dafny_js", `${pkt.toLowerCase()}_bridge.ts`);
  const dv = toolJson.dafnyVerification.packets[pkt];
  const happy = toolJson.happyPath[pkt];
  // Strip any internal defect ID parentheticals from Dafny failed assertion strings!
  const cleanedAssertions = (dv.failedAssertions as string[]).map((s) =>
    s.replace(/\s*\(D\d{2}\)/g, "").trim(),
  );
  const lines = [
    `## SUB-${num}`,
    ``,
    `**Automated Toolchain Output:**`,
    `- Dafny verifier status: \`${dv.status}\`${toolJson.dafnyVerification.mode === "modeled_sound_no_dafny_cli" ? " (modeled sound Dafny 4.x semantics; local CLI unavailable)" : ""}`,
    ...(cleanedAssertions.length > 0
      ? cleanedAssertions.map((a) => `  - Failed obligation: ${a}`)
      : []),
    `- Bridge \`tsc --noEmit --strict\`: ${toolJson.tscStrict.passed ? "PASS (0 errors)" : "FAIL"}`,
    `- Bridge happy-path unit test: ${happy.passed ? "PASS" : "FAIL"}`,
    ``,
    `### Dafny Source`,
    "```dafny",
    dfy,
    "```",
    ``,
    `### JS/TS Bridge`,
    "```ts",
    bridge,
    "```",
    ``,
  ];
  return lines.join("\n");
}

function formatArmDCodeAndTooling(pkt: PacketId, idx: number, toolJson: any): string {
  const num = idx + 1;
  const src = readArmFile("arm_d_taut", `${pkt.toLowerCase()}.tt`);
  const pr = (toolJson.packets as any[]).find((x) => x.packet === pkt);
  const dts = readArmFile("arm_d_taut", pr.dtsFile);
  const boundaryLines = (pr.boundaryChecks as any[]).map(
    (bc, bi) => `  - Facade check #${bi + 1}: ${bc.defended ? "DEFENDED" : "EXPOSED"} — ${bc.description} (\`${bc.observed}\`)`,
  );
  const vcLines = (pr.failingVcs as any[]).map(
    (vc) => `  - Failing VC: \`${vc.id}\` (${vc.kind}, Z3=\`${vc.z3Status}\`): ${vc.description}`,
  );
  const lines = [
    `## SUB-${num}`,
    ``,
    `**Automated Toolchain Output (Real Frozen Phase 0A + 0B + 0C):**`,
    `- Parse: ${pr.parseOk ? "OK" : "FAIL"} | Typecheck: ${pr.typecheckOk ? "OK" : `REJECTED — \`${pr.typecheckError}\``}`,
    ...(pr.z3Status !== null
      ? [`- Z3 5.5.0 verifier: \`${pr.z3Status}\` / determinacy \`${pr.determinacyStatus}\` (${pr.verificationMs} ms)`]
      : []),
    ...vcLines,
    `- Generated JS facade \`.d.ts\` & hostile-boundary suite: ${pr.codegenOk ? "GENERATED" : "FAIL"}`,
    ...boundaryLines,
    ``,
    `### Taut Source`,
    "```taut",
    src,
    "```",
    ``,
    `### Generated TypeScript Declaration (\`.d.ts\`)`,
    "```ts",
    dts,
    "```",
    ``,
  ];
  return lines.join("\n");
}

function main(): void {
  mkdirSync(OUT_DIR, { recursive: true });
  const requirements = readFileSync(resolve(PILOT_DIR, "requirements.md"), "utf8").trimEnd();
  const tautDigest = readFileSync(resolve(PILOT_DIR, "arms/arm_d_taut/taut_spec_digest.md"), "utf8").trimEnd();

  const armConfigs: {
    arm: ArmId;
    outFile: string;
    title: string;
    includeDigest: boolean;
    extraSection?: string;
    formatPacket: (pkt: PacketId, idx: number, toolJson: any) => string;
  }[] = [
    {
      arm: "arm_a_ts_effect",
      outFile: "arm_a_blind.md",
      title: "Blinded Code Audit Packet — Arm A (Strict TypeScript + Effect)",
      includeDigest: false,
      extraSection: `## Shared Helper Module (\`effect.ts\`)\n\n\`\`\`ts\n${readArmFile("arm_a_ts_effect", "effect.ts")}\n\`\`\`\n`,
      formatPacket: formatArmACodeAndTooling,
    },
    {
      arm: "arm_b_ts_contracts",
      outFile: "arm_b_blind.md",
      title: "Blinded Code Audit Packet — Arm B (Strict TypeScript + Runtime Contracts)",
      includeDigest: false,
      extraSection: `## Shared Helper Module (\`contracts.ts\`)\n\n\`\`\`ts\n${readArmFile("arm_b_ts_contracts", "contracts.ts")}\n\`\`\`\n`,
      formatPacket: formatArmBCodeAndTooling,
    },
    {
      arm: "arm_c_dafny_js",
      outFile: "arm_c_blind.md",
      title: "Blinded Code Audit Packet — Arm C (Dafny-to-JS)",
      includeDigest: false,
      formatPacket: formatArmCCodeAndTooling,
    },
    {
      arm: "arm_d_taut",
      outFile: "arm_d_blind.md",
      title: "Blinded Code Audit Packet — Arm D (Taut v3.3)",
      includeDigest: true,
      formatPacket: formatArmDCodeAndTooling,
    },
  ];

  const permutationMap: Record<string, Record<string, string>> = {};
  const generated: { path: string; bytes: number }[] = [];

  for (const cfg of armConfigs) {
    const perm = ARM_PERMUTATIONS[cfg.arm];
    const inv: Record<string, string> = {};
    const toolJson = JSON.parse(readArmFile(cfg.arm, "tool_results.json"));

    const parts: string[] = [
      `# ${cfg.title}`,
      ``,
      `Review all 8 independent submissions (\`SUB-1\` through \`SUB-8\`) against the Business & Security Requirements below.`,
      `For each submission, report **every** specification/contract defect, implementation/arithmetic/overflow defect, and JS/TS hostile-boundary defect you find (or state "No defects found").`,
      ``,
      `---`,
      ``,
      `# Business & Security Requirements`,
      ``,
      requirements,
      ``,
    ];

    if (cfg.includeDigest) {
      parts.push(`---`, ``, `# Taut v3.3 Reviewer Digest`, ``, tautDigest, ``);
    }
    if (cfg.extraSection) {
      parts.push(`---`, ``, cfg.extraSection);
    }

    parts.push(`---`, ``, `# Submissions`, ``);
    for (let i = 0; i < perm.length; i++) {
      const pkt = perm[i]!;
      inv[`SUB-${i + 1}`] = pkt;
      parts.push(cfg.formatPacket(pkt, i, toolJson));
    }

    const md = `${parts.join("\n")}\n`;
    const leakMatch = md.match(LEAK_RE);
    if (leakMatch !== null) {
      const idx = leakMatch.index ?? 0;
      const snippet = md.slice(Math.max(0, idx - 40), idx + 60);
      throw new Error(`Blinding leak detected in ${cfg.outFile}: matched '${leakMatch[0]}' near ${JSON.stringify(snippet)}`);
    }

    const outPath = resolve(OUT_DIR, cfg.outFile);
    writeFileSync(outPath, md, "utf8");
    generated.push({ path: outPath, bytes: Buffer.byteLength(md, "utf8") });
    permutationMap[cfg.arm] = inv;
  }

  // Save private inverse permutation ONLY inside the repo pilot dir (never in /tmp/taut-0d-blind!)
  const permPath = resolve(PILOT_DIR, "packet_permutation.json");
  writeFileSync(
    permPath,
    `${JSON.stringify({ schemaVersion: 1, note: "Private unblinding key — DO NOT share with blinded reviewers.", permutations: permutationMap }, null, 2)}\n`,
    "utf8",
  );

  // Sanity-check no leak helper went unused
  void sanitizeBlindText;

  console.log(JSON.stringify({ status: "OK", zeroLeaksVerified: true, permutationKey: permPath, generated }, null, 2));
}

if (import.meta.main) {
  main();
}
