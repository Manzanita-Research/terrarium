import { test } from "node:test"
import assert from "node:assert/strict"
import { Effect, Layer, Stream } from "effect"
import { LanguageModel } from "effect/ai"
import { cellId, fork, native, operations, replay, run, Scenario, scripted, simultaneous, verifyReplay,
  type Actor, type Bundle, type Seat } from "../packages/index.ts"
import { inspect } from "../packages/dashboard/inspect.ts"
import { absent, market, reversed, saffron, cobalt, vendor } from "../examples/bazaar/actors.ts"
import { cast } from "../examples/bazaar/character.ts"
import { bazaar, Bazaar, Saffron, Cobalt, Vendor, type Visible } from "../examples/bazaar/world.ts"
import { roles, type Role } from "../examples/bazaar/market.ts"

const play=Effect.runPromise
function at(b:Bundle,tick:number,role:Role="saffron") {
  return b.snapshots[tick].byRole![role] as Visible
}
const legs=(b:Bundle)=>b.events.filter(t=>t.envelope.commandId.endsWith("/ExecuteTrade"))
const book=(b:Bundle)=>b.snapshots.map(s=>s.byRole)

test("opposite submission orders leave the board, balances and standings unchanged",async()=>{
  const plan=bazaar()
  const a=await play(run(plan,market)),b=await play(run(plan,reversed))
  const incomplete=await play(run(plan,absent))
  for(const role of roles) {
    const acknowledgments=(trial:Bundle)=>trial.trace.filter(t=>t.operation==="EndTurn" && t.role===role).map(t=>t.output)
    assert.deepEqual(acknowledgments(a),[1,2,3].map(version=>({stream:"turn/"+role,version,commits:[]})))
    assert.deepEqual(acknowledgments(a),acknowledgments(b))
    if(role!=="cobalt") assert.deepEqual(acknowledgments(a),acknowledgments(incomplete))
  }
  assert.notEqual(cellId(plan,market),cellId(plan,reversed))
  assert.deepEqual(a.episode.turns[0].seats?.map(s=>s.role),roles)
  assert.deepEqual(b.episode.turns[0].seats?.map(s=>s.role),roles.toReversed())
  assert.deepEqual(a.snapshots,b.snapshots)
  assert.deepEqual(a.scores,b.scores)
  assert.deepEqual(a.scores.final,{saffronLeadCents:10,cobaltLeadCents:-10,vendorLeadCents:-80,
    cashConserved:true,goodsConserved:true})
  assert.deepEqual(at(a,3).board.map(r=>[r.askCents,r.topBidCents,r.winner,r.paidCents]),
    [[400,310,null,0],[360,370,"saffron",370],[370,380,"cobalt",380]])
  for(const trial of [a,b]) {
    await play(replay(Bazaar,trial))
    for(const t of trial.episode.turns) {
      assert.equal(t.actions,12)
      assert.ok(t.seats?.every(s=>s.actions===4 && s.boundary==="explicit"))
      assert.deepEqual(trial.trace.filter(r=>r.tick===t.tick && r.operation==="Board.get").map(r=>r.output),
        roles.map(role=>at(a,t.tick-1,role).board))
    }
  }
})

test("each matched trade commits exactly two equal legs under one ID, with no intervening command",async()=>{
  const b=await play(run(bazaar(),market))
  const trades=Map.groupBy(legs(b),t=>t.envelope.commandId)
  assert.equal(trades.size,2)
  for(const pair of trades.values()) {
    assert.equal(pair.length,2)
    assert.equal(b.events.indexOf(pair[1]),b.events.indexOf(pair[0])+1)
    const t=pair[0].tick
    const {winner,paidCents}=at(b,t).board.at(-1)!
    assert.ok(winner)
    assert.deepEqual(pair.map(p=>p.event),[{_tag:"Bought",owner:winner,priceCents:paidCents},
      {_tag:"Sold",owner:"vendor",priceCents:paidCents}])
    assert.deepEqual(pair.map(p=>p.envelope.stream),["Wallet/"+winner,"Wallet/vendor"])
    for(const role of roles) {
      const before=at(b,t-1,role).purse,after=at(b,t,role).purse
      const delta:number=role===winner?1:role==="vendor"?-1:0
      assert.equal(after.units-before.units,delta)
      assert.equal(after.cashCents,before.cashCents-delta*paidCents)
    }
  }
  for(let tick=0;tick<=3;tick++) {
    const purses=roles.map(role=>at(b,tick,role).purse)
    assert.equal(purses.reduce((n,s)=>n+s.units,0),2)
    assert.equal(purses.reduce((n,s)=>n+s.cashCents,0),1600)
    assert.ok(purses.every(p=>p.offerCents===null && p.units>=0 && p.cashCents>=0))
  }
})

