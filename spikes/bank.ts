// Shared fixture. A posting updates one balance. A policy mirrors it to a second stream.
import * as D from "@alchemy.run/domain"
import { Effect, Schema } from "effect"

export const posting = { id: Schema.String, cents: Schema.Int }
export class Posted extends D.Event("Posted", { cents: Schema.Int }) {}
export class InsufficientFunds extends D.Rejection("InsufficientFunds", { balance: Schema.Int }) {}
export class Post extends D.Command("Post", {
  input: posting, events: [Posted], rejects: [InsufficientFunds], reply: { balance: Schema.Int },
}) {}
export function post(balance: number, { cents }: { cents: number }) {
  return balance + cents < 0 ? new InsufficientFunds({ balance }) : [new Posted({ cents })]
}
export class Account extends D.Aggregate("Account", {
  id: Schema.String, state: Schema.Int, initial: 0,
  commands: [Post], keyOf: c => c.id,
  decide: { Post: post }, evolve: { Posted: (s, e) => s + e.cents },
  reply: { Post: balance => ({ balance }) },
}) {}
export class Booked extends D.Event("Booked", { cents: Schema.Int }) {}
export class Book extends D.Command("Book", { input: posting, events: [Booked] }) {}
export class Ledger extends D.Aggregate("Ledger", {
  id: Schema.String, state: Schema.Int, initial: 0,
  commands: [Book], keyOf: c => c.id,
  decide: { Book: (_, c) => [new Booked({ cents: c.cents })] },
  evolve: { Booked: (s, e) => s + e.cents },
}) {}
export class Balance extends D.View("Balance", {
  from: [Account], key: Account, state: Schema.Struct({ cents: Schema.Int }), initial: { cents: 0 },
  evolve: { Posted: (s, e) => ({ cents: s.cents + e.cents }) },
}) {}
export class Mirror extends D.Policy("Mirror", { from: Account, on: [Posted] }) {}
export const mirror = Mirror.toLayer(Effect.gen(function* () {
  const ledger = yield* Ledger
  return Effect.fn(function* ({ source, event }) {
    yield* ledger.send(new Book({ id: source.id, cents: event.cents }))
  })
}))
export class Bank extends D.Model("Bank", {
  aggregates: [Account, Ledger], views: [Balance], policies: [Mirror],
}) {}
export class Teller extends D.Api("Teller", {
  model: Bank, commands: ["Post"], views: ["Balance"], queries: [], streams: [],
}) {}
