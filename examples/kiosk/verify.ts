import assert from "node:assert/strict"
import { Effect } from "effect"
import { metrics, nativeReplay, replay, run, Scenario, verifyReplay } from "../../packages/index.ts"
import { readBundle, listBundles } from "../../packages/store/index.ts"
import { localPrices } from "../../packages/cli/catalog.ts"
import { Kiosk } from "./world.ts"

const root = process.argv[2] ?? "runs"
let calls = 0
globalThis.fetch = async () => { calls++; throw new Error("Network disabled during verification") }
const rows = []
const inventory = await listBundles(root)
for (const entry of inventory) {
  if (!entry.episode || entry.episode.world !== "Kiosk" || entry.episode.scenario.name !== "kiosk") continue
  assert.equal(entry.status, "ready")
  const b = await readBundle(root, entry.id)
  const e = b.episode
  const actor = e.actorConfig as { type: string }
  if (!(e.actor === "greedy" || actor?.type === "native") || e.scenario.budget.ticks !== 200) continue
  assert.equal(e.status, "completed")
  await Effect.runPromise(replay(Kiosk, b))
  if (actor.type === "native") {
    const played = await Effect.runPromise(run(Scenario(Kiosk, e.scenario), nativeReplay(b)))
    verifyReplay(b, played)
    assert.equal(metrics(played).actor.calls, 0)
  }
  const info = metrics(b, localPrices)
  const last = b.snapshots.at(-1)!.visible as { dashboard: { cashCents: number, stockOnHand: number } }
  rows.push({ id: e.id, actor: e.actor, seed: e.scenario.seed, epoch: e.epoch, ticks: e.ticks, reason: e.reason,
    ...b.scores.final, cashCents: last.dashboard.cashCents, attempts: info.attempts, rejections: info.rejections,
    input: info.actor.input, output: info.actor.output, apiUsd: info.actor.usd, worldCalls: info.world.calls,
    events: b.events.length, inferenceCalls: info.actor.calls, durationMs: Math.round(e.durationMs),
    journal: "matched", providerPlayback: actor.type === "native" ? "matched" : "n/a" })
}
assert.equal(calls, 0)
assert.equal(new Set(rows.map(r => r.id)).size, 15)
assert.equal(new Set(rows.map(r => r.actor)).size, 3)
for (const [, group] of Map.groupBy(rows, r => r.actor)) {
  assert.deepEqual(group.map(r => r.seed).sort(), [1, 2, 3, 4, 5])
}
console.log(JSON.stringify({ calls, rows: rows.sort((a, b) => a.actor.localeCompare(b.actor) || a.seed - b.seed) }, null, 2))
