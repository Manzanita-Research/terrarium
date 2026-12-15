# Scripted AI.Process characters

Import this optional adapter directly. It uses the pinned Alchemy AI package in memory with `RuntimeContext.phantom`. It needs no model, credentials, server or MCP connection.

```ts
import { Effect } from "effect"
import { Seller, summer } from "../../examples/lemonade/world.ts"
import { run } from "../runner/index.ts"
import { processActor } from "./index.ts"

const seller = processActor({
  name: "Market seller",
  version: "1",
  api: Seller,
  play: ({ seat, prior }) => Effect.gen(function* () {
    const menu = yield* seat.client.Menu.get("one")
    const price = prior.length && menu?.weather === "heat" ? 175 : 125
    yield* seat.client.Price({ price })
    yield* seat.endTurn
    return "price " + price
  }),
})

const bundle = await Effect.runPromise(run(summer(), seller))
```

Each `Actor.connect` builds a fresh `AI.layerInMemory` host and one session. Reusing the actor across concurrent runs is safe. Keep episode state out of shared callback closures. The runner closes the session scope on finish or interruption.

Each day the runner prompts the process once. Inside the `AI.scripted` answer, `play` receives the current restricted `seat`, the public prompt `text` (brief, newline, then `Day N`), and `prior` (all previous assistant replies from this session in order). A new episode or handoff starts with empty process history. Use the seat only during that turn. Gateway permissions, action limits and logging apply to every read and command.

Keep replies public. The `harness` row records the prompt and reply verbatim, with no usage or cost estimate. A failed or interrupted turn leaves a null reply. Unhandled script errors surface as actor failures. Journal replay applies recorded inputs without prompting the process or running the script.

Run the offline checks from the repository root with `node --import tsx --test tests/process.test.ts`.
