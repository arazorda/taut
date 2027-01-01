/** `taut-prop`: generated values obey their schema, witnesses run first, and failures shrink the same way every time. */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { arbitraryFromSchema, attachPropSpec, type CompiledTautSchema, createRng, forAll,
  type SchemaDescriptor } from "../../packages/taut-prop/runtime/taut_prop.mjs";
import { assert, check, mkTmp, parseBin, run, writeFiles } from "./helpers/harness.ts";

const same = (name: string, got: unknown, want: unknown): void =>
  check(isDeepStrictEqual(got, want), `${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);

const small: SchemaDescriptor = { kind: "int", min: 1, max: 9 };
const isSmall = (v: unknown): boolean => Number.isInteger(v) && Number(v) >= 1 && Number(v) <= 9;
const fields = (v: unknown): Record<string, unknown> => v as Record<string, unknown>;
const generators: Array<[SchemaDescriptor, (value: unknown) => boolean]> = [
  [small, isSmall],
  [{ kind: "decimal53", scale: 2, min: -500, max: 500 }, (v) => /^-?\d+\.\d\d$/.test(String(v)) && Math.abs(Number(v)) <= 500],
  [{ kind: "text", minLen: 1, maxLen: 4 }, (v) => typeof v === "string" && [...v].length >= 1 && [...v].length <= 4],
  [{ kind: "bool" }, (v) => typeof v === "boolean"],
  [{ kind: "float64", min: -10, max: 10 }, (v) => typeof v === "number" && Math.abs(v) <= 10],
  [{ kind: "array", elem: small, maxLen: 6 }, (v) => Array.isArray(v) && v.length <= 6 && v.every(isSmall)],
  [{ kind: "option", inner: small, repr: "wire" }, (v) => v === null || isSmall(v)],
  [{ kind: "option", inner: small, repr: "taut" }, (v) => fields(v)._tag === 0 || (fields(v)._tag === 1 && isSmall(fields(v)._0))],
  [{ kind: "struct", fields: { lo: small, hi: small }, invariant: (v) => Number(v.lo) <= Number(v.hi) },
    (v) => isSmall(fields(v).lo) && isSmall(fields(v).hi) && Number(fields(v).lo) <= Number(fields(v).hi)],
  [{ kind: "adt", variants: [{ tag: "Empty", kind: "unit" }, { tag: "Leaf", value: small }] },
    (v) => v === "Empty" || fields(v).tag === "Empty" || isSmall(fields(v).Leaf ?? fields(v).value)],
];
for (const [schema, holds] of generators) {
  const rng = createRng(42);
  const arb = arbitraryFromSchema(schema);
  const values = Array.from({ length: 40 }, () => arb.generate(rng, 0));
  same(`${schema.kind} values outside the schema`, values.filter((v) => !holds(v)), []);
  check(new Set(values.map((v) => JSON.stringify(v))).size > 1, `${schema.kind} values vary`);
}

const upTo5000: SchemaDescriptor = { kind: "int", min: 0, max: 5000 };
const needle = forAll(upTo5000, (x) => x !== 1337, { numTrials: 50 });
same("random trials miss a single value", [needle.ok, needle.randomTrialsRun], [true, 50]);
const witnesses = [{ fnName: "other", model: { amount: 1 } }, { fnName: "discount", source: "z3", model: { amount: "1337" } }];
const seeded = forAll(upTo5000, (x) => x !== 1337, { z3Json: { witnesses }, fnName: "discount" });
same("the witness of this function runs first", [seeded.trialsRun, seeded.failure?.phase, seeded.failure?.witnessSource, seeded.failure?.shrunk],
  [1, "z3_witness", "z3", 1337]);

const failure = forAll(upTo5000, (x) => Number(x) < 1337, { seed: 2026, includeBoundaries: false }).failure;
same("seed 2026 on every engine", [failure?.phase, failure?.trialIndex, failure?.original, failure?.shrunk], ["random", 0, 2771, 1337]);
const sum = forAll({ kind: "array", elem: { kind: "int", min: 0, max: 100 }, maxLen: 15 },
  (values) => (values as number[]).reduce((a, b) => a + b, 0) < 50, { seed: 99 });
same("an array shrinks to one element", sum.failure?.shrunk, [50]);

const dir = mkTmp();
writeFiles(dir, {
  "taut.toml": '[package]\nname = "range"\nversion = "0.1.0"\n',
  "src/Range.tt": `module Range
realm shared

pub struct Range {
  lo: Int,
  hi: Int,
}
  invariant 0 <= self.lo && self.lo <= self.hi && self.hi <= 500

pub export fn schema() -> Schema(Range) = Range.schema
`,
});
const built = run(parseBin(), ["build", "--js", "--no-cache", dir, "--out", join(dir, "dist")]);
assert(built.status === 0, `build: ${built.stdout}${built.stderr}`);
interface Range { lo: number; hi: number }
const compiled: { schema(): { value: CompiledTautSchema<Range> } } = await import(pathToFileURL(join(dir, "dist/Range.mjs")).href);
const bound: SchemaDescriptor = { kind: "int", min: 0, max: 500 };
const range = attachPropSpec(compiled.schema().value, { kind: "struct", fields: { lo: bound, hi: bound } });
const ordered = forAll(range, (r) => 0 <= r.lo && r.lo <= r.hi && r.hi <= 500);
same("values of a compiled schema keep its invariant", [ordered.ok, ordered.randomTrialsRun], [true, 100]);
same("shrinking keeps the invariant", { ...forAll(range, (r) => r.hi - r.lo < 10).failure?.shrunk }, { lo: 0, hi: 10 });
