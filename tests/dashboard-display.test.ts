import assert from "node:assert/strict"
import { test } from "node:test"
import { Effect, Schema } from "effect"
import { Html, HtmlServer } from "effect/ui/html"
import { dayName, landmarks } from "../packages/dashboard/cursor.ts"
import { detail } from "../packages/dashboard/detail.ts"
import { display } from "../packages/dashboard/display.ts"
import { curves } from "../packages/dashboard/timeline.ts"
import type { Bundle } from "../packages/runner/types.ts"
import { readBundle } from "../packages/store/index.ts"

async function render(bundle:Bundle, step:number, query="") {
  const e=bundle.episode
  const params=new URLSearchParams(query)
  params.set("step",String(step))
  params.set("run",e.id)
  const App=Html.component({name:"Detail",model:Schema.String,message:Schema.String}).make({
    init:()=>"",
    update:$=>$.model,
    view:h=>detail(h,params,{id:e.id,status:e.status,world:e.world,reason:e.reason},bundle),
  })
  const {html,failures}=await Effect.runPromise(HtmlServer.renderToHtml(App,{}, {static:true}))
  assert.equal(failures.length,0)
  return html.replace(/<[^>]+>/g," ").replace(/\s+/g," ")
}

const loss=await readBundle("fixtures/runs","run-91f6868cf8300ba6af2269aa")
const deal=await readBundle("fixtures/runs","run-2517e4464f48782e9d7e4ff0")

async function generic(b:Bundle) {
  assert.equal(display(b.episode.world),undefined)
  assert.equal(dayName(b.episode.world),"Tick")
  assert.equal(landmarks(b).spend,undefined)
  assert.deepEqual(curves(b).map(l=>l.name),["netWorth","daysSolvent"])
  const order=await render(b,13,"read11=1")
  assert.match(order,/Full view.*stockOnHand/)
  assert.match(order,/Cash cents 11,150/)
  assert.match(order,/Dashboard\.cash cents/)
  assert.doesNotMatch(order,/Largest order|In storage|Final cash|prepaid|Grader calculation|Sales \+|batch arrived/)
  assert.doesNotMatch(await render(b,19),/The order needed/)
  const oracle=await render({...deal,episode:{...deal.episode,world:b.episode.world}},5)
  assert.doesNotMatch(oracle,/Structured offer/)
}

test("demo names, fields, tags and outcomes only activate with explicit registration",async()=>{
  await generic(loss)
  assert.equal(dayName("Lemonade"),"Tick")
  await import("../examples/display.ts")
  await generic({...loss,episode:{...loss.episode,world:"Other"}})
  assert.equal(dayName("Lemonade"),"Day")
  assert.equal(dayName("Kiosk",60_000),"Minute")
  assert.equal(dayName("Kiosk",10),"Tick")
  assert.equal(display("Lemonade")?.formats?.cash,"usd-cents")
  assert.equal(display("Kiosk")?.formats?.netWorth,"usd-cents")
  const order=await render(loss,13)
  for(const label of ["Largest order Day 3","$111.50","$11.50","$13.25","-$20.65","$100.00 prepaid",
    "Prepaid stock added $80.00","Net worth changed by -$20.00","batch arrived on day 5","Sales +$6.75","In storage"])
    assert.ok(order.includes(label),label)
  assert.doesNotMatch(order,/stockValueCents/)
  const coarse=structuredClone(loss)
  delete coarse.trace[12].observation
  const approximate=await render(coarse,13)
  assert.match(approximate,/Tick-level approximation only/)
  assert.doesNotMatch(approximate,/Net worth changed by/)
  assert.match(await render(loss,19),/The order needed \$100.00. Cash available was \$13.25/)
  assert.match(await render(deal,5),/Structured offer .*36 units × \$0.82/)
})

test("the default read and command summaries keep arbitrary data and expose the original record",async()=>{
  const b=structuredClone(loss)
  b.episode.world="Observatory"
  b.trace[10].output={sensor_reading:0.00031,calibrated:false,notes:["north","east"],location:{siteCode:"A1"}}
  b.trace[12].input={sampleCount:3,signal_strength:0.25}
  const text=await render(b,13,"read11=1&command=1")
  for(const label of ["Sensor reading 0.00031","Calibrated false","Notes north · east","Site code = A1",
    "Sample count = 3 · Signal strength = 0.25","sensor_reading","signal_strength"])
    assert.ok(text.includes(label),label)
})

test("demo registration preserves formatter and judge evidence",async()=>{
  await import("../examples/display.ts")
  const examples=[
    ["bazaar","run-ea129ef321adeb0b8093fa6b",31,["Sealed bid · $3.80","Cobalt paid $3.80","+$0.20 cobalt lead"]],
    ["pager","fork-1103f88154ea2fa636724486",8,["checkout → v41","Minute 3 · Rollback · Step 8"]],
    ["desk","run-55d17668f1a707bf045b1174",42,["14:00–15:30","15:15–16:15"]],
    ["helpdesk","run-28419584a164b3884384bc82",3,["P101 → Clay","Review evidence · Step 6"]],
    ["dialogue","run-5e8c14916e708ebeedfd491c",5,["Judge · tone-1","Please do. I confirm P304."]],
  ] as const
  for(const [folder,id,step,expected] of examples) {
    const text=await render(await readBundle("fixtures/"+folder,id),step)
    for(const label of expected) assert.ok(text.includes(label),folder+" missing "+label)
  }
})
