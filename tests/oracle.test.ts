import { test } from "node:test"
import assert from "node:assert/strict"
import * as D from "@alchemy.run/domain"
import { Deferred, Effect, Schema as S } from "effect"
import {
  compose, EndTurn, Gate, metrics, Oracle, OraclePort, replay, run, Scenario, Score, scripted,
  verifyReplay, World, type Provider,
} from "../packages/index.ts"

const fields = { name: S.String }
class Asked extends D.Event("Asked", fields) {}
class Received extends D.Event("Received", { ...fields, cents: S.Int }) {}
class OutOfRange extends D.Rejection("OutOfRange") {}
class Ask extends D.Command("Ask", { input: fields, events: [Asked], middleware: [Gate] }) {}
class Answer extends D.Command("Answer", {
  input: { ...fields, cents: S.Int }, events: [Received], rejects: [OutOfRange],
}) {}
class Desk extends D.Aggregate("Requests", {
  id: S.String, state: S.Int, initial: 0, commands: [Ask, Answer], keyOf: () => "one",
  decide: {
    Ask: (_, c) => [new Asked({ name: c.name })],
    Answer: (_, c) => c.cents < 0 || c.cents > 100 ? new OutOfRange() :
      [new Received({ name: c.name, cents: c.cents })],
  },
  evolve: { Asked: s => s, Received: (s, e) => s + e.cents },
}) {}
const Pricing = Oracle("Pricing", {
  input: S.Struct(fields), output: S.Struct({ cents: S.Int }), version: "v1",
  lands: ({ input }, output) => new Answer({ name: input.name, cents: output.cents }),
})
class Correspond extends D.Policy("Correspond", { from: Desk, on: [Asked] }) {}
const parts = compose("Store", { aggregates: [Desk], views: [], policies: [Correspond] })
class Purchaser extends D.Api("Purchaser", {
  model: parts.model, commands: ["Ask", EndTurn.tag], views: [], queries: [], streams: [],
}) {}
const world = World({
  ...parts, config: S.Struct({ secret: S.String }), version: "1", unitMs: 1000,
  roles: { customer: Purchaser }, oracles: [Pricing],
  handlers: Correspond.toLayer(Effect.gen(function* () {
    const port = yield* OraclePort
    return Effect.fn(function* ({ envelope, event }) {
      for (let i = 0; i < 2; i++) yield* Pricing.request(port, envelope, { name: event.name })
    })
  })),
  phases: [],
  observe: Effect.gen(function* () { return { visible: {}, grader: yield* (yield* Desk).get("one") } }),
  graders: [Score<{ visible: {}, grader: number }>("cents", s => s.grader)],
})
const plan = Scenario(world, {
  name: "two", version: "1", seed: 1, brief: "Two requests", given: [], config: { secret: "no peeking" },
  oracles: { Pricing: { version: "v1", model: "local-test", prompt: "Name a price", settings: { units: "cents" } } },
  budget: { ticks: 3, actionsPerTick: 4 },
})
const actor = scripted("Buyer", Purchaser, s => Effect.gen(function* () {
  if (s.tick === 1) {
    yield* s.client.Ask({ name: "B" })
    yield* s.client.Ask({ name: "A" })
  }
  yield* s.endTurn
}))
const simulate = (provider: Provider, retries = 1) => run(plan, actor, {
  oracles: { providers: { Pricing: provider }, retries, timeoutMs: 100 },
})

test("duplicate submissions and reversed completion still land exactly once per ID in the next tick", async () => {
  async function make(last: string) {
    const gate = Deferred.makeUnsafe<void>()
    const order: string[] = []
    const provider = Pricing.provider(r => Effect.gen(function* () {
      assert.doesNotMatch(JSON.stringify(r), /no peeking/)
      const key = r.input.name
      if (key === last) yield* Deferred.await(gate)
      order.push(key)
      if (key !== last) yield* Deferred.succeed(gate, undefined)
      return { raw: { quote: key }, output: { cents: key === "B" ? 80 : 90 },
        usage: { source: "measured" as const, input: 10, output: 2 } }
    }))
    const b = await Effect.runPromise(simulate(provider))
    assert.equal(order.length, 2)
    assert.equal(order[1], last)
    const records = b.trace.filter(r => r.kind === "oracle")
    assert.equal(records.length, 2)
    assert.deepEqual(records[0].provider, { quote: "B" })
    const landed = b.inputs.filter(i => i.source === "oracle")
    assert.deepEqual(landed.map(i => i.tick), [2, 2])
    assert.deepEqual(landed.map(i => i.commandId), records.map(r => r.requestId))
    for (const input of landed) assert.equal(b.events.filter(e => e.envelope.commandId === input.commandId).length, 1)
    assert.deepEqual(b.scores.curve.map(s => s.values.cents), [0, 0, 170, 170])
    assert.equal(metrics(b).world.input, 20)
    assert.equal(metrics(b).actor.calls, 0)
    const copy = await Effect.runPromise(replay(world, JSON.parse(JSON.stringify(b))))
    assert.equal(metrics(copy).world.calls, 0)
    assert.equal(order.length, 2)
    return b
  }
  verifyReplay(await make("A"), await make("B"))
})

test("a missing or changed response fails closed and points at the right ID", async () => {
  const b = await Effect.runPromise(simulate(Pricing.stub(() => ({ cents: 81 }))))
  const i = b.trace.findIndex(t => t.kind === "oracle")
  for (const kind of ["missing", "input", "schema", "duplicate"]) {
    const changed = structuredClone(b)
    const record = changed.trace[i]
    if (kind === "missing") changed.trace.splice(i, 1)
    if (kind === "input") record.input = { name: "different" }
    if (kind === "schema") record.output = { cents: "invalid" }
    if (kind === "duplicate") changed.trace.splice(i, 0, record)
    await assert.rejects(Effect.runPromise(replay(world, changed)), (e: Error) =>
      e.message.includes(record.requestId!) && /missing|differs|invalid|duplicate/.test(e.message))
  }
})

