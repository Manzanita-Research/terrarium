# Bazaar

Saffron and Cobalt collect enamel. A merchant has two lots and can sell one per day. Their market opens for three days. Each buyer starts with $8.00 and the merchant starts with the two lots. A lot is worth $4.00 at the close.

## Try an auction

```sh
./bin/terrarium.mjs run --world bazaar --actor market --root runs/bazaar
./bin/terrarium.mjs sweep --world bazaar --root runs/bazaar
node --import tsx examples/bazaar/demo.ts runs/bazaar
./bin/terrarium.mjs replay run-3dea9c495d46012dfc24d26f --root fixtures/bazaar
./bin/terrarium.mjs dash --root fixtures/bazaar
```

The demo adds a [scripted character](character.ts) and a fork to the four CLI rosters. It verifies all six recordings with network access disabled for inference. In the dashboard, open **Market** and select **Step 31** on day 3. Cobalt sees the two closed rounds, its $8 balance and its own sealed bid. The middle pane shows the subsequent sale. Open **Overbid** and select **First rejection** for an unsuccessful settlement.

## What each trader knows

[The world](world.ts) declares three different Domain APIs. A trader can read a purse with the key `one`, read the Board with the same key, submit its own price in integer cents from 1 through 10,000 and end its turn. The server chooses the wallet from the command name. The first accepted bid or ask stands for the round. A missing seat passes. Every seat gets four calls per day including reads and EndTurn. A trader can use an explicit command ID for retries. The runner scopes these IDs by seat.

```ts
const market = simultaneous("market", "saffron", { saffron, cobalt, vendor })
const result = await Effect.runPromise(run(bazaar(), market))
```

Simultaneous means the engine collects one round, then clears it once. It calls the seats in roster order. [Each wallet](market.ts) has a separate event stream, so a bid receipt cannot reveal a competitor's price or stream version. No trader can read the clearing command or opening ledger. Only a completed round publishes its top price, ask, winner and payment. World authors must keep pending choices out of other role views and reactions. The in-process API assumes trusted scripts. Keep full bundles private.

The primary seat selects the default snapshot view. Each seat's opening, turn boundary, accepted inputs and observations are also recorded by role. A fork takes a whole roster and gives each new member its own public history. Each member has a fresh session. The optional [AI.Process adapter](../../packages/process/README.md) runs in memory and incurs no model calls. The regular CLI and runner can replay the recorded inputs without loading it.

## Settlement

On a tie the resolver draws from `["tie", round]` under the scenario seed. The highest bid that meets the ask pays its own price. A missing ask, a missing bid or a bid below the ask ends the round with no sale. A winner that cannot pay forfeits the round for all buyers. A sold-out merchant cannot sell a third lot.

A single Domain Decision reads all three wallets and commits both the purchase and the sale under one command ID. The transition checks conserve cash and goods. Every settlement compares them to the opening ledger. A rejected decision writes neither transfer event. The runner records the rejection separately from the accepted submission. The board publishes the result and the phase clears all three offers.

## Seed 7

| Day | Ask | High bid | Sale |
| --- | ---: | ---: | --- |
| 1 | $4.00 | $3.10 | No sale |
| 2 | $3.60 | $3.70 | Saffron |
| 3 | $3.70 | $3.80 | Cobalt |

The merchant moves the ask toward the high bid after a missed sale. Saffron increases its bid until it owns a lot. Cobalt raises its bid after seeing the prior sale. The [fixed strategies](actors.ts) also respond to a rejected top bid. In the fork after day 1 of Overbid, the new roster still sees $8.01 on the board. The merchant asks $6.10 on day 2 and the ensuing bids fall short.

Each score is cash plus marked inventory minus the wealth of the richest other trader. Scores can be negative. Total cash stays $16.00 and total stock stays two.

| Trader | Cash | Lots | Wealth | Lead |
| --- | ---: | ---: | ---: | ---: |
| Saffron | $4.30 | 1 | $8.30 | +$0.10 |
| Cobalt | $4.20 | 1 | $8.20 | −$0.10 |
| Vendor | $7.50 | 0 | $7.50 | −$0.80 |

See the [scenario](auction.json), [five rosters and fork](results.json) and [recordings](../../fixtures/bazaar). The [tests](../../tests/bazaar.test.ts) cover reversed collection order, two buyers tied for one lot across seven seeds, missing offers, rejections, scoped retries, isolated native tools, process memory, both fork paths and offline replay. For the dashboard, compare [the previous inspector](../../docs/screenshots/09-bazaar-before.jpg) with [the seat view](../../docs/screenshots/09-bazaar-after.jpg) and [the earlier rejection](../../docs/screenshots/09-rejection-before.jpg) with [the settlement explanation](../../docs/screenshots/09-rejection-after.jpg).
