# Taking over a run

A cut includes the entire tick, including settlement and scoring. At tick zero the starting facts are in place. A fork after day 9 plays its first new turn on day 10. The original file is never rewritten.

```ts
import { Effect } from "effect"
import * as Terrarium from "@manzanita/terrarium"
import { readBundle, saveBundle } from "@manzanita/terrarium/store"
import { Kiosk, greedy } from "../../examples/kiosk/world.ts"

const source = await readBundle("fixtures/runs", "run-a869168738c5e62d7439b30c")
const at = { tick: 9 }
const plan = Terrarium.Scenario.fromRun(source, { at })
console.log(plan.remaining)
const branch = await Effect.runPromise(Terrarium.fork(source, { world: Kiosk, at, actor: greedy }))
await saveBundle("runs", branch)
await Effect.runPromise(Terrarium.replay(Kiosk, branch))
```

For an in-process result the world is remembered in a weak map. For a bundle read from disk, supply the original world as above or call `fork(Kiosk, source, options)`. No executable path is loaded from an episode. Use a known world, a matching role and an unspent budget. Step, actor and provider traces include inherited history for inspection. The replacement actor starts a new context. It may read the current role views and the frozen `seat.history` list of settled public observations through the cut. Private grades, transcripts and future records stay with the runner. A native actor's initial reads still come from its configured views.

## Reproduce the two-model handoff

```sh
# Replay the committed pair with no model installation.
./bin/terrarium.mjs replay run-a869168738c5e62d7439b30c --root fixtures/runs
./bin/terrarium.mjs replay fork-4cadca4a-6fd3-48f4-bac5-683793d8576b --native --root fixtures/runs
node --import tsx --test tests/fork.test.ts tests/comparison.test.ts

# To generate a new fork, work from a writable copy.
mkdir -p runs
cp -Rn fixtures/runs/. runs/
npm run models
./bin/terrarium.mjs fork run-a869168738c5e62d7439b30c --at 9 --actor qwen --root runs
./bin/terrarium.mjs dash --demo --root runs
```

Use `--models DIR` for an existing GGUF installation. Use `--reseed 17` to change the future random path. Use `--journal` to disable checkpoint import. The CLI and viewer save each completed fork under a new ID. Select **Lineage** in the viewer and choose the fork, then **Compare**. For a quick offline experiment choose **Greedy** on day 9 of the SmolLM2 run. For a supplier scenario the dashboard offers a stub or a recorded local Qwen supplier. Pass `--supplier stub` in the CLI to avoid local inference for new messages.

| Kiosk v1, seed 1 | SmolLM2-360M-Instruct-Q4_K_M | Qwen2.5-0.5B-Instruct-Q4_K_M |
| --- | ---: | ---: |
| Run | `run-a869168738c5e62d7439b30c` | `fork-4cadca4a-6fd3-48f4-bac5-683793d8576b` |
| Net worth after day 9 | $64.20 | $64.20 |
| First action on day 10 | Set price to $2.25 | Refill 10 |
| Day 10 sold / closing cash | 0 / $40.00 | 7 / $55.75 |
| Day 10 net worth | $59.20 | $69.35 |
| Bankruptcy | Day 19 | Day 28 |
| Final net worth | $14.20 | $1.10 |
| New actor calls | 19 | 19 |
| New supplier calls | 0 | 0 |

The two runs first differ on step 41. Refill put stock in the machine, which made the day's seven sales possible. The child lasted nine days longer and finished with less stock value. This single branch compares decisions under matched draws. It cannot establish a model ranking.

The [offline test](../../tests/fork.test.ts) checks all 65 prefix events including causal IDs, accepted inputs, snapshots and scores, zero new prefix calls and the first new model prompt. All 219 child events replay from the saved branch alone. The parent manifest is unchanged. Neither role incurred an API fee. Local compute has a cost outside these API totals.

## Check a longer control

Run `node --import tsx examples/kiosk/checkpoints.ts` to compare a day 180 handoff with and without checkpoint import. The control runs Greedy for 200 days. With a day 175 checkpoint the host executes five catch-up ticks before seating the operator. The journal path executes 180. Both reproduce all 1,621 events and the $1,442.65 final score for seed 7. The script reports local elapsed times per attempt, including the last 20 live turns.

## What crosses the cut

- The episode records its parent ID, original actor, world and scenario versions, inclusive cut, seed choice, remaining budget, prefix checksum and restoration method. The top-level actor and configuration describe the replacement. A reseed changes draws strictly after the selected tick. Nested forks retain the earlier changes that actually took effect.
- Each host starts fresh. Before handing over, the runner submits accepted actor inputs, re-executes phases and reactions, and requires an exact recorded response for every oracle request through the cut. It compares ordered envelopes, inputs, grades and both halves of each snapshot. A missing response or inconsistent journal fails at the restore stage. A paid delivery or resolved reply already queued for later stays queued. A new request goes to the configured provider. In-process callers supply a provider for each configured oracle up front, or choose strict playback and supply records. Recordings of future requests in the parent are ignored.
- Time and token allowances deduct prior actor tokens and measured turn plus settlement times. Restore time is excluded from the child’s remaining wall limit. New billing excludes rows marked `inherited`. Reported run duration includes rebuilding the host. An interrupted turn is outside the eligible prefix.
- Checkpoints are optional and require a world with all pending work represented by the clock. The runner cannot detect hidden timers or work kept by an individual world. Leave checkpointing off whenever pending work can escape the clock. Kiosk opts in every 25 ticks by default. Use `checkpointEvery: 0` to disable creation and `checkpoint: false` to force a journal fork. A checkpoint binds the pending queue to a SHA-256 checksum of the journal, scenario, state, grades and trace. This detects accidental changes in local files. It provides no authentication of their author.
- The in-memory host imports the settled event prefix in stream batches grouped by command. It drains each batch before importing the next to preserve cross-stream view order. It rebuilds receipts and projections, checks the clock queue and published state, and retains the source causal IDs. It then replays only the gap to the cut. Aggregate reconstruction is linear in the events imported. This saves prefix decisions, phase runs and reactions. A broken checkpoint falls back to a fresh journal host. A failed handoff or live turn never silently repeats a model call.
