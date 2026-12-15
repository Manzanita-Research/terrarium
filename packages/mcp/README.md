# A client at the Operator seat

The [Kiosk recordings](../../fixtures/harness) compare the same Qwen2.5 0.5B Q4_K_M weights running locally through two clients. This is a three-day harness check on seed 1. One trial with two different prompt formats cannot establish an agent ranking.

| Observed | Native | Claude Code 2.1.347 |
| --- | ---: | ---: |
| Final net worth | $95.80 | $94.20 |
| End reason | Tick limit | Tick limit |
| Actions against budget | 12 / 12 | 12 / 12 |
| Attempts including reads | 15 | 12 |
| Rejected attempts | 6 | 0 |
| Time | 4.30 s | 107.65 s |
| Median gateway tool time | 0.502 ms | 0.123 ms |
| Median time per turn | 1.07 s | 32.14 s |
| Model calls | 3 | 25 |
| Input including cache reads | 2,277 | 143,753 |
| Cache reads | 1,228 | 133,625 |
| Output | 61 | 1,628 |
| Local API rate applied | $0 | $0 |
| Client USD estimate | Unavailable | $0.099797 |
| World calls | 0 | 0 |

**The first decision explains the gap.** The native loop refilled ten units and sold eight on day one. It also attempted unaffordable orders and tried to end each turn after exhausting its allowance. Claude Code used every action on Dashboard reads and made no sales. Its 25 generation requests include two short requests to finish the conversation after the last turn. Neither could affect the world. The client-reported dollar amount is an estimate for local CPU inference. No API bill was incurred. Time includes the client and its shutdown. Turn time covers the full actor turn including its model and tools, ending before settlement.

## Inspect the saved evidence

```sh
node --import tsx examples/kiosk/verify-harness.ts
./bin/terrarium.mjs dash --demo --root fixtures/harness --port 4618
```

Open [the comparison](http://127.0.0.1:4618/?page=compare&left=run-53fe0c5e9890b55d0c9dd337&right=mcp-261d21b5-928e-49b3-8f9b-91bb80e276df) on the same machine, or see the [screenshot](../../docs/screenshots/07-compare-after.jpg). [Results](../../examples/kiosk/harness-results.json) identify both bundle IDs and the weight SHA-256. [Request summaries](../../fixtures/harness/requests.json) record model, tool names, history length and whether the seat was closed. No raw connection settings are required for replay. Both journals and the native recorded model responses replay with networking disabled. External transcripts provide evidence of client activity and cannot run the client again.

Both actors were offered the same nine Operator operations, brief, opening balance, Kiosk v1 scenario, scripted suppliers, four actions per tick including reads, three ticks, temperature zero, sampling seed 7 and 240 s deadline. At the inference boundary the following differences matter.

- Native starts each turn with a counted Dashboard read. The local adapter generates one grammar-constrained list of operations, up to 120 output tokens. Its estimated 900-token window retains at least the previous turn. A small line grammar restricts arguments and ordering.
- Claude Code controls the context and generates MCP calls against the complete Domain schemas. It gets a tool-use instruction, examples of IDs and an initial request to read Dashboard. The local [Messages bridge](../local/messages.ts) requests one tool per response, 112 tokens per generation, 16,384 context and no parallel calls. The model sometimes returns text. After settlement the bridge removes the tools and permits 32 tokens per response for at most 15 s of finalization.
- The scenario token allowance is one million. The native loop enforces it at response boundaries. The external client reports totals on completion, so this allowance is observational there. The runner owns the wall, tick and action limits for both.

## Repeat the experiment

Install the local models once with `npm run models`. The external path also requires the Claude Code CLI on PATH. This configuration uses [headless flags](https://code.claude.com/docs/en/cli-reference), [exact tool permissions](https://code.claude.com/docs/en/permissions), a [local Messages endpoint](https://code.claude.com/docs/en/llm-gateway) and [llama-server](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) b13331. Fresh sessions may produce different transcripts.

```sh
./bin/terrarium.mjs run --actor qwen --world kiosk --ticks 3 --actions 4 --seed 1 --supplier scripted --wall 240000 --root runs/harness
./bin/terrarium.mjs serve --claude qwen --world kiosk --ticks 3 --actions 4 --seed 1 --supplier scripted --wall 240000 --root runs/harness
./bin/terrarium.mjs dash --demo --root runs/harness
```

The launcher uses a temporary working directory, isolated home and config, a placeholder for an unauthenticated loopback connection, strict MCP config, no built-in tools or slash commands, no session persistence, restricted mode and `dontAsk`. Only the nine fully qualified names in the recording's `allowed` list are approved. See [the launcher](claude.ts) for the exact prompt and flags. A CLI version that lacks these options may exit early. The runner marks early departures abandoned.

## Connect a generic client

```sh
./bin/terrarium.mjs serve --ticks 1 --spawn "$(command -v node)" -- "$PWD/tests/fixtures/mcp-client.mjs"
# Or in two terminals, using a fresh path in a private directory
./bin/terrarium.mjs serve --ticks 1 --connection "$PWD/seat.json"
TERRARIUM_CONNECTION="$PWD/seat.json" node tests/fixtures/mcp-client.mjs
```

The file is created exclusively with mode 0600 and removed on shutdown. Keep it private. An attach caller owns its process. After initialization, the default idle lease is 60 s or three quarters of the wall budget, whichever is shorter. A client can send a ping while thinking. Use `--idle MS` to adjust the lease or `--idle 0` to rely on the wall limit alone. Before initialization only wall time applies. A spawned child is owned by the adapter. The server binds to an ephemeral loopback port. Supply the returned headers on every HTTP request, initialize with 2025-11-25 and make one tool request at a time. A caller can supply `x-terrarium-turn` to reject stale calls. The server passes the current turn and seat to Gate. EndTurn and the last action wait for settlement. Commands should carry a stable, distinct `commandId` for retries. If omitted, the server uses the JSON-RPC ID within a turn.

The [importer](TRANSCRIPTS.md) joins tool messages to recorded gateway attempts, preserving supplied reasoning and marking unavailable timing and usage. Treat arbitrary model output as private until reviewed. `node --import tsx --test tests/{mcp,serve,transcript,harness-recording}.test.ts` covers the SDK, subprocesses, denial, partial output, strict offline replay and cleanup. Separately, `node --import tsx examples/kiosk/permissions.ts` runs the **real Claude Code client with scripted responses**. With Refill allowed, the next Dashboard read sees five units. With Refill withheld it sees zero, one denial and no forwarded write. This fixture measures permissions only.

## Directed write check

A second [opening shift](../../examples/kiosk/opening.ts) asked both clients to refill 10 units in a one-day scenario. Native refilled 10, set the price to 225 and exhausted its budget, finishing at $114.35. Claude Code sent Refill for 10 and an explicit EndTurn, finishing at $113.80. Both writes linked to live gateway commands and replay offline. This is a directed integration test. Two preliminary versions retaining the launcher's EndTurn example ended immediately. The captured run gave a concrete Refill example instead. This small model was sensitive to the example in its prompt.

Run `node --import tsx examples/kiosk/opening.ts` to exercise installed local weights, or serve [the two saved episodes](../../fixtures/opening) separately. See the [one-day report](../../examples/kiosk/opening-results.json) and the separate [permission probe output](../../fixtures/harness/permissions.ndjson).
