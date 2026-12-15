# V1 · Can middleware log accepted commands and rejection tags?

**Yes.**

[role.ts](role.ts) defines an `effect/rpc` `RpcMiddleware.Service`. It runs the next handler with `Effect.onExit`, takes the RPC tag, command ID and `x-seat` header from the request and reads the failure’s `_tag` via `Cause.squash`. [run.ts](run.ts) posts 5 cents and tries to withdraw 6 through `Role.clientInProcess`.

The log captured `ok → accepted` and `bad → InsufficientFunds`. The client got its balance and the original rejection unchanged. The same middleware sees [MCP](../v7-mcp/output.txt) and [toolkit](../v10-toolkit/output.txt) dispatches. Calls that fail before RPC dispatch or bypass the Api need separate observation if they count as attempts.

Attach middleware on each [command](https://alchemy.run/domain/command/) and [view](https://alchemy.run/domain/view/) declaration. The protected view also supplies a validator. The [Api](https://alchemy.run/domain/api/) options in `@alchemy.run/domain/src/Api.ts` lines 72–95 have no blanket middleware list. The sample header is a test label.

From the project root after `npm ci --ignore-scripts`, rerun with

```sh
node --import tsx spikes/v1-middleware/run.ts
```

[Captured output](output.txt)