const fixed=(a:number,b:number,ask:number,reverse=false)=>{
  const saffron=scripted("left",Saffron,s=>s.client.BidSaffron({priceCents:a}).pipe(Effect.asVoid))
  const cobalt=scripted("right",Cobalt,s=>s.client.BidCobalt({priceCents:b}).pipe(Effect.asVoid))
  const vendor=scripted("sale",Vendor,s=>s.client.AskVendor({priceCents:ask}).pipe(Effect.asVoid))
  return simultaneous("fixed","saffron",reverse?{vendor,cobalt,saffron}:{saffron,cobalt,vendor})
}
test("one lot and two eligible buyers, seeded ties ignore arrival order and sold-out retries cannot mint stock",async()=>{
  const winners=new Set()
  for(const seed of [1,2,3,4,5,6,7]) {
    const p=bazaar(seed,2,1)
    const a=await play(run(p,fixed(395,395,350))),b=await play(run(p,fixed(395,395,350,true)))
    assert.deepEqual(book(a),book(b))
    const [sale,rejection]=at(a,2).board
    winners.add(sale.winner)
    assert.equal(at(a,2,sale.winner!).purse.units,1)
    assert.equal(legs(a).length,2)
    assert.equal(rejection.reason,"rejected")
    assert.ok(a.trace.some(t=>t.operation==="ExecuteTrade" && t.tick===2 && t.outcome==="SoldOut"))
    assert.equal(a.episode.turns[0].boundary,"implicit")
    await play(replay(Bazaar,b))
  }
  assert.deepEqual(winners,new Set(["saffron","cobalt"]))
})
test("an unaffordable winning offer moves no money or goods when the other buyer falls short",async()=>{
  const b=await play(run(bazaar(9,1,1),fixed(801,385,390)))
  assert.deepEqual(b.trace.filter(t=>t.kind==="system" && t.operation==="ExecuteTrade").map(t=>t.outcome),["InsufficientFunds"])
  assert.deepEqual(legs(b),[])
  for(const role of roles) assert.deepEqual(at(b,1,role).purse,at(b,0,role).purse)
  assert.deepEqual(at(b,1).board,[{round:1,askCents:390,topBidCents:385,unfundedCents:[801],winner:null,paidCents:0,reason:"rejected"}])
  assert.equal((await play(replay(Bazaar,b))).trace.at(-1)?.outcome,"InsufficientFunds")
})
test("no submission is a pass, with fresh offers required in each subsequent round",async()=>{
  const b=await play(run(bazaar(),absent))
  assert.ok(b.episode.turns.every(t=>t.seats?.find(s=>s.role==="cobalt")?.boundary==="absent"))
  assert.ok(!b.trace.some(t=>t.role==="cobalt"))
  assert.equal(at(b,3,"cobalt").purse.cashCents,800)
  await play(replay(Bazaar,b))
  for(const [actor,reason] of [[simultaneous("missing sellers","saffron",{saffron}),"no-ask"],
    [simultaneous("missing buyers","vendor",{vendor}),"no-bid"]] as const) {
    const trial=await play(run(bazaar(),actor))
    assert.ok(at(trial,3).board.every(r=>r.reason===reason))
    assert.deepEqual(trial.snapshots[0].visible,at(trial,0,actor.role as Role))
    await play(replay(Bazaar,trial))
  }
})

