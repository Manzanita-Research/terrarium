// Create disposable UI failure cases. Never mutate a measured recording.
import { mkdir, mkdtemp, unlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { markRunning, readBundle, saveBundle } from "../../packages/store/index.ts"

export async function mixedCases(dir: string) {
  const loss=await readBundle("fixtures/runs","run-91f6868cf8300ba6af2269aa")
  const control=await readBundle("fixtures/runs","run-a869168738c5e62d7439b30c")
  await saveBundle(dir,loss)
  await saveBundle(dir,control)
  for (const id of ["incomplete","failed","unknown","damaged","limited","coarse"]) {
    const copy=structuredClone(loss)
    copy.episode.id=id
    if (id==="incomplete") {
      copy.episode.scenario={...copy.episode.scenario,seed:2}
      await markRunning(dir,copy.episode)
      continue
    }
    if (id==="failed" || id==="limited") {
      copy.episode.scenario={...copy.episode.scenario,seed:id==="failed"?3:4}
      copy.episode.ticks=3
      copy.episode.status=id
      copy.episode.reason=id==="failed"?"actor-error":"wall-time"
      if(id==="failed") copy.episode.failure={stage:"actor",tag:"ProviderError",tick:4,step:18}
      copy.episode.turns=copy.episode.turns.slice(0,4)
      copy.episode.turns[3].boundary="partial"
      copy.inputs=copy.inputs.filter(t=>t.tick<4)
      copy.events=copy.events.filter(t=>t.tick<4)
      copy.snapshots=copy.snapshots.slice(0,4)
      copy.scores.curve=copy.scores.curve.slice(0,4)
      copy.scores.final=copy.snapshots[3].scores
      copy.trace=copy.trace.slice(0,id==="failed"?18:19)
      const end=copy.trace.at(-1)!
      end.outcome=id==="failed"?"provider-error":"interrupted"
      end.output=null
      delete end.provider
      delete end.usage
    }
    if(id==="coarse") {
      copy.episode.scenario={...copy.episode.scenario,seed:5}
      delete copy.trace[12].observation
    }
    await saveBundle(dir,copy)
    if(id==="damaged") await unlink(join(dir,id,"snapshots","1.json"))
    if(id==="unknown") await writeFile(join(dir,id,"manifest.json"),'{"schema":99}')
  }
}

if (import.meta.main) {
  await mkdir(".test-artifacts",{recursive:true})
  const dir=await mkdtemp(".test-artifacts/dashboard-states-")
  await mixedCases(dir)
  console.log(dir)
}
