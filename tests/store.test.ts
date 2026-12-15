import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, unlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { before, test, type TestContext } from "node:test"
import { Effect } from "effect"
import { Lemonade, Seller, summer } from "../examples/lemonade/world.ts"
import { replay, run, Scenario, scripted } from "../packages/index.ts"
import type { Bundle } from "../packages/runner/types.ts"
import { listBundles, markRunning, readBundle, saveBundle } from "../packages/store/index.ts"

const id = "kiosk-abc123"
const plan = Scenario(Lemonade, { ...summer().data, budget: { ticks: 2, actionsPerTick: 6 } })
let result: Bundle

before(async () => {
  const seller = scripted("Seller", Seller, seat => Effect.gen(function* () {
    yield* seat.client.Menu.get("one")
    const price = seat.client.Price({ price: 150 })
    yield* price
    yield* price
    yield* seat.client.Menu.get("one")
    yield* Effect.flip(seat.client.Price({ price: -1 }))
    yield* seat.endTurn
  }))
  result = await Effect.runPromise(run(plan, seller, { id }))
})

async function runs(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "terrarium-store-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return join(dir, "runs")
}

const cell = (name: string): Bundle => ({ ...result, episode: { ...result.episode, id: name } })
const json = async (path: string) => JSON.parse(await readFile(path, "utf8"))

test("Lemonade replays from disk with distinct reads in one tick, duplicates and rejections", async t => {
  const root = await runs(t)
  assert.deepEqual(await listBundles(root), [])
  await saveBundle(root, result)
  const stored = await readBundle(root, id)
  assert.deepEqual(stored, JSON.parse(JSON.stringify(result)))
  assert.deepEqual(await listBundles(root), [{ id, status: "ready", episode: stored.episode }])
  const dir = join(root, id)
  assert.deepEqual((await readdir(dir)).sort(), [
    "episode.json", "events.ndjson", "inputs.ndjson", "manifest.json", "scores.json", "snapshots", "trace.ndjson",
  ])
  assert.deepEqual((await readdir(join(dir, "snapshots"))).sort(), ["0.json", "1.json", "2.json"])
  assert.deepEqual(stored.trace.slice(0, 5).map(x => x.outcome),
    ["accepted", "accepted", "duplicate", "accepted", "InvalidPrice"])
  const [first, , , second] = stored.trace
  assert.ok("output" in first && "output" in second)
  assert.notDeepEqual(first.output, second.output)
  assert.equal(stored.inputs.filter(x => x.command === "Price").length, 2)
  await assert.rejects(markRunning(root, result.episode), /already committed/)
  await assert.rejects(saveBundle(root, result), /already committed/)
  await Effect.runPromise(replay(Lemonade, stored))
})

test("preserves opaque metadata and new trace variants with nested multiline data", async t => {
  const root = await runs(t)
  const bundle = structuredClone(result)
  Object.assign(bundle.episode, {
    usage: { model: "mock", tokens: 10 }, lineage: { parent: "prev" }, oracle: [{ answer: null }],
    actorConfig: { context: "full" }, timings: [1.125],
  })
  const step = { kind: "model", step: bundle.trace.length + 1, tick: 2, role: "seller", actor: "Seller",
    outcome: "ok", operation: "generate", request: [{ content: "price\n🍋" }], response: { nested: [false, 0] } }
  const extended = { ...bundle, trace: [...bundle.trace, step] }
  await saveBundle(root, extended as Bundle)
  assert.deepEqual(await readBundle(root, id), JSON.parse(JSON.stringify(extended)))
})

test("interruption leaves a restartable marker and ignores private staging debris", async t => {
  const root = await runs(t)
  await markRunning(root, result.episode)
  await mkdir(join(root, ".stage-interrupted"))
  await writeFile(join(root, ".stage-interrupted", "events.ndjson"), "{")
  await assert.rejects(readBundle(root, id), /Incomplete/)
  assert.deepEqual(await listBundles(root), [{ id, status: "incomplete", episode: result.episode }])
  await markRunning(root, result.episode)
  await assert.rejects(saveBundle(root, { ...result, snapshots: [] }), /snapshot/)
  assert.equal((await listBundles(root))[0].status, "incomplete")
  await saveBundle(root, result)
  assert.equal((await listBundles(root))[0].status, "ready")
})

