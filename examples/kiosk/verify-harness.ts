import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { Effect } from "effect"
import { metrics, nativeReplay, operations, replay, run, Scenario, verifyReplay } from "../../packages/index.ts"
import { compare } from "../../packages/dashboard/comparison.ts"
import { readBundle } from "../../packages/store/index.ts"
import { localPrices } from "../../packages/local/catalog.ts"
import { Kiosk, Operator } from "./world.ts"

const nativeId="run-53fe0c5e9890b55d0c9dd337"
const clientId="mcp-261d21b5-928e-49b3-8f9b-91bb80e276df"

export async function verifyHarness(root="fixtures/harness") {
  const a=await readBundle(root,nativeId)
  const b=await readBundle(root,clientId)
  const requests=JSON.parse(await readFile(join(root,"requests.json"),"utf8")) as {
    model:string,tools:string[],turns:number,terminal:boolean
  }[]
  const h=b.episode.harness
  assert.ok(h)
  assert.deepEqual(b.episode.scenario,a.episode.scenario)
  assert.deepEqual([a.episode.role,a.episode.world,a.episode.version],[b.episode.role,b.episode.world,b.episode.version])
  assert.deepEqual(h.protocol,{offered:["2025-11-25"],requested:"2025-11-25",negotiated:"2025-11-25"})
  assert.equal(h.mode,"spawn")
  assert.equal(h.status,"success")
  assert.equal(h.exitCode,0)
  assert.equal(h.disabledBuiltins,true)
  assert.equal(h.unlinked,0)
  assert.deepEqual(h.denials,[])
  const tools=operations(Operator).map(o=>o.tool).sort()
  assert.deepEqual(h.tools.toSorted(),tools)
  assert.deepEqual(h.allowed?.toSorted(),tools.map(tool=>"mcp__terrarium__"+tool))
  assert.equal(requests.length,h.calls)
  const finalRequests=requests.filter(r=>r.terminal).length
  assert.deepEqual(requests.map(r=>r.terminal),requests.map((_,i)=>i>=requests.length-finalRequests))
  assert.ok(requests.at(-1)?.terminal)
  for(const request of requests) {
    assert.equal(request.model,h.model)
    assert.deepEqual(request.tools.toSorted(),h.allowed?.toSorted())
  }
  const hash=(bundle:typeof b)=>{
    const actor=bundle.episode.actorConfig as {model:string,settings:{sha256:string}}
    assert.equal(actor.model,h.model)
    assert.match(actor.settings.sha256,/^[a-f0-9]{64}$/)
    return actor.settings.sha256
  }
  assert.equal(hash(a),hash(b))
  const model=b.trace.filter(r=>r.kind==="model")
  const attempts=b.trace.filter(r=>r.kind==="read"||r.kind==="action")
  assert.equal(model.length,requests.length)
  assert.equal(attempts.length,h.forwarded)
  assert.equal(new Set(attempts.map(t=>t.callId)).size,attempts.length)
  for(const t of attempts) {
    assert.ok(t.callId && t.parentStep && t.parentStep<t.step)
    const parent=b.trace[t.parentStep-1]
    assert.equal(parent.kind,"model")
    assert.ok(Array.isArray(parent.output) && parent.output.some(part=>part && typeof part==="object" &&
      "id" in part && part.id===t.callId))
  }
  const {actor}=metrics(b,localPrices)
  assert.equal(actor.byModel[h.model!].calls,model.length)
  for(const name of ["input","cached","output"] as const) {
    const sum=model.reduce((s,row)=>s+Number(row.usage?.[name]),0)
    assert.equal(sum,h.usage?.[0][name])
    assert.equal(sum,actor[name])
  }
  assert.equal(actor.reportedUsd,h.totalUsd)
  const rows=[]
  for(const bundle of [a,b]) {
    const e=bundle.episode
    await Effect.runPromise(replay(Kiosk,bundle))
    if(bundle===a) verifyReplay(a,await Effect.runPromise(run(Scenario(Kiosk,e.scenario),nativeReplay(a))))
    const m=metrics(bundle,localPrices)
    assert.equal(m.world.calls,0)
    assert.equal(m.actor.usd,0)
    rows.push({id:e.id,harness:e.harness?.name??"Native",status:e.status,reason:e.reason,ticks:e.ticks,
      scores:bundle.scores.final,actions:m.actionsUsed,attempts:m.attempts,commands:m.commands,rejections:m.rejections,
      durationMs:Math.round(m.durationMs),medianToolMs:m.callMs.median,medianWaitMs:m.betweenCallsMs.median,
      calls:m.actor.calls,input:m.actor.input,cached:m.actor.cached,output:m.actor.output,
      apiUsd:m.actor.usd,clientUsd:m.actor.reportedUsd,worldCalls:m.world.calls,
      events:bundle.events.length,journal:"matched",provider:bundle===a?"matched":"external"})
  }
  return {model:h.model,sha256:hash(a),build:h.version,protocol:h.protocol,tools,
    requests:requests.length,finalRequests,forwarded:h.forwarded,unlinked:h.unlinked,firstChange:compare(a,b).firstAction?.tick,rows}
}

if(import.meta.main) {
  globalThis.fetch=async()=>{throw new Error("Offline playback only")}
  console.log(JSON.stringify(await verifyHarness(),null,2))
}
