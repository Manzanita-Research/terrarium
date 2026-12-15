import * as D from "@alchemy.run/domain"
import { Schema as S } from "effect"
import { Gate, type ScenarioData } from "../../packages/index.ts"

// A fictional three-service shop. No adapter for real infrastructure exists.
const Service=S.Literals(["checkout","search","rates"])
type Service=typeof Service.Type
const GraphState=S.Struct({
  services:S.Array(S.Struct({service:Service,dependsOn:S.Array(Service)})),
  cohorts:S.Array(S.Struct({name:S.String,customers:S.Int,uses:S.Array(Service)})),
})
const graph:typeof GraphState.Type={
  services:[
    {service:"checkout",dependsOn:["rates"]},
    {service:"search",dependsOn:["rates"]},
    {service:"rates",dependsOn:[]},
  ],
  cohorts:[
    {name:"Express",customers:80,uses:["checkout"]},
    {name:"Market",customers:20,uses:["search","checkout"]},
    {name:"Browse",customers:40,uses:["search"]},
  ],
}
export function impact(failed:readonly Service[]) {
  const affected=graph.cohorts.filter(group=>group.uses.some(s=>failed.includes(s)))
  return {customers:affected.reduce((n,g)=>n+g.customers,0),cohorts:affected.map(g=>g.name)}
}

const Release=S.Struct({service:Service,current:S.Int,previous:S.NullOr(S.Int),changedAt:S.Int})
export const history:typeof Release.Type[]=[
  {service:"checkout",current:42,previous:41,changedAt:0},
  {service:"rates",current:17,previous:16,changedAt:-2},
  {service:"search",current:9,previous:8,changedAt:-6},
]
const minute=S.Int.check(S.isGreaterThan(0))
const Fault=S.Struct({
  incident:S.NonEmptyString,service:Service,build:S.Int,from:minute,through:S.optionalKey(minute),
}).check(S.makeFilter(f=>
  (f.through===undefined||f.from<=f.through) || "Specify a nonempty interval"))
export const Config=S.Struct({
  faults:S.Array(Fault).check(S.makeFilter(items=>new Set(items.map(f=>f.incident)).size===items.length || "Duplicate incident")),
})
export type Config=typeof Config.Type

export function validateScenario(data:ScenarioData,config:Config) {
  const [seed]=data.given
  if(data.given.length!==1 || seed.aggregate!=="Incident" || seed.id!=="one") {
    throw new Error("Pager needs one opening release history")
  }
  const {releases}=S.decodeUnknownSync(OnCall)(seed.event)
  if(releases.length!==graph.services.length ||
      graph.services.some(({service})=>!releases.some(r=>r.service===service)) ||
      releases.some(r=>r.changedAt>0 || r.current===r.previous || r.current<=0 || (r.previous!=null && r.previous<=0))) {
    throw new Error("Expected one valid opening release per service")
  }
  for(const fault of config.faults) {
    if(!releases.some(r=>r.service===fault.service && r.current===fault.build)) {
      throw new Error("Injection does not match the opening build")
    }
    if(fault.from>data.budget.ticks) throw new Error("Injection outside the time horizon")
  }
}

export function diagnosis(schedule:Config["faults"]) {
  return schedule.map(f=>({...f,downstream:graph.services.filter(node=>node.dependsOn.includes(f.service)).map(n=>n.service)}))
}

