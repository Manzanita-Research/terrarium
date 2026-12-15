import assert from "node:assert/strict"
import * as D from "@alchemy.run/domain"
import * as Memory from "@alchemy.run/domain/InMemory"
import { Internals } from "@alchemy.run/domain/Model"
import { DateTime, Effect, Layer, Option, Schema } from "effect"
import { Account, Ledger, Balance, Mirror, mirror, Post, Posted, Booked } from "../bank.ts"

class History extends D.Projection("History", {
  from: [Account, Ledger], on: [Posted, Booked], key: Schema.String,
  keyOf: { Posted: () => "all", Booked: () => "all" },
}) {}
class Bank extends D.Model("Bank", {
  aggregates: [Account, Ledger], views: [Balance], policies: [Mirror], projections: [History],
}) {}
const Row = Schema.Struct({
  event: Schema.Union([Posted, Booked]),
  envelope: Schema.Struct({ id: Schema.String, stream: Schema.String, seq: Schema.Int,
    commandId: Schema.String, correlationId: Schema.String, at: Schema.Int }),
})
type Row = typeof Row.Type
const byStream = (rows: Row[]) => rows.toSorted((a,b) =>
  a.envelope.stream.localeCompare(b.envelope.stream) || a.envelope.seq - b.envelope.seq)

function episode(history?: Row[]) {
  const { layer, control } = Memory.make({ manual: true })
  const rows = new Map<string, Row>()
  const capture = History.toLayer(Effect.succeed(batch => Effect.sync(() => {
    for (const { event, envelope: e } of batch) {
      rows.set(e.stream + ":" + e.seq, { event, envelope: { ...e, at: DateTime.toEpochMillis(e.at) } })
    }
  })))
  return Effect.gen(function* () {
    const accounts = yield* Account
    const ledger = yield* Ledger
    const balance = yield* Balance
    if (!history) {
      for (const [i, cents] of [100, -25].entries()) {
        yield* accounts.send(new Post({ id: "a", cents }), { commandId: "post-" + i })
        yield* control.drain
      }
    } else {
      // One event per command here. Keep the original command id and commit time.
      for (const { event, envelope: e } of history) {
        const options = { commandId: e.commandId, expectedVersion: e.seq - 1 }
        const at = DateTime.makeUnsafe(e.at)
        if (event._tag === "Posted") yield* accounts.import(e.id, [{ event, at }], options)
        else yield* ledger.import(e.id, [{ event, at }], options)
        yield* control.drain
      }
    }
    assert.deepEqual([control.failures, control.deaths], [[], []])
    const state = [yield* accounts.get("a"), yield* ledger.get("a"),
      Option.getOrThrow(yield* balance.get(Account.ref("a"))).cents]
    // Diagnostics only. Cross-check the public projection against each in-memory store.
    const { aggregates } = yield* Internals
    const raw: Row[] = []
    for (const name of ["Account", "Ledger"]) {
      const read = aggregates.get(name)?.events
      assert.ok(read)
      raw.push(...Schema.decodeUnknownSync(Schema.Array(Row))(yield* read("a")))
    }
    const log = byStream([...rows.values()])
    assert.deepEqual(log, byStream(raw))
    assert.equal(log.length, 4)
    assert.equal(control.commits.length, history ? 0 : 4)
    console.log(history ? "import" : "original", { state, rows: log.length, commandEvents: control.commits.length })
    return { state, log }
  }).pipe(Effect.provide(Bank.layer(Layer.merge(mirror, capture)).pipe(Layer.provide(layer))), Effect.runPromise)
}

const before = await episode()
const wire = JSON.stringify(before.log)
const after = await episode([...Schema.decodeUnknownSync(Schema.Array(Row))(JSON.parse(wire))])
assert.deepEqual(before.state, [75, 75, 75])
assert.deepEqual(after.state, before.state)
const omitCorrelation = ({ event, envelope: { correlationId, ...rest } }: Row) => ({ event, ...rest })
assert.deepEqual(before.log.map(omitCorrelation), after.log.map(omitCorrelation))
const changed = before.log.filter((row, i) => row.envelope.correlationId !== after.log[i]?.envelope.correlationId)
console.log("unchanged payload, stream, seq, id, commandId, at. Changed correlationIds:", changed.map(x => x.envelope.stream))
assert.deepEqual(changed.map(x => x.envelope.stream), ["Ledger/a", "Ledger/a"])
assert.ok(after.log.every(x => x.envelope.commandId === x.envelope.correlationId))
