# Read one seat’s trajectory

Terrarium exports one ordered stream per role as UTF-8 newline-delimited JSON. The [Python reader](read.py) uses only the standard library. It can inspect a saved file offline without installing Node, TypeScript or any model.

```sh
python3 examples/trajectory/read.py examples/trajectory/samples/operator.ndjson
python3 examples/trajectory/read.py examples/trajectory/samples/cobalt.ndjson
```

The [Kiosk operator](samples/operator.ndjson) starts with assets worth 10,920 cents. The first purchase and its retry share the ID `purchase`. The operator finishes with 14,095 cents after five days, a return of 3,175 cents. In [Bazaar](samples/cobalt.ndjson), Cobalt trails by 30 cents on day 2, gains 20 cents on day 3 and finishes 10 cents behind.

## Export an episode

From the repository root after `npm ci --ignore-scripts`, run one of these commands. The exporter reads the file store with manifest and checksum verification. It needs no running world, network, provider key or inference call.

```sh
./bin/terrarium.mjs export durable-almond --root fixtures/durable | python3 examples/trajectory/read.py
./bin/terrarium.mjs export run-ea129ef321adeb0b8093fa6b --root fixtures/bazaar --role cobalt
./bin/terrarium.mjs export run-ea129ef321adeb0b8093fa6b --root fixtures/bazaar --out .test-artifacts/trajectories
```

With multiple seats, choose a role for stdout or provide a separate output directory. The last command prints a list of files under `<out>/<episode-id>/<encoded-role>.ndjson`. Each file is published independently with owner-only permissions on a local filesystem supporting hard links. Identical repeats are safe. A conflicting file stops publication and leaves prior files intact.

The [TypeScript API](../../packages/trajectory/index.ts) also accepts an already verified bundle. `trajectory` yields one record at a time and `ndjson` returns the complete text for a role. JSON values in the iterator can reference the input recording. Treat them as read-only.

```ts
import { readBundle } from "@manzanita/terrarium/store"
import { roles, trajectory } from "@manzanita/terrarium/trajectory"

const saved = await readBundle("fixtures/durable", "durable-almond")
for (const role of roles(saved)) {
  for (const row of trajectory(saved, role)) {
    if (row.type === "turn") console.log(row.tick, row.reward)
  }
}
```

## Version 1

A stream starts with one `episode`, has one `turn` per attempted tick for that role, and ends with exactly one `end`. Each record takes one line including the final newline.

| Record | Meaning |
| --- | --- |
| `episode` | Format `terrarium.trajectory`, version 1, run ID, world and scenario identities and versions, role, epoch, public brief, objective, starting score and lineage. Parent cuts are inclusive, nearest parent first. An empty array means no parent. |
| `turn` | Tick number, actor, inherited prefix flag, boundary, opening state, ordered calls, settlement flag, closing state, score, reward and any evidence gaps. The actor can change at a fork. |
| `end` | Status and exact reason, attempted turn count, settled tick count, call count, last settled score and total reward. A failed or interrupted run can have one final unsettled turn. Suspended durable cursors must finish before export. |

**Available versus observed.** Opening and closing states contain the role’s public projection. Solo opening uses the previous settlement. A simultaneous seat has its own recorded opening. An absent seat has no observations. Only a successful read records the view result that crossed the gateway. The state at close, scores and rewards are later evidence. Keep them out of the actor’s input for the same turn.

**Calls.** A read or command has a dense, seat-local index, operation, input, outcome and output. A recorded command ID links retries. Duplicate attempts, rejection tags and interrupted calls stay in their original order. Calls linked to the same recorded model response share a local `decision` number. A null decision means there is no such link. A batch was chosen together, so its earlier results could not influence its later calls. An implicit end appears in `boundary`. Only an actor-issued EndTurn appears under calls.

**Missing evidence.** A field like `{"available":true,"value":null}` is an observed null. Unavailable fields carry a reason of `absent`, `unrecorded`, `unsettled` or `interrupted`. Gaps flag missing seat metadata, fewer attempts than the turn recorded or disagreement with the accepted input journal. No lost attempt is reconstructed. A counter cannot reveal every possible missing rejection.

**Reward.** Select the first numeric Score in definition order that belongs to the role. An unassigned Score is eligible only in a solo world. Reward equals the closing score minus the previous score for maximization, with the sign reversed for minimization. There is no allocation to individual commands. Missing either score makes the reward and cumulative return null. Relative wealth can move while a role is absent. The total includes inherited turns. Filter on `inherited` before computing the replacement actor’s return.

**Privacy.** This projection omits grader state, hidden scenario data, oracle and model transcripts, sibling actions, raw events, transport metadata and global positions. It relies on the world to implement its public views correctly. Public text, tool arguments, IDs and receipts can still carry sensitive information. Keep the files private. The export provides an evaluation record. Training and Inspect-format logs are separate decisions.

## Reproduce the checks

```sh
node --import tsx --test tests/trajectory.test.ts
python3 -B examples/trajectory/test_reader.py
node --import tsx examples/trajectory/demo.ts
```

[The demo](demo.ts) checks the Python reader’s totals against the underlying bundles and compares both samples byte for byte. [The saved report](results.json) covers 91 episodes, 103 seat streams and 630 turns. The SHA-256 digest covers the concatenated streams in directory, episode ID and role order. The reader checks structure, ordering, arithmetic and termination. It cannot authenticate a plausible edit. Keep the original checked bundles for replay.
