// Compatibility for callers of the original demo helpers. CLI commands load projects lazily.
export { worldFor, plansFor, oraclesFor, supplierFor } from "../../examples/catalog.ts"
export { localPrices } from "../local/catalog.ts"
export { integer, type Limits } from "./selection.ts"
