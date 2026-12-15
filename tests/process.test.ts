import assert from "node:assert/strict"
import { test } from "node:test"
import { Deferred, Effect, Exit, Fiber, Option } from "effect"
import { Lemonade, Seller, Sell, Stand, summer } from "../examples/lemonade/world.ts"
import { Responder } from "../examples/pager/world.ts"
import { Clock, Scenario, replay, run } from "../packages/index.ts"
import { processActor } from "../packages/process/index.ts"

const seller = { name: "Market seller", version: "1", api: Seller }
const plan = (brief: string, ticks = 1) => Scenario(Lemonade, {
  ...summer().data, brief, budget: { ticks, actionsPerTick: 4 },
})

test("the process prices lemonade through the seat and journal replay skips the character", async () => {
  let calls = 0
  const actor = processActor({
    ...seller,
    play: ({ seat, text, prior }) => Effect.gen(function* () {
      calls++
      assert.equal(text, `Price lemonade.\nDay ${seat.tick}`)
      assert.deepEqual(prior, seat.tick === 1 ? [] : ["price 100"])
      const menu = yield* seat.client.Menu.get("one")
      assert.equal(menu?.price, seat.tick === 1 ? 0 : 100)
      const price = prior.length ? 125 : 100
      yield* seat.client.Price({ price })
      yield* seat.endTurn
      return "price " + price
    }),
  })
  const bundle = await Effect.runPromise(run(plan("Price lemonade.", 2), actor))
  assert.equal(calls, 2)
  assert.deepEqual(bundle.episode.turns.map(t => t.actions), [3, 3])
  assert.deepEqual(bundle.trace.map(t => t.operation),
    Array(2).fill(["AI.Process.prompt", "Menu.get", "Price", "EndTurn"]).flat())
  const rows = bundle.trace.filter(t => t.kind === "harness")
  assert.deepEqual(rows.map(t => [t.tick, t.input, t.output, t.outcome]), [
    [1, "Price lemonade.\nDay 1", "price 100", "accepted"],
    [2, "Price lemonade.\nDay 2", "price 125", "accepted"],
  ])
  for (const row of rows) {
    assert.equal(row.actor, seller.name)
    assert.equal(row.role, "seller")
    assert.equal(row.usage, undefined)
    assert.equal(row.provider, undefined)
  }
  const fresh = await Effect.runPromise(replay(Lemonade, JSON.parse(JSON.stringify(bundle))))
  assert.deepEqual(fresh.events, bundle.events)
  assert.equal(fresh.trace.some(t => t.kind === "harness"), false)
  assert.equal(calls, 2)
})

test("assistant history spans process pages and starts empty on the next episode", async () => {
  const actor = processActor({
    ...seller,
    play: ({ seat, prior }) => Effect.sync(() => {
      assert.deepEqual(prior, Array.from({ length: seat.tick - 1 }, (_, i) => "reply " + (i + 1)))
      return "reply " + seat.tick
    }),
  })
  await Effect.runPromise(run(plan("Wait", 27), actor))
  await Effect.runPromise(run(plan("Wait", 2), actor))
})

test("overlapping episodes share the actor but never a seat or transcript", { timeout: 5000 }, () =>
  Effect.runPromise(Effect.gen(function* () {
    const both = yield* Deferred.make<void>()
    let started = 0
    const actor = processActor({
      ...seller,
      play: ({ seat, prior }) => Effect.gen(function* () {
        if (seat.tick === 1) {
          if (++started === 2) yield* Deferred.succeed(both, undefined)
          yield* Deferred.await(both)
        }
        assert.deepEqual(prior, seat.tick === 1 ? [] : [seat.brief])
        yield* seat.client.Price({ price: Number(seat.brief) })
        return seat.brief
      }),
    })
    const runs = yield* Effect.all([run(plan("80", 2), actor), run(plan("125", 2), actor)], { concurrency: 2 })
    assert.deepEqual(runs.map(b => b.inputs.filter(i => i.command === "Price").map(i => i.input)),
      [[{ price: 80 }, { price: 80 }], [{ price: 125 }, { price: 125 }]])
  })))

test("the script has no world services and denied commands consume the normal budget", async () => {
  const actor = processActor({
    ...seller,
    play: ({ seat }) => Effect.gen(function* () {
      assert.ok(Option.isNone(yield* Effect.serviceOption(Clock)))
      assert.ok(Option.isNone(yield* Effect.serviceOption(Stand)))
      assert.equal("Sell" in seat.client, false)
      assert.ok(Exit.isFailure(yield* Effect.exit(seat.send(new Sell({ buyers: 999, weather: "sun" })))))
      assert.equal(seat.remaining, 3)
      return "refused"
    }),
  })
  const bundle = await Effect.runPromise(run(plan("Wait"), actor))
  assert.deepEqual(bundle.trace.filter(t => t.kind === "action").map(t => [t.operation, t.outcome]),
    [["Sell", "SeatError"]])
  assert.equal(bundle.inputs.some(i => i.source === "actor"), false)
})

test("a mismatched role fails before the first prompt", async () => {
  const actor = processActor({ ...seller, api: Responder, play: () => assert.fail("unexpected prompt") })
  const failure = await Effect.runPromise(Effect.flip(run(plan("Wait"), actor)))
  assert.match(failure.message, /wrong role/)
  assert.equal(failure.bundle?.episode.turns.length, 0)
})

test("script failures reach the runner without writing the error into the trace", async () => {
  const error = new Error("private diagnosis")
  const actor = processActor({ ...seller, play: () => Effect.fail(error) })
  const failure = await Effect.runPromise(Effect.flip(run(plan("Wait"), actor)))
  assert.equal(failure.stage, "actor")
  assert.equal(failure.cause, error)
  const row = failure.bundle?.trace.at(-1)
  assert.equal(row?.outcome, "failed")
  assert.equal(row?.output, null)
  assert.doesNotMatch(JSON.stringify(failure.bundle), /private diagnosis/)
})

test("interrupting a prompt waits for script cleanup and allows a fresh episode", { timeout: 5000 }, () =>
  Effect.runPromise(Effect.gen(function* () {
    const entered = yield* Deferred.make<void>()
    let closed = false
    const actor = processActor({
      ...seller,
      play: ({ seat, prior }) => Effect.gen(function* () {
        if (seat.tick === 1) assert.deepEqual(prior, [])
        if (seat.tick === 2) {
          yield* Deferred.succeed(entered, undefined)
          yield* Effect.never.pipe(Effect.ensuring(Effect.sync(() => { closed = true })))
        }
        return "ready"
      }),
    })
    const fiber = yield* Effect.forkChild(run(plan("Wait", 2), actor))
    yield* Deferred.await(entered)
    yield* Fiber.interrupt(fiber)
    assert.ok(closed)
    yield* run(plan("Wait"), actor)
  })))
