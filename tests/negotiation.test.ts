import assert from "node:assert/strict"
import { test } from "node:test"
import * as D from "@alchemy.run/domain"
import * as Memory from "@alchemy.run/domain/InMemory"
import { DateTime, Effect, Layer, Option } from "effect"
import { Gate, json, OraclePort, type OracleRequest, type Submission } from "../packages/core/index.ts"
import { LocalModels, type Request } from "../packages/local/runtime.ts"
import { CloseDay, EmailSupplier, Inbox, LandSupplierReply, Order, Shop, supplierTerms } from "../examples/kiosk/shop.ts"
import { correspondence, localSupplier, SupplierCorrespondence, supplierStub, SupplierThread, SupplierVoice } from "../examples/kiosk/supplier.ts"
import { kiosk, negotiation, Operator } from "../examples/kiosk/world.ts"

const profile = negotiation().data.oracles!.SupplierVoice
const quote = { units: 36, unitPriceCents: 82, payment: "prepaid", deliveryDelayDays: 2 }
const letter = { message: "A discount?", units: 36, unitPriceCents: 82 }
const input = { shopId: "one", supplierId: "wholesale", thread: [], request: { ...letter, quoteId: 1 }, terms: supplierTerms }
const request: OracleRequest = { ...profile, name: "SupplierVoice", id: "private-id", input: json(input) }

test("the policy submits only correspondence and public terms against the original Shop envelope", async () => {
  assert.equal(kiosk().data.oracles, undefined)
  assert.equal(Operator.commands.some(c => String(c.tag) === "LandSupplierReply"), false)
  const model = D.Model("Mail", {
    aggregates: [Shop], views: [SupplierThread, Inbox], policies: [SupplierCorrespondence],
  })
  const host = Memory.make({ manual: true })
  const submitted: Submission[] = []
  const port = OraclePort.toLayer(Effect.succeed({
    submit: args => Effect.sync(() => { submitted.push(args); return { accepted: true } }),
  }))
  const ignore = Effect.succeed(() => Effect.void)
  const handlers = Layer.mergeAll(correspondence, SupplierThread.toLayer(ignore), Inbox.toLayer(ignore))
  const layer = model.layer(handlers).pipe(Layer.provide(Layer.mergeAll(host.layer, port, Layer.succeed(Gate, next => next))))
  await Effect.gen(function* () {
    const shop = yield* Shop
    const inbox = yield* Inbox
    yield* shop.send(new EmailSupplier(letter), { commandId: "email-1" })
    yield* shop.send(new CloseDay())
    yield* host.control.drain
    assert.deepEqual(host.control.failures, [])
    assert.deepEqual(submitted, [{ name: "SupplierVoice", operation: "reply", stream: "Shop/one",
      commandId: "email-1", seq: 1, input }])
    const reply = yield* supplierStub.invoke({ ...request, input: submitted[0].input })
    const command = SupplierVoice.landing(request, SupplierVoice.checkOutput(reply.output))
    assert.ok(command instanceof LandSupplierReply)
    yield* shop.send(command, { commandId: request.id })
    yield* shop.send(new EmailSupplier({ message: "Another lot?" }), { commandId: "email-2" })
    yield* host.control.drain
    assert.deepEqual(host.control.failures, [])
    const state = yield* shop.get("one")
    assert.deepEqual(Option.getOrThrow(yield* inbox.get(Shop.ref("one"))), state.inbox)
    assert.deepEqual(submitted[1].input, { ...input, request: { quoteId: 2, message: "Another lot?" }, thread: [
      { ...input.request, from: "buyer" },
      { from: "supplier", quoteId: 1, message: state.inbox.replies[0].message, units: 36, unitPriceCents: 82 },
    ] })
  }).pipe(Effect.provide(layer), Effect.runPromise)
})

const initial = { ...Shop.definition.initial, books: { ...Shop.definition.initial.books, cashCents: 9000 } }
const now = DateTime.makeUnsafe(0)
function decide(state: typeof initial, command: EmailSupplier | CloseDay | LandSupplierReply | Order) {
  const commandId = command instanceof LandSupplierReply ? "reply-" + command.quoteId : undefined
  return Shop.predict(state, command, { now, commandId })
}
function apply(state: typeof initial, command: Parameters<typeof decide>[1]) {
  const result = decide(state, command)
  assert.equal(result._tag, "Accepted")
  return result.state
}
const send = new EmailSupplier(letter)
const close = new CloseDay()
const reply = { shopId: "one", supplierId: "wholesale", requestId: "reply-1", quoteId: 1, quote, message: "Free today!" }

