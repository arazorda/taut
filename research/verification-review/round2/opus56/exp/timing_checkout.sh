#!/usr/bin/env bash
# Verify time for the shipped checkout project: cold, unchanged, and after adding one unrelated function to one module.
# Each edit starts from a freshly filled cache. Usage: timing_checkout.sh <a snapshot of the repo>   TAUTC, TAUT_STD_DIR must be set.
set -euo pipefail
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT; cp -r "$1/examples/checkout/src" "$1/examples/checkout/taut.toml" "$t/"
v() { python3 - "$1" "$t" "$2" <<'P'
import json,os,subprocess,sys,time
label,d,cache=sys.argv[1:]; a=time.time(); r=subprocess.run([os.environ["TAUTC"],"verify","--json","--std-dir",os.environ["TAUT_STD_DIR"],*(["--cache-dir",cache] if cache!="none" else ["--no-cache"]),d],capture_output=True,text=True,stdin=subprocess.DEVNULL); ms=round(1000*(time.time()-a)); j=json.loads(r.stdout); assert j["modules"], r.stdout
bad=[m["module"]+"."+f["fnName"] for m in j["modules"] for f in m["functions"] if f["status"]!="Proved"]
print(json.dumps({"case":label,"ms":ms,"reused":j["cache_hits"],"rechecked":j["cache_misses"],"modules":len(j["modules"]),"not proved":len(bad)}))
P
}
v cold none; v cold none; v cold none
for m in Payment App Server Domain View Pricing; do f="$t/src/Checkout/$m.tt"; cp "$f" "$t/keep"; v "(fill)" "$t/c_$m" >/dev/null; [ $m = Payment ] && v "nothing changed" "$t/c_$m"
  printf '\npub fn touched_1() -> Int = 1\n' >> "$f"; v "one function added to $m" "$t/c_$m"; cp "$t/keep" "$f"; done
