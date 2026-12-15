# V11 · Does DomainEffectUI.make(Api) typecheck with Effect 4.2?

**Yes, compile-only.**

[run.ts](run.ts) imports `@alchemy.run/domain/EffectUI` and applies `make` to the [Teller Api](../bank.ts). It constructs a typed Post description and references Balance.watch and the generated layer. The [local tsconfig](tsconfig.json) enables strict checks including declaration files.

Compilation exited 0 on Effect 4.2.1 and Domain 2.0.0-beta.88. The command is silent on success. The captured line labels that result. No UI was rendered or scaffolded.

The [Effect UI adapter](https://alchemy.run/domain/effect-ui/) uses `effect/ui`. The locked dev dependencies include `@types/react` for an Alchemy declaration. The separate, optional Foldkit adapter is outside this test.

From the project root after `npm ci --ignore-scripts`, rerun with

```sh
node_modules/.bin/tsc --project spikes/v11-effect-ui --pretty false
```

[Captured output](output.txt)
