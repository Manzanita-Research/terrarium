# Offline Claude Code transcripts

Pass one session of verbose stream-json to `transcript(source, redact)` as newline-delimited JSON or parsed JSON records in arrival order. The importer reads no files and starts no processes. Run the synthetic tests with `node --test tests/transcript.test.ts`.

## Format assumptions

- Blank lines and unfamiliar event types are ignored. `malformed` counts invalid JSON and records without a string type. A missing result leaves the summary incomplete.
- Stream fragments belong to one active `message_start` at a time. Record UUIDs identify replays. Without a UUID, equal deltas can be genuine repetitions and are kept. Assistant snapshots with the same message ID share one message. A missing ID falls back to the active message, record UUID or a local ID.
- Assistant text and explicit thinking or reasoning take precedence over streamed fragments. Numeric timestamps and durations are milliseconds. ISO timestamps become epoch milliseconds. No reasoning or timing is inferred.
- Tool-use IDs are unique within the session. User tool results attach by ID. Incomplete JSON arguments become `null`. Calls without an ID or name are skipped.

## Usage

Message counters are cumulative snapshots. `models` holds the result's `modelUsage` breakdown or, if unavailable, a single row for result `usage`. Without a summary, inspect message usage directly. Never add these two levels. `totalUsd` is the reported session cost. Per-model `reportedUsd` comes from the corresponding model entry. All usage is reported actor activity. Unknown counters stay absent.

Terrarium's input total includes Claude's base input, cache creation and cache reads. Only reads count as `cached`. Writes are also recorded separately as `cacheWrite` and use that price if configured, otherwise the input price. An absent base leaves total input unknown.

## Privacy and linking

The importer keeps selected fields and drops private headers and credential fields from tool payloads. Pass the exact injected settings, URLs and other private strings in `redact`. Literal replacement runs after fragment assembly. Arbitrary prose and tool data may still contain unrelated sensitive information.

`linkCalls(records, attempts)` scans forward through the supplied gateway attempts. It matches `mcp__terrarium__<Api>_<Name>_get` by view and key, and `_send` by command, JSON input and any supplied command ID. Each match consumes one attempt. An explicit failed tool result cannot consume a successful gateway attempt. Without result IDs or status, indistinguishable attempts can only be matched in order. A denial without a tool-use ID makes all calls of that tool ambiguous, so they stay unlinked. Message and call indices start at zero. The step comes directly from the trace.
