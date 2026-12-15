import assert from "node:assert/strict"
import * as Verify from "@alchemy.run/domain/Verify"
import { Story } from "@alchemy.run/domain/Story"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Effect, References } from "effect"
import { Bank, Teller } from "./bank.ts"

for (const depth of [2, 3]) {
  const settings = { depth, instances: 2, budget: 100000, walks: { count: 200, length: 12, seed: 1 } }
  console.log(settings)
  const start = performance.now()
  const report = await Verify.model(Bank, {
    apis: [Teller], source: new URL("./bank.ts", import.meta.url), story: Story.make(Bank), ...settings,
  }).pipe(Effect.provide(NodeServices.layer), Effect.provideService(References.MinimumLogLevel, "Warn"),
    Effect.runPromise)
  console.log("elapsed ms", (performance.now() - start).toFixed(1))
  console.log(Verify.render(report))
  console.log("undone", report.undone)
  assert.deepEqual(report.undone, [])
  const standing = (name: string) => report.rules.find(r => r.name === name)?.standing
  assert.equal(standing("Move.ConservesMoney"), "proved")
  assert.equal(standing("Bank.TotalCents"), "checked")
  assert.equal(standing("Bank.MoneyMoves"), "reached")
}
