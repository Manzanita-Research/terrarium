import { Effect } from "effect"
import { cellId, replay, run, metrics } from "../../packages/index.ts"
import { readBundle, listBundles, saveBundle } from "../../packages/store/index.ts"
import { LocalModels } from "../../packages/local/runtime.ts"
import { localPrices } from "../../packages/local/catalog.ts"
import { careful } from "./actors.ts"
import { corpus } from "./corpus.ts"
import { recordedVoices, localVoices } from "./local.ts"

const root=process.argv[3]??"runs/dialogue"
const pool=new LocalModels(process.argv[2])
const stop=new AbortController()
const cancel=()=>stop.abort()
process.once("SIGINT",cancel)
process.once("SIGTERM",cancel)
try {
  const plan=recordedVoices(corpus()[2])
  const oracles={providers:localVoices(pool),mode:"record" as const}
  const id=cellId(plan,careful,1,oracles)
  if(!(await listBundles(root)).some(item=>item.id===id)) {
    const b=await Effect.runPromise(run(plan,careful,{oracles,id}),{signal:stop.signal})
    await saveBundle(root,b)
  }
  const bundle=await readBundle(root,id)
  await pool.close()
  globalThis.fetch=async()=>{throw Error("Playback is offline")}
  const playback=await Effect.runPromise(replay(plan.world,bundle))
  const costs=metrics(bundle,localPrices)
  console.log(JSON.stringify({id,reason:bundle.episode.reason,scores:bundle.scores.final,
    voices:bundle.trace.filter(t=>t.kind==="oracle").map(t=>({name:t.operation,tick:t.tick,due:t.landsAt,
      status:t.outcome,output:t.output,usage:t.usage})),
    worldCalls:costs.world.calls,actorCalls:costs.actor.calls,worldUsd:costs.world.usd,
    replayedEvents:playback.events.length,playbackCalls:metrics(playback).world.calls},null,2))
}finally{
  process.off("SIGINT",cancel)
  process.off("SIGTERM",cancel)
  await pool.close()
}
