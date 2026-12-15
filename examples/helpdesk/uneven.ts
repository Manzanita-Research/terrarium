import assert from "node:assert/strict"
import { Effect } from "effect"
import { cellId, reliability, run, replay, type Actor, type Trial } from "../../packages/index.ts"
import { listBundles, readBundle, saveBundle } from "../../packages/store/index.ts"
import { careful, polite } from "./actors.ts"
import { corpus } from "./corpus.ts"
import { Helpdesk } from "./world.ts"
import { stubs } from "./voices.ts"

// A fixed sequence of scripted mistakes for checking the estimator and UI.
// Only the second attempt omits the edit. Scores always come from the world.
const schedule=[careful,polite,careful,careful]
const config={type:"scripted",fixture:true,schedule:schedule.map(a=>a.config??null)}
const root=process.argv[2]??"runs/uneven"
const prior=new Set((await listBundles(root)).map(item=>item.id))
const oracles={mode:"stub" as const,providers:stubs}
const tasks=corpus()
const trials:Trial[]=[]
for(const [plan,epochs] of [[tasks[0],4],[tasks[2],2]] as const) {
  for(let epoch=1;epoch<=epochs;epoch++) {
    const actor:Actor={...schedule[epoch-1],name:"Reliability fixture",config}
    const id=cellId(plan,actor,epoch,oracles)
    if(!prior.has(id)) await saveBundle(root,await Effect.runPromise(run(plan,actor,{epoch,id,oracles})))
    const b=await readBundle(root,id)
    const copy=await Effect.runPromise(replay(Helpdesk,b))
    trials.push({task:plan.data.name,epoch,status:b.episode.status,success:copy.scores.final.success===1})
  }
}
const report=reliability(trials)
assert.deepEqual(report.tasks.map(t=>[t.successes,t.trials]),[[3,4],[1,2]])
assert.deepEqual(report.results.map(t=>[t.value,t.eligible]),[[.625,2],[.25,2],[0,1],[null,0]])
console.log(JSON.stringify({fixture:true,report},null,2))
