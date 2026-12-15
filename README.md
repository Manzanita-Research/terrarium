# Terrarium

Terrarium runs short, inspectable agent experiments in TypeScript. A world is an Alchemy Domain model with a clock, role APIs, seeded choices and graders. The default runner gives each episode a fresh in-memory host. A replay checks the ordered domain events and the score at each tick.

## Bring your own world

Use the same SDK and dashboard from another repository. The [Bookshop project](tests/consumer/bookshop.ts) defines two stores with the same scenario name. Both use a script named `buyer`, just like Kiosk. The script describes its book orders and the stores declare their shelf capacities. The dashboard reads those details from each recording.

With Node 24 or later, try it from the Terrarium checkout after `npm ci --ignore-scripts`.

```sh
./bin/terrarium.mjs list --project tests/consumer/bookshop.ts
./bin/terrarium.mjs sweep --project tests/consumer/bookshop.ts --root runs/books --seeds 1,2
./bin/terrarium.mjs dash --project tests/consumer/bookshop.ts --root runs/books
```

Open **Buyer** in Sweeps, then **Oakland**. Choose **Open starting setup**, select hour 2 on the timeline and fork with Idle. The original fills 14 of 14 spaces. The branch stops at 8 of 14. [Compare the runs](docs/screenshots/projects-book-pair.jpg).

See [installation and project metadata](packages/cli/README.md) for use outside this repository. Run `npm run test:consumer` to pack, install, run, fork and replay the example in an isolated temporary project. The package remains unpublished.

## Run Lemonade

Use Node 24 or newer. The lockfile pins Effect 4.2.1 and Domain 2.0.0-beta.88.

```sh
npm ci --ignore-scripts
npm run lemonade
```

The [tutorial world](examples/lemonade/world.ts) opens a stand with $50. The seller uses yesterday's weather to choose a price. A phase draws today's weather from the seed and day, passes the buyer count into a command, and records sales in cents. The grader reads cash after each settled day. Seed 7 finishes 30 days with **$531.00** and 153 events, including the starting fact and control events.

The [entry point](examples/lemonade/run.ts) serializes the bundle and replays it on a new host. To try a different strategy, replace the actor with one that always charges $1.50.

```ts
import { Effect } from "effect"
import { replay, run, scripted } from "@manzanita/terrarium"
import { Lemonade, Seller, summer } from "./examples/lemonade/world.ts"

const fixed = scripted("Fixed price", Seller, seat => Effect.gen(function* () {
  yield* seat.client.Price({ price: 150 })
  yield* seat.endTurn
}))

const result = await Effect.runPromise(run(summer(7), fixed))
await Effect.runPromise(replay(Lemonade, result))
console.log(result.scores.final)
```

<details>
<summary>Read the complete Lemonade world</summary>

```ts
import * as D from "@alchemy.run/domain"
import { Effect, Option, Schema as S } from "effect"
import { compose, EndTurn, Gate, Phase, Scenario, Score, scripted, World } from "@manzanita/terrarium"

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
```

</details>

The sample prints `{ world: 'Lemonade', days: 30, cashCents: 53100, events: 153, replay: 'matched' }`.

## Run Kiosk

Try the recorded loss offline, then run the greedy policy or a five-seed sweep. The local model setup is optional. It downloads about 780 MB of public model weights and runtime files on Apple silicon. Other platforms can supply `TERRARIUM_LLAMA_SERVER`. No hosted model or credential is needed.

```sh
./bin/terrarium.mjs replay run-91f6868cf8300ba6af2269aa --root fixtures/runs --native
./bin/terrarium.mjs run --world kiosk --actor greedy --seed 7
npm run models
./bin/terrarium.mjs sweep --actors qwen,smol,greedy --seeds 1,2,3,4,5 --root runs
```

See the [rules and accounting](examples/kiosk/RULES.md), [measured results and method](examples/kiosk/RESULTS.md), [native actor guide](packages/actors/README.md) and [file format](packages/store/README.md).

### Negotiate an order

The [supplier example](examples/kiosk/NEGOTIATION.md) includes a local Qwen recording with 36 prepaid units in transit on day 3. Play it back from disk or use the deterministic stub.

```sh
./bin/terrarium.mjs replay run-2517e4464f48782e9d7e4ff0 --root fixtures/runs
./bin/terrarium.mjs run --world kiosk --supplier stub
# With the local weights installed
./bin/terrarium.mjs run --world kiosk --supplier record
```

To add a new counterparty, follow [recording a world interaction](packages/runner/ORACLES.md). For typed probability, choice and ordered rating questions, see [Judgment](packages/judgment/README.md). Run `node --import tsx examples/judgment/run.ts` for a stubbed ticket triage. The direct Jev adapter is optional.

## Inspect a loss

```sh
./bin/terrarium.mjs dash --demo --root fixtures/runs
```

Start at **Kiosk × Qwen2.5 0.5B**, open seed 1 and choose **Largest order**. Step 13 shows the observation, payment, event and end-of-day score together. See the [walkthrough and screenshots](packages/dashboard/README.md) for the stale read, rejection and supplier paths.

## Take over a run

