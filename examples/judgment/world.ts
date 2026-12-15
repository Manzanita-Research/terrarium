import * as D from "@alchemy.run/domain"
import { Effect, Schema as S } from "effect"
import { compose, Gate, OraclePort, Scenario, Score, scripted, World } from "../../packages/index.ts"
import { Assess, Assessed, Triage, ticket } from "./helpdesk.ts"

const fields = { id: S.String, message: S.NonEmptyString }
class Submitted extends D.Event("TicketSubmitted", fields) {}
class Submit extends D.Command("Submit", { input: fields, events: [Submitted], middleware: [Gate] }) {}
const state = S.Struct({ followUpBps: S.Int, queue: S.String, impact: S.String })
class Tickets extends D.Aggregate("Tickets", {
  id: S.String, state, initial: { followUpBps: 0, queue: "", impact: "" },
  commands: [Submit, Assess], keyOf: c => c._tag === "Submit" ? c.id : c.ticket,
  decide: {
    Submit: (_, c) => [new Submitted({ id: c.id, message: c.message })],
    Assess: (_, { _tag, ...a }) => [new Assessed(a)],
  },
  evolve: {
    TicketSubmitted: s => s,
    Assessed: (_, e) => ({ followUpBps: e.followUpBps, queue: e.queue, impact: e.impact }),
  },
}) {}
class Route extends D.Policy("RouteTicket", { from: Tickets, on: [Submitted] }) {}
const parts = compose("TicketTriage", { aggregates: [Tickets], views: [], policies: [Route] })
class Sender extends D.Api("Sender", {
  model: parts.model, commands: ["Submit", "EndTurn"], views: [], streams: [], queries: [],
}) {}
const observe = Effect.gen(function* () {
  return { visible: {}, grader: yield* (yield* Tickets).get(ticket.id) }
})
export const TriageWorld = World({
  ...parts, roles: { sender: Sender }, unitMs: 60_000, version: "1", config: S.Struct({}),
  oracles: [Triage], phases: [], observe,
  handlers: Route.toLayer(Effect.gen(function* () {
    const port = yield* OraclePort
    return Effect.fn(function* ({ event, envelope }) {
      yield* Triage.request(port, envelope, { id: event.id, message: event.message })
    })
  })),
  graders: [Score<Effect.Success<typeof observe>>("followUpBps", s => s.grader.followUpBps)],
})
export const plan = Scenario(TriageWorld, {
  name: "triage", version: "1", seed: 7, given: [], config: {}, brief: "Send the support ticket.",
  budget: { ticks: 2, actionsPerTick: 2 }, oracles: { Triage: Triage.profile },
})
export const sender = scripted("Submit ticket", Sender, seat => Effect.gen(function* () {
  if (seat.tick === 1) yield* seat.client.Submit(ticket)
  yield* seat.endTurn
}))
