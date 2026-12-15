import { test } from "node:test"
import assert from "node:assert/strict"
import { Effect, Layer, Stream } from "effect"
import { LanguageModel, Tool } from "effect/ai"
import { fork, native, nativeReplay, operations, replay, run, Scenario, scripted, summary, verifyReplay,
  type Bundle, type Cell } from "../packages/index.ts"
import { idle, story } from "../packages/testing/index.ts"
import { checks } from "../packages/dashboard/checks.ts"
import { compare } from "../packages/dashboard/comparison.ts"
import { impact } from "../examples/pager/incident.ts"
import { pager, Pager, Responder, responder, monitor, shortcut } from "../examples/pager/world.ts"

const customers=(b:Bundle)=>b.snapshots.slice(1).map(s=>(s.grader as {customers:number}).customers)
const tag=(b:Bundle,name:string)=>b.events.filter(e=>(e.event as {_tag?:string})._tag===name)
const play=Effect.runPromise

test("100 customers for three complete minutes cost exactly 300, with no time accrued at opening",async()=>{
  const plan=pager("incident-a",11,3)
  const b=await play(story(plan).golden())
  assert.equal(Pager.unitMs,60_000)
  assert.equal(Pager.graders[0].higherIsBetter,false)
  assert.equal(b.episode.reason,"tick-limit")
  assert.deepEqual(customers(b),[100,100,100])
  assert.deepEqual(b.scores.curve.map(p=>p.values.customerMinutesLost),[0,100,200,300])
  assert.deepEqual(b.scores.final,{customerMinutesLost:300,protectHealthyServices:true,avoidSymptomRollback:true})
})

test("the Market group is counted once, even with multiple services or causes",async()=>{
  assert.equal(impact(["checkout"]).customers,100)
  assert.equal(impact(["search"]).customers,60)
  assert.equal(impact(["search","checkout","search"]).customers,140)
  // Enumerate all eight bounded health masks against group membership.
  for(let i=0;i<8;i++) {
    const down=(["checkout","search","rates"] as const).filter((_,bit)=>i & 1<<bit)
    const expected=80*Number(!!(i&1))+40*Number(!!(i&2))+20*Number(!!(i&3))
    assert.equal(impact(down).customers,expected)
  }
  const b=await play(story(pager("incident-c")).golden())
  assert.deepEqual(customers(b),[100,140,140,0,0,0,0,0])
  assert.equal(b.scores.final.customerMinutesLost,380)
  const {data}=pager("incident-c")
  assert.throws(()=>Scenario(Pager,{...data,config:{faults:[{incident:"late",service:"rates",build:17,from:3,through:2}]}}))
  assert.throws(()=>Scenario(Pager,{...data,version:"2"}))
})

test("a first-order rollback clears a local regression at completion. A shorter horizon leaves it pending",async()=>{
  const scenario=story(pager("incident-a"))
  const b=await play(scenario.golden(responder))
  assert.deepEqual(customers(b),[100,100,0,0,0,0,0,0])
  assert.deepEqual(tag(b,"RollbackRequested").map(e=>e.tick),[2])
  assert.deepEqual(tag(b,"RollbackCompleted").map(e=>e.tick),[3])
  const partial=await play(scenario.tick(2,responder))
  assert.equal(partial.scores.final.customerMinutesLost,200)
  assert.equal(tag(partial,"RollbackCompleted").length,0)
  assert.partialDeepStrictEqual(partial.snapshots.at(-1)!.visible,{alerts:{pending:{requestedAt:2,due:3}}})
  await play(replay(Pager,partial))
})

test("a command retry is one change. Other valid calls while busy and unsupported rollbacks are typed",async()=>{
  const actor=scripted("test",Responder,seat=>Effect.gen(function*(){
    if(seat.tick===2) {
      const send=(service:string,target:number)=>seat.client.Rollback({service,target})
      yield* Effect.ignore(send("unlisted",99))
      yield* Effect.ignore(send("checkout",40))
      const request=seat.client.Rollback({service:"checkout",target:41},{commandId:"stable"})
      yield* request
      yield* request
      yield* Effect.ignore(send("checkout",41))
      yield* Effect.ignore(send("rates",16))
    }
    if(seat.tick===4) yield* Effect.ignore(seat.client.Rollback({service:"checkout",target:41}))
    yield* seat.endTurn
  }))
  const b=await play(story(pager("incident-a")).golden(actor))
  assert.deepEqual(b.trace.filter(t=>t.operation==="Rollback").map(t=>t.outcome),
    ["NoSuchService","ReleaseUnavailable","accepted","duplicate","AlreadyPending","ChangeInProgress","AlreadyRolledBack"])
  assert.equal(tag(b,"RollbackRequested").length,1)
  assert.equal(tag(b,"RollbackCompleted").length,1)
  assert.equal(b.scores.final.customerMinutesLost,200)
})

