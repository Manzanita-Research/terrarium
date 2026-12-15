import assert from "node:assert/strict"
import { test } from "node:test"
import { Effect, Exit, Option, Schema } from "effect"
import * as D from "@alchemy.run/domain"
import {
  Clock, EndTurn, Phase, Scenario, ScenarioData, World, canonical, replay, run, scripted, verifyReplay,
} from "../packages/index.ts"
import { definition, demand, Lemonade, Price, Sell, seller, Seller, summer } from "../examples/lemonade/world.ts"

const easy = (days = 1) => Scenario(Lemonade, { ...summer().data, budget: { ticks: days, actionsPerTick: 4 } })
const play = Effect.runPromise
const nothing = scripted("Wait", Seller, () => Effect.void)

test("golden 30-day tutorial survives JSON and fresh hosts", async () => {
  const a = await play(run(summer(), seller))
  const b = await play(run(summer(), seller))
  const c = await play(replay(Lemonade, JSON.parse(JSON.stringify(a))))
  assert.equal(a.episode.ticks, 30)
  assert.equal(a.events.length, 153)
  assert.equal(a.events.filter(e => e.envelope.stream.startsWith("TickMarker/")).length, 30)
  assert.deepEqual(a.scores.final, { cash: 53100 })
  for (const other of [b, c]) {
    assert.deepEqual(other.events, a.events)
    assert.deepEqual(other.snapshots, a.snapshots)
    assert.deepEqual(other.scores, a.scores)
  }
  assert.equal(a.trace.length, 90)
  assert.deepEqual(a.trace.slice(0, 3).map(t => t.operation), ["Menu.get", "Price", "EndTurn"])
  assert.equal(a.events.filter(e => e.envelope.commandId.startsWith("seed/")).length, 1)
})

test("a changed input points to the first divergent fact, IDs are significant", async () => {
  const bundle = await play(run(easy(), seller))
  const changed = structuredClone(bundle)
  changed.inputs.find(i => i.command === "Price")!.input = { price: 75 }
  await assert.rejects(play(replay(Lemonade, changed)), /Replay diverged at events\[2\]/)
  const cause = structuredClone(bundle)
  cause.events[0].envelope.at = 77
  verifyReplay(bundle, cause)
  cause.events[0].envelope.correlationId = "anything"
  assert.throws(() => verifyReplay(bundle, cause), /events\[0\]/)
})

test("retry and rejection are visible attempts and do not double-write", async () => {
  const retry = scripted("Retry", Seller, seat => Effect.gen(function* () {
    assert.equal("StartEpisode" in seat.client, false)
    assert.equal("Sell" in seat.client, false)
    assert.equal("Settled" in seat.client, false)
    assert.ok(Option.isNone(yield* Effect.serviceOption(Clock)))
    yield* seat.send(new Price({ price: 75 }), "p")
    yield* seat.send(new Price({ price: 75 }), "p")
    const rejected = yield* Effect.flip(seat.client.Price({ price: -1 }))
    assert.equal(rejected._tag, "InvalidPrice")
    assert.ok(Exit.isFailure(yield* Effect.exit(seat.client.Price({ price: 78 }, { commandId: "p" }))))
    assert.equal(seat.ended, true)
  }))
  const a = await play(run(easy(), retry))
  assert.deepEqual(a.trace.map(t => t.outcome), ["accepted", "duplicate", "InvalidPrice", "SeatError"])
  assert.equal(a.inputs.filter(i => i.source === "actor").length, 1)
  assert.equal(a.events.filter(e => e.envelope.commandId === "p").length, 1)
  await play(replay(Lemonade, a))
})

test("budget can end a turn on a read without an explicit EndTurn", async () => {
  const bundle = await play(run(Scenario(Lemonade, { ...easy(2).data, budget: { actionsPerTick: 1, ticks: 2 } }),
    scripted("OnlyRead", Seller, seat => Effect.asVoid(seat.client.Menu.get("one")))))
  assert.equal(bundle.episode.ticks, 2)
  assert.equal(bundle.inputs.filter(i => i.source === "actor").length, 0)
  await play(replay(Lemonade, bundle))
})

test("a scheduled delivery lands once at tick + n, before the next phases", async () => {
  const supply = Phase("Schedule", ({ after, tick }) =>
    tick === 1 ? after(2, "one", new Sell({ buyers: 42, weather: "rain" })) : Effect.void)
  const world = World({ ...definition, phases: [supply, demand] })
  const bundle = await play(run(Scenario(world, easy(4).data), nothing))
  const landed = bundle.inputs.filter(i => i.source === "scheduled")
  assert.deepEqual(landed.map(i => i.tick), [3])
  assert.equal(bundle.inputs.filter(i => i.tick === 3 && i.command === "Sell")[0].source, "scheduled")
  await play(replay(world, bundle))
})

test("idle cannot turn suspended or failed work into a successful score", async () => {
  for (const task of [Effect.never, Effect.die(new Error("broken phase"))]) {
    const world = World({ ...definition, phases: [Phase("Bad", () => task)] })
    const result = await play(Effect.exit(run(Scenario(world, easy().data), nothing, { settleTimeoutMs: 200 })))
    assert.ok(Exit.isFailure(result))
  }
})

test("same IDs in simultaneous hosts keep independent balances", async () => {
  const actor = (price: number) => scripted(String(price), Seller, s => Effect.asVoid(s.client.Price({ price })))
  const a = easy(3)
  const [x, y] = await Promise.all([play(run(a, actor(0))), play(run(a, actor(125)))])
  assert.notEqual(x.scores.final.cash, y.scores.final.cash)
  assert.deepEqual(x.inputs.map(i => i.commandId), y.inputs.map(i => i.commandId))
  await play(replay(Lemonade, y))
})

test("schema and role configuration reject invalid worlds early", () => {
  assert.equal(canonical(Schema.decodeUnknownSync(ScenarioData)(easy().data)), canonical(easy().data))
  assert.throws(() => Scenario(Lemonade, { ...easy().data, config: { footfall: 1.2 } }))
  assert.throws(() => Scenario(Lemonade, { ...easy().data, budget: { ticks: 0, actionsPerTick: 2 } }))
  const Leaky = D.Api("Leaky", { model: definition.model, commands: [EndTurn.tag, "Sell"], views: [], streams: [], queries: [] })
  assert.throws(() => World({ ...definition, roles: { seller: Leaky } }), /Unprotected/)
})
