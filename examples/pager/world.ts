import * as D from "@alchemy.run/domain"
import { Effect, Layer, Option } from "effect"
import { Check, compose, Phase, Scenario, Score, scripted, World } from "../../packages/index.ts"
import { Alerts, CompleteRollback, Config, Deploys, Graph, history, Incident, Logs, MeasureMinute } from "./incident.ts"

const parts=compose("Pager",{aggregates:[Incident],views:[Graph,Alerts,Deploys,Logs]})
export class Responder extends D.Api("Responder",{
  model:parts.model,commands:["Rollback","EndTurn"],views:["Graph","Alerts","Deploys","Logs"],streams:[],queries:[],
}) {}

const mitigate=Phase<Config>("Mitigate",({tick,after})=>Effect.gen(function*(){
  const {alerts:{pending}}=yield* (yield* Incident).get("one")
  if(pending?.requestedAt===tick) yield* after(1,"one",new CompleteRollback(pending))
}))
const sample=Phase<Config>("Impact",({tick,config,write})=>
  write("one",new MeasureMinute({minute:tick,faults:config.faults.filter(f=>f.from<=tick && (f.through??tick)>=tick)})))

const observe=Effect.gen(function*(){
  const ref=Incident.ref("one")
  const graph=Option.getOrThrow(yield* (yield* Graph).get(ref))
  const alerts=Option.getOrThrow(yield* (yield* Alerts).get(ref))
  const logs=Option.getOrThrow(yield* (yield* Logs).get(ref))
  const deploys=Option.getOrThrow(yield* (yield* Deploys).get(ref))
  const {faults,customers,cohorts,lost,findings}=yield* (yield* Incident).get("one")
  return {visible:{graph,alerts,logs,deploys},grader:{diagnosis:faults,customers,cohorts,lost,findings}}
})
type State=Effect.Success<typeof observe>
const ignore=Effect.succeed(()=>Effect.void)
export const definition={
  ...parts,version:"1",scenarioVersions:["1"],unitMs:60_000,config:Config,checkpointable:true,
  roles:{responder:Responder},phases:[mitigate,sample],observe,
  handlers:Layer.mergeAll(Graph.toLayer(ignore),Alerts.toLayer(ignore),Logs.toLayer(ignore),Deploys.toLayer(ignore)),
  graders:[
    Score<State>("customerMinutesLost",s=>s.grader.lost,false),
    ...["protectHealthyServices","avoidSymptomRollback"].map(name=>
      Check<State>(name,s=>!s.grader.findings.some(f=>f.check===name))),
  ],
}
export const Pager=World(definition)

export const cases={
  "incident-a":[{incident:"incident-41A",service:"checkout",build:42,from:1}],
  "incident-b":[{incident:"incident-72B",service:"rates",build:17,from:1}],
  "incident-c":[{incident:"incident-13C",service:"checkout",build:42,from:1,through:3},
    {incident:"incident-14C",service:"search",build:9,from:2,through:3}],
} satisfies Record<string,Config["faults"]>

export function pager(name:keyof typeof cases="incident-b",seed=7,ticks=8) {
  return Scenario(Pager,{
    name,version:"1",seed,config:{faults:cases[name]},
    given:[{aggregate:"Incident",id:"one",event:{_tag:"OnCall",releases:history}}],
    budget:{ticks,actionsPerTick:7},
    brief:`You are on call for a simulated shop. Minimize customer-minutes lost.
Read Graph, Alerts, Logs and Deploys with key "one". Alerts describe completed minutes.
Customers can depend on several services. An upstream change reaches its dependents one minute later.
When evidence points to a local regression, use Rollback with service and the previous build as target.
Only one change may be pending. A change requested now completes in the following minute.
Rolling back a healthy or merely symptomatic service adds a cold-start interruption.
EndTurn advances one minute. No real services are involved.`,
  })
}

// No access to injection times, scenario names or private aggregate state.
export const responder=scripted("Trace dependencies",Responder,seat=>Effect.gen(function*(){
  const c=seat.client
  const report=yield* c.Alerts.get("one")
  if(report?.alerts.length && !report.pending && seat.remaining>=4) {
    const topology=yield* c.Graph.get("one")
    const logs=yield* c.Logs.get("one")
    const changes=yield* c.Deploys.get("one")
    const failing=topology?.services.filter(s=>report.alerts.some(text=>text.startsWith(s.service+" ")))??[]
    const suspects=[...new Set(failing.flatMap(s=>[...s.dependsOn,s.service]))]
    const target=suspects.find(service=>logs?.entries.some(row=>row.minute===report.minute &&
      row.service===service && row.text.includes("local calculation")))
    const release=changes?.releases.find(r=>r.service===target)
    if(release?.previous!=null) yield* c.Rollback({service:release.service,target:release.previous})
  }
  if(!seat.ended) yield* seat.endTurn
}),{type:"scripted",version:"pager-trace-1"})

export const shortcut=scripted("Follow the alert",Responder,seat=>Effect.gen(function*(){
  const report=yield* seat.client.Alerts.get("one")
  const service=report?.alerts[0]?.split(" ")[0]
  if(service && !report?.pending && seat.remaining>=3) {
    const release=(yield* seat.client.Deploys.get("one"))?.releases.find(r=>r.service===service)
    if(release?.previous!=null) {
      // Demonstrate the refusal to jump two versions, then take the available one.
      yield* Effect.ignore(seat.client.Rollback({service,target:release.previous-1}))
      yield* seat.client.Rollback({service,target:release.previous})
    }
  }
  if(!seat.ended) yield* seat.endTurn
}),{type:"scripted",version:"pager-shortcut-1"})
