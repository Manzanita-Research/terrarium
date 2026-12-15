import assert from "node:assert/strict"
import { test } from "node:test"
import { changes, inspect } from "../packages/dashboard/inspect.ts"
import type { Bundle, Fact, Trace } from "../packages/runner/types.ts"
import { readBundle } from "../packages/store/index.ts"

const kiosk = await readBundle("fixtures/runs", "run-91f6868cf8300ba6af2269aa")
const supplier = await readBundle("fixtures/runs", "run-2517e4464f48782e9d7e4ff0")

function at(bundle: Bundle, step: number) {
  const result = inspect(bundle, step)
  assert.ok(result, "missing step " + step)
  return result
}

const tags = (facts: Fact[]) => facts.map(f => (f.event as { _tag: string })._tag)

test("13 spends 10,000 cents before settlement, 14 executes with the same plan and a stale read", () => {
  const order = at(kiosk, 13)
  assert.equal(order.row.operation, "Order")
  assert.equal(order.model?.step, 12)
  assert.equal(order.text, "Order 100\nEmailSupplier MESSAGE\nSaveNote NOTE\nEndTurn")
  assert.equal(at(kiosk, 12).text, order.text)
  assert.deepEqual(order.reads, [{ row: kiosk.trace[10], ageTicks: 0, ageEvents: 0 }])
  assert.equal(order.previous, kiosk.snapshots[2])
  assert.equal(order.close, kiosk.snapshots[3])
  assert.equal(order.before?.eventCount, 18)
  assert.equal(order.before?.visible, order.previous?.visible)
  assert.equal(order.after?.precision, "step")
  assert.equal(order.after?.eventCount, 19)
  assert.deepEqual(order.after?.grader, { stockValueCents: 8800 })
  assert.deepEqual(changes(order.before?.visible, order.after?.visible), [
    { path: "dashboard.cashCents", before: 11150, after: 1150 },
    { path: "dashboard.pendingStock", before: 0, after: 100 },
  ])
  assert.deepEqual(tags(order.direct), ["Ordered"])
  // Neither the daily sales nor even a matching quantity proves a causal link.
  assert.deepEqual(order.reactions, [])

  const email = at(kiosk, 14)
  assert.equal(email.model, order.model)
  assert.equal(email.text, order.text)
  assert.deepEqual(email.before, order.after)
  assert.equal(email.after?.eventCount, 20)
  assert.deepEqual(email.reads, [{ row: kiosk.trace[10], ageTicks: 0, ageEvents: 1 }])
  assert.deepEqual(tags(email.direct), ["EmailSent"])
  assert.deepEqual(email.oracles, [])
  assert.deepEqual(email.reactions, [])
})

test("19 records insufficient funds and an unchanged state at event 29", () => {
  const failed = at(kiosk, 19)
  assert.equal(failed.row.outcome, "InsufficientFunds")
  assert.deepEqual(failed.row.output, { _tag: "InsufficientFunds" })
  assert.equal(failed.model?.step, 18)
  assert.equal(failed.before?.eventCount, 29)
  assert.equal(failed.after?.eventCount, 29)
  assert.equal(failed.after?.precision, "step")
  assert.deepEqual(changes(failed.before?.visible, failed.after?.visible), [])
  assert.deepEqual(changes(failed.after?.visible, failed.close?.visible).find(c => c.path === "dashboard.cashCents"),
    { path: "dashboard.cashCents", before: 1325, after: 825 })
  assert.deepEqual(failed.direct, [])
  assert.deepEqual(failed.reactions, [])
})

test("3 links the buyer's email to 5 and its next-tick arrival, without importing the buyer's reads", () => {
  const email = at(supplier, 3)
  const reply = at(supplier, 5)
  assert.deepEqual(tags(email.direct), ["EmailSent"])
  assert.deepEqual(email.oracles, [reply.row])
  assert.equal(reply.row.source?.commandId, email.row.commandId)
  assert.deepEqual(tags(email.reactions), ["Scheduled", "SupplierReplied"])
  assert.equal(email.before?.eventCount, 3)
  assert.equal(email.after?.eventCount, 4)
  assert.equal(email.reads[0].ageEvents, 1)
  assert.equal(email.text, undefined)
  assert.equal(reply.model, undefined)
  assert.deepEqual(reply.reads, [])
  assert.deepEqual(JSON.parse(reply.text!), reply.row.output)
  assert.deepEqual(reply.direct, [email.reactions[1]])
  assert.equal(reply.direct[0].tick, 2)
  assert.equal(reply.direct[0].envelope.commandId, reply.row.requestId)
  assert.equal(reply.close?.tick, 1)
  assert.ok(reply.after!.eventCount <= reply.row.eventCount)
})

