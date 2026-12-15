import { Effect } from "effect"
import { canonical } from "../core/index.ts"
import type { Actor, Bundle } from "./types.ts"
import { invoke } from "./gateway.ts"

export const domain = ({ tick, event, envelope: { at, ...envelope } }: Bundle["events"][number]) =>
  ({ tick, event, envelope })

export function checkEqual(name: string, expected: readonly unknown[], actual: readonly unknown[]) {
  for (let i = 0; i < Math.max(expected.length, actual.length); i++) {
    const a = canonical(expected[i]), b = canonical(actual[i])
    if (a !== b) throw new Error(`Replay diverged at ${name}[${i}]. Expected ${a?.slice(0, 360)}, got ${b?.slice(0, 360)}`)
  }
}

export function recorded(bundle: Bundle): Actor {
  const byTick = new Map<number, Bundle["inputs"]>()
  for (const input of bundle.inputs) {
    if (input.source !== "actor" && input.source !== "implicit") continue
    if (!byTick.has(input.tick)) byTick.set(input.tick, [])
    byTick.get(input.tick)!.push(input)
  }
  return {
    name: bundle.episode.actor, metadata: bundle.episode.actorMetadata, config: bundle.episode.actorConfig, role: bundle.episode.role, recordedTurns: true,
    recording: bundle, recordedEnd: bundle.episode, recordedWorld: bundle.trace,
    play: seat => Effect.gen(function* () {
      for (const input of byTick.get(seat.tick) ?? []) {
        if(bundle.episode.turnMode==="simultaneous" && input.role!==seat.role) continue
        yield* invoke(seat.client, input.command, input.input, input.commandId).pipe(
          Effect.catchCause(cause => Effect.die(new Error(
            `Replay diverged at inputs[${bundle.inputs.indexOf(input)}] (${input.command}, ${input.commandId}): ${String(cause)}`))),
        )
      }
    }),
  }
}
