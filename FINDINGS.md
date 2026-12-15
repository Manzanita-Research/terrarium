| ID | Answer | Confidence | Evidence | Impact on the spec |
| --- | --- | --- | --- | --- |
| S1 | Workaround verified | High | [Tick completion](spikes/s1-settling/README.md) · [code](spikes/s1-settling/run.ts) · [output](spikes/s1-settling/output.txt) | Wait for a terminal write and check the run. Idle alone can hide a suspended saga. |
| S2 | Yes | High | [History import](spikes/s2-history/README.md) · [code](spikes/s2-history/run.ts) · [output](spikes/s2-history/output.txt) | Use per-aggregate import for fixtures. Keep the input journal and original causal links. |
| S3 | Yes | High | [Host time](spikes/s3-clock/README.md) · [code](spikes/s3-clock/run.ts) · [output](spikes/s3-clock/output.txt) | Supply a manual clock and drain on advancement. Keep tick identity explicit. |
| S4 | Yes | High for fixture | [Saga cost](spikes/s4-saga/README.md) · [code](spikes/s4-saga/run.ts) · [output](spikes/s4-saga/output.txt) | Drain before waiting or use the control client. Qualify the crash recovery claim. |
| V1 | Yes | High | [Attempt logging](spikes/v1-middleware/README.md) · [code](spikes/v1-middleware/run.ts) · [output](spikes/v1-middleware/output.txt) | Install middleware on each protected declaration. Count pre-dispatch failures separately. |
| V2 | Yes | High | [Model composition](spikes/v2-composition/README.md) · [code](spikes/v2-composition/run.ts) · [output](spikes/v2-composition/output.txt) | Keep the aggregate tuple literal. Narrow role and control Apis on the concrete result. |
| V3 | No | High | [Policy ordering](spikes/v3-policy-order/README.md) · [code](spikes/v3-policy-order/run.ts) · [output](spikes/v3-policy-order/output.txt) | Keep ordered writes in explicitly sequenced phases. |
| V4 | Yes | High | [External calls](spikes/v4-external/README.md) · [code](spikes/v4-external/run.ts) · [output](spikes/v4-external/output.txt) | Telemetry exists. Record a landing command and event for replay. |
| V5 | No | High for fixture | [Replay equality](spikes/v5-determinism/README.md) · [code](spikes/v5-determinism/run.ts) · [output](spikes/v5-determinism/output.txt) | Compare domain events separately from tracing IDs. |
| V6 | No | High for history, harnesses docs-only | [Session playback](spikes/v6-process/README.md) · [code](spikes/v6-process/run.ts) · [output](spikes/v6-process/output.txt) | Record exchanges at the model boundary for exact playback. |
| V7 | Yes | High locally, harnesses docs-only | [MCP tools](spikes/v7-mcp/README.md) · [code](spikes/v7-mcp/run.ts) · [output](spikes/v7-mcp/output.txt) | Expose operations explicitly. Check headless permission rules per client. |
| V8 | Yes | High for fixture | [Episode isolation](spikes/v8-isolation/README.md) · [code](spikes/v8-isolation/run.ts) · [output](spikes/v8-isolation/output.txt) | One process suffices for these trusted banks. Capacity above 100 is unknown. |
| V9 | Yes | High for bank | [Bank verification](spikes/v9-verifier/README.md) · [code](spikes/v9-verifier/run.ts) · [output](spikes/v9-verifier/output.txt) | Separate proof of a transfer from bounded checks of whole-world totals. |
| V10 | Yes | High | [Generated tools](spikes/v10-toolkit/README.md) · [code](spikes/v10-toolkit/run.ts) · [output](spikes/v10-toolkit/output.txt) | Use `effect/ai` and the same exposure list for native tools and MCP. |
| V11 | Yes | High, types only | [Effect UI](spikes/v11-effect-ui/README.md) · [code](spikes/v11-effect-ui/run.ts) · [output](spikes/v11-effect-ui/output.txt) | Keep the 4.2 pin. No dashboard change needed. |
| V12 | Yes | High, docs-only | [Jev client](spikes/v12-jev/README.md) · [check](spikes/v12-jev/run.mjs) · [output](spikes/v12-jev/output.txt) | Use TypeSafe directly through `@effect/ai-typesafe`. Record outputs. |
| R1 | No | High for unscoped package | [npm name](spikes/r1-name/README.md) · [code](spikes/r1-name/run.mjs) · [output](spikes/r1-name/output.txt) | Keep Terrarium. The working name is `@manzanita/terrarium`, pending scope access. |
| R2 | Yes | Medium, docs-only | [Prior art](spikes/r2-prior-art/README.md) · [check](spikes/r2-prior-art/run.mjs) · [output](spikes/r2-prior-art/output.txt) | Typed replayable worlds already exist. Inspect export looks feasible. |

