import assert from "node:assert/strict"
import { test } from "node:test"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mkdtemp, rm } from "node:fs/promises"
import { Effect } from "effect"
import { cellId, matrix, publicMetadata, replay, run, Scenario, verifyReplay, worldMetadata } from "../packages/index.ts"
import { readBundle, saveBundle } from "../packages/store/index.ts"
import { inventory, runtimeDetails } from "../packages/dashboard/summary.ts"
import { dashboard } from "../packages/dashboard/server.ts"
import { explanation, openingFacts } from "../packages/dashboard/guide.ts"
import { score } from "../packages/dashboard/ui.ts"
import { selectRuns } from "../packages/dashboard/data.ts"
import { groupKeys } from "../packages/runner/identities.ts"
import project, { Bookshop, buyer, idle, opening } from "./consumer/bookshop.ts"

const plan = opening("Oakland",2,14)
const changed = (metadata?: typeof plan.data.metadata) => Scenario(Bookshop,{...plan.data,metadata})
test("presentation edits preserve resume IDs, public parameter variants stay separate", () => {
  const edited = changed({...plan.data.metadata,label:"Shop",description:"New description"})
  const renamed = {...buyer,metadata:{...buyer.metadata,label:"Purchaser"}}
  const id = cellId(plan,buyer)
  assert.equal(id,cellId(edited,renamed))
  assert.equal(cellId(changed(),idle),cellId(changed({label:"Only text"}),idle))
  assert.notEqual(id,cellId(changed({parameters:{city:"Another"}}),buyer))
  assert.notEqual(id,cellId(plan,{...buyer,metadata:{parameters:{batch:4}}}))
  const calls:string[]=[]
  const jobs=matrix({scenarios:project.worlds[0].scenarios,actors:[buyer,idle],root:"unused",oracles:plan=>{
    calls.push(plan.data.metadata!.label!)
    return { mode:plan.data.metadata!.label==="Oakland"?"stub":"record" }
  }})
  assert.deepEqual(calls,["Oakland","Portland"])
  assert.deepEqual(jobs.map(j=>j.providers?.mode),["stub","record","stub","record"])
})
test("metadata validation, setup paths and model settings have explicit public boundaries", () => {
  for(const source of ["file:///tmp/data","javascript:alert(1)","https://login:pass@example.com/"]) {
    assert.throws(()=>publicMetadata({source}))
  }
  assert.throws(()=>worldMetadata({opening:[{label:"Bad",path:[]}]}))
  assert.throws(()=>publicMetadata({parameters:{capacity:Infinity}}))
  assert.deepEqual(openingFacts({books:4},[{label:"Books",path:["books"]},{label:"Spare",path:["grader","spare"]},
    {label:"Inherited",path:["__proto__"]}]),[{label:"Books",value:"4"}])
  const runtime=runtimeDetails({model:"custom",settings:{provider:"external",reasoning:{effort:"high"},internal:"hidden"}})
  assert.equal(runtime.effort,"high")
  assert.equal(runtime.provider,"external")
  assert.ok(!JSON.stringify(runtime).includes("hidden"))
  assert.equal(score("Bookshop","cashCents",120),"120")
})
test("the same buyer and Order names work in a separate project and its portable recording",async t=>{
  const root=await mkdtemp(join(tmpdir(),"terrarium-bookshop-"))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const bundle=await Effect.runPromise(run(plan,buyer))
  await saveBundle(root,bundle)
  const id=bundle.episode.id
  const restored=await readBundle(root,id)
  const copy=await Effect.runPromise(replay(Bookshop,restored))
  verifyReplay(restored,copy)
  assert.deepEqual(copy.episode.actorMetadata,buyer.metadata)
  assert.deepEqual(groupKeys(copy.episode),groupKeys(bundle.episode))
  const [row]=await inventory(root)
  assert.equal(row.choices,undefined)
  assert.equal(row.actor,"buyer")
  assert.match(explanation(row,true),/shelf space/)
  assert.doesNotMatch(explanation({...row,actorMetadata:undefined},true),/shelf space|supplier|36 units/)
  assert.equal(row.scenarioMetadata?.label,"Oakland")
  assert.equal(score(row,"shelfCoverage",row.scores!.shelfCoverage),"100%")
  assert.equal(selectRuns([row],new URLSearchParams("q=Oakland"),"shelfCoverage").length,1)
  assert.deepEqual(openingFacts(restored.snapshots[0].visible,row.worldMetadata?.opening).map(f=>f.value),["2","14"])
  const app=await dashboard(root,0,undefined,{project:"tests/consumer/bookshop.ts"})
  const viewer=await dashboard(root)
  const clean=async()=>{await viewer.close();await app.close()}
  try {
    const post=(url:string,actor:string)=>fetch(url+"/api/fork",{method:"POST",headers:{"Content-Type":"application/json",Origin:url},
      body:JSON.stringify({id,tick:2,actor})})
    for (const {url} of [viewer,app]) {
      const code=await (await fetch(url+"/dashboard.js")).text()
      assert.doesNotMatch(code,/Largest order|SupplierReplied|Kiosk|Bookshop|Qwen|PlannerHurried/)
      const [summary]=await (await fetch(url+"/api/runs")).json() as typeof row[]
      assert.deepEqual(summary.choices?.map(c=>c.id),url===app.url?["buyer","idle"]:undefined)
      assert.ok(!("config" in summary || "given" in summary || "actorConfig" in summary))
    }
    assert.equal((await post(viewer.url,"idle")).status,403)
    assert.equal((await post(app.url,"greedy")).status,400)
    const response=await post(app.url,"idle")
    assert.equal(response.status,201)
    const child=await readBundle(root,(await response.json() as {id:string}).id)
    assert.equal(child.episode.parent?.id,id)
    assert.equal(child.scores.final.shelfCoverage,8/14)
    assert.equal(child.episode.actorMetadata,undefined)
    assert.deepEqual(child.episode.scenario.metadata,plan.data.metadata)
  } finally { await clean() }
})
