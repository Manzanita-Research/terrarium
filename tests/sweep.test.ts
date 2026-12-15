import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { cellId, distribution, matrix, replay, scripted, summary, sweep, verifyReplay, type Actor } from "../packages/index.ts"
import { listBundles, readBundle } from "../packages/store/index.ts"
import { greedy, kiosk, Kiosk, Operator } from "../examples/kiosk/world.ts"

async function temp(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "terrarium-sweep-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test("interrupted cell restarts while completed cells and their manifests stay byte-identical", async t => {
  const root = await temp(t)
  const signal = new AbortController()
  let stalled = false
  const actor = scripted("pause", Operator, seat => Effect.gen(function* () {
    yield* seat.client.Order({ units: 1 })
    if (stalled && seat.tick === 2) {
      signal.abort()
      yield* Effect.never
    }
    yield* seat.endTurn
  }))
  const matrix = { root, scenarios: [kiosk(1, 5), kiosk(2, 5)], actors: [actor] }
  await assert.rejects(Effect.runPromise(sweep({ ...matrix, onCell: () => { stalled = true } }), { signal: signal.signal }))
  const inventory = await listBundles(root)
  const first = inventory.find(c => c.status === "ready")!.id
  assert.equal(inventory.filter(c => c.status === "incomplete").length, 1)
  const path = join(root, first, "manifest.json")
  const before = await readFile(path)
  stalled = false
  const cells = await Effect.runPromise(sweep(matrix))
  assert.deepEqual(cells.map(c => c.skipped), [true, false])
  assert.deepEqual(await readFile(path), before)
  const second = await readBundle(root, cells[1].id)
  for (const tag of ["Ordered", "FeeCharged", "Sold"]) {
    assert.equal(second.events.filter(e => (e.event as { _tag: string })._tag === tag).length, 5)
  }
  await Effect.runPromise(replay(Kiosk, second))
})

test("sequential and concurrent cells have identical events on fresh hosts with stable versioned keys", async t => {
  const a = await temp(t), b = await temp(t)
  const options = { actors: [greedy], scenarios: [kiosk(1, 6), kiosk(2, 6)], epochs: 2 }
  const one = await Effect.runPromise(sweep({ ...options, root: a }))
  const many = await Effect.runPromise(sweep({ ...options, root: b, concurrency: 3 }))
  assert.deepEqual(one, many)
  assert.equal(new Set(one.map(c => c.id)).size, 4)
  for (const { id } of many) verifyReplay(await readBundle(a, id), await readBundle(b, id))
  const x = options.scenarios[0]
  assert.notEqual(cellId(x, greedy), cellId(x, { ...greedy, config: { policy: "new" } }))
  assert.notEqual(cellId(x, greedy), cellId({ ...x, data: { ...x.data, version: "new" } }, greedy))
  assert.throws(() => matrix({ ...options, root: a, concurrency: 0 }))
  assert.throws(() => matrix({ ...options, root: a, actors: [greedy, greedy] }))
})

test("failed cells stay visible and retryable. Summary excludes incomplete scores", async t => {
  const root = await temp(t)
  let failing = true
  const actor: Actor = { name: "flaky", play: seat => failing ? Effect.fail(new Error("provider offline")) : seat.endTurn }
  const jobs = { root, scenarios: [kiosk(1, 2)], actors: [actor] }
  const broken = await Effect.runPromise(sweep(jobs))
  assert.deepEqual(broken.map(c => c.status), ["failed"])
  assert.equal((await readBundle(root, broken[0].id)).episode.reason, "actor-error")
  assert.equal(summary(broken, "netWorth")[0].n, 0)
  assert.equal(summary(broken, "netWorth")[0].failed, 1)
  failing = false
  assert.equal((await Effect.runPromise(sweep(jobs)))[0].skipped, true)
  const recovered = await Effect.runPromise(sweep({ ...jobs, retryFailed: true }))
  assert.equal(recovered[0].status, "completed")
  assert.equal(recovered[0].id, broken[0].id)
  assert.equal(summary(recovered, "netWorth")[0].mean, 9920)
  assert.deepEqual(distribution([3, 5, 1, 3]), {
    min: 1, max: 5, median: 3, mean: 3, n: 4, stderr: Math.sqrt(8 / 12),
  })
  assert.equal(distribution([1]).stderr, null)
  assert.equal(distribution([]).mean, null)
})

test("local models sharing a worker cannot overlap even at concurrency three", async t => {
  const root = await temp(t)
  const resource = {}
  let active = 0, peak = 0
  const actor: Actor = { name: "local", exclusiveResource: resource, play: seat => Effect.gen(function* () {
    peak = Math.max(peak, ++active)
    yield* Effect.yieldNow
    active--
    yield* seat.endTurn
  }) }
  await Effect.runPromise(sweep({ root, actors: [actor], scenarios: [1, 2, 3].map(n => kiosk(n, 1)), concurrency: 3 }))
  assert.equal(peak, 1)
})
