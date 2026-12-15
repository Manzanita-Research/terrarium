# V12 · Is there an Effect client and how would a Judgment call Jev?

**Yes. Docs-only.**

**Selected provider.** Use [`@effect/ai-typesafe`](https://effect.website/docs/v4/api/ai-typesafe) to call TypeSafe directly. The [Effect model reference](https://effect.website/docs/v4/api/ai-typesafe/TypeSafeDecisionModel) lists `jev-1.14.0` for Jev 1.14. The other interfaces below document the original comparison.

[run.mjs](run.mjs) reads public package metadata and checks the [provider guide](https://github.com/Effect-TS/effect/blob/main/packages/ai/typesafe/README.md), SDK and HTTP references, pricing and a repeatability study for the terms used below. It never calls an inference endpoint. The output is a source availability check.

**Effect.** `@effect/ai-typesafe@4.2.1` declares `effect@^4.2.1`. Supply an Effect HTTP client, `TypeSafeClient.layerConfig()` and `TypeSafeDecisionModel.model("jev-1.14.0")`. Define `Decision.make({ input, decisions })` with `Decision.probability`, `Decision.classify` and `Decision.rate` from `effect/ai`. Pass the current view as `input` to `DecisionModel.decide`.

**Direct TypeSafe.** The [JavaScript SDK](https://docs.typesafe.ai/sdk/javascript) is `@typesafe-ai/sdk@0.7.0` (Node 22+). `new TypeSafeClient().systemOne({ model: "jev-1.14.0", state, questions })` returns named `answers`. A question map uses `noul(instructions)`, `choice(instructions, options)` and `score(instructions, levels)`. Read `.noul`, `.choice` or `.score` on each answer. A [score](https://docs.typesafe.ai/primitives/score) needs ordered descriptions. The sketch’s `levels: 5` would need five rubrics.

**OpenRouter.** [Jev](https://openrouter.ai/docs/guides/community/jev) uses `POST https://openrouter.ai/api/v1/decisions`, model `typesafe/jev-1.14`, `state` and `questions` keyed by ID. Each has `type`, `instructions` and any `criteria`, such as a map of choices or an ordered score array. The [wire schema](https://openrouter.ai/docs/api/api-reference/decisions/submit-a-decisions-request.md) returns keyed answers, probabilities and confidence where available, resolved model, ID and usage including cost. A Noul gives a probability. Preserve the actual returned fields.

[TypeSafe](https://typesafe.ai/pricing) and [OpenRouter](https://openrouter.ai/typesafe/jev-1.14) list US$0.042 per million input tokens and free output. Estimate per tick by summing input tokens across calls and multiplying by 0.042/1,000,000. Prefer reported usage when present. No identical-answer guarantee was found. The [vendor study](https://docs.typesafe.ai/cookbooks/consistency_choice_cookbook) varies a UID to avoid cache hits and observes probability variation. It does not settle byte-identical requests. Record outputs. A live measurement needs authorized provider access, a budget, representative ticks and repeated identical versioned payloads with timings, cache conditions and usage.

From the project root after `npm ci --ignore-scripts`, rerun with

```sh
node spikes/v12-jev/run.mjs
```

[Captured output](output.txt)
