import { test } from "node:test"
import assert from "node:assert/strict"
import * as D from "@alchemy.run/domain"
import { Effect, Schema as S } from "effect"
import { DurableDeferred } from "effect/workflow"
import { compose, EndTurn, Phase, run, RunFailure, Scenario, Score, World, replay } from "../packages/index.ts"
import { idle } from "@manzanita/terrarium/testing"
import { definition, summer, Seller, seller } from "../examples/lemonade/world.ts"

class Added extends D.Event("Added", { n: S.Int }) {}
class BadAmount extends D.Rejection("BadAmount") {}
class Add extends D.Command("Add", { input: { n: S.Int }, events: [Added], rejects: [BadAmount] }) {}
class Sum extends D.Aggregate("Sum", {
  id: S.String, initial: 0, state: S.Int, commands: [Add], keyOf: () => "one",
  decide: { Add: (_, c) => c.n < 0 ? new BadAmount() : [new Added({ n: c.n })] },
  evolve: { Added: (s, e) => s + e.n },
}) {}
class Follow extends D.Policy("Follow", { from: Sum, on: [Added] }) {}
const parts = compose("Chain", { aggregates: [Sum], views: [], policies: [Follow] })
class Observer extends D.Api("Observer", {
  model: parts.model, commands: ["EndTurn"], views: [], queries: [], streams: [],
}) {}
const chain = World({
  ...parts, version: "1", config: S.Struct({}), roles: { observer: Observer }, unitMs: 1,
  handlers: Follow.toLayer(Effect.gen(function* () {
    const sum = yield* Sum
    return Effect.fn(function* ({ event }) {
      if (event.n < 5) yield* sum.send(new Add({ n: event.n + 1 }), { commandId: "follow/" + event.n }).pipe(Effect.orDie)
    })
  })),
  phases: [Phase("Begin", ({ tick, write, after }) => Effect.gen(function* () {
    if (tick !== 1) return
    const start = write("one", new Add({ n: 1 }))
    yield* start
    yield* start
    yield* after(1, "one", new Add({ n: -1 }))
  }))],
  observe: Effect.gen(function* () { return { visible: {}, grader: yield* (yield* Sum).get("one") } }),
  graders: [Score<{ visible: {}, grader: number }>("total", s => s.grader)],
})

test("the marker follows a long policy chain, and retries and derived writes replay once", async () => {
  const plan = Scenario(chain, { ...summer().data, config: {}, given: [], budget: { ticks: 2, actionsPerTick: 3 } })
  const a = await Effect.runPromise(run(plan, idle))
  const tags = a.events.filter(e => e.tick === 1).map(e => (e.event as { _tag: string })._tag)
  assert.equal(tags.at(-1), "TickSettled")
  assert.equal(tags.filter(t => t === "Added").length, 5)
  assert.deepEqual(a.scores.final, { total: 15 })
  assert.equal(a.inputs.filter(i => i.command === "Add").length, 1)
  assert.equal(a.trace.filter(t => t.outcome === "BadAmount" && t.tick === 2).length, 1)
  await Effect.runPromise(replay(chain, a))
})

test("a saga suspended on a signal cannot pass as settled just because the queue is empty", async () => {
  const signal = DurableDeferred.make("blocked", { success: S.Boolean })
  const world = World({ ...definition, phases: [Phase("Hold", () => Effect.asVoid(DurableDeferred.await(signal)))] })
  const err = await Effect.runPromise(Effect.flip(run(Scenario(world, summer().data), idle, { settleTimeoutMs: 800 })))
  assert.ok(err instanceof RunFailure)
  assert.equal(err.stage, "settle")
  assert.equal(err.bundle?.episode.status, "failed")
  assert.match(err.message, /did not settle \(Running\)/)
  assert.equal(err.bundle?.snapshots.length, 1)
})

test("protected commands are rejected at scheduling, private views at composition", async () => {
  const world = World({ ...definition, phases: [Phase("Bad", ctx => ctx.after(2, "one", new EndTurn()))] })
  const err = await Effect.runPromise(Effect.flip(run(Scenario(world, summer().data), seller)))
  assert.match(err.message, /protected system command EndTurn/)
  assert.equal(err.tick, 1)
  const view = Seller.model.views.find(v => v.viewName === "Menu")!
  assert.throws(() => World({ ...definition, graderViews: [view] }), /Private grader/)
})

test("a hanging actor is bounded by the episode wall clock", async () => {
  const p = summer()
  const a = await Effect.runPromise(run(Scenario(p.world, { ...p.data, budget: { ...p.data.budget, wallMs: 50 } }),
    { name: "Hung", play: () => Effect.never }))
  assert.equal(a.episode.status, "limited")
  assert.equal(a.episode.reason, "wall-time")
  assert.equal(a.episode.ticks, 0)
})
