import assert from "node:assert/strict"
import * as D from "@alchemy.run/domain"
import * as Memory from "@alchemy.run/domain/InMemory"
import { Clock, DateTime, Effect, Layer, Schema } from "effect"
import { TestClock } from "effect/testing"

class Stamped extends D.Event("Stamped", { now: Schema.Int }) {}
class Stamp extends D.Command("Stamp", { input: { id: Schema.String }, events: [Stamped] }) {}
class Record extends D.Aggregate("Record", {
  id: Schema.String, commands: [Stamp], keyOf: c => c.id,
  state: Schema.Struct({ now: Schema.Int, at: Schema.Int, count: Schema.Int, commandId: Schema.String }),
  initial: { now: 0, at: 0, count: 0, commandId: "" },
  decide: { Stamp: (_, __, { now }) => [new Stamped({ now: DateTime.toEpochMillis(now) })] },
  evolve: { Stamped: (s, e, env) => ({
    now: e.now, at: DateTime.toEpochMillis(env.at), count: s.count + 1, commandId: env.commandId,
  }) },
}) {}
class Model extends D.Model("ClockProbe", { aggregates: [Record] }) {}
const model = Model.layer(Layer.empty)
const command = new Stamp({ id: "a" })

await Effect.gen(function* () {
  yield* TestClock.setTime(42_000)
  const records = yield* Record
  const start = Date.now()
  yield* records.send(command, { commandId: "first" })
  const { now, at } = yield* records.get("a")
  assert.equal(now, at)
  assert.ok(start <= now && now <= Date.now())
  assert.equal(yield* Clock.currentTimeMillis, 42_000)
  console.log("default", { effectMillis: yield* Clock.currentTimeMillis, now, at, inWallClockRange: true })
}).pipe(Effect.provide(model.pipe(Layer.provide(D.InMemory))), Effect.provide(TestClock.layer()), Effect.runPromise)

let time = 10_000
const { layer, control } = Memory.make({ manual: true, now: () => time })
await Effect.gen(function* () {
  const records = yield* Record
  yield* records.send(command, { commandId: "first" })
  const timer = yield* records.schedule(command, { commandId: "due", after: "5 seconds" })
  const due = DateTime.toEpochMillis(timer.at)
  assert.equal(due, 15_000)
  const observed = []
  for (time of [10_000, 14_999, 15_000, 15_001]) {
    if (time === due) assert.equal((yield* records.get("a")).count, 1)
    yield* control.drain
    const { now, at, count, commandId } = yield* records.get("a")
    observed.push([time, now, at, count])
    if (time === due) console.log("due", { due, timerName: timer.commandId, sameAsEventId: timer.commandId === commandId })
  }
  assert.deepEqual(observed, [[10000,10000,10000,1], [14999,10000,10000,1],
    [15000,15000,15000,2], [15001,15000,15000,2]])
  console.log("[host, decide.now, envelope.at, count]", observed)
  const next = yield* records.schedule(command, { after: "1 second" })
  time += 2000
  yield* control.drain
  const late = yield* records.get("a")
  assert.equal(late.at, time)
  assert.equal(late.now, time)
  assert.equal(late.count, 3)
  console.log("late drain", { due: DateTime.toEpochMillis(next.at), at: late.at, now: late.now })
}).pipe(Effect.provide(model.pipe(Layer.provide(layer))), Effect.runPromise)
