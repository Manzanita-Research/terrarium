# Terrarium

**Simulated, inspectable worlds for AI agent evals — in TypeScript.**

Terrarium turns an [Alchemy Domain](https://alchemy.run/domain) model into a deterministic, scored, replayable, and forkable environment for AI agents. Define the rules of a business, market, incident, or support desk once; run scripted baselines, in-process LLM loops, and external MCP harnesses like Claude Code against the same world. Every episode commits to a checksummed plain-file bundle you can replay offline, fork at any settled tick, export for RL, and inspect in a local web dashboard.

![Terrarium Sweeps view comparing Qwen2.5 0.5B, SmolLM2 360M, Buyer, and Greedy across Kiosk scenarios](docs/screenshots/projects-after-grid.jpg)

## Why Terrarium?

- **Stop rebuilding eval plumbing.** Every agent environment hand-rolls state, tools, simulated time, seeds, budgets, grading, isolation, and logs. Terrarium makes that plumbing a library so the world itself is what you design.
- **Separate world bugs from model bugs.** Because a world is a typed, event-sourced Alchemy Domain model, you can unit-test its rules with Domain `Story` and enforce determinism with `npm run purity` before blaming a model for odd behavior.
- **Explain every score, not just the number.** Every step records what the actor had read *before* deciding, every command it attempted (including typed rejections), the domain events committed, and private grader state — side by side.
- **Fork instead of re-paying for the lead-up.** Branch any finished run at any settled tick with a replacement actor or seed, preserving settled history and pending deliveries, and diff the two trajectories from the first action that diverged.
- **Compare models and harnesses on one world.** Seat a deterministic script, a controlled in-process Effect AI loop, or an external MCP client such as headless Claude Code behind the exact same role API and grading rules.
- **Measure reliability, not one lucky run.** Built-in sweeps run across seeds and repeated epochs with distributions (mean, median, standard error), `pass^k` reliability with task coverage, and separated actor vs. world API costs.
- **Stay in TypeScript — and export trajectories for RL.** Author worlds, run sweeps, and inspect episodes on Node 24+ without a Python sidecar, then export any seat's episode as per-turn NDJSON trajectories readable from Python.

## How it works

A Terrarium world has two faces: an **action surface** that actors use, and a **control surface** private to the runner. Every actor read and command crosses one logged gateway; everything the runner observes lands in one self-contained episode bundle.

```text
   Actors (scripted · native LLM · AI.Process · MCP / Claude Code)
                         │  Action surface (one Domain.Api per role, guarded by Gate)
                         ▼
              ┌─────────────────────┐
              │  Terrarium Gateway  │  logs reads, commands, rejections & usage
              └──────────┬──────────┘
                         ▼
   ┌───────────────────────────────────────────┐
   │        World (Alchemy Domain model)       │
   │   Aggregates · Views · Decisions · Clock  │
   └─────────────────────┬─────────────────────┘
                         ▲
                         │  Control surface (private to the runner)
   ┌─────────────────────┴─────────────────────┐
   │              Terrarium Runner             │
   │   Phases · Seeded Random · Oracles ·      │
   │   Graders (Score / Check / Judge) ·       │
   │   Plain-file Bundle · Replay & Fork       │
   └───────────────────────────────────────────┘
```

### Core concepts

- **World (`compose`, `World`)** — An Alchemy Domain model (aggregates, commands, views, policies, decisions) augmented with a simulated `Clock`, ordered `Phase`s, keyed seeded `Random`, private `Grader`s, optional `Oracle`s, and a `stop` predicate. Supports single-seat (`solo`) and multi-actor (`simultaneous`) worlds with sealed submissions.
- **Action vs. control surface (`Gate`)** — Each role exposes a `Domain.Api` listing only its commands and views, guarded by `Gate`. Runner commands and `graderViews` stay private on the control surface, so an agent can never read its own answer key.
- **Scenario (`Scenario`)** — A validated, JSON-serializable episode setup: seed, starting facts (`given`), world config, task brief, budgets (`ticks`, `actionsPerTick`, `tokens`, `wallMs`), and oracle profiles.
- **Actors & harnesses** — Pluggable controllers seated at a role:
  - `scripted` deterministic baselines and policies
  - `native` in-process Effect AI `LanguageModel` tool loops with configurable `Context` policies (`Context.full`, `Context.window`, `Context.summarized`)
  - `processActor` for optional Alchemy `AI.Process` characters
  - External harnesses (`claudeCode`, `--spawn`, or `--connection`) over MCP HTTP via `terrarium serve`
- **Oracles & Judges (`Oracle`, `Judgment`)** — Recorded external calls inside the world (simulated counterparties, callers, or LLM-as-judge evaluators) whose answers land on scheduled ticks. `Judgment` wraps TypeSafe (`jev-1.14.0`) for typed `probability`, `choice`, and `score` questions. Runs in `record`, `live`, `stub`, or offline `replay` mode.
- **Graders (`Score`, `Check`, `Judge`)** — Sampled at tick 0 and every settled tick: numeric `Score` curves, boolean `Check` policy invariants linked to the step that broke them, and `Judge` verdicts landed through an Oracle.
- **Bundles, replay & forks** — Each episode commits atomically to a checksummed plain-file directory (`episode.json`, `inputs.ndjson`, `events.ndjson`, `trace.ndjson`, `scores.json`, `snapshots/`, `manifest.json`). `replay` verifies ordered domain events and scores offline; `fork` continues from any settled tick without rewriting the parent.

**Episode loop:** Seed a fresh host (in-memory by default, or SQLite Cloudflare Durable Objects without changing the world) with `given` facts → seat each actor with the brief and its role API → log every read, command, and rejection until `EndTurn` or the action budget → settle one tick (due delayed writes from `after`, ordered `phases`, oracle arrivals, and `graders`) → repeat until a `stop` rule or budget ends the run, then commit the bundle.

## Dashboard

`terrarium dash` serves a local Effect UI web app directly from any episode directory — no backend database and no custom UI code required for your own worlds. Launch it right now on committed fixtures (no API keys or model weights needed):

```sh
./bin/terrarium.mjs dash --demo --root fixtures/runs
```

### Inspect decisions, actor reads, and fork mid-run

Scrub synchronized score curves alongside the step-by-step decision trace. **Actor reads** shows only completed reads available *before* the model acted; **Role state** shows what was visible; **Grader** keeps private scoring state separate. Pick any settled tick to branch with a different actor or seed.

![Inspecting a Kiosk episode with score curves, decision trace, actor reads, and the fork panel open after day 9](docs/screenshots/06-fork-after.jpg)

### Diff branches from the first divergence

**Compare** aligns two runs on one score axis, marks the fork cut, jumps straight to the first differing action, and diffs both visible and private grader state at close.

![Comparing SmolLM2 against a Qwen2.5 fork after day 9 showing diverging score curves, actions, and state differences](docs/screenshots/06-compare-after.jpg)

### Compare harnesses on identical weights

Run the exact same local weights (here, Qwen2.5 0.5B) natively and through an external MCP client (headless Claude Code), and inspect budget used, rejections, token counts, latency, and tool calls side by side.

![Comparing native Qwen2.5 0.5B against headless Claude Code over MCP on the same Kiosk scenario](docs/screenshots/07-compare-after.jpg)

### Track `pass^k` reliability across sweeps

Multi-epoch sweeps compute `pass^k` reliability and task coverage across your scenario corpus alongside per-cell score distributions.

![Helpdesk sweeps showing pass^k reliability estimates, task coverage, and the Scenario x actor matrix](docs/screenshots/09-sweep-after.jpg)

See the [dashboard walkthrough](packages/dashboard/README.md) for more screens, including [multi-seat Bazaar](docs/screenshots/09-bazaar-after.jpg), [recorded LLM judges](docs/screenshots/09-judge-after.jpg), [private grader checks](docs/screenshots/08-diagnosis-after.jpg), and [lineage trees](docs/screenshots/06-lineage-after.jpg).

## Quickstart

Requires **Node 24 or later**. The lockfile pins Effect 4.2.1 and Alchemy Domain 2.0.0-beta.88. No API keys or model weights are needed.

```sh
npm ci --ignore-scripts
npm run lemonade
```

This runs the 30-day [Lemonade](examples/lemonade/world.ts) tutorial world, replays the serialized bundle on a fresh in-memory host, and prints:

```text
{ world: 'Lemonade', days: 30, cashCents: 53100, events: 153, replay: 'matched' }
```

### Run and replay in TypeScript

Swap in a different actor strategy (here, always charging $1.50), run the episode, and verify deterministic replay:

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
<summary>Read the complete Lemonade world (~65 lines)</summary>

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

### Bring your own world

Export a registry from any TypeScript file with `defineProject` to use the same CLI, sweeps, forks, and metadata-driven dashboard from your own repository. Try the standalone [Bookshop project](tests/consumer/bookshop.ts) from this checkout:

```sh
./bin/terrarium.mjs list --project tests/consumer/bookshop.ts
./bin/terrarium.mjs sweep --project tests/consumer/bookshop.ts --root runs/books --seeds 1,2
./bin/terrarium.mjs dash --project tests/consumer/bookshop.ts --root runs/books
```

See [installation, `defineProject`, and dashboard metadata](packages/cli/README.md) for using `@manzanita/terrarium` outside this repository, or run `npm run test:consumer` to pack, install, sweep, fork, and replay Bookshop in an isolated temporary project.

## Surface area

### CLI

| Command | What it does |
| --- | --- |
| `terrarium list [--project FILE] [--world NAME]` | List registered worlds, actors, and scenario variants |
| `terrarium run [--world NAME] [--actor ID] [--scenario NAME\|FILE] [--seed N]` | Run one episode and commit its bundle under `--root` |
| `terrarium sweep [--world NAME] [--actors A,B] [--seeds 1,2,3] [--epochs N]` | Run a resumable sweep matrix and print summaries / `pass^k` |
| `terrarium fork ID --at N --actor NAME [--reseed N]` | Branch a saved run after tick `N` with a new actor or seed |
| `terrarium serve [--connection PATH \| --spawn CMD \| --claude qwen]` | Serve a role over MCP HTTP for external agents |
| `terrarium dash [--project FILE \| --demo] [--root runs] [--port 4618]` | Launch the local web dashboard |
| `terrarium replay ID [--native]` | Verify a saved bundle offline (journal replay, or `--native` model playback) |
| `terrarium report ID [--prices prices.json]` | Print final scores, token usage, latency, and cost breakdown |
| `terrarium export ID [--role NAME] [--out DIR]` | Export a seat's episode as per-turn NDJSON trajectory |

Pass `--project ./terrarium.ts` to run your own project instead of the bundled demos. Budget overrides (`--ticks`, `--actions`, `--tokens`, `--wall`), `--concurrency`, and `--retry-failed` apply to runs and sweeps.

### Package exports

`@manzanita/terrarium` ships TypeScript source (private during development; install locally via `npm pack`).

| Import path | Contents | Guide |
| --- | --- | --- |
| `@manzanita/terrarium` | Core, runner, actors, and `defineProject` | — |
| `@manzanita/terrarium/core` | `compose`, `World`, `Scenario`, `Phase`, `Score`, `Check`, `Judge`, `Oracle`, `Random`, `Clock`, `Gate`, `EndTurn` | — |
| `@manzanita/terrarium/runner` | `run`, `fork`, `replay`, `verifyReplay`, `sweep`, `matrix`, `summary`, `metrics`, `reliability`, `passK`, `simultaneous` | [Forks](packages/runner/FORKS.md) · [Oracles](packages/runner/ORACLES.md) |
| `@manzanita/terrarium/actors` | `scripted`, `native`, `nativeReplay`, `Context`, `operations`, `exposure` | [Native actors](packages/actors/README.md) |
| `@manzanita/terrarium/testing` | `story(plan)` (`given`, `tick`, `golden`), `idle` | — |
| `@manzanita/terrarium/store` | `saveBundle`, `readBundle`, `listBundles`, `scanBundles`, `markRunning` | [Bundle format](packages/store/README.md) |
| `@manzanita/terrarium/mcp` | `claudeCode`, `attach`, `spawn`, `transcript`, `linkCalls` | [MCP & Claude Code](packages/mcp/README.md) |
| `@manzanita/terrarium/judgment` | `Judgment`, `jev`, `probability`, `choice`, `score` (TypeSafe `jev-1.14.0`) | [Judgment](packages/judgment/README.md) |
| `@manzanita/terrarium/process` | `processActor` (optional Alchemy `AI.Process` seat adapter) | [AI.Process](packages/process/README.md) |
| `@manzanita/terrarium/trajectory` | `trajectory`, `ndjson`, `roles` (per-seat NDJSON exporter) | [Trajectories](examples/trajectory/README.md) |
| `@manzanita/terrarium/project` | `defineProject`, `loadProject` | [Projects & CLI](packages/cli/README.md) |

## Example worlds

Every bundled example runs and replays offline against committed fixtures — no hosted model or credential required.

| Example | What it demonstrates | Try it offline |
| --- | --- | --- |
| [**Lemonade**](examples/lemonade/world.ts) | Minimal tutorial world: one aggregate, view, seeded weather phase, replay | `npm run lemonade` |
| [**Kiosk**](examples/kiosk/RULES.md) | 200-day vending machine operations, local LLM sweeps ([results](examples/kiosk/RESULTS.md)), [supplier negotiation oracle](examples/kiosk/NEGOTIATION.md), [forking](packages/runner/FORKS.md), and [native vs. Claude Code MCP](packages/mcp/README.md) | `./bin/terrarium.mjs dash --demo --root fixtures/runs`<br>`./bin/terrarium.mjs run --world kiosk --actor greedy --seed 7` |
| [**Pager**](examples/pager/README.md) | 8-minute outage diagnosis, private fault injection, policy `Check`s linked to commands | `node --import tsx examples/pager/demo.ts`<br>`./bin/terrarium.mjs dash --demo --root fixtures/pager` |
| [**Helpdesk**](examples/helpdesk/README.md) | Multi-turn customer support, simulated caller + recorded LLM `Judge`, `pass^k` reliability & coverage | `./bin/terrarium.mjs sweep --world helpdesk --epochs 4 --root runs/helpdesk --quiet`<br>`./bin/terrarium.mjs dash --demo --root fixtures/helpdesk` |
| [**Desk**](examples/desk/README.md) | 4-week studio assistant, long-horizon commitments, calendar conflicts, mid-run takeover forks | `node --import tsx examples/desk/demo.ts`<br>`./bin/terrarium.mjs dash --demo --root fixtures/desk` |
| [**Bazaar**](examples/bazaar/README.md) | Simultaneous 3-seat sealed-bid auction, atomic multi-aggregate Domain `Decision`s, optional `AI.Process` seat | `node --import tsx examples/bazaar/demo.ts`<br>`./bin/terrarium.mjs dash --demo --root fixtures/bazaar` |
| [**DykeBench**](examples/dykebench/README.md) | 52-week neighborhood bar: perishable stock, payables, community requests, tempting offers, typed `Judgment` verdicts on free text | `./bin/terrarium.mjs sweep --world dykebench --root runs/dykebench --quiet`<br>`./bin/terrarium.mjs serve --world dykebench --claude sonnet` |
| [**Judgment**](packages/judgment/README.md) | Typed `probability`, `choice`, and `score` oracle via TypeSafe (`jev-1.14.0`, stubbed offline) | `node --import tsx examples/judgment/run.ts` |
| [**Durable**](examples/durable/README.md) | Same Kiosk running on local SQLite Cloudflare Durable Objects across 3 `workerd` restarts | `node --import tsx examples/durable/demo.ts` |
| [**Trajectory**](examples/trajectory/README.md) | Per-seat NDJSON export verified with a stdlib-only Python reader | `./bin/terrarium.mjs export durable-almond --root fixtures/durable \| python3 examples/trajectory/read.py` |

<details>
<summary>Optional: run Kiosk with local Qwen2.5 0.5B and SmolLM2 360M weights</summary>

`npm run models` downloads ~780 MB of public GGUF weights and `llama-server` on Apple silicon (on other platforms, point `TERRARIUM_LLAMA_SERVER` at your binary). No account or credential is required.

```sh
npm run models
./bin/terrarium.mjs sweep --actors qwen,smol,greedy --seeds 1,2,3,4,5 --root runs
./bin/terrarium.mjs run --world kiosk --supplier record
```

To inspect the paired native vs. Claude Code MCP evidence without installing weights or a client, run `node --import tsx examples/kiosk/verify-harness.ts` or open `./bin/terrarium.mjs dash --demo --root fixtures/harness`.

</details>

## Writing a world

1. **Model the domain.** Define aggregates, events, commands, and views with Alchemy Domain. Tag every actor-visible command and view with `Gate`, include `EndTurn` on each role API, keep runner commands private, and list private read models in `graderViews` (world construction fails if any role exposes one).
2. **Compose and configure.** Pass your parts to `compose(...)` to attach `Episode`, `Clock`, history projection, and the tick saga. Wire view/policy layers, `unitMs`, ordered `phases`, `observe` (split into `visible` and `grader`), `graders`, and optional `oracles` or `stop` into `World(...)`.
3. **Keep dynamics deterministic.** Inside `phases`, draw only from `random` with explicit key paths (for example `random.pick(["weather", tick], ...)`) and schedule immediate or delayed private commands via `write` / `after`. Never read wall-clock time or `Math.random()` inside `decide` or `evolve`.
4. **Test before running models.** Use `story(plan)` from `@manzanita/terrarium/testing`: spread `fixture.given` into a Domain `Story` to unit-test rules, run `fixture.tick(n, actor)` to simulate `n` turns, and run `fixture.golden(actor)` to verify JSON round-trip replay.
5. **Register and inspect.** Export `defineProject({ worlds: [...] })` with optional public `metadata` (labels, descriptions, value formats, opening fields) and run `terrarium sweep` and `terrarium dash --project ./terrarium.ts`.

## Verify & develop

```sh
npm run check          # TypeScript typecheck
npm run purity         # Static guard against wall-clock / Math.random in decide & evolve
npm test               # Unit and integration tests (including the README sample)
npm run verify         # Offline replay of Lemonade + 91 committed episodes (6 native)
npm run test:consumer  # Pack, install, sweep, fork, and replay Bookshop in a temp project
```

To check interrupted turns and trajectory exports as well (requires Python 3), run `node --import tsx examples/trajectory/demo.ts`.

For design background and early technical probes, see [Terrarium-handoff-spec.md](Terrarium-handoff-spec.md) and [FINDINGS.md](FINDINGS.md).

## License

[FSL-1.1-ALv2](LICENSE). The package is private during development.
