# Running a project

## Install locally

Use Node 24 or later. From the Terrarium checkout, run `npm pack`. In a separate project with `"type": "module"` in package.json, install that file and the matching Domain and Effect dependencies.

```sh
npm install /path/to/manzanita-terrarium-0.1.0.tgz @alchemy.run/domain@2.0.0-beta.88 effect@4.2.1
```

The package ships TypeScript source. Use NodeNext resolution, `allowImportingTsExtensions` and `noEmit` for type checking. The installed CLI handles TypeScript loading. AI.Process is an optional import from `@manzanita/terrarium/process` with its own peer dependency.

Copy [bookshop.ts](../../tests/consumer/bookshop.ts) to `terrarium.ts` for a complete standalone project. Try the following from its directory.

```sh
npx terrarium list --project ./terrarium.ts
npx terrarium sweep --project ./terrarium.ts --seeds 1,2
npx terrarium dash --project ./terrarium.ts
```

## Register a project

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

Pass `--project` each time. Only load trusted files. They execute on the machine running the CLI. With no project, execution commands use the example catalog. Plain `terrarium dash` opens a read-only viewer. Add `--project ./terrarium.ts` to enable local forks, or `--demo` to load the bundled examples and their custom displays. Bundles never select executable code. Replay and fork require the original world name and version.

The first world, plan and actor are the run defaults. Actor IDs are scoped to a world. Sweep uses all its plans and actors. `--scenario` accepts a registered name or a scenario JSON file. A shared name selects all variants for sweep. Pick one by its ID from `list`, such as `'weekday#2'`. Use `--scenarios DIR` to sweep JSON files. Plans keep their seeds unless `--seed` or `--seeds` replaces them for each distinct configuration.

For oracles, add `providers: { MyOracle: stub }` to the world entry or supply `oracles` as runner options or a function `(scenario, { pool, command, supplier }) => options`. The function runs once per plan in a sweep. Replay uses the recording.

## Describe an experiment

The dashboard needs no project-specific routes or browser code. Each definition can supply public metadata.

| Definition | What the dashboard can show |
| --- | --- |
| World | A label, description, HTTPS source link, parameters, field formats and selected opening values |
| Scenario | A label, description, HTTPS source link and public parameters such as city and priority |
| Actor | A label, description, HTTPS source link and public parameters such as effort or batch size |

Use `metadata` on `World`, `Scenario` and `native`. For `scripted`, the fourth argument is the behavior config and the fifth is metadata. Use a versioned actor config when policy code changes. The actor settings panel can also show recorded model, provider, temperature, context budget and reasoning effort. A model name alone does not establish any of these settings.

```ts
const metadata = {
  description: "Fill the shelves before the doors open.",
  formats: { shelfCoverage: "percent" },
  opening: [{ label: "Titles on hand", path: ["shelves", "titles"] }],
} as const
```

Opening paths select scalars from the recorded role observation at tick zero. Formats are `number`, `percent` for fractions and `usd-cents` for integer cents. Paths never read grader state. The complete run directory and detail API still contain private evidence. Keep them private. Author only public scalar parameters and use stable HTTPS links without sensitive query strings.

Actor and scenario parameters distinguish sweep cells. Descriptions, labels and links can change without spending another trial. A previously completed cell keeps its original metadata when resumed. Version the world when its behavior changes. Older recordings remain readable, with names and recorded settings where metadata is absent.

To estimate API fees, pass a `prices` table to `defineProject` alongside `worlds`. Use a version string and `usdPerMillion` keyed by model, each with numeric input and output rates. The demo catalog declares its own local rates. Missing prices with no reported fee appear as unknown.

[Bookshop sweep](../../docs/screenshots/projects-book-grid.jpg) · [Starting scenario and fork](../../docs/screenshots/projects-book-setup.jpg)