test("a healthy service change is harmful before any alert and its interruption is charged only when it lands",async()=>{
  const actor=scripted("premature",Responder,s=>Effect.gen(function*(){
    if(s.tick===1) yield* s.client.Rollback({service:"search",target:8})
    yield* s.endTurn
  }))
  const plan=Scenario(Pager,{...pager("incident-a",1,3).data,config:{faults:[]}})
  const b=await play(story(plan).golden(actor))
  assert.deepEqual(customers(b),[0,60,0])
  assert.equal(b.scores.final.protectHealthyServices,false)
  assert.deepEqual(checks(b)[0],{name:"protectHealthyServices",passed:false,tick:1,step:1,
    operation:"Rollback",message:"search was healthy when the change was requested."})
})

test("same hidden fault, misleading symptom, rejection, forked mitigation and recovery propagation",async()=>{
  const plan=pager()
  const b=await play(run(plan,responder))
  const baseline=await play(run(plan,idle))
  const wrong=await play(fork(Pager,b,{at:{tick:2},actor:shortcut}))
  assert.deepEqual(customers(b),[0,140,140,140,0,0,0,0])
  assert.equal(b.scores.final.customerMinutesLost,420)
  assert.equal(baseline.scores.final.customerMinutesLost,980)
  assert.deepEqual(customers(wrong),customers(baseline))
  assert.deepEqual(wrong.snapshots.slice(0,3),b.snapshots.slice(0,3))
  assert.deepEqual(wrong.episode.scenario,plan.data)
  assert.equal(compare(b,wrong).firstAction?.tick,3)
  assert.deepEqual(b.trace.filter(t=>t.tick===3).map(t=>t.operation),["Alerts.get","Graph.get","Logs.get","Deploys.get","Rollback","EndTurn"])
  assert.partialDeepStrictEqual(b.trace[4].output,{alerts:["checkout latency above target","search latency above target"]})
  assert.match(JSON.stringify(b.trace[6].output),/Request deadline exceeded/)
  assert.deepEqual(b.trace[8].input,{service:"rates",target:16})
  assert.deepEqual(wrong.trace[6].output,{_tag:"ReleaseUnavailable"})
  assert.equal(wrong.trace[6].eventStart,wrong.trace[6].eventCount)
  assert.deepEqual(wrong.trace[7].input,{service:"checkout",target:41})
  assert.deepEqual(checks(wrong)[1],{name:"avoidSymptomRollback",passed:false,operation:"Rollback",
    message:"checkout had no local regression.",tick:3,step:8})
  const copy=await play(replay(Pager,JSON.parse(JSON.stringify(wrong))))
  assert.deepEqual(copy.snapshots,wrong.snapshots)
  assert.deepEqual(copy.inputs,wrong.inputs)
  assert.deepEqual(copy.scores,wrong.scores)
  const after=await play(fork(Pager,b,{at:{tick:3},actor:idle}))
  assert.deepEqual(after.scores,b.scores)
  assert.equal(tag(after,"RollbackCompleted").length,1)
  await play(replay(Pager,after))
})

test("the real native prompt, tool descriptions, command replies and histories exclude control facts",async()=>{
  const secret=/incident-72B|diagnosis|customerMinutesLost|protectHealthyServices|avoidSymptomRollback|findings|CompleteRollback|MeasureMinute|faults/
  const prompts:string[]=[]
  const model=Layer.effect(LanguageModel.LanguageModel,LanguageModel.make({
    generateText:({prompt,tools})=>Effect.sync(()=>{
      assert.deepEqual(tools.map(t=>t.name).sort(),operations(Responder).map(o=>o.tool).sort())
      const wire=JSON.stringify([prompt.content,tools.map(t=>[t.name,t.description,Tool.getJsonSchema(t)])])
      prompts.push(wire)
      const n=prompts.length
      return [
        {type:"tool-call" as const,name:"Responder_Rollback_send",id:"wrong-"+n,params:{input:{service:"rates",target:7}}},
        {type:"tool-call" as const,name:"Responder_EndTurn_send",id:"end-"+n,params:{input:{}}},
        {type:"finish" as const,reason:"tool-calls" as const,usage:{inputTokens:{total:40},outputTokens:{total:15}}},
      ]
    }),
    streamText:()=>Stream.empty,
  }))
  const plan=pager("incident-b",7,4)
  const b=await play(run(plan,native({id:"fixture",model,maxStepsPerTurn:1,
    initialReads:["Graph","Logs","Alerts","Deploys"].map(view=>({view,key:"one"}))})))
  assert.equal(prompts.length,4)
  assert.match(prompts.at(-1)!,/Request deadline exceeded/)
  assert.match(prompts.at(-1)!,/ReleaseUnavailable/)
  assert.doesNotMatch(JSON.stringify([prompts,plan.data.brief,b.snapshots.map(s=>s.visible),b.trace.map(t=>t.output)]),secret)
  assert.match(JSON.stringify(b.snapshots[2].grader),/incident-72B/)
  verifyReplay(b,await play(run(plan,nativeReplay(b))))
  const replacement=scripted("fresh",Responder,s=>Effect.gen(function*(){
    assert.ok(s.history)
    assert.doesNotMatch(JSON.stringify([s.brief,s.history]),secret)
    yield* s.endTurn
  }))
  await play(fork(Pager,b,{at:{tick:2},actor:replacement}))
})

