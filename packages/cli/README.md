# Running a project

Export a registry from a trusted TypeScript file, for example `terrarium.ts`.

```ts
import { defineProject } from "@manzanita/terrarium/project"
import { Bookshop, weekday, weekend, buyer, idle } from "./bookshop.ts"

export default defineProject({
  worlds: [{ world: Bookshop, scenarios: [weekday, weekend], actors: { buyer, idle } }],
})
```

```sh
terrarium list --project ./terrarium.ts
terrarium run --project ./terrarium.ts --world Bookshop --scenario weekday --actor buyer
terrarium sweep --project ./terrarium.ts --seeds 1,2 --actors buyer,idle
terrarium replay RUN_ID --project ./terrarium.ts
terrarium fork RUN_ID --project ./terrarium.ts --at 1 --actor idle
terrarium serve --project ./terrarium.ts --connection ./connection.json
```

Pass `--project` each time. It replaces all demos. Without it the CLI loads the example catalog. Bundles never select code. Replay and fork require the original world name and version.

The first world, plan and actor are the run defaults. Actor IDs are scoped to a world. Sweep uses all its plans and actors. `--scenario` accepts a registered name or a scenario JSON file. A shared name selects all variants for sweep. Pick one by its ID from `list`, such as `'weekday#2'`. Use `--scenarios DIR` to sweep JSON files. Plans keep their seeds unless `--seed` or `--seeds` replaces them for each distinct configuration.

For oracles, add `providers: { MyOracle: stub }` to the world entry or supply `oracles` as runner options or a function `(scenario, { pool, command, supplier }) => options`. A sweep shares the first plan's providers. Group plans that need different providers into separate sweeps. Replay uses the recording.
