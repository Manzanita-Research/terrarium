# Native actor

Pass a fully provided Effect 4.2.1 LanguageModel layer. The actor factory creates new history for every episode, including simultaneous jobs using the same object. The model layer itself should be safe to share. Keep authentication in the layer and put only public, versioned parameters in `settings`.

```ts
import { Context, native, run } from "@manzanita/terrarium"
import { kiosk } from "../../examples/kiosk/world.ts"

const actor = native({
  id: "my-local-model@revision",
  model: languageModelLayer,
  context: Context.summarized(8192),
  settings: { policy: "orders-1" },
  initialReads: [{ view: "Dashboard", key: "one" }],
  maxStepsPerTurn: 6,
})
const episode = run(kiosk(7), actor)
```

The role's explicit command and view list generates the Effect AI toolkit. The same RPC middleware records scripted and model calls. A tool decoder failure consumes one action and records a SeatError before dispatch. A domain rejection comes back to the model as a typed failure. The loop resolves calls in order. EndTurn closes the seat, even in the middle of a batch. Extra attempts are refused. Reads count against the action budget. Optional initial reads go through that same gate.

`Context.full` retains all turns. Window and summarized policies estimate from message content at roughly four characters per token, with a per-message allowance. They keep complete previous turns that fit. Use `Context.window(900, 1)` to keep at least one previous exchange, including the tool results, even when it exceeds the soft target. Instructions and the active turn can exceed this soft window. Summarized context retains an extract of older public results and messages and records it in the trace. Use a world command like Kiosk's SaveNote for persistent memory. A model prompt contains the role brief and observed data. Snapshot and grader records stay out of prompts.

Each response records its content, tool results, latency and usage. A provider adapter may supply its rendered request and response via `RecordExchange`. Never record transport credentials. Without usage fields, estimates are labeled. The token limit is checked after generation and before tool dispatch, so an in-flight response can exceed the limit. The actor stops on exhaustion and the current tick settles. A hard wall timeout can leave a partial tick. Both forms of replay verify through the last fully scored tick. The unfinished turn remains available for inspection. A model error retries the same request before any tool executes. The initial attempt and two retries are the default. Tool IDs identify repeated calls within a turn. Supply distinct call IDs for distinct commands.

## Reproduce and inspect

- `replay(world, bundle)` regenerates derived events from accepted actor inputs. It works with actor recording switched off.
- `run(plan, nativeReplay(bundle))` feeds the original responses into the toolkit and verifies the prompts, summaries and tool results. Compare with `verifyReplay(bundle, copy)`. The CLI's `replay ID --native` does both. A missing recording fails offline.
- `report ID --prices prices.json` recomputes cost without rewriting a bundle. Supply a table like `{"version":"example-1","usdPerMillion":{"my-local-model@revision":{"input":2,"cached":1,"output":4}}}`. Unknown rates leave cost unavailable. The bundled local price table estimates $0 in API charges and excludes local electricity and hardware.

## Sweep recovery

Cell IDs hash the world and scenario versions, all scenario data, seed, actor name, role, public configuration and one-based epoch. Version your actor name or pass a fourth configuration argument to `scripted` when changing a policy. A versioned configuration makes strategy changes distinct cells. Use one writer per cell and directory. Rerun a sweep after Ctrl-C. Committed completed and budget-limited results stay untouched. An unfinished cell restarts on a fresh host. Native recording saves each response before dispatch, so that restarting skips inference for recorded identical prompts. An interrupted provider call with no stored response can be repeated. Use `--retry-failed` to retry failed cells. Failed and abandoned generations are archived on retry. A corrupt or unsupported bundle is reported and preserved.

`summary` counts only completed score samples, including legitimate bankruptcies. It reports limited, failed and incomplete cells separately and uses the sample standard deviation divided by the square root of the sample count. A lone observation has no standard error.
