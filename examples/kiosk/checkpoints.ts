import { Effect } from "effect"
import { fork, run, Scenario, verifyReplay, World, type Bundle } from "../../packages/index.ts"
import { definition, greedy, kiosk } from "./world.ts"

let phases = 0
const world = World({ ...definition, phases: [...definition.phases, {
  name: "Count", run: () => Effect.sync(() => { phases++ }),
}] })
const parent = await Effect.runPromise(run(Scenario(world,kiosk().data),greedy))
const at = { tick: 180 }
const jobs = [false,true,true,false]
const rows = []
for (const enabled of jobs) {
  phases = 0
  let atHandoff = -1
  const actor = { ...greedy, create() { atHandoff = phases; return greedy } }
  const start = performance.now()
  const child: Bundle = await Effect.runPromise(fork(parent,{actor,at,checkpoint:enabled?undefined:false}))
  const ms = Math.round(performance.now()-start)
  verifyReplay(parent,child)
  const info = child.episode.parent!
  if (info.restored!==(enabled?"checkpoint":"journal") || atHandoff!==(enabled?5:180)) {
    throw new Error("Expected 5 checkpoint catch-up phases or 180 journal phases")
  }
  rows.push({path:info.restored,checkpoint:info.checkpointTick,at:at.tick,
    phasesBeforeActor:atHandoff,events:child.events.length,ms,matched:true})
}
console.log(JSON.stringify({world:world.name,days:parent.episode.ticks,score:parent.scores.final,rows},null,2))