test("timeouts and invalid output do not disappear at a barrier. Recovery preserves attempts", async () => {
  for (const [outcome, provider] of [
    ["invalid-output", Pricing.provider(() => Effect.succeed({ output: { cents: "wrong" } }))],
    ["timeout", Pricing.provider(() => Effect.never)],
    ["provider-error", Pricing.provider(() => Effect.fail("private"))],
  ] as const) {
    const e = await Effect.runPromise(Effect.flip(simulate(provider)))
    const rows = e.bundle!.trace.filter(r => r.kind === "oracle")
    assert.equal(rows.length, 4)
    assert.ok(rows.every(r => r.outcome === outcome))
    assert.equal(e.bundle!.events.some(e => e.envelope.stream.includes("TickMarker")), false)
    assert.ok(e.message.includes(rows[0].requestId!))
  }
  const tries = new Set<string>()
  const retry = Pricing.provider(r => Effect.sync(() => {
    const success = tries.has(r.id)
    tries.add(r.id)
    return { output: { cents: success ? 5 : "wrong" } }
  }))
  const b = await Effect.runPromise(simulate(retry))
  assert.equal(b.scores.final.cents, 10)
  assert.deepEqual(b.trace.filter(r => r.kind === "oracle").map(r => r.attempt), [1, 1, 2, 2])
  await Effect.runPromise(replay(world, b))
})

test("live can omit raw traffic, and a typed but uneconomic value is rejected in decide", async () => {
  const b = await Effect.runPromise(simulate(Pricing.provider(() => Effect.succeed({
    output: { cents: 5000 }, raw: { text: "discard" },
  }), "live")))
  assert.equal(b.scores.final.cents, 0)
  assert.equal(b.trace.filter(r => r.outcome === "OutOfRange").length, 2)
  assert.ok(b.trace.filter(r => r.kind === "oracle").every(r => r.mode === "live" && r.provider === undefined))
  assert.equal(b.inputs.filter(i => i.source === "oracle").length, 0)
  await Effect.runPromise(replay(world, b))
})

test("a recorded profile and a stub cannot collide in a sweep, or reach transport credentials", async () => {
  const { cellId } = await import("../packages/index.ts")
  const providers = { Pricing: Pricing.stub(() => ({ cents: 3 })) }
  assert.notEqual(cellId(plan, actor, 1, { providers }), cellId(plan, actor))
  const b = await Effect.runPromise(simulate(Pricing.provider(() => Effect.succeed({
    output: { cents: 23 }, raw: { headers: { authorization: "mock-private-header" }, text: "23" },
  }))))
  assert.doesNotMatch(JSON.stringify(b), /mock-private-header/)
  const replayOnly = await Effect.runPromise(run(plan, actor, { oracles: { mode: "replay", records: b.trace,
    providers: { Pricing: Pricing.provider(() => { throw new Error("forbidden network") }) } } }))
  verifyReplay(b, replayOnly)
  const missing = await Effect.runPromise(Effect.flip(run(plan, actor)))
  assert.match(missing.message, /no provider configured/)
  assert.equal(missing.stage, "oracle")
})

test("native requests and world outputs replay independently, with no provider fallback", async () => {
  const { Layer, Stream } = await import("effect")
  const { LanguageModel } = await import("effect/ai")
  const { nativeReplay, native } = await import("../packages/actors/index.ts")
  let actorCalls = 0, worldCalls = 0
  const model = Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
    generateText: () => Effect.sync(() => {
      actorCalls++
      return [
        { type: "tool-call" as const, name: "Purchaser_Ask_send", params: { input: { name: "A" } }, id: "a" },
        { type: "tool-call" as const, name: "Purchaser_EndTurn_send", params: { input: {} }, id: "turn" },
        { type: "finish" as const, reason: "tool-calls" as const, usage: { inputTokens: { total: 80 }, outputTokens: { total: 6 } } },
      ]
    }), streamText: () => Stream.empty,
  }))
  const price = Pricing.provider(r => Effect.sync(() => {
    worldCalls++
    return { output: { cents: 3 }, raw: { typed: r.input.name }, usage: { source: "measured" as const, input: 7, output: 1 } }
  }))
  const options = { oracles: { providers: { Pricing: price } } }
  const b = await Effect.runPromise(run(plan, native({ id: "agent", model }), options))
  assert.equal(metrics(b).actor.input, 240)
  assert.equal(metrics(b).world.input, 21)
  assert.equal(b.scores.final.cents, 6)
  const copy = await Effect.runPromise(run(plan, nativeReplay(b)))
  verifyReplay(b, copy)
  assert.equal(metrics(copy).world.calls, 0)
  assert.equal(metrics(copy).actor.calls, 0)
  await Effect.runPromise(replay(world, b))
  assert.deepEqual([actorCalls, worldCalls], [3, 3])
  const blind = await Effect.runPromise(run(plan, native({ id: "agent", model, record: false }), options))
  assert.ok(blind.trace.some(t => t.kind === "oracle" && t.provider))
  assert.equal(blind.trace.find(t => t.kind === "model")?.output, null)
  await Effect.runPromise(replay(world, blind))
  assert.deepEqual([actorCalls, worldCalls], [6, 6])
})