Open **Lineage** in the dashboard and compare SmolLM2 and Qwen. On day 10 Qwen refilled the machine. It stayed solvent nine days longer and finished with less net worth. The [fork guide](packages/runner/FORKS.md) includes recorded run IDs, how to try another actor and what survives a checkpoint.

## Compare external and native clients

The [MCP guide](packages/mcp/README.md) walks through a live headless Claude Code run with the same local Qwen weights as the native actor. Read the paired evidence without installing a client or model with `node --import tsx examples/kiosk/verify-harness.ts`.

## Diagnose a simulated outage

[Pager](examples/pager/README.md) uses the same clock, seats, journal and fork API. Follow the first alert and the shop loses 980 customer-minutes. Inspect the dependency logs and the loss falls to 420. Watch service health before an alert and it falls to 280. Run `node --import tsx examples/pager/demo.ts` or open `./bin/terrarium.mjs dash --demo --root fixtures/pager`.

## Evaluate customer support

[Helpdesk](examples/helpdesk/README.md) separates final order state, policy breaches and a recorded conversation Judge. Run `./bin/terrarium.mjs sweep --world helpdesk --epochs 4 --root runs/helpdesk --quiet` or inspect [the 48 saved trials](examples/helpdesk/results.json) with `./bin/terrarium.mjs dash --demo --root fixtures/helpdesk`. The dashboard shows pass^k with coverage. The [recorded caller and Judge](examples/helpdesk/recording.json) replay offline.

## Keep commitments across four weeks

In [Desk](examples/desk/README.md), the assistant promises a file on day 1, resolves a scheduling conflict on day 12 and sends the file on day 19. Run `node --import tsx examples/desk/demo.ts` or inspect `./bin/terrarium.mjs dash --demo --root fixtures/desk`. The day-11 takeover recovers two missed meetings and keeps all five commitments.

## Trade with other actors

[Bazaar](examples/bazaar/README.md) seats two buyers and a seller. Each submits a private price, then a Domain Decision exchanges one lot for cash. Run `node --import tsx examples/bazaar/demo.ts` for the scripted rosters, optional AI.Process character, fork and offline replay. In `./bin/terrarium.mjs dash --demo --root fixtures/bazaar`, open Market at step 31 to compare Cobalt’s sealed offer with the later settlement.

## Recover a pending delivery

The [Durable Objects example](examples/durable/README.md) runs two Kiosks under local workerd, restarts the runtime three times and checks every result against the in-memory host. Run `node --import tsx examples/durable/demo.ts`. Both orders survive a retry and each delivery lands once.

## Read one seat’s trajectory

[Export a recording](examples/trajectory/README.md) with `./bin/terrarium.mjs export durable-almond --root fixtures/durable | python3 examples/trajectory/read.py`. This reads a saved five-day Kiosk episode. For a multi-actor run, select one role with `--role cobalt` or write separate files with `--out trajectories`. The export distinguishes available views from actual reads and includes the reward earned at settlement.

## Write a world

1. Define aggregates and views with Domain. Tag each actor-visible command and view with `Gate`, implement view validation and specify all four API lists. Include `EndTurn`. Keep runner commands private. List private read models in `graderViews` so a mistaken role grant fails at construction.
2. Use `compose` to add Episode, Clock, the settlement stream, history projection and tick saga. Supply view and policy layers to `World`. A `Scenario` validates the seed, history, config, brief and limits. Starting events import once per fresh host.
3. Define ordered phases. Read aggregates through Effect, draw from a stable seed path, then call `write` or `after` with a stable target. A delay is a positive number of simulated ticks. The runner applies due writes before the named phases. The in-memory host commits commands separately and uses replay after a restart.
4. Supply an observation with separate visible and grader state. Score the initial state at tick zero and every settled tick. Scripts see only role clients. A role is an application boundary for trusted in-process code. Run external harnesses separately.

Replays submit the accepted actor commands and regenerate derived writes once. They retain stream, sequence, payload, command ID and correlation ID. Volatile telemetry and host timestamps are outside event equality. An empty delivery queue is insufficient for completion. The runner also checks saga status and the per-tick settlement marker.

Use `story(plan)` from `@manzanita/terrarium/testing`. Spread `fixture.given` into a Domain Story for rule tests. Run `fixture.tick(n, actor)` to simulate n turns on a fresh host or `fixture.golden(actor)` to check JSON round-trip replay. An unhandled failure carries its stage, tick and partial bundle as a `RunFailure`. The runner emits the marker after draining reactions and checking the tick saga result.

## Check changes

```sh
npm run check
npm run purity
npm test
npm run verify
```

`npm run verify` disables fetch, runs Lemonade, then replays [91 committed episodes](docs/recordings.json). It also runs six native episodes through the tool loop with recorded model responses. It requires no model weights, account or client. To check interrupted turns and exports as well, run `node --import tsx examples/trajectory/demo.ts` with Python 3 available.

The syntax guard checks local `decide` and `evolve` handlers for direct wall-clock and random reads. Review imported helpers separately. See [FINDINGS.md](FINDINGS.md) for the original probes and [the handoff](Terrarium-handoff-spec.md) for design sketches.

## License

[FSL-1.1-ALv2](LICENSE). The package is private during development.
