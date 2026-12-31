interface SuiteSpec {
  id: string;
  file: string;
  extraArgs?: string[];
  extraCheck?: (stdout: string) => string | null;
}

export const PHASE1_DIFF_SUITES: SuiteSpec[] = [
  { id: "diff_numerics", file: "diff_numerics.ts", extraArgs: ["--strict-err"] },
  { id: "diff_syntax", file: "diff_syntax.ts", extraArgs: ["--strict-code"] },
  { id: "diff_resolve", file: "diff_resolve.ts", extraArgs: ["--strict-code"] },
  { id: "diff_typecheck_decls", file: "diff_typecheck_decls.ts", extraArgs: ["--strict-code"] },
  { id: "diff_typecheck", file: "diff_typecheck.ts", extraArgs: ["--strict-code"] },
  { id: "diff_corpus", file: "diff_corpus.ts" },
  { id: "diff_opus_probes", file: "diff_opus_probes.ts" },
  { id: "diff_l1_trust", file: "diff_l1_trust.ts" },
  { id: "diff_eval", file: "diff_eval.ts" },
  { id: "diff_js_core", file: "diff_js_core.ts" },
  { id: "diff_js_boundary", file: "diff_js_boundary.ts" },
  { id: "diff_gate2_probes", file: "diff_gate2_probes.ts" },
  { id: "diff_matrix", file: "diff_matrix.ts" },
  { id: "fuzz_typecheck", file: "fuzz_typecheck.ts", extraArgs: ["--mutants", "12000", "--seed", "4174196"] },
  { id: "fuzz_codegen", file: "fuzz_codegen.ts", extraArgs: ["--seed", "42", "--programs", "500"] },
  { id: "fuzz_codegen_nospecs", file: "fuzz_codegen.ts", extraArgs: ["--seed", "42", "--programs", "500", "--no-specs"] },
  {
    id: "diff_cache",
    file: "diff_cache.ts",
    extraCheck: (stdout) => {
      try {
        const j = JSON.parse(stdout.trim()) as {
          warmNoopMedianElapsedMs?: number;
          bodyEditMedianElapsedMs?: number;
        };
        if ((j.warmNoopMedianElapsedMs ?? 999) >= 15) {
          return `warmNoopMedianElapsedMs=${j.warmNoopMedianElapsedMs} >= 15`;
        }
        if ((j.bodyEditMedianElapsedMs ?? 999) >= 50) {
          return `bodyEditMedianElapsedMs=${j.bodyEditMedianElapsedMs} >= 50`;
        }
        return null;
      } catch (e) {
        return `invalid diff_cache JSON: ${String(e)}`;
      }
    },
  },
  { id: "diff_audit_cli", file: "diff_audit_cli.ts" },
];
