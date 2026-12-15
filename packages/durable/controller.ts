import type { DurableObjectStorage } from "@cloudflare/workers-types"
import { Effect } from "effect"
import { canonical, type Plan } from "../core/index.ts"
import { runSegment } from "../runner/run.ts"
import type { Actor, Bundle } from "../runner/types.ts"
import { durablePlatform } from "./platform.ts"
import { stage } from "./storage.ts"

type Store=Pick<DurableObjectStorage,"kv"|"transactionSync">
const current="controller"
const stateKey="bundle"
export function stored(storage:Store) {
  return stage(storage).open(current).get<Bundle>(stateKey)
}

/** One in-order, retryable request. All simulated effects must settle
 * before publishing the controller cursor and Domain objects together. */
export function advance(storage:Store,plan:Plan,actor:Actor,id:string,tick:number) {
  return Effect.suspend(()=>{
    const batch=stage(storage)
    return Effect.scoped(Effect.gen(function*(){
      const control=batch.open(current)
      const previous=yield* control.get<Bundle>(stateKey)
      if(previous) {
        const e=previous.episode
        if(e.id!==id || e.world!==plan.world.name || e.version!==plan.world.version || e.actor!==actor.name ||
          canonical(e.scenario)!==canonical(plan.data) || canonical(e.actorConfig)!==canonical(actor.config??{type:"scripted",name:actor.name})) {
          throw Error("Episode configuration differs")
        }
        if(tick===e.ticks) return {bundle:previous,duplicate:true}
        if(e.status!=="suspended") throw Error("Episode is already closed")
      }
      if(tick!==(previous?.episode.ticks??0)+1) throw Error("Expected the next unsettled tick")
      const {layer,drain}=durablePlatform(batch,yield* Effect.scope)
      const bundle=yield* runSegment(plan,actor,id,{layer,control:{drain},previous})
      if(bundle.episode.ticks!==tick || bundle.episode.reason==="wall-time") throw Error("Tick did not settle")
      yield* control.put(stateKey,bundle)
      return {bundle,duplicate:false}
    })).pipe(Effect.tap(out=>Effect.sync(()=>{if(!out.duplicate) batch.commit()})))
  })
}
