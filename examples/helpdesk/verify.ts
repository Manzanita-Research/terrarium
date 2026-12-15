import assert from "node:assert/strict"
import { Effect } from "effect"
import { canonical, cellId, cellReliability, metrics, replay, type Cell } from "../../packages/index.ts"
import { readBundle } from "../../packages/store/index.ts"
import { careful, polite, rushed } from "./actors.ts"
import { Helpdesk } from "./world.ts"
import { corpus } from "./corpus.ts"
import { stubs } from "./voices.ts"

/** Check all planned identifiers and recorded outcomes without creating a run or client. */
export async function verify(root="fixtures/helpdesk") {
  const cells:Cell[]=[]
  const oracles={mode:"stub" as const,providers:stubs}
  const cases=corpus()
  let events=0
  let calls=0
  for(const actor of [careful,rushed,polite]) for(const plan of cases) for(let epoch=1;epoch<=4;epoch++) {
    const id=cellId(plan,actor,epoch,oracles)
    const bundle=await readBundle(root,id)
    const {episode:e,scores}=bundle
    assert.deepEqual([e.actor,e.epoch,e.status,e.reason],[actor.name,epoch,"completed","reviewed"])
    assert.equal(canonical(e.scenario),canonical(plan.data))
    assert.equal(canonical(e.actorConfig),canonical(actor.config))
    const copy=await Effect.runPromise(replay(Helpdesk,bundle))
    calls+=metrics(copy).world.calls+metrics(copy).actor.calls
    events+=copy.events.length
    cells.push({id,actor:e.actor,scenario:e.scenario.name,seed:e.scenario.seed,epoch,status:e.status,reason:e.reason,
      ticks:e.ticks,scores:scores.final,skipped:true})
  }
  assert.equal(calls,0)
  const reports=cellReliability(cells)
  assert.deepEqual(reports.map(r=>r.successes),[16,8,4])
  return {
    world:Helpdesk.name,version:Helpdesk.version,source:"Four scripted cases × three actors × four epochs with stub voices",
    trials:cells.length,replayedEvents:events,playbackCalls:calls,
    actors:reports.map(({actor,tasks,results,...outcomes})=>({actor,...outcomes,
      estimates:results.map(({k,value,eligible,total})=>({k,value,eligible,total})),
      perTask:tasks.map(({task,trials,successes})=>{
        const [name,seed]=JSON.parse(task)
        const rows=cells.filter(c=>c.scenario===name&&c.seed===seed&&c.actor===actor)
        assert.ok(rows.every(r=>canonical(r.scores)===canonical(rows[0].scores)))
        return {name,seed,trials,successes,example:rows[0].id,scores:rows[0].scores}
      }),
    })),
  }
}
if(import.meta.main) {
  globalThis.fetch=async()=>{throw Error("Verification is offline")}
  console.log(JSON.stringify(await verify(process.argv[2]),null,2))
}
