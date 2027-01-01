import { inspect, isDeepStrictEqual } from "node:util";
import { check } from "./harness.ts";

/** Checks a whole value at once and prints the actual one when it differs. */
export function equal(actual: unknown, expected: unknown, message: string): void {
  check(isDeepStrictEqual(actual, expected), `${message}: got ${inspect(actual, { depth: 9, breakLength: 150 })}`);
}
