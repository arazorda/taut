#!/usr/bin/env bash
# From this directory, set TAUTC to an absolute path to the native compiler.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/../.."
tmp=$(mktemp -d "${TMPDIR:-/tmp}/taut-replies.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
git archive 464088f24fc444c5b9a942922d546efc37a22b6b std examples/checkout | tar -x -C "$tmp"
cd "$tmp"
# Expose the actual functions in the scratch build. Keep the module and bodies intact.
sed -E 's/^fn (wire_to_server_msg|boot_state_from_wire|on_app_ui|on_app_server)\(/pub export fn \1(/' examples/checkout/src/Checkout/App.tt > exported.tt
mv exported.tt examples/checkout/src/Checkout/App.tt
"${TAUTC:-tautc}" --std-dir "$tmp/std" build --js --no-cache --out "$tmp/js" examples/checkout >&2
cp "$here/replay-replies.mjs" .
node replay-replies.mjs > node.jsonl
bun replay-replies.mjs > bun.jsonl
cmp node.jsonl bun.jsonl
cat node.jsonl
python3 "$here/check-replies.py"
