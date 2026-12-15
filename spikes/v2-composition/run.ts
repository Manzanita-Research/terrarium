import assert from "node:assert/strict"
import * as D from "@alchemy.run/domain"
import { Effect, Layer, Schema } from "effect"
import { Account, Ledger } from "../bank.ts"

const input = { id: Schema.String }
class Began extends D.Event("Began", {}) {}
class Begin extends D.Command("Begin", { input, events: [Began] }) {}
class Episode extends D.Aggregate("Episode", {
  id: Schema.String, state: Schema.Boolean, initial: false, commands: [Begin],
  keyOf: c => c.id, decide: { Begin: () => [new Began()] }, evolve: { Began: () => true },
}) {}
class Advanced extends D.Event("Advanced", {}) {}
class Advance extends D.Command("Advance", { input, events: [Advanced] }) {}
class Clock extends D.Aggregate("Clock", {
  id: Schema.String, state: Schema.Int, initial: 0, commands: [Advance],
  keyOf: c => c.id, decide: { Advance: () => [new Advanced()] }, evolve: { Advanced: n => n + 1 },
}) {}

function compose<const A extends readonly D.Aggregate.Any[]>(user: A) {
  const model = D.Model("Combined", { aggregates: [...user, Episode, Clock] as const })
  const all = D.Api("CombinedApi", { model })
  return { model, all }
}
const { model, all } = compose([Account, Ledger])
// The concrete model makes the subset of command names visible to TypeScript.
const control = D.Api("Private", { model, commands: ["Begin", "Advance"], views: [], queries: [], streams: [] })
const tags: ("Post" | "Book" | "Begin" | "Advance")[] = model.commands.map(c => c.tag)
assert.deepEqual(tags, ["Post", "Book", "Begin", "Advance"])
await Effect.gen(function* () {
  const client = yield* all.clientInProcess
  const privateClient = yield* control.clientInProcess
  assert.ok(!("Post" in privateClient))
  yield* privateClient.Begin({ id: "a" })
  const posted = yield* client.Post({ id: "a", cents: 9 })
  const balance: number = posted.reply.balance
  yield* client.Book({ id: "a", cents: balance })
  yield* privateClient.Advance({ id: "a" })
  const states = [yield* (yield* Account).get("a"), yield* (yield* Ledger).get("a"),
    yield* (yield* Episode).get("a"), yield* (yield* Clock).get("a")]
  assert.deepEqual(states, [9, 9, true, 1])
  console.log({ tags, control: control.commands.map(c => c.tag), states })
}).pipe(Effect.scoped, Effect.provide(model.layer(Layer.empty).pipe(Layer.provide(D.InMemory))), Effect.runPromise)
