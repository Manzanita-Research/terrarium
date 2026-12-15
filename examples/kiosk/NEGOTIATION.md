# Kiosk negotiation

`negotiation(seed = 7, ticks = 10)` uses the Kiosk v1 world, Operator tools,
starting books, demand formula and delivery schedule. Its scenario selects
`SupplierVoice` version 1. Supply `supplierStub` for deterministic tests or
`localSupplier(pool)` for local Qwen inference. The caller owns the pool.
In `kiosk()` the port skips the submission and Arrivals schedules the original
scripted batch. Negotiation skips that batch.

## What the supplier sees

The private SupplierThread view captures the current email and up to two
preceding letters at the time of `EmailSent`. The policy submits the original
Shop stream, sequence and command ID separately for correlation. Only the
shop and supplier identifiers, email, preceding correspondence and wholesale
terms reach the persona. The prompt contains no dashboard, note, seed, demand,
grading data or runner IDs. Anything the buyer writes in an email is visible
to the supplier.

The local provider renders the profile grammar for each request. An explicit
lot requires a quote for that quantity. An open inquiry permits either a quote
or a question. Qwen chooses the price and writes the message. The provider
returns the rendered request, public completion fields with the exact text,
and reported token counts. Malformed JSON remains available as text for the
coordinator to record and reject.

## Landing and expiry

An example **stub** output for the buyer's first email is

```json
{
  "message": "Thanks for your order inquiry. Here is our prepaid offer.",
  "quote": { "units": 36, "unitPriceCents": 82, "payment": "prepaid", "deliveryDelayDays": 2 }
}
```

The output schema rejects extra fields. The landing command takes its IDs from
the request. Shop checks the following before emitting `SupplierReplied`.

| Rejection | Rule |
| --- | --- |
| `WrongCorrespondent` | Only supplier `wholesale` can answer shop `one` on that shop's stream. |
| `InvalidReplyId` | The command ID must equal the oracle request ID. The numeric quote ID must match an unanswered email from the previous day. Closing the day drops unanswered IDs. |
| `InvalidMessage` | A reply must contain non-whitespace text and fit in 500 UTF-16 code units. |
| `InvalidTerms` | A quote must offer 1–100 whole units, exactly the requested quantity when specified, at 80–90 whole cents each. Payment must be `prepaid` and delivery must take two ticks. |

The first accepted reply in a settlement replaces the previous Inbox batch.
Subsequent replies append in landing order. Quotes remain usable until spent
or replaced by the next accepted batch. A text-only reply omits `quote`. Its
v1 Inbox row has `used: true`, zero units and zero price, so it cannot be
ordered. Prose never sets terms. Only a successful `Order` spends cash,
consumes the quote and adds prepaid stock.

## Buyer and offline checks

The scripted `buyer` refills and requests 36 units on turn 1. The reply lands
during tick 2 settlement. On turn 3 the buyer reads Inbox and orders the exact
lot using its quote ID. If there is no affordable offer the buyer pays the
standard price. Check the `Ordered` event's `quoteId` to distinguish these
paths. The end of tick 3 has 36 units pending, due at tick 5 settlement and
available for refill on turn 6. Later orders use the standard price.

Run the isolated Domain and provider tests without loading any weights.

```sh
node --import tsx --test tests/negotiation.test.ts
npm run check
```

## Inspect the recorded negotiation

```sh
./bin/terrarium.mjs replay run-2517e4464f48782e9d7e4ff0 --root fixtures/runs
./bin/terrarium.mjs report run-2517e4464f48782e9d7e4ff0 --root fixtures/runs
TERRARIUM_PROOF=1 node --import tsx --test tests/supplier-recording.test.ts
```

The [committed episode](../../fixtures/runs/run-2517e4464f48782e9d7e4ff0) pairs the scripted buyer with a real local Qwen2.5 0.5B Instruct supplier. Actor inference used zero calls. The world used one call with 189 input and 57 output tokens. The offline test disables fetch and checks the accepted inputs, normalized events, all 11 snapshots and final scores on a fresh host. It also removes the response, then changes the requested quantity. Each edit fails on the exact request ID.

| Day | Evidence |
| --- | --- |
| 1 | Step 3 sends the email. Shop/one event 3 triggers step 5, request `oracle/SupplierVoice/Shop%2Fone/3/action%2F1%2Foperator%2F2/reply`. Qwen writes “I'm ready to offer 36 units at 82 cents each.” |
| 2 | The same ID lands `SupplierReplied` at Shop/one event 7. The quote is prepaid for delivery in two ticks. |
| 3 | Shop/one event 11 records the $29.52 payment against quote 1. At close the buyer has $93.48 and 36 units pending. Cut here to test a fork. |
| 5 | The original shipment arrives as Shop/one event 19. A second order placed on day 4 arrives separately on day 6. |
| 10 | Final cash is $100.48 and 33 owned units are worth $26.40. Total net worth is $126.88. |

Use `--supplier record` to run the negotiation with local models after `npm run models`. The default provider mode captures the rendered request and the completion, including its original JSON text. `--supplier live` retains only the validated reply and usage for playback. `--supplier stub` runs the deterministic offer. Kiosk without a supplier flag uses the original scripted batch unless the scenario file enables SupplierVoice. `--actor` selects the operator independently.

The coordinator resolves requests at settlement. It retries provider errors, timeouts and invalid schema responses once by default, with a 30-second timeout per attempt. Only a validated answer schedules a command. The next tick's arrivals sort by due tick then command ID in ascending code-unit order. Domain can still reject the terms. Duplicate submissions with identical inputs collapse to one request. Conflicting duplicates or missing recordings fail the run. If all attempts fail, Kiosk lands a separate `SupplierRequestExpired` event. The closed Inbox notice gives no discount and cannot be spent. A scheduled command after the episode horizon stays in the clock journal and its trace row carries `pendingAtEnd`.
