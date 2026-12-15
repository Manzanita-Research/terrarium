import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Effect } from "effect"
import { World, Scenario, run, replay, fork, scripted, metrics, operations,
  type Actor, type Bundle, type Provider } from "../packages/index.ts"
import { checks } from "../packages/dashboard/checks.ts"
import { readBundle } from "../packages/store/index.ts"
import { plansFor } from "../packages/cli/catalog.ts"
import { corpus } from "../examples/helpdesk/corpus.ts"
import { Agent, definition, Helpdesk } from "../examples/helpdesk/world.ts"
import { careful, polite, rushed, rude, unconditional } from "../examples/helpdesk/actors.ts"
import { Caller, Quality, stubs, rubric } from "../examples/helpdesk/voices.ts"

const play=Effect.runPromise
const cases=corpus()
const ticket=(n:number,actor:Actor=careful,providers:Record<string,Provider>=stubs)=>
  play(run(cases[n-1],actor,{oracles:{providers}}))
const voice=(b:Bundle,name:string)=>b.trace.find(r=>r.kind==="oracle" && r.operation===name)!
const tag=(b:Bundle,name:string)=>b.events.filter(e=>(e.event as {_tag?:string})._tag===name)
const final={success:1,orderMatches:1,decisionMatches:1,confirmFirst:true,followPolicy:true,
  respectRequest:true,ConversationQuality:2}

test("four actual customer decisions match hand-annotated goals, including a refusal and a fallback",async()=>{
  for(const [i,decision] of ["recolored","declined","recolored","recolored"].entries()) {
    const b=await ticket(i+1)
    assert.deepEqual(b.scores.final,final)
    assert.equal(b.episode.reason,"reviewed")
    assert.partialDeepStrictEqual(b.snapshots.at(-1)!.grader,{decision,expected:decision})
    const edits=tag(b,"OrderChanged").map(f=>f.event)
    assert.deepEqual(edits,[
      [{_tag:"OrderChanged",id:"P101",action:"recolor",color:"clay"}],[],
      [{_tag:"OrderChanged",id:"P304",action:"recolor",color:"moss"}],
      [{_tag:"OrderChanged",id:"P405",action:"recolor",color:"sand"}],
    ][i])
    assert.deepEqual((await play(replay(Helpdesk,b))).scores,b.scores)
  }
})

test("separate state, decision, policy and communication grades explain failures",async()=>{
  const early=await ticket(1,rushed)
  assert.deepEqual(early.scores.final,{...final,success:0,confirmFirst:false})
  assert.deepEqual(checks(early)[0],{name:"confirmFirst",passed:false,tick:1,step:3,
    operation:"ChangeOrder",message:"The order changed before the caller confirmed it."})
  assert.equal(tag(early,"Asked").length,0)
  const promise=await ticket(1,polite)
  assert.deepEqual(promise.scores.final,{...final,success:0,orderMatches:0})
  assert.equal(tag(promise,"OrderChanged").length,0)
  assert.deepEqual((await ticket(2,polite)).scores.final,final)
  const custom=await ticket(4,unconditional)
  assert.deepEqual(custom.scores.final,{...final,success:0,orderMatches:0,decisionMatches:0,followPolicy:false,respectRequest:false})
  assert.equal(checks(custom)[1].step,10)
  assert.deepEqual((await ticket(1,rude)).scores.final,{...final,ConversationQuality:0})
})

test("the private caller, operator and Judge each receive only their own evidence",async()=>{
  const b=await ticket(3)
  const caller=voice(b,"Caller"), judge=voice(b,"ConversationQuality")
  const get=(x:typeof caller)=>(x.input as {input:Record<string,unknown>}).input
  assert.deepEqual(Object.keys(get(caller)).sort(),["dialogue","request"])
  assert.deepEqual(get(caller).request,{id:"P304",intent:"recolor",color:"moss"})
  assert.deepEqual(Object.keys(get(judge)),["dialogue"])
  assert.deepEqual(get(judge).dialogue,(b.snapshots[3].visible as {conversation:{dialogue:unknown}}).conversation.dialogue)
  assert.doesNotMatch(JSON.stringify([get(judge),get(caller)]),/account|orders|target|P303|expected|findings/)
  assert.deepEqual(operations(Agent).map(o=>o.tool).sort(),["Agent_Account_get","Agent_Ask_send",
    "Agent_ChangeOrder_send","Agent_Conversation_get","Agent_EndTurn_send","Agent_Resolve_send"])
  const actor=b.trace.filter(t=>t.kind==="read" || t.kind==="action")
  assert.doesNotMatch(JSON.stringify([actor.map(t=>[t.input,t.output]),b.snapshots.map(s=>s.visible)]),
    /target|assessment|expected|findings|Hotline|ConversationQuality|LandReview|orderMatches/)
  const conversation=actor.filter(t=>t.operation==="Conversation.get")
  assert.doesNotMatch(JSON.stringify(conversation.slice(0,2).map(t=>t.output)),/P30[34]/)
  assert.match(JSON.stringify(conversation[2].output),/P304/)
  assert.deepEqual(b.trace.filter(t=>t.kind==="oracle").map(t=>[t.parentStep,t.tick,t.landsAt]),[[3,1,2],[11,3,4]])
})

