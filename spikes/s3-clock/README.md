# S3 · Can a caller drive time outside Story?

**Yes.**

[run.ts](run.ts) compares the Effect test clock with default host stamps. It then supplies `now: () => time` to `make({manual:true, now})` from `@alchemy.run/domain/InMemory`, schedules a non-rejecting command and drains before, on and after its deadline.

The default host used wall time despite Effect reading 42,000 ms. With the supplied clock, `decide.now` and `envelope.at` were both 10,000 ms. The 5 second timer had not fired at 14,999 or before the drain at 15,000. It fired once on that drain. A late drain stamped 17,001 for a 16,001 deadline. A timer’s explicit name differed from the eventual command ID. The tested signature is `client.schedule(command, {after, commandId})` with the target in the command.

See [deadlines](https://alchemy.run/domain/deadlines/) and the pinned `src/InMemory.ts` lines 175–181, 381–385, 486–514, 1180–1194 and `src/Model.ts` lines 1450–1469. The default host wakes with Effect sleep but checks its own clock. Advance and drain explicitly for simulation tests.

From the project root after `npm ci --ignore-scripts`, rerun with

```sh
node --import tsx spikes/s3-clock/run.ts
```

[Captured output](output.txt)
