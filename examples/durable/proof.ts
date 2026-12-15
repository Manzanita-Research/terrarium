import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { replay, run, verifyReplay, type Bundle } from "../../packages/runner/index.ts"
import { digest } from "../../packages/runner/prefix.ts"
import { Kiosk } from "../kiosk/world.ts"
import { days, shipment, type Configuration } from "./case.ts"
import { compile, local } from "./local.ts"

const cases=[
  {id:"durable-almond",config:{seed:7,units:12}},
  {id:"durable-birch",config:{seed:23,units:3}},
] as const
type Trial=typeof cases[number]

// Compare what the operator actually saw, including both receipt versions.
// The controller journal intentionally contains only the accepted order.
function trajectory(b:Bundle) {
  return digest({
    inputs:b.inputs,events:b.events,snapshots:b.snapshots,scores:b.scores,
    calls:b.trace.map(({tick,role,operation,input,output,commandId,outcome})=>({tick,role,operation,input,output,commandId,outcome})),
    end:[b.episode.status,b.episode.reason],
  })
}
function audit({id,config}:Trial,b:Bundle,memory:Bundle) {
  verifyReplay(memory,b)
  assert.deepEqual(b.events,memory.events)
  for(const row of b.events) assert.equal(row.envelope.at,Kiosk.startMs+row.tick*Kiosk.unitMs)
  assert.equal(trajectory(b),trajectory(memory))
  assert.equal(b.episode.id,id)
  assert.equal(b.episode.status,"completed")
  const orders=b.trace.filter(r=>r.operation==="Order")
  assert.deepEqual(orders.map(r=>[r.tick,r.outcome,r.commandId]),[[1,"accepted","purchase"],[2,"duplicate","purchase"]])
  assert.deepEqual(orders[0].output,orders[1].output)
  assert.equal(b.inputs.filter(i=>i.command==="Order").length,1)
  const debits=b.events.filter(e=>e.envelope.commandId==="purchase")
  assert.deepEqual(debits.map(t=>t.event),[{_tag:"Ordered",units:config.units,unitPriceCents:100,costCents:config.units*100}])
  const due="due/1/Arrivals/one/Deliver"
  const rows=b.events.filter(r=>r.envelope.commandId===due || (r.event as {_tag?:string})._tag==="Delivered")
  assert.deepEqual(rows.map(r=>[r.tick,r.envelope.commandId,r.event]),[[3,due,{_tag:"Delivered",units:config.units}]])
  const checkpoints=b.episode.checkpoints!
  assert.equal(checkpoints.length,days)
  for(const cp of checkpoints) assert.deepEqual(cp.pending,cp.tick<3?
    [{due:3,commandId:due,name:"Deliver",input:{units:config.units}}]:[])
  const ledger=b.snapshots.map(s=>{
    const {dashboard:d}=s.visible as {dashboard:Record<string,number>}
    return {tick:s.tick,cashCents:d.cashCents,machine:d.machineUnits,stock:d.stockOnHand,
      pending:d.pendingStock,netWorth:s.scores.netWorth}
  })
  return {id,...config,events:b.events.length,trajectorySha256:trajectory(b),
    memory:memory.scores.final,durable:b.scores.final,orders:debits.length,deliveries:rows.length,
    attempts:orders.map(t=>({tick:t.tick,id:t.commandId,outcome:t.outcome,receipt:t.output})),
    pending:checkpoints[0].pending,landing:rows[0].tick,ledger}
}

export async function proof() {
  const memory:Bundle[]=[]
  for(const {id,config} of cases) {
    const {plan,actor}=shipment(config)
    memory.push(await Effect.runPromise(run(plan,actor,{id,checkpointEvery:1})))
  }
  const source=await compile()
  const directory=await mkdtemp(join(tmpdir(),"terrarium-kiosk-"))
  let worker=local(source,directory)
  const last=new Map<string,Bundle>()
  const boots=new Map<string,string>()
  const restarts:number[]=[]
  async function restart(after:number) {
    await worker.close()
    worker=local(source,directory)
    for(const {id} of cases) {
      const fresh=await worker.inspect(id)
      assert.notEqual(fresh.boot,boots.get(id))
      assert.deepEqual(fresh.bundle,last.get(id))
      boots.set(id,fresh.boot)
    }
    restarts.push(after)
  }
  async function step(id:string,config:Configuration,tick:number) {
    const first=worker.advance(id,config,tick)
    // The same delivery tick may arrive twice, even concurrently.
    const replies=await Promise.all(tick===3?[first,worker.advance(id,config,tick)]:[first])
    assert.equal(replies.filter(r=>!r.duplicate).length,1)
    const {bundle,boot}=replies[0]
    assert.equal(bundle.episode.ticks,tick)
    if(tick===3) assert.deepEqual(replies[1]!.bundle,bundle)
    last.set(id,bundle)
    boots.set(id,boot)
  }
  try {
    const [a,b]=cases
    await step(a.id,a.config,1)
    assert.equal((await worker.inspect(b.id)).bundle,null)
    await step(b.id,b.config,1)
    await restart(1)
    // An uncertain client retries both the entire request and, on day 2,
    // the actual Order RPC. Neither retry should advance anything twice.
    const retry=await worker.advance(a.id,a.config,1)
    assert.ok(retry.duplicate)
    assert.deepEqual(retry.bundle,last.get(a.id))
    await assert.rejects(worker.advance(a.id,b.config,2),/409 .*configuration differs/)
    await assert.rejects(worker.advance(a.id,a.config,3),/409 .*next unsettled tick/)
    assert.deepEqual((await worker.inspect(a.id)).bundle,last.get(a.id))
    for(let tick=2;tick<=days;tick++) {
      for(const {id,config} of tick%2===0?[b,a]:[a,b]) await step(id,config,tick)
      if(tick===3 || tick===days) await restart(tick)
    }
    const bundles=cases.map(t=>last.get(t.id)!)
    const rows=cases.map((trial,i)=>audit(trial,bundles[i],memory[i]))
    assert.notDeepEqual(rows[0].durable,rows[1].durable)
    for(const b of bundles) await Effect.runPromise(replay(Kiosk,b))
    return {bundles,report:{world:"Kiosk",host:"Domain.DurableObjects",backend:"workerd / SQLite",
      restartedAfterTicks:restarts,concurrentRequestsOnTick:3,rows}}
  } finally {
    try {await worker.close()} finally {await rm(directory,{force:true,recursive:true})}
  }
}
