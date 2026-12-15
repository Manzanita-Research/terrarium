import assert from "node:assert/strict"
import { test } from "node:test"
import { Effect, Exit, Option, Schema, Layer } from "effect"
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
  for (const patch of [{ input: { price: -1 } }, { command: "Sell" }]) {
    const invalid = structuredClone(bundle)
    Object.assign(invalid.inputs.find(i => i.command === "Price")!, patch)
    await assert.rejects(play(replay(Lemonade, invalid)), /Replay diverged at inputs\[1\]/)
  }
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
  for (const [price, actual] of [[0, x], [125, y]] as const) {
    verifyReplay(await play(run(a, actor(price))), actual)
  }
  await play(replay(Lemonade, y))
})

test("schema and role configuration reject invalid worlds early", () => {
  assert.equal(canonical(Schema.decodeUnknownSync(ScenarioData)(easy().data)), canonical(easy().data))
  assert.throws(() => Scenario(Lemonade, { ...easy().data, config: { footfall: 1.2 } }))
  assert.throws(() => Scenario(Lemonade, { ...easy().data, budget: { ticks: 0, actionsPerTick: 2 } }))
  for (const aggregate of ["Clock", "Missing", "Stand"]) {
    assert.throws(() => Scenario(Lemonade, { ...easy().data, given: [
      { aggregate, id: "one", event: { _tag: "Opened", cash: "not an integer" } },
    ] }))
  }
  const Leaky = D.Api("Leaky", { model: definition.model, commands: [EndTurn.tag, "Sell"], views: [], streams: [], queries: [] })
  assert.throws(() => World({ ...definition, roles: { seller: Leaky } }), /Unprotected/)
})

test("the testing kit shares scenario facts with Domain Story and the clock", async () => {
  const { Story } = await import("@alchemy.run/domain/Story")
  const { story } = await import("@manzanita/terrarium/testing")
  const { Stand } = await import("../examples/lemonade/world.ts")
  const fixture = story(easy(3))
  const rules = Story.make(D.Model("Rules", { aggregates: [Stand] }), { layer: Layer.empty })
  await play(rules(...fixture.given, Story.state(Stand.ref("one"),
    { cash: 5000, price: 0, sales: 0, weather: "sun" })))
  assert.equal((await play(fixture.tick(2))).episode.ticks, 2)
  assert.equal((await play(fixture.golden(seller))).episode.ticks, 3)
  assert.throws(() => fixture.tick(4))
})

test("a repeated client effect keeps its ID. Runner-authored turn ends are distinct", async () => {
  const a = await play(run(easy(2), scripted("Retry twice", Seller, seat => Effect.gen(function* () {
    const op = seat.client.Price({ price: 150 })
    yield* op
    yield* op
    yield* Effect.flip(seat.client.Price({ price: 9 }, { commandId: "action/2/seller/1" }))
  }))))
  assert.equal(a.inputs.filter(i => i.source === "actor").length, 2)
  assert.equal(a.inputs.filter(i => i.source === "implicit").length, 2)
  assert.equal(a.events.filter(e => e.envelope.stream === "Stand/one" && e.envelope.commandId.startsWith("action/")).length, 2)
  assert.deepEqual(a.trace.slice(0, 4).map(t => t.outcome), ["accepted", "duplicate", "SeatError", "accepted"])
  await play(replay(Lemonade, a))
})

test("the README sample runs through the published paths and the embedded tutorial stays current", async () => {
  const { readFileSync } = await import("node:fs")
  const read = (path: string) => readFileSync(new URL("../" + path, import.meta.url), "utf8")
  const [, example, tutorial] = read("README.md").split("\x60\x60\x60ts\n").map(s => s.split("\x60\x60\x60")[0])
  assert.equal(tutorial, read("examples/lemonade/world.ts").replace("../../packages/index.ts", "@manzanita/terrarium"))
  const { execFileSync } = await import("node:child_process")
  const output = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", example], { encoding: "utf8" })
  assert.match(output, /cash: \d+/)
})
