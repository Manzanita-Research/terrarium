import { createHash } from "node:crypto"
import { publicMetadata } from "../core/metadata.ts"
import type { World, ScenarioData } from "../core/index.ts"
import type { Actor } from "./types.ts"
import { canonical } from "../core/scenario.ts"
import type { Bundle } from "./types.ts"

const hash=(data:unknown)=>createHash("sha256").update(canonical(data)).digest("hex").slice(0,12)

export const descriptions = (world:World, actor:Actor) => ({
  ...world.metadata && {worldMetadata:world.metadata},
  ...actor.metadata && {actorMetadata:publicMetadata(actor.metadata)},
})

// Display copy can change without changing the experiment. Public parameter
// dimensions, like different cities or reasoning settings, must remain distinct.
export function experiment({metadata,...data}: ScenarioData) {
  return {...data,...metadata?.parameters && {parameters:metadata.parameters}}
}

/** One grouping rule for on-disk inventories and newly executed sweep cells.
 * Seed is a separate axis and must be restored to identify a reliability task. */
export function groupKeys(e:Bundle["episode"]) {
  const {seed:_,...scenario}=experiment(e.scenario)
  return {
    scenarioKey:hash([e.world,e.version,scenario,e.oracleConfig]),
    actorKey:hash([e.actor,e.role,e.actorConfig,...e.actorMetadata?.parameters?[e.actorMetadata.parameters]:[]]),
  }
}
