import { createHash } from "node:crypto"
import { canonical } from "../core/scenario.ts"
import type { Bundle } from "./types.ts"

const hash=(data:unknown)=>createHash("sha256").update(canonical(data)).digest("hex").slice(0,12)

/** One grouping rule for on-disk inventories and newly executed sweep cells.
 * Seed is a separate axis and must be restored to identify a reliability task. */
export function groupKeys(e:Bundle["episode"]) {
  const {seed:_,...scenario}=e.scenario
  return {
    scenarioKey:hash([e.world,e.version,scenario,e.oracleConfig]),
    actorKey:hash([e.actor,e.role,e.actorConfig]),
  }
}
