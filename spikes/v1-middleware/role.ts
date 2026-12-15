import * as D from "@alchemy.run/domain"
import { Cause, Effect, Exit, Layer, Schema } from "effect"
import { RpcMiddleware } from "effect/rpc"
import { InsufficientFunds, Posted, post, posting } from "../bank.ts"

export class Audit extends RpcMiddleware.Service<Audit>()("Bank/Audit") {}
export class Post extends D.Command("Post", {
  middleware: [Audit], input: posting, events: [Posted], rejects: [InsufficientFunds],
  reply: { balance: Schema.Int },
}) {}
class Account extends D.Aggregate("Account", {
  id: Schema.String, state: Schema.Int, initial: 0,
  commands: [Post], keyOf: c => c.id, decide: { Post: post },
  evolve: { Posted: (s,e) => s + e.cents }, reply: { Post: balance => ({ balance }) },
}) {}
class Balance extends D.View("Balance", {
  from: [Account], key: Account, middleware: [Audit],
  state: Schema.Struct({ cents: Schema.Int }), initial: { cents: 0 },
  evolve: { Posted: (s, e) => ({ cents: s.cents + e.cents }) },
}) {}
class Bank extends D.Model("Bank", { aggregates: [Account], views: [Balance] }) {}
export class Role extends D.Api("Role", {
  model: Bank, commands: ["Post"], views: ["Balance"], streams: [], queries: [],
}) {}

export type Attempt = { rpc: string, id: unknown, seat: string | undefined, outcome: string }
function field(value: unknown, key: string): unknown {
  return value && typeof value === "object" ? Reflect.get(value, key) : undefined
}
export function auditedBank(log: Attempt[]) {
  const audit = Layer.succeed(Audit, (next, { payload, rpc, headers }) =>
    next.pipe(Effect.onExit(exit => Effect.sync(() => {
      const outcome = Exit.isSuccess(exit) ? "accepted" : String(field(Cause.squash(exit.cause), "_tag") ?? "defect")
      log.push({ rpc: rpc._tag, id: field(payload, "commandId"), seat: headers["x-seat"], outcome })
    }))))
  const views = Balance.toLayer(Effect.succeed(() => Effect.void))
  return Layer.merge(audit, Bank.layer(views).pipe(Layer.provide(D.InMemory)))
}
