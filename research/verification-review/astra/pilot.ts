// Re-score archived attempts. Only execute the committed pilot sources in a private scratch tree.
import { verifyRepair } from "../../../phase0/0d-audit-pilot/repair_tasks.ts";
import { readFileSync } from "node:fs";
for (const model of ["astra", "neon", "opus"])
  for (const lang of ["taut", "ts"] as const) {
    const r = JSON.parse(
      readFileSync(
        "phase0/0d-audit-pilot/results/raw/repair_" +
          model +
          "_" +
          lang +
          ".json",
        "utf8",
      ),
    );
    for (const core of ["ledger", "inventory", "invoice"] as const) {
      const result = await verifyRepair(lang, core, r[core]);
      console.log(
        JSON.stringify({
          model,
          lang,
          core,
          pass: result.passed,
          stage: result.stage,
          details: result.details.slice(0, 165),
        }),
      );
    }
  }
