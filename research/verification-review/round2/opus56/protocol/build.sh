#!/usr/bin/env bash
# Builds the pinned checkout app for protocol/explore.mjs. Usage: build.sh <out dir>   TAUTC, TAUT_STD_DIR must be set.
# Only visibility is changed: four private App functions are exported in a temporary copy.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../../../../.." && pwd); out=$1; tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
git -C "$repo" archive 464088f examples/checkout | tar -x -C "$tmp"
src=$tmp/examples/checkout/src/Checkout
sed -E -i.bak 's/^fn (wire_to_server_msg|boot_state_from_wire|on_app_ui|on_app_server)\(/pub export fn \1(/' "$src/App.tt"; rm "$src/App.tt.bak"
[ "${2:-}" = "wrong-key" ] && python3 - "$src/Server.tt" <<'P'
# An implementation slip: an existing attempt is answered with the caller's key instead of the stored one.
import sys; p=sys.argv[1]; t=open(p).read(); a="canonical_op_key: att.op_key"; assert t.count(a)>=1
i=t.index(a); open(p,"w").write(t[:i]+"canonical_op_key: op_key"+t[i+len(a):])
P
"$TAUTC" --std-dir "$TAUT_STD_DIR" build --js --no-cache --out "$out" "$tmp/examples/checkout" >/dev/null
