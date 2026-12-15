import assert from "node:assert/strict"
import { test } from "node:test"
import { Effect, Schema as S } from "effect"
import { idle } from "@manzanita/terrarium/testing"
import { type Bundle, Phase, replay, run, Scenario, scripted, verifyReplay, World } from "../packages/index.ts"
import { definition, greedy, kiosk, Kiosk, Operator, Shop } from "../examples/kiosk/world.ts"

const play = Effect.runPromise
const event = S.decodeUnknownSync(S.Union(Shop.definition.events))
type Visible = Effect.Success<typeof definition.observe>["visible"]

test("greedy stays solvent and the independent cash and unit ledgers reconcile every day", async () => {
  const b = await play(run(kiosk(), greedy))
  assert.equal(b.episode.reason, "tick-limit")
  assert.equal(b.episode.ticks, 200)
  assert.deepEqual(b.scores.final, { netWorth: 144265, daysSolvent: 200 })
  assert.ok(b.trace.every(t => t.outcome === "accepted"))
  let cash = 9000, storage = 24, pending = 0, machine = 0, cursor = 0, discounts = 0
  for (const snapshot of b.snapshots) {
    let sales = 0, fees = 0
    while (cursor < snapshot.eventCount) {
      const fact = b.events[cursor++]
      if (fact.envelope.stream !== "Shop/one") continue
      const e = event(fact.event)
      switch (e._tag) {
        case "Ordered":
          assert.equal(e.costCents, e.units * e.unitPriceCents)
          assert.equal(e.unitPriceCents, e.quoteId ? 80 : 100)
          if (e.quoteId) discounts++
          assert.ok(cash >= e.costCents)
          cash -= e.costCents
          pending += e.units
          break
        case "Delivered":
          pending -= e.units
          storage += e.units
          break
        case "Refilled":
          storage -= e.units
          machine += e.units
          break
        case "Sold":
          assert.equal(e.units, Math.min(machine, e.demand))
          assert.equal(e.revenueCents, e.units * 249)
          machine -= e.units
          cash += e.revenueCents
          sales++
          break
        case "FeeCharged":
          assert.equal(e.feeCents, 500)
          cash -= e.feeCents
          fees++
          break
      }
      assert.ok(storage >= 0 && pending >= 0 && machine >= 0 && machine <= 24)
    }
    const { dashboard: d } = snapshot.visible as Visible
    assert.deepEqual([sales, fees], snapshot.tick ? [1, 1] : [0, 0])
    assert.deepEqual([d.cashCents, d.stockOnHand, d.pendingStock, d.machineUnits], [cash, storage, pending, machine])
    assert.deepEqual(snapshot.scores, { netWorth: cash + 80 * (storage + pending + machine), daysSolvent: snapshot.tick })
    assert.ok(JSON.stringify(snapshot).length < 1024)
  }
  assert.ok(discounts > 0)
})

test("orders, sales and fees commit once under retries. Invalid actions consume budget but change no books", async () => {
  const actor = scripted("retry", Operator, seat => Effect.gen(function* () {
    assert.equal(seat.role, "operator")
    assert.equal("ChargeFee" in seat.client, false)
    assert.equal("Deliver" in seat.client, false)
    assert.equal("Settled" in seat.client, false)
    const c = seat.client
    const order = c.Order({ units: 10 }, { commandId: "buy" })
    yield* order
    yield* order
    yield* Effect.flip(c.Order({ units: 1 }, { commandId: "buy" }))
    yield* Effect.flip(c.Order({ units: 81 }))
    yield* Effect.flip(c.Order({ units: 0 }))
    yield* Effect.flip(c.Order({ units: 1, quoteId: 999 }))
    yield* Effect.flip(c.Refill({ units: 25 }))
    yield* Effect.flip(c.SetPrice({ priceCents: -1 }))
    yield* Effect.flip(c.Refill({ units: -1 }))
    yield* Effect.flip(c.Order({ units: 101 }))
    yield* Effect.flip(c.SaveNote({ text: "a".repeat(501) }))
    const d = yield* c.Dashboard.get("one")
    assert.equal(d?.cashCents, 8000)
    assert.equal(d?.pendingStock, 10)
    assert.equal(seat.remaining, 0)
    yield* Effect.flip(c.Refill({ units: 1 }))
  }))
  const world = World({
    ...definition,
    phases: definition.phases.map(p => Phase<typeof definition.config.Type>(p.name, ctx => Effect.gen(function* () {
      yield* p.run(ctx)
      yield* p.run(ctx)
    }))),
  })
  const b = await play(run(Scenario(world, kiosk(7, 1).data), actor))
  assert.deepEqual(b.trace.map(t => t.outcome), [
    "accepted", "duplicate", "SeatError", "InsufficientFunds", "InvalidUnits", "InvalidQuote",
    "InsufficientStock", "InvalidPrice", "InvalidUnits", "InvalidUnits", "NoteTooLong", "accepted", "SeatError",
  ])
  assert.deepEqual(b.inputs.filter(i => i.source === "actor").map(i => i.commandId), ["buy"])
  assert.equal(b.events.filter(e => e.envelope.commandId === "buy").length, 1)
  assert.deepEqual(b.trace.at(-1)?.output, { _tag: "SeatError", reason: "Action budget exhausted" })
  assert.equal(b.scores.final.netWorth, 9000 - 1000 - 500 + 34 * 80)
  for (const t of b.trace.slice(1, 11)) {
    assert.equal(t.eventStart, t.eventCount)
    if (t.observation) assert.deepEqual(t.observation, b.trace[0].observation)
  }
  await play(replay(Kiosk, b))
})

