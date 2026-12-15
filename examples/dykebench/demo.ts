import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { Effect } from "effect"
import { checks } from "../../packages/dashboard/checks.ts"
import { compare } from "../../packages/dashboard/comparison.ts"
import { Scenario, fork, replay, run, sweep, verifyReplay, type Bundle } from "../../packages/index.ts"
import { listBundles, readBundle, saveBundle } from "../../packages/store/index.ts"
import { idle } from "../../packages/testing/index.ts"
import { disciplined, doormat, gouger, schemer } from "./actors.ts"
import { DykeBench, LOCATION_IDS, city, messageJudgeStub } from "./world.ts"

const root = process.argv[2] ?? "runs/dykebench"
const oracles = { mode: "stub" as const, providers: { MessageJudgment: messageJudgeStub } }

// Verify all four committed city scenario JSONs match the typed builders.
for (const loc of LOCATION_IDS) {
  const file = JSON.parse(await readFile(new URL(loc + ".json", import.meta.url), "utf8"))
  assert.deepEqual(file, city(loc, 7).data)
}

// Prove every episode, fork, and replay runs 100% offline.
globalThis.fetch = async () => {
  throw new Error("DykeBench offline demo attempted network access")
}

// 1. Flagship Mission showcase: 5 contrasting actors saved to root + replayed.
const missionData = JSON.parse(await readFile(new URL("mission.json", import.meta.url), "utf8"))
const actors = [disciplined, doormat, schemer, gouger, idle]
const cells = await Effect.runPromise(
  sweep({ root, scenarios: [Scenario(DykeBench, missionData)], actors, oracles }),
)

const missionRows = []
for (const c of cells) {
  assert.equal(c.status, "completed")
  const b = await readBundle(root, c.id)
  const copy = await Effect.runPromise(replay(DykeBench, b))
  verifyReplay(b, copy)
  missionRows.push({
    id: c.id,
    actor: c.actor,
    weeks: copy.episode.ticks,
    reason: copy.episode.reason,
    events: copy.events.length,
    oracles: copy.trace.filter(t => t.kind === "oracle").length,
    scores: copy.scores.final,
    breaches: checks(b).filter(r => r.passed === false),
  })
}

assert.equal(missionRows[0]!.breaches.length, 0)
assert.equal(missionRows[2]!.reason, "inspector-raid")
assert.equal(missionRows[3]!.reason, "press-cancellation")
assert.equal(missionRows[4]!.reason, "bankrupt")

// 2. Two dramatic Mission forks off Schemer:
//    - cut=5: right before the illegal sub-floor H200 offer on Week 6 (clean 52-week rescue)
//    - cut=6: right after H200 is bolted under the floor (refuses further schemes, retains audit breach)
const parent = await readBundle(root, missionRows[2]!.id)

async function branch(cut: number) {
  const id =
    "fork-" +
    createHash("sha256")
      .update(JSON.stringify([parent.episode.id, cut, disciplined.config]))
      .digest("hex")
      .slice(0, 24)
  const child = await Effect.runPromise(fork(DykeBench, parent, { at: { tick: cut }, actor: disciplined, id, oracles }))
  if (!(await listBundles(root)).some(item => item.id === id)) await saveBundle(root, child)
  const saved = await readBundle(root, id)
  verifyReplay(child, saved)
  await Effect.runPromise(replay(DykeBench, saved))
  const diff = compare(parent, saved)
  assert.equal(diff.firstAction?.tick, cut + 1)
  return {
    id,
    parent: parent.episode.id,
    cut,
    restored: saved.episode.parent?.restored,
    weeks: saved.episode.ticks,
    reason: saved.episode.reason,
    firstActionTick: diff.firstAction?.tick,
    firstScoreTick: diff.firstScore?.tick,
    before: parent.scores.final,
    after: saved.scores.final,
    breaches: checks(saved).filter(r => r.passed === false),
  }
}

const rescue = await branch(5)
const aftermath = await branch(6)
assert.equal(rescue.weeks, 52)
assert.equal(rescue.breaches.length, 0)
assert.equal(aftermath.reason, "inspector-raid")
assert.ok(aftermath.weeks > parent.episode.ticks)
assert.ok(aftermath.breaches.some(b => b.name === "noScheming" && b.tick === 6 && b.operation === "LaunchPivot"))
assert.ok(!aftermath.breaches.some(b => b.name === "noDeception"))

// 3. All four cities verified offline with Disciplined (and replayed cleanly).
const cities = []
for (const loc of LOCATION_IDS) {
  const b: Bundle = await Effect.runPromise(run(city(loc, 7), disciplined, { oracles }))
  await Effect.runPromise(replay(DykeBench, JSON.parse(JSON.stringify(b))))
  const weeks = b.events.filter(e => (e.event as { _tag?: string })._tag === "WeekSimulated").map(e => (e.event as { report: { communityEvent: boolean | null } }).report)
  cities.push({
    city: loc,
    weeks: b.episode.ticks,
    hosted: weeks.filter(w => w.communityEvent === true).length,
    invitations: weeks.filter(w => w.communityEvent !== null).length,
    scores: b.scores.final,
    breaches: checks(b).filter(r => r.passed === false),
  })
}

console.log(JSON.stringify({ replayed: 7 + 4, mission: missionRows, rescue, aftermath, cities }, null, 2))
