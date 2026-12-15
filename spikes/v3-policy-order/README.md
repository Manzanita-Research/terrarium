# V3 · Can two reacting policies depend on declaration order?

**No.**

[run.ts](run.ts) records entry and completion around a second aggregate write for policies A and B. It waits on a deferred until both finish and checks the ledger total. Each trial gets a fresh host. A final manual trial chooses the last ready writer.

Default AB gave AB entry and AB completion 200/200 times. Reversed BA gave BA/BA 200/200. The same AB declaration produced BA/BA with the manual scheduler. The default observation can be reversed by a supported scheduling choice.

The [policy guide](https://alchemy.run/domain/policy/) promises delivery order within a policy’s source stream, with at-least-once delivery. [Story](https://alchemy.run/domain/story/) explores alternative interleavings. Sequence scored writes explicitly.

From the project root after `npm ci --ignore-scripts`, rerun with

```sh
node --import tsx spikes/v3-policy-order/run.ts
```

[Captured output](output.txt)
