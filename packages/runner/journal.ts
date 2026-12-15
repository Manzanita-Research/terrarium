import { DateTime, Effect, Schema as S } from "effect"
import type { Control } from "@alchemy.run/domain/InMemory"
import type { World, SeedEvent } from "../core/index.ts"
import { json } from "../core/index.ts"
import type { Fact } from "./types.ts"

// Project the public envelope. Delivery order across streams is not commit order.
export function journal(world: World, control: Control, tick: () => number) {
  const events: Fact[] = []
  const pending = new Map<string, Fact>()
  const key = (stream: string, seq: number) => JSON.stringify([stream, seq])
  let cursor = 0
  const layer = world.History.toLayer(Effect.succeed(batch => Effect.sync(() => {
    for (const { event, envelope: e } of batch) {
      pending.set(key(e.stream, e.seq), {
        tick: tick(), event: json(event), envelope: { ...e, at: DateTime.toEpochMillis(e.at) },
      })
    }
  })))
  const drain = Effect.gen(function* () {
    yield* control.drain
    if (control.failures.length) return yield* Effect.die(control.failures[0])
    if (control.deaths.length) return yield* Effect.die(control.deaths[0].defect)
    while (cursor < control.commits.length) {
      const { aggregate, id, index } = control.commits[cursor++]
      const k = key(aggregate + "/" + id, index + 1)
      const fact = pending.get(k)
      if (!fact) return yield* Effect.die(new Error("Missing projected commit " + k))
      events.push(fact)
      pending.delete(k)
    }
  })
  function seed(given: readonly SeedEvent[]) {
    return Effect.gen(function* () {
      for (const [i, item] of given.entries()) {
        const agg = world.model.aggregates.find(a => a.aggregateName === item.aggregate)
        const raw = item.event
        const tag = raw && typeof raw === "object" && "_tag" in raw && raw._tag
        const type = agg?.definition.events.find(e => e.tag === tag)
        if (!agg || !type || ["Clock", "Episode", "TickMarker"].includes(item.aggregate)) {
          throw new Error(`Invalid starting fact ${i} for ${item.aggregate}`)
        }
        const event = S.decodeUnknownSync(type as unknown as S.Codec<unknown>)(raw)
        // Aggregate and event class are selected by the schema-checked scenario at runtime.
        const client = (yield* Effect.service(agg)) as {
          import(id: string, rows: { event: unknown, at: DateTime.Utc }[], options: { commandId: string }): Effect.Effect<unknown, unknown>
        }
        yield* client.import(item.id, [{ event, at: DateTime.makeUnsafe(item.at ?? world.startMs) }], { commandId: "seed/" + i })
        yield* drain
        if (pending.size !== 1) throw new Error("Expected one projected seed event at " + i)
        events.push(...pending.values())
        pending.clear()
      }
    })
  }
  return { events, layer, drain, seed }
}
