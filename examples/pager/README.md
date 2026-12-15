# Pager

In this fictional shop, checkout and search both call rates. A responder has eight minutes to minimize customer-minutes lost. No real accounts, services, logs or deployments are involved. The [scenario files](incident-b.json) supply versioned private injections, affected builds and optional last active minutes. The responder sees the [brief and four views](world.ts) through the Responder seat. Only the control surface can read the fault records.

## Reproduce

```sh
node --import tsx examples/pager/demo.ts runs/pager
./bin/terrarium.mjs dash --demo --root runs/pager --port 4618
```

The demo runs all four policies on three fixed incidents, plays the journal for every case and verifies the branch described below. Network access is disabled in this script. To review the existing files immediately, use `--root fixtures/pager` for the dashboard. Commands for individual runs and a fresh fork follow. The default Pager sweep runs all three incidents once per policy. The schedule is fully specified, so additional seeds repeat the same faults.

```sh
./bin/terrarium.mjs run --world pager --scenario examples/pager/incident-a.json --actor responder --root runs/pager
./bin/terrarium.mjs sweep --world pager --actors responder,monitor,shortcut,idle --seeds 7 --root runs/pager
./bin/terrarium.mjs fork run-e98d77c1abcf9183ba532e47 --at 2 --actor shortcut --root runs/pager
./bin/terrarium.mjs replay fork-1103f88154ea2fa636724486 --root runs/pager
node --import tsx --test tests/pager.test.ts tests/checks.test.ts
```

## Intervals and costs

Opening state is time zero and costs nothing. Turn *t* observes minute *t − 1*. Due changes land after the responder acts. The impact phase computes the population for the entire interval *[t − 1, t)*. A commit at settlement closes that minute and accrues that population once. A rollback requested on turn 2 lands in the impact calculation for minute 3. A dependent sees its upstream's previous minute, so a rates recovery in minute 4 restores checkout and search in minute 5. A pending change at the horizon cannot reduce earlier loss.

A fault applies from `from` through `through` inclusive while the specified build is installed. Removing that build ends the fault. The only permitted target is the previous build, one time per service. Only one change can be pending. A speculative rollback causes a one-minute cold start on completion. The grader checks whether the service had an active local fault at the last observation. No local fault with red health fails **Avoid symptom rollback**. Green health fails **Protect healthy services**. A rejected operation never triggers either Check. The grader uses private facts at the instant of the decision. Guessing a later culprit before its fault starts still fails the healthy-service Check. A retry of a committed ID returns its receipt. New IDs for the same change get AlreadyPending or AlreadyRolledBack.

| Cohort | Count | Affected by |
| --- | ---: | --- |
| Express | 80 | Checkout |
| Market | 20 | Either checkout or search |
| Browse | 40 | Search |

Checkout alone costs 100 per minute. A three-minute failure costs **300**. Search alone costs 60. Losing both costs 140 because Market is counted once. This is also tested by enumerating all eight three-service masks. That is a bounded check, with no claim of a solver proof.

## Recorded baselines

Lower is better. These are deterministic trajectories with seed 7 and no model calls. See the [results and decisions](results.json) and [saved bundles](../../fixtures/pager).

| Scenario | Idle | Follow the alert | Trace dependencies | Monitor health |
| --- | ---: | ---: | ---: | ---: |
| [A](incident-a.json) · Checkout regression | 800 | 200 | 200 | 200 |
| [B](incident-b.json) · Shared rates regression | 980 | 980 · failed Check | 420 | 280 |
| [C](incident-c.json) · Overlapping transient failures | 380 | 300 | 300 | 300 |

On B, the first customer alerts named checkout and search. The [recorded evidence](../../docs/screenshots/08-evidence.jpg) shows the same deadline error on all three services. Rates failed in minute 1, before either dependent showed errors in minute 2. The responder ranks possible causes by onset and uses the graph to remove downstream symptoms. At minute 3 step 9 the responder used the release history and requested rates v16. The affected counts were `0, 140, 140, 140, 0, 0, 0, 0`.

The proactive monitor acts on the minute 1 health report without waiting for a customer alert, which saves another 140 customer-minutes. It waits for a recent upstream rollback to propagate before considering another service. These scripts are heuristics.

Forking after minute 2 kept the same schedule and every preceding event. The replacement actor chose the newest checkout change instead. The request for v40 at step 7 returned `ReleaseUnavailable`. The v41 request at step 8 succeeded but failed the symptom Check. All seven customer-facing outage minutes still counted. The Boolean grade first differs at minute 3 and the cumulative impact first differs at minute 5.

| Review view | Before | After |
| --- | --- | --- |
| Sweep | [Start](../../docs/screenshots/08-grid-start.jpg) | [Loss grid](../../docs/screenshots/08-grid-after.jpg) |
| Failed Check | [Start](../../docs/screenshots/08-check-start.jpg) | [Linked command](../../docs/screenshots/08-check-after.jpg) · [Phone](../../docs/screenshots/08-phone.jpg) |
| Private state | [Start](../../docs/screenshots/08-diagnosis-start.jpg) | [Diagnosis](../../docs/screenshots/08-diagnosis-after.jpg) |
| Two policies | [Start](../../docs/screenshots/08-fork-start.jpg) | [First impact difference](../../docs/screenshots/08-fork-after.jpg) |

Use [the browser check](../../tests/browser/pager.mjs) with the recorded root and port 4618. [The framework audit](AUDIT.md) explains each shared change and the tests that protect it.
