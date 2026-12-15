import * as D from "@alchemy.run/domain"
import { Effect, Option, Schema as S } from "effect"
import { compose, EndTurn, Gate, Phase, Scenario, Score, scripted, World } from "../../packages/index.ts"

const weather = S.Literals(["rain", "sun", "heat"])
const price = { price: S.Int }
const report = { weather, buyers: S.Int, sold: S.Int, profit: S.Int }
export class Opened extends D.Event("Opened", { cash: S.Int }) {}
class Priced extends D.Event("Priced", price) {}
class Sold extends D.Event("Sold", report) {}
export class InvalidPrice extends D.Rejection("InvalidPrice") {}
export class Price extends D.Command("Price", {
  input: price, events: [Priced], rejects: [InvalidPrice], middleware: [Gate],
}) {}
export class Sell extends D.Command("Sell", {
  input: { weather, buyers: S.Int }, events: [Sold],
}) {}

const balance = S.Struct({ cash: S.Int, price: S.Int, sales: S.Int, weather })
const empty = { cash: 0, price: 0, sales: 0, weather: "sun" as const }
export class Stand extends D.Aggregate("Stand", {
  id: S.String, state: balance, initial: empty,
  events: [Opened], commands: [Price, Sell], keyOf: () => "one",
  decide: {
    Price: (_, c) => c.price < 0 || c.price > 500 ? new InvalidPrice() : [new Priced({ price: c.price })],
    Sell: (s, c) => {
      const sold = Math.max(0, c.buyers - Math.floor(s.price / 25))
      return [new Sold({ weather: c.weather, buyers: c.buyers, sold, profit: sold * (s.price - 25) })]
    },
  },
  evolve: {
    Opened: (s, e) => ({ ...s, cash: e.cash }),
    Priced: (s, e) => ({ ...s, price: e.price }),
    Sold: (s, e) => ({ ...s, cash: s.cash + e.profit, sales: s.sales + e.sold, weather: e.weather }),
  },
}) {}

class Menu extends D.View("Menu", {
  from: [Stand], key: Stand, state: balance, initial: empty, middleware: [Gate],
  evolve: {
    Opened: (s, e) => ({ ...s, cash: e.cash }),
    Priced: (s, e) => ({ ...s, price: e.price }),
    Sold: (s, e) => ({ ...s, cash: s.cash + e.profit, sales: s.sales + e.sold, weather: e.weather }),
  },
}) {}
const parts = compose("Lemonade", { aggregates: [Stand], views: [Menu] })
export class Seller extends D.Api("Seller", {
  model: parts.model, commands: ["Price", "EndTurn"], views: ["Menu"], streams: [], queries: [],
}) {}

const Config = S.Struct({ footfall: S.Int })
export const demand = Phase<typeof Config.Type>("Demand", ({ random, tick, config, write }) => {
  const weather = random.pick(["weather", tick], ["rain", "sun", "heat"] as const)
  const buyers = config.footfall + { rain: -6, sun: 0, heat: 8 }[weather]
  return write("one", new Sell({ weather, buyers }))
})
const observe = Effect.gen(function* () {
  const visible = Option.getOrThrow(yield* (yield* Menu).get(Stand.ref("one")))
  return { visible, grader: { cash: visible.cash } }
})
export const definition = {
  ...parts, version: "1", scenarioVersions: ["1"], config: Config, unitMs: 86_400_000,
  roles: { seller: Seller }, handlers: Menu.toLayer(Effect.succeed(() => Effect.void)),
  phases: [demand], observe,
  graders: [Score<Effect.Success<typeof observe>>("cash", s => s.grader.cash)],
}
export const Lemonade = World(definition)
export const summer = (seed = 7) => Scenario(Lemonade, {
  name: "summer", version: "1", seed, config: { footfall: 18 },
  given: [{ aggregate: "Stand", id: "one", event: { _tag: "Opened", cash: 5000 } }],
  budget: { ticks: 30, actionsPerTick: 4 }, brief: "Price lemonade for thirty days.",
})
export const seller = scripted("Yesterday's weather", Seller, seat => Effect.gen(function* () {
  const menu = yield* seat.client.Menu.get("one")
  yield* seat.client.Price({ price: menu?.weather === "heat" ? 175 : 125 })
  yield* seat.endTurn
}))