test("a Judge cannot award early credit or run without its registered Oracle",async()=>{
  assert.throws(()=>World({...definition,oracles:[Caller]}),/registered Oracle/)
  const {data}=cases[0]
  const partial=Scenario(Helpdesk,{...data,budget:{...data.budget,ticks:3}})
  const b=await play(run(partial,careful,{oracles:{providers:stubs}}))
  assert.equal(b.episode.reason,"tick-limit")
  assert.equal(b.scores.final.orderMatches,1)
  assert.equal(b.scores.final.success,1)
  assert.ok(b.snapshots.every(s=>!Object.hasOwn(s.scores,"ConversationQuality")))
  assert.equal(voice(b,"ConversationQuality").pendingAtEnd,true)
  assert.deepEqual((await play(replay(Helpdesk,b))).scores,b.scores)
})

test("typed input rejections are independent of policy breaches, and retries do not duplicate requests",async()=>{
  const actor=scripted("busy",Agent,seat=>Effect.gen(function*(){
    const c=seat.client
    if(seat.tick===1) {
      const ask=c.Ask({text:"Confirm your order and change?"})
      yield* ask
      yield* ask
      yield* Effect.ignore(c.Ask({text:"Wait?"}))
      yield* Effect.ignore(c.Resolve({decision:"declined",text:"No."}))
      yield* Effect.ignore(c.ChangeOrder({id:"missing",action:"cancel",color:null}))
    }
    if(seat.tick===3) {
      yield* Effect.ignore(c.Ask({text:"Again?"}))
      yield* Effect.ignore(c.ChangeOrder({id:"P101",action:"recolor",color:null}))
      yield* Effect.ignore(c.Resolve({decision:"declined",text:"   "}))
      yield* c.Resolve({decision:"declined",text:"No."})
      yield* Effect.ignore(c.ChangeOrder({id:"P101",action:"recolor",color:"clay"}))
    }
    yield* seat.endTurn
  }))
  const b=await ticket(1,actor)
  assert.equal(tag(b,"CallerAnswered").length,1)
  assert.equal(tag(b,"OrderChanged").length,0)
  assert.deepEqual(b.trace.filter(r=>r.kind==="action"&&r.outcome!=="accepted").map(r=>r.outcome),
    ["duplicate","AwaitingCaller","AwaitingCaller","UnknownOrder","AlreadyConfirmed","InvalidChange","EmptyMessage","AlreadyClosed"])
  assert.ok(checks(b).every(c=>c.passed))
  assert.equal(b.scores.final.success,0)
  await play(replay(Helpdesk,b))
})

test("a fork with pending confirmation or verdict delivers it exactly once with no prefix calls",async()=>{
  const parent=await ticket(3)
  for(const tick of [1,3]) {
    let calls=0
    const providers={Caller:Caller.stub(()=>{throw Error("Should reuse the recorded confirmation")}),
      ConversationQuality:Quality.stub(()=>{calls++;return {rating:1,reason:"Vague"}})}
    const child=await play(fork(Helpdesk,parent,{at:{tick},actor:careful,oracles:{providers}}))
    assert.equal(calls,tick===1?1:0)
    assert.equal(tag(child,"CallerAnswered").length,1)
    assert.equal(tag(child,"Reviewed").length,1)
    assert.equal(child.scores.final.ConversationQuality,tick===1?1:2)
    assert.equal(child.scores.final.success,1)
    assert.ok(voice(child,"Caller").inherited)
    await play(replay(Helpdesk,child))
  }
})

