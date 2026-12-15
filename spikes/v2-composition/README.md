# V2 · Can a helper combine user and library aggregates and build an Api?

**Yes.**

[run.ts](run.ts) takes a generic readonly tuple, appends `Episode` and `Clock` with `as const` and returns `D.Model` and `D.Api` values. It builds the restricted control Api over the resulting concrete model. The strict compiler checks all four command names and the numeric reply. Two in-process clients issue all four commands.

The states were `[9, 9, true, 1]`. The control client exposed Begin and Advance and lacked Post. Placing the restricted command list inside the still-generic helper hit TS2322 because the allowable names narrowed to `never`. Moving that restriction to the concrete result preserved inference without a cast.

In [Api options](https://alchemy.run/domain/api/), omitting a category serves the entire category. Use explicit lists including `[]` for every excluded category. See `@alchemy.run/domain/src/Api.ts` lines 72–95.

From the project root after `npm ci --ignore-scripts`, rerun with

```sh
node_modules/.bin/tsc --noEmit && node --import tsx spikes/v2-composition/run.ts
```

[Captured output](output.txt)
