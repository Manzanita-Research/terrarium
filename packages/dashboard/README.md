# Reading an episode

Run `terrarium dash --root runs` to inspect recordings without importing a project. Use `--project ./terrarium.ts` for local fork choices or `--demo` for bundled example worlds. Only the demo browser includes example renderers. The [project guide](../cli/README.md) explains how to provide display information.

**Sweeps** groups original runs. Choose a row or column name for its recorded definition and parameters. A cell opens the matching trials in **Runs**, which also lists branches and incomplete attempts. Open a run to inspect **Starting scenario** and **Actor settings**. The scenario brief is the authored task. The **Model exchange** on a recorded step shows what the model actually received.

## Demo walkthrough

Use Node 24+ and `npm ci --ignore-scripts` in the repository root. No model weights or tokens are needed for the committed sample episodes.

```sh
./bin/terrarium.mjs dash --demo --root fixtures/runs
# To inspect the full local sweep after running it
./bin/terrarium.mjs dash --demo --root runs --port 4619
```

The viewer binds to loopback. The default port is 4618. It bundles the Effect UI app with esbuild on startup and serves local fonts. The server loads a project only when selected. It validates each manifest, record and snapshot before showing data. Refresh rescans the directory. Each filter and step is saved in the page URL.

## How did Qwen go bankrupt?