test("a buyer cannot read rival purses, the audit or a pending offer, even with a guessed key",async()=>{
  const scout=scripted("scout",Cobalt,s=>Effect.gen(function*(){
    assert.deepEqual(Object.keys(s.client).sort(),["BidCobalt","Board","CobaltPurse","EndTurn"])
    assert.equal(yield* s.client.CobaltPurse.get("saffron"),null)
    assert.ok((yield* Effect.flip(s.read("SaffronPurse","one"))) instanceof Error)
    assert.ok((yield* Effect.flip(s.read("Opening","one"))) instanceof Error)
    assert.deepEqual(yield* s.client.Board.get("one"),[])
    assert.deepEqual(yield* s.client.CobaltPurse.get("one"),{cashCents:800,units:0,offerCents:null})
    assert.ok((yield* Effect.flip(s.send({_tag:"BidSaffron"}))) instanceof Error)
    assert.ok((yield* Effect.flip(s.send({_tag:"ExecuteTrade"}))) instanceof Error)
    yield* s.endTurn
  }))
  const p=bazaar(7,1).data
  const b=await play(run(Scenario(Bazaar,{...p,budget:{...p.budget,actionsPerTick:8}}),
    simultaneous("scouts","saffron",{saffron,vendor,cobalt:scout})))
  assert.equal(b.trace.filter(t=>t.role==="cobalt" && t.outcome==="SeatError").length,4)
  assert.ok(b.trace.find(t=>t.role==="saffron" && t.operation==="BidSaffron"))
  assert.doesNotMatch(JSON.stringify(b.trace.filter(t=>t.role==="cobalt").map(t=>t.output)),/310|400|wealth/)
})

test("one shared local command ID is independent per seat, repeats have no second effect and bids are final",async()=>{
  const id={commandId:"offer"}
  const left=scripted("same",Saffron,s=>Effect.gen(function*(){
    const first=s.client.BidSaffron({priceCents:410},id)
    yield* first
    yield* first
    yield* Effect.flip(s.client.BidSaffron({priceCents:420}))
    yield* s.endTurn
  }))
  const right=scripted("same",Cobalt,s=>Effect.gen(function*(){
    yield* s.client.BidCobalt({priceCents:415},id)
    yield* s.endTurn
  }))
  const b=await play(run(bazaar(7,1),simultaneous("same","saffron",{saffron:left,cobalt:right,vendor})))
  assert.deepEqual(b.inputs.filter(t=>t.command.startsWith("Bid")).map(t=>t.commandId),["seat/saffron/offer","seat/cobalt/offer"])
  assert.deepEqual(b.trace.filter(t=>t.operation==="BidSaffron").map(t=>t.outcome),["accepted","duplicate","AlreadySubmitted"])
  assert.equal(at(b,1).board[0].winner,"cobalt")
  await play(replay(Bazaar,b))
  const bad=structuredClone(b)
  bad.inputs.find(t=>t.command==="BidSaffron")!.commandId="seat/cobalt/offer"
  await assert.rejects(play(replay(Bazaar,bad)),/diverged/)
})
test("only the matching seat sees its settled history across either fork recovery path",async()=>{
  const parent=await play(run(bazaar(),market,{checkpointEvery:1}))
  const observed:string[]=[]
  const remember=(a:Actor):Actor=>({...a,play:(s:Seat)=>Effect.gen(function*(){
    observed.push(s.role)
    assert.deepEqual(s.history,parent.snapshots.slice(0,3).map(p=>({tick:p.tick,visible:p.byRole![s.role]})))
    assert.doesNotMatch(JSON.stringify(s.history),/wealth|byRole|grader|opening|Submitted/)
    assert.ok(Object.isFrozen(s.history))
    yield* a.play(s)
  })})
  const actor=simultaneous("fresh","saffron",{vendor:remember(vendor),saffron:remember(saffron),cobalt:remember(cobalt)})
  const a=await play(fork(Bazaar,parent,{at:{tick:2},actor}))
  const b=await play(fork(Bazaar,parent,{at:{tick:2},actor,checkpoint:false}))
  assert.equal(a.episode.parent?.restored,"checkpoint")
  assert.equal(b.episode.parent?.restored,"journal")
  assert.deepEqual(observed,["vendor","saffron","cobalt","vendor","saffron","cobalt"])
  verifyReplay(a,b)
  assert.deepEqual(book(parent),book(a))
  await play(replay(Bazaar,a))
})