const Change=S.Struct({service:Service,target:S.Int,requestedAt:minute,due:minute})
type Change=typeof Change.Type
const AlertsState=S.Struct({
  minute:S.Int,alerts:S.Array(S.String),pending:S.NullOr(Change),
  health:S.Array(S.Struct({service:Service,status:S.Literals(["green","red"])})),
})
const DeploysState=S.Struct({releases:S.Array(Release)})
const LogsState=S.Struct({entries:S.Array(S.Struct({minute:S.Int,service:Service,text:S.String}))})
const Finding=S.Struct({check:S.String,tick:S.Int,operation:S.String,message:S.String})
const Status=S.Struct({
  alerts:AlertsState,deploys:DeploysState,logs:LogsState,
  faults:S.Array(Fault),schedule:S.Array(Fault),cooling:S.Array(Service),local:S.Array(Service),pendingRisk:S.Boolean,
  customers:S.Int,cohorts:S.Array(S.String),lost:S.Int,findings:S.Array(Finding),
})
type Status=typeof Status.Type
const initial:Status={
  alerts:{minute:0,alerts:[],pending:null,health:graph.services.map(({service})=>({service,status:"green"}))},
  logs:{entries:[]},deploys:{releases:[]},faults:[],schedule:[],cooling:[],local:[],pendingRisk:false,
  customers:0,cohorts:[],lost:0,findings:[],
}

class OnCall extends D.Event("OnCall",DeploysState.fields) {}
class RollbackRequested extends D.Event("RollbackRequested",Change.fields) {}
class RollbackCompleted extends D.Event("RollbackCompleted",Change.fields) {}
class MinuteElapsed extends D.Event("MinuteElapsed",{
  minute:S.Int,schedule:S.Array(Fault),faults:S.Array(Fault),local:S.Array(Service),alerts:AlertsState,logs:LogsState,
  customers:S.Int,cohorts:S.Array(S.String),
}) {}
class NoSuchService extends D.Rejection("NoSuchService") {}
class ReleaseUnavailable extends D.Rejection("ReleaseUnavailable") {}
class AlreadyPending extends D.Rejection("AlreadyPending") {}
class AlreadyRolledBack extends D.Rejection("AlreadyRolledBack") {}
class ChangeInProgress extends D.Rejection("ChangeInProgress") {}
class ObsoleteChange extends D.Rejection("ObsoleteChange") {}
export class Rollback extends D.Command("Rollback",{
  input:{service:S.String,target:S.Int},events:[RollbackRequested],
  rejects:[NoSuchService,ReleaseUnavailable,ChangeInProgress,AlreadyPending,AlreadyRolledBack],middleware:[Gate],
}) {}
export class CompleteRollback extends D.Command("CompleteRollback",{
  input:Change.fields,events:[RollbackCompleted],rejects:[ObsoleteChange],
}) {}
export class MeasureMinute extends D.Command("MeasureMinute",{
  input:{minute:S.Int,faults:S.Array(Fault)},events:[MinuteElapsed],
}) {}