test("failed mid-turn bundles remain inspectable across restart", async t => {
  const root = await runs(t)
  const actor = scripted("Break", Seller, seat => Effect.gen(function* () {
    yield* seat.client.Menu.get("one")
    yield* Effect.die(new Error("interrupted"))
  }))
  const { bundle } = await Effect.runPromise(Effect.flip(run(plan, actor, { id })))
  assert.ok(bundle)
  assert.equal(bundle.episode.status, "failed")
  await saveBundle(root, bundle)
  const failed = await readBundle(root, id)
  assert.equal(failed.episode.ticks, 0)
  assert.equal(failed.trace[0].tick, 1)
  await markRunning(root, result.episode)
  assert.equal((await listBundles(root))[0].status, "incomplete")
  await saveBundle(root, result)
  const history = (await readdir(root)).find(name => name.startsWith(".history-"))!
  assert.deepEqual(await json(join(root, history, "episode.json")), failed.episode)
  assert.equal((await readBundle(root, id)).episode.status, "completed")
})

test("a limit before setup has no snapshots and still protects the result", async t => {
  const root = await runs(t)
  const early: Bundle = {
    ...result, episode: { ...result.episode, status: "limited", ticks: 0, reason: "wall-time" },
    inputs: [], events: [], trace: [], snapshots: [], scores: { curve: [], final: {} },
  }
  await saveBundle(root, early)
  assert.deepEqual(await readBundle(root, id), early)
  await assert.rejects(markRunning(root, result.episode), /already committed/)
  await assert.rejects(saveBundle(root, result), /already committed/)
})

test("only one concurrent publication wins and neither API replaces a terminal success", async t => {
  const root = await runs(t)
  const limited = { ...result, episode: { ...result.episode, status: "limited" as const, reason: "budget" } }
  const outcomes = await Promise.allSettled([saveBundle(root, result), saveBundle(root, limited)])
  assert.equal(outcomes.filter(x => x.status === "fulfilled").length, 1)
  const winner = outcomes[0].status === "fulfilled" ? result : limited
  const manifest = join(root, id, "manifest.json")
  const before = await readFile(manifest)
  await assert.rejects(markRunning(root, result.episode), /already committed/)
  await assert.rejects(saveBundle(root, limited), /already committed/)
  assert.deepEqual(await readFile(manifest), before)
  assert.deepEqual((await readBundle(root, id)).episode, winner.episode)
})

test("listing isolates unsupported, damaged and incomplete cells without accepting partial data", async t => {
  const root = await runs(t)
  for (const name of ["valid", "episode", "version", "digest", "missing", "truncated", "manifest"]) {
    await saveBundle(root, cell(name))
  }
  await markRunning(root, cell("running").episode)
  for (const [name, file] of [["episode", "episode.json"], ["version", "manifest.json"]]) {
    const path = join(root, name, file)
    await writeFile(path, JSON.stringify({ ...await json(path), schema: 2 }))
  }
  await unlink(join(root, "missing", "snapshots", "1.json"))
  await writeFile(join(root, "truncated", "events.ndjson"), "{")
  await writeFile(join(root, "manifest", "manifest.json"), "{")
  const path = join(root, "digest", "manifest.json")
  const manifest = await json(path)
  manifest.sha256["inputs.ndjson"] = "0".repeat(64)
  await writeFile(path, JSON.stringify(manifest))
  await assert.rejects(readBundle(root, "digest"), /Digest mismatch/)
  await assert.rejects(saveBundle(root, cell("episode")), /Unsupported/)
  const entries = await listBundles(root)
  assert.deepEqual(entries.map(e => [e.id, e.status]), [
    ["digest", "corrupt"], ["episode", "unsupported"], ["manifest", "corrupt"], ["missing", "corrupt"],
    ["running", "incomplete"], ["truncated", "corrupt"], ["valid", "ready"], ["version", "unsupported"],
  ])
  for (const entry of entries.filter(e => e.status === "corrupt" || e.status === "unsupported")) {
    assert.ok(entry.error)
    await assert.rejects(readBundle(root, entry.id))
  }
})