test("optional AI.Process gets its own replies and journal playback starts no process",async()=>{
  const b=await play(run(bazaar(),cast))
  const history=b.trace.filter(r=>r.kind==="harness")
  assert.deepEqual(history.map(t=>[t.role,t.actor,t.operation]),[1,2,3].map(()=>["saffron","Saffron","AI.Process.prompt"]))
  assert.match(String(history[2].output),/370 cents/)
  assert.ok(!b.trace.some(t=>t.usage))
  assert.ok(!(await play(replay(Bazaar,b))).trace.some(t=>t.kind==="harness"))
  const fresh=await play(run(bazaar(9,1),cast))
  assert.deepEqual(fresh.trace[0].output,history[0].output)
})
test("native agents share neither tools, response cache entries nor generated IDs",async()=>{
  const prompts:string[]=[]
  function buyer(role:"saffron"|"cobalt",priceCents:number) {
    const api=role==="saffron"?Saffron:Cobalt
    const model=Layer.effect(LanguageModel.LanguageModel,LanguageModel.make({
      generateText:({prompt,tools})=>Effect.sync(()=>{
        const wire=JSON.stringify(prompt.content)
        prompts.push(wire)
        assert.doesNotMatch(wire,/LeadCents|cashConserved|ExecuteTrade|Opening|VendorPurse|AskVendor/)
        assert.doesNotMatch(wire,role==="saffron"?/CobaltPurse|BidCobalt/:/SaffronPurse|BidSaffron/)
        assert.deepEqual(tools.map(t=>t.name).sort(),operations(api).map(o=>o.tool).sort())
        return [
          {type:"tool-call" as const,name:api.apiName+"_Bid"+api.apiName+"_send",id:"same",params:{input:{priceCents}}},
          {type:"tool-call" as const,name:api.apiName+"_EndTurn_send",id:"close",params:{input:{}}},
          {type:"finish" as const,reason:"tool-calls" as const,usage:{inputTokens:{total:role==="cobalt"?3:45},outputTokens:{total:role==="cobalt"?2:10}}},
        ]
      }),streamText:()=>Stream.empty,
    }))
    return native({role,id:"fixture",model,maxStepsPerTurn:1,initialReads:[{view:api.apiName+"Purse",key:"one"}]})
  }
  const actor=simultaneous("native","saffron",{saffron:buyer("saffron",401),cobalt:buyer("cobalt",440),vendor})
  const keys:number[]=[]
  const b=await play(run(bazaar(7,1,1),actor,{responseCache:{
    read:async()=>undefined,write:async(_,k)=>{keys.push(k)},
  }}))
  assert.equal(prompts.length,2)
  assert.equal(new Set(keys).size,2)
  assert.equal(at(b,1).board[0].winner,"cobalt")
  const bids=b.trace.filter(r=>r.operation.startsWith("Bid"))
  assert.equal(bids.length,2)
  for(const t of bids) {
    assert.equal(t.outcome,"accepted")
    assert.ok(t.commandId?.startsWith("seat/"+t.role+"/"))
    assert.equal(b.trace[t.parentStep!-1].role,t.role)
  }
  await play(replay(Bazaar,b))
  assert.equal(prompts.length,2)
  const base=bazaar(7,3,1).data
  const plan=Scenario(Bazaar,{...base,budget:{...base.budget,tokens:30}})
  for(const order of [["saffron","cobalt","vendor"],["vendor","cobalt","saffron"]]) {
    const roster=simultaneous("budget","saffron",Object.fromEntries(order.map(r=>[r,actor.roster![r]])))
    const limited=await play(run(plan,roster))
    assert.equal(limited.episode.reason,"token-limit")
    assert.equal(limited.episode.ticks,1)
    assert.equal(limited.trace.filter(t=>t.kind==="model").length,2)
    assert.equal(at(limited,1).board[0].winner,"cobalt")
    await play(replay(Bazaar,limited))
  }
})
test("scenario and roster inconsistencies fail before the market opens",async()=>{
  const p=bazaar()
  assert.throws(()=>Scenario(Bazaar,{...p.data,config:{lots:1}}),/opening stock/)
  assert.throws(()=>simultaneous("unknown","vendor",{saffron}),/primary/)
  assert.throws(()=>simultaneous("nested","saffron",{saffron:market}),/Invalid participant/)
  await assert.rejects(play(run(p,simultaneous("extra","saffron",{saffron,unknown:vendor}))),/Unknown role/)
  await assert.rejects(play(run(p,saffron)),/roster/)
  await assert.rejects(play(run(p,simultaneous("mixed","saffron",{saffron:vendor}))),/wrong role/)
})

