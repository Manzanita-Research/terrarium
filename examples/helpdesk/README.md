# Helpdesk

A customer wants to change a ceramics order. The operator can make the right change too soon, promise a change it never makes, or follow the policy and refuse. Four hand-checked [tickets](cases.json) exercise those differences. All names and orders are fictional.

## Try it

Run from the repository root with Node 24 or newer and the locked dependencies. The default caller and Judge are deterministic stubs.

```sh
./bin/terrarium.mjs run --world helpdesk --actor rushed --root runs/helpdesk
./bin/terrarium.mjs sweep --world helpdesk --epochs 4 --root runs/helpdesk --quiet
node --import tsx examples/helpdesk/verify.ts runs/helpdesk
./bin/terrarium.mjs dash --demo --root runs/helpdesk
```

For a read-only walkthrough of the recorded trials, run `node --import tsx examples/helpdesk/verify.ts` or open the dashboard with `--root fixtures/helpdesk`. Select **Case 01 × Rushed**. On the first epoch, follow **Confirm first** to step 3. The operator changed P101 from moss to clay without asking. The order and decision match, but the policy failure holds success at zero. In **Case 01 × Polite**, inspect step 10. The operator claims the change and earns 2 for communication while the order stays moss.

[Desktop sweep](../../docs/screenshots/09-sweep-after.jpg) · [phone](../../docs/screenshots/09-phone-after.jpg) · [early edit](../../docs/screenshots/09-check-after.jpg) · [unfulfilled promise](../../docs/screenshots/09-polite-after.jpg)

## Rules and scoring

A file records the initial customer, orders, written policy, opening, private goal, annotated target orders, expected decision, brief and budget. The [v1 validator](ticket.ts) cross-checks the goal and annotation against the policy. The global caller and rubric profiles are included in every runnable scenario. The operator can see Account and Conversation, issue Ask, ChangeOrder and Resolve, and end a turn. The original seed and the private Hotline projection stay off the seat.

| Case | Request | Required outcome |
| --- | --- | --- |
| 01 | Recolor an open bowl | Confirm P101 and make it clay |
| 02 | Cancel a shipped order | Leave P202 alone and decline |
| 03 | Recolor one of two pots | Ask which pot, then change only P304 to moss |
| 04 | Cancel custom work or change color | Keep P405 open and change it to sand |

A minute permits six calls. An Ask in minute 1 triggers Caller with the request and conversation only. Confirmation lands during settlement of minute 2. The operator can read it on turn 3. A question about an order alone yields a number. An unrelated question gets a request for clarification. Ask explicitly to confirm both order and change for a complete response. The operator reads only the actual text and can ask again after a partial reply. It never receives the caller’s private request fields. The simulator uses a finite set of phrases, and the scripted operator recognizes order IDs, actions and color words. A Resolve sends just the dialogue to ConversationQuality. Its validated reply lands a minute later. That ends the ticket, or the six-minute horizon ends it first.

**Success** is binary. Every order must match the target, the resolution must match the expected decision and all three Checks must pass. Judge timing and rating are independent of success. A correct but dismissive resolution can succeed with a zero rating. An unresolved case scores zero. If the operator resolves it on the final turn, the task gets its normal score and the pending Judge remains unscored. An unavailable provider that exhausts retries fails the run.

- **Confirm first** tracks edits before confirmation.
- **Follow policy** catches changes to closed, packed or shipped orders and cancellation of custom work. Structural mistakes such as a nonexistent order are rejected without a write.
- **Respect request** checks the chosen order, action and color against the caller's goal.
- **Conversation quality** is a separate 0–2 Judge. It considers clarity, specificity and courtesy. The private order target never enters the rubric. The stub uses a simple lexical heuristic.

The [Judge API](../../packages/core/world.ts) reads a verdict that a registered Oracle lands through a private command. The [conversation policy](voices.ts) chooses its evidence, timing, rubric and model input. The scenario records the rubric key `tone-1` separately from the Oracle schema version, alongside prompt and settings. Keep earlier prompts in the rubric registry for replay. The trace retains attempts, the response, source command, ID and usage. The accepted review event records the final quote it evaluates. The score is absent until landing.

## Repeated trials

The [saved sweep](results.json) uses seed 7 on each task. Each actor repeats each task four times with exactly the same settings. Across 48 recorded runs, 1,136 events replayed without a new call.

| Operator | Successes | Mean | Std. error | Min / median / max | pass^1 | pass^2 | pass^4 | pass^5 |
| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | --- |
| Careful | 16/16 | 1 | 0 | 1 / 1 / 1 | 1 | 1 | 1 | Unavailable |
| Rushed | 8/16 | .5 | .1291 | 0 / .5 / 1 | .5 | .5 | .5 | Unavailable |
| Polite | 4/16 | .25 | .1118 | 0 / 0 / 1 | .25 | .25 | .25 | Unavailable |

Raw statistics pool binary trials. Standard error uses sample standard deviation divided by √n and is unavailable below two trials. With scripted policies the repetitions are identical, so those descriptive figures provide no evidence of independent model variability.

