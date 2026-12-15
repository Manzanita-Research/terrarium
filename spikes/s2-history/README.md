# S2 · Can a fresh host recover recorded history?

**Yes, for the bank’s aggregate and view state.**

[run.ts](run.ts) adds a public projection over both event types in [the bank](../bank.ts). It upserts by stream and sequence, serializes to JSON in memory, decodes by schema and imports on a second host using `{event, at}`, the original command ID and `expectedVersion: seq - 1`. This fixture commits one event per command. For several events in one command, import that group together. Both logs are checked against the two known per-instance stores through `Model.Internals` for diagnostics only.

All four events were captured and reimported. Account, ledger and balance view read 75 each on both hosts. Stream, key, sequence, command ID, time and payload matched. The two ledger events took their own command IDs as correlation IDs, losing the original cause. The import ran no mirror commands. `control.commits` held four positions on the first host and none on the second. A projection observes deliveries, so its cross-stream arrival order is no general commit order.

See [aggregate import](https://alchemy.run/domain/aggregate/) and [projections](https://alchemy.run/domain/projection/). The pinned `src/Model.ts` lines 79–90 mark `Internals` as internal. There is no public whole-host dump in the examined clients. Preserve an independent ordered journal for replay. This test recovers neither timers nor workflow progress.

From the project root after `npm ci --ignore-scripts`, rerun with

```sh
node --import tsx spikes/s2-history/run.ts
```

[Captured output](output.txt)
