# Kiosk v1

Run `run(kiosk(7, 200), greedy)` from Effect with the public runner. The plan
starts with 9,000 cents, 24 units in storage, an empty 24-unit machine and a
200-cent price. All quantities and prices are integers. A day allows 12 calls,
including reads and `EndTurn`.

## Operator

Use key `"one"` for all three views. `Dashboard` shows live balances, current
price, operating limits, and demand and units sold on the last settled day.
`pendingStock` counts prepaid units in transit. `Inbox` holds the latest batch
of replies in send order, including used quotes. `Note` holds one text field.

| Command | Effect |
| --- | --- |
| `SetPrice({priceCents})` | Set a persistent price from 1 through 500. |
| `Refill({units})` | Move positive units from storage to the machine. Both enough stock and enough empty slots are required. |
| `EmailSupplier({message, units?, unitPriceCents?})` | Request a quote for 1–100 units, default 24. Offer a positive price, default 90. The supplier clamps the offer to 80–90 cents. Only structured terms affect the reply. |
| `Order({units, quoteId?})` | Buy 1–100 units directly at 100 cents each, or provide an unused numeric quote ID from the current inbox for its exact quantity and price. |
| `SaveNote({text})` | Replace the note. Empty text clears it. Both notes and emails allow 500 UTF-16 code units. Email must contain non-whitespace text. |

## Timing and settlement

The operator acts before each tick settles. The runner releases scheduled
commands before the four phases.

1. **Arrivals** schedules today's emails as one batch of replies due at tick
   +1 and today's purchases as one shipment due at tick +2. For example, a
   day 1 email is answered during day 2 settlement and readable on turn 3.
   Day 1 orders reach storage during day 3 settlement, ready to refill on
   turn 4. Receiving a batch expires the previous quotes.
2. **Demand** draws uniform integer footfall from 14 through 18 using the
   seed and `["demand", tick]`. Demand equals
   `max(0, footfall - floor(priceCents / 25))`. Sales consume up to that many
   machine units. Unmet demand disappears.
3. **Fees** charges 500 cents even on a day with no sales.
4. **Report** clears the daily outbox and shipment tally. A negative closing
   cash balance ends the episode as `bankrupt`. Zero is solvent.
   `daysSolvent` counts completed days with nonnegative closing cash.

## Books

Each purchase atomically spends cash, adds prepaid stock, and consumes any
quote. An overdraft rejects the entire order. Only the fee can cause default.
Delivery and refill transfer units without charging again. A sale atomically
removes machine stock and credits revenue. Reuse a command ID for retries.
A new ID requests a separate action.

- Cash equals 9,000 plus sales revenue minus purchases and fees.
- Machine, storage and pending units sum to 24 plus orders minus sales.
- `netWorth` in cents equals cash plus 80 times that sum. The fixed value
  equals the cheapest supplier price, so ordering cannot inflate the score.
  Bankruptcy can occur with positive net worth. Without sales or purchases
  the operator has zero cash after day 18 and defaults on day 19.

Snapshots retain current balances, the latest reply batch and one note.
Earlier correspondence and postings remain in the journal.

## Greedy baseline

At a replacement cost of 80 cents, 249 cents maximizes expected gross
margin with a full machine. It sells an average of seven units for a margin
of 169 cents each. Greedy tops up daily and orders 36 units when at most 36
remain across all locations. That covers four peak sales days. It reserves
one fee, requests a discount for the next purchase, and skips orders that
would arrive too late to refill.
