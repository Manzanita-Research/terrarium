import assert from "node:assert/strict"
import { Effect } from "effect"
import { auditedBank, Role, type Attempt } from "./role.ts"

const log: Attempt[] = []
await Effect.gen(function* () {
  const client = yield* Role.clientInProcess
  const headers = { "x-seat": "test" }
  const ok = yield* client.Post({ id: "a", cents: 5 }, { commandId: "ok", headers })
  const bad = yield* Effect.flip(client.Post({ id: "a", cents: -6 }, { commandId: "bad", headers }))
  assert.equal(ok.reply.balance, 5)
  assert.equal(bad._tag, "InsufficientFunds")
  console.log(log)
  assert.deepEqual(log, [
    { rpc: "Post", id: "ok", seat: "test", outcome: "accepted" },
    { rpc: "Post", id: "bad", seat: "test", outcome: "InsufficientFunds" },
  ])
}).pipe(Effect.scoped, Effect.provide(auditedBank(log)), Effect.runPromise)
