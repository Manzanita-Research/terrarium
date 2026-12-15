import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { Effect } from "effect"
import { replay, scripted, verifyReplay } from "../packages/index.ts"
import { advance, stored } from "../packages/durable/controller.ts"
import { stage } from "../packages/durable/storage.ts"
import { readBundle, saveBundle } from "../packages/store/index.ts"
import { shipment } from "../examples/durable/case.ts"
import { proof } from "../examples/durable/proof.ts"
import { Kiosk, Operator } from "../examples/kiosk/world.ts"
import type { DurableObjectStorage } from "@cloudflare/workers-types"

// Fault injection only. The end-to-end test below launches real workerd.
function memory() {
  let data=new Map<string,unknown>()
  let fault=false
  const storage:Pick<DurableObjectStorage,"kv"|"transactionSync">={
    kv:{
      get:<T>(key:string)=>structuredClone(data.get(key)) as T|undefined,
      put:(key,value)=>{data.set(key,structuredClone(value))},
      list:<T>(options:{prefix?:string}={})=>
        structuredClone([...data].filter(([key])=>key.startsWith(options.prefix??""))) as [string,T][],
      delete:key=>data.delete(key),
    },
    transactionSync:callback=>{
      const before=structuredClone(data)
      try {
        const result=callback()
        if(fault) {fault=false;throw Error("Interrupted publication")}
        return result
      } catch(error) {data=before;throw error}
    },
  }
  return {storage,failCommit:()=>{fault=true},rows:()=>structuredClone(data)}
}
const play=Effect.runPromise
const id="sample"
const {plan,actor}=shipment({seed:7,units:12})

test("isolated keys, transaction rollback, ordered lists and one publish per boundary",async()=>{
  const {storage}=memory()
  const batch=stage(storage)
  const a=batch.open("A"),b=batch.open("A:B")
  await play(Effect.gen(function*(){
    yield* a.put({"row:01":1,"row:02":2,"row:04":4,"other":22})
    yield* b.put("row:01",42)
    assert.equal(yield* a.get("row:01"),1)
    assert.equal(yield* b.get("row:01"),42)
    assert.equal(yield* stage(storage).open("A").get("row:01"),undefined)
    yield* Effect.flip(a.transaction(Effect.gen(function*(){
      yield* a.put("row:01",1000)
      yield* a.delete("row:02")
      return yield* Effect.fail("undo")
    })))
    batch.commit()
    const fresh=stage(storage).open("A")
    assert.equal(yield* fresh.get("row:01"),1)
    assert.equal(yield* fresh.get("row:02"),2)
    assert.equal(yield* fresh.delete(["row:02","row:02","missing"]),1)
    yield* fresh.put("row:03",3)
    assert.deepEqual([...(yield* fresh.list({prefix:"row:",reverse:true,limit:2})).values()],[4,3])
    assert.deepEqual([...(yield* fresh.list({startAfter:"row:01",end:"row:04"})).values()],[3])
  }))
})

test("losing a turn before publication leaves the controller, receipt, views and clock unchanged",async()=>{
  const {storage,rows,failCommit}=memory()
  const one=await play(advance(storage,plan,actor,id,1))
  const initial=rows()
  assert.equal(one.bundle.episode.status,"suspended")
  await assert.rejects(saveBundle(".test-artifacts/unfinished",one.bundle),/Finish a durable episode/)
  await assert.rejects(play(replay(Kiosk,one.bundle)),/Partial episode/)
  assert.ok(initial.size>1,"controller must not be the only durable state")
  const broken=scripted(actor.name,Operator,s=>Effect.gen(function*(){
    yield* s.client.Order({units:5},{commandId:"other"})
    return yield* Effect.fail(new Error("Script stopped"))
  }),actor.config)
  await assert.rejects(play(advance(storage,plan,broken,id,2)),/Script stopped/)
  assert.deepEqual(rows(),initial)
  failCommit()
  await assert.rejects(play(advance(storage,plan,actor,id,2)),/Interrupted publication/)
  assert.deepEqual(rows(),initial)
  assert.deepEqual(await play(stored(storage)),one.bundle)
  await assert.rejects(play(advance(storage,plan,actor,id,3)),/next unsettled/)
  await assert.rejects(play(advance(storage,plan,actor,"unrelated",1)),/configuration/)
  const two=await play(advance(storage,plan,actor,id,2))
  assert.equal(two.duplicate,false)
  assert.equal(two.bundle.trace.filter(r=>r.outcome==="duplicate").length,1)
  assert.ok(!two.bundle.inputs.some(i=>i.commandId==="other"))
  assert.equal((await play(advance(storage,plan,actor,id,2))).duplicate,true)
  assert.equal(two.bundle.episode.checkpoints?.at(-1)?.tick,2)
})

test("a durable cursor cannot reconstruct a missing host from the old journal or start a stateful actor",async()=>{
  const {storage}=memory()
  let attempts=0
  const stateful={...actor,create:()=>{attempts++;return actor}}
  await assert.rejects(play(advance(storage,plan,stateful,id,1)),/stateless solo/)
  assert.equal(attempts,0)
  const {bundle}=await play(advance(storage,plan,actor,id,1))
  const empty=memory().storage
  const stageOnly=stage(empty)
  await play(stageOnly.open("controller").put("bundle",bundle))
  stageOnly.commit()
  await assert.rejects(play(advance(empty,plan,actor,id,2)),/clock and controller/)
  assert.deepEqual(await play(stored(empty)),bundle)
})

test("workerd recovers two Kiosks after cold starts, double delivery requests land once and both trajectories match",{
  timeout:90_000,
},async()=>{
  const {report,bundles}=await proof()
  const expected=JSON.parse(await readFile(new URL("../examples/durable/results.json",import.meta.url),"utf8"))
  assert.deepEqual(report,expected)
  assert.deepEqual(report.rows.map(t=>[t.events,t.orders,t.deliveries,t.durable.netWorth]),
    [[39,1,1,14095],[39,1,1,12923]])
  for(const b of bundles) {
    const fixture=await readBundle("fixtures/durable",b.episode.id)
    verifyReplay(fixture,b)
    await play(replay(Kiosk,fixture))
  }
})
