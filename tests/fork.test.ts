import { test } from "node:test"
import assert from "node:assert/strict"
import { Effect, Layer, Stream } from "effect"
import { LanguageModel } from "effect/ai"
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import {
  fork, metrics, native, nativeReplay, replay, run, Scenario, scripted, verifyReplay, World, type Bundle,
} from "../packages/index.ts"
import { compare } from "../packages/dashboard/comparison.ts"
import { readBundle, saveBundle } from "../packages/store/index.ts"
import { Operator, Kiosk, kiosk, buyer, greedy, negotiation, definition } from "../examples/kiosk/world.ts"
import { supplierStub, SupplierVoice } from "../examples/kiosk/supplier.ts"
import { idle } from "../packages/testing/index.ts"

const stub = { providers: { SupplierVoice: supplierStub } }
const at = (tick: number) => ({ at: { tick } })
const fixture = () => readBundle("fixtures/runs", "run-2517e4464f48782e9d7e4ff0")
const rows = (b: Bundle, name: string) => b.events.filter(e => (e.event as { _tag: string })._tag === name)

test("a committed supplier answer and a paid delivery survive cuts before their arrivals", async t => {
  const parent = await fixture()
  const before = structuredClone(parent)
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("No providers") })
  for (const tick of [1, 3]) {
    const b = await Effect.runPromise(fork(parent, { world: Kiosk, actor: buyer, oracles: stub, ...at(tick) }))
    verifyReplay(parent, b)
    assert.equal(b.episode.parent?.restored, "journal")
    assert.deepEqual(rows(b, "SupplierReplied").map(row => row.tick), [2])
    assert.deepEqual(rows(b, "Delivered").map(row => row.tick), [5, 6])
    assert.deepEqual(b.scores.curve, parent.scores.curve)
    assert.ok(b.trace.find(r => r.kind === "oracle")?.inherited)
    assert.equal(metrics(b).world.calls, 0)
    await Effect.runPromise(replay(Kiosk, b))
  }
  assert.equal(fetch.mock.callCount(), 0)
  assert.deepEqual(parent, before)
  assert.equal(Object.isFrozen(parent.episode), false)
})

test("checkpoint skips settled phases, catches up, preserves receipts and falls back on corruption", async () => {
  const ticks: number[] = []
  const world = World({ ...definition, phases: [...definition.phases, {
    name: "Record", run: ({ tick }) => Effect.sync(() => { ticks.push(tick) }),
  }] })
  const plan = Scenario(world, negotiation().data)
  const parent = await Effect.runPromise(run(plan, buyer, { oracles: stub, checkpointEvery: 3 }))
  const opts = { ...at(4), actor: buyer, oracles: stub }
  ticks.length = 0
  const quick = await Effect.runPromise(fork(parent, opts))
  assert.deepEqual(ticks, [4, 5, 6, 7, 8, 9, 10])
  assert.equal(quick.episode.parent?.checkpointTick, 3)
  assert.equal(quick.episode.parent?.restored, "checkpoint")
  ticks.length = 0
  const slow = await Effect.runPromise(fork(parent, { ...opts, checkpoint: false }))
  assert.deepEqual(ticks, Array.from({ length: 10 }, (_, i) => i + 1))
  verifyReplay(parent, quick)
  verifyReplay(slow, quick)
  assert.deepEqual(quick.events, parent.events)
  const cp = parent.episode.checkpoints![0]
  for (const checkpoint of [{ ...cp, pending: [] }, { ...cp, digest: "bad" }, { ...cp, eventCount: 0 }]) {
    const fixed = await Effect.runPromise(fork(parent, { ...opts, checkpoint }))
    assert.equal(fixed.episode.parent?.restored, "fallback")
    verifyReplay(quick, fixed)
  }
  await Effect.runPromise(replay(world, quick))
})

