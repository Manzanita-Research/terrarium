# Judgment

From the repository root, run one stubbed Helpdesk ticket and the offline provider tests.

```sh
node --import tsx examples/judgment/run.ts
node --import tsx --test tests/judgment.test.ts
```

[Helpdesk](../../examples/judgment/helpdesk.ts) defines a typed view, three questions,
a stub and an `Assess` Domain command. The [triage world](../../examples/judgment/world.ts)
submits a ticket, records the policy response, lands the decision and verifies the replay.
The tests use the pinned TypeSafe client with an in-memory HTTP transport.

## Wiring

Import from `packages/judgment/index.ts`. Call `Judgment(name, { version, view, questions, lands })`
with a JSON view schema. Describe both outcomes for `probability`, each label for
`choice`, and each level from lowest to highest for `score`. One request asks all
questions about the same view. Bump the version when the questions or contract change.

- Register the oracle in the world and use its generated `profile` under its name in
  the scenario. The profile records the question definitions in `prompt`.
- In a policy, call `yield* Triage.request(port, source, ticket, "triage")`.
- Choose `Triage.stub(request => answers)` or `jev(Triage, clientLayer)`. Supply a
  self-contained `TypeSafeClient.layer(...)` with its Effect HTTP client provided.
  The provider pins `jev-1.14.0` and defaults to `"record"`. Pass `"live"` as the
  third argument to opt into live mode. The runner owns persistence and replay.

For a successful Jev call, `reply.raw` holds the original JSON body and `reply.usage`
carries reported token counts when supplied. Store the checked `reply.output` for
landing. It contains Effect's typed answers, including label-keyed distributions
that may have been rescaled to correct rounding. Stubs return this same answer shape.

When the provider returns a successful HTTP response with invalid answers, record
mode preserves the public JSON body and reported usage before validation. Each
retry is a separate world call. Network failures have unknown usage. Failed
answers never reach the domain command.

Only `lands` receives `probabilityBps`, `probabilitiesBps` and optional `confidenceBps`.
Scalar probabilities round to the nearest basis point. For a distribution, the
largest remainder method allocates exactly 10,000 points. Equal remainders break
ties by label in ascending code-unit order. A score keeps its fractional zero-based
`rating` and its most probable `label` (first level on ties).
