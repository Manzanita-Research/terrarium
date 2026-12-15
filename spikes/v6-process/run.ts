import assert from "node:assert/strict"
import * as AI from "@alchemy.run/ai"
import * as D from "@alchemy.run/domain"
import { RuntimeContext } from "alchemy/RuntimeContext"
import { Cause, Effect, Exit, Layer, Stream } from "effect"
import { Account, Post } from "../bank.ts"

class Teller extends AI.Process<Teller>()("ScriptedTeller", {}) {}
class Bank extends D.Model("Bank", { aggregates: [Account] }) {}
const bank = Bank.layer(Layer.empty).pipe(Layer.provide(D.InMemory))
const scripted = AI.scripted(Teller, Effect.gen(function* () {
  const accounts = yield* Account
  return Effect.fn(function* ({ key, text }: AI.Turn) {
    const { reply } = yield* accounts.send(new Post({ id: key, cents: Number(text) }))
    return "balance " + reply.balance
  }, Effect.orDie)
}))
const processLayer = AI.layerInMemory(scripted.pipe(Layer.provide(bank)))
const live = bank.pipe(Layer.provideMerge(processLayer))

await Effect.gen(function* () {
  const teller = yield* Teller
  const session = teller.get("a")
  const first = yield* session.prompt("7", { requestId: "once" })
  const duplicate = yield* session.prompt("7", { requestId: "once" })
  const history = yield* session.history()
  const status = yield* session.status
  const tail = yield* session.history({ after: 1 })
  const streamExit = yield* session.events().pipe(Stream.runHead, Effect.exit)
  assert.ok(Exit.isFailure(streamExit))
  const liveRead = Cause.squash(streamExit.cause)
  assert.ok(liveRead instanceof AI.HarnessError)
  const balance = yield* (yield* Account).get("a")
  console.log(JSON.stringify({ first, duplicate, balance, history, status, liveRead: liveRead.message }, null, 2))
  assert.equal(balance, 7)
  assert.equal(first.text, "balance 7")
  assert.deepEqual(history.items, [
    { seq: 1, item: { type: "user", text: "7" } },
    { seq: 2, item: { type: "assistant", text: "balance 7", toolCalls: [] } },
  ])
  assert.equal((yield* teller.get("b").history()).items.length, 0)
  assert.deepEqual(tail.items, history.items.slice(1))
  assert.equal(status.status, "idle")
  assert.equal(liveRead._tag, "HarnessError")
}).pipe(Effect.provide(Layer.merge(live, RuntimeContext.phantom)), Effect.timeout("5 seconds"), Effect.runPromise)
