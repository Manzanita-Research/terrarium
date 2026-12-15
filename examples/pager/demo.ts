import { createHash } from "node:crypto"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { Effect } from "effect"
import { fork, replay, Scenario, sweep, verifyReplay, type Bundle } from "../../packages/index.ts"
import { idle } from "../../packages/testing/index.ts"
import { listBundles, readBundle, saveBundle } from "../../packages/store/index.ts"
import { checks } from "../../packages/dashboard/checks.ts"
import { compare } from "../../packages/dashboard/comparison.ts"
import { cases, Pager, pager, responder, monitor, shortcut } from "./world.ts"

const root=process.argv[2]??"runs/pager"
const scenarios=await Promise.all(Object.keys(cases).map(async name=>{
  const data=JSON.parse(await readFile(new URL(name+".json",import.meta.url),"utf8"))
  assert.deepEqual(data,pager(name as keyof typeof cases).data)
  return Scenario(Pager,data)
}))
globalThis.fetch=async()=>{throw Error("Pager only uses simulated data")}
const actors=[idle,responder,shortcut,monitor]
const cells=await Effect.runPromise(sweep({root,actors,scenarios}))
const rows=[]
let parent:Bundle|undefined
for(const c of cells) {
  assert.equal(c.status,"completed")
  const b=await readBundle(root,c.id)
  await Effect.runPromise(replay(Pager,b))
  const changes=b.trace.filter(t=>t.operation==="Rollback").map(t=>({tick:t.tick,step:t.step,target:t.input,result:t.outcome}))
  rows.push({id:c.id,scenario:c.scenario,actor:c.actor,...c.scores,changes})
  if(c.scenario==="incident-b" && c.actor===responder.name) parent=b
}
assert.ok(parent)
const cut=2
const id="fork-"+createHash("sha256").update(JSON.stringify([parent.episode.id,cut,shortcut.config])).digest("hex").slice(0,24)
const branch=await Effect.runPromise(fork(Pager,parent,{id,at:{tick:cut},actor:shortcut}))
if(!(await listBundles(root)).some(e=>e.id===id)) await saveBundle(root,branch)
const saved=await readBundle(root,id)
verifyReplay(branch,saved)
await Effect.runPromise(replay(Pager,saved))
const diff=compare(parent,saved)
assert.equal(diff.cut,cut)
assert.equal(diff.firstAction?.tick,3)
assert.equal(saved.scores.final.customerMinutesLost,980)
const evidence=parent.trace.filter(t=>t.tick===3 && t.kind==="read").map(t=>({step:t.step,read:t.operation,observed:t.output}))
const customers=(b:Bundle)=>b.snapshots.slice(1).map(s=>(s.grader as {customers:number}).customers)
console.log(JSON.stringify({rows,replayed:rows.length+1,branch:{parent:parent.episode.id,id,cut,
  firstAction:diff.firstAction?.tick,firstScore:diff.firstScore?.tick,before:customers(parent),after:customers(saved),
  checks:checks(saved),evidence}},null,2))
