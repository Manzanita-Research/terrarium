import assert from "node:assert/strict"
import * as D from "@alchemy.run/domain"
import * as Memory from "@alchemy.run/domain/InMemory"
import { streamOf } from "@alchemy.run/domain/Aggregate"
import { Effect, Layer, Option, Schema } from "effect"
import { Activity, DurableDeferred } from "effect/workflow"

const input = { id: Schema.String }
class Started extends D.Event("Started", {}) {}
class Posted extends D.Event("Posted", {}) {}
class Start extends D.Command("Start", { input, events: [Started] }) {}
class Post extends D.Command("Post", { input, events: [Posted] }) {}
class Batch extends D.Aggregate("Batch", {
  id: Schema.String, state: Schema.String, initial: "new",
  commands: [Start, Post], keyOf: c => c.id,
  decide: { Start: () => [new Started()], Post: () => [new Posted()] },
  evolve: { Started: () => "started", Posted: () => "posted" },
}) {}

class TickSettled extends D.Event("TickSettled", {}) {}
class Settle extends D.Command("Settle", { input, events: [TickSettled] }) {}
class Marker extends D.Aggregate("Marker", {
  id: Schema.String, state: Schema.Boolean, initial: false,
  commands: [Settle], keyOf: c => c.id,
  decide: { Settle: done => done ? [] : [new TickSettled()] },
  evolve: { TickSettled: () => true },
}) {}
class Done extends D.View("Done", {
  from: [Marker], key: Marker, state: Schema.Boolean, initial: false,
  evolve: { TickSettled: () => true },
}) {}
class First extends D.Policy("First", { from: Batch, on: [Started] }) {}
class Second extends D.Policy("Second", { from: Batch, on: [Posted] }) {}
class Finish extends D.Saga("Finish", { key: Schema.String }) {}
const resume = DurableDeferred.make("resume", { success: Schema.Boolean })
const handlers = Layer.mergeAll(
  First.toLayer(Effect.gen(function* () {
    const batch = yield* Batch
    return Effect.fn(function* ({ source }) { yield* batch.send(new Post({ id: source.id })) })
  })),
  Second.toLayer(Effect.gen(function* () {
    const finish = yield* Finish
    return Effect.fn(function* ({ source }) { yield* finish.start(source.id, {}) })
  })),
  Finish.toLayer(Effect.gen(function* () {
    const markers = yield* Marker
    return Effect.fn(function* ({ key }) {
      if (key === "paused") yield* DurableDeferred.await(resume)
      yield* Activity.make({ name: "last", execute: Effect.asVoid(markers.send(new Settle({ id: key }))) })
    })
  })),
)
class Bank extends D.Model("Bank", {
  aggregates: [Batch, Marker], views: [Done], policies: [First, Second], sagas: [Finish],
}) {}

function probe(id: string, host?: ReturnType<typeof Memory.make>) {
  return Effect.gen(function* () {
    const batch = yield* Batch
    const done = yield* Done
    const run = (yield* Finish).get(id)
    const receipt = yield* batch.send(new Start({ id }), { commandId: "root" })
    if (host) {
      const c = host.control
      assert.equal(yield* c.idle, false)
      yield* c.drain
      if (id === "paused") {
        const paused = { idle: yield* c.idle, saga: (yield* run.status)._tag, marker: Option.isSome(yield* done.get(Marker.ref(id))) }
        assert.deepEqual(paused, { idle: true, saga: "Running", marker: false })
        console.log("before signal", paused)
        yield* run.signal(resume, true)
        yield* c.drain
      }
      assert.equal(yield* c.idle, true)
      assert.deepEqual([c.failures, c.deaths], [[], []])
      assert.deepEqual(c.commits.map(c => c.aggregate), ["Batch", "Batch", "Marker"])
    }
    // A separate one-event stream per tick makes the terminal position known up front.
    const ref = Marker.ref(id)
    const atLeast = { stream: streamOf(ref), version: 1 }
    assert.notEqual(receipt.stream, atLeast.stream)
    const marker = Option.getOrThrow(yield* done.get(ref, { atLeast, timeout: "2 seconds" }))
    yield* run.result
    const status = (yield* run.status)._tag
    assert.equal(marker, true)
    assert.equal(status, "Completed")
    assert.equal(yield* batch.get(id), "posted")
    console.log(id, { marker, status, atLeast, idle: host ? yield* host.control.idle : "unexposed" })
  }).pipe(Effect.provide(Bank.layer(handlers).pipe(Layer.provide(host?.layer ?? D.InMemory))),
    Effect.timeout("5 seconds"), Effect.runPromise)
}
await probe("default")
await probe("manual", Memory.make({ manual: true }))
await probe("paused", Memory.make({ manual: true }))
