# V5 · Do raw stored events match after ignoring only at?

**No, with default tracing.**

[run.ts](run.ts) serializes the same ordered Post inputs, including one duplicate command ID, and replays them into two fresh manual hosts at 1,000 and 2,000 ms. Drains after each input let Mirror issue its own derived Book. The test reads each stored event in commit order and repeats the pair with tracing disabled.

All six facts matched in order, payload, stream, instance, sequence, command ID, correlation and sampling flag. The duplicate added nothing. Both balances and their mirrors ended at 70 and 20. With tracing, all six differed in `at`, `trace.traceId` and `trace.spanId`. With tracing off, removing just `at` yielded exact equality.

`@alchemy.run/domain/src/Platform.ts` lines 40–60 define storage metadata. The public [event](https://alchemy.run/domain/event/) envelope in `src/Kernel.ts` lines 158–179 omits trace context. Compare that domain record or normalize only known volatile fields. This fixture has no competing policies, external choices or reads of time in business rules.

From the project root after `npm ci --ignore-scripts`, rerun with

```sh
node --import tsx spikes/v5-determinism/run.ts
```

[Captured output](output.txt)
