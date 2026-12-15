import * as Domain from "@alchemy.run/domain"
import * as Schema from "effect/Schema"

export class Sent extends Domain.Event("Sent", { cents: Schema.Int }) {}
export class Received extends Domain.Event("Received", { cents: Schema.Int }) {}
export class Refused extends Domain.Rejection("Refused") {}
export class Move extends Domain.Command("Move", {
  input: { from: Schema.String, to: Schema.String, cents: Schema.Int },
  events: [Sent, Received], rejects: [Refused],
}) {}
export class Account extends Domain.Aggregate("Account", {
  id: Schema.String, state: Schema.Struct({ balance: Schema.Int }), initial: { balance: 1000 },
  events: [Sent, Received],
  evolve: {
    Sent: (s,e) => ({ balance: s.balance - e.cents }),
    Received: (s,e) => ({ balance: s.balance + e.cents }),
  },
  invariants: { Nonnegative: s => s.balance >= 0, UnderCap: s => s.balance <= 100000 },
}) {}
export class Transfer extends Domain.Decision(Move, {
  reads: { from: Account, to: Account },
  keyOf: c => ({ from: c.from, to: c.to }),
  decide: ({ from, to }, c) =>
    c.from === c.to || c.cents <= 0 || c.cents > from.state.balance || to.state.balance + c.cents > 100000
      ? new Refused()
      : [from.record(new Sent({ cents: c.cents })), to.record(new Received({ cents: c.cents }))],
  transitions: {
    ConservesMoney: ({ before, after }) =>
      before.from.balance + before.to.balance === after.from.balance + after.to.balance,
  },
}) {}
export class Bank extends Domain.Model("Bank", {
  aggregates: [Account], decisions: [Transfer],
  invariants: {
    TotalCents: bank => bank.Account.reduce((total, a) => total + a.state.balance, 0) === 1000 * bank.Account.length,
  },
  sometimes: { MoneyMoves: bank => bank.Account.some(a => a.state.balance > 1000) },
}) {}
export class Teller extends Domain.Api("Teller", { model: Bank, commands: ["Move"] }) {}
