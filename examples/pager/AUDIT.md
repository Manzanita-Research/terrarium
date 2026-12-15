# Pager framework audit

Starting revision 540499e. Scope is a fictional service graph running in one fresh Domain host per episode. These are the pressure points identified before editing the framework.

## World first

| Requirement | Existing expression | Decision |
| --- | --- | --- |
| One-minute intervals | `World({unitMs:60_000})`, phase tick, `after(1, ...)` | Use integer time everywhere. No timer service or host clock. |
| Private injection and recovery | `Scenario.config` decoded by `World.prepare`, delivered to the phase | Apply faults in a private command. Keep truth out of the opening brief, exposed schemas and views. |
| Overlap and propagation | Domain state, deterministic decision and reducer | Count the union of cohorts inside Pager, with an explicit one-minute dependency delay. A general outage model would encode domain assumptions in core. |
| Operator tools | One role with explicit commands and views protected by Gate | Share the existing native toolkit and MCP mapping. No infrastructure adapter. |
| Impact, direction and policy | `Score("customerMinutesLost", read, false)` and `Check(name, read)` | Existing model handles grades. Record violations on the private grader observation alongside their tick and operation. |
| Retries, fork, replay | Stable command IDs, journal, `fork(..., {at:{tick}})` | Preserve pending commands on the Terrarium clock. Exercise a cut before and after a rollback request. |

## Presentation and entry points

1. The local catalog currently offers Kiosk and Lemonade. Register the example and scripts at the existing CLI and fork choice boundaries. Example registration is application wiring.
2. The viewer knows days for some worlds and otherwise labels a minute “Tick”. Its fork form promises to preserve orders and messages. This is a **Kiosk assumption in presentation**. A one-minute example needs a minute label and general pending-work language. A new core clock type would be unnecessary.
3. A Boolean grade can already fall from true to false, but a graph alone cannot identify which of two actions caused it. This is a **missing general viewer capability**. Use an optional grader finding with `{check,tick,operation,message}` and the accepted command's after-state. Do not assume that any action at the same tick caused a failure. If the link is uncertain, show the known tick only. Keep the finding on the private review surface. Changing every persisted Check to a structured object would invalidate existing Boolean scores.

4. `summary([completed], "avoidSymptomRollback")` would report zero samples for a completed failure. This is a **missing general capability in the sweep utility**. The dashboard already turns Boolean grades into 0/1 for aggregation. Do the same for the CLI, preserving the original scores and omitting absent values. A separate Pager summary would leave the next world's Checks broken. Cover pass, fail and a missing value in `tests/pager.test.ts`.
5. An increase in the primary score currently gets green text even when the score is a loss. This is a **Kiosk assumption in presentation**. Use the existing `higherIsBetter` field in the settlement card. The same card must still color a profit green. Test the loss and the rejected and accepted steps in the browser.

## Initial result at abb4578

The first working Pager implementation used the existing public APIs. No changes to the runner's execution, protocol, timing, bundle, actor, store or replay contracts were required. The sole cross-world runtime change was the sweep utility accepting Boolean observations alongside numbers. The 0/1 mean of a Check represents the pass rate among completed runs with recorded grades. The grid used this convention already.

- [Pager tests](../../tests/pager.test.ts) cover the same fault under multiple actors, native prompt isolation, exact retry, delayed propagation, elapsed loss, Check scores, timeline replay and forking with a pending change.
- [Evidence tests](../../tests/checks.test.ts) guard against wrong command attribution. They cover duplicate IDs, ambiguous evidence, missing observations, inherited history and older bundles.
- [Browser tests](../../tests/browser/pager.mjs) check grade direction and the two counterfactual outcomes, including the jump from a failure to the accepted command. No private fact is returned to the responder.
- The complete regression ran 161 tests. The 30-day Lemonade replay retained 153 events and 53,100 cents. All 15 earlier Kiosk reports were identical after this change.

The service and cohort rules stay in [incident.ts](incident.ts). The original display formatting recognized Pager’s view shapes in the dashboard. Reusable grade inspection consumes only the optional finding fields and journal receipts.

## Review follow-up

The first implementation at abb4578 made no core changes. The independent review identified two general gaps that were still visible in imported scenarios and saved files. These decisions precede the follow-up edits.

6. **Missing general capability in scenario validation.** A config schema can validate a build and an event schema can validate a release. Neither alone can reject a fault for build 42 when the initial release is 43, or a first failure outside the episode. A private example factory would leave CLI and replay imports unchecked. Add an optional world-level `validateScenario(data, config)` hook to the normal Scenario constructor, after version, schema and starting-event checks. Exercise altered releases, out-of-range time and the valid custom-release path.
7. **Missing general capability in saved time metadata.** The clock already supplies `unitMs`. Store that number in new episode records and sweep markers. Prefer it when rendering a minute, hour or day and retain existing fallback labels for older episodes. A Pager-only lookup would need a new special case for every clock. Check the value on disk and render it in the overview, timeline and fork form.
8. **Domain-specific formatting in the viewer.** Move Pager read and rollback formatting to the example, registered as an optional renderer. The dashboard can always show raw JSON when no custom renderer exists. No business rule executes in the viewer. Check both formatted responses and the original records in browser tests.

## Final changes after review

The only edit to `packages/core` was the optional cross-field validation hook in `world.ts`. It is checked during `Scenario` construction including file import. In the runner, new episodes and in-progress markers retain `unitMs` as optional schema-1 metadata. Earlier recordings still replay. The viewer uses this metadata for both direct and forked runs. The [example renderer](display.ts) contains the only Pager-specific formatting.

The updated [tests](../../tests/pager.test.ts) exercise different initial releases, horizon mismatch, equal log messages, an early health response, a speculative change before onset and a real MCP tool list. The final grader retains each scheduled cause, its active window and dependent services after recovery. The scale of the proof is 12 original episodes, one branch, bounded health masks and live SDK transport checks. No correctness claim about arbitrary graphs is made.
