import assert from "node:assert/strict"
import * as D from "@alchemy.run/domain"
import * as Memory from "@alchemy.run/domain/InMemory"
import { Internals } from "@alchemy.run/domain/Model"
import { Effect, Layer, Schema } from "effect"
import { Activity } from "effect/workflow"
import { Account, Post, Ledger, Book } from "../bank.ts"

const phases = ["arrivals", "demand", "fees", "report"]
class Tick extends D.Saga("Tick", { key: Schema.String }) {}
const handler = Tick.toLayer(Effect.gen(function* () {
  const account = yield* Account
  const ledger = yield* Ledger
  return Effect.fn(function* ({ key }) {
    for (const [i, name] of phases.entries()) {
      const input = { id: "a", cents: i + 1 }
      yield* Activity.make({
        name, execute: Effect.gen(function* () {
          yield* account.send(new Post(input), { commandId: key + "/" + name + "/account" })
          yield* ledger.send(new Book(input), { commandId: key + "/" + name + "/ledger" })
        }).pipe(Effect.orDie),
      })
    }
  })
}))
class Model extends D.Model("Bank", { aggregates: [Account, Ledger], sagas: [Tick] }) {}
class Control extends D.Api("Control", { model: Model, commands: ["Post", "Book"] }) {}

type Mode = "saga/result" | "saga/manual" | "clientInProcess"
function run(mode: Mode, n: number) {
  const manual = mode === "saga/manual"
  // The same factory as Domain.InMemory. Keep control to check actual commit order.
  const { layer, control } = Memory.make({ manual })
  return Effect.gen(function* () {
    const saga = yield* Tick
    const api = yield* Control.clientInProcess
    const start = performance.now()
    for (let tick = 0; tick < n; tick++) {
      const key = "tick-" + tick
      if (mode === "clientInProcess") {
        for (const [i, phase] of phases.entries()) {
          const input = { id: "a", cents: i + 1 }
          yield* api.Post(input, { commandId: key + "/" + phase + "/account" })
          yield* api.Book(input, { commandId: key + "/" + phase + "/ledger" })
        }
      } else {
        const current = yield* saga.start(key, {})
        if (manual) yield* control.drain
        yield* current.result
      }
    }
    const ms = performance.now() - start
    assert.deepEqual([control.failures, control.deaths], [[], []])
    assert.equal(control.commits.length, n * 8)
    const stores = (yield* Internals).aggregates
    const events = new Map<string, readonly string[]>()
    for (const name of ["Account", "Ledger"]) {
      const read = stores.get(name)?.events
      assert.ok(read)
      events.set(name, (yield* read("a")).map(row => row.envelope.commandId))
    }
    const observed = control.commits.map(({ aggregate, index }) => events.get(aggregate)?.[index])
    const expected = Array.from({ length: n }, (_, i) =>
      phases.flatMap(p => ["account", "ledger"].map(k => "tick-" + i + "/" + p + "/" + k))).flat()
    assert.deepEqual(observed, expected)
    assert.equal(yield* (yield* Account).get("a"), 10 * n)
    assert.equal(yield* (yield* Ledger).get("a"), 10 * n)
    return ms
  }).pipe(Effect.scoped, Effect.provide(Model.layer(handler).pipe(Layer.provide(layer))),
    Effect.timeout("4 minutes"), Effect.runPromise)
}

for (const mode of ["saga/manual", "clientInProcess", "saga/result"] as const) {
  for (let i = 0; i < 100; i++) await run(mode, 1)
  console.log(mode, "fresh hosts in order 100/100")
  const ms = await run(mode, 1000)
  console.log(mode, "1000 ticks, 8000 ordered events,", ms.toFixed(2), "ms,", (ms / 1000).toFixed(3), "ms/tick")
}
