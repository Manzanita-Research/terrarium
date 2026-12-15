import { Effect } from "effect"
import { Scenario, run, replay, metrics } from "../../packages/index.ts"
import { LocalModels, weights } from "../../packages/local/runtime.ts"
import { localPrices } from "../../packages/local/catalog.ts"
import { messages, constraints } from "../../packages/local/messages.ts"
import { claudeCode } from "../../packages/mcp/index.ts"
import { saveBundle } from "../../packages/store/index.ts"
import { kiosk, Kiosk } from "./world.ts"
import { localActor } from "./local.ts"

// A directed test for writes, distinct from the open-ended comparison.
const {data}=kiosk(1,1)
const plan=Scenario(Kiosk,{...data,name:"opening",
  budget:{...data.budget,actionsPerTick:3,wallMs:120000},
  brief:data.brief+"\nOpening shift. The machine is empty and 24 units are available. Refill it with 10 units now and then end the day."})
const model=weights.qwen
const pool=new LocalModels(process.argv[2])
const root=process.argv[3]??"runs/opening"
const controller=new AbortController()
const cancel=()=>controller.abort()
process.once("SIGINT",cancel)
process.once("SIGTERM",cancel)
let gateway:Awaited<ReturnType<typeof messages>>|undefined
try {
  const native=await Effect.runPromise(run(plan,localActor("qwen",pool)),{signal:controller.signal})
  await saveBundle(root,native)
  gateway=await messages(pool,"qwen",controller.signal)
  const opening='Before the first sale, refill 10 units. Your first call is mcp__terrarium__Operator_Refill_send with exactly {"commandId":"stock","input":{"units":10}}.'
  const actor=claudeCode({model:model.model,baseUrl:gateway.url,onTerminal:gateway.finish,opening,
    observations:()=>({requests:gateway!.requests.length,finalRequests:gateway!.requests.filter(r=>r.terminal).length,
      observedTools:[...new Set(gateway!.requests.flatMap(r=>r.tools))].sort()})})
  const client=await Effect.runPromise(run(plan,{...actor,config:{type:"mcp",mode:"spawn",harness:"claude-code",version:1,
    model:model.model,settings:{...model,...constraints,opening,context:16384,finalTextTokens:32,backend:"llama.cpp b13331"}}}),
    {signal:controller.signal})
  await saveBundle(root,client)
  const rows=[]
  for(const b of [native,client]) {
    if(b.episode.status==="completed") await Effect.runPromise(replay(Kiosk,b))
    const m=metrics(b,localPrices)
    rows.push({id:b.episode.id,actor:b.episode.actor,status:b.episode.status,reason:b.episode.reason,scores:b.scores.final,
      boundary:b.episode.turns[0].boundary,attempts:b.trace.filter(t=>["action","read"].includes(t.kind))
        .map(t=>[t.operation,t.input,t.outcome]),unlinked:b.episode.harness?.unlinked,
      messages:m.actor.calls,input:m.actor.input,output:m.actor.output,apiUsd:m.actor.usd})
  }
  console.log(JSON.stringify(rows,null,2))
} finally {
  await gateway?.close()
  await pool.close()
  process.off("SIGINT",cancel)
  process.off("SIGTERM",cancel)
}