test("even matching digests cannot bless invalid order, malformed rows or missing data", async t => {
  const root = await runs(t)
  await saveBundle(root, result)
  const dir = join(root, id)
  const path = join(dir, "manifest.json")
  const manifest = await json(path)
  async function bad(file: string, text: string, reason: RegExp) {
    const original = await readFile(join(dir, file))
    const sha256 = { ...manifest.sha256, [file]: createHash("sha256").update(text).digest("hex") }
    await writeFile(join(dir, file), text)
    await writeFile(path, JSON.stringify({ ...manifest, sha256 }))
    await assert.rejects(readBundle(root, id), reason)
    await writeFile(join(dir, file), original)
  }
  const lines = (rows: unknown[]) => rows.map(row => JSON.stringify(row) + "\n").join("")
  await bad("trace.ndjson", "{\n", /Malformed JSON/)
  await bad("trace.ndjson", lines(result.trace).trimEnd(), /Truncated/)
  await bad("trace.ndjson", lines([result.trace[1], ...result.trace.slice(1)]), /trace step/)
  await bad("trace.ndjson", lines([{ ...result.trace[0], viewVersion: 999 }, ...result.trace.slice(1)]), /view version/)
  await bad("events.ndjson", lines(result.events.toReversed()), /tick order/)
  await bad("inputs.ndjson", lines(result.inputs.toReversed()), /tick order/)
  const inputs = [...result.inputs]
  ;[inputs[1], inputs[2]] = [inputs[2], inputs[1]]
  await bad("inputs.ndjson", lines(inputs), /unordered input/)
  await bad("events.ndjson", lines(result.events.slice(1)), /stream order/)
  await bad("snapshots/1.json", JSON.stringify(result.snapshots[2]), /snapshot/)
  await bad("scores.json", JSON.stringify({ final: {}, curve: [] }), /score/)
})

test("rejects unsafe ids and never reads or writes through symlinks", async t => {
  const root = await runs(t)
  for (const name of ["", ".", "..", "../out", "a/b", "a\\b", "/tmp", "a..b", ".hidden", "a\0b"]) {
    await assert.rejects(markRunning(root, cell(name).episode), /Unsafe/)
    await assert.rejects(saveBundle(root, cell(name)), /Unsafe/)
    await assert.rejects(readBundle(root, name), /Unsafe/)
  }
  const outside = await runs(t)
  await saveBundle(outside, result)
  await symlink(outside, root)
  await assert.rejects(saveBundle(root, cell("new")))
  await assert.rejects(readBundle(root, id))
  await unlink(root)
  await mkdir(root)
  const marker = join(root, ".running-" + id + ".json")
  await symlink(join(outside, id, "episode.json"), marker)
  await assert.rejects(markRunning(root, result.episode))
  assert.equal((await listBundles(root))[0].status, "corrupt")
  await unlink(marker)
  await symlink(join(outside, id), join(root, id))
  await assert.rejects(markRunning(root, result.episode))
  await assert.rejects(readBundle(root, id))
  await unlink(join(root, id))
  await saveBundle(root, result)
  for (const name of ["snapshots", "snapshots/0.json", "scores.json", "manifest.json"]) {
    const path = join(root, id, name)
    await rename(path, path + ".bak")
    await symlink(join(outside, id, name), path)
    await assert.rejects(readBundle(root, id))
    assert.equal((await listBundles(root))[0].status, "corrupt")
    await unlink(path)
    await rename(path + ".bak", path)
  }
  assert.deepEqual(await readdir(outside), [id])
})
