import "../examples/display.ts"
import demo from "../examples/catalog.ts"
import assert from "node:assert/strict"
import { test } from "node:test"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises"
import { readBundle, markRunning, saveBundle } from "../packages/store/index.ts"
import { at, cursor, landmarks, markers } from "../packages/dashboard/cursor.ts"
import { curves } from "../packages/dashboard/timeline.ts"
import { inventory } from "../packages/dashboard/summary.ts"
import { selectRuns, summarize } from "../packages/dashboard/data.ts"
import { dashboard } from "../packages/dashboard/server.ts"

const base = "fixtures/runs"
const loss = "run-91f6868cf8300ba6af2269aa"
const deal = "run-2517e4464f48782e9d7e4ff0"
const params = (query: string) => new URLSearchParams(query)

test("recorded grades, costs, linked selection and warning marks share the same tick and step", async () => {
  const rows = await inventory(base,demo)
  const r = rows.find(x => x.id === loss)!
  const rollup = summarize([r], "netWorth", [r, { ...r, seed: 8, id: "other" }])
  assert.deepEqual([rollup.mean,rollup.median,rollup.n,rollup.missing,rollup.outcomes.bankrupt?.length], [8385,8385,1,1,1])
  assert.deepEqual([r.agent?.tokens,r.agent?.usd,r.worldSpend?.calls], [5466,0,0])
  const b = await readBundle(base, loss)
  const raw = JSON.parse(await readFile(join(base,loss,"scores.json"),"utf8"))
  const chart = curves(b)
  assert.deepEqual(chart[0].points, raw.curve.map((v: typeof b.scores.curve[number])=>({ tick:v.tick,value:v.values.netWorth })))
  assert.deepEqual(chart.map(c=>c.points[3].value), [9885,1325,3])
  const p = params("?run="+loss+"&q=91f6868c&actorKey="+r.actorKey)
  const jump = landmarks(b)
  assert.equal(jump.spend?.step,13)
  assert.equal(jump.rejection?.step,19)
  const current = cursor(b,params(at(p,jump.spend)))
  const next = cursor(b,params(at(p,b.trace[13])))
  assert.deepEqual([current.tick,current.row?.operation,next.tick,next.row?.operation],[3,"Order",3,"EmailSupplier"])
  assert.equal(cursor(b,params("?step=200")).missing,true)
  assert.equal(markers(b).get(4)?.rejection?.step,19)
  assert.equal(markers(await readBundle(base,deal)).get(1)?.oracle?.step,5)
  b.episode.turns[0].boundary="action-limit"
  assert.equal(markers(b).get(1)?.limit,"Action limit")
  b.episode.failure={stage:"actor",tick:4,tag:"ProviderError",step:18}
  assert.equal(markers(b).get(4)?.failure,b.trace[17])
  b.trace[18].outcome="interrupted"
  assert.equal(markers(b).get(4)?.rejection,undefined)
  assert.deepEqual(selectRuns(rows,params(at(p,jump.spend)),"netWorth").map(r=>r.id),[loss])
})

test("filters and sorting keep missing usage distinct, honor end reasons and preserve older trials", async () => {
  const rows = await inventory(base,demo)
  const r = rows.find(x=>x.id===loss)!
  const sample = [r,{ ...r,id:"limited",status:"limited" as const,scores:{netWorth:1} },
    { ...r,id:"failed",status:"failed" as const,agent:undefined,scores:{} }]
  assert.deepEqual(selectRuns(sample,params("status=completed&seed=1&reason=bankrupt&minTokens=100&minTicks=6&minScore=100&q=qwen"),
    "netWorth").map(r=>r.id),[loss])
  assert.deepEqual(selectRuns(sample,params("sort=grade&dir=asc"),"netWorth").map(r=>r.id),["limited",loss,"failed"])
  const rollup = summarize(sample,"netWorth",sample)
  assert.deepEqual(rollup.costs.actor,{sum:0,missing:1})
  assert.deepEqual([rollup.n,rollup.mean,rollup.limited,rollup.failed,rollup.actor],[1,8385,1,1,null])
})

