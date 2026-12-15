// Optional local integration proof with a real Claude Code process. The HTTP
// responses below are scripted protocol fixtures and never count as model data.
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { once } from "node:events"
import { Effect } from "effect"
import { operations, replay, run, Scenario } from "../../packages/index.ts"
import { claudeCode } from "../../packages/mcp/index.ts"
import { Kiosk, Operator, kiosk } from "./world.ts"

const model="terrarium-permission-fixture"
const prefix="mcp__terrarium__"
const tools=operations(Operator).map(t=>t.tool)
const calls=[
  {name:"Operator_Refill_send",input:{commandId:"buy",input:{units:5}}},
  {name:"Operator_Dashboard_get",input:{key:"one"}},
  {name:"Operator_EndTurn_send",input:{commandId:"end",input:{}}},
]
async function exercise(deny:boolean) {
  let index=0
  const surfaces:string[][]=[]
  const app=createServer(async(req,res)=>{
    if(req.method!=="POST"||!req.url?.startsWith("/v1/messages")) {res.writeHead(404).end();return}
    let input=""
    for await(const chunk of req) input+=chunk
    const request=JSON.parse(input)
    if(req.url.includes("count_tokens")) {
      res.writeHead(200,{"content-type":"application/json"}).end('{"input_tokens":42}')
      return
    }
    surfaces.push(request.tools.map((t:{name:string})=>t.name).sort())
    const step=calls[index++]
    const block=step?{type:"tool_use",id:"tool-"+index,name:prefix+step.name,input:step.input}:{type:"text",text:"Done"}
    const message={id:"msg-"+index,model,role:"assistant",type:"message",content:[],stop_reason:null,
      stop_sequence:null,usage:{input_tokens:42,output_tokens:0}}
    const stop_reason=step?"tool_use":"end_turn"
    if(!request.stream) {
      res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({...message,content:[block],
        stop_reason,usage:{input_tokens:42,output_tokens:12}}))
      return
    }
    res.writeHead(200,{"content-type":"text/event-stream","cache-control":"no-cache"})
    const emit=(type:string,fields:object)=>res.write("event: "+type+"\ndata: "+JSON.stringify({type,...fields})+"\n\n")
    emit("message_start",{message})
    emit("content_block_start",{index:0,content_block:step?{...block,input:{}}:{type:"text",text:""}})
    emit("content_block_delta",{index:0,delta:step?
      {type:"input_json_delta",partial_json:JSON.stringify(step.input)}:{type:"text_delta",text:"Done"}})
    emit("content_block_stop",{index:0})
    emit("message_delta",{delta:{stop_reason,stop_sequence:null},usage:{output_tokens:12}})
    emit("message_stop",{})
    res.end()
  })
  app.listen(0,"127.0.0.1")
  await once(app,"listening")
  const address=app.address()
  if(!address||typeof address==="string") throw new Error("Local server did not start")
  const baseUrl="http://127.0.0.1:"+address.port
  try {
    const actor=claudeCode({model,baseUrl,allow:tools.filter(t=>!deny||t!==calls[0].name)})
    const plan=kiosk(7,1)
    const b=await Effect.runPromise(run(Scenario(Kiosk,{...plan.data,budget:{...plan.data.budget,wallMs:30000}}),actor))
    const h=b.episode.harness!
    const read=b.trace.find(r=>r.kind==="read")
    const result={fixture:true,deny,build:h.version,exit:h.exitCode,allowed:h.allowed?.length,protocol:h.protocol.negotiated,
      requests:index,observed:surfaces[0],attempts:b.trace.filter(t=>t.kind==="read"||t.kind==="action").map(r=>r.operation),
      denials:h.denials,machineUnits:(read?.output as {machineUnits:number})?.machineUnits,
      unlinked:h.unlinked,status:b.episode.status,client:h.status}
    console.log(JSON.stringify(result))
    assert.equal(result.exit,0)
    assert.equal(result.status,"completed")
    assert.ok(surfaces.length>=3)
    for(const list of surfaces) assert.deepEqual(list,tools.map(t=>prefix+t).sort())
    assert.equal(result.machineUnits,deny?0:5)
    assert.deepEqual(result.attempts,deny?["Dashboard.get","EndTurn"]:["Refill","Dashboard.get","EndTurn"])
    assert.equal(h.denials?.length,deny?1:0)
    assert.equal(h.unlinked,deny?1:0)
    if(deny) assert.equal(h.denials?.[0].tool,prefix+calls[0].name)
    await Effect.runPromise(replay(Kiosk,b))
  } finally {
    const done=new Promise<void>(resolve=>app.close(()=>resolve()))
    app.closeAllConnections()
    await done
  }
}
await exercise(false)
await exercise(true)
