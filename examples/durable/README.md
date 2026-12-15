# A Kiosk that survives a restart

Run the same [five-day stockist](case.ts) on the regular in-memory host and a local SQLite-backed Cloudflare Durable Object. Each shop orders on day 1. The client retries the purchase on day 2 with the original command ID. The clock releases the prepaid inventory after the day 3 operator turn.

```sh
node --import tsx examples/durable/demo.ts runs/durable
./bin/terrarium.mjs replay durable-almond --root fixtures/durable
node --import tsx --test tests/durable.test.ts
```

The demo uses the pinned Miniflare and workerd packages. It starts a temporary loopback runtime, disables outbound requests from the Worker and cleans up its temporary persistence directory on completion. No Cloudflare account, model or deployment is involved. The final bundles are plain Terrarium files. A repeat run verifies existing results before leaving them in place.

## Seeded comparison

| Shop | Seed | Ordered | In memory | After restarts | Debits | Deliveries |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Almond | 7 | 12 | $140.95 | $140.95 | 1 | 1 |
| Birch | 23 | 3 | $129.23 | $129.23 | 1 | 1 |

[The proof](proof.ts) shuts down workerd after days 1, 3 and 5. It creates a new runtime against the same directory, checks that both object instance IDs changed and reads back each saved bundle before sending the next request. This forces loss of all live JavaScript state. Cloudflare's production eviction schedule is outside this test.

The two objects both use `Shop/one`, command `purchase` and the same delivery ID. Retrying the day 1 request returns its committed result. Retrying the order inside day 2 reaches Domain again and receives the original version 4 receipt. Two concurrent requests to execute day 3 produce one settlement. Changing the configuration or skipping a tick fails with the previous state still readable.

The [recorded report](results.json) includes the queue at the cut, both purchase receipts, daily balances and one trajectory hash per shop. Each host produced 39 events. The comparison covers the full ordered event envelopes including simulated timestamps, all accepted inputs, read and action outcomes, snapshots, score curves and termination. The same [completed files](../../fixtures/durable) replay offline through the regular runner. Timings and worker instance IDs stay outside the equality check.

## The host boundary

- [Worker](worker.ts) routes by episode name. One physical object owns all state for a shop. It serializes incoming steps and never accepts caller-provided events, scripts or model addresses.
- [Domain platform](../../packages/durable/platform.ts) implements the host required by `@alchemy.run/domain/DurableObjects.makePlatform`. Each aggregate instance, view key and projection gets its own key space, work queue and callbacks. In-process proxies and locks connect them inside a single object. Domain reads the simulated clock for event times and deadlines. Alchemy requires a positive absolute callback date, so immediate work at epoch zero uses a relative delay of zero. Elapsed-time limits still use a running timer. The same Kiosk model, role middleware, phase code and grader run on both hosts.
- [Storage](../../packages/durable/storage.ts) stages changes for one request. After the workflow, callbacks, marker, score and finalizers succeed, the controller publishes all changed rows in one [synchronous SQLite storage transaction](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#transactionsync). A failed request discards the staged changes.
- [Controller](../../packages/durable/controller.ts) checks the durable cursor, pending work and restored views before the next turn. The event journal is evidence. The persisted Domain objects carry the simulation forward. Restoration checks the saved sequence of each stream. A test drops the Domain objects while retaining the journal and verifies that continuation fails.

## What survives

The workerd restarts exercise recovery **between settled turns**. The day 1 restart leaves a delivery pending in the Clock aggregate. The day 3 restart preserves its landing. The later restart reopens the final report. Domain drains its immediate callbacks inside each turn. The host has no remote alarm handler and this test makes no claim about takeover of a running callback or its lease.

[Fault injection](../../tests/durable.test.ts) uses an in-memory implementation of the storage interface. One test fails a phase after all 12 units arrive and another fails publication of that turn. Both leave the day 2 queue and balances intact. A clean retry lands the order once. On a wall-time limit the controller saves the terminal evidence and the last settled score. An unfinished turn cannot advance the Domain objects. Its accepted calls and any projected events beyond the last settled snapshot remain in the bundle as evidence of the interrupted attempt. The durable objects roll those changes back. Replay and reward totals stop at the settled prefix. The same request ID returns that terminal result. Each request counts its setup time against the budget.

## Scope

This local host demonstrates short solo runs with a stateless script, one writer and one stream per command. The script author must keep state in Domain. The runner rejects session factories and cannot detect state hidden in a closure. The tick workflow runs inside a request. Scheduled work between requests lives in the simulated clock. Intermediate cursors are suspended and stay outside the file store. Each example saves its small controller bundle as one value, so long runs need paged history. The example leaves long-running workflows, live models, multi-stream trades and remote deployment for separate work.
