#!/usr/bin/env python3
"""
Primary Evidence Corpus Audit for Taut's Verification Model.

Read-only analysis over Taut's `.tt` sources (`std/`, `packages/`, `examples/`, `eval/`),
package JS runtimes (`packages/*/runtime/*.mjs`), and optionally `tautc verify --json`
reports to produce exact, reproducible measurements for Section 1 of the review.

Usage:
  python3 research/verification-review/neon/scripts/audit_corpus.py [--tautc /path/to/tautc] [--out /path/to/report.json]
"""

import argparse
import glob
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from collections import Counter, defaultdict

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../../.."))
SOURCE_ROOTS = ["std", "packages", "examples", "eval"]


def collect_tt_files():
    files = []
    for root in SOURCE_ROOTS:
        abs_root = os.path.join(REPO_ROOT, root)
        if not os.path.isdir(abs_root):
            continue
        for dirpath, _, filenames in os.walk(abs_root):
            for f in sorted(filenames):
                if f.endswith(".tt"):
                    files.append(os.path.relpath(os.path.join(dirpath, f), REPO_ROOT))
    return sorted(files)


def normalize_tokens(text):
    # Strip comments and tokenize identifiers/operators/literals for similarity scoring
    lines = [l for l in text.splitlines() if not l.lstrip().startswith("--")]
    s = "\n".join(lines)
    toks = re.findall(r'"[^"]*"|[A-Za-z_][A-Za-z0-9_]*|\d+(?:_\d+)*(?:\.\d+d?)?|==|!=|<=|>=|&&|\|\||=>|->|\.\.|[^\s]', s)
    return toks


def jaccard_multiset(t1, t2):
    if not t1 and not t2:
        return 1.0
    if not t1 or not t2:
        return 0.0
    c1, c2 = Counter(t1), Counter(t2)
    inter = sum((c1 & c2).values())
    union = sum((c1 | c2).values())
    return inter / union if union else 0.0


