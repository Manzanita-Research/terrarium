import assert from "node:assert/strict"
import * as D from "@alchemy.run/domain"
import { Internals } from "@alchemy.run/domain/Model"
import { Deferred, Effect, Layer, References, Schema } from "effect"
import { Account, Balance, Posted } from "../bank.ts"

const n = 100, commands = 200
class Model extends D.Model("Bank", { aggregates: [Account], views: [Balance] }) {}
class Api extends D.Api("Teller", { model: Model, commands: ["Post"], views: ["Balance"] }) {}
const bank = Model.layer(Layer.empty).pipe(Layer.provide(D.InMemory))
const start = Deferred.makeUnsafe<void>(), finish = Deferred.makeUnsafe<void>()
const mib = (n: number) => +(n / 2 ** 20).toFixed(1)
let ready = 0, complete = 0, peakHeap = 0, peakRss = 0
function sample() {
  const { rss, heapUsed } = process.memoryUsage()
  peakHeap = Math.max(peakHeap, heapUsed)
  peakRss = Math.max(peakRss, rss)
  return { rssMiB: mib(rss), heapMiB: mib(heapUsed) }
}
const episode = (cents: number) => Effect.gen(function* () {
  const api = yield* Api.clientInProcess
  const account = yield* Account
  assert.equal(yield* account.get("same"), 0)
  if (++ready === n) {
    console.log("all open", sample())
    yield* Deferred.succeed(start, undefined)
  }
  yield* Deferred.await(start)
  for (let i = 1; i <= commands; i++) {
    const result = yield* api.Post({ id: "same", cents }, { commandId: "same-" + i })
    assert.equal(result.version, i)
    assert.equal(result.reply.balance, cents * i)
    if (i === commands) {
      const view = yield* api.Balance.get("same", { atLeast: result })
      assert.deepEqual(view, { cents: cents * commands })
    }
    if (i % 20 === 0) sample()
  }
  if (++complete === n) {
    console.log("all full", sample())
    yield* Deferred.succeed(finish, undefined)
  }
  yield* Deferred.await(finish)
  const events = (yield* Internals).aggregates.get("Account")?.events
  assert.ok(events)
  const log = yield* events("same")
  assert.equal(log.length, commands)
  for (const { event } of log) assert.equal(Schema.decodeUnknownSync(Posted)(event).cents, cents)
  const value = yield* account.get("same")
  assert.equal(value, commands * cents)
  return value
}).pipe(Effect.scoped, Effect.provide(bank, { local: true }))

global.gc?.()
const baseline = sample()
console.log("baseline", baseline)
const t = performance.now()
const results = await Effect.forEach(Array.from({ length: n }, (_, i) => i + 1), episode, { concurrency: "unbounded" })
  .pipe(Effect.provideService(References.MinimumLogLevel, "Warn"), Effect.timeout("2 minutes"), Effect.runPromise)
const ms = performance.now() - t
assert.equal(new Set(results).size, n)
sample()
console.log({ hosts: ready, complete, commands: commands * n, distinctFinalBalances: new Set(results).size,
  mismatches: 0, ms: +ms.toFixed(1), sampledPeakHeapMiB: mib(peakHeap), sampledPeakRssMiB: mib(peakRss),
  processMaxRssMiB: mib(process.resourceUsage().maxRSS * 1024) })
global.gc?.()
console.log("after close and GC", sample())