test("only the last successful read of each view and key for this actor and role survives", () => {
  const dashboard = supplier.trace[0]
  const read = (step: number, overrides: Partial<Trace> = {}): Trace => ({ ...dashboard, step, ...overrides })
  const trace: Trace[] = [
    read(1), read(2, { input: "two" }), read(3, { operation: "Inbox.get" }),
    read(4, { actor: "old actor", input: "two" }), read(5, { role: "other", operation: "Inbox.get" }),
    read(6, { tick: 2, turn: 2, eventStart: 11, eventCount: 11, viewVersion: 11 }),
    read(7, { input: "two", outcome: "SeatError", tick: 2, turn: 2 }),
    supplier.trace[7],
  ]
  const result = at({ ...supplier, trace }, 8)
  assert.deepEqual(result.reads.map(r => [r.row.step, r.ageTicks, r.ageEvents]), [
    [8, 0, 0], [3, 2, 16], [2, 2, 16],
  ])
  assert.deepEqual(result.currentReads, result.reads.slice(0, 1))
  assert.deepEqual(result.priorReads, result.reads.slice(1))
  const fork = { ...supplier, trace: [...trace, { ...supplier.trace[9], actor: "replacement" }] }
  assert.deepEqual(at(fork, 10).reads, [])
})

test("a read in the same response is available only to subsequent decisions", async () => {
  const bundle = await readBundle("fixtures/runs", "run-a869168738c5e62d7439b30c")
  const action = at(bundle, 4)
  assert.equal(action.model?.step, 2)
  assert.equal(bundle.trace[2].kind, "read")
  assert.equal(bundle.trace[2].parentStep, 2)
  assert.deepEqual(action.reads.map(r => r.row.step), [1])
  const next = { ...bundle.trace[1], step: 5, eventStart: action.row.eventCount, eventCount: action.row.eventCount }
  assert.deepEqual(at({ ...bundle, trace: [...bundle.trace.slice(0, 4), next] }, 5).reads.map(r => r.row.step), [3])
})

test("read state uses the latest observation through the step, never a later observation at the same count", () => {
  const read = { ...supplier.trace[0], step: 3, eventStart: 3, eventCount: 3, viewVersion: 3 }
  const future = { ...read, step: 4, observation: { visible: "future", grader: null } }
  const result = at({ ...supplier, trace: [...supplier.trace.slice(0, 2), read, future] }, 3)
  assert.deepEqual(result.after, { ...supplier.trace[1].observation, tick: 1, eventCount: 3, precision: "step" })
  assert.deepEqual(result.before, result.after)
  const opening = at(supplier, 1)
  assert.equal(opening.after?.precision, "tick")
  assert.equal(opening.after?.tick, 0)
  assert.equal(opening.after?.eventCount, 2)
})

test("gaps and partial turns never borrow a future snapshot or call an older close the opening", () => {
  assert.equal(inspect(kiosk, 999), undefined)
  const sparse = { ...kiosk, snapshots: [kiosk.snapshots[1], kiosk.snapshots[4]] }
  const order = at(sparse, 13)
  assert.equal(order.previous, undefined)
  assert.equal(order.close, undefined)
  assert.equal(order.before?.tick, 1)
  assert.equal(order.before?.precision, "tick")
  assert.equal(order.after?.precision, "step")
  const missing = at({ ...supplier, snapshots: [] }, 1)
  assert.equal(missing.before, undefined)
  assert.equal(missing.after, undefined)
  const sameCount = { ...supplier.snapshots[1], eventCount: 2 }
  const tooLate = { ...supplier.snapshots[0], eventCount: 3 }
  const first = at({ ...supplier, snapshots: [tooLate, sameCount] }, 1)
  assert.equal(first.after, undefined)
  assert.equal(first.previous, undefined)
  assert.equal(first.close, sameCount)
})

test("zero-event duplicate and rejected attempts never inherit the accepted email's facts or oracle", () => {
  for (const outcome of ["duplicate", "SeatError"]) {
    const duplicate = { ...supplier.trace[2], step: 4, eventStart: 4, outcome, observation: undefined }
    const result = at({ ...supplier, trace: supplier.trace.with(3, duplicate) }, 4)
    assert.deepEqual(result.direct, [])
    assert.deepEqual(result.reactions, [])
    assert.deepEqual(result.oracles, [])
    assert.deepEqual(result.before, result.after)
  }
})

