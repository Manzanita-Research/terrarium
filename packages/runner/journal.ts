import { DateTime, Effect, Schema as S } from "effect"
import type { Control } from "@alchemy.run/domain/InMemory"
import type { World, SeedEvent } from "../core/index.ts"
import { canonical, json, startingFact } from "../core/index.ts"
import type { Fact } from "./types.ts"

// Project the public envelope. Delivery order across streams is not commit order.
export type JournalControl=Pick<Control,"drain"|"failures"|"deaths"|"commits"> | {drain:Effect.Effect<void>}
export function journal(world: World, control: JournalControl, tick: () => number) {
  const events: Fact[] = []
  const pending = new Map<string, Fact>()
  const key = (stream: string, seq: number) => JSON.stringify([stream, seq])
  let cursor = 0
  const versions = new Map<string,number>()
  let redelivered = false
  const layer = world.History.toLayer(Effect.succeed(batch => Effect.sync(() => {
    for (const { event, envelope: e } of batch) {
      if (!("commits" in control) && pending.has(key(e.stream, e.seq))) redelivered = true
      pending.set(key(e.stream, e.seq), {
        tick: tick(), event: json(event), envelope: { ...e, at: DateTime.toEpochMillis(e.at) },
      })
    }
  })))
  const drain = Effect.gen(function* () {
    yield* control.drain
    // A durable segment drains its projection after each individual command.
    // The narrow single-writer host admits one stream per command.
    if (!("commits" in control)) {
      if(new Set(Array.from(pending.values(),r=>r.envelope.stream)).size>1) {
        throw Error("A durable command crossed streams without commit order evidence")
      }
      if (redelivered) throw Error("Duplicate projection within a durable command")
      events.push(...pending.values())
      pending.clear()
      // Includes the saved prefix on the first drain after a cold start.
      while (cursor < events.length) {
        const {stream, seq} = events[cursor++].envelope
        const next = (versions.get(stream) ?? 0) + 1
        if (seq !== next) throw Error("Expected durable sequence " + next + " in " + stream + ", got " + seq)
        versions.set(stream, seq)
      }
      return
    }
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
      const versions = new Map<string, number>()
      for (const [i, item] of given.entries()) {
        const { agg, event } = startingFact(world, item, i)
        // Aggregate and event class are selected by the schema-checked scenario at runtime.
        const client = (yield* Effect.service(agg)) as {
          import(id: string, rows: { event: unknown, at: DateTime.Utc }[], options: { commandId: string, expectedVersion: number }): Effect.Effect<unknown, unknown>
        }
        const stream = item.aggregate + "/" + item.id
        const expectedVersion = versions.get(stream) ?? 0
        yield* client.import(item.id, [{ event, at: DateTime.makeUnsafe(item.at ?? world.startMs) }], {
          commandId: "seed/" + i, expectedVersion,
        })
        versions.set(stream, expectedVersion + 1)
        if("commits" in control) yield* drain
        else yield* control.drain
        if (pending.size !== 1) throw new Error("Expected one projected seed event at " + i)
        events.push(...pending.values())
        pending.clear()
      }
    })
  }
  // Domain imports rebuild aggregate receipts and projections, but deliberately
  // do not re-fire policies. Keep the source's causal IDs once projection matches.
  function restore(rows: readonly Fact[]) {
    return Effect.gen(function* () {
      for (let i = 0; i < rows.length;) {
        const { stream, id, commandId, seq } = rows[i].envelope
        const agg = world.model.aggregates.find(a => a.aggregateName + "/" + id === stream)
        if (!agg) throw new Error("Unknown stream " + stream)
        const batch: Array<{ event: unknown, at: DateTime.Utc }> = []
        while (rows[i]?.envelope.stream === stream && rows[i].envelope.commandId === commandId) {
          const { event, envelope: { at } } = rows[i++]
          const tag = event && typeof event === "object" && "_tag" in event && event._tag
          const schema = agg.definition.events.find(e => e.tag === tag)
          if (!schema) throw new Error("Unknown checkpoint event in " + stream)
          batch.push({ event: S.decodeUnknownSync(schema as unknown as S.Codec<unknown>)(event), at: DateTime.makeUnsafe(at) })
        }
        const client = (yield* Effect.service(agg)) as {
          import(id: string, items: typeof batch, options: { commandId: string, expectedVersion: number }): Effect.Effect<unknown, unknown>
        }
        yield* client.import(id, batch, { commandId, expectedVersion: seq - 1 })
        // A single final drain can reorder streams in a shared view. Apply
        // each imported commit in journal order before importing the next.
        yield* drain
      }
      if (events.length || pending.size !== rows.length) throw new Error("Incomplete checkpoint import")
      const comparable = ({ event, envelope: { correlationId, ...rest } }: Fact) => canonical([event, rest])
      for (const row of rows) {
        const projected = pending.get(key(row.envelope.stream, row.envelope.seq))
        if (!projected || comparable(projected) !== comparable(row)) throw new Error("Checkpoint projection differs")
        events.push(row)
      }
      pending.clear()
    })
  }
  return { events, layer, drain, seed, restore }
}
