import * as D from "@alchemy.run/domain"
import { Effect, Option, Schema as S } from "effect"
import { compose, defineProject, Gate, Scenario, Score, scripted, World } from "@manzanita/terrarium"

const shelves = S.Struct({ titles: S.Int, capacity: S.Int })
const initial = { titles: 0, capacity: 0 }
class Opened extends D.Event("Opened", shelves.fields) {}
class Stocked extends D.Event("Stocked", { count: S.Int }) {}
class Full extends D.Rejection("Full") {}
class Order extends D.Command("Order", {
  input: { count: S.Int }, events: [Stocked], rejects: [Full], middleware: [Gate],
}) {}
const evolve = {
  Opened: (_: typeof initial, e: Opened) => ({ titles: e.titles, capacity: e.capacity }),
  Stocked: (s: typeof initial, e: Stocked) => ({ ...s, titles: s.titles + e.count }),
}
class Shop extends D.Aggregate("Shop", {
  id: S.String, state: shelves, initial, events: [Opened], commands: [Order], keyOf: () => "one",
  decide: {
    Order: (s, c) => c.count < 1 || s.titles + c.count > s.capacity ? new Full() : [new Stocked({ count: c.count })],
  }, evolve,
}) {}
class Catalogue extends D.View("Catalogue", {
  from: [Shop], key: Shop, state: shelves, initial, middleware: [Gate], evolve,
}) {}
const parts = compose("Bookshop", { aggregates: [Shop], views: [Catalogue] })
class Bookseller extends D.Api("Bookseller", {
  model: parts.model, commands: ["Order", "EndTurn"], views: ["Catalogue"], streams: [], queries: [],
}) {}
const observe = Effect.gen(function* () {
  const shelves = Option.getOrThrow(yield* (yield* Catalogue).get(Shop.ref("one")))
  return { visible: { shelves }, grader: { spare: shelves.capacity - shelves.titles } }
})
export const Bookshop = World({
  ...parts, version: "1", scenarioVersions: ["1"], config: S.Struct({ city: S.String }), unitMs: 3_600_000,
  roles: { bookseller: Bookseller }, handlers: Catalogue.toLayer(Effect.succeed(() => Effect.void)),
  observe, phases: [],
  graders: [Score<Effect.Success<typeof observe>>("shelfCoverage", s => s.visible.shelves.titles / s.visible.shelves.capacity)],
  metadata: {
    description: "Stock a bookshop before opening night. Each buyer has four hours to fill the shelves.",
    formats: { shelfCoverage: "percent" },
    opening: [{ label: "Titles on hand", path: ["shelves","titles"] }, { label: "Shelf space", path: ["shelves","capacity"] }],
  },
})
export const opening = (city: string, titles: number, capacity: number) => Scenario(Bookshop, {
  name: "opening", version: "1", seed: 7, config: { city },
  metadata: { label: city, description: "Prepare the " + city + " branch for opening night.", parameters: { city, capacity } },
  given: [{ aggregate: "Shop", id: "one", event: { _tag: "Opened", titles, capacity } }],
  budget: { ticks: 4, actionsPerTick: 3 }, brief: "Fill the shelves in " + city + ". Order new titles without exceeding capacity.",
})
const batch = 3
export const buyer = scripted("buyer", Bookseller, seat => Effect.gen(function* () {
  const stock = yield* seat.client.Catalogue.get("one")
  if (stock && stock.capacity > stock.titles) yield* seat.client.Order({ count: Math.min(batch, stock.capacity-stock.titles) })
  yield* seat.endTurn
}), { type: "scripted", version: "books-1" }, {
  label: "Buyer", description: "Checks shelf space each hour and orders up to three new titles.",
  parameters: { batch },
})
export const idle = scripted("idle", Bookseller, seat => seat.endTurn, { type: "scripted", version: "baseline" })
export default defineProject({ worlds: [{
  world: Bookshop, scenarios: [opening("Oakland", 2, 14), opening("Portland", 6, 24)], actors: { buyer, idle },
}] })
