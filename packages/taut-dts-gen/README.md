# `taut-dts-gen`

Zero-dependency Tier-2 CLI & library for generating strict, zero-`any` TypeScript `.d.ts` declaration files directly from Taut `.tt` source modules.

## Features

- Parses `pub struct`, `pub type` (sum ADTs, aliases, record types), `pub error`, `pub opaque type` / `pub domain`, `pub fn` / `pub export fn`, and `schema` declarations.
- Emits strict TypeScript matching Taut's JS runtime ABI:
  - Discriminated unions with `{ readonly tag: "..." }` (unit, single-tuple `value`, multi-tuple `values`, record fields with `tag` escaped as `$$tag`)
  - `number` (Int53 runtime ABI, default) or `bigint` (`--int-mode bigint`) for `Int`, `bigint` for `BigInt`
  - `Uint8Array` for `Bytes`
  - `readonly` fields and `readonly` arrays/tuples everywhere
  - `Promise<...>` for `uses { Async }` functions
  - `TautOutcome<T, E>` (`{ readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E }`) and `TautSchema<T>`
- Zero `any`, zero npm dependencies, verifiable with `tsc --noEmit --strict`.

## Usage

```bash
node packages/taut-dts-gen/bin/taut_dts_gen.mjs path/to/Module.tt --out path/to/Module.d.ts
node packages/taut-dts-gen/bin/taut_dts_gen.mjs path/to/Module.tt --int-mode bigint
```
