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
| `episode` | Format `terrarium.trajectory`, version 1, run ID, world and scenario identities and versions, role, epoch, public brief, objective, starting score and lineage. Parent cuts are inclusive, nearest parent first. An empty array means no parent. Each new edge records the policy, whether the seed changed, restoration path and original prefix digest. Older ancestors may have only ID and tick. Raw seeds stay private. |
| `turn` | Tick number, actor, inherited prefix flag, boundary, opening state, ordered calls, settlement flag, closing state, score, reward and any evidence gaps. The actor can change at a fork. |
| `end` | Status and exact reason, attempted turn count, settled tick count, call count, last settled score and total reward. An interrupted turn sets `tail` to `unsettled`. A later seat that never got a turn has `tail` set to `not-reached` and no extra record. Otherwise `tail` is null. Suspended durable cursors must finish before export. |

**Available versus observed.** Opening and closing states contain the role’s public projection. Solo opening uses the previous settlement. A simultaneous seat has its own recorded opening when collection gets to it. Collection is sequential. The world must keep earlier submissions sealed until settlement. An absent seat has no observations. Only a successful read records the view result that crossed the gateway. The state at close, scores and rewards are later evidence. Keep them out of the actor’s input for the same turn.

**Calls.** A read or command has a dense, seat-local index, operation, input, outcome and output. A recorded command ID links retries. Duplicate attempts, rejection tags and interrupted calls stay in their original order. Calls linked to the same recorded model response share a local `decision` number. A null decision means there is no such link. A batch was chosen together, so its earlier results could not influence its later calls. An implicit end appears in `boundary`. Only an actor-issued EndTurn appears under calls.

**Missing evidence.** A field like `{"available":true,"value":null}` is an observed null. Unavailable fields carry a reason of `absent`, `unrecorded`, `unsettled` or `interrupted`. Gaps flag missing seat metadata, an attempt count that differs from the charged action count after allowing for implicit ends and calls outside budget or disagreement with the accepted input journal. No lost attempt is reconstructed. A counter cannot reveal every possible missing rejection.

**Reward.** Select the first numeric Score in definition order that belongs to the role. An unassigned Score is eligible only in a solo world. Reward equals the closing score minus the previous score for maximization, with the sign reversed for minimization. There is no allocation to individual commands. A missing score at a settled boundary makes the affected reward and cumulative return null. A final unsettled turn has no reward and leaves the settled total intact. Relative wealth can move while a role is absent. The total includes inherited turns. Filter on `inherited` before computing the replacement actor’s return.

**Privacy.** This projection omits grader state, hidden scenario data, oracle and model transcripts, sibling actions, raw events, transport metadata and global positions. It relies on the world to implement its public views correctly. Public text, tool arguments, IDs and receipts can still carry sensitive information. Keep the files private. The export provides an evaluation record. Training and Inspect-format logs are separate decisions.

## Check a handoff

The [recorded family](recordings/) includes a Kiosk restored from its day 1 checkpoint with a new seed and a second handoff after day 3 that kept that seed. Verify the second cut against the first child’s exported observations and calls.

```sh
./bin/terrarium.mjs export child --root examples/trajectory/recordings --out .test-artifacts/trajectories
./bin/terrarium.mjs export grandchild --root examples/trajectory/recordings | python3 examples/trajectory/read.py --parent .test-artifacts/trajectories/child/operator.ndjson
```

The reader compares the actual seat records through the cut, allowing the inherited flag to change. The bundle prefix digest covers the full private recording and is provided for correlation. Checking a public file against a parent cannot verify private data.

The same directory includes a real deadline inside a read, an actor failure and an abandoned three-seat round. For the timed-out seller, the first day closes at 6,300 cents with a gain of 1,300. The day 2 read is interrupted. Its missing answer and unsettled score do not erase that gain. The abandoned round records a submission from the first buyer and a final read from the second. The vendor never plays that round.

## Reproduce the checks

```sh
node --import tsx --test tests/trajectory.test.ts
python3 -B examples/trajectory/test_reader.py
node --import tsx examples/trajectory/demo.ts
```

[The demo](demo.ts) checks the Python reader’s totals against the underlying bundles and compares both samples byte for byte. [The saved report](results.json) covers 91 regular episodes plus six additional recordings, 111 seat streams and 657 turns. Nine seat streams are checked directly against their parent. The SHA-256 digest covers the concatenated streams in directory, episode ID and role order, followed by the extra captures. The reader checks structure, ordering, arithmetic and termination. It cannot authenticate a plausible edit. Keep the original checked bundles for replay.

To repeat the fault injection, run `node --import tsx examples/trajectory/record.ts` once with an empty `runs/trajectory-cases` directory. Then use `node --import tsx examples/trajectory/demo.ts runs/trajectory-cases`. Each run uses a fresh clock. Parent fingerprints include the original timing evidence, so the digest can differ across captures.
