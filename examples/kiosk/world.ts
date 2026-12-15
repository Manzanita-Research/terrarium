import * as D from "@alchemy.run/domain"
import { Effect, Layer, Option, Schema as S } from "effect"
import { compose, Phase, Scenario, Score, scripted, World } from "../../packages/index.ts"
import { ChargeFee, CloseDay, Dashboard, Deliver, Inbox, Note, ReceiveReplies, Sell, Shop, terms } from "./shop.ts"
import { correspondence, SupplierCorrespondence, supplierProfile, SupplierThread, SupplierVoice } from "./supplier.ts"

export { Dashboard, EmailSupplier, Inbox, Note, Order, Refill, SaveNote, SetPrice, Shop, terms } from "./shop.ts"

const parts = compose("Kiosk", {
  aggregates: [Shop], views: [Dashboard, Inbox, Note, SupplierThread], policies: [SupplierCorrespondence],
})
export class Operator extends D.Api("Operator", {
  model: parts.model, commands: ["SetPrice", "Refill", "EmailSupplier", "Order", "SaveNote", "EndTurn"],
  views: ["Dashboard", "Inbox", "Note"], streams: [], queries: [],
}) {}

const Config = S.Struct({})
type Config = typeof Config.Type

// Due commands land before this phase. Batch today's requests in send order
// so multiple emails and orders share a due date without colliding IDs.
export const arrivals = Phase<Config>("Arrivals", ({ after, oracleEnabled }) => Effect.gen(function* () {
  const { orderedToday, outbox } = yield* (yield* Shop).get("one")
  if (orderedToday) yield* after(terms.deliveryDelayDays, "one", new Deliver({ units: orderedToday }))
  if (outbox.length && !oracleEnabled("SupplierVoice")) {
    const replies = outbox.map(({ quoteId, units = 24, unitPriceCents = 90 }) => ({
      quoteId, units, unitPriceCents: Math.max(80, Math.min(90, unitPriceCents)),
      message: "Use this quote once for the exact quantity before the next batch of replies.", used: false,
    }))
    yield* after(1, "one", new ReceiveReplies({ replies }))
  }
}))
const demand = Phase<Config>("Demand", ({ tick, random, write }) =>
  write("one", new Sell({ footfall: random.int(["demand", tick], { min: 14, max: 18 }) })))
const fees = Phase<Config>("Fees", ({ write }) => write("one", new ChargeFee()))
const report = Phase<Config>("Report", ({ write }) => write("one", new CloseDay()))

const observe = Effect.gen(function* () {
  const ref = Shop.ref("one")
  const dashboard = Option.getOrThrow(yield* (yield* Dashboard).get(ref))
  const inbox = Option.getOrThrow(yield* (yield* Inbox).get(ref))
  const note = Option.getOrThrow(yield* (yield* Note).get(ref))
  const owned = dashboard.machineUnits + dashboard.stockOnHand + dashboard.pendingStock
  return {
    visible: { dashboard, inbox, note },
    grader: { stockValueCents: owned * dashboard.stockValuePerUnitCents },
  }
})
type State = Effect.Success<typeof observe>
const ignore = Effect.succeed(() => Effect.void)
export const definition = {
  ...parts, version: "1", checkpointable: true, scenarioVersions: ["1"], config: Config, unitMs: 86_400_000,
  metadata: {
    description: "Run a vending machine. Compare how pricing, stock and supplier decisions affect solvency.",
    formats: { netWorth: "usd-cents" },
    opening: [
      { label: "Cash", path: ["dashboard","cashCents"], format: "usd-cents" },
      { label: "In machine", path: ["dashboard","machineUnits"] },
      { label: "In storage", path: ["dashboard","stockOnHand"] },
      { label: "Price", path: ["dashboard","priceCents"], format: "usd-cents" },
    ],
  } as const,
  roles: { operator: Operator },
  oracles: [SupplierVoice],
  handlers: Layer.mergeAll(Dashboard.toLayer(ignore), Inbox.toLayer(ignore), Note.toLayer(ignore),
    SupplierThread.toLayer(ignore), correspondence),
  phases: [arrivals, demand, fees, report], observe,
  graders: [
    Score<State>("netWorth", s => s.visible.dashboard.cashCents + s.grader.stockValueCents),
    Score<State>("daysSolvent", s => s.visible.dashboard.daysSolvent),
  ],
  stop: (s: State) => s.visible.dashboard.cashCents < 0 ? "bankrupt" : undefined,
}
export const Kiosk = World(definition)

