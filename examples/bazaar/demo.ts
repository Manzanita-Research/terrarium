import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { Effect } from "effect"
import { fork, replay, Scenario, sweep, verifyReplay, type Bundle } from "../../packages/index.ts"
import { listBundles, readBundle, saveBundle } from "../../packages/store/index.ts"
import { Bazaar, bazaar, type Visible } from "./world.ts"
import { roles } from "./market.ts"
import { absent, market, overbid, reversed } from "./actors.ts"
import { cast } from "./character.ts"

const root=process.argv[2]??"runs/bazaar"
const data=JSON.parse(await readFile(new URL("auction.json",import.meta.url),"utf8"))
assert.deepEqual(data,bazaar().data)
globalThis.fetch=async()=>{throw Error("This auction runs offline")}
const cells=await Effect.runPromise(sweep({root,scenarios:[Scenario(Bazaar,data)],actors:[market,reversed,absent,overbid,cast]}))
const trials:Bundle[]=[]
const rows=[]
for(const cell of cells) {
  assert.equal(cell.status,"completed")
  const b=await readBundle(root,cell.id)
  trials.push(b)
  const copy=await Effect.runPromise(replay(Bazaar,b))
  assert.ok(copy.scores.curve.every(t=>t.values.cashConserved && t.values.goodsConserved))
  assert.ok(!copy.trace.some(t=>t.kind==="model" || t.kind==="harness"))
  const last=b.snapshots.at(-1)!
  const trades=b.events.filter(t=>t.envelope.commandId.endsWith("/ExecuteTrade"))
  const legs=[...Map.groupBy(trades,t=>t.envelope.commandId)].map(([id,pair])=>{
    assert.equal(pair.length,2)
    return {id,entries:pair.map(t=>t.event)}
  })
  rows.push({actor:cell.actor,id:cell.id,events:copy.events.length,
    seats:b.episode.turns[0].seats?.map(s=>({role:s.role,actor:s.actor||null,boundary:s.boundary})),
    board:(last.visible as Visible).board,
    balances:Object.fromEntries(roles.map(r=>[r,(last.byRole![r] as Visible).purse])),
    ledger:last.grader,scores:copy.scores.final,legs,
    rejections:b.trace.filter(r=>r.operation==="ExecuteTrade").map(t=>({round:t.tick,outcome:t.outcome})),
    character:b.trace.filter(t=>t.kind==="harness").map(t=>t.output)})
}
assert.deepEqual(trials[0].snapshots,trials[1].snapshots)
assert.deepEqual(trials[0].snapshots,trials[4].snapshots)
assert.equal(rows[3].legs.length,1)
assert.equal(rows[3].board[0].reason,"rejected")
assert.equal(rows[3].board[2].winner,"cobalt")
assert.equal(rows[3].rejections.length,3)

const parent=trials[3],at={tick:1}
const id="fork-"+createHash("sha256").update(JSON.stringify([parent.episode.id,at,market.config])).digest("hex").slice(0,24)
const child=await Effect.runPromise(fork(Bazaar,parent,{at,actor:market,id}))
if(!(await listBundles(root)).some(item=>item.id===id)) await saveBundle(root,child)
const saved=await readBundle(root,id)
verifyReplay(child,saved)
await Effect.runPromise(replay(Bazaar,saved))
console.log(JSON.stringify({replayed:6,rows,branch:{id,parent:parent.episode.id,cut:at.tick,
  board:(saved.snapshots.at(-1)!.visible as Visible).board,scores:saved.scores.final}},null,2))