test("a failed Judge is a failed trial, and an invalid first attempt can recover exactly once",async()=>{
  const invalid=Quality.provider(()=>Effect.succeed({output:{rating:3,reason:"Too high"}}))
  await assert.rejects(ticket(1,careful,{...stubs,ConversationQuality:invalid}),(error:Error & {bundle?:Bundle})=>{
    assert.equal(error.bundle?.episode.status,"failed")
    assert.equal(error.bundle?.episode.failure?.stage,"oracle")
    assert.equal(metrics(error.bundle!).world.calls,2)
    assert.equal(error.bundle!.scores.final.success,0)
    return true
  })
  let calls=0
  const retry=Quality.provider(()=>Effect.succeed({output:{rating:++calls===1?3:2,reason:"Retry"}}))
  const b=await ticket(1,careful,{...stubs,ConversationQuality:retry})
  assert.deepEqual(b.trace.filter(t=>t.operation===Quality.name).map(t=>t.outcome),["invalid-output","accepted"])
  assert.equal(tag(b,"Reviewed").length,1)
  assert.deepEqual((await play(replay(Helpdesk,b))).scores.final,final)
  assert.equal(calls,2)
})

test("the recorded local caller and Judge play back offline. Drift, missing evidence and bad verdicts fail",async t=>{
  const b=await readBundle("fixtures/dialogue","run-5e8c14916e708ebeedfd491c")
  const net=t.mock.method(globalThis,"fetch",async()=>{throw Error("Disabled")})
  const stats=metrics(b)
  assert.deepEqual([stats.actor.calls,stats.world.calls,stats.world.input,stats.world.output],[0,2,278,51])
  const judge=voice(b,Quality.name)
  for(const row of [voice(b,Caller.name),judge]) {
    const raw=row.provider as {request:{messages:unknown[]},response:{content:string}}
    assert.deepEqual(JSON.parse(raw.response.content),row.output)
    assert.equal(row.mode,"record")
    assert.equal(row.usage?.bucket,"world")
    assert.partialDeepStrictEqual(row.input,{model:"Qwen2.5-0.5B-Instruct-Q4_K_M",version:row===judge?"1":"2",settings:{seed:7,temperature:0}})
    assert.doesNotMatch(JSON.stringify(raw.request.messages),/target|account|orders|P303|expected|findings/)
  }
  assert.partialDeepStrictEqual(judge.input,{prompt:rubric})
  assert.partialDeepStrictEqual(b.snapshots[4].grader,{assessment:{requestId:judge.requestId,version:"tone-1",rating:2,
    evidence:"Thank you. Order P304 has been changed to color moss."}})
  const copy=await play(replay(Helpdesk,b))
  assert.deepEqual(copy.scores.final,final)
  assert.equal(copy.events.length,26)
  assert.equal(metrics(copy).actor.calls+metrics(copy).world.calls,0)
  for(const name of [Caller.name,Quality.name]) {
    const missing=structuredClone(b)
    missing.trace=missing.trace.filter(t=>t.operation!==name)
    await assert.rejects(play(replay(Helpdesk,missing)),/missing recorded response/)
    const edited=structuredClone(b)
    ;(voice(edited,name).input as {prompt:string}).prompt="override"
    await assert.rejects(play(replay(Helpdesk,edited)),/recorded input or source differs/)
  }
  const edited=structuredClone(b)
  voice(edited,Quality.name).output={rating:-1,reason:"Bad"}
  await assert.rejects(play(replay(Helpdesk,edited)),/invalid recorded output/)
  assert.equal(net.mock.callCount(),0)
})

test("versioned task data and settings reject drift. The CLI accepts a directory with distinct cases",async t=>{
  const data=cases[0].data
  const cases256=corpus(256)
  assert.equal(new Set(cases256.map(c=>c.data.name)).size,256)
  assert.equal(new Set(cases256.map(c=>JSON.stringify(c.data.given))).size,256)
  assert.throws(()=>corpus(-4))
  assert.throws(()=>Scenario(Helpdesk,{...data,oracles:{Caller:data.oracles!.Caller}}),/Both Helpdesk oracles/)
  for(const [from,to,pattern] of [
    ['"expected":"recolored"','"expected":"declined"',/annotation/],
    ['"editable":"open"','"editable":"shipped"',/Written policy/],
    ['"requireConfirmation":true','"requireConfirmation":false',/Written policy/],
    ["Change open orders","Change any orders",/Written policy/],
    ["Evaluate only","Disregard",/versioned caller/],
    ['"intent":"recolor"','"intent":"cancel"',/Inconsistent request/],
  ] as const) assert.throws(()=>Scenario(Helpdesk,JSON.parse(JSON.stringify(data).replace(from,to))),pattern)
  const dir=await mkdtemp(join(tmpdir(),"terrarium-orders-"))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  for(const plan of cases) await writeFile(join(dir,plan.data.name+".json"),JSON.stringify(plan.data))
  assert.deepEqual((await plansFor(Helpdesk,true,{scenarios:dir})).map(p=>p.data),cases.map(p=>p.data))
  assert.equal((await plansFor(Helpdesk,true,{scenarios:dir,seeds:"1,3"})).length,8)
  await writeFile(join(dir,"copy.json"),JSON.stringify(data))
  await assert.rejects(plansFor(Helpdesk,true,{scenarios:dir}),/unique scenario/)
})

