import type { DurableObjectStorage } from "@cloudflare/workers-types"
import { Clock, Effect } from "effect"
import { canonical, type Plan } from "../core/index.ts"
import { runSegment } from "../runner/run.ts"
import type { Actor, Bundle } from "../runner/types.ts"
import { durablePlatform } from "./platform.ts"
import { stage } from "./storage.ts"

type Store=Pick<DurableObjectStorage,"kv"|"transactionSync">
export class Conflict extends Error {}
const current="controller"
const cursor="lastRequest"
const stateKey="bundle"
export function stored(storage:Store) {
  return stage(storage).open(current).get<Bundle>(stateKey)
}

/** One in-order, retryable request. All simulated effects must settle
 * before publishing the controller cursor and Domain objects together. */
export function advance(storage:Store,plan:Plan,actor:Actor,id:string,tick:number) {
  return Effect.suspend(()=>{
    let batch=stage(storage)
    return Effect.scoped(Effect.gen(function*(){
      const control=batch.open(current)
      const previous=yield* control.get<Bundle>(stateKey)
      if(previous) {
        const e=previous.episode
        if(e.id!==id || e.world!==plan.world.name || e.version!==plan.world.version || e.actor!==actor.name ||
          canonical(e.scenario)!==canonical(plan.data) || canonical(e.actorConfig)!==canonical(actor.config??{type:"scripted",name:actor.name})) {
          throw new Conflict("Episode configuration differs")
        }
        const last=(yield* control.get<number>(cursor))??e.ticks
        if(tick===last) return {bundle:previous,duplicate:true}
        if(e.status!=="suspended") throw new Conflict("Episode is already closed")
      }
      if(tick!==(previous?.episode.ticks??0)+1) throw new Conflict("Expected the next unsettled tick")
      const {layer,drain,clock,setTime}=durablePlatform(batch,yield* Effect.scope,yield* Clock.Clock)
      let bundle=yield* runSegment(plan,actor,id,{layer,control:{drain},previous,setTime}).pipe(
        Effect.provideService(Clock.Clock,clock))
      if(bundle.episode.status==="limited" && bundle.episode.reason==="wall-time") {
        // Keep the terminal evidence but never publish a partially applied
        // Domain turn. A timeout while reopening still has the prior prefix.
        if(previous && bundle.episode.ticks<previous.episode.ticks) {
          bundle={...previous,episode:{...previous.episode,status:"limited",reason:"wall-time",
            durationMs:bundle.episode.durationMs}}
        }
        if(bundle.episode.ticks<tick) batch=stage(storage)
      } else if(bundle.episode.ticks!==tick) throw Error("Tick did not settle")
      yield* batch.open(current).put({[stateKey]:bundle,[cursor]:tick})
      return {bundle,duplicate:false}
    })).pipe(Effect.tap(out=>Effect.sync(()=>{if(!out.duplicate) batch.commit()})))
  })
}
