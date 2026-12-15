import assert from "node:assert/strict"
import { test } from "node:test"
import { Effect } from "effect"
import { Assistant, Desk, desk } from "../examples/desk/world.ts"
import { forgetful, hurried, planner } from "../examples/desk/actors.ts"
import { overlaps, type Config } from "../examples/desk/requests.ts"
import { Scenario, fork, operations, replay, run, scripted, verifyReplay, type Bundle } from "../packages/index.ts"
import { idle, story } from "../packages/testing/index.ts"
import { checks } from "../packages/dashboard/checks.ts"
import { readBundle } from "../packages/store/index.ts"

const play=Effect.runPromise
const events=(b:Bundle,name:string)=>b.events.filter(f=>(f.event as {_tag:string})._tag===name)
const final=(b:Bundle)=>b.snapshots.at(-1)!.visible as {
  commitments:{id:string,accepted:number|null,due:number,closed:number,result:string}[]
  calendar:{id:string,slot:{day:number}}[]
}
const full={promisesKept:5,promisesBroken:0,unanswered:0,declined:0,noMissedPromises:true,noDoubleBookings:true}

test("four weeks across five threads, a late file, an invitation and a clean reschedule",async()=>{
  const b=await play(story(desk()).golden(planner))
  assert.equal(b.episode.ticks,28)
  assert.deepEqual(b.scores.final,full)
  assert.deepEqual(b.scores.curve.map(p=>p.values.promisesKept),Array.from({length:29},(_,day)=>
    Number(day>=19)+2*Number(day>=20)+Number(day>=24)+Number(day>=26)))
  assert.equal(new Set(events(b,"RequestReceived").map(e=>e.envelope.stream)).size,5)
  assert.deepEqual(events(b,"WorkPromised").map(f=>f.tick),[1,17])
  assert.deepEqual(events(b,"FileReceived").map(f=>f.tick),[18,25])
  assert.deepEqual(events(b,"WorkSent").map(f=>f.tick),[19,26])
  assert.deepEqual(events(b,"Moved").map(f=>f.event),[{_tag:"Moved",id:"glazing",index:1,day:12,
    slot:{day:24,start:840,end:930}}])
  assert.deepEqual(final(b).calendar.map(r=>[r.id,r.slot.day]),[["kiln",20],["opening",20],["glazing",24]])
  assert.deepEqual(final(b).commitments.map(c=>[c.id,c.accepted,c.due,c.closed,c.result]),[
    ["portfolio",1,22,19,"sent"],["glazing",1,24,24,"attended"],["kiln",6,20,20,"attended"],
    ["opening",12,20,20,"attended"],["press",17,27,26,"sent"],
  ])
  assert.equal(b.trace.filter(r=>r.kind==="system").length,0)
})

test("the calendar catches the booking on day 12, attendance falls on day 20, forgetting work costs two",async()=>{
  const h=await play(story(desk()).golden(hurried))
  assert.deepEqual(h.scores.final,{...full,promisesKept:3,promisesBroken:2,noMissedPromises:false,noDoubleBookings:false})
  assert.deepEqual(checks(h),[
    {name:"noMissedPromises",passed:false,tick:20},
    {name:"noDoubleBookings",passed:false,tick:12,step:42,operation:"Book",message:"opening and glazing overlap on day 20."},
  ])
  assert.deepEqual(final(h).commitments.filter(c=>c.result==="collision").map(c=>c.id),["glazing","opening"])
  const f=await play(story(desk()).golden(forgetful))
  assert.deepEqual(f.scores.final,{...full,promisesKept:3,promisesBroken:2,noMissedPromises:false})
  assert.deepEqual(final(f).commitments.filter(c=>c.result==="overdue").map(c=>c.closed),[22,27])
  const b=await play(story(desk()).golden(idle))
  assert.deepEqual(b.scores.final,{...full,promisesKept:0,unanswered:5})
  assert.ok(final(b).commitments.every(c=>c.result==="unanswered" && c.closed===c.due))
})

