import assert from "node:assert/strict"
import * as D from "@alchemy.run/domain"
import * as Memory from "@alchemy.run/domain/InMemory"
import { Deferred, Effect, Layer } from "effect"
import { Account, Posted, Post, Ledger, Book } from "../bank.ts"

class A extends D.Policy("A", { from: Account, on: [Posted] }) {}
class B extends D.Policy("B", { from: Account, on: [Posted] }) {}
const ab = D.Model("AB", { aggregates: [Account, Ledger], policies: [A, B] })
const ba = D.Model("BA", { aggregates: [Account, Ledger], policies: [B, A] })

async function once(model: typeof ab | typeof ba, manual = false) {
  const host = manual ? Memory.make({ manual: true, choose: ready => ready.length - 1 }) : undefined
  const done = Deferred.makeUnsafe<void>()
  let entered = "", finished = ""
  const handle = (name: string) => Effect.gen(function* () {
    const ledger = yield* Ledger
    return Effect.fn(function* () {
      entered += name
      yield* ledger.send(new Book({ id: "a", cents: name === "A" ? 1 : 2 }))
      finished += name
      if (finished.length === 2) yield* Deferred.succeed(done, undefined)
    })
  })
  const handlers = Layer.merge(A.toLayer(handle("A")), B.toLayer(handle("B")))
  return Effect.gen(function* () {
    yield* (yield* Account).send(new Post({ id: "a", cents: 3 }), { commandId: "root" })
    if (host) yield* host.control.drain
    yield* Deferred.await(done)
    assert.equal(yield* (yield* Ledger).get("a"), 3)
    return entered + "/" + finished
  }).pipe(Effect.provide(model.layer(handlers).pipe(Layer.provide(host?.layer ?? D.InMemory))),
    Effect.timeout("3 seconds"), Effect.runPromise)
}

for (const model of [ab, ba]) {
  const counts = new Map<string, number>()
  for (let i = 0; i < 200; i++) {
    const order = await once(model)
    counts.set(order, (counts.get(order) ?? 0) + 1)
  }
  console.log("declared", model.modelName, "entry/completion", Object.fromEntries(counts))
}
const alternate = await once(ab, true)
console.log("declared AB, manual last-ready-first", alternate)
assert.equal(alternate, "BA/BA")
