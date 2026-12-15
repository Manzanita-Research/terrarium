# Adding a recorded world interaction

Start with [ticket triage](../../examples/judgment/world.ts) for a direct aggregate policy or [supplier correspondence](../../examples/kiosk/supplier.ts) for a policy over a view.

1. Define `Oracle(name, { version, input, output, lands })`. Use closed JSON schemas. Make `lands` return a private command constructed from the original request and decoded output. Keep identity, authorization, bounds and payments in the aggregate.
2. Add the Oracle to `World.oracles`. Include a version-matched `{ model, prompt, settings, version }` profile under the same key in the scenario's `oracles` object. A missing profile disables the operation. Change the profile when the task changes.
3. Emit a request event. The policy gets `OraclePort` and calls `yield* MyOracle.request(port, envelope, publicInput, operation)`. Supply a different operation for each distinct question on one event. The default is `reply`. Keep private state out of `publicInput`. For view policies retain the original aggregate envelope with the state that caused the reaction.
4. Pass `{ oracles: { providers: { MyOracle: provider } } }` to `run` or `sweep`. A provider is built with `MyOracle.provider(request => effect)`. It returns `{ output, raw?, usage? }`. Only include the public request and response in `raw`. If the transport decodes a response internally, call the Effect service `RecordOracle` on its public JSON before decoding. This keeps a failed response inspectable. Never supply HTTP headers or credentials.
5. Exercise the policy with `MyOracle.stub(request => answer)`, then verify a recording with `replay(world, bundle)`. To vary the actor while consuming the exact same world exchanges, give `run` the options `{ oracles: { mode: "replay", records: bundle.trace } }`. A different question or missing answer stops the run. Use a fork when you intend to change history.

| Mode | Provider | Evidence |
| --- | --- | --- |
| record (default) | Configured provider | Output, optional public transport body, attempts, usage and timing |
| live | Configured provider | Output, attempts, usage and timing |
| stub | Explicit local function | Output and timing |
| replay | Disabled | Checked output with no new spend |

The runner drains reactions, deduplicates by oracle, stream, sequence, command ID and operation, resolves the batch, then schedules the answers. Default concurrency is four. A timeout after 30 seconds, transport failure or malformed answer triggers one retry by default. Configure `timeoutMs`, `retries` and `concurrency` on the oracles options. An optional `expire(request, reason)` can return a deterministic private command when attempts run out. This records the failed attempts and schedules the expiration under the same ID. Without this handler the tick fails before settlement and the partial record stays inspectable. Requests queued during startup resolve before the initial snapshot. Late submissions during the settlement marker are errors.

Follow `source.commandId` to the request event. The URL-encoded `requestId` becomes the command ID for the next tick's arrival. Arrivals run in order of due tick and then command ID. A rejected command has a system trace row with that ID and no resulting event. A pending delivery beyond the final tick stays in Clock. Transport timing never selects the winner.