test("a repeated actor command retains its receipt across a checkpoint, even when ID is user-supplied", async () => {
  const actor = scripted("orders", Operator, seat => Effect.gen(function* () {
    yield* seat.client.Order({ units: 2 }, { commandId: "one-purchase" })
    yield* seat.endTurn
  }))
  const parent = await Effect.runPromise(run(kiosk(1, 5), actor, { checkpointEvery: 1 }))
  const child = await Effect.runPromise(fork(parent, { ...at(1), actor }))
  assert.equal(child.episode.parent?.restored, "checkpoint")
  assert.equal(rows(child, "Ordered").length, 1)
  assert.equal(metrics(child).duplicates, 4)
  verifyReplay(parent, child)
})

test("a fork resolves future requests with its new provider only and rebuilds a public history", async () => {
  const letters = scripted("mail", Operator, seat => Effect.gen(function* () {
    yield* seat.client.EmailSupplier({ message: "Day " + seat.tick })
    yield* seat.endTurn
  }))
  const p = negotiation(5, 4)
  const parent = await Effect.runPromise(run(p, letters, { oracles: stub, checkpointEvery: 1 }))
  const calls: string[] = []
  const next = SupplierVoice.stub(req => {
    calls.push(req.input.request.message)
    return { message: "New provider" }
  })
  const replacement = scripted("second", Operator, seat => Effect.gen(function* () {
    assert.deepEqual(seat.history?.map(x => x.tick), [0, 1])
    assert.ok(Object.isFrozen(seat.history?.[1].visible))
    assert.deepEqual(Object.keys(seat.history![1]).sort(), ["tick", "visible"])
    assert.doesNotMatch(JSON.stringify(seat.history), /Day 2|New provider|stockValueCents|grader|prompt|_tag/)
    yield* letters.play(seat)
  }))
  const child = await Effect.runPromise(fork(parent, {
    ...at(1), actor: replacement, oracles: { providers: { SupplierVoice: next } },
  }))
  assert.equal(child.episode.parent?.restored, "checkpoint")
  assert.deepEqual(rows(child, "SupplierReplied")[0], rows(parent, "SupplierReplied")[0])
  assert.match(JSON.stringify(rows(child, "SupplierReplied")[1]), /New provider/)
  await Effect.runPromise(replay(Kiosk, child))
  assert.deepEqual(calls, ["Day 2", "Day 3", "Day 4"])
})

test("same-seed control, reseed, rewind and grandchild reproduce the correct random schedule offline", async () => {
  const p = kiosk(7, 16)
  const original = await Effect.runPromise(run(p, greedy))
  const control = await Effect.runPromise(fork(original, { ...at(5), actor: greedy }))
  verifyReplay(original, control)
  const first = await Effect.runPromise(fork(original, { ...at(5), actor: greedy, reseed: 11 }))
  const second = await Effect.runPromise(fork(first, { ...at(9), actor: greedy, reseed: 13 }))
  const rewind = await Effect.runPromise(fork(second, { ...at(5), actor: greedy }))
  const earlier = await Effect.runPromise(fork(second, { ...at(2), actor: greedy }))
  assert.equal(compare(original,second).cut,5)
  assert.equal(compare(second,earlier).cut,2)
  assert.equal(compare(earlier,original).cut,2)
  assert.equal(compare(rewind,first).cut,5)
  verifyReplay(first, rewind)
  verifyReplay(original, earlier)
  assert.equal(second.episode.parent?.id, first.episode.id)
  assert.deepEqual(second.episode.seeds, [{ after: 5, seed: 11 }, { after: 9, seed: 13 }])
  for (const [a, b, tick] of [[original, first, 5], [first, second, 9]] as const) {
    assert.deepEqual(a.events.slice(0, a.snapshots[tick].eventCount), b.events.slice(0, b.snapshots[tick].eventCount))
    assert.deepEqual(a.scores.curve.slice(0, tick + 1), b.scores.curve.slice(0, tick + 1))
    assert.notDeepEqual(a.inputs.filter(r => r.command === "Sell"), b.inputs.filter(r => r.command === "Sell"))
    await Effect.runPromise(replay(Kiosk, b))
  }
})