def analyze_tt_file(rel_path):
    abs_path = os.path.join(REPO_ROOT, rel_path)
    with open(abs_path, "r", encoding="utf-8") as fh:
        raw = fh.read()
    lines = raw.splitlines()
    non_empty = [l for l in lines if l.strip()]
    code_lines = [l for l in lines if l.strip() and not l.lstrip().startswith("--")]

    m_mod = re.search(r"^module\s+([A-Za-z0-9_.]+)", raw, re.M)
    m_lvl = re.search(r"^level\s+(L[0-3])", raw, re.M)
    m_rlm = re.search(r"^realm\s+(\w+)", raw, re.M)
    mod_name = m_mod.group(1) if m_mod else rel_path
    level = m_lvl.group(1) if m_lvl else "NONE"
    realm = m_rlm.group(1) if m_rlm else "NONE"

    # Count structural declarations
    num_domains = len(re.findall(r"^(?:pub\s+)?domain\s+", raw, re.M))
    num_opaques = len(re.findall(r"^(?:pub\s+)?opaque\s+type\s+", raw, re.M))
    num_structs = len(re.findall(r"^(?:pub\s+)?struct\s+", raw, re.M))
    num_adts = len(re.findall(r"^(?:pub\s+)?type\s+", raw, re.M))
    num_errors = len(re.findall(r"^(?:pub\s+)?error\s+", raw, re.M))
    num_machines = len(re.findall(r"^(?:pub\s+)?(?:export\s+)?machine\s+", raw, re.M))
    num_invariants = len(re.findall(r"^\s+invariant\s+", raw, re.M))
    num_fold_invariants = len(re.findall(r"\binvariant\s*\(", raw))
    num_use_lemma = len(re.findall(r"\buse_lemma\s*\(", raw))
    num_assumes = len(re.findall(r"\bassume\b", raw))

    # Extract function / view / foreign fn declarations
    decl_re = re.compile(
        r"^(?:@[a-zA-Z_]+(?:\([^)]*\))?\s*\n)*(?:pub\s+)?(?:export\s+)?(?:async\s+)?(?:remote\s+)?(?:proof\s+|spec\s+)?(?:fn|view|foreign\s+fn)\s+([a-zA-Z0-9_.\-]+)",
        re.M,
    )
    matches = list(decl_re.finditer(raw))
    fns = []
    for i, m in enumerate(matches):
        start = m.start()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(raw)
        chunk = raw[start:end]
        # Trim at next top-level non-fn decl
        m_next = re.search(
            r"\n(?:@[a-zA-Z_]+(?:\([^)]*\))?\s*\n)*(?:pub\s+)?(?:export\s+)?(?:opaque\s+)?(?:type|struct|error|domain|machine|app|auth|cap|layer|test|simulate|check|foreign\s+npm)\s+",
            chunk[10:],
        )
        if m_next:
            chunk = chunk[: 10 + m_next.start()]

        prefix = chunk[: m.end() - start]
        name = m.group(1)
        is_complete = "@complete" in prefix
        is_transparent = "@transparent" in prefix
        is_proof = bool(re.search(r"\bproof\s+fn\b", prefix))
        is_spec = bool(re.search(r"\bspec\s+fn\b", prefix))
        is_view = bool(re.search(r"\bview\s+", prefix))
        is_foreign = bool(re.search(r"\bforeign\s+fn\b", prefix))
        is_pub = bool(re.search(r"\bpub\s+", prefix))
        is_export = bool(re.search(r"\bexport\s+", prefix))

        eq_m = re.search(r"^=\s*", chunk, re.M)
        if eq_m:
            header = chunk[: eq_m.start()]
            body = chunk[eq_m.end() :]
        else:
            header = chunk
            body = ""

        req_lines, ens_lines, dec_lines = [], [], []
        mode = None
        for hl in header.splitlines():
            s = hl.strip()
            if not s or s.startswith("--"):
                continue
            if s.startswith("requires "):
                mode = "req"
            elif s.startswith("ensures "):
                mode = "ens"
            elif s.startswith("decreases "):
                mode = "dec"
            elif s.startswith(("fails ", "uses ", "pub ", "fn ", "proof ", "spec ", "@", "unspecified ")):
                mode = None
            if mode == "req":
                req_lines.append(s)
            elif mode == "ens":
                ens_lines.append(s)
            elif mode == "dec":
                dec_lines.append(s)

        body_code_lines = [l for l in body.splitlines() if l.strip() and not l.lstrip().startswith("--")]
        body_text = " ".join(l.strip() for l in body_code_lines)
        ens_text = "\n".join(ens_lines)

        is_const_bool = body_text in ("false", "true")
        is_identity = (not is_const_bool) and bool(re.match(r"^[a-z_][a-z0-9_]*$", body_text))
        is_const_ctor = bool(re.match(r"^[A-Z][A-Za-z0-9_.]*(?:\s*\{[^}]*\})?$", body_text))
        uses_match_outcome = "match outcome" in ens_text
        uses_outcome_eq = bool(re.search(r"\bensures\s+outcome\s*==", ens_text))

        # Compute token overlap between ensures RHS (stripped of match outcome boilerplate) and body
        ens_stripped = re.sub(r"\bensures\b|\bmatch\s+outcome\b|\bFail\(_\)\s*=>\s*(?:false|true),?|\bOk\([a-zA-Z0-9_, ()]+\)\s*=>", "", ens_text)
        sim = jaccard_multiset(normalize_tokens(ens_stripped), normalize_tokens(body)) if ens_lines and body_code_lines else 0.0

        fns.append(
            {
                "file": rel_path,
                "module": mod_name,
                "root": rel_path.split(os.sep)[0],
                "level": level,
                "realm": realm,
                "name": name,
                "is_pub": is_pub,
                "is_export": is_export,
                "complete": is_complete,
                "transparent": is_transparent,
                "proof": is_proof,
                "spec": is_spec,
                "view": is_view,
                "foreign": is_foreign,
                "req_lines": len(req_lines),
                "ens_lines": len(ens_lines),
                "dec_lines": len(dec_lines),
                "body_lines": len(body_code_lines),
                "is_const_bool": is_const_bool,
                "is_identity": is_identity,
                "is_const_ctor": is_const_ctor,
                "uses_match_outcome": uses_match_outcome,
                "uses_outcome_eq": uses_outcome_eq,
                "ens_body_jaccard": round(sim, 3),
                "body_preview": body_text[:100],
            }
        )

    return {
        "file": rel_path,
        "module": mod_name,
        "root": rel_path.split(os.sep)[0],
        "level": level,
        "realm": realm,
        "total_lines": len(lines),
        "code_lines": len(code_lines),
        "domains": num_domains,
        "opaques": num_opaques,
        "structs": num_structs,
        "adts": num_adts,
        "errors": num_errors,
        "machines": num_machines,
        "invariants": num_invariants,
        "fold_invariants": num_fold_invariants,
        "use_lemma": num_use_lemma,
        "assumes": num_assumes,
        "fns": fns,
    }


