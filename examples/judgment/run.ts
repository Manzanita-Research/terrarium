import { Effect } from "effect"
import { replay, run } from "../../packages/index.ts"
import { stub } from "./helpdesk.ts"
import { plan, sender, TriageWorld } from "./world.ts"

const result = await Effect.runPromise(run(plan, sender, { oracles: { providers: { Triage: stub } } }))
const copy = await Effect.runPromise(replay(TriageWorld, JSON.parse(JSON.stringify(result))))
const decision = result.trace.find(t => t.kind === "oracle")!
console.log(JSON.stringify({
  mode: decision.mode, output: decision.output, command: result.inputs.find(i => i.source === "oracle"),
  replay: "matched", graded: copy.snapshots.at(-1)?.grader,
}, null, 2))
