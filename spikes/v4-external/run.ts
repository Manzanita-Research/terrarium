import assert from "node:assert/strict"
import * as D from "@alchemy.run/domain"
import * as Memory from "@alchemy.run/domain/InMemory"
import { Internals } from "@alchemy.run/domain/Model"
import { Effect, Exit, Layer, Metric, Schema, Tracer } from "effect"
import { Account, Balance, Post, Posted } from "../bank.ts"

class Rates extends D.ExternalSystem("Rates", {
  quote: { args: { cents: Schema.Int }, success: { fee: Schema.Int } },
}) {}
const rates = Rates.toLayer(Effect.succeed({ quote: ({ cents }) => Effect.succeed({ fee: cents + 2 }) }))
class Check extends D.Policy("Check", { from: Account, on: [Posted] }) {}
const check = Check.toLayer(Effect.gen(function* () {
  const port = yield* Rates
  return Effect.fn(function* ({ event }) {
    const reply = yield* port.quote({ cents: event.cents })
    assert.deepEqual(reply, { fee: 7 })
    // Deliberately do not send a command with the answer.
  })
}))
class Bank extends D.Model("Bank", { aggregates: [Account], policies: [Check], views: [Balance] }) {}
const host = Memory.make({ manual: true })
const spans: Tracer.NativeSpan[] = []
const tracer = Tracer.make({ span(options) {
  const span = new Tracer.NativeSpan(options)
  spans.push(span)
  return span
} })

await Effect.gen(function* () {
  yield* (yield* Account).send(new Post({ id: "a", cents: 5 }), { commandId: "root" })
  yield* host.control.drain
  assert.deepEqual(host.control.failures, [])
  const { aggregates, views, streams } = yield* Internals
  const read = aggregates.get("Account")?.events
  const view = views.get("Balance")
  assert.ok(read && view)
  const facts = (yield* read("a")).map(row => row.event)
  const snapshot = yield* view.read("a")
  assert.deepEqual(facts, [{ _tag: "Posted", cents: 5 }])
  assert.deepEqual(snapshot.state, { cents: 5 })
  assert.equal(host.control.commits.length, 1)
  console.log("stores", { facts, balance: snapshot.state, streams: streams.size })
  const external = spans.filter(s => s.name === "Domain.external Rates.quote")
  assert.equal(external.length, 1)
  const [span] = external
  assert.ok(span.status._tag === "Ended" && Exit.isSuccess(span.status.exit))
  assert.deepEqual(span.status.exit.value, { fee: 7 })
  const metrics = (yield* Metric.snapshot).filter(m => m.id === "domain.external.calls")
  console.log("span", span.name, span.kind, Object.fromEntries(span.attributes), "in-memory exit", span.status.exit.value)
  console.log("metrics", JSON.stringify(metrics))
  assert.equal(metrics.length, 1)
  assert.ok(metrics[0].type === "Counter" && metrics[0].state.count === 1)
}).pipe(Effect.provide(Bank.layer(check).pipe(Layer.provide(Layer.merge(host.layer, rates)))),
  Effect.withTracer(tracer), Effect.runPromise)