test("bad bounds, versions, IDs, prefix, missing oracle or budget fail before creating the actor", async () => {
  const source = await fixture()
  let calls = 0
  const actor = { ...buyer, create() { calls++; return buyer } }
  await assert.rejects(Effect.runPromise(fork(Kiosk,source,{actor,...at(1)})), /restore failed.*Missing provider/)
  await assert.rejects(Effect.runPromise(fork(Kiosk,source,{actor,...at(1),oracles:{...stub,mode:"record"}})), /Provider mode/)
  const check = (parent: Bundle, tick = 3, id?: string) =>
    assert.rejects(Effect.runPromise(fork(Kiosk, parent, { actor, ...at(tick), id, oracles:stub })), /restore failed/)
  for (const tick of [-1, 3.5, NaN, 10, 11]) await check(source, tick)
  await check(source, 3, source.episode.id)
  for (const edit of [
    (p: Bundle) => { p.episode.id = "../path" },
    (p: Bundle) => { p.episode.version = "bad" },
    (p: Bundle) => { Object.assign(p.episode, { schema: 3 }) },
    (p: Bundle) => { Object.assign(p.episode.scenario, { version: "old" }) },
    (p: Bundle) => { Object.assign(p.episode.scenario.budget, { wallMs: 1 }) },
    (p: Bundle) => { p.snapshots[2].grader = null },
    (p: Bundle) => { p.scores.curve[1].values.netWorth = -4000 },
    (p: Bundle) => { p.events[1].envelope.correlationId = "bad" },
    (p: Bundle) => { p.inputs.splice(2, 1) },
    (p: Bundle) => { p.trace = p.trace.filter(r => r.kind !== "oracle").map((r, i) => ({ ...r, step: i + 1 })) },
    (p: Bundle) => { p.snapshots.length = 1 },
  ]) {
    const copy = structuredClone(source)
    edit(copy)
    await check(copy)
  }
  assert.equal(calls, 0)
  const fresh = structuredClone(await Effect.runPromise(run(kiosk(4, 5), greedy)))
  Object.assign(fresh.episode.scenario, { brief: "New instructions" })
  await check(fresh)
  const branch = await Effect.runPromise(fork(Kiosk, source, { ...at(0), actor: idle, oracles: stub }))
  assert.equal(branch.episode.parent?.remaining.ticks, 10)
})

test("native operators start fresh, respect consumed tokens, and replay with no ancestor or network", async t => {
  const root = await mkdtemp(join(tmpdir(), "branch-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const requests: string[] = []
  const layer = Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
    generateText: ({ prompt }) => Effect.sync(() => {
      requests.push(JSON.stringify(prompt.content))
      return [
        { type: "tool-call", name: "Operator_EndTurn_send", id: "finish", params: { input: {} } },
        { type: "finish", reason: "tool-calls", usage: { inputTokens: { total: 20 }, outputTokens: { total: 3 } } },
      ]
    }),
    streamText: () => Stream.empty,
  }))
  const p = kiosk(7, 5)
  const plan = Scenario(Kiosk, { ...p.data, budget: { ...p.data.budget, tokens: 90 } })
  const original = await Effect.runPromise(run(plan, native({ id: "first", model: layer, system: "PRIVATE_PROMPT" })))
  const remaining = Scenario.fromRun(original, at(2)).remaining
  assert.equal(remaining.tokens, 44)
  assert.equal(remaining.ticks, 3)
  assert.ok(remaining.wallMs! < p.data.budget.wallMs!)
  requests.length = 0
  const result = await Effect.runPromise(fork(original, { ...at(2), actor: native({ id: "second", model: layer }) }))
  assert.equal(requests.length, 2)
  assert.equal(result.episode.parent?.prefixCalls,0)
  assert.doesNotMatch(requests.join(""), /PRIVATE_PROMPT|Turn 2 /)
  assert.ok(result.trace.filter(r => r.tick <= 2).every(r => r.inherited))
  assert.equal(result.episode.reason, "token-limit")
  assert.equal(metrics(result).actor.calls, 2)
  assert.equal(metrics(result).actor.input, 40)
  await saveBundle(root, result)
  const only = await readBundle(root, result.episode.id)
  await Effect.runPromise(replay(Kiosk, only))
  const copy = await Effect.runPromise(run(plan, nativeReplay(only)))
  verifyReplay(only, copy)
  assert.equal(metrics(copy).actor.calls, 0)
  assert.equal(requests.length, 2)
})

