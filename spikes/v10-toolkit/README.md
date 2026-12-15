# V10 · Can Effect AI call a toolkit generated at runtime?

**Yes. Import from `effect/ai`.**

[run.ts](run.ts) filters `Role.serves` for commands and view reads. `DomainAi.toToolkit(Role, {expose})` supplies a toolkit and handler layer. An in-memory `LanguageModel.make` mock inspects the tools and emits three tool calls. `LanguageModel.generateText` runs each via [the same middleware](../v1-middleware/role.ts) as MCP. No provider is involved.

`["Post", "Balance.get"]` generated `Role_Post_send` and `Role_Balance_get`. Omitting `expose` generated none. A post and read both returned 17. An overdraft gave `isFailure: true` and `InsufficientFunds`. The import `effect/unstable/ai` failed with `ERR_MODULE_NOT_FOUND` on 4.2.1.

The [Domain AI adapter](https://alchemy.run/domain/mcp/) returns a dynamic `Toolkit<Record<string, Tool.Any>>` (`@alchemy.run/domain/src/Ai.ts` lines 66–71). The generic service type left a direct `Effect.runPromise` pipeline with TS2345. Providing the real layers via `ManagedRuntime.make` compiled and worked. Check result tags at runtime and dispose the runtime.

From the project root after `npm ci --ignore-scripts`, rerun with

```sh
node --import tsx spikes/v10-toolkit/run.ts
```

[Captured output](output.txt)