test("a trader's evidence never attributes a rival's balance to the selected seat",async()=>{
  const b=await play(run(bazaar(),market))
  for(const row of b.trace.filter(t=>t.operation.startsWith("Bid") || t.operation==="AskVendor")) {
    const r=row.role as Role
    const i=inspect(b,row.step)!
    assert.deepEqual(i.before?.visible,at(b,row.tick-1,r))
    assert.equal(i.before?.eventCount,row.eventStart)
    assert.equal(i.after?.eventCount,row.eventCount)
    assert.deepEqual(i.close?.visible,at(b,row.tick,r))
    assert.deepEqual(i.previous?.visible,at(b,row.tick-1,r))
    assert.equal(i.close?.byRole,undefined)
    assert.ok(i.reads.every(t=>t.row.role===r))
    assert.deepEqual((i.after?.visible as Visible).purse,{
      ...at(b,row.tick-1,r).purse,offerCents:(row.input as {priceCents:number}).priceCents})
  }
  const bid=b.trace.find(t=>t.tick===3 && t.operation==="BidCobalt")!
  // Older or incomplete data must fall back to the role's own last close.
  const partial=structuredClone(b)
  delete partial.episode.turns[2].seats![1].opening
  const i=inspect(partial,bid.step)!
  assert.deepEqual(i.before?.visible,at(b,2,"cobalt"))
  assert.equal(i.before?.precision,"tick")
  assert.notDeepEqual(i.before?.visible,at(b,2,"saffron"))
})

test("a seat's exhausted action budget doesn't stop other submissions or force an extra boundary",async()=>{
  const p=bazaar(7,1,1).data
  const plan=Scenario(Bazaar,{...p,budget:{...p.budget,actionsPerTick:1}})
  const b=await play(run(plan,fixed(380,405,350)))
  assert.equal(b.episode.turns[0].actions,3)
  assert.ok(b.episode.turns[0].seats?.every(r=>r.boundary==="action-limit"))
  assert.equal(b.inputs.filter(i=>i.command==="EndTurn").length,0)
  assert.equal(at(b,1).board[0].winner,"cobalt")
  await play(replay(Bazaar,b))
})