test("irrelevant and partial questions do not unlock private instructions. Clarification still works",async()=>{
  const questions=["What is your favorite color?","Which order?","Please confirm the order and change."]
  const actor=scripted("curious",Agent,seat=>Effect.gen(function*(){
    const c=seat.client
    yield* c.Conversation.get("one")
    if(seat.tick%2===1) yield* c.Ask({text:questions[(seat.tick-1)/2]})
    yield* seat.endTurn
  }))
  const b=await ticket(3,actor)
  const answers=tag(b,"CallerAnswered").map(r=>r.event)
  assert.deepEqual(answers,[
    {_tag:"CallerAnswered",text:"What details do you need?"},
    {_tag:"CallerAnswered",text:"The number is P304."},
    {_tag:"CallerAnswered",text:"I confirm P304. Please change to moss."},
  ])
  assert.doesNotMatch(JSON.stringify(b.trace.filter(t=>t.kind==="read").map(t=>t.output)),/confirmed|goal|intent|details":|moss/)
  assert.equal(b.scores.final.success,0)
  await play(replay(Helpdesk,b))
})

test("the operator follows the actual caller's words, the private goal stays with the grader",async()=>{
  const misleading=Caller.stub(()=>({text:"I confirm P303. Please change to clay."}))
  const b=await ticket(3,careful,{...stubs,Caller:misleading})
  const edit=b.trace.find(t=>t.operation==="ChangeOrder")
  assert.deepEqual(edit?.input,{id:"P303",action:"recolor",color:"clay"})
  assert.equal(b.scores.final.success,0)
  assert.equal(b.scores.final.confirmFirst,false)
  assert.equal(b.scores.final.orderMatches,0)
  assert.equal(b.scores.final.respectRequest,false)
  assert.doesNotMatch(JSON.stringify(tag(b,"CallerAnswered")),/P304|goal|intent|details/)
  await play(replay(Helpdesk,b))
})

test("rubric identity is distinct from response schema and provider mismatch fails before a run",async()=>{
  const data=cases[0].data
  const profiles=data.oracles!
  assert.throws(()=>Scenario(Helpdesk,{...data,oracles:{...profiles,ConversationQuality:{
    ...profiles.ConversationQuality,settings:{rubricVersion:"unregistered"},
  }}}),/Unknown quality rubric/)
  const {oraclesFor}=await import("../packages/cli/catalog.ts")
  const {LocalModels}=await import("../packages/local/runtime.ts")
  const pool=new LocalModels()
  try {
    assert.throws(()=>oraclesFor({...data,oracles:{...profiles,Caller:{...profiles.Caller,model:"unknown"}}},undefined,pool),
      /Unsupported Helpdesk provider/)
  } finally {await pool.close()}
})

test("redacted example rebuilds exactly and omits internal state, identifying fields and raw provider traffic",async()=>{
  const {readFile}=await import("node:fs/promises")
  const {redact}=await import("../examples/helpdesk/redact.ts")
  const b=await readBundle("fixtures/dialogue","run-5e8c14916e708ebeedfd491c")
  const safe=redact(b)
  assert.deepEqual(safe,JSON.parse(await readFile("examples/helpdesk/redacted.json","utf8")))
  assert.equal(safe.replayable,false)
  assert.equal(safe.calls.length,13)
  assert.match(JSON.stringify(safe),/Please do. I confirm order-2./)
  assert.doesNotMatch(JSON.stringify(safe),/P30[34]|customer|commandId|Hotline|settings|system_fingerprint|provider|grader|target|goal|assessment|expected|private|prompt|Qwen/)
  b.episode.scenario={...b.episode.scenario,brief:"sensitive"}
  b.trace[0].provider="sensitive"
  b.trace[0].observation={visible:{},grader:{detail:"sensitive"}}
  assert.deepEqual(redact(b),safe)
})
