# V9 · Can Verify.model read and check a bank transfer with conservation?

**Yes, for this integer model.**

[bank.ts](bank.ts) gives two Account instances 1,000 cents each and one two-key Move decision. It rejects same-account moves, nonpositive amounts, overdrafts and cap violations. [run.ts](run.ts) passes the source URL, real Story, Teller Api and Node services to `Verify.model`. Each depth has a 100,000 budget and 200 requested walks of length up to 12, seed 1.

| Depth | Sequences | States | [First run](output.txt), ms | [Clean install](repeat.txt), ms |
| --- | ---: | ---: | ---: | ---: |
| 2 | 10,462 | 258 | 1,633.8 | 2,991.3 |
| 3 | 10,506 | 264 | 1,593.6 | 1,660.9 |

Each proved Nonnegative, UnderCap and per-transfer ConservesMoney, checked the whole-bank sum within the bound, and reached MoneyMoves. Each reported a maximum sampled length of four and replayed two sequences and seven walks as Stories. No unread or unfinished rule appeared.

The [verifier](https://alchemy.run/domain/verifying-models/) assumes exact integer arithmetic within its stated range and atomic decision commits. It excludes projection side effects, query and stream outputs. A bounded whole-model check does not prove the invariant for arbitrary lengths or establish performance on a larger world.

From the project root after `npm ci --ignore-scripts`, rerun with

```sh
node --import tsx spikes/v9-verifier/run.ts
```

[Captured output](output.txt)