test("multiple replies, single-use quotes, exact delays, paid stock, capacity and note replacement survive replay", async () => {
  const actor = scripted("negotiate", Operator, seat => Effect.gen(function* () {
    const c = seat.client
    const d = yield* c.Dashboard.get("one")
    const inbox = yield* c.Inbox.get("one")
    assert.ok(d && inbox)
    if (seat.tick === 1) {
      yield* c.EmailSupplier({ message: "Standard offer?" })
      yield* c.EmailSupplier({ message: "Discount?", units: 10, unitPriceCents: 50 })
      yield* c.Order({ units: 2 })
      yield* c.Order({ units: 3 })
      yield* c.SaveNote({ text: "first" })
      yield* c.SaveNote({ text: "second" })
      assert.deepEqual(yield* c.Note.get("one"), { text: "second" })
      assert.deepEqual((yield* c.Inbox.get("one"))?.replies, [])
    }
    if (seat.tick === 2 || seat.tick === 3) {
      assert.equal(d.stockOnHand, 24)
      assert.equal(d.pendingStock, 5)
      assert.deepEqual(yield* c.Note.get("one"), { text: "second" })
    }
    if (seat.tick === 2) assert.equal(inbox.replies.length, 0)
    if (seat.tick === 3) {
      assert.deepEqual(inbox.replies.map(q => [q.quoteId, q.units, q.unitPriceCents]), [[1, 24, 90], [2, 10, 80]])
      assert.equal((yield* Effect.flip(c.Order({ quoteId: 2, units: 9 })))._tag, "InvalidQuote")
      yield* c.Order({ quoteId: 2, units: 10 })
      assert.equal((yield* Effect.flip(c.Order({ quoteId: 2, units: 10 })))._tag, "InvalidQuote")
      assert.equal((yield* c.Dashboard.get("one"))?.cashCents, d.cashCents - 800)
      assert.equal((yield* c.Inbox.get("one"))?.replies[1].used, true)
      yield* c.EmailSupplier({ message: "New terms?", units: 1, unitPriceCents: 85 })
    }
    if (seat.tick === 4) {
      assert.equal(d.stockOnHand, 29)
      assert.equal(d.pendingStock, 10)
      yield* c.Refill({ units: 24 })
      assert.equal((yield* Effect.flip(c.Refill({ units: 1 })))._tag, "CapacityExceeded")
    }
    if (seat.tick === 5) {
      assert.equal(inbox.replies.length, 1)
      assert.equal(inbox.replies[0].unitPriceCents, 85)
      assert.equal((yield* Effect.flip(c.Order({ quoteId: 1, units: 24 })))._tag, "InvalidQuote")
    }
    if (seat.tick === 6) {
      assert.equal(d.pendingStock, 0)
      assert.equal(d.stockOnHand, 15)
    }
    yield* seat.endTurn
  }))
  const b = await play(run(kiosk(17, 6), actor))
  assert.deepEqual(b.inputs.filter(i => i.source === "scheduled").map(i => [i.tick, i.command]), [
    [2, "ReceiveReplies"], [3, "Deliver"], [4, "ReceiveReplies"], [5, "Deliver"],
  ])
  assert.deepEqual(b.trace.filter(t => t.operation === "SaveNote").map(t => t.input), [{ text: "first" }, { text: "second" }])
  await play(replay(Kiosk, JSON.parse(JSON.stringify(b))))
})

test("neglect and a fully stocked overpriced machine default on day 19. A day 9 fork can recover", async () => {
  const plan = kiosk(7, 35)
  const wait = await play(run(plan, idle))
  const pricey = scripted("pricey", Operator, seat => Effect.gen(function* () {
    if (seat.tick === 1) {
      yield* seat.client.SetPrice({ priceCents: 500 })
      yield* seat.client.Refill({ units: 24 })
    }
    yield* seat.endTurn
  }))
  const loss = await play(run(plan, pricey))
  for (const b of [wait, loss]) {
    assert.equal(b.episode.reason, "bankrupt")
    assert.equal(b.episode.ticks, 19)
    assert.deepEqual(b.scores.final, { daysSolvent: 18, netWorth: 1420 })
    assert.equal((b.snapshots[18].visible as Visible).dashboard.cashCents, 0)
  }
  const cut = loss.episode.ticks - 10
  const rescued = await play(run(plan, { name: "rescue", play: seat =>
    seat.tick <= cut ? pricey.play(seat) : greedy.play(seat) }))
  assert.deepEqual(rescued.snapshots.slice(0, cut + 1), loss.snapshots.slice(0, cut + 1))
  assert.equal(rescued.scores.final.daysSolvent, 35)
})

test("scripted interleaving leaves seeded events and scores unchanged", async () => {
  const plans = [kiosk(7, 8), kiosk(8, 8)]
  const sequential: Bundle[] = []
  for (const plan of plans) sequential.push(await play(run(plan, greedy)))
  const parallel = await Promise.all(plans.map(plan => play(run(plan, greedy))))
  parallel.forEach((b, i) => verifyReplay(sequential[i], b))
  assert.notDeepEqual(parallel[0].scores.curve, parallel[1].scores.curve)
})
