import {test} from "node:test"
import assert from "node:assert/strict"
import {resolve} from "node:path"
import {setTimeout as delay} from "node:timers/promises"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { Effect } from "effect"
import { Tool } from "effect/ai"
import * as DomainAi from "@alchemy.run/domain/Ai"
import { exposure } from "../packages/runner/adapter.ts"
import { Kiosk, Operator, kiosk } from "../examples/kiosk/world.ts"
import { metrics, operations, replay, run, Scenario, type Actor } from "../packages/index.ts"
import {attach, spawn, seatHeader, turnHeader, type Connection} from "../packages/mcp/index.ts"
const fixture=resolve("tests/fixtures/mcp-client.mjs")

const play=(actor:Actor,ticks=1,actionsPerTick=12,wallMs=6000)=>{
  const {data}=kiosk(7,ticks)
  return Effect.runPromise(run(Scenario(Kiosk,{...data,budget:{ticks,actionsPerTick,wallMs}}),actor))
}
async function seated(ticks:number, work:(client:Client,headers:Headers,c:Connection)=>Promise<void>,actions=12) {
  let connected:Connection|undefined
  let task:Promise<void>|undefined
  let error:unknown
  const actor=attach({onReady:(connection,exit)=>{
    connected=connection
    task=(async()=>{
      const client=new Client({name:"fixture",version:"1.2.3"})
      const headers=new Headers(connection.headers)
      const transport=new StreamableHTTPClientTransport(new URL(connection.url),{fetch:(url,init)=>{
        const h=new Headers(init?.headers)
        headers.forEach((v,k)=>h.set(k,v))
        return fetch(url,{...init,headers:h})
      }})
      try {
        await client.connect(transport)
        assert.equal(transport.protocolVersion,"2025-11-25")
        await work(client,headers,connection)
      } catch(e){error=e}
      finally { await client.close(); exit() }
    })()
  }})
  const bundle=await play(actor,ticks,actions)
  await task
  if(error) throw error
  assert.ok(connected)
  assert.ok(!JSON.stringify(bundle).includes(connected.headers[seatHeader]))
  assert.ok(!JSON.stringify(bundle).includes(connected.url))
  await assert.rejects(fetch(connected.url,{headers:connected.headers,signal:AbortSignal.timeout(800)}))
  return bundle
}

test("attach uses the generated nine tools, role hints and middleware, with real read-your-write",async()=>{
  const b=await seated(2,async(client,headers,c)=>{
    const {tools}=await client.listTools()
    const expected=operations(Operator)
    const {toolkit}=DomainAi.toToolkit(Operator,{expose:exposure(Operator)})
    assert.equal(tools.length,9)
    assert.deepEqual(tools.map(t=>t.name).sort(),expected.map(t=>t.tool).sort())
    for (const entry of expected) {
      const t=tools.find(t=>t.name===entry.tool)!
      const native=Object.values(toolkit.tools).find(tool=>tool.name===entry.tool)
      assert.ok(native)
      assert.deepEqual(t.inputSchema,JSON.parse(JSON.stringify(Tool.getJsonSchema(native))))
      assert.equal(t.annotations?.readOnlyHint,!entry.send)
      assert.equal(t.annotations?.destructiveHint,entry.send)
      assert.equal(t.annotations?.idempotentHint,!entry.send)
      assert.ok(entry.send?"commandId" in t.inputSchema.properties!:"key" in t.inputSchema.properties!)
    }
    assert.doesNotMatch(JSON.stringify(tools),/stockValueCents|ChargeFee|Advance|TickSettled|Grade|SupplierThread/)
    const call=(name:string,args:Record<string,unknown>)=>client.callTool({name:"Operator_"+name,arguments:args})
    headers.set(seatHeader,"different")
    await assert.rejects(call("Dashboard_get",{key:"one"}))
    headers.set(seatHeader,c.headers[seatHeader])
    headers.set(turnHeader,"2")
    await assert.rejects(call("Dashboard_get",{key:"one"}))
    headers.set(turnHeader,"1")
    assert.ok(!(await call("Refill_send",{input:{units:4},commandId:"refill"})).isError)
    const read=await call("Dashboard_get",{key:"one"})
    assert.partialDeepStrictEqual(read.structuredContent,{value:{machineUnits:4,stockOnHand:20}})
    const denial=await call("Order_send",{input:{units:100},commandId:"large"})
    assert.match(JSON.stringify(denial),/InsufficientFunds/)
    assert.ok(denial.isError)
    assert.ok(!(await call("EndTurn_send",{input:{},commandId:"end"})).isError)
    await assert.rejects(call("Dashboard_get",{key:"one"}))
    headers.set(turnHeader,"2")
    const next=await call("Dashboard_get",{key:"one"})
    assert.partialDeepStrictEqual(next.structuredContent,{value:{unitsSold:4,daysSolvent:1}})
    assert.ok(!(await call("EndTurn_send",{input:{},commandId:"end2"})).isError)
  })
  assert.equal(b.episode.status,"completed")
  assert.equal(b.episode.harness?.forwarded,6)
  assert.equal(b.episode.harness?.version,"1.2.3")
  assert.equal(b.episode.harness?.protocol.negotiated,"2025-11-25")
  assert.equal(b.trace.length,6)
  assert.equal(metrics(b).rejections,1)
  assert.equal(metrics(b).actor.callsKnown,false)
  assert.equal(metrics(b).actor.input,null)
  assert.equal(metrics(b).actor.usd,null)
  await Effect.runPromise(replay(Kiosk,b))
})