# Terrarium feasibility findings

All 18 checks have evidence. The four design spikes passed their stated criteria, including an explicit marker for S1. The fastest tested saga path costs under 1 ms per bank tick. An empty delivery queue can still hide a suspended saga.

**[Owner decisions after the spike](Terrarium-handoff-spec.md#decisions-for-the-owner).** Terrarium starts as an internal tool with plain-file bundles and an optional `AI.Process` package. The licensing plan follows [Maple](https://github.com/MapleTechLabs/maple/blob/main/LICENSE), with an [FSL-1.1-ALv2](https://fsl.software/) core and a paid hosted product. Each version gains an Apache 2.0 license after two years.

From the root, run `npm ci --ignore-scripts` once, then the command in any probe’s notes. `npm run check` typechecks all probes. Both passed from the [lockfile](package-lock.json). The [shared fixture](spikes/bank.ts) uses integer cents. Hosts are in memory. `Model.Internals` appears only in diagnostics. Source paths refer to the installed packages. V12, R1 and R2 read public metadata or docs. No API keys were used.

## S1 · Wait for all reactions?

Two policies ran in sequence and started a saga. Its last activity wrote `TickSettled` to a new one-event stream keyed by tick. On `Domain.InMemory`, `Done.get(ref, {atLeast: {stream, version: 1}})` returned true without sleeps. The caller also checked `run.result`. The initiating receipt points to a different stream. With [manual delivery](https://alchemy.run/domain/in-memory/), a drain left a suspended saga `Running` with `idle=true` and no marker. A signal and second drain completed it. Join all scoring branches before writing the marker. Idle and strong reads alone cannot guarantee completion.

## S2 · Export and restore events?

A [projection](https://alchemy.run/domain/projection/) captured two postings and two policy-generated ledger entries. After a JSON round trip, [aggregate import](https://alchemy.run/domain/aggregate/) with `{event, at}`, `commandId` and `expectedVersion` restored both aggregates and the view to 75. The mirror policy did not run again. Both ledger correlation IDs reset to their own command IDs. No public whole-host dump surfaced. `control.commits` gives positions for command events and excludes imports. Projection delivery order need not be a global commit order. Pending workflows, receipts and timers were outside the state comparison.

## S3 · Drive host time?

On the default host `decide.now` and `envelope.at` matched wall time even with Effect’s test time at 42,000 ms. `make({manual:true, now: () => ms})` from `@alchemy.run/domain/InMemory` controlled both. A [deadline](https://alchemy.run/domain/deadlines/) scheduled at 10,000 for five seconds later fired exactly once when drained at 15,000. Draining late stamped the actual drain time. Use `client.schedule(command, {after})` with the target in the command. A schedule name is distinct from the firing command’s ID.

## S4 · Do sagas run in order, and what does a tick cost?

Four sequential activities each wrote to two aggregates. Every mode preserved phase and target order on 100/100 independent hosts and all 8,000 commits in each timed run. Each timing covers 1,000 ticks.

| Strategy | [First run](spikes/s4-saga/output.txt) in ms/tick | [Repeat](spikes/s4-saga/repeat.txt) in ms/tick |
| --- | ---: | ---: |
| Saga, immediately await `run.result` | 102.328 | 105.140 |
| Saga, manual drain then `run.result` | 0.738 | 0.728 |
| Runner, in-process Api | 0.611 | 0.604 |

The first retry delay is 100 ms (`alchemy/src/Workflows.ts`, lines 315, 395–403). [Saga guidance](https://alchemy.run/domain/saga/) favors one command per step. The two writes were separate commits. In-memory workflow state cannot survive process loss.

## V1 · Can middleware see an accepted call and a rejection?

`RpcMiddleware.Service` from `effect/rpc` wrapped handlers with `Effect.onExit`. It logged seat, operation, command ID and outcome for a deposit and a refused overdraft. The client still received `InsufficientFunds`. The [Api](https://alchemy.run/domain/api/) has no global middleware list. Command and view declarations carry it. This covers dispatched RPCs across in-process, MCP and toolkit clients. An invalid tool input rejected before dispatch or a direct aggregate call can bypass it.

## V2 · Can a helper compose a model and Api?

Appending Episode and Clock to a readonly tuple produced a typed Model and full Api. Commands Post, Book, Begin and Advance yielded states `[9, 9, true, 1]`. Selecting the control command names inside the unresolved generic hit TS2322 (`never`). Applying the selection to the returned model worked. [Omitted Api categories](https://alchemy.run/domain/api/) serve every entry in that category. Explicit `[]` excludes it.

## V3 · Is the order between policies guaranteed?

AB declarations gave AB entry and completion 200/200 times. BA gave BA/BA 200/200. Choosing the last ready writer on the AB model produced BA/BA. The [policy contract](https://alchemy.run/domain/policy/) provides at-least-once delivery and ordering per source instance within each policy. [Story](https://alchemy.run/domain/story/) explores competing writers in different orders.

## V4 · Is there evidence of an External System call?

The only event was Posted for 5 and the view stayed at 5. A local `Rates.quote` returned a fee of 7. [Telemetry](https://alchemy.run/domain/observability/) contained a client span and `domain.external.calls` counted one success. The native span’s in-memory exit held `{fee: 7}`. That establishes neither persistence nor export of the reply. Domain’s optional internal Story recorder was absent (`src/ExternalSystem.ts`, lines 23–80).

## V5 · Do raw events match if only at is ignored?

Two fresh hosts replayed three postings and one duplicate with the same IDs and different clock epochs. The duplicate added no event. All six business events matched in commit order including payload, stream, key, sequence, derived command IDs and correlations. On all six stored envelopes `at`, `trace.traceId` and `trace.spanId` differed. With tracing off only `at` changed. The public envelope omits trace metadata (`src/Kernel.ts`, lines 158–179). This tests serialized commands and deterministic handlers.

## V6 · Is session history enough to replay real responses offline?

[AI.scripted](https://alchemy.run/ai/in-memory/) on `AI.layerInMemory` posted 7 once to a shared Domain host. Repeating the request ID returned empty text. History had user and assistant text with no tool calls. The [shared interface](https://alchemy.run/ai/hosting/) adds sequence, tool inputs and results, error flag, status and queue, with no full provider payload, reasoning or usage fields.

[Pi](https://alchemy.run/ai/pi/) stores submissions, requests and tool steps. It offers response hooks and may resend an interrupted request. [OpenCode](https://alchemy.run/ai/opencode/) retains prompt and message history, a per-prompt delta and answers for repeated IDs. Neither guide describes exact offline playback on a fresh host. Verifying capture would require each pinned harness, supported storage, authorized model calls and a second run with provider access off.

## V7 · Can a generic MCP client use the role Api?

Streamable HTTP on loopback negotiated **2025-11-25**, the only offered revision. `Role_Post_send` was destructive, neither read-only nor idempotent. `Role_Balance_get` was read-only and idempotent with destructive false. Both set `openWorldHint: true`. Writing 17 then reading 17 succeeded. [DomainAi](https://alchemy.run/domain/mcp/) forwarded each HTTP request’s `x-seat` header to middleware even as its value changed.

[Claude Code](https://code.claude.com/docs/en/mcp#mcp-client-runtimes) and [OpenCode](https://opencode.ai/docs/mcp-servers/#protocol-version) document support through 2025-11-25 on legacy paths and 2026-07-28 probes with fallback on newer or auto paths. [Alchemy’s clients](https://alchemy.run/ai/mcp-servers/) can supply 2025-11-25 for Pi and OpenCode. [Hints](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) alone establish no universal unattended behavior. [Claude allow rules](https://code.claude.com/docs/en/headless#auto-approve-tools), [OpenCode permissions](https://opencode.ai/docs/permissions/) and [Pi hooks](https://alchemy.run/ai/pi/) differ. Verify both tools on pinned headless clients with and without explicit rules before promising support.

## V8 · Do 100 episodes fit and stay separate?

Each of 100 simultaneous locally provided layers reused account and command IDs but posted a distinct amount 200 times. All 20,000 replies, versions and events matched. Views and balances were distinct as expected. No leaks observed. [First run](spikes/v8-isolation/output.txt) and [repeat](spikes/v8-isolation/repeat.txt) took 3.818 and 2.709 s. Baseline RSS was 169.8 and 170.0 MiB, workload high-water RSS 338.8 and 382.5 MiB. After close and GC the heap was under 39 MiB both times while RSS remained 340.9 and 364.3 MiB. This measures one aggregate and one view per host. Keep external harness isolation separate.

## V9 · Can the verifier handle integer bank rules?

Two account instances, one transfer decision, budget 100,000 per depth. Depth 2 covered 10,462 sequences and 258 states in 1.634 / 2.991 s. Depth 3 covered 10,506 and 264 in 1.594 / 1.661 s ([repeat](spikes/v9-verifier/repeat.txt)). [Verify.model](https://alchemy.run/domain/verifying-models/) proved nonnegativity, cap and per-transfer conservation, checked the global sum to depth, and found a real money move. No unread or unfinished rule. Each depth also sampled 200 walks, longest four, and ran two sequences plus seven walks as Stories. Exact integer arithmetic and atomic commits were assumed. Larger worlds remain unmeasured.

## V10 · Can an Api generate working Effect AI tools?

`effect/unstable/ai` failed with `ERR_MODULE_NOT_FOUND`. Filtering `Role.serves` into `["Post", "Balance.get"]` and calling [toToolkit](https://alchemy.run/domain/mcp/) returned a toolkit and handler layer. Without `expose` there were zero tools. Three mock `LanguageModel.generateText` calls wrote 17, read 17 and returned `InsufficientFunds` with `isFailure: true`. The names matched V7. The dynamic toolkit has broad result types. A managed runtime supplied its handlers and the mock. Check the returned tag.

## V11 · Does the Effect UI adapter compile?

`DomainEffectUI.make(Teller)` from `@alchemy.run/domain/EffectUI`, Post.make, Balance.watch and the layer compiled under strict TypeScript with declaration checks enabled. The [adapter](https://alchemy.run/domain/effect-ui/) uses `effect/ui`. The installation includes React declarations needed by Alchemy. No UI was built or exercised.

## V12 · Does Jev have an Effect-native path?

**Selected path.** Use [Effect’s TypeSafe client](https://effect.website/docs/v4/api/ai-typesafe) directly. Use `jev-1.14.0` for the model version shown in the handoff. The OpenRouter ID in the sketch applies only to that route.

[`@effect/ai-typesafe`](https://github.com/Effect-TS/effect/blob/main/packages/ai/typesafe/README.md) supplies `TypeSafeDecisionModel.model("jev-1.14.0")` for `DecisionModel.decide`. Use probability, classification and ordered rating decisions. The [JS SDK](https://docs.typesafe.ai/sdk/javascript) exposes `new TypeSafeClient().systemOne({model, state, questions})` with `noul`, `choice`, `score` and keyed answers. [OpenRouter Decisions](https://openrouter.ai/docs/guides/community/jev) accepts `POST /api/v1/decisions`, `typesafe/jev-1.14`, state and named questions with type, instructions and criteria. The [response](https://openrouter.ai/docs/api/api-reference/decisions/submit-a-decisions-request.md) includes answers and usage. Five score levels need five descriptions.

[TypeSafe](https://typesafe.ai/pricing) and [OpenRouter](https://openrouter.ai/typesafe/jev-1.14) list $0.042 per million input tokens, free output. Sum actual usage over the tick. No repeat guarantee was found. TypeSafe’s [repeat study](https://docs.typesafe.ai/cookbooks/consistency_choice_cookbook) varies a UID and reports variation. Identical payloads, latency and cost per tick need authorized live calls with a pinned model and representative views.

## R1 · Are the original npm names free?

`npm view terrarium` found [2.1.1](https://registry.npmjs.org/terrarium/2.1.1). `npm view @terrarium` returned `EINVALIDTAGNAME`. All five proposed scoped names returned `E404` and public scope search returned zero. Both npm profile URLs returned 403. **Could not determine** availability of `@terrarium`. A [scope](https://docs.npmjs.com/about-scopes/) belongs to an account or organization even with zero public packages.

**Follow-up.** The project keeps the name Terrarium. [`npm view @manzanita/terrarium`](spikes/r1-name/output.txt) returned `E404` on the public registry. The candidate has no visible public listing. The lookup cannot establish permission to publish under `@manzanita`.

## R2 · Is there overlapping prior art and is Inspect export practical?

[Inspect](https://inspect.aisi.org.uk/tasks) combines dataset samples, solvers or agents, tools and scorers. Its [logs](https://inspect.aisi.org.uk/eval-logs.html) hold conversations, events, usage and scores. This overlaps evaluation and analysis. A world’s tick semantics, causal journal and fork rules would still belong to the task.

[Prime Intellect verifiers](https://github.com/PrimeIntellect-ai/verifiers/blob/c06df96111ad08637754426daca0da1b183cab6e/docs/overview.md) pairs tasks with a model, harness and runtime. [Stateful MCP tools and rewards](https://github.com/PrimeIntellect-ai/verifiers/blob/c06df96111ad08637754426daca0da1b183cab6e/docs/tasksets.md) overlap seats and graders. [Rescoring a trace](https://github.com/PrimeIntellect-ai/verifiers/blob/c06df96111ad08637754426daca0da1b183cab6e/docs/debugging.md) uses saved data after the runtime is gone. It cannot recover runtime-only checks by itself. A replayable world would still need its own state transition rules and inputs.

[Paracosm](https://github.com/framerslab/paracosm/blob/ef7949886169bb9303fcbf07adeab4f509a1d34c/README.md) is a TypeScript framework that compiles typed scenarios and produces validated run artifacts for seeded multi-agent simulations. It can fork from a saved turn and rerun the kernel’s between-turn progression without calling a model. Its replay check starts from recorded snapshots. Terrarium proposes rebuilding from the ordered commands behind role-specific action surfaces.

[Clockgrove](https://github.com/clockgrove/clockgrove/blob/869b490652671054394b4b31f6aca31c3190eab8/README.md) is a TypeScript engine that uses typed commands, refusals, events and deterministic rules for persistent agent worlds. Its local simulator verifies recorded steps and its hosted world uses a PostgreSQL event journal. The documented focus is continuity of a world. Terrarium’s proposed comparison unit is a fresh, scored episode across harnesses.

**Inspect export looks practical.** Group episodes by scenario and model configuration in [EvalLog](https://github.com/UKGovernmentBEIS/inspect_ai/blob/5b0fd593b6977e9a2ef33915256254cabd96cf79/src/inspect_ai/log/_log.py). Map one episode to one EvalSample with brief, messages, supported events, output, scores and available usage. Put seed, parent, cut and bundle reference in metadata. Keep the replay journal separately. Validate against `inspect log schema` and use `write_eval_log` or `inspect log convert` for `.eval`. No exporter or round trip was attempted.

## Smallest recommended spec changes

1. Define completion at the last joined scoring branch. Wait for its marker and saga result with a timeout. In manual mode also drain and inspect failures. Keep simulated ticks as data.
2. Qualify saga recovery as host-dependent. Use stable IDs for individual writes. Budget for result polling or use the measured manual drain path.
3. Acknowledge aggregate import for seeding. Keep the ordered external inputs and recorded oracle outputs for replay. Regenerate derived writes once. Compare domain envelopes separately from volatile telemetry, retaining command and correlation IDs.
4. Attach audit middleware to protected operations. List every role category explicitly and share one tool exposure list. Replace `effect/unstable/ai` with `effect/ai`.
5. Describe headless approval as harness-specific. Treat AI.Process transcripts and external-call spans as partial evidence. Keep full model capture separate.
6. Distinguish proved transfer rules from bounded world checks. Use the direct TypeSafe model ID and supply ordered score descriptions. The Inspect export decision remains open.

## Versions used

Recorded 15 December 2026. Node.js 26.12.0, npm 11.20.0, macOS 27.2 arm64, Apple M1 with 8 cores and 8 GiB memory.

| Component | Exact version |
| --- | --- |
| `@alchemy.run/domain`, `@alchemy.run/ai`, `alchemy` | 2.0.0-beta.88 |
| `effect`, `@effect/platform-node` | 4.2.1 (within `~4.2.0`) |
| `@modelcontextprotocol/sdk` | 1.32.2, negotiated 2025-11-25 |
| `typescript`, `tsx` | 7.0.2, 4.23.16 |
| `@types/node`, `@types/react` | 26.6.12, 19.3.4 |
| `oxc-parser`, `z3-solver` | 0.141.0, 5.3.3 |
| `@effect/ai-typesafe`, `@typesafe-ai/sdk` | 4.2.1, 0.7.0 (metadata only) |

Full dependency graph in [package-lock.json](package-lock.json). [R2 source revisions](spikes/r2-prior-art/output.txt) are pinned by commit. No external harness, provider or Jev model was run.