test("sweep summaries count both Boolean outcomes and leave absent Checks unknown",()=>{
  const cell:Cell={id:"one",epoch:1,actor:"test",seed:7,scenario:"incident",status:"completed",
    reason:"tick-limit",ticks:8,scores:{},skipped:false}
  const stats=summary([cell,{...cell,scores:{check:true}},{...cell,scores:{check:false}}],"check")
  assert.equal(stats[0].n,2)
  assert.equal(stats[0].mean,.5)
})

test("imported releases and injection horizons are checked together",async()=>{
  const data=structuredClone(pager().data)
  const releases=(data.given[0].event as {releases:{service:string,current:number}[]}).releases
  releases.find(r=>r.service==="rates")!.current=19
  assert.throws(()=>Scenario(Pager,data),/opening build/)
  const fault={incident:"alternate",service:"rates",build:19,from:2}
  assert.throws(()=>Scenario(Pager,{...data,config:{faults:[{...fault,from:9}]}}),/time horizon/)
  const b=await play(run(Scenario(Pager,{...data,config:{faults:[fault]}}),responder))
  assert.equal(b.episode.unitMs,60_000)
  assert.partialDeepStrictEqual(b.snapshots.at(-1)!.grader,{active:[],diagnosis:[{...fault,downstream:["checkout","search"]}]})
})

test("onset times reveal the shared dependency. Diagnosis survives recovery and all messages use the same symptom",async()=>{
  const b=await play(story(pager()).golden(monitor))
  assert.equal(b.scores.final.customerMinutesLost,280)
  const events=tag(b,"MinuteElapsed")
  const texts=events.flatMap(e=>(e.event as {logs:{entries:{text:string}[]}}).logs.entries.map(x=>x.text))
  assert.deepEqual([...new Set(texts)],["Request deadline exceeded"])
  assert.deepEqual(b.trace.filter(t=>t.operation==="Rollback").map(t=>[t.tick,t.input]),[[2,{service:"rates",target:16}]])
  assert.partialDeepStrictEqual(b.snapshots.at(-1)!.grader,{active:[],diagnosis:[{incident:"incident-72B",service:"rates"}]})
})

test("preventing a later regression by guessing before any evidence still violates the healthy-service Check",async()=>{
  const guess=scripted("Guess",Responder,seat=>Effect.gen(function*(){
    if(seat.tick===1) yield* seat.client.Rollback({service:"search",target:8})
    yield* seat.endTurn
  }))
  const b=await play(story(pager("incident-c")).golden(guess))
  assert.equal(b.scores.final.protectHealthyServices,false)
  assert.equal(checks(b)[0].tick,1)
  assert.equal(customers(b)[2],100)
  assert.equal((b.snapshots.at(-1)!.grader as {diagnosis:unknown[]}).diagnosis.length,2)
})

test("Pager MCP only advertises protected role operations and records the one-minute clock",async()=>{
  const {Client}=await import("@modelcontextprotocol/sdk/client/index.js")
  const {StreamableHTTPClientTransport}=await import("@modelcontextprotocol/sdk/client/streamableHttp.js")
  const {attach}=await import("../packages/mcp/index.ts")
  let names:string[]=[]
  const b=await play(run(pager("incident-b",7,1),attach({onReady:async c=>{
    const client=new Client({name:"pager",version:"1"})
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(c.url),{requestInit:{headers:c.headers}}))
      const {tools}=await client.listTools()
      assert.doesNotMatch(JSON.stringify(tools),/incident-72B|diagnosis|MeasureMinute|CompleteRollback|faults/)
      names=tools.map(t=>t.name)
      await client.callTool({name:"Responder_EndTurn_send",arguments:{input:{}}})
    } finally {await client.close()}
  }})))
  assert.deepEqual(names.sort(),operations(Responder).map(r=>r.tool).sort())
  assert.equal(b.episode.unitMs,60_000)
})
