# Terrarium

Terrarium runs short, inspectable agent experiments in TypeScript. A world is an Alchemy Domain model with a clock, role APIs, seeded choices and graders. Every run gets a fresh in-memory host. A replay checks the ordered domain events and the score at each tick.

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

## Write a world

1. Define aggregates and views with Domain. Tag each actor-visible command and view with `Gate`, implement view validation and specify all four API lists. Include `EndTurn`. Keep runner commands and grader views private.
2. Use `compose` to add Episode, Clock, the settlement stream, history projection and tick saga. Supply view and policy layers to `World`. A `Scenario` validates the seed, history, config, brief and limits. Starting events import once per fresh host.
3. Define ordered phases. Read aggregates through Effect, draw from a stable seed path, then call `write` or `after` with a stable target. A delay is a positive number of simulated ticks. The runner applies due writes before the named phases. Each command commits separately. A process restart requires replay.
4. Supply an observation with separate visible and grader state. Score the initial state at tick zero and every settled tick. Scripts see only role clients. A role is an application boundary for trusted in-process code. Run external harnesses separately.

Replays submit the accepted actor commands and regenerate derived writes once. They retain stream, sequence, payload, command ID and correlation ID. Volatile telemetry and host timestamps are outside event equality. An empty delivery queue is insufficient for completion. The runner also checks saga status and the per-tick settlement marker.

## Check changes

```sh
npm run check
npm run purity
npm test
```

The syntax guard checks local `decide` and `evolve` handlers for direct wall-clock and random reads. Review imported helpers separately. See [FINDINGS.md](FINDINGS.md) for the original probes and [the handoff](Terrarium-handoff-spec.md) for design sketches.

## License

[FSL-1.1-ALv2](LICENSE). The package is private during development.