def audit_package_runtimes():
    runtimes = []
    pattern = os.path.join(REPO_ROOT, "packages", "*", "runtime", "*.mjs")
    for abs_path in sorted(glob.glob(pattern)):
        rel = os.path.relpath(abs_path, REPO_ROOT)
        pkg = rel.split(os.sep)[1]
        with open(abs_path, "r", encoding="utf-8") as fh:
            txt = fh.read()
        imports = re.findall(r"^\s*import\s+[^\n;]+", txt, re.M)
        imports_taut_compiled = any(
            re.search(r"dist/|_internal/|[A-Z][a-zA-Z0-9]*\.[A-Z][a-zA-Z0-9]*\.mjs", imp)
            for imp in imports
        )
        # Check if any .tt in the same package binds this runtime via `foreign npm`
        pkg_tt_files = glob.glob(os.path.join(REPO_ROOT, "packages", pkg, "src", "**", "*.tt"), recursive=True)
        base_js = os.path.basename(abs_path)
        bound_by_foreign = []
        l3_mods = []
        for ttf in sorted(pkg_tt_files):
            tt_txt = open(ttf, "r", encoding="utf-8").read()
            if base_js in tt_txt and "foreign npm" in tt_txt:
                bound_by_foreign.append(os.path.relpath(ttf, REPO_ROOT))
            if re.search(r"^level\s+L3", tt_txt, re.M):
                l3_mods.append(os.path.relpath(ttf, REPO_ROOT))
        runtimes.append(
            {
                "runtime_file": rel,
                "package": pkg,
                "lines": len(txt.splitlines()),
                "imports": [i.strip() for i in imports],
                "imports_compiled_tt_policy": imports_taut_compiled,
                "bound_by_tt_foreign_npm": bound_by_foreign,
                "package_l3_modules": l3_mods,
            }
        )
    return runtimes


