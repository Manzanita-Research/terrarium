# V7 · What does toMcp expose and how do headless clients handle it?

**Yes for generic MCP. Harness compatibility is docs-only.**

[run.ts](run.ts) serves [the audited role](../v1-middleware/role.ts) via `DomainAi.toMcp` and `McpServer.layerHttp` on a scoped, ephemeral loopback port. The independent MCP SDK connects over Streamable HTTP, lists exactly two tools, writes 17 and reads 17. The server offered only `2025-11-25`, which the client negotiated.

| Tool | Arguments | Read only | Destructive | Idempotent | Open world |
| --- | --- | --- | --- | --- | --- |
| `Role_Post_send` | `commandId`, `input`, `consistency` | false | true | false | true |
| `Role_Balance_get` | `key`, `atLeast`, `where` | true | false | true | true |

These are [annotation hints](https://modelcontextprotocol.io/specification/2025-11-25/server/tools). The role’s exposure list was `["Post", "Balance.get"]`. The [adapter](https://alchemy.run/domain/mcp/) passed the current HTTP request headers to RPC middleware by default. The middleware saw `x-seat` change from `write-test` to `read-test` within the same client session. See `@alchemy.run/domain/src/Ai.ts` lines 51–63 and 92–115.

**Harness evidence from documentation**

- [Claude Code](https://code.claude.com/docs/en/mcp#mcp-client-runtimes) v1 handles legacy protocols through 2025-11-25. Its v2 client can also probe 2026-07-28 and fall back. With a server named `bank`, [allow just the intended tools](https://code.claude.com/docs/en/headless#auto-approve-tools), e.g. `mcp__bank__Role_Post_send` and `mcp__bank__Role_Balance_get`. [Permission modes](https://code.claude.com/docs/en/permission-modes) govern unattended denials. `requiresUserInteraction` is a separate approval signal.
- [OpenCode](https://opencode.ai/docs/mcp-servers/#protocol-version) auto probes 2026-07-28 and can fall back to legacy through 2025-11-25. A forced newer revision would fail here. [Permissions](https://opencode.ai/docs/permissions/) use allow, ask and deny rules. Noninteractive clients handle unresolved requests. Configure the precise tool names, e.g. `bank_Role_Post_send`.
- [Alchemy’s Pi and OpenCode adapters](https://alchemy.run/ai/mcp-servers/) can use an injected Effect MCP client configured for 2025-11-25. Pi uses `mcp__bank__Role_Post_send` and [beforeTool](https://alchemy.run/ai/pi/) can block it. OpenCode uses `bank_Role_Post_send`.

No reviewed guide establishes a universal headless decision from `destructiveHint` alone. A live test needs the intended client builds and settings, a disposable seat and authorized model access. Compare negotiation and both calls with and without exact allow rules.

From the project root after `npm ci --ignore-scripts`, rerun with

```sh
node --import tsx spikes/v7-mcp/run.ts
```

[Captured output](output.txt)
