import * as Durable from "@alchemy.run/domain/DurableObjects"
import { RuntimeContext } from "alchemy/RuntimeContext"
import { storageCallbacks } from "alchemy/Workers/StorageCallbacks"
import { WorkflowEngine } from "effect/workflow"
import { Effect, Layer, Scope, Semaphore } from "effect"
import * as SecureRandom from "effect/crypto/SecureRandom"
import type { Stage } from "./storage.ts"

/**
 * Alchemy's actual Durable Objects platform. Each logical class/instance
 * has an independent keyspace in this episode. Build the instance services
 * in the invocation scope so no Effect environment can outlive the request.
 */
export function durablePlatform(stage:Stage,scope:Scope.Scope) {
  const classes=new Map<string,Durable.ObjectImpl>()
  const instances=new Map<string,Record<string,unknown>>()
  const alarms=new Map<string,{due:number,fire:Effect.Effect<void>}>()
  const work:Effect.Effect<void>[]=[]
  const runtime=Layer.succeed(RuntimeContext,{
    Type:"Terrarium",id:"episode",env:{},get:()=>Effect.succeed(undefined),set:key=>Effect.succeed(key),
  })
  const load=Effect.fnUntraced(function* (name:string,id:string) {
    const key=JSON.stringify([name,id])
    const loaded=instances.get(key)
    if(loaded) return loaded
    const definition=classes.get(name)
    if(!definition) throw Error("Missing Domain class "+name)
    const storage=stage.open(key)
    const lock=Semaphore.makeUnsafe(1)
    const state=Layer.succeed(Durable.ObjectState,{
      storage,exclusive:lock.withPermits(1),waitUntil:effect=>Effect.sync(()=>{work.push(effect)}),
    })
    const alarm={due:Infinity,fire:Effect.void as Effect.Effect<void>}
    const jobs=storageCallbacks(storage,{
      get:Effect.sync(()=>Number.isFinite(alarm.due)?alarm.due:null),
      set:at=>Effect.sync(()=>{alarm.due=at}),
    })
    alarm.fire=jobs.fire
    alarms.set(key,alarm)
    const methods=yield* definition.pipe(Effect.provide(Layer.mergeAll(runtime,state,jobs.callbacks)))
    instances.set(key,methods)
    return methods
  })
  const host:Durable.Host={
    claimKey:Effect.sync(()=>({})),
    background:()=>Effect.succeed(false),
    declare:(model,route,impl)=>Effect.gen(function*(){
      const name=JSON.stringify([model.modelName,route])
      classes.set(name,impl)
      return {getByName:(id:string)=>new Proxy<Durable.Stub>({},{
        get:(_,method)=>(...args:unknown[])=>Effect.gen(function*(){
          const methods=yield* load(name,id)
          const call=methods[String(method)]
          const result=typeof call==="function"?call(...args):call
          if(!Effect.isEffect(result)) throw Error("Unknown Domain method "+String(method)+" on "+route)
          return yield* (result as Effect.Effect<unknown,unknown>)
        }).pipe(Effect.provideService(Scope.Scope,scope)),
      })}
    }),
  }
  const layer=Durable.makePlatform(host,{retention:false}).pipe(
    Layer.provideMerge(Layer.mergeAll(SecureRandom.layerWebCrypto,WorkflowEngine.layerMemory)))
  const drain=Effect.gen(function*(){
    for(let pass=0;pass<512;pass++) {
      while(work.length) yield* work.shift()!
      const due=Array.from(alarms.values()).filter(a=>Number.isFinite(a.due))
      if(!due.length) return
      for(const alarm of due) {
        alarm.due=Infinity
        yield* alarm.fire
      }
    }
    throw Error("Domain callbacks did not settle. This host requires all delayed work on the simulation clock")
  })
  return {layer,drain}
}