test("the local HTTP reader isolates incomplete, unsupported and missing files without rewriting records", async t=>{
  const root = await mkdtemp(join(tmpdir(),"terrarium-reader-"))
  t.after(()=>rm(root,{force:true,recursive:true}))
  const b=await readBundle(base,loss)
  await saveBundle(root,b)
  const metadata = join(root,loss,"manifest.json")
  const prior = await readFile(metadata)
  await markRunning(root,{...b.episode,id:"incomplete"})
  for (const id of ["bad","unknown","unpriced"]) {
    const copy=structuredClone(b)
    copy.episode.id=id
    if(id==="unpriced") delete copy.trace.find(t=>t.kind==="model")!.usage
    await saveBundle(root,copy)
  }
  await unlink(join(root,"bad","snapshots","1.json"))
  await writeFile(join(root,"unknown","manifest.json"),'{"schema":42}')
  const app=await dashboard(root,0,undefined,{demo:true})
  t.after(()=>app.close())
  const get=(path:string)=>fetch(app.url+path)
  const rows=await (await get("/api/runs")).json() as Awaited<ReturnType<typeof inventory>>
  assert.deepEqual(["bad","unknown","incomplete",loss].map(id=>rows.find(r=>r.id===id)!.status),
    ["corrupt","unsupported","incomplete","completed"])
  assert.equal(rows.find(r=>r.id==="unpriced")?.agent?.usd,null)
  assert.equal(rows.find(r=>r.id==="unpriced")?.agent?.tokens,null)
  assert.equal(rows.find(r=>r.id===loss)?.agent?.usd,0)
  assert.doesNotMatch(JSON.stringify(rows),/stockValueCents|Shop\/one|prompt_tokens/)
  assert.deepEqual(await (await get("/api/runs/"+loss)).json(),b)
  for(const id of ["unknown","bad","incomplete","none","a%2fb","..%2finputs.ndjson"]) {
    assert.equal((await get("/api/runs/"+id)).status,404)
  }
  assert.equal((await fetch(app.url+"/api/runs/"+loss,{method:"POST"})).status,405)
  const script = await (await get("/dashboard.js")).text()
  assert.doesNotMatch(script,/llama-server|class SupplierVoice|TERRARIUM_LLAMA_SERVER/)
  assert.match(await (await get("/")).text(),/dashboard\.js/)
  assert.equal((await get("/dm-sans.woff2")).status,200)
  assert.deepEqual(await readFile(metadata),prior)
  assert.deepEqual(await readBundle(root,loss),b)
})

test("an explicit dashboard fork writes a new local run and keeps the source unchanged", async t=>{
  const root = await mkdtemp(join(tmpdir(),"branch-api-"))
  t.after(()=>rm(root,{force:true,recursive:true}))
  const bundle=await readBundle(base,loss)
  await saveBundle(root,bundle)
  const app=await dashboard(root,0,join(root,"no-weights"),{demo:true})
  t.after(()=>app.close())
  const post=(body:unknown,origin=app.url)=>fetch(app.url+"/api/fork",{
    method:"POST",body:JSON.stringify(body),headers:{"Content-Type":"application/json",origin},
  })
  const data = {id:loss,tick:3,actor:"idle"}
  assert.equal((await post(data,"https://example.com")).status,403)
  for(const patch of [{id:"../test"},{tick:6},{models:"foo"},{actor:"bad"},{reseed:"1"},{tick:1.2}]) {
    assert.equal((await post({...data,...patch})).status,400)
  }
  const response=await post({...data,reseed:9})
  assert.equal(response.status,201)
  const result=await response.json() as {id:string,prefixCalls:number}
  assert.equal(result.prefixCalls,0)
  const copy=await readBundle(root,result.id)
  assert.equal(copy.episode.parent?.tick,3)
  assert.equal(copy.episode.parent?.policy,"reseed")
  assert.equal(copy.episode.parent?.seed,9)
  assert.deepEqual(await readBundle(root,loss),bundle)
  assert.equal((await inventory(root)).length,2)
  const failed=await post({...data,actor:"smol"})
  assert.equal(failed.status,400)
  const error=await failed.text()
  assert.match(error,/Saved failed branch fork-/)
  assert.doesNotMatch(error,/no-weights/)
  const trial=(await inventory(root)).find(row=>row.status==="failed")!
  assert.equal(trial.parent,loss)
  assert.equal(trial.ticks,3)
  assert.equal(trial.reason,"actor-error")
})