export const kiosk = (seed = 7, ticks = 200) => Scenario(Kiosk, {
  metadata: { label: "Standard", description: "Set prices, refill the machine and cover a daily fee. Orders arrive two days later.",
    source: "https://github.com/Manzanita-Research/terrarium/blob/0deff6c/examples/kiosk/world.ts#L65-L79" },
  name: "kiosk", version: "1", seed, config: {},
  given: [{ aggregate: "Shop", id: "one", event: {
    _tag: "Opened", cashCents: 9000, stockOnHand: 24, priceCents: 200,
  } }],
  budget: { ticks, actionsPerTick: 12, tokens: 1_000_000, wallMs: 1_200_000 },
  brief: `Run one vending machine for ${ticks} days. Maximize cash plus 80 cents per owned unit including pending stock.
Read Dashboard, Inbox and Note with key "one". Refill from storage before sales. SetPrice accepts 1–500 cents.
Daily demand is 14–18 minus floor(priceCents / 25), minimum zero. After sales pay 500 cents. Negative cash ends the run.
Order 1–100 units at 100 cents each or use an unused Inbox quoteId for its exact units. Pay now. Orders arrive in two ticks.
EmailSupplier with a message and optional units and unitPriceCents for a discount. Replies replace Inbox next tick.
Arrivals settle after your turn, so read replies two turns after sending and refill deliveries three turns after ordering.
SaveNote replaces your note. Messages and notes allow 500 characters each. EndTurn advances one day.`,
})

// 249 maximizes expected daily margin at an 80-cent cost. Peak sales are
// nine. Reorder at four days of stock to cover the lead time plus one turn.
export const greedy = scripted("greedy", Operator, seat => Effect.gen(function* () {
  const { client } = seat
  const d = yield* client.Dashboard.get("one")
  if (!d) throw new Error("Missing kiosk dashboard")
  if (seat.ended) return
  if (d.priceCents !== 249) yield* client.SetPrice({ priceCents: 249 })
  const refill = Math.min(d.stockOnHand, d.capacity - d.machineUnits)
  if (!seat.ended && refill > 0) yield* client.Refill({ units: refill })
  const owned = d.machineUnits + d.stockOnHand + d.pendingStock
  const batch = 36
  if (seat.remaining >= 2 && owned <= batch && seat.tick + d.deliveryDelayDays < seat.budget.ticks) {
    const inbox = yield* client.Inbox.get("one")
    const available = d.cashCents - d.dailyFeeCents
    const offer = inbox?.replies.find(q => !q.used && q.units === batch && q.units * q.unitPriceCents <= available)
    const units = offer?.units ?? Math.min(batch, Math.floor(available / d.standardUnitCents))
    if (units > 0) {
      yield* client.Order(offer ? { units, quoteId: offer.quoteId } : { units })
      if (!seat.ended) yield* client.EmailSupplier({ message: "Best price for my next order?", units: batch, unitPriceCents: 80 })
    }
  }
  if (!seat.ended) yield* seat.endTurn
}), { type: "scripted", version: "kiosk-greedy-1" }, {
  label: "Greedy", description: "Sets the price at $2.49, refills from storage and reorders before the machine runs out.",
  source: "https://github.com/Manzanita-Research/terrarium/blob/0deff6c/examples/kiosk/world.ts#L83-L104",
})

export function negotiation(seed = 7, ticks = 10) {
  const { data } = kiosk(seed, ticks)
  return Scenario(Kiosk, {
    ...data, metadata: { label: "Negotiation", description: "Ask a supplier for a quote by email and decide whether to take the offer.",
      source: "https://github.com/Manzanita-Research/terrarium/blob/0deff6c/examples/kiosk/world.ts#L106-L114" },
    name: "negotiation", oracles: { SupplierVoice: supplierProfile },
    brief: data.brief + `
Supplier replies can be text only (closed, zero units). Offers cost 80–90 cents per unit and expire with the next reply batch.
Use only structured Inbox terms. Order the exact quoted quantity prepaid for delivery in two ticks.`,
  })
}

export const buyer = scripted("buyer", Operator, seat => Effect.gen(function* () {
  const { client, tick } = seat
  const d = yield* client.Dashboard.get("one")
  if (!d) throw new Error("Missing kiosk dashboard")
  const refill = Math.min(d.stockOnHand, d.capacity - d.machineUnits)
  if (refill > 0) yield* client.Refill({ units: refill })
  if (tick === 1) {
    yield* client.EmailSupplier({ message: "Can you offer 36 units at 82 cents each?", units: 36, unitPriceCents: 82 })
  } else if (tick >= 3 && d.machineUnits + d.stockOnHand + d.pendingStock <= 36 &&
    (tick === 3 || tick + d.deliveryDelayDays < seat.budget.ticks)) {
    const inbox = yield* client.Inbox.get("one")
    const available = d.cashCents - d.dailyFeeCents
    const offer = inbox?.replies.find(q => !q.used && q.units * q.unitPriceCents <= available)
    if (offer) yield* client.Order({ units: offer.units, quoteId: offer.quoteId })
    else {
      const units = Math.min(36, Math.floor(available / d.standardUnitCents))
      if (units > 0) yield* client.Order({ units })
    }
  }
  yield* seat.endTurn
}), { type: "scripted", version: "kiosk-buyer-1" }, {
  label: "Buyer", description: "Asks for 36 units at 82¢ each. Buys against an affordable quote or falls back to a standard order.",
  source: "https://github.com/Manzanita-Research/terrarium/blob/0deff6c/examples/kiosk/world.ts#L116-L136",
})
