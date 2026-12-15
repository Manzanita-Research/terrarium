import * as D from "@alchemy.run/domain"
import { Schema as S } from "effect"
import { Judgment, choice, probability, score } from "../../packages/judgment/index.ts"

const Ticket = S.Struct({ id: S.String, message: S.NonEmptyString })
const bps = S.Int.check(S.isBetween({ minimum: 0, maximum: 10_000 }))
const assessment = {
  ticket: S.String, followUpBps: bps,
  queue: S.Literals(["returns", "other"]), returnsBps: bps,
  impact: S.Literals(["low", "medium", "high"]), highImpactBps: bps,
}
export class Assessed extends D.Event("Assessed", assessment) {}
export class Assess extends D.Command("Assess", { input: assessment, events: [Assessed] }) {}

export const Triage = Judgment("Triage", {
  version: "1", view: Ticket,
  questions: {
    followUp: probability("Does the sender request a reply in `message`?", {
      true: "The sender asks for a response.", false: "No reply is requested.",
    }),
    queue: choice("Which queue handles `message`?", {
      returns: "Return, exchange or refund requests.", other: "All other requests.",
    }),
    impact: score("How much does the problem in `message` affect product use?", [
      { label: "low", description: "Normal use is unaffected." },
      { label: "medium", description: "Some features are unavailable." },
      { label: "high", description: "The product cannot be used." },
    ]),
  },
  lands: ({ input }, { followUp, queue, impact }) => new Assess({
    ticket: input.id, followUpBps: followUp.probabilityBps,
    queue: queue.label, returnsBps: queue.probabilitiesBps.returns,
    impact: impact.label, highImpactBps: impact.probabilitiesBps.high,
  }),
})

export const ticket = Ticket.make({ id: "T7", message: "It won't turn on. Can you send return instructions?" })
export const stub = Triage.stub(() => ({
  followUp: { probability: 0.98765 },
  queue: { label: "returns", probabilities: { returns: 0.94, other: 0.06 }, confidence: 0.7 },
  impact: { rating: 1.8, label: "high", probabilities: { low: 0.05, medium: 0.1, high: 0.85 } },
}))