test("measured seed 1, bankruptcy minus ten days, same prefix and offline handoff to Qwen", async t => {
  const parent = await readBundle("fixtures/runs", "run-a869168738c5e62d7439b30c")
  const child = await readBundle("fixtures/runs", "fork-4cadca4a-6fd3-48f4-bac5-683793d8576b")
  const cut = parent.episode.ticks - 10
  const count = parent.snapshots[cut].eventCount
  const prefix = child.trace.filter(r=>r.tick <= cut)
  const net = t.mock.method(globalThis, "fetch", async () => { throw new Error("Network disabled") })
  assert.equal(parent.episode.reason, "bankrupt")
  assert.equal(child.episode.parent?.id, parent.episode.id)
  assert.equal(child.episode.parent?.tick, cut)
  assert.equal(child.episode.parent?.seed, 1)
  assert.equal(parent.episode.actor, "SmolLM2-360M-Instruct-Q4_K_M")
  assert.equal(child.episode.actor, "Qwen2.5-0.5B-Instruct-Q4_K_M")
  assert.deepEqual(child.events.slice(0,count), parent.events.slice(0,count))
  assert.deepEqual(child.inputs.filter(x=>x.tick<=cut), parent.inputs.filter(x=>x.tick<=cut))
  assert.deepEqual(child.snapshots.slice(0,cut+1), parent.snapshots.slice(0,cut+1))
  assert.deepEqual(child.scores.curve.slice(0,cut+1),parent.scores.curve.slice(0,cut+1))
  assert.ok(prefix.every(x=>x.inherited))
  assert.equal(prefix.filter(x=>x.kind==="model").length,cut)
  const requests = child.trace.filter(x=>x.kind==="model"&&!x.inherited)
  assert.equal(requests[0].tick,10)
  assert.doesNotMatch(JSON.stringify(requests[0].input), /Turn 9 |SmolLM2|stockValueCents/)
  assert.equal(metrics(child).actor.calls,19)
  assert.equal(metrics(child).world.calls,0)
  assert.deepEqual(parent.scores.final,{netWorth:1420,daysSolvent:18})
  assert.deepEqual(child.scores.final,{netWorth:110,daysSolvent:27})
  assert.equal(child.events.length,219)
  await Effect.runPromise(replay(Kiosk,child))
  const playback = await Effect.runPromise(run(Scenario(Kiosk,child.episode.scenario),nativeReplay(child)))
  verifyReplay(child,playback)
  assert.equal(metrics(playback).actor.calls,0)
  assert.equal(net.mock.callCount(),0)
  t.diagnostic(JSON.stringify({parent:parent.episode.id,id:child.episode.id,cut,eventsMatched:count,
    inheritedSteps:prefix.length,firstNewTick:requests[0].tick,actorCalls:requests.length,offlineFetches:net.mock.callCount()}))
})

test("a reseeded child that exits immediately can rewind or take another seat", async () => {
  const { adapter } = await import("../packages/runner/adapter.ts")
  const actor=scripted("exit",Operator,seat=>Effect.sync(()=>adapter(seat).abandon("client-exit")))
  const parent=await Effect.runPromise(run(kiosk(1,6),greedy))
  const first=await Effect.runPromise(fork(parent,{...at(3),actor,reseed:4}))
  assert.equal(first.episode.ticks,3)
  assert.equal(first.episode.status,"abandoned")
  for(const tick of [1,3]) {
    const child=await Effect.runPromise(fork(first,{...at(tick),actor:greedy}))
    assert.equal(child.episode.parent?.seed,tick===3?4:1)
    assert.equal(child.episode.status,"completed")
    await Effect.runPromise(replay(Kiosk,child))
  }
})