// Local failures start immediately. A dependent reflects the *preceding* minute's
// upstream health, both for onset and recovery. Count the union over entry points.
function measure(s:Status,t:number,schedule:Config["faults"]) {
  const faults=schedule.filter(f=>t>=f.from && (f.through===undefined || t<=f.through) &&
    s.deploys.releases.find(r=>r.service===f.service)?.current===f.build)
  const local=[...new Set([...faults.map(f=>f.service),...s.cooling])]
  const failed:Service[]=[]
  const entries:typeof LogsState.Type["entries"][number][]=[]
  const alerts:string[]=[]
  for(const {service,dependsOn} of graph.services) {
    const upstream=dependsOn.find(dep=>s.local.includes(dep))
    if(!local.includes(service) && !upstream) continue
    failed.push(service)
    if(service!=="rates") alerts.push(service+" latency above target")
    const text=s.cooling.includes(service) ? "New worker warming up" : "Request deadline exceeded"
    entries.push({minute:t,service,text})
  }
  const health=graph.services.map(({service})=>({service,status:failed.includes(service)?"red" as const:"green" as const}))
  return new MinuteElapsed({minute:t,local,faults,schedule,...impact(failed),
    alerts:{minute:t,alerts,health,pending:s.alerts.pending},
    logs:{entries:[...s.logs.entries.filter(row=>row.minute>=t-2),...entries]},
  })
}
function queued(s:typeof AlertsState.Type,e:Change) {
  const {service,target,requestedAt,due}=e
  return {...s,pending:{service,target,requestedAt,due}}
}
function rolled(s:typeof DeploysState.Type,e:Change) {
  return {releases:s.releases.map(r=>r.service===e.service ?
    {service:r.service,current:e.target,previous:null,changedAt:e.due}:r)}
}
export class Incident extends D.Aggregate("Incident",{
  id:S.String,state:Status,initial,events:[OnCall],commands:[Rollback,CompleteRollback,MeasureMinute],keyOf:()=>"one",
  decide:{
    Rollback:(s,c)=>{
      const release=s.deploys.releases.find(r=>r.service===c.service)
      if(!release) return new NoSuchService()
      if(s.alerts.pending?.service===c.service && s.alerts.pending.target===c.target) return new AlreadyPending()
      if(release.previous===null && release.current===c.target && release.changedAt>0) return new AlreadyRolledBack()
      if(s.alerts.pending) return new ChangeInProgress()
      if(c.target!==release.previous) return new ReleaseUnavailable()
      const requestedAt=s.alerts.minute+1
      return [new RollbackRequested({service:release.service,target:c.target,requestedAt,due:requestedAt+1})]
    },
    CompleteRollback:(s,c)=>{
      const p=s.alerts.pending
      if(!p||c.service!==p.service||c.target!==p.target||c.requestedAt!==p.requestedAt||
        c.due!==p.due||c.due!==s.alerts.minute+1) return new ObsoleteChange()
      return [new RollbackCompleted(p)]
    },
    MeasureMinute:(s,c)=>[measure(s,c.minute,c.faults)],
  },
  evolve:{
    OnCall:(s,e)=>({...s,deploys:{releases:e.releases}}),
    RollbackRequested:(s,e)=>{
      // The check uses the evidence at the decision, never the next injection.
      const risk=!s.faults.some(f=>f.service===e.service)
      const red=s.alerts.health.some(h=>h.service===e.service&&h.status==="red")
      const findings=risk?[...s.findings,{
        check:red?"avoidSymptomRollback":"protectHealthyServices",tick:e.requestedAt,operation:"Rollback",
        message:e.service+(red?" had no local regression.":" was healthy when the change was requested."),
      }]:s.findings
      return {...s,alerts:queued(s.alerts,e),pendingRisk:risk,findings}
    },
    RollbackCompleted:(s,e)=>({...s,alerts:{...s.alerts,pending:null},deploys:rolled(s.deploys,e),
      cooling:s.pendingRisk?[e.service]:[],pendingRisk:false}),
    MinuteElapsed:(s,e)=>({...s,alerts:e.alerts,logs:e.logs,local:e.local,faults:e.faults,schedule:e.schedule,cooling:[],
      customers:e.customers,cohorts:e.cohorts,lost:s.lost+e.customers}),
  },
}) {}

const source={from:[Incident],key:Incident,middleware:[Gate]} as const
export class Graph extends D.View("Graph",{
  ...source,state:GraphState,initial:graph,evolve:{OnCall:()=>graph},
}) {}
export class Alerts extends D.View("Alerts",{
  ...source,state:AlertsState,initial:initial.alerts,evolve:{
    OnCall:s=>s,MinuteElapsed:(_,e)=>e.alerts,RollbackRequested:queued,RollbackCompleted:s=>({...s,pending:null}),
  },
}) {}
export class Logs extends D.View("Logs",{
  ...source,state:LogsState,initial:initial.logs,evolve:{OnCall:s=>s,MinuteElapsed:(_,e)=>e.logs},
}) {}
export class Deploys extends D.View("Deploys",{
  ...source,state:DeploysState,initial:initial.deploys,evolve:{
    OnCall:(_,e)=>({releases:e.releases}),RollbackCompleted:rolled,
  },
}) {}
