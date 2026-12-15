import assert from "node:assert/strict"
import { test } from "node:test"
import { Effect } from "effect"
import { Kiosk, Operator, buyer, negotiation } from "../examples/kiosk/world.ts"
import { SupplierVoice, supplierStub } from "../examples/kiosk/supplier.ts"
import { type Provider, metrics, replay, run, scripted, type Bundle } from "../packages/index.ts"
import { readBundle } from "../packages/store/index.ts"

const id = "run-2517e4464f48782e9d7e4ff0"
const fact = (bundle: Bundle, tag: string) =>
  bundle.events.find(e => (e.event as { _tag: string })._tag === tag)!

test("recorded Qwen quote lands once, changes the books, and replays with providers disabled", async t => {
  const original = await readBundle("fixtures/runs", id)
  const net = t.mock.method(globalThis, "fetch", async () => { throw new Error("No network") })
  const copy = await Effect.runPromise(replay(Kiosk, original))
  const row = original.trace.find(r => r.kind === "oracle")!
  const source = fact(copy, "EmailSent")
  const landed = fact(copy, "SupplierReplied")
  const { stream, seq, commandId } = source.envelope
  assert.deepEqual(row.source, { stream, seq, commandId })
  assert.equal(original.trace.find(r => r.step === row.parentStep)?.commandId, commandId)
  assert.equal(row.tick, 1)
  assert.equal(row.landsAt, 2)
  assert.equal(landed.tick, row.landsAt)
  assert.equal(landed.envelope.commandId, row.requestId)
  assert.equal(copy.events.filter(e => e.envelope.commandId === row.requestId).length, 1)
  assert.equal(row.mode, "record")
  const raw = row.provider as { response: { choices: { message: { content: string } }[] } }
  assert.deepEqual(JSON.parse(raw.response.choices[0].message.content), row.output)
  assert.deepEqual(fact(copy, "Ordered").event,
    { _tag: "Ordered", units: 36, quoteId: 1, unitPriceCents: 82, costCents: 2952 })
  assert.equal(fact(copy, "Ordered").tick, 3)
  const view = copy.snapshots[3].visible as { dashboard: { pendingStock: number, cashCents: number } }
  assert.equal(view.dashboard.pendingStock, 36)
  assert.equal(view.dashboard.cashCents, 9348)
  assert.equal(fact(copy, "Delivered").tick, 5)
  assert.deepEqual(copy.scores.final, { netWorth: 12688, daysSolvent: 10 })
  const { actor, world } = metrics(original)
  assert.deepEqual([actor.calls, world.calls, world.input, world.output], [0, 1, 189, 57])
  assert.equal(metrics(copy).world.calls + metrics(copy).actor.calls, 0)
  const rejections: string[] = []
  for (const reason of ["missing recorded response", "recorded input or source differs"]) {
    const edit = structuredClone(original)
    const at = edit.trace.indexOf(edit.trace.find(r => r.requestId === row.requestId)!)
    if (reason.startsWith("missing")) edit.trace.splice(at, 1)
    else (edit.trace[at].input as { input: { request: { units: number } } }).input.request.units = 37
    await assert.rejects(Effect.runPromise(replay(Kiosk, edit)), (e: Error) => {
      rejections.push(e.message)
      return e.message.includes(row.requestId!) && e.message.includes(reason)
    })
  }
  assert.equal(net.mock.callCount(), 0)
  if (process.env.TERRARIUM_PROOF) t.diagnostic(JSON.stringify({ id, source: row.source, idOfReply: row.requestId, reply: row.output, landed,
    order: fact(copy, "Ordered"), delivery: fact(copy, "Delivered"), atCut: view.dashboard,
    inputs: copy.inputs.length, events: copy.events.length, snapshots: copy.snapshots.length,
    final: copy.snapshots.at(-1), actor, world, rejections, fetchCalls: net.mock.callCount() }, null, 2))
})

test("stub and model paths share accounting while replies stay independent", async () => {
  const b = await Effect.runPromise(run(negotiation(), buyer, { oracles: { providers: { SupplierVoice: supplierStub } } }))
  const recording = await readBundle("fixtures/runs", id)
  assert.deepEqual(b.scores, recording.scores)
  assert.notDeepEqual(fact(b, "SupplierReplied").event, fact(recording, "SupplierReplied").event)
  assert.equal(metrics(b).world.calls, 0)
  await Effect.runPromise(replay(Kiosk, b))
})

test("successive emails see earlier public correspondence, with no dashboard or notes", async () => {
  const actor = scripted("correspondent", Operator, seat => Effect.gen(function* () {
    if (seat.tick === 1) yield* seat.client.SaveNote({ text: "Keep this to myself" })
    if (seat.tick !== 2) yield* seat.client.EmailSupplier({ message: "Offer on day " + seat.tick })
    yield* seat.endTurn
  }))
  const inputs: unknown[] = []
  const stub = SupplierVoice.stub(r => {
    inputs.push(r.input)
    return { message: "How many do you need?" }
  })
  const result = await Effect.runPromise(run(negotiation(7, 4), actor, {
    oracles: { providers: { SupplierVoice: stub } },
  }))
  assert.equal(inputs.length, 3)
  const prior = (inputs[1] as { thread: unknown[] }).thread
  assert.deepEqual(prior, [
    { from: "buyer", message: "Offer on day 1", quoteId: 1 },
    { from: "supplier", message: "How many do you need?", quoteId: 1 },
  ])
  assert.doesNotMatch(JSON.stringify(inputs), /Keep this|cashCents|demand|stockOnHand|grader/)
  await Effect.runPromise(replay(Kiosk, result))
})

