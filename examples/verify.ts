import assert from "node:assert/strict"
import { readFile, readdir } from "node:fs/promises"
import { Effect } from "effect"
import { metrics, nativeReplay, replay, run, Scenario, verifyReplay, type Bundle } from "@manzanita/terrarium"
import { scanBundles } from "@manzanita/terrarium/store"
import { worldFor } from "../packages/cli/catalog.ts"
import { seller, summer } from "./lemonade/world.ts"

// A new user can verify the saved evidence without the untracked runs directory,
// an MCP client, inference weights or a hosted provider.
let requests = 0
globalThis.fetch = async () => {
  requests++
  throw Error("Network disabled while verifying recordings")
}
function offline(b: Bundle) {
  const {actor, world} = metrics(b)
  assert.equal(actor.calls,0)
  assert.equal(world.calls,0)
}

const lemonade = await Effect.runPromise(run(summer(7),seller))
offline(await Effect.runPromise(replay(worldFor("lemonade"),lemonade)))
assert.equal(lemonade.episode.ticks,30)
assert.equal(lemonade.events.length,153)
assert.equal(lemonade.scores.final.cash,53100)

interface Group {
  group: string
  episodes: number
  branches: number
  native: number
  oracles: number
  ticks: number
  events: number
}
const rows: Group[] = []
for (const group of (await readdir("fixtures",{withFileTypes:true})).filter(f=>f.isDirectory()).map(f=>f.name).sort()) {
  const recordings = await scanBundles("fixtures/"+group,(entry,bundle)=>{
    assert.ok(bundle, group+"/"+entry.id+" "+entry.status)
    return bundle
  })
  let native = 0, ticks = 0, events = 0, branches = 0, oracles = 0
  for (const bundle of recordings) {
    const e = bundle.episode
    const world = worldFor(e.world)
    try {
      offline(await Effect.runPromise(replay(world,bundle)))
      const config = e.actorConfig
      if (config && typeof config === "object" && "type" in config && config.type === "native") {
        const copy = await Effect.runPromise(run(Scenario(world,e.scenario),nativeReplay(bundle)))
        verifyReplay(bundle,copy)
        offline(copy)
        native++
      }
    } catch (error) {
      throw new Error("Replay failed in "+group+"/"+e.id,{cause:error})
    }
    ticks += e.ticks
    events += bundle.events.length
    branches += Number(!!e.parent)
    oracles += bundle.trace.filter(t=>t.kind==="oracle").length
  }
  rows.push({group,episodes:recordings.length,branches,native,oracles,ticks,events})
}
assert.equal(requests,0)
const sum = (key: Exclude<keyof Group,"group">) => rows.reduce((n,r)=>n+r[key],0)
const report = {
  lemonade:{days:lemonade.episode.ticks,cashCents:lemonade.scores.final.cash,events:lemonade.events.length},
  recordings:{episodes:sum("episodes"),branches:sum("branches"),native:sum("native"),oracles:sum("oracles"),
    ticks:sum("ticks"),events:sum("events"),requests},
  groups:rows,
}
if (!process.argv.includes("--print")) {
  const expected = JSON.parse(await readFile(new URL("../docs/recordings.json",import.meta.url),"utf8"))
  assert.deepEqual(report,expected,"The set of recordings changed. Inspect npm run verify -- --print")
}
console.log(JSON.stringify(report,null,2))