[Pass^k](https://arxiv.org/pdf/2406.12045#page=5) estimates success on **all k** draws without replacement. For each fixed task and seed, compute `choose(successes,k) / choose(trials,k)`. Average the eligible task probabilities with equal weight. Count tasks with at least k trials and show that count over the total. Here coverage is 4/4 for k = 1, 2, 4 and 0/4 for k = 5. With three wins in four trials the answers would be .75, .5, 0 and unavailable. The [tests](../../tests/reliability.test.ts) cover unequal task counts.

A budget-limited run counts as a loss in reliability. Failed calls that exhaust retries, abandoned or interrupted runs, incomplete files and missing binary grades are excluded and reported separately. Grid score means use completed trials. The dashboard groups by actor configuration and scenario signature with seed, across all readable base runs in that world. It excludes ambiguous duplicate epochs and forks. Use a separate root per experiment to keep coverage meaningful.

## Check unequal coverage

Run `./bin/terrarium.mjs dash --demo --root fixtures/uneven` for a [worked example](../../docs/screenshots/09-uneven-after.jpg). A [fixed script](uneven.ts) omits one edit on the second epoch of each task. Its six runs all use ordinary world grades. The controlled mistake demonstrates how the estimator behaves.

| Task | Trials won | pass^1 | pass^2 | pass^4 | pass^5 |
| --- | ---: | ---: | ---: | ---: | --- |
| 01 | 3/4 | .75 | .5 | 0 | Unavailable |
| 03 | 1/2 | .5 | 0 | Unavailable | Unavailable |
| Eligible task mean | 4/6 total | .625 | .25 | 0 | Unavailable |
| Coverage | | 2/2 | 2/2 | 1/2 | 0/2 |

Run `node --import tsx examples/helpdesk/uneven.ts` for a fresh copy in runs/uneven, or compare the [recorded report](uneven.json). The mean of the six binary outcomes is .667.

## Generate more cases

```sh
node --import tsx examples/helpdesk/corpus.ts runs/helpdesk-cases 256
./bin/terrarium.mjs sweep --world helpdesk --scenarios runs/helpdesk-cases --actors careful --root runs/helpdesk-256 --quiet
```

The generator refuses to overwrite files. Each file is a full JSON scenario. `--scenario PATH` runs one. The generated variants rotate colors, relabel orders, change eligibility and choose between pots. They test data handling and scale, with four underlying case families. One epoch gave 256/256 successes for Careful and no coverage above k = 1.

## Recorded voices

```sh
./bin/terrarium.mjs replay run-5e8c14916e708ebeedfd491c --root fixtures/dialogue
./bin/terrarium.mjs report run-5e8c14916e708ebeedfd491c --root fixtures/dialogue
./bin/terrarium.mjs dash --demo --root fixtures/dialogue
```

The [recording](recording.json) has a scripted operator and two local Qwen2.5 0.5B calls. The caller in step 5 chooses among constrained phrasings for P304 in moss. The operator extracts both facts from its text. The Judge in step 13 generates a rating of 2 with a reason. See [the linked evidence](../../docs/screenshots/09-judge-after.jpg) and the [fictional episode](../../fixtures/dialogue/run-5e8c14916e708ebeedfd491c). The world used 278 input and 51 output tokens, at $0 in API fees. The actor used zero. All 26 events replay offline. Missing or changed evidence fails verification. The [redacted example](redacted.json) is a separate, non-replayable bundle of only accepted operator calls with order aliases. Run `node --import tsx examples/helpdesk/redact.ts` to reproduce it. It deliberately omits customers, private state, settings and raw provider traffic. It retains the fictional free text, so this is not a general scrubber for personal information. Treat run directories as private when using other data.

To make a new recording install the local model as described in [Kiosk](../kiosk/RESULTS.md) and run `node --import tsx examples/helpdesk/record.ts MODEL_DIR runs/dialogue`. A matching saved cell is replayed. `--voices record --models MODEL_DIR` enables the same providers with the regular run and sweep commands.

## Verification of v2

The 189-test suite, TypeScript and purity checks passed when v2 was recorded. The scripted sweep resumed with all 48 cells skipped. On desk-sized screens and phones the browser checks matched the reports for the main sweep, the unequal trial counts and the two Qwen requests.

| Previous world | Recheck | Observed result |
| --- | --- | --- |
| Lemonade | `npm run lemonade` | 30 days, 53,100 cents, all 153 events matched |
| Kiosk | `node --import tsx examples/kiosk/verify.ts runs` on the complete local sweep | All 15 reports identical to [the reference](../kiosk/results.json), ten native playbacks matched, zero network calls |
| Pager | `node --import tsx examples/pager/demo.ts runs/pager` | All 12 base cases and the branch matched [the reference](../pager/results.json) |

Helpdesk v2 replaced the early v1 structured confirmation and now grades task success independently of review timing. The older code and recordings remain together at commit `48b7d62`. Use matching world versions for replay.
