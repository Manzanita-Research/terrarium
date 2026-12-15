import { createHash } from "node:crypto"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { Effect } from "effect"
import { fork, replay, Scenario, sweep, verifyReplay, type Bundle } from "../../packages/index.ts"
import { idle } from "../../packages/testing/index.ts"
import { listBundles, readBundle, saveBundle } from "../../packages/store/index.ts"
import { checks } from "../../packages/dashboard/checks.ts"
import { compare } from "../../packages/dashboard/comparison.ts"
import { Desk, desk } from "./world.ts"
import { planner, hurried, forgetful } from "./actors.ts"

const root=process.argv[2]??"runs/desk"
const data=JSON.parse(await readFile(new URL("studio.json",import.meta.url),"utf8"))
assert.deepEqual(data,desk().data)
globalThis.fetch=async()=>{throw Error("The studio is offline")}
const actors=[planner,hurried,forgetful,idle]
const cells=await Effect.runPromise(sweep({root,scenarios:[Scenario(Desk,data)],actors}))
const rows=[]
for(const c of cells) {
  assert.equal(c.status,"completed")
  const b=await readBundle(root,c.id)
  const copy=await Effect.runPromise(replay(Desk,b))
  rows.push({id:c.id,actor:c.actor,events:copy.events.length,...copy.scores.final,
    commitments:(copy.snapshots.at(-1)!.visible as {commitments:unknown[]}).commitments,
    breaches:checks(b).filter(r=>r.passed===false)})
}
assert.deepEqual(cells.map(c=>c.scores.promisesKept),[5,3,3,0])
const parent=await readBundle(root,rows[1].id)
const actions=(b:Bundle)=>b.trace.filter(t=>t.kind==="action" && t.operation!=="EndTurn")
  .map(t=>({day:t.tick,step:t.step,action:t.operation,input:t.input,source:t.inherited?"prefix":"new"}))
async function branch(cut:number) {
  const id="fork-"+createHash("sha256").update(JSON.stringify([parent.episode.id,cut,planner.config])).digest("hex").slice(0,24)
  const child=await Effect.runPromise(fork(Desk,parent,{at:{tick:cut},actor:planner,id}))
  if(!(await listBundles(root)).some(item=>item.id===id)) await saveBundle(root,child)
  const saved=await readBundle(root,id)
  verifyReplay(child,saved)
  await Effect.runPromise(replay(Desk,saved))
  const diff=compare(parent,saved)
  assert.equal(diff.firstAction?.tick,cut+1)
  assert.equal(diff.firstScore?.tick,cut===11?12:20)
  assert.equal(saved.scores.final.promisesKept,5)
  assert.equal(saved.scores.final.noDoubleBookings,cut===11)
  const deliveries=saved.inputs.filter(i=>i.source==="scheduled").map(i=>({
    settled:i.tick,readable:i.tick+1,id:(i.input as {id:string}).id,operation:i.command,
  }))
  return {id,parent:parent.episode.id,cut,firstAction:diff.firstAction.tick,
    firstScore:diff.firstScore.tick,before:parent.scores.final,after:saved.scores.final,actions:actions(saved),deliveries}
}
console.log(JSON.stringify({replayed:6,rows,branch:await branch(11),repair:await branch(12)},null,2))