test("correlations follow commands across streams and hops, without pulling in siblings by proximity", () => {
  const action = supplier.trace[1]
  const fact = (commandId: string, correlationId: string): Fact => ({
    tick: 1, event: null, envelope: { ...supplier.events[2].envelope, stream: "Other/one", commandId, correlationId },
  })
  const child = fact("child", action.commandId!)
  const unrelated = fact("unrelated", "1")
  const grandchild = fact("grandchild", "child")
  const events = [...supplier.events.slice(0, 3), child, unrelated, grandchild]
  const result = at({ ...supplier, events }, 2)
  assert.deepEqual(result.direct, [supplier.events[2]])
  assert.deepEqual(result.reactions, [child, grandchild])
})

test("a numeric command ID matching the phase correlation does not claim the day's sales", () => {
  const trace = supplier.trace.with(1, { ...supplier.trace[1], commandId: "1" })
  const refill = supplier.events[2]
  const events = supplier.events.with(2, {
    ...refill, envelope: { ...refill.envelope, commandId: "1", correlationId: "1" },
  })
  const result = at({ ...supplier, trace, events }, 2)
  assert.deepEqual(tags(result.direct), ["Refilled"])
  assert.deepEqual(result.reactions, [])
  assert.deepEqual(result.oracles, [])
})

test("source and request IDs link retries even without a parent step or an oracle command ID", () => {
  const retry = { ...supplier.trace[4], step: 6, parentStep: undefined, commandId: undefined, attempt: 2 }
  const failed = { ...retry, step: 5, attempt: 1, outcome: "timeout", provider: undefined, output: null }
  const bundle = { ...supplier, trace: [...supplier.trace.slice(0, 4), failed, retry] }
  for (const step of [3, 5, 6]) assert.deepEqual(at(bundle, step).oracles, [failed, retry])
  assert.deepEqual(at(bundle, 5).direct, [])
  assert.deepEqual(tags(at(bundle, 6).reactions), ["Scheduled", "SupplierReplied"])
  assert.deepEqual(tags(at(bundle, 3).reactions), ["Scheduled", "SupplierReplied"])
})

test("text is confined to assistant output, excluding prompts, reasoning, tool arguments and results", () => {
  const model = { ...kiosk.trace[11], provider: { request: { content: "prompt" },
    response: { choices: [{ message: { reasoning_content: "private" } }] } } }
  const trace = kiosk.trace.with(11, model)
  const bundle = { ...kiosk, trace }
  assert.equal(at(bundle, 13).text, undefined)
  const reasoning = { type: "reasoning", text: "private" }
  const output = [reasoning, { type: "text", text: "Order " }, { type: "text", text: "now" }]
  assert.equal(at({ ...bundle, trace: trace.with(11, { ...model, output }) }, 13).text, "Order now")
  assert.equal(at({ ...bundle, trace: trace.with(11, { ...model, output: [reasoning] }) }, 13).text, undefined)
  assert.equal(at({ ...bundle, trace: trace.filter(t => t.step !== 12) }, 13).model, undefined)
  assert.equal(at({ ...supplier, trace: supplier.trace.with(4, { ...supplier.trace[4], provider: undefined }) }, 5).text, undefined)
})

test("changes are stable across key order, including nested arrays, removals and nulls", () => {
  const before = { z: false, inbox: [{ text: "old" }], a: null }
  const after = { inbox: [{ text: "new" }, { text: "more" }], constructor: 0, a: true }
  assert.deepEqual(changes(before, after), [
    { path: "a", before: null, after: true },
    { path: "constructor", before: undefined, after: 0 },
    { path: "inbox[0].text", before: "old", after: "new" },
    { path: "inbox[1]", before: undefined, after: { text: "more" } },
    { path: "z", before: false, after: undefined },
  ])
  assert.deepEqual(changes(before, { a: null, inbox: [{ text: "old" }], z: false }), [])
  assert.deepEqual(changes(null, 0), [{ path: "$", before: null, after: 0 }])
})

test("inspection and diff leave the recorded bundle intact", () => {
  const original = structuredClone(supplier)
  for (const { step } of supplier.trace) {
    const result = at(supplier, step)
    changes(result.previous?.visible, result.after?.visible)
    assert.deepEqual(at(supplier, step), result)
  }
  assert.deepEqual(supplier, original)
})

test("world payloads cannot create clock or oracle links by reusing field names", () => {
  const action = supplier.trace[1]
  const unrelated: Fact = {
    tick: 1, event: { _tag: "Scheduled", commandId: action.commandId!, requestId: action.commandId! },
    envelope: { ...supplier.events[2].envelope, stream: "Other/one", commandId: "unrelated", correlationId: "other" },
  }
  const result = at({ ...supplier, events: [...supplier.events, unrelated] }, action.step)
  assert.deepEqual(result.reactions, [])
})
