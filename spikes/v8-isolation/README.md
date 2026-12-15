# V8 · Can 100 fresh episodes coexist without sharing state?

**Yes, for this workload.**

[run.ts](run.ts) provides `Domain.InMemory` with `Effect.provide(bank, {local: true})` per episode. Two barriers hold all 100 hosts open before writes and again before teardown. They reuse every account key and command ID. Each host has its own posting amount. The probe checks all replies, versions, stored events, final view and state. It samples memory every 20 commands and at barriers.

Each run completed 20,000 in-process commands including setup, checks and teardown. All 100 balances differed as expected. Zero mismatches.

| Measurement | [First run](output.txt) | [Clean install](repeat.txt) |
| --- | ---: | ---: |
| Elapsed ms | 3,817.8 | 2,708.9 |
| RSS, baseline → open → full (MiB) | 169.8 → 171.1 → 337.3 | 170.0 → 170.6 → 363.9 |
| Process peak RSS through workload, before final GC (MiB) | 338.8 | 382.5 |
| Sampled peak JS heap (MiB) | 229.7 | 224.0 |
| After close and GC, heap / RSS (MiB) | 38.5 / 340.9 | 38.6 / 364.3 |

One process, one aggregate and one view per host. This establishes a lower bound for this model. It gives no maximum capacity, process isolation for untrusted code or assurance that resident pages return to the OS. The shared [bank declarations](../bank.ts) are reused across hosts.

From the project root after `npm ci --ignore-scripts`, rerun with

```sh
node --expose-gc --import tsx spikes/v8-isolation/run.ts
```

[Captured output](output.txt)
