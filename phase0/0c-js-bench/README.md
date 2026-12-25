# Phase 0C — JS/TS Boundary Security & V8/JSC Performance Spike

## Mandatory Hostile Boundary Tests (Node V8 + Bun JSC)
1. Mutating `Proxy` getters & descriptor traps (relational invariants checked strictly on completed private copy).
2. Sparse JS arrays (`new Array(1)` rejected via `Object.hasOwn(arr, i)`).
3. Lone UTF-16 surrogates (`"\uD800"`) and boxed `new String` / `Proxy` `.isWellFormed` traps (`typeof s === "string"` guard).
4. `JSON.parse("9007199254740991.4")` precision truncation defeated by exact decimal strings / lexeme-preserving decode.
5. 32-object JS DAG (`2^32` nodes at depth 32) rejected cleanly by `250_000` node cap.
6. Copy-on-egress & deep-frozen snapshot immutability (`snap.items.sort()` throws `TypeError`, never mutating internal state or poisoning other subscribers).
7. Unconditional `then` field mangling & `Object.prototype.then` realm test.
8. Redaction of `Secret(a)` values & suggestions in `Schema.DecodeError`.

## Benchmark Baselines (Both Node V8 and Bun JSC)
- Hand-written **exact-arithmetic** validated JS
- Strict TypeScript + runtime validation
- Target: `≤ 2.0×` hand-written exact-arithmetic validated JS on realistic request workloads (cold startup, warm throughput, allocs, V8 `--trace-deopt`, min/gzip bytes).