def run_verify_on_cases(tautc_bin):
    cases = [
        ("taut-ui-kit", "packages/taut-ui-kit"),
        ("taut-money", "packages/taut-money"),
        ("taut-otel", "packages/taut-otel"),
        ("checkout", "examples/checkout"),
    ]
    results = {}
    std_dir = os.path.join(REPO_ROOT, "std")
    for label, rel in cases:
        t0 = time.perf_counter()
        proc = subprocess.run(
            [tautc_bin, "--std-dir", std_dir, "verify", "--ci", "--no-cache", "--json", os.path.join(REPO_ROOT, rel)],
            capture_output=True,
            text=True,
        )
        dt_ms = round((time.perf_counter() - t0) * 1000, 1)
        if proc.returncode != 0:
            results[label] = {"error": proc.stderr[:500], "wall_ms": dt_ms, "exit": proc.returncode}
            continue
        data = json.loads(proc.stdout)
        mod_summaries = []
        for m in data.get("modules", []):
            fns = m.get("functions", [])
            mod_summaries.append(
                {
                    "module": m["module"],
                    "level": m["level"],
                    "allProved": m["allProved"],
                    "fn_count": len(fns),
                    "vc_count": sum(len(f.get("vcs", [])) for f in fns),
                    "complete_count": sum(1 for f in fns if f.get("determinacy", {}).get("status") == "Complete"),
                    "underdetermined_count": sum(1 for f in fns if f.get("determinacy", {}).get("status") == "Underdetermined"),
                    "unchecked_det_count": sum(1 for f in fns if f.get("determinacy", {}).get("status") == "Unchecked"),
                    "spec_mirrors_body_flagged": sum(1 for f in fns if f.get("specMirrorsBody", {}).get("mirrorsBody")),
                }
            )
        results[label] = {
            "exit": proc.returncode,
            "wall_ms": dt_ms,
            "allProved": data.get("allProved"),
            "modules": mod_summaries,
        }
    return results


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tautc", default=None, help="Path to tautc binary for live verify measurements")
    ap.add_argument("--out", default=None, help="Optional JSON output path")
    args = ap.parse_args()

    tt_files = collect_tt_files()
    file_reports = [analyze_tt_file(p) for p in tt_files]
    all_fns = [fn for fr in file_reports for fn in fr["fns"]]

    level_dist = Counter(fr["level"] for fr in file_reports)
    realm_dist = Counter(fr["realm"] for fr in file_reports)
    by_root = defaultdict(lambda: Counter())
    for fr in file_reports:
        r = fr["root"]
        by_root[r]["files"] += 1
        by_root[r][fr["level"]] += 1
        by_root[r]["code_lines"] += fr["code_lines"]

    l3_fns = [f for f in all_fns if f["level"] == "L3" and not f["view"] and not f["foreign"]]
    l3_with_ens = [f for f in l3_fns if f["ens_lines"] > 0]
    l3_non_proof = [f for f in l3_fns if not f["proof"] and not f["spec"]]

    summary = {
        "total_tt_files": len(tt_files),
        "level_distribution": dict(level_dist),
        "realm_distribution": dict(realm_dist),
        "by_root": {k: dict(v) for k, v in by_root.items()},
        "l3_function_metrics": {
            "total_l3_fns": len(l3_fns),
            "l3_regular_fns": len(l3_non_proof),
            "l3_proof_fns": sum(1 for f in l3_fns if f["proof"]),
            "l3_spec_fns": sum(1 for f in l3_fns if f["spec"]),
            "with_complete_attr": sum(1 for f in l3_fns if f["complete"]),
            "with_transparent_attr": sum(1 for f in l3_fns if f["transparent"]),
            "with_ensures": len(l3_with_ens),
            "total_requires_lines": sum(f["req_lines"] for f in l3_fns),
            "total_ensures_lines": sum(f["ens_lines"] for f in l3_fns),
            "total_body_lines": sum(f["body_lines"] for f in l3_fns),
            "ensures_to_body_line_ratio": round(
                sum(f["ens_lines"] for f in l3_fns) / max(1, sum(f["body_lines"] for f in l3_fns)), 3
            ),
            "ens_ge_body_count": sum(1 for f in l3_with_ens if f["ens_lines"] >= f["body_lines"]),
            "ens_ge_body_pct": round(
                100.0 * sum(1 for f in l3_with_ens if f["ens_lines"] >= f["body_lines"]) / max(1, len(l3_with_ens)), 1
            ),
            "match_outcome_style_count": sum(1 for f in l3_with_ens if f["uses_match_outcome"]),
            "outcome_eq_style_count": sum(1 for f in l3_with_ens if f["uses_outcome_eq"]),
            "high_token_overlap_ge_0_6": sum(1 for f in l3_with_ens if f["ens_body_jaccard"] >= 0.6),
            "high_token_overlap_ge_0_8": sum(1 for f in l3_with_ens if f["ens_body_jaccard"] >= 0.8),
            "const_bool_proved_fns": [
                {"file": f["file"], "name": f["name"], "body": f["body_preview"], "ens_lines": f["ens_lines"]}
                for f in l3_with_ens
                if f["is_const_bool"]
            ],
            "identity_proved_fns": [
                {"file": f["file"], "name": f["name"], "body": f["body_preview"], "ens_lines": f["ens_lines"]}
                for f in l3_with_ens
                if f["is_identity"]
            ],
            "one_line_ctor_proved_count": sum(1 for f in l3_with_ens if f["is_const_ctor"]),
        },
        "package_runtimes": audit_package_runtimes(),
    }

    # Detailed metrics for our 5 deep-dive case files
    focus_files = [
        "packages/taut-ui-kit/src/UiKit/Popover.tt",
        "packages/taut-money/src/Money/Allocate.tt",
        "examples/checkout/src/Checkout/Domain.tt",
        "examples/checkout/src/Checkout/Pricing.tt",
        "examples/checkout/src/Checkout/Payment.tt",
        "packages/taut-otel/src/Otel/Policy.tt",
        "packages/taut-otel/src/Otel/Client.tt",
        "std/Std/RateLimiter.tt",
        "std/Std/CircuitBreaker.tt",
    ]
    focus = {}
    for fr in file_reports:
        if fr["file"] in focus_files:
            fns = [f for f in fr["fns"] if not f["view"] and not f["foreign"]]
            focus[fr["file"]] = {
                "module": fr["module"],
                "level": fr["level"],
                "realm": fr["realm"],
                "total_lines": fr["total_lines"],
                "code_lines": fr["code_lines"],
                "domains": fr["domains"],
                "opaques": fr["opaques"],
                "structs": fr["structs"],
                "invariants": fr["invariants"],
                "fold_invariants": fr["fold_invariants"],
                "use_lemma": fr["use_lemma"],
                "fn_count": len(fns),
                "complete_count": sum(1 for f in fns if f["complete"]),
                "proof_fn_count": sum(1 for f in fns if f["proof"]),
                "spec_fn_count": sum(1 for f in fns if f["spec"]),
                "req_lines": sum(f["req_lines"] for f in fns),
                "ens_lines": sum(f["ens_lines"] for f in fns),
                "body_lines": sum(f["body_lines"] for f in fns),
                "high_overlap_ge_0_6": sum(1 for f in fns if f["ens_body_jaccard"] >= 0.6),
                "functions": [
                    {
                        "name": f["name"],
                        "complete": f["complete"],
                        "proof": f["proof"],
                        "spec": f["spec"],
                        "req_lines": f["req_lines"],
                        "ens_lines": f["ens_lines"],
                        "body_lines": f["body_lines"],
                        "jaccard": f["ens_body_jaccard"],
                        "const_bool": f["is_const_bool"],
                        "identity": f["is_identity"],
                        "const_ctor": f["is_const_ctor"],
                    }
                    for f in fns
                ],
            }
    summary["focus_cases"] = focus

    if args.tautc:
        summary["live_verify"] = run_verify_on_cases(args.tautc)

    if args.out:
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as fh:
            json.dump(summary, fh, indent=2)

    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
