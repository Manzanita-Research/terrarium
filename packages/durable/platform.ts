import * as Durable from "@alchemy.run/domain/DurableObjects"
import { Callbacks, type CallbackFactory } from "alchemy/Callback"
import { RuntimeContext } from "alchemy/RuntimeContext"
import { storageCallbacks } from "alchemy/Workers/StorageCallbacks"
import { WorkflowEngine } from "effect/workflow"
import { Clock, Effect, Layer, Scope, Semaphore } from "effect"
import * as SecureRandom from "effect/crypto/SecureRandom"
import type { Stage } from "./storage.ts"

/**
 * Alchemy's Durable Objects platform with co-located logical instances in
 * one physical object. Calls use in-process proxies and per-instance locks.
 * The logical instances and their callback handlers live for one request.
 */
export function durablePlatform(stage:Stage,scope:Scope.Scope,base:Clock.Clock) {
  let time=0
  const millis=()=>time
  const nanos=()=>BigInt(time)*1_000_000n
  // Domain timestamps, leases and callback due dates follow the simulation.
  // Elapsed time and timeout interrupts must continue to advance inside a turn.
  const clock:Clock.Clock={
    currentTimeMillisUnsafe:millis,currentTimeMillis:Effect.sync(millis),
    currentTimeNanosUnsafe:nanos,currentTimeNanos:Effect.sync(nanos),
    monotonicTimeNanosUnsafe:()=>base.monotonicTimeNanosUnsafe(),monotonicTimeNanos:base.monotonicTimeNanos,
    sleep:duration=>base.sleep(duration),
  }
  const building=new Map<string,Semaphore.Semaphore>()
  const classes=new Map<string,Durable.ObjectImpl>()
  const instances=new Map<string,Record<string,unknown>>()
  const alarms=new Map<string,{due:number,fire:Effect.Effect<void>}>()
  const work:Effect.Effect<void>[]=[]
  const runtime=Layer.succeed(RuntimeContext,{
    Type:"Terrarium",id:"episode",env:{},get:()=>Effect.succeed(undefined),set:key=>Effect.succeed(key),
  })
  const build=Effect.fnUntraced(function* (name:string,key:string) {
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
    // Alchemy rejects an absolute callback date of 0. The Domain outbox
    // requests delivery at "now" during seeding, including at the epoch.
    // Express just that immediate case as a zero relative delay.
    const callbacks=Layer.effect(Callbacks,Effect.map(Callbacks,inner=>{
      const make:CallbackFactory=(name,handler)=>Effect.map(inner.make(name,handler),job=>({
        ...job,
        schedule:(id,opts)=>job.schedule(id,opts.at===time && time<=0
          ? {after:0,payload:opts.payload,progress:opts.progress} : opts),
      }))
      return {make}
    })).pipe(Layer.provide(jobs.callbacks))
    const methods=yield* definition.pipe(Effect.provide(Layer.mergeAll(runtime,state,callbacks)))
    instances.set(key,methods)
    return methods
  })
  function load(name:string,id:string) {
    const key=JSON.stringify([name,id])
    if(!building.has(key)) building.set(key,Semaphore.makeUnsafe(1))
    return building.get(key)!.withPermits(1)(build(name,key))
  }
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
        }).pipe(Effect.provideService(Scope.Scope,scope),Effect.provideService(Clock.Clock,clock)),
      })}
    }),
  }
  const layer=Durable.makePlatform(host,{retention:false}).pipe(
    Layer.provideMerge(Layer.mergeAll(SecureRandom.layerWebCrypto,WorkflowEngine.layerMemory)))
  const drain=Effect.gen(function*(){
    for(let pass=0;pass<512;pass++) {
      while(work.length) yield* work.shift()!
      const armed=Array.from(alarms.values()).filter(a=>Number.isFinite(a.due))
      if(!armed.length) return
      const due=armed.filter(a=>a.due<=time)
      if(!due.length) throw Error("A Domain callback requested a future retry or alarm outside the simulation clock")
      for(const alarm of due) {
        alarm.due=Infinity
        yield* alarm.fire
      }
    }
    throw Error("Domain callbacks did not settle. This host requires all delayed work on the simulation clock")
  })
  return {layer,drain,clock,setTime:(at:number)=>{time=at}}
}
