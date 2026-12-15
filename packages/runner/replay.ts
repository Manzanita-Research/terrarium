import { Effect } from "effect"
import { Scenario, canonical } from "../core/index.ts"
import type { World } from "../core/index.ts"
import type { Bundle, Actor } from "./types.ts"
import { invoke } from "./gateway.ts"
import { run } from "./run.ts"

export function checkEqual(name: string, expected: readonly unknown[], actual: readonly unknown[]) {
  for (let i = 0; i < Math.max(expected.length, actual.length); i++) {
    const a = canonical(expected[i]), b = canonical(actual[i])
    if (a !== b) throw new Error(`Replay diverged at ${name}[${i}]. Expected ${a?.slice(0, 360)}, got ${b?.slice(0, 360)}`)
  }
}

export function verifyReplay(expected: Bundle, actual: Bundle) {
  const domain = ({ tick, event, envelope: { at, ...envelope } }: Bundle["events"][number]) =>
    ({ tick, event, envelope })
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

export function recorded(bundle: Bundle): Actor {
  const byTick = new Map<number, Bundle["inputs"]>()
  for (const input of bundle.inputs) {
    if (input.source !== "actor" && input.source !== "implicit") continue
    if (!byTick.has(input.tick)) byTick.set(input.tick, [])
    byTick.get(input.tick)!.push(input)
  }
  return {
    name: bundle.episode.actor, config: bundle.episode.actorConfig, role: bundle.episode.role, recordedTurns: true,
    recordedEnd: bundle.episode, recordedWorld: bundle.trace,
    play: seat => Effect.gen(function* () {
      for (const input of byTick.get(seat.tick) ?? []) {
        yield* invoke(seat.client, input.command, input.input, input.commandId).pipe(
          Effect.catchCause(cause => Effect.die(new Error(
            `Replay diverged at inputs[${bundle.inputs.indexOf(input)}] (${input.command}, ${input.commandId}): ${String(cause)}`))),
        )
      }
    }),
  }
}

export function replay(world: World, bundle: Bundle) {
  return Effect.gen(function* () {
    if (world.name !== bundle.episode.world || world.version !== bundle.episode.version) {
      throw new Error("Replay requires the original world version")
    }
    if (["failed", "abandoned"].includes(bundle.episode.status)) {
      throw new Error("Partial episode has no settled terminal state. Inspect the last complete tick instead.")
    }
    const fresh = yield* run(Scenario(world, bundle.episode.scenario), recorded(bundle), { epoch: bundle.episode.epoch })
    verifyReplay(bundle, fresh)
    return fresh
  })
}
