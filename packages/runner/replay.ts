import { Effect } from "effect"
import { Scenario } from "../core/index.ts"
import type { World } from "../core/index.ts"
import type { Bundle } from "./types.ts"
import { domain, checkEqual, recorded } from "./recording.ts"
export { checkEqual, recorded } from "./recording.ts"
import { run } from "./run.ts"

export function verifyReplay(expected: Bundle, actual: Bundle) {
  const limited = expected.episode.reason === "wall-time"
  const end = limited ? expected.snapshots.at(-1)?.eventCount : expected.events.length
  if (end === undefined) throw new Error("No settled snapshot before wall-time limit")
  const inputs = limited ? expected.inputs.filter(i => i.tick <= expected.episode.ticks && i.commandId !== "system/stop")
    : expected.inputs
  checkEqual("events", expected.events.slice(0, end).map(domain), actual.events.map(domain))
  checkEqual("inputs", inputs, actual.inputs)
  checkEqual("scores", expected.scores.curve, actual.scores.curve)
  checkEqual("snapshots", expected.snapshots, actual.snapshots)
  checkEqual("terminal", [expected.episode.status, expected.episode.reason, expected.scores.final],
    [actual.episode.status, actual.episode.reason, actual.scores.final])
}

export function replay(world: World, bundle: Bundle) {
  return Effect.gen(function* () {
    if (world.name !== bundle.episode.world || world.version !== bundle.episode.version) {
      throw new Error("Replay requires the original world version")
    }
    if (["failed", "abandoned", "suspended"].includes(bundle.episode.status)) {
      throw new Error("Partial episode has no settled terminal state. Inspect the last complete tick instead.")
    }
    const fresh = yield* run(Scenario(world, bundle.episode.scenario), recorded(bundle), { epoch: bundle.episode.epoch })
    verifyReplay(bundle, fresh)
    return fresh
  })
}