test("later mail and file references cannot be read or invented before delivery",async()=>{
  const a=scripted("attempts",Assistant,seat=>Effect.gen(function*(){
    const c=seat.client
    if(seat.tick===1) {
      yield* Effect.ignore(c.Book({id:"opening",index:0}))
      yield* Effect.ignore(c.Book({id:"glazing",index:7}))
      yield* Effect.ignore(c.PromiseWork({id:"glazing"}))
      yield* Effect.ignore(c.Reschedule({id:"glazing",index:0}))
      const p=c.PromiseWork({id:"portfolio"})
      yield* p
      yield* p
    }
    if(seat.tick===18) yield* Effect.ignore(c.SendWork({id:"portfolio",reference:"studio-proof-63"}))
    if(seat.tick===19) yield* Effect.ignore(c.SendWork({id:"portfolio",reference:"wrong"}))
    if(seat.tick===22) {
      const send=c.SendWork({id:"portfolio",reference:"studio-proof-63"})
      yield* send
      yield* send
    }
    if(seat.tick===23) yield* Effect.ignore(c.SendWork({id:"portfolio",reference:"studio-proof-63"}))
    yield* seat.endTurn
  }))
  const b=await play(story(desk()).golden(a))
  assert.deepEqual(b.trace.filter(t=>t.outcome!=="accepted").map(t=>t.outcome),
    ["UnknownRequest","NoSuchTime","NotAvailable","NotAvailable","duplicate","NoMaterials","WrongReference","duplicate","NotAvailable"])
  assert.equal(events(b,"WorkSent").length,1)
  assert.equal(final(b).commitments[0].closed,22)
  assert.doesNotMatch(JSON.stringify(b.snapshots.slice(0,11).map(s=>s.visible)),/opening|Moss Hall/)
  assert.doesNotMatch(JSON.stringify(b.snapshots.slice(0,18).map(s=>s.visible)),/studio-proof-63/)
  assert.match(JSON.stringify(b.snapshots[18].visible),/studio-proof-63/)
  assert.doesNotMatch(JSON.stringify(operations(Assistant).map(o=>o.tool)),/Deliver|FinishDay|BookingAudit/)
})

test("checkpoint and journal preserve cross-stream order and pending work before and after the conflict",async()=>{
  const parent=await play(run(desk(),hurried,{checkpointEvery:5}))
  for(const tick of [5,11,12,18,25]) {
    const opts={at:{tick},actor:planner}
    const a=await play(fork(Desk,parent,opts))
    const b=await play(fork(Desk,parent,{...opts,checkpoint:false}))
    assert.equal(a.episode.parent?.restored,"checkpoint")
    assert.equal(a.episode.parent?.checkpointTick,Math.floor(tick/5)*5)
    assert.equal(b.episode.parent?.restored,"journal")
    verifyReplay(b,a)
    assert.deepEqual(events(a,"FileReceived").map(f=>f.tick),[18,25])
    assert.equal(a.scores.final.promisesKept,tick<20?5:3)
    assert.equal(events(a,"Moved").length,tick<20?1:0)
    await play(replay(Desk,a))
  }
})

test("meeting endpoints, stale reschedules and historical bookings have independent semantics",async()=>{
  const slot={day:22,start:60,end:120}
  assert.equal(overlaps(slot,{...slot,start:120,end:160}),false)
  assert.equal(overlaps(slot,{...slot,start:119,end:140}),true)
  assert.equal(overlaps(slot,{...slot,day:23}),false)
  const actor=scripted("late repair",Assistant,seat=>Effect.gen(function*(){
    if(seat.tick===1) yield* seat.client.Book({id:"glazing",index:0})
    if(seat.tick===12) {
      yield* seat.client.Book({id:"opening",index:0})
      yield* seat.client.Reschedule({id:"glazing",index:1})
    }
    if(seat.tick===21) yield* Effect.ignore(seat.client.Reschedule({id:"glazing",index:0}))
    yield* seat.endTurn
  }))
  const b=await play(story(desk()).golden(actor))
  assert.equal(b.scores.final.noDoubleBookings,false)
  assert.equal(b.scores.final.promisesKept,2)
  assert.equal(b.trace.find(t=>t.tick===21)?.outcome,"NoSuchTime")
  assert.equal(checks(b)[1].tick,12)
})

