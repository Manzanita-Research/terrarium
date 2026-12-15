# V6 · Does an AI.Process transcript suffice for exact model replay on a new host?

**No. Scripted integration tested. Pi and OpenCode behavior is docs-only.**

[run.ts](run.ts) supplies the same `Domain.InMemory` bank to an [AI.scripted](https://alchemy.run/ai/in-memory/) turn and the caller, using `AI.layerInMemory` and `RuntimeContext.phantom`. It exercises two session keys, duplicate submission, paginated history, status and the remote live stream. No model is configured.

Submitting `7` twice with one request ID posted once. Replies were `balance 7` and an empty string. History had one user text and one assistant text with `toolCalls: []`. Calling the aggregate in the script did not create a tool record. The second key was empty. The session was idle, and the hosted `events()` stream died with `HarnessError` directing the caller to status and history.

The [shared session interface](https://alchemy.run/ai/hosting/) has sequenced user text, assistant text and calls (ID, name, input), and tool results (call ID, name, output string, error flag). See `@alchemy.run/ai/src/Session.ts` lines 21–76. There is no field for the full provider exchange, reasoning, token usage or cost.

- [Pi](https://alchemy.run/ai/pi/) persists submissions, model requests and tool steps. It offers context, watch, fork, `beforeRequest` and `afterResponse`. A completed tool result can be reused. An interrupted model request can be sent again.
- [OpenCode](https://alchemy.run/ai/opencode/) stores prompts and transcript messages. `session.messages` reads the full ordered transcript and `reply.messages` gives the delta. A repeated prompt ID can return its previous answer within that session.
- Neither guide specifies strict offline playback into an empty host. Capture model inputs, results, tool calls and usage at the [model boundary](https://alchemy.run/ai/models/) and fail on a miss. A live check would need each pinned harness, its supported storage, an authorized model and a small budget, followed by a fresh run with provider access disabled.

From the project root after `npm ci --ignore-scripts`, rerun with

```sh
node --import tsx spikes/v6-process/run.ts
```

[Captured output](output.txt)
