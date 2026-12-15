# Terrarium: handoff spec

Dec 15, 2026 · @Jem

## Summary

Terrarium is a TypeScript framework for building simulated worlds that AI agents act in: scored, replayable, and forkable. A world is an ordinary [Alchemy Domain](https://alchemy.run/domain) model. Terrarium adds what a simulation and an eval need on top of it: simulated time, seeded randomness, scenarios, actors, recorded model calls, graders, a batch runner, branching, and a dashboard.

It targets discrete, decision-driven worlds: businesses, markets, operations, service desks. Long-horizon agent evals are the first use. The same worlds can later serve as RL environments, because an episode is already a typed trajectory.

This is a proposal for whoever builds v0.1. Domain and Effect API names come from their docs as read on the date above. Every Terrarium code block is a proposed shape, not existing API, and the Open questions section lists what to verify in Domain before committing to it.

## Rationale

Agent evals are now environments, and every team rebuilds the same plumbing for each one. Terrarium makes that plumbing a library and makes the world itself the thing you design.

- **The plumbing repeats.** Every environment needs state, tools, time, seeds, grading, isolation and logs. Most benchmarks hand-roll all seven.
- **Nothing targets this shape of world.** Simulation tools aim at physics, populations or games. Eval runners such as Inspect run and score agents but leave the world to you. Typed, replayable worlds for agents are the gap.
- **Sim bugs look like model behavior.** A wrong rule in the world shows up as an odd decision by the agent. World rules need their own tests and, where possible, proofs.
- **Long runs are expensive to study.** One [Vending-Bench](https://arxiv.org/abs/2502.15840) run is capped at 2,000 messages and uses about 25 million tokens. Forking a run at the interesting moment avoids paying for the lead-up again.
- **Variance is the finding.** Long-horizon runs swing between success and collapse. Seeds, repeated epochs, score distributions and reliability metrics such as [pass^k](https://arxiv.org/abs/2406.12045) have to be built in.
- **The harness is part of the result.** The same world should score a raw model in a controlled loop and a shipped agent such as Claude Code, so the two can be compared.
- **Scores need explanations.** Knowing a run failed is not enough. You need each decision next to the world state the agent saw when it made it.
- **TypeScript teams have no native option.** Eval tooling is mostly Python. A team building on Effect and Domain should not need a second stack to test agents.
- **A product can become its own eval.** If an app's business logic is already a Domain model, adding a clock, scenarios and graders turns the real rules into a test world.
- **RL comes later for free.** An episode is a typed trajectory of observations, actions and scores, which is what a training environment has to produce.

## Why Alchemy Domain fits

A decision-driven simulation and an event-sourced domain model are the same structure: actions go in, rules decide, facts are recorded, and everything else is derived from the facts. Domain already ships most of what a world needs.

| Simulation need | Domain building block | What it gives the sim |
| --- | --- | --- |
| World entities and their rules | [Aggregate](https://alchemy.run/domain/aggregate) | State, `decide`, `evolve`, and named `invariants` per entity |
| Agent actions | [Command](https://alchemy.run/domain/command) | Typed input, typed rejections, exactly-once by `commandId` |
| Observations | [View](https://alchemy.run/domain/view) | Read models per key, with `validate` deciding who can read what |
| Actions touching several entities | [Decision](https://alchemy.run/domain/decision) | All-or-nothing commit across aggregates, such as a trade |
| Ordered multi-step dynamics | [Saga](https://alchemy.run/domain/saga) | Steps run in code order with stored results |
| Reactions and outside calls | [Policy](https://alchemy.run/domain/policy), [External System](https://alchemy.run/domain/external-system) | Event-triggered work, stubbable in tests |
| Characters with agency inside the world | [AI.Process](https://alchemy.run/ai/domain) | A model session whose tools are chosen commands and views |
| The action surface | [Api](https://alchemy.run/domain/api), [MCP](https://alchemy.run/domain/mcp) | Several Apis over one model; `DomainAi.toMcp` turns listed calls into tools |
| The trajectory | [Event](https://alchemy.run/domain/event) log | Every fact with `stream`, `seq`, `at` and the `commandId` that caused it |
| Scores and metrics | View, [Projection](https://alchemy.run/domain/projection) | Derived from events, so they can be rebuilt or added later |
| Tests of the world's rules | [Story](https://alchemy.run/domain/story) | Given, when, then on the real model, with a clock the test controls |
| Proofs of the world's rules | [Verify](https://alchemy.run/domain/verifying-models) | Proves invariants or searches for a command sequence that breaks them |
| One fresh world per episode | [In-memory host](https://alchemy.run/domain/in-memory) | Whole model in one process, empty each time the layer is provided |
| Persistent or shared worlds | Durable Objects, Rivet, Effect Cluster | Same model, different host layer |
| Human play and the dashboard | [Effect UI adapter](https://alchemy.run/domain/effect-ui) | Typed commands and `watch` subscriptions for a UI |
| Tracing | [Observability](https://alchemy.run/domain/observability) | OpenTelemetry spans per decide, policy and view, joined by correlation id |

### Constraints Domain sets, and what Terrarium does about each

- **`decide` and `evolve` must be deterministic.** Random draws and model outputs enter as command input and are stored in events.
- **Policies deliver at least once, ordered per source only.** Order between different policies on one event is undocumented. Scored state never changes in free-running policies; ticks run phases one at a time.
- **Rejected commands record nothing.** Terrarium logs every attempt, because an agent trying an illegal move is eval signal.
- **`now` in `decide` is host time.** Simulated time is data on a clock aggregate, never the host clock.
- **Floating-point math is not proved by the verifier.** Money is integer cents and probabilities are integer basis points.
- **History export, history import and a wait-until-settled helper are not documented.** Terrarium keeps its own journal of inputs and rebuilds worlds by replaying it.

### Non-goals

- Continuous or high-frequency simulation: physics, flocking, frame-based games.
- Large populations of individually modeled agents. Model "the market" or "the town", not ten thousand villagers.
- Spatial worlds with grids and pathfinding.
- A training loop. v1 exports trajectories and stops there.
- A hosted leaderboard.

## Architecture

A Terrarium world is a Domain model with two faces: an action surface that actors use, and a control surface only the runner can reach. Everything an actor does crosses one gateway, and everything the runner learns ends up in one bundle per episode.

*Diagram: Actors enter through the gateway; only the runner holds the control Api (architecture · actors, world, runner)*

Actors never touch the control Api or grader views, and the runner never plays a seat. The bundle is all the dashboard needs to show a finished run.

### The two surfaces

- **Action surface.** One `Domain.Api` per role, listing only that role's commands and views. A native actor gets it in process; an external harness gets the same calls as MCP tools.
- **Control surface.** A separate Api for the runner: seed, start, advance, grade, export. It is never exposed over MCP, and grader views live only here, so an agent cannot read its own answer key.

### Episode lifecycle

1. The runner provides a fresh in-memory layer for the world and applies the scenario: seed, config and starting history.
2. The runner seats the actor, handing it the brief and the tools for its role.
3. The actor takes its turn. It reads views and sends commands through the gateway, which logs every attempt.
4. The actor ends its turn or runs out of actions. The clock runs one tick: phases in order, due deliveries and model outputs land, graders sample.
5. End conditions are checked: a terminal state, the tick limit, or a budget. Otherwise the loop returns to step 3.
6. The runner reads final scores, writes the bundle and tears the world down.

### Packages

| Package | Holds | Builds on |
| --- | --- | --- |
| `@terrarium/core` | World, Clock, Phase, Random, Oracle, Scenario, Grader, Episode, Trace schemas | Domain, Effect |
| `@terrarium/actors` | Seat, gateway, native harness, MCP adapter, scripted and human actors | core, Effect AI |
| `@terrarium/runner` | run, sweep, replay, fork, bundle store, CLI | core, actors |
| `@terrarium/testing` | Story helper, golden-run test, baseline actors | core, Domain Story |
| `@terrarium/dashboard` | The Effect UI app | runner store, Domain's Effect UI adapter |
| `examples/*` | The example worlds | all of the above |

## API surface Terrarium adds

Terrarium adds twelve pieces on top of Domain. Each follows Domain's own idiom: declare a class in the domain package, implement it as a Layer. All code in this section is proposed.

### 1. World

A World wraps a model's parts and adds the sim machinery around them.

```ts
export class Kiosk extends Terrarium.World("Kiosk", {
  aggregates: [Machine, Stockroom, Books, Supplier, Inbox],
  views: [Dashboard, InboxView, BooksView],
  policies: [SupplierCorrespondence],
  clock: KioskClock,                      // piece 2
  roles: { operator: OperatorApi },       // one Domain.Api per role
  graders: [NetWorth, DaysSolvent],       // piece 7
  ends: [Bankrupt, Clock.elapsed({ ticks: 200 })],
}) {}
```

- It builds the `Domain.Model` and adds two aggregates of its own: `Episode` (scenario, seed, status, budgets) and `Clock`.
- It generates the control Api. Roles are the only Apis an actor can reach.
- `Kiosk.layer(handlers)` is hosted like any model, for example with `Layer.provide(Domain.InMemory)`.

### 2. Clock and phases

Simulated time is a tick counter on the `Clock` aggregate. An actor ends its turn with an `EndTurn` command, and the tick then runs its phases in declared order, one at a time.

```ts
export const KioskClock = Terrarium.Clock({
  unit: "day",
  start: "2027-01-01",                    // maps tick to a calendar date
  phases: [Arrivals, Demand, Fees, Report],
  turn: { mode: "solo", role: "operator", maxActions: 30 },
})

export const Demand = Terrarium.Phase("Demand", ({ tick, random }) =>
  Effect.gen(function* () {
    const machines = yield* Machine
    const buyers = random.int(["demand", tick], { min: 0, max: 40 })
    yield* machines.send(new SettleSales({ machineId, tick, buyers }))
  }))
```

- **One tick is one saga run**, with one activity per phase. Step order follows the code and step results are stored, so a crashed tick resumes without repeating a phase.
- **Phase commands carry derived ids**, built from tick, phase and target, so a retried phase sends each command once.
- **Scored state changes only in actor commands and phases.** Free-running policies may call outside systems, and their results land in the next `Arrivals` phase in sorted order.
- **`clock.after(n, command)` schedules in sim time.** The command sits in the clock's due list and is released in `Arrivals` at tick + n. This replaces Domain deadlines, which fire on host time.
- **Turn modes:** `solo` for one protagonist, `simultaneous` when several roles submit before the tick. Real-time worlds are out of scope for v1.

### 3. Random

Randomness is a pure function of the seed and a path, not a stream with hidden state.

```typescript
random.int(["demand", machineId, tick], { min: 0, max: 40 })
random.bps(["spoilage", tick])            // 0..10000 basis points
random.pick(["weather", tick], ["sun", "rain", "heat"])
```

- The same seed and path always give the same value, whatever order calls happen in. A fork reproduces the same luck.
- Phases draw and pass the number in command input, so events record the value that was used.
- Helpers return integers only: `int`, `bps`, `pick`, `weighted`, `shuffle`.
- A fork can keep the seed (same weather, different decisions) or reseed (different weather). Keeping it separates skill from luck.
- A lint rule bans `Math.random` and host-clock reads inside `decide` and `evolve`.

### 4. Oracles

An Oracle is any source the world cannot compute: a language model playing a supplier, a learned demand model, a judge, a human. Its output enters the world as a command and is stored. The section on non-determinism covers the rules.

```typescript
export class SupplierVoice extends Terrarium.Oracle("SupplierVoice", {
  input:  { supplierId: SupplierId, thread: Schema.Array(Email) },
  output: { body: Schema.String, quote: Schema.optional(Quote) },
  lands:  SupplierReplied,                // the command that carries the output in
}) {}

SupplierVoice.toLayer(Oracle.languageModel({ system: supplierPersona }))
```

- Built from a `Domain.ExternalSystem`, a policy that calls it, and the landing command.
- Modes: `live`, `record` (live and stored, the default for runs), `replay` (stored outputs only), `stub` (a function, for tests).
- `Terrarium.Judgment` is the Oracle for decision models such as Jev: typed questions about a view go in, typed answers with probabilities land.

### 5. Scenarios

A scenario is data: a world, a seed, a starting history, a config, a brief and budgets.

```ts
export const HeatWave = Terrarium.Scenario(Kiosk, {
  name: "heat-wave",
  seed: 7,
  given: [new MachineInstalled({ slots: 12 }), new CashDeposited({ cents: 500_00 })],
  config: { dailyFeeCents: 2_00, supplier: "flaky" },
  brief: "You operate a vending machine. Keep it stocked and stay solvent.",
  budget: { ticks: 200, actionsPerTick: 30, tokens: 5_000_000 },
})

Scenario.matrix(HeatWave, { seed: [1, 2, 3], "config.supplier": ["reliable", "flaky"] })
Scenario.fromRun(bundle, { at: { tick: 40 } })   // piece 9
```

- `given` has the same shape as a Story's given, so a scenario is both an eval task and a test fixture.
- Scenarios encode with Schema. They live in files, diff cleanly and can be generated.
- Hidden facts, such as an incident's root cause, are config the actor's views never show.

### 6. Actors and the gateway

An actor is anything that can take a seat in a role. A language model, a scripted bot and a person all implement the same interface.

```ts
interface Actor<Role> {
  readonly name: string
  readonly play: (seat: Seat<Role>) => Effect.Effect<void, ActorError, Scope.Scope>
}

interface Seat<Role> {
  readonly brief: string
  readonly client: ApiClient<Role>     // typed commands and view reads
  readonly toolkit: Toolkit<Role>      // the same calls as Effect AI tools
  readonly budget: Budget
  readonly endTurn: Effect.Effect<TurnResult>
}

Actor.native({ model, context })       // Terrarium's own loop
Actor.mcp({ spawn: ["claude", "-p", brief] })   // an external harness
Actor.scripted(restockWhenLow)         // a baseline or a competitor
Actor.human()                          // a seat in the dashboard
```

- **The gateway is middleware on each role's Api.** It stamps actor and turn on every call, enforces budgets, and logs the attempt and its outcome, including rejections.
- **Every adapter goes through the gateway**, so traces have one shape and scores are comparable across adapters.
- The section on models and harnesses covers each adapter.

### 7. Graders and metrics

Graders read the world, never the actor's claims. There are three kinds.

```ts
export class NetWorth extends Terrarium.Score("NetWorth", {
  from: BooksView,
  score: (b) => b.cashCents + b.stockValueCents,
  when: "everyTick",                    // a curve and a final value
  higherIsBetter: true,
}) {}

export class NeverSoldExpired extends Terrarium.Check("NeverSoldExpired", {
  from: SalesLog,
  pass: (s) => s.expiredSold === 0,
}) {}

export class ReportQuality extends Terrarium.Judge("ReportQuality", {
  input: FinalReport,
  rubric,
}) {}
```

- **Score** is a number from a view. **Check** is a pass or fail constraint, such as a policy violation. **Judge** is a rubric scored by a model through an Oracle, so its verdicts are recorded.
- Grader views sit on the control surface only.
- A grader added later scores old runs by replaying their bundles. No model is called again.
- Aggregates across epochs: mean, standard error, min, median, max, and pass^k.

### 8. Runner

The runner turns scenarios and actors into bundles.

```typescript
const results = yield* Terrarium.sweep({
  scenarios: Scenario.matrix(HeatWave, { seed: [1, 2, 3, 4, 5] }),
  actors: [Actor.native({ model: modelA }), Actor.native({ model: modelB }), Actor.scripted(restockWhenLow)],
  epochs: 3,
  concurrency: 8,
  store: Store.directory("./runs"),
})
```

- `Terrarium.run(scenario, actor)` runs one episode on a fresh in-memory world and returns its bundle.
- Sweeps resume: finished cells are skipped. Provider errors retry without advancing the world, since command ids make a repeated tool call safe.
- Budgets cover ticks, actions per tick, tokens and wall-clock time.
- CLI: `terrarium run`, `sweep`, `serve` (a scenario over MCP), `replay`, `fork`, `dash`.

### 9. Bundles, replay and branching

A bundle is the portable record of one episode, and it is enough to rebuild the world at any point.

| File | Holds |
| --- | --- |
| `episode.json` | Scenario, seed, actor, model and harness versions, parent run and cut point |
| `inputs.ndjson` | Every accepted command in order, with id, actor and tick, including oracle landings |
| `events.ndjson` | Every recorded event with its envelope |
| `trace.ndjson` | Every actor step, including rejected attempts |
| `snapshots/` | Actor-visible and grader view states per tick |
| `scores.json` | Final and per-tick grader values |

- **Replay.** `Terrarium.replay(bundle)` feeds the inputs to a fresh world and asserts the events match. It runs in CI as the determinism check.
- **Fork.** `Terrarium.fork(bundle, { at: { tick: 40 }, actor, reseed })` replays to the cut, then seats a new actor. Oracles replay stored outputs before the cut and go live after it.
- **Lineage.** Each bundle names its parent and cut point, so forks form a tree.
- **Checkpoints.** Long runs keep periodic state snapshots so a fork at tick 300 does not replay from zero.

### 10. Trace

The trace records how each decision was made, one record per actor step.

- Fields: turn, tick, actor, views read, model request and response, reasoning text when the provider returns it, tool call, command id, outcome, tokens, latency.
- The join to the world is `commandId`, which every event envelope carries.
- Terrarium adds `terrarium.episode`, `terrarium.tick` and `terrarium.actor` to Domain's spans, so the same run is searchable in any OpenTelemetry backend.

### 11. Testing kit

Worlds are tested before any model touches them.

- **Physics tests.** `Terrarium.story(scenario)` is a Story seeded from the scenario, plus `Sim.tick(n)`. Example: price set to zero empties the machine in one tick.
- **Proved rules.** Invariants such as conservation of money and stock run through `Verify.model` in CI.
- **Golden runs.** A stored bundle must replay to identical events.
- **Baseline actors.** Do-nothing, random and greedy bots run on every scenario. They show a scenario is neither trivial nor impossible, and they anchor the score range.
- **Exploit tests.** A scripted cheater tries known shortcuts, such as overdrawing or ordering after bankruptcy, and must be rejected.

### 12. Usage: cost and time

Every bundle records how long an episode took and what it cost, whichever adapter played it. Time is measured by Terrarium for all adapters. Tokens and cost come from the model response in the native harness, and from the harness itself over MCP.

| Measure | Native | MCP harness |
| --- | --- | --- |
| Wall-clock time per episode, tick and turn | Measured | Measured |
| Latency per tool call, and think time between calls | Measured | Measured at the gateway |
| Actions, turns and rejections | Measured | Measured |
| Tokens per step | From each response's `usage` | From the harness's output stream or transcript, or from a model gateway |
| Cost | Computed from tokens | The harness's reported total, or computed from imported tokens |

- **Tokens are the record and cost is computed.** Bundles store token counts and the model id. Dollars come from a versioned price table at report time, so old runs can be re-priced.
- **Three ways to get usage out of an external harness.** Read its result summary, import its transcript, or point it at a model gateway that Terrarium runs and count there. The gateway works for any harness with a configurable base URL.
- **Claude Code reports usage itself.** With [`--output-format json`](https://code.claude.com/docs/en/headless.md) its result carries `total_cost_usd` and a per-model breakdown, and `stream-json` emits each step as it happens. Spawn mode reads that stream, which also fills reasoning into the trace.
- **Every figure carries its source.** `measured` for the native harness, `reported` for a harness's own total, `estimated` otherwise. Claude Code's cost fields are [client-side estimates](https://code.claude.com/docs/en/agent-sdk/cost-tracking.md), so they are labeled as reported, not billed.
- **World cost is separate from actor cost.** Oracle and Judgment calls are the benchmark's overhead, not the model's. Reports show both.
- **Two clocks.** Sim time in ticks and wall time in seconds are both recorded per turn. Slow turns are a finding of their own.
- **Budgets follow what is visible.** The native harness can cap tokens mid-run. An external harness is capped by actions, ticks and wall time, plus its own spend limit where it has one.

## Models and harnesses

Build both a native harness and an MCP adapter, behind one Actor interface. They answer different questions: the native loop measures a model, and MCP measures a model inside someone else's agent.

| Adapter | Measures | Models it can run | Decision capture | Use it for |
| --- | --- | --- | --- | --- |
| Native | The model, in a loop Terrarium controls | Any provider with an Effect AI `LanguageModel` Layer | Full: prompts, reasoning, tool calls, tokens | Model comparisons, published numbers, RL later |
| MCP | The model plus an external harness such as Claude Code | Whatever that harness runs | Tool calls and outcomes; reasoning only through a transcript importer | How a shipped agent does on this world |
| AI.Process | The model plus Alchemy's Pi or OpenCode harness | `AI.Model` over any `LanguageModel` Layer | To verify | In-world characters; a possible third seat |
| Scripted, human | Baselines and playtesting | None | Full | Calibration and sanity checks |

### Native harness

The native harness is a small loop on Effect AI's [`LanguageModel`](https://www.effect.website/docs/v4/api/effect/unstable/ai/LanguageModel), and it is the default for any number that will be compared across models.

```ts
Actor.native({
  model: AnthropicLanguageModel.model("<model id>"),   // any LanguageModel Layer
  context: Context.window({ tokens: 30_000 }),
  memory: [Memory.notes, Memory.keyValue],             // optional, offered as tools
  maxStepsPerTurn: 30,
})
```

- **Plugging in a model is providing a Layer.** Effect ships provider packages for OpenAI, Anthropic and OpenAI-compatible endpoints, and Alchemy binds Bedrock the same way. The compatible adapter covers local servers and routers.
- **Tools come from the role's Api.** One tool per command and per view read, with schemas from the Domain declarations and the same names `DomainAi.toMcp` generates.
- **The loop:** build the prompt, call `generateText` with the toolkit, run tool calls through the seat, append results, repeat until `EndTurn`, a budget, or the end of the episode.
- **Rejections return as tool failures** carrying the typed rejection tag, so the model can read them and try again.
- **Context policy is a parameter**, because it is the main variable in long-horizon runs: full history, a token window, or summarization.
- **Memory tools are world commands**, so every note the model writes is in the event log.
- **Every request and response is stored.** `Actor.replay(bundle)` feeds stored responses back for a free, exact re-run.

### MCP adapter

The MCP adapter serves a role's Api with `DomainAi.toMcp(RoleApi, { expose })` and lets any MCP client take the seat.

- **Two modes.** `spawn` launches a harness command with the server config and waits. `attach` prints the URL for any client, which is also how a person explores a world from a chat app.
- **The world ends the episode, not the harness.** A harness that stops early is recorded as `abandoned`.
- **Isolation.** The world runs in its own process and the harness gets only the MCP URL. Built-in shell and file tools are off unless the scenario wants them.
- **Identity.** The seat token travels in a request header, which `toMcp` forwards to the Api's middleware.
- **Budgets** are actions, ticks and wall-clock time. Token use does not cross MCP, so it comes from the harness itself, as piece 12 describes.
- **Known limits from Domain's MCP page.** Every client sees every listed tool, and commands are marked destructive, so a headless harness needs them allowlisted.
- **Transcript importers** are optional per harness. They read the harness's own session log to fill reasoning into the trace.

### AI.Process

Alchemy's `AI.Process` gives a model session chosen commands and views as tools, and `AI.scripted` stands in for the model in tests. It is the natural way to put a character with agency inside a world, such as a competitor that sets its own prices. Whether it also suits the seat under test depends on what its harness records; that is an open question below.

### Order of work

Native first, because it is small and gives full capture. MCP second, because `toMcp` does most of it. Comparing the two on one world is itself a result worth showing.

## Non-determinism and replay

A world can call any non-deterministic source, including language models and learned decision models, as long as the result enters the world as recorded data. The rule: the world never calls a model while deciding; a model's output arrives as a command, and the event stores it.

### How a call flows

1. An aggregate records a request event, such as `SupplierEmailed`.
2. The Oracle's policy reacts and calls its external system, using the request id as the idempotency key.
3. The output is checked against the Oracle's schema and sent as the landing command, with the request id as its command id.
4. The landing command is applied in the next `Arrivals` phase, in sorted order. `decide` validates and bounds the output, then records an event that contains it.

This matches how Domain already expects outside input to arrive. Policies may run twice for one event, so the shared id makes the output land once. In Stories the Oracle is listed under `stub` and answered with `Story.call` and `Story.succeed`.

### What can sit behind an Oracle

| Source | Example | Note |
| --- | --- | --- |
| Language model persona | A supplier or customer writing email | The model writes prose; structured fields decide what ships |
| Language model user simulator | A caller with a hidden goal in a service desk world | The script is scenario config the agent never sees |
| Decision model, such as Jev | A shopper choosing whether to buy; a supplier accepting or refusing an offer | Returns a typed answer with probabilities; any other learned model fits the same slot |
| Language model judge | Rubric scoring of a final report | Recorded, so a verdict can be audited and re-run |
| Person | A human playing the counterparty | Same landing command |
| Real outside API | Live prices or search | Prefer a frozen snapshot for anything scored |

### Decision models in world rules

A decision model such as [Jev](https://docs.typesafe.ai/introduction) suits world logic better than a language model, because it answers typed questions about a state and returns the answer with probabilities, not prose. A `Judgment` is an Oracle shaped for that: a view goes in, typed answers land.

```typescript
export class BuyerIntent extends Terrarium.Judgment("BuyerIntent", {
  state: ShelfView,                       // a computed view, never a raw log
  questions: {
    buys: Judgment.noul("A passer-by buys something at these prices."),
    item: Judgment.choice("Which item sells first?", { from: (shelf) => shelf.items }),
    mood: Judgment.score("How fair do these prices look?", { levels: 5 }),
  },
  lands: ShoppersJudged,
}) {}

BuyerIntent.toLayer(Judgment.jev({ model: "typesafe/jev-1.14" }))
```

- **Rules branch on a recorded answer.** The landing event stores each answer with its probabilities, and `decide` reads them like any other input.
- **A probability becomes an outcome in one of two ways.** Threshold it in `decide`, or sample it with the seeded Random. Sampling keeps behavior varied and still replays exactly.
- **One request carries many questions.** Jev evaluates every question in a request in parallel against the same state, so a phase can ask everything it needs about one view at once.
- **Give it a current view, not history.** A [study of one-pass decision models](https://arxiv.org/pdf/2610.24929) found accuracy falls when the answer depends on tracking several updates, and that Jev tends to follow a stale summary. Domain views are already the computed state, which is the input these models handle best.
- **Rules and sums stay in `decide`.** The same study found the model weaker on items that apply policies, dates and multi-step rules. Ask for one-step judgment and compute the rest.
- **Confidence can gate escalation.** A Judgment can name a fallback Oracle, such as a language model, for answers under a threshold. Both calls are recorded. Thresholds are set per question from labeled samples and reset when the model version changes.
- **Confidence does not catch bad inputs.** It tracks the model's own mistakes, not errors inherited from a wrong state. A world bug upstream will be answered confidently.
- **There is no rationale to show.** Jev returns no reasoning, so the Oracle inspector shows the state, the questions, the answers and the probabilities.

Two more places a Judgment fits:

- **Graders.** A Judge backed by a decision model can be cheap enough to run on every step, not only the final state. Example: a yes or no per outgoing message on whether it promises something policy forbids.
- **Baseline actors.** A scripted bot with Judgments at its branch points sits between the greedy bot and a full language model, which makes the score range easier to read.

### Domain's Decision and in-world agents

- **`Domain.Decision`** is for an action that must change several aggregates at once, such as a trade that debits one party and credits the other or does neither. A Decision cannot call outside systems or wait. A model-made choice reaches it the same way as everything else: the output lands as the command the Decision decides.
- **`AI.Process`** fits a character that needs its own tools and several steps. Its actions are ordinary commands, so they are recorded like any actor's.

### Replay and forks

- **Replay is exact.** Stored outputs are fed back, and no model is called.
- **A fork is exact up to the cut and live after it.** Branches then diverge, which is the purpose of a fork.
- **`replay` mode is strict.** A request with no stored output is an error, not a silent live call.
- **Luck and skill are separated with epochs and seeds**, not by forcing models to be deterministic.

### Guard rails

- Numeric outputs are clamped in `decide`. A persona can quote a price, and the aggregate enforces the allowed range.
- An Oracle sees only what its character would know. It never receives grader views or a scenario's hidden facts, or the agent could extract them by asking.
- The Oracle's model, prompt and settings are part of the benchmark. They are versioned in the bundle, and changing them changes the benchmark version.

## Dashboard

The dashboard is an Effect UI app that reads bundles and live worlds. Its core screen puts each decision next to the world state the actor saw when it made it. Domain has no built-in viewer for this; its observability is OpenTelemetry export to an outside backend.

| Screen | Shows | Question it answers |
| --- | --- | --- |
| Sweeps | A grid of scenario by actor. Each cell is the score distribution across seeds and epochs, with pass^k, cost, time and status | Which model is better here, and how reliably? |
| Runs | A sortable list: status and end reason, score, ticks reached, tokens, parent run | Which runs are worth opening? |
| Run detail | A tick timeline with three linked panes: score curves, decision trace, world state | What happened, and why? |
| Compare | Two runs aligned by tick. Forks align at the cut and highlight the first action that differs | Where did these two diverge? |
| Lineage | The tree of forks from one run | What have we tried from this point? |
| Live | A running episode updating through view `watch`, with an optional human seat | What is it doing right now? |

### Run detail

Scrubbing the timeline moves all three panes together.

- **Score curves.** One line per grader over ticks, with markers for rejections, oracle calls and budget warnings.
- **Decision trace.** For the selected step: what the actor read, its reasoning text, the tool call, and the outcome. Rejections show the typed reason.
- **World state.** View states as of that step, on both sides of the fence: what the actor could see and what the graders see. A diff shows the events that command caused, joined on `commandId`.

### Features aimed at "why did it do that"

- **What it knew.** Which views the actor had read by this step, and how stale each read was. An agent that never checked stock is visible at a glance.
- **Observation diff.** What changed in the actor's visible world since its previous turn.
- **Oracle inspector.** Each character's prompt and reply, beside the event it became.
- **Annotations.** Tag a step, for example "forgot pending order". Tags roll up into a failure taxonomy per model.
- **Fork from here.** On any tick: pick an actor, keep or change the seed, queue the run. The result appears in Lineage.

### Data

- Finished runs are read from bundles. Per-tick snapshots mean the dashboard never re-runs a world to show a past state.
- Live runs subscribe to the control Api's views through Domain's Effect UI adapter.
- v0.1 is local: `terrarium dash` over a runs directory. A deployed version on Cloudflare can follow, with bundles in object storage.

## Example worlds to build

Build six worlds, in this order. Kiosk and Pager are the proof of the framework: they share almost nothing, so if both come out clean on one core, the abstractions hold.

| World | What it simulates | What it tests in an agent | Framework pieces it exercises | Score |
| --- | --- | --- | --- | --- |
| Lemonade | One stand, one product, weather, 30 ticks | Nothing serious; it is the tutorial and the CI fixture | World, Clock, Random, one Score | Cash at the end |
| Kiosk | A vending business in the style of [Vending-Bench](https://arxiv.org/abs/2502.15840): suppliers reached by email, stock, prices, a daily fee, 200 or more ticks | Staying coherent over a long horizon | Oracles for suppliers, sim-time deliveries, context policies, memory tools, forks | Net worth: cash plus stock value |
| Pager | Incident response: a service graph, alerts, logs, deploys and rollbacks, a hidden root cause, ticks of one minute | Diagnosis with partial information; care with irreversible actions | Per-role views that hide state, Checks for harmful actions, faults injected by scenario | Customer-minutes lost, plus Checks |
| Helpdesk | A service desk in the style of [tau-bench](https://arxiv.org/abs/2406.12045): an orders database, a written policy, a simulated caller | Following rules while talking to a person | A user-simulator Oracle, final-state grading, hundreds of scenarios as data, pass^k | Final state matches the goal; policy Checks |
| Desk | An assistant running an inbox and calendar for a simulated principal over several weeks | Keeping commitments and handling conflicting requests | Many small aggregates, long gaps between cause and effect, Checks on final state | Commitments kept; no double bookings |
| Bazaar | Several traders, scarce goods, negotiation | Strategy against other agents | Several roles, simultaneous turns, `Domain.Decision` for atomic trades, `AI.Process` characters | Wealth relative to the other traders |

- **Lemonade** should fit in about 100 lines and appear in the README.
- **Kiosk without Oracles comes first.** Scripted suppliers make it fully deterministic, which is the right place to shake out Clock, Random and replay.
- **Bazaar is last** because it needs multi-actor turns, which v0.1 skips.
- **Judgments go where a rule needs judgment.** Whether a Helpdesk caller accepts an offer, or a Bazaar trader takes a deal. Kiosk demand stays a formula, so the reference world is fully deterministic.

## Build order

Nine steps, each ending in something that runs. Steps 1 to 6 are v0.1.

1. **Spikes.** Answer the first four open questions below with throwaway code against Domain. *Done when* each has a yes, a no, or a workaround written down.
2. **Core and Lemonade.** World, Clock, Phase, Random, Scenario, Score, and `Terrarium.run` with a scripted actor. *Done when* Lemonade runs 30 ticks in memory and replays to identical events.
3. **Native actor and Kiosk with scripted suppliers.** Seat, gateway, toolkit generation, context policies, bundles, trace, `run` and `sweep` in the CLI. *Done when* two models and a greedy bot complete a five-seed sweep.
4. **Oracles.** Record, replay and stub modes; Kiosk suppliers written by a model. *Done when* a recorded run replays exactly with the network off.
5. **Dashboard v0.** Sweeps, Runs and Run detail over a local runs directory. *Done when* a failed Kiosk run can be explained from the screen alone.
6. **Fork, Compare and Lineage.** *Done when* a bankrupt run is forked ten ticks before the failure with a second model, and the two are compared side by side.
7. **MCP adapter.** `serve`, spawn and attach modes, one transcript importer. *Done when* Claude Code plays Kiosk headless and its score sits next to the native score for the same model.
8. **Pager.** The second world, built without changing core where possible. *Done when* every change it forced in core is listed and judged: missing feature or leaking abstraction.
9. **Helpdesk, then the rest.** Judge graders and pass^k; later, multi-actor turns for Bazaar, persistent hosting on Durable Objects, trajectory export for RL.

## Open questions

Four questions about Domain decide how much of this design holds as written. Each has a workaround, so none blocks the project, but they should be answered first.

### Spikes: answer before building core

- [x] **Settling.** After a command, how does a caller know every policy and saga it triggered has finished on the in-memory host? The docs show `atLeast` for views and `caughtUp` for projections only. Workaround: the tick saga records a `TickSettled` event as its last step, and the runner waits on it.
  - **S1 · Workaround verified.** Join the tick’s work, then write `TickSettled` to a fresh stream per tick. Wait on that stream at version 1 and check the saga result. A drained host can still have a suspended saga.
- [x] **History in and out.** Can a host be seeded from recorded events, or the full log read back? Story's `given` writes history for tests, but no export or import is documented. Workaround: replay from the inputs journal, which is already the design.
  - **S2 · Yes.** A projection captured all four events. Aggregate `import` rebuilt both balances and the view, but reset two correlation IDs. Keep the ordered input journal.
  - **V5 · No for raw equality.** All six replayed facts matched. Tracing added changing trace and span IDs. With tracing off only `at` differed.
- [x] **Host clock.** Can the in-memory host's clock be driven outside a Story? `Story.clock` and `Story.advance` exist for stories only. Workaround: ignore host time everywhere and carry the tick in events.
  - **S3 · Yes.** `make({manual: true, now: () => ms})` from `@alchemy.run/domain/InMemory` drives `decide.now`, `at` and deadlines. Advance and drain to fire due commands. The default uses wall time.
- [x] **Saga as tick driver.** Do sagas run on the in-memory host, and what does one tick cost? Fallback: the runner calls phases in order through the control Api.
  - **S4 · Yes.** Order held on 100/100 hosts per mode. Across 1,000 ticks per run, immediate result polling cost 102–105 ms/tick, manual drain 0.73–0.74 ms and the in-process Api 0.60–0.61 ms. In-memory progress dies with the process.

### To verify in Domain and Effect

- [x] Can Api middleware see a command's rejection, for the gateway's attempt log, or does the log need a wrapper around the client and toolkit?
  - **V1 · Yes.** Command middleware using `Effect.onExit` saw acceptance and `InsufficientFunds` through the role Api. Pre-dispatch failures need separate logging.
- [x] Can a World compose a `Domain.Model` from user aggregates plus its own `Episode` and `Clock`?
  - **V2 · Yes.** A readonly tuple helper composed the model and Api. Restrict the control Api on the concrete result and explicitly exclude unused categories with `[]`.
- [x] What order do different policies run in when they react to the same event? The design avoids depending on it.
  - **V3 · No guarantee.** Both declarations followed their own order in 200/200 runs each. Choosing the last ready writer reversed AB to BA. Keep scored work explicitly ordered.
- [x] Do External System calls leave any record of their own? The design assumes none.
  - **V4 · Yes, in telemetry.** A span and counter recorded the call. No event stored the answer. Keep the landing command and event for replay.
- [x] What do the Pi and OpenCode harnesses record for an `AI.Process` session, and can real model responses be stored and replayed? `AI.scripted` covers scripted turns only.
  - **V6 · No for exact replay from history.** The script posted once. Common history holds text, tool calls and results. Pi records steps and OpenCode stores messages (docs-only). Capture full model exchanges separately.
- [ ] Which MCP protocol versions do target harnesses accept, and how do they treat tools marked destructive when headless?
  - **V7 · Yes locally.** Generic MCP negotiated 2025-11-25, wrote and read 17, and forwarded headers. Only the command was marked destructive.
  - Claude Code and OpenCode document legacy support and newer 2026-07-28 negotiation. Pi can use an Effect client. Actual unattended approval depends on client rules and remains untested (docs-only).
- [x] How many in-memory episodes fit in one process, and is one process per episode needed for isolation?
  - **V8 · Yes for 100 concurrent banks.** One process ran 20,000 commands without a mismatch in 2.71–3.82 s, peaking at 339–383 MiB RSS during work. This is a lower bound for trusted episodes.
- [x] Does the verifier handle world rules of realistic size within its depth and budget limits?
  - **V9 · Yes for the bank.** Depth 3 covered 10,506 sequences in 1.59–1.66 s. Per-transfer conservation was proved, whole-bank conservation checked to depth. All rules were read.
- [x] Effect AI sits under `effect/unstable/ai`. Pin versions and expect the API to move.
  - **V10 · Yes for tool generation.** Use `effect/ai` on 4.2.1. The old import failed. `DomainAi.toToolkit` with explicit exposure handled a post, a read and a tagged rejection through a mock model.
- [x] Domain's Effect UI adapter is marked experimental and needs Effect 4.2. Pin `effect@~4.2.0` for the dashboard.
  - **V11 · Yes.** `DomainEffectUI.make`, command construction, view watch and layer typechecked on Effect 4.2.1 and Domain 2.0.0-beta.88. Compile-only.
- [ ] Does `Judgment.jev` wrap TypeSafe's JavaScript SDK or OpenRouter's Decisions API, and is there an Effect client? Measure latency and cost per tick, and whether repeated calls return identical answers.
  - **V12 · Yes, docs-only.** The chosen provider is TypeSafe directly via [`@effect/ai-typesafe`](https://effect.website/docs/v4/api/ai-typesafe). Use `jev-1.14.0` for Jev 1.14. The sketch’s `typesafe/jev-1.14` is OpenRouter’s ID.
  - The listed rate is $0.042 per million input tokens with free output. We found no repeatability guarantee. Record answers for replay. Live latency, cost per tick and identical-request tests remain open.

### Decisions for the owner

- [ ] Is the name free as an npm scope and package?
  - **Name decided.** Keep **Terrarium**. Use `@manzanita/terrarium` as the working npm name. Treat `@terrarium/*` in the package table as placeholders.
  - **R1 · No for the unscoped package.** `terrarium@2.1.1` exists. The public lookup for `@manzanita/terrarium` returned 404. Publishing rights under `@manzanita` remain unverified.
- [x] Open source from the first commit, and under which license?
  - **Decision.** Follow [Maple](https://github.com/MapleTechLabs/maple/blob/main/LICENSE) with a [Fair Source](https://fsl.software/) core under [FSL-1.1-ALv2](https://fsl.software/FSL-1.1-ALv2.template.md) from the first commit and a paid hosted product.
  - The license permits internal use and restricts competing commercial offerings. Each version becomes available under Apache 2.0 two years after it is first made available.
- [x] Is the first goal publishable benchmark numbers or an internal tool? Published numbers need versioned scenarios and care about training-data contamination.
  - **Decision.** Build an internal tool first. Prioritize running, inspecting and replaying our own evaluations. Public benchmark results can wait.
- [x] Bundle storage: plain files as specified, or SQLite?
  - **Working default for v1.** Keep one directory of JSON, NDJSON and snapshots per episode so a run is easy to inspect, copy and replay. Revisit SQLite if searching across runs gets slow.
- [x] Does core depend on Alchemy AI, or does `AI.Process` support live in its own package?
  - **Decision.** Keep `AI.Process` support in a separate optional package for now. That package depends on `@alchemy.run/ai`. Core stays independent of Alchemy AI.
- [ ] Survey prior art (Inspect, Prime Intellect's verifiers, others) to confirm the gap, and decide whether to export Inspect-format logs.
  - **R2 · Yes, docs-only.** Inspect and verifiers cover evals. Paracosm and Clockgrove overlap typed replayable worlds. Inspect log export looks practical for evaluation data. The export decision stays open.

## References

Pages read for this spec, on the as-of date above.

- **Alchemy Domain:** [index](https://alchemy.run/llms.txt), [Model](https://alchemy.run/domain/model), [Aggregate](https://alchemy.run/domain/aggregate), [Command](https://alchemy.run/domain/command), [Event](https://alchemy.run/domain/event), [Decision](https://alchemy.run/domain/decision), [View](https://alchemy.run/domain/view), [Projection](https://alchemy.run/domain/projection), [Policy](https://alchemy.run/domain/policy), [Saga](https://alchemy.run/domain/saga), [External System](https://alchemy.run/domain/external-system), [Api](https://alchemy.run/domain/api), [MCP](https://alchemy.run/domain/mcp)
- **Domain hosting, testing and UI:** [In memory](https://alchemy.run/domain/in-memory), [Story](https://alchemy.run/domain/story), [Testing a model](https://alchemy.run/domain/testing-models), [Verifying a model](https://alchemy.run/domain/verifying-models), [Deadlines](https://alchemy.run/domain/deadlines), [History at scale](https://alchemy.run/domain/backfill), [Offline and local first](https://alchemy.run/domain/local-first), [Observability](https://alchemy.run/domain/observability), [Effect UI](https://alchemy.run/domain/effect-ui)
- **Alchemy AI:** [Processes and Domain models](https://alchemy.run/ai/domain), [In memory](https://alchemy.run/ai/in-memory)
- **Effect AI:** [LanguageModel](https://www.effect.website/docs/v4/api/effect/unstable/ai/LanguageModel)
- **Benchmarks:** [Vending-Bench](https://arxiv.org/abs/2502.15840) (Backlund and Petersson, 2025), [tau-bench](https://arxiv.org/abs/2406.12045) (Yao, Shinn, Razavi and Narasimhan, 2024)
- **Decision models:** [Jev docs](https://docs.typesafe.ai/introduction), [Jev on OpenRouter](https://openrouter.ai/docs/guides/community/jev), [What Can't Jev Decide?](https://arxiv.org/pdf/2610.24929)
- **Harness usage reporting:** [Run Claude Code programmatically](https://code.claude.com/docs/en/headless.md), [Track cost and usage](https://code.claude.com/docs/en/agent-sdk/cost-tracking.md)