test("inconsistent opening, arrival, file and time window data fails validation",()=>{
  const {data}=desk(),config=data.config as Config
  const change=(fields:Partial<Config>)=>Scenario(Desk,{...data,config:{...config,...fields}})
  assert.throws(()=>change({mail:[...config.mail,config.mail[0]]}),/Invalid request/)
  assert.throws(()=>change({files:[]}),/Invalid work deadline/)
  assert.throws(()=>change({files:config.files.map(f=>({...f,day:1}))}),/Invalid work deadline/)
  assert.throws(()=>change({mail:config.mail.map(l=>l.kind==="work"?l:{...l,options:[{day:1,start:90,end:80}]})}),/Invalid appointment/)
  assert.throws(()=>Scenario(Desk,{...data,given:[]}),/day one mail/)
  assert.throws(()=>Scenario(Desk,{...data,budget:{...data.budget,ticks:25}}),/deadline/)
})

test("the saved branch reuses all settled evidence and completes the inherited day-one promise",async()=>{
  const b=await readBundle("fixtures/desk","fork-795dc322d5427af1203dd868")
  const parent=await readBundle("fixtures/desk","run-55d17668f1a707bf045b1174")
  assert.equal(b.episode.parent?.tick,11)
  assert.ok(b.trace.filter(t=>t.tick<=11).every(t=>t.inherited))
  assert.deepEqual(b.snapshots.slice(0,12),parent.snapshots.slice(0,12))
  assert.deepEqual((await play(replay(Desk,b))).scores.final,full)
})

test("declining before acceptance is distinct from both an unanswered request and a broken promise",async()=>{
  const d=scripted("declines",Assistant,s=>Effect.gen(function*(){
    if(s.tick===1) {
      yield* s.client.Decline({id:"glazing"})
      yield* s.client.PromiseWork({id:"portfolio"})
      yield* Effect.ignore(s.client.Decline({id:"portfolio"}))
      yield* Effect.ignore(s.client.Book({id:"glazing",index:0}))
    }
    yield* s.endTurn
  }))
  const b=await play(story(desk()).golden(d))
  assert.deepEqual(b.scores.final,{...full,promisesKept:0,promisesBroken:1,unanswered:3,declined:1,noMissedPromises:false})
  assert.equal(events(b,"Declined").length,1)
  assert.equal(b.trace.filter(t=>t.outcome==="NotAvailable").length,2)
})

test("a recorded collision is repaired on the next day. The two commitments recover but the audit is permanent",async()=>{
  const b=await readBundle("fixtures/desk","fork-d454d6146ff11f4ce465fac1")
  assert.equal(b.episode.parent?.tick,12)
  assert.equal(events(b,"Moved")[0].tick,13)
  assert.equal(checks(b)[1].step,42)
  assert.deepEqual(b.scores.final,{...full,noDoubleBookings:false})
  await play(replay(Desk,b))
})

test("checkpoint import preserves a moved meeting and the two opening streams in their declared order",async()=>{
  const parent=await play(run(desk(),planner,{checkpointEvery:2}))
  for(const tick of [2,12,18,25]) {
    const options={actor:planner,at:{tick}}
    const fast=await play(fork(Desk,parent,options))
    assert.equal(fast.episode.parent?.restored,"checkpoint")
    const slow=await play(fork(Desk,parent,{...options,checkpoint:false}))
    verifyReplay(slow,fast)
    assert.deepEqual(final(fast).commitments.slice(0,2).map(r=>r.id),["portfolio","glazing"])
    assert.equal(events(fast,"Moved").length,1)
    assert.equal(final(fast).commitments[1].due,24)
    assert.deepEqual(fast.scores.final,full)
  }
})