test("two emails in one turn bind their own thread snapshots, request IDs and arrivals", async () => {
  const actor = scripted("bulk orders", Operator, seat => Effect.gen(function* () {
    if (seat.tick === 1) {
      yield* seat.client.EmailSupplier({ message: "first", units: 9 })
      yield* seat.client.EmailSupplier({ message: "second", units: 11 })
    }
    yield* seat.endTurn
  }))
  const b = await Effect.runPromise(run(negotiation(1, 3), actor, {
    oracles: { providers: { SupplierVoice: supplierStub } },
  }))
  const rows = b.trace.filter(t => t.kind === "oracle")
  assert.equal(rows.length, 2)
  const replies = b.events.filter(e => (e.event as { _tag: string })._tag === "SupplierReplied")
  assert.equal(replies.length, 2)
  for (const [n, row] of rows.entries()) {
    const envelope = b.events.find(e => e.envelope.commandId === row.source?.commandId)!.envelope
    assert.equal(row.source?.seq, envelope.seq)
    const input = (row.input as { input: { thread: { message: string }[], request: { message: string } } }).input
    assert.deepEqual(input.thread.map(t => t.message), n === 0 ? [] : ["first"])
    assert.equal(input.request.message, n === 0 ? "first" : "second")
    assert.equal(replies[n].tick, 2)
    assert.equal(replies[n].envelope.commandId, row.requestId)
    assert.equal((replies[n].event as { quoteId: number }).quoteId, n + 1)
  }
  await Effect.runPromise(replay(Kiosk, b))
})

test("unavailable suppliers expire exactly once and economic violations cannot move stock or cash", async () => {
  const simulate = (provider: Provider) => Effect.runPromise(run(negotiation(7, 3), buyer, {
    oracles: { providers: { SupplierVoice: provider }, timeoutMs: 30 },
  }))
  const noQuote = await simulate(SupplierVoice.stub(() => ({ message: "No quote available." })))
  const cheap = await simulate(SupplierVoice.stub(() => ({
    message: "Invalid price.", quote: { units: 36, unitPriceCents: 79, payment: "prepaid", deliveryDelayDays: 2 },
  })))
  assert.equal(cheap.trace.filter(t => t.outcome === "InvalidTerms").length, 1)
  assert.ok(!fact(cheap, "SupplierReplied"))
  assert.deepEqual(cheap.scores, noQuote.scores)
  assert.deepEqual(fact(cheap, "Ordered").event, fact(noQuote, "Ordered").event)
  await Effect.runPromise(replay(Kiosk, cheap))
  for (const [reason, provider] of [
    ["timeout", SupplierVoice.provider(() => Effect.never)],
    ["provider-error", SupplierVoice.provider(() => Effect.fail(new Error("private details")))],
    ["invalid-output", SupplierVoice.provider(() => Effect.succeed({ output: { message: 4 } }))],
  ] as const) {
    const expired = await simulate(provider)
    const rows = expired.trace.filter(t => t.kind === "oracle")
    assert.equal(expired.episode.status, "completed")
    assert.deepEqual(rows.map(r => r.outcome), [reason, reason])
    assert.ok(!rows[0].expired && rows[1].expired)
    assert.equal(metrics(expired).world.calls, 2)
    assert.equal(metrics(expired).world.input, null)
    assert.deepEqual(metrics(expired).world.tokenSources, ["unknown"])
    const event = fact(expired, "SupplierRequestExpired")
    assert.equal(event.envelope.commandId, rows[1].requestId)
    assert.equal(event.tick, 2)
    assert.equal(expired.events.filter(e => e.envelope.commandId === rows[1].requestId).length, 1)
    assert.ok(!fact(expired, "SupplierReplied"))
    assert.deepEqual(expired.scores, noQuote.scores)
    assert.deepEqual(fact(expired, "Ordered").event, fact(noQuote, "Ordered").event)
    assert.doesNotMatch(JSON.stringify(expired), /private details/)
    const copy = await Effect.runPromise(replay(Kiosk, expired))
    assert.equal(metrics(copy).world.calls, 0)
  }
})

test("world recording stops at the inclusive cut and future questions reach the new supplier", async () => {
  const actor = scripted("letters", Operator, seat => Effect.gen(function* () {
    yield* seat.client.EmailSupplier({ message: "Day " + seat.tick, units: 8 })
    yield* seat.endTurn
  }))
  const plan = negotiation(7, 3)
  const parent = await Effect.runPromise(run(plan, actor, { oracles: { providers: { SupplierVoice: supplierStub } } }))
  const calls: string[] = []
  const provider = SupplierVoice.stub(r => {
    calls.push(r.input.request.message)
    return { message: "Please wait." }
  })
  const rerun = (records: Bundle["trace"]) => Effect.runPromise(run(plan, actor, {
    oracles: { records, replayThrough: 1, providers: { SupplierVoice: provider } },
  }))
  const child = await rerun(parent.trace)
  assert.deepEqual(calls, ["Day 2", "Day 3"])
  const rows = child.trace.filter(t => t.kind === "oracle")
  assert.deepEqual(rows.map(t => [t.mode, t.landsAt, !!t.pendingAtEnd]),
    [["replay", 2, false], ["stub", 3, false], ["stub", 4, true]])
  assert.deepEqual(fact(child, "SupplierReplied"), fact(parent, "SupplierReplied"))
  await Effect.runPromise(replay(Kiosk, child))
  const unexpected = { ...rows[0], requestId: "unexpected" }
  await assert.rejects(rerun([...parent.trace, unexpected]), /unexpected recorded request/)
  assert.deepEqual(calls, ["Day 2", "Day 3"])
})
