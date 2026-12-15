# S4 · What does an ordered tick cost?

**Yes, sagas run in memory.**

[run.ts](run.ts) executes one saga per tick, with four named `effect/workflow` activities. Each sends one Post and one Book in sequence, using explicit tick/phase/target IDs. The fallback awaits the same eight commands through `Control.clientInProcess`. Each mode first runs 100 independent one-tick hosts, then 1,000 sequential ticks on a separate host. Timings include command work and the completion wait. Host setup and checks are outside the timer. Assertions join `control.commits` to the stored events by stream and index, check every ID in order and compare both balances.

Every mode preserved order on 100/100 hosts and all 8,000 timed commits in each run. The figures below are elapsed means for this fixture, including polling. A first check before completion incurs a retry starting at 100 ms. Allow about two minutes for a rerun.

| Wait strategy | [First run](output.txt), ms/tick | [Clean install](repeat.txt), ms/tick |
| --- | ---: | ---: |
| Saga, immediately await `run.result` | 102.328 | 105.140 |
| Saga, manual drain then `run.result` | 0.738 | 0.728 |
| Runner, `Control.clientInProcess` | 0.611 | 0.604 |

`Domain.InMemory` wraps the same `make().layer` used here to retain diagnostics (`@alchemy.run/domain/src/InMemory.ts` lines 2209–2211). `alchemy/src/Workflows.ts` lines 315 and 395–403 implement the result polling delay. The [saga guide](https://alchemy.run/domain/saga/) recommends one command per step. Multiple sends worked, but they are separate commits. Workflow state lives in memory (`InMemoryWorkflows.ts` lines 62–69). No process restart guarantee follows from this test.

From the project root after `npm ci --ignore-scripts`, rerun with

```sh
node --import tsx spikes/s4-saga/run.ts
```

[Captured output](output.txt)
