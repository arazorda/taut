import { vDomain, type TautValue } from "../../phase0/0a-kernel/src/interpreter.ts";

// The frozen numeric constructors return the full TautValue union.
export function domainValue(module: string, name: string, inner: TautValue) {
  switch (inner.kind) {
    case "Int":
    case "Int32":
    case "BigInt":
    case "Decimal53":
    case "DecimalBig":
      return vDomain(module, name, inner);
    default:
      throw new TypeError(`Invalid domain fixture ${module}.${name} with ${inner.kind}`);
  }
}