test("unparseable tool arguments count once, action exhaustion settles automatically",async()=>{
  const b=await seated(1,async client=>{
    const invalid=await client.callTool({name:"Operator_Refill_send",arguments:{input:{units:"four"},commandId:"bad"}})
    assert.equal(invalid.isError,true)
    await client.callTool({name:"Operator_Dashboard_get",arguments:{key:"one"}})
  },2)
  assert.equal(b.episode.turns[0].boundary,"action-limit")
  assert.deepEqual(b.trace.map(t=>t.outcome),["SeatError","accepted"])
  await Effect.runPromise(replay(Kiosk,b))
})

test("Domain optional IDs are filled only on writes and explicit retries share one receipt",async()=>{
  const b=await seated(1,async client=>{
    const send=(args:Record<string,unknown>)=>client.callTool({name:"Operator_Refill_send",arguments:args})
    assert.ok(!(await send({input:{units:3}})).isError)
    assert.ok(!(await send({commandId:"same",input:{units:2}})).isError)
    assert.ok(!(await send({commandId:"same",input:{units:2}})).isError)
    assert.ok(!(await client.callTool({name:"Operator_EndTurn_send",arguments:{input:{}}})).isError)
  })
  assert.equal(b.episode.ticks,1)
  assert.equal(metrics(b).duplicates,1)
  const rows=b.inputs.filter(i=>i.source==="actor")
  assert.deepEqual(rows.map(i=>i.command),["Refill","Refill","EndTurn"])
  assert.match(rows[0].commandId,/^mcp\//)
  assert.notEqual(rows[2].commandId,rows[0].commandId)
  await Effect.runPromise(replay(Kiosk,b))
})

test("spawn plays a full turn from a separate process",async()=>{
  const b=await play(spawn({command:process.execPath,args:[fixture]}))
  assert.equal(b.episode.harness?.exitCode,0)
  assert.equal(b.episode.harness?.forwarded,3)
  assert.equal(b.episode.reason,"tick-limit")
  assert.deepEqual(b.trace.map(t=>t.operation),["Refill","Dashboard.get","EndTurn"])
  await Effect.runPromise(replay(Kiosk,b))
})

test("a streamed tool message joins three calls, with no extra action or duplicate cost",async()=>{
  const b=await play(spawn({command:process.execPath,args:[fixture,"stream"],name:"Synthetic",transcript:"claude-code"}))
  assert.equal(b.episode.status,"completed")
  assert.deepEqual(b.trace.map(t=>t.parentStep),[undefined,1,1,1])
  assert.deepEqual(b.trace.slice(1).map(t=>t.callId),["R","D","E"])
  assert.equal(metrics(b).attempts,3)
  assert.equal(metrics(b).actor.input,8)
  assert.equal(metrics(b).actor.output,5)
  assert.equal(b.episode.harness?.totalUsd,.001)
  assert.equal(metrics(b).actor.reportedUsd,.001)
  assert.equal(metrics(b).actor.usd,.001)
  assert.equal(metrics(b).world.usd,0)
  assert.equal(metrics(b).betweenCallsMs.n,3)
  assert.equal(metrics(b).thinkMs.n,0)
  assert.equal(b.episode.harness?.unlinked,0)
  await Effect.runPromise(replay(Kiosk,b))
})

test("denial and early exit abandon without advancing a tick",async()=>{
  for (const action of ["denied","exit"]) {
    const b=await play(spawn({command:process.execPath,args:[fixture,action],transcript:"claude-code"}))
    assert.equal(b.episode.ticks,0)
    assert.equal(b.episode.status,"abandoned")
    assert.equal(b.episode.reason,"client-exit")
    assert.equal(b.episode.harness?.denials?.length,action==="denied"?1:0)
    assert.equal(b.trace.length,0)
  }
})

test("a missing executable, explicit cancellation, timeout and a departing client all release the seat",async()=>{
  await assert.rejects(play(spawn({command:resolve("not-a-harness")})),/failed/)
  let c:Connection|undefined
  const controller=new AbortController()
  const actor=attach({onReady:connection=>{ c=connection; controller.abort() }})
  await assert.rejects(Effect.runPromise(run(kiosk(2,1),actor),{signal:controller.signal}))
  assert.ok(c)
  await assert.rejects(fetch(c.url,{headers:c.headers,signal:AbortSignal.timeout(500)}))
  const limited=await play(spawn({command:process.execPath,args:[fixture,"wait"]}),1,2,350)
  assert.equal(limited.episode.reason,"wall-time")
  assert.equal(limited.episode.harness?.exitCode,-1)
  const abandoned=await play(attach({onReady:async(_,exit)=>{ await delay(20); exit() }}))
  assert.equal(abandoned.episode.status,"abandoned")
})

test("missing MCP session is a transport failure and does not use the only action",async()=>{
  const b=await seated(1,async(client,_,c)=>{
    const r=await fetch(c.url,{method:"POST",headers:{...c.headers,"content-type":"application/json",
      "mcp-protocol-version":"2025-11-25",accept:"application/json, text/event-stream"},
      body:JSON.stringify({jsonrpc:"2.0",id:91,method:"tools/call",params:{name:"Operator_Dashboard_get",arguments:{key:"one"}}})})
    assert.equal(r.status,400)
    assert.match(await r.text(),/MCP-Session-Id/)
    assert.ok(!(await client.callTool({name:"Operator_EndTurn_send",arguments:{input:{}}})).isError)
  },1)
  assert.deepEqual(b.trace.map(t=>t.operation),["EndTurn"])
  assert.equal(b.episode.turns[0].actions,1)
  assert.equal(b.episode.harness?.endReason,"tick-limit")
  assert.equal(b.episode.harness?.status,undefined)
})

test("an attach client disappearing without DELETE abandons the episode at its idle lease",async()=>{
  const actor=attach({idleMs:100,onReady:async c=>{
    const client=new Client({name:"depart",version:"1"})
    await client.connect(new StreamableHTTPClientTransport(new URL(c.url),{requestInit:{headers:c.headers}}))
    await client.listTools()
    await client.close()
  }})
  const b=await play(actor,1,3,5000)
  assert.equal(b.episode.reason,"client-exit")
  assert.equal(b.episode.status,"abandoned")
  assert.equal(b.episode.ticks,0)
  assert.deepEqual(b.trace,[])
})

test("wrapper exit releases a descendant holding the output pipe", {skip:process.platform==="win32"}, async()=>{
  const b=await play(spawn({command:process.execPath,args:["-e",
    "require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},8000)'],{stdio:'inherit'}).unref()"]}),1,3,4000)
  assert.equal(b.episode.status,"abandoned")
  assert.equal(b.episode.reason,"client-exit")
  assert.ok(b.episode.durationMs<3000)
})
