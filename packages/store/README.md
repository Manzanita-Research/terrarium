# Local episode store, schema 1

Import from `packages/store/index.ts`. All four functions take a local runs directory as their first argument. Choose a stable episode ID of 1–200 ASCII letters, digits, hyphens or underscores, starting with a letter or digit. Use consistent casing on case-insensitive filesystems.

| Function | Result |
| --- | --- |
| `markRunning(root, episode)` | Publishes the supplied episode metadata as an incomplete marker before work starts. |
| `saveBundle(root, bundle)` | Stages, verifies and commits the bundle under `bundle.episode.id`. A prior call to `markRunning` is optional. |
| `readBundle(root, id)` | Returns a verified plain `Bundle`. Rejects for absent, incomplete, unsupported or damaged records. |
| `listBundles(root)` | Returns entries sorted by ID, or an empty array for a missing root. Checks each bundle independently and retries a failed inspection once in case a writer just published. |

The entry's `status` describes storage. A `ready` entry includes the episode, even when the run failed. An `incomplete` entry includes the marker's episode, whose status is provisional. Check the storage status first. `unsupported` indicates an unknown integer schema. `corrupt` covers missing files within a committed directory, malformed data, unsafe paths and integrity errors. Both include an error message. Errors accessing the root itself propagate.

## Committed directory

Each `root/<id>/` contains UTF-8 files. Writers append LF to each JSON document and each NDJSON row. Empty journals have zero bytes. Array order is preserved.

| Path | Contents |
| --- | --- |
| `episode.json` | Entire `bundle.episode`, including `schema: 1`, matching ID, scenario, actor and any additional metadata |
| `inputs.ndjson` | Accepted inputs in dispatch order, with unique command IDs |
| `events.ndjson` | Facts with their original envelopes in journal order |
| `trace.ndjson` | All trace steps including rejections, duplicates, observations, view versions and model records |
| `snapshots/<tick>.json` | One snapshot per settled tick, starting at `0.json`, without zero padding |
| `scores.json` | Entire scores object, including final values and curve |
| `manifest.json` | `{schema: 1, id, generation, sha256}` with a fresh UUID and a map from each payload path above to the lowercase SHA-256 hex digest of its exact bytes |

Supply plain JSON data without credentials. Additional fields within records pass through unchanged under JSON serialization. Optional properties set to `undefined` disappear. Non-finite numbers fail the write. The store never calls the runner, loads a world or redacts payloads.

Readers derive paths locally and check the manifest, record shapes, nondecreasing ticks, per-stream event sequences, contiguous trace steps from 1, accepted action order, read versions and snapshot/score agreement. Trace variants share `operation`, `step`, `tick`, `role`, `actor` and `outcome`. A non-completed episode may have records from the next unfinished tick or no snapshots if interrupted before the initial measurement. Replay remains responsible for checking world semantics. Checksums detect accidental damage and provide no authentication.

## Publication and recovery

1. Both writers create the root as needed. They refuse existing completed or limited results, unsupported versions and damaged records. Calling either writer again on a valid incomplete marker restarts that ID.
2. A temporary file is renamed to `root/.running-<id>.json`. On retry of a failed or abandoned run, its entire directory moves unchanged to `root/.history-<generation>/` after the marker is in place. Keep these archives for diagnosis. Listing ignores them.
3. A save writes into a fresh `root/.stage-*/`, writes the manifest last and reads the staged data back through the same verifier. Renaming the directory to `root/<id>/` publishes the result atomically. A committed directory takes precedence over any leftover marker. Marker removal is best effort.
4. After a process interruption, retry incomplete IDs. Temporary `.tmp-*` and `.stage-*` debris is ignored. A directory with a missing manifest counts as corrupt and requires inspection before reuse.

Use a local filesystem with atomic same-directory rename. This protocol handles process interruption without promising power-loss durability. Give each ID one active worker. The marker supports resumption and provides no lease. Independent IDs can run concurrently. Dashboard scans can span multiple publications. Use a trusted parent path and keep other processes from swapping directories during access. The store rejects symlinks at the root, episode and snapshots directories and at files it reads.

Run the local store tests with `node --import tsx --test tests/store.test.ts`.

## Native recovery

The sweep writes recorded responses to an episode-specific hidden directory before dispatching their tools. Each record carries a digest and the exact public prompt. The directory is cleared after successful or limited publication. A restarted cell reconstructs its world from scratch, reusing a recorded response only when the position, model and prompt match. A mismatch fails visibly. A request interrupted before recording may still be repeated. Keep the runs directory private because prompts and tool results are part of the research record.
