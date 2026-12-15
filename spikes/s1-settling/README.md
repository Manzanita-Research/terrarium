# S1 · Can the caller wait for all reactions?

**Workaround verified.**

[run.ts](run.ts) sends Start. First reacts to Started and sends Post. Second reacts to Posted and starts Finish. Its last activity writes TickSettled to a new Marker instance keyed by tick. The in-process Done view waits with `atLeast: {stream: streamOf(Marker.ref(id)), version: 1}`. Only the marker can write that stream. This test uses no sleeps.

On `Domain.InMemory` the view returned true and the saga completed. The root receipt belongs to Batch, so it cannot be used for this wait. Calling `make({manual:true})` from `@alchemy.run/domain/InMemory` also allowed the test to drain and inspect the queue. A deliberately suspended saga left `idle=true`, `status=Running` and no marker. After a signal and another drain it completed. Check failures, deaths and the expected saga status. An unrelated branch can outlive the marker. Join all work needed for scoring before writing it.

See the [view contract](https://alchemy.run/domain/view/) and the pinned `@alchemy.run/domain/src/InMemory.ts` lines 69–128, 420–461, 550–559 and 2209–2211. The default layer supplies no control handle. The lower-level factory exposes it.

From the project root after `npm ci --ignore-scripts`, rerun with

```sh
node --import tsx spikes/s1-settling/run.ts
```

[Captured output](output.txt)