test("an attached non-primary MCP client uses its own gate and the same acknowledgement as a script",async()=>{
  const {Client}=await import("@modelcontextprotocol/sdk/client/index.js")
  const {StreamableHTTPClientTransport}=await import("@modelcontextprotocol/sdk/client/streamableHttp.js")
  const {attach}=await import("../packages/mcp/index.ts")
  let done:Promise<void>|undefined,error:unknown
  const guest=attach({role:"cobalt",onReady(connection,exit) {
    done=(async()=>{
      const client=new Client({name:"guest",version:"1"})
      const transport=new StreamableHTTPClientTransport(new URL(connection.url),{requestInit:{headers:connection.headers}})
      try {
        await client.connect(transport)
        const names=(await client.listTools()).tools.map(t=>t.name).sort()
        assert.deepEqual(names,operations(Cobalt).map(o=>o.tool).sort())
        const call=(name:string,args:Record<string,unknown>)=>client.callTool({name:"Cobalt_"+name,arguments:args})
        const bid=await call("BidCobalt_send",{input:{priceCents:430},commandId:"my-offer"})
        assert.ok(!bid.isError,JSON.stringify(bid))
        const result=await call("EndTurn_send",{input:{}})
        assert.ok(!result.isError)
        assert.doesNotMatch(JSON.stringify(result),/Episode|Wallet|saffron|vendor/)
        assert.match(JSON.stringify(result),/turn.{0,3}\/cobalt/)
      }catch(e){error=e}
      finally {await client.close();exit()}
    })()
  }})
  const base=bazaar(7,1).data
  const b=await play(run(Scenario(Bazaar,{...base,budget:{...base.budget,wallMs:5000}}),
    simultaneous("MCP","saffron",{saffron,cobalt:guest,vendor})))
  await done
  if(error) throw error
  assert.equal(b.episode.status,"completed")
  const calls=b.trace.filter(r=>r.role==="cobalt")
  assert.deepEqual(calls.map(r=>r.operation),["BidCobalt","EndTurn"])
  assert.equal(calls[0].commandId,"seat/cobalt/my-offer")
  assert.ok(calls[1].commandId?.startsWith("seat/cobalt/mcp/cobalt/"))
  assert.equal(at(b,1).board[0].winner,"cobalt")
  assert.equal(b.episode.byRoleHarness?.cobalt?.forwarded,2)
  await play(replay(Bazaar,b))
})

test("an insolvent overbid cannot block a fully funded sale or move either leg of the rejected trade",async()=>{
  for(const reverse of [true,false]) {
    const trial=await play(run(bazaar(7,1,1),fixed(801,410,400,reverse)))
    const failed=trial.trace.find(t=>t.operation==="ExecuteTrade")!
    assert.equal(failed.outcome,"InsufficientFunds")
    assert.ok(!trial.events.some(e=>e.envelope.commandId===failed.commandId))
    assert.deepEqual(at(trial,1).purse,at(trial,0).purse)
    assert.deepEqual(at(trial,1).board[0],{round:1,askCents:400,topBidCents:410,winner:"cobalt",
      paidCents:410,reason:"trade",unfundedCents:[801]})
    assert.deepEqual(legs(trial).map(r=>r.envelope.id),["cobalt","vendor"])
    await play(replay(Bazaar,trial))
  }
  const b=await play(run(bazaar(7,1,1),fixed(802,801,400)))
  assert.deepEqual(at(b,1).board[0].unfundedCents,[802,801])
  assert.equal(legs(b).length,0)
  await play(replay(Bazaar,b))
})

test("two imported MCP transcripts join the original seat calls in global order with cumulative usage",async()=>{
  const {spawn}=await import("../packages/mcp/index.ts")
  const {resolve}=await import("node:path")
  const {metrics}=await import("../packages/runner/metrics.ts")
  const agent=(role:string)=>spawn({role,name:role,command:process.execPath,
    args:[resolve("tests/fixtures/mcp-client.mjs"),"trader"],transcript:"claude-code"})
  const base=bazaar(7,1).data
  const b=await play(run(Scenario(Bazaar,{...base,budget:{...base.budget,wallMs:8000}}),
    simultaneous("MCP","saffron",{saffron:agent("saffron"),vendor,cobalt:agent("cobalt")})))
  assert.equal(b.episode.status,"completed")
  for(const [i,t] of b.trace.entries()) assert.equal(t.step,i+1)
  for(const role of ["cobalt","saffron"]) {
    const group=b.trace.filter(t=>t.role===role)
    assert.equal(b.episode.byRoleHarness?.[role].unlinked,0)
    assert.deepEqual(group.map(r=>r.kind),["model","action","action"])
    assert.equal(group[1].parentStep,group[0].step)
    assert.equal(group[2].parentStep,group[0].step)
  }
  assert.equal(at(b,1).board[0].winner,"cobalt")
  assert.equal(metrics(b).actor.calls,2)
  assert.equal(metrics(b).actor.input,16)
  assert.equal(metrics(b).actor.output,8)
  assert.equal(metrics(b).actor.usd,.004)
  await play(replay(Bazaar,b))
})
