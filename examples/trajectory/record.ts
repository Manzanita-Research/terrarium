/** Produce small, real tail and lineage recordings for the offline reader. */
import assert from "node:assert/strict"
import * as D from "@alchemy.run/domain"
import { Effect, Option, Result, Schema as S } from "effect"
import { RpcMiddleware } from "effect/rpc"
import {
  Gate, Scenario, Score, World, compose, fork, replay, run, scripted, simultaneous,
} from "@manzanita/terrarium"
import { saveBundle } from "@manzanita/terrarium/store"
import { adapter } from "../../packages/runner/adapter.ts"
import { Stand, definition, summer } from "../lemonade/world.ts"
import { Kiosk, Operator, greedy, kiosk } from "../kiosk/world.ts"
import { Cobalt, bazaar } from "../bazaar/world.ts"
import { cobalt, saffron, vendor } from "../bazaar/actors.ts"

const root = process.argv[2] ?? "runs/trajectory-cases"
const play = Effect.runPromise

// Hold the request *inside* the gateway. The second day's read consumes
// an action but cannot return before the wall-time deadline.
class Hold extends RpcMiddleware.Service<Hold>()("Example/Hold") {}
class Receipt extends D.View("Receipt", {
  from:[Stand], key:Stand, state:S.Int, initial:0, middleware:[Gate,Hold],
  evolve:{Opened:(_,e)=>e.cash, Sold:(cash,e)=>cash+e.profit},
}) {}
const parts = compose("DelayedReceipt",{aggregates:[Stand],views:[Receipt]})
class Client extends D.Api("Client",{
  model:parts.model, commands:["Price","EndTurn"], views:["Receipt"], streams:[], queries:[],
}) {}
const observe = Effect.gen(function*(){
  const cash = Option.getOrThrow(yield* (yield* Receipt).get(Stand.ref("one")))
  return {visible:{cash},grader:{}}
})
const world = World({...definition,...parts,roles:{seller:Client},
  handlers:Receipt.toLayer(Effect.succeed(()=>Effect.void)), observe,
  graders:[Score<Effect.Success<typeof observe>>("cash",s=>s.visible.cash)],
})
const delayed = Scenario(world,{...summer(7).data,name:"delayed-receipt",
  budget:{ticks:3,actionsPerTick:3,wallMs:1500},brief:"Price lemonade and read the current balance."})
const reader = scripted("reader",Client,s=>Effect.gen(function*(){
  if (s.tick === 1) yield* s.client.Price({price:125})
  else yield* s.client.Receipt.get("one")
  yield* s.endTurn
}))
const timeout = await play(run(delayed,reader,{id:"delayed"}).pipe(Effect.provideService(Hold,()=>Effect.never)))
assert.equal(timeout.episode.reason,"wall-time")
assert.equal(timeout.episode.ticks,1)
assert.equal(timeout.trace.at(-1)?.outcome,"interrupted")
await play(replay(world,timeout).pipe(Effect.provideService(Hold,()=>Effect.never)))

// On the third day the second seat leaves mid-round. The first seat has
// submitted, the second has only read the board and the third never started.
const leaving = scripted("leaving",Cobalt,s=>Effect.gen(function*(){
  if (s.tick < 3) return yield* cobalt.play(s)
  yield* s.client.Board.get("one")
  adapter(s).abandon("client-exit")
}))
const abandoned = await play(run(bazaar(),simultaneous("exit","saffron",{saffron,cobalt:leaving,vendor}),
  {id:"departed"}))
assert.equal(abandoned.episode.status,"abandoned")
assert.equal(abandoned.episode.ticks,2)

const crash = scripted("faulty",Operator,s=>Effect.gen(function*(){
  if (s.tick === 1) return yield* greedy.play(s)
  yield* s.client.Dashboard.get("one")
  return yield* Effect.fail(new Error("Test actor stopped"))
}))
const attempt = await play(run(kiosk(7,5),crash,{id:"failed"}).pipe(Effect.result))
assert.ok(Result.isFailure(attempt) && attempt.failure.bundle)
const failed = attempt.failure.bundle
assert.equal(failed.episode.status,"failed")
assert.equal(failed.episode.ticks,1)

// The first handoff changes future random draws and restores a checkpoint.
// The next handoff keeps the new seed and rebuilds from the journal.
const base = await play(run(kiosk(7,5),greedy,{id:"base",checkpointEvery:1}))
const child = await play(fork(base,{at:{tick:1},actor:greedy,id:"child",reseed:41}))
const next = await play(fork(child,{at:{tick:3},actor:greedy,id:"grandchild",checkpoint:false}))
for (const b of [base,child,next]) await play(replay(Kiosk,b))
for (const bundle of [base,child,next,timeout,abandoned,failed]) {
  await saveBundle(root,bundle)
  const {id,status,ticks} = bundle.episode
  console.log(id,status,ticks)
}
