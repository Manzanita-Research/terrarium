# V4 · Do External System calls leave a record of their own?

**Yes, in telemetry. No automatic event was recorded.**

[run.ts](run.ts) handles a 5-cent posting in a policy. A local `Rates.quote` returns `{fee: 7}`. The handler makes no landing write. After a manual drain the probe checks the aggregate store, view, stream registry, commits, native Effect spans and metric snapshot.

One Posted event, balance 5, zero registered streams and one commit. The `Domain.external Rates.quote` client span had system and operation attributes, and this in-process tracer saw the value on the ended span’s exit. `domain.external.calls` counted one `ok`. No durable record or exporter payload follows from an in-memory span.

See [observability](https://alchemy.run/domain/observability/) and `@alchemy.run/domain/src/ExternalSystem.ts` lines 23–80. The optional internal call recorder used for tests is absent here. Keep the oracle request and checked result explicitly for replay.

From the project root after `npm ci --ignore-scripts`, rerun with

```sh
node --import tsx spikes/v4-external/run.ts
```

[Captured output](output.txt)
