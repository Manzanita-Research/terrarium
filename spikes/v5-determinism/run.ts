import assert from "node:assert/strict"
import * as Memory from "@alchemy.run/domain/InMemory"
import { Internals } from "@alchemy.run/domain/Model"
import type { StoredEvent } from "@alchemy.run/domain/Platform"
import { Effect, Layer, Schema } from "effect"
import { Account, Bank, Ledger, Post, mirror, posting } from "../bank.ts"

const Input = Schema.Struct({ ...posting, commandId: Schema.String })
const journal = [
  { id: "a", cents: 90, commandId: "first" }, { id: "a", cents: -20, commandId: "second" },
  { id: "b", cents: 20, commandId: "third" }, { id: "a", cents: 90, commandId: "first" },
]
function episode(epoch: number, tracing: boolean) {
  const { layer, control } = Memory.make({ manual: true, now: () => epoch })
  return Effect.gen(function* () {
    const accounts = yield* Account
    const ledger = yield* Ledger
    for (const { commandId, ...input } of Schema.decodeUnknownSync(Schema.Array(Input))(JSON.parse(JSON.stringify(journal)))) {
      yield* accounts.send(new Post(input), { commandId })
      yield* control.drain
    }
    assert.deepEqual([control.failures, control.deaths], [[], []])
    assert.deepEqual([yield* accounts.get("a"), yield* accounts.get("b"), yield* ledger.get("a"), yield* ledger.get("b")], [70,20,70,20])
    const { aggregates } = yield* Internals
    const rows: StoredEvent[] = []
    for (const { aggregate, id, index } of control.commits) {
      const events = aggregates.get(aggregate)?.events
      assert.ok(events)
      rows.push((yield* events(id))[index])
    }
    assert.equal(rows.length, 6)
    return rows
  }).pipe(Effect.provide(Bank.layer(mirror).pipe(Layer.provide(layer))),
    Effect.withTracerEnabled(tracing), Effect.runPromise)
}

for (const tracing of [true, false]) {
  const left = await episode(1000, tracing), right = await episode(2000, tracing)
  // Keep all other properties, including correlationId and the trace sampling bit.
  const canonical = ({ event, envelope: { at, trace, ...business } }: StoredEvent) =>
    ({ event, ...business, sampled: trace?.sampled })
  assert.deepEqual(left.map(canonical), right.map(canonical))
  const changed = (read: (row: StoredEvent) => unknown) =>
    left.filter((row, i) => read(row) !== read(right[i])).length
  const delta = {
    at: changed(r => r.envelope.at),
    traceId: changed(r => r.envelope.trace?.traceId),
    spanId: changed(r => r.envelope.trace?.spanId),
  }
  console.log({ tracing, matchingBusinessEvents: left.length, delta })
  if (tracing) console.log("command and cause", left.map(({ envelope: e }) => [e.commandId, e.correlationId]))
  const withoutTime = ({ envelope: { at, ...rest }, ...row }: StoredEvent) => ({ ...row, envelope: rest })
  if (tracing) assert.notDeepEqual(left.map(withoutTime), right.map(withoutTime))
  else assert.deepEqual(left.map(withoutTime), right.map(withoutTime))
  assert.deepEqual(delta, { at: 6, traceId: tracing ? 6 : 0, spanId: tracing ? 6 : 0 })
}