1. From **Sweeps**, open **Kiosk × Qwen2.5 0.5B**. Pick seed 1, run `run-91f6868cf8300ba6af2269aa`. The top line shows the terminal state. On day 6, cash was −$1.75 with 107 units in storage. Prepaid inventory still counts toward the $83.85 net worth.
2. Choose **Largest order**, or open [the decision](http://127.0.0.1:4618/?run=run-91f6868cf8300ba6af2269aa&step=13) on the machine running the viewer. At day 3, step 13 the model saw $111.50, three units in the machine, seven in storage and no pending stock. Spending $100 left $11.50. The purchase added $80 of stock value, so its immediate net worth effect was −$20. Sales added $6.75 and the fee took $5. Cash closed at $13.25, net worth at $98.85, down $20.65 on the day.
3. Move right one step. The dashboard read is now one event old. **Actor reads** shows only completed reads available to the author of the decision. A tool requested in the same model response could not inform that response. The displayed read history documents what reached the actor. A later context window may evict messages. **Role state** shows what was available, including changes since the previous turn. **Grader** is private.
4. **First rejection** goes to day 4, step 19. A second $100 order hit `InsufficientFunds`. There is no order event. Sales were zero. The prepaid batch arrived at day 5 settlement and no subsequent refill moved those units to the machine.
5. For a world response, open the **Negotiation × Buyer** cell, run `run-2517e4464f48782e9d7e4ff0`. Choose **First oracle**. Inspect the public correspondence, exact prompt and exchange, and expand **SupplierReplied** to see where the request ID lands on day 2. The quote is used on day 3.

Each line shows one grader or the recorded Kiosk cash balance on its own scale. The labels show the selected tick's close. Drag the chart, use a marker or choose a tick. Left and right move a single trace step. An initial or missing step shows the available snapshot with its tick. A start marker has no finished detail until publication. Unsupported and damaged records are listed separately.

## Reading a sweep

The grid separates actor configurations and scenario profiles. Seed and epoch vary within the same profile. Each cell's dots show complete outcomes on that cell's range. Hover for the median, standard error and seed list. A single outcome has no standard error. Incomplete, failed and limited runs retain their status and stay out of completed-score means. Coverage gaps use the observed seed and epoch combinations for that scenario. No files imply no knowledge of unplanned combinations. A completed bankruptcy is a valid scored outcome.

Usage displays actor and world calls separately. Unknown rates and missing measurements do not become zeros. Local inference has a zero API rate, which excludes the cost of the computer. For a different price table use the CLI report.

## Continue from an earlier day

Select an earlier day on the chart and choose **Fork after day …**. The form previews the remaining budget. Select an actor and optionally enter a new seed. **Create fork** writes a new episode under the viewer’s selected root. Choose a writable copy to preserve a fixture directory. Browsing and replaying records issue no model calls. Starting a local model fork requires weights in `.models` or `--models DIR`. For Kiosk, a deterministic supplier is available even without weights.

Compare opens at the first differing action. The two score curves use the same scale. Use the arrow keys or drag the chart to compare observations, results and private grading at a specific close. The ends of the lines reflect actual run lengths. Lineage shows the family and each cut. Missing ancestors leave the child inspectable. [Fork walkthrough](../runner/FORKS.md)

| View | Before | After |
| --- | --- | --- |
| Day 9 | [Detail](../../docs/screenshots/06-fork-start.jpg) | [Budget and actor](../../docs/screenshots/06-fork-after.jpg) |
| Compare | [Unpaired](../../docs/screenshots/06-compare-start.jpg) | [First change](../../docs/screenshots/06-compare-after.jpg) · [Day 28](../../docs/screenshots/06-compare-end.jpg) |
| Lineage | [One run](../../docs/screenshots/06-lineage-start.jpg) | [Family](../../docs/screenshots/06-lineage-after.jpg) |

To exercise the [fork browser test](../../tests/browser/fork.mjs), serve a **disposable copy** of `fixtures/runs` on port 4618. It creates a local idle branch and verifies both selections and mobile widths.

## Visual checks

The first three rows show the new routes at 1440 × 940. The decision pair starts at the terminal turn and jumps back to the largest order. Screenshots use the 16 measured episodes in `runs`. The committed sample includes those paths and the recorded fork.

| View | Start | Populated |
| --- | --- | --- |
| Sweep | [Start](../../docs/screenshots/05-sweeps-start.jpg) | [Results](../../docs/screenshots/05-sweeps.jpg) |
| Runs | [Start](../../docs/screenshots/05-runs-start.jpg) | [Table](../../docs/screenshots/05-runs.jpg) |
| Decision | [Start](../../docs/screenshots/05-detail-start.jpg) | [Order](../../docs/screenshots/05-detail.jpg) |
| Other states | [Rejection](../../docs/screenshots/05-rejection.jpg) | [Supplier](../../docs/screenshots/05-oracle.jpg) · [Phone](../../docs/screenshots/05-mobile.jpg) |

For [mixed outcomes](../../docs/screenshots/05-mixed.jpg), [missing records](../../docs/screenshots/05-incomplete.jpg) and [a provider failure](../../docs/screenshots/05-failure.jpg), the [test generator](../../tests/browser/mixed.ts) makes synthetic copies in a disposable folder. Serve that folder on port 4619 and run `tests/browser/mixed.mjs` with the same browser command. These screenshots contain artificial failure cases.

Run `node --import tsx --test tests/dashboard.test.ts tests/inspect.test.ts` for the file reader, statistics and decision links. With the viewer running on its default port, the [browser smoke script](../../tests/browser/dashboard.mjs) exercises the actual Effect UI using a local bb browser session.

```sh
bb browser-automation run "$SESSION" --script-file "$PWD/tests/browser/dashboard.mjs" --script-host "$HOST" --json
```

To repeat every browser check with an existing bb local headless session, run the following from the repository root. Use a session on the same machine as the checkout. The [suite runner](../../tests/browser/run.ts) starts and stops one loopback server at a time on ports 4618 and 4619. It copies the recorded data to a temporary directory so even the write test leaves the originals untouched. It prints the results as JSON and leaves ownership of the browser session with the caller.

```sh
node --import tsx tests/browser/run.ts "$SESSION" "$HOST"
```

Screenshots contain fictional public examples. A different runs directory may contain private inputs, grading criteria and provider text. Treat access to the viewer like access to the corresponding files.

## Harness comparison

Serve `fixtures/harness` and follow the [three-day comparison](../mcp/README.md). The [browser test](../../tests/browser/harness.mjs) checks names, usage, timing, budget, rejected commands, protocol and phone widths.

| View | Before | After |
| --- | --- | --- |
| Runs | [Start](../../docs/screenshots/07-runs-start.jpg) | [Harness names](../../docs/screenshots/07-runs-after.jpg) |
| Decision | [Start](../../docs/screenshots/07-detail-start.jpg) | [Protocol and permissions](../../docs/screenshots/07-detail-after.jpg) |
| Comparison | [Start](../../docs/screenshots/07-compare-start.jpg) | [Costs and latency](../../docs/screenshots/07-compare-after.jpg) |

## Conversations and reliability

Serve `fixtures/helpdesk` for the scripted sweep, `fixtures/dialogue` for the recorded Qwen exchange, or `fixtures/uneven` for different trial counts. See [Helpdesk](../../examples/helpdesk/README.md) for how to read the grades. A cell uses equal weight for each eligible seed. The reliability panel considers all scenarios in the current world, independent of the selected score dropdown.

| View | Before | After |
| --- | --- | --- |
| Reliability | [Start](../../docs/screenshots/09-sweep-before.jpg) | [All trials](../../docs/screenshots/09-sweep-after.jpg) |
| Small screen | [Start](../../docs/screenshots/09-phone-before.jpg) | [Coverage](../../docs/screenshots/09-phone-after.jpg) |
| Uneven trials | [Start](../../docs/screenshots/09-uneven-before.jpg) | [Different denominators](../../docs/screenshots/09-uneven-after.jpg) |
| Policy violation | [Start](../../docs/screenshots/09-check-before.jpg) | [Correct order, early change](../../docs/screenshots/09-check-after.jpg) |
| Courteous failure | [Start](../../docs/screenshots/09-polite-before.jpg) | [Wrong order state](../../docs/screenshots/09-polite-after.jpg) |
| Recorded Judge | [Start](../../docs/screenshots/09-judge-before.jpg) | [Linked rationale](../../docs/screenshots/09-judge-after.jpg) |

## Desk

Serve `fixtures/desk` and follow the [studio handoff](../../examples/desk/README.md). The [browser check](../../tests/browser/desk.mjs) follows a conflict, its consequence, a contrasting branch and the long-delayed file.

| View | Before | After |
| --- | --- | --- |
| Day 12 conflict | [Start](../../docs/screenshots/09-desk-conflict-before.jpg) | [Times and invitation](../../docs/screenshots/09-desk-conflict-after.jpg) |
| Day 12 repair | [Start](../../docs/screenshots/09-desk-move-before.jpg) | [Rescheduled booking](../../docs/screenshots/09-desk-move-after.jpg) |
| Day 13 recovery | [Start](../../docs/screenshots/09-desk-repair-before.jpg) | [Retained violation](../../docs/screenshots/09-desk-repair-after.jpg) |
| Day 19 delivery | [Start](../../docs/screenshots/09-desk-files-before.jpg) | [File evidence](../../docs/screenshots/09-desk-files-after.jpg) |
| Branch | [Start](../../docs/screenshots/09-desk-fork-before.jpg) | [Local replacements](../../docs/screenshots/09-desk-fork-after.jpg) |