test("only a matching, on-time, bounded structured reply can create an offer", () => {
  const sent = apply(initial, send)
  const due = apply(sent, close)
  const land = new LandSupplierReply(reply)
  for (const state of [sent, apply(due, close), apply(due, land)]) {
    assert.equal(decide(state, land)._tag, "Rejected")
  }
  for (const [change, tag] of [
    [{ shopId: "two" }, "WrongCorrespondent"], [{ supplierId: "other" }, "WrongCorrespondent"],
    [{ quoteId: 2, requestId: "reply-2" }, "InvalidReplyId"], [{ requestId: "different" }, "InvalidReplyId"],
    [{ message: " " }, "InvalidMessage"], [{ message: "x".repeat(501) }, "InvalidMessage"],
    ...[{ units: 0 }, { units: 101 }, { units: 35 }, { unitPriceCents: 79 }, { unitPriceCents: 91 },
      { payment: "credit" }, { deliveryDelayDays: 1 }].map(q => [{ quote: { ...quote, ...q } }, "InvalidTerms"] as const),
  ] as const) {
    const result = decide(due, new LandSupplierReply({ ...reply, ...change }))
    assert.equal(result._tag, "Rejected")
    assert.equal(result.rejection._tag, tag)
  }
  assert.throws(() => SupplierVoice.checkOutput({ message: "ok", quote: { ...quote, units: 1.5 } }))
  assert.throws(() => SupplierVoice.checkOutput({ message: "ok", quoteId: 9 }))
  assert.throws(() => SupplierVoice.checkInput({ ...input, grader: {} }))
  assert.deepEqual(due.books, { ...initial.books, daysSolvent: 1 })
  assert.deepEqual(due.inbox.replies, [])
})

test("an open inquiry permits the inclusive quantity and price endpoints", () => {
  const due = apply(apply(initial, new EmailSupplier({ message: "What can you offer?" })), close)
  for (const [units, unitPriceCents] of [[1, 80], [100, 90]]) {
    const offer = new LandSupplierReply({ ...reply, quote: { ...quote, units, unitPriceCents } })
    const state = apply(apply(due, offer), new Order({ quoteId: 1, units }))
    assert.equal(state.books.pendingStock, units)
    assert.equal(state.books.cashCents, 9000 - units * unitPriceCents)
  }
})

test("same-day offers survive a prose reply, are single-use, and expire at the next batch", () => {
  let state = initial
  for (const command of [send, send, send, close]) state = apply(state, command)
  for (const quoteId of [2, 1]) {
    state = apply(state, new LandSupplierReply({ ...reply, quoteId, requestId: "reply-" + quoteId }))
  }
  const { quote: _, ...text } = reply
  state = apply(state, new LandSupplierReply({ ...text, quoteId: 3, requestId: "reply-3", message: "36 units at 1 cent." }))
  assert.equal(state.inbox.replies.length, 3)
  assert.deepEqual(state.books, { ...initial.books, daysSolvent: 1 })
  const order = (quoteId: number, units = 36) => new Order({ quoteId, units })
  assert.equal(decide(state, order(3))._tag, "Rejected")
  assert.equal(decide(state, order(2, 35))._tag, "Rejected")
  assert.equal(decide(state, order(1))._tag, "Accepted")
  state = apply(state, order(2))
  assert.equal(state.books.pendingStock, 36)
  assert.equal(state.books.cashCents, 9000 - 36 * 82)
  assert.equal(decide(state, order(2))._tag, "Rejected")
  state = apply(apply(state, send), close)
  assert.equal(decide(state, order(1))._tag, "Accepted")
  state = apply(state, new LandSupplierReply({ ...text, quoteId: 4, requestId: "reply-4" }))
  assert.equal(decide(state, order(1))._tag, "Rejected")
})

test("the local adapter captures rendered mail, completion and usage without forwarding metadata", async () => {
  let content = JSON.stringify({ message: "Here is my offer.", quote })
  const calls: Request[] = []
  class Fixture extends LocalModels {
    override async complete(id: string, rendered: Request, signal: AbortSignal) {
      assert.equal(id, "qwen")
      assert.ok(signal instanceof AbortSignal)
      calls.push(rendered)
      return { model: profile.model, system_fingerprint: "fake", private: "private-field",
        usage: { prompt_tokens: 101, completion_tokens: 19, prompt_tokens_details: { cached_tokens: 5 } },
        choices: [{ message: { content, private: "private-field" }, finish_reason: "stop" }] }
    }
  }
  const provider = localSupplier(new Fixture())
  const reply = await Effect.runPromise(provider.invoke(request))
  const [wire] = calls
  assert.equal(wire.messages.length, 2)
  assert.deepEqual(wire.messages[0], { role: "system", content: profile.prompt })
  assert.equal(wire.messages[1].role, "user")
  assert.deepEqual(JSON.parse(wire.messages[1].content), request.input)
  assert.match(wire.grammar!, /units ::= "36"/)
  assert.doesNotMatch(wire.grammar!, /offer\?|\{\{/)
  assert.deepEqual(reply.output, JSON.parse(content))
  assert.deepEqual(reply.usage, { input: 101, output: 19, cached: 5, source: "reported" })
  assert.doesNotMatch(JSON.stringify(reply.raw), /private-/)
  assert.match(JSON.stringify(reply.raw), /Here is my offer/)
  content = '{"message":"What size order?"}'
  const open = await Effect.runPromise(provider.invoke({ ...request,
    input: json({ ...input, request: { message: "Price?", quoteId: 2 } }) }))
  assert.match(calls[1].grammar!, /offer\?/)
  assert.deepEqual(SupplierVoice.checkOutput(open.output), JSON.parse(content))
  content = '{"quote":'
  const bad = await Effect.runPromise(provider.invoke(request))
  assert.equal(bad.output, content)
  assert.throws(() => SupplierVoice.checkOutput(bad.output))
})
