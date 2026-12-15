import type { Bundle, Snapshot } from "../runner/types.ts"
import { at, dayName, fields } from "./cursor.ts"
import { type Inspection, type ReadAt } from "./inspect.ts"
import { diff } from "./evidence.ts"
import { icon, jsonBlock, more, number, operation, score, set, words, type H, type Params } from "./ui.ts"

function pagerRead(h:H,p:Params,data:unknown,key:string) {
  const info=fields(data)
  const items=(k:string)=>Array.isArray(info[k]) ? info[k].map(fields) : []
  const line=(left:string,right:string)=>h.div.children(h.dt(left),h.dd(right))
  const readings=[
    ...items("health").map(r=>line(String(r.service),r.status==="red"?"Degraded":"Healthy")),
    ...items("services").map(r=>line(String(r.service),Array.isArray(r.dependsOn) && r.dependsOn.length?
      "Uses "+r.dependsOn.join(", "):"Independent")),
    ...items("releases").map(r=>line(String(r.service),
      (r.previous==null?"":"v"+r.previous+" → ")+"v"+r.current+" · Minute "+r.changedAt)),
    ...items("entries").reverse().map(r=>line(r.minute+" · "+r.service,String(r.text))),
  ]
  if(!readings.length) return jsonBlock(h,data)
  return h.div.children(
    Array.isArray(info.alerts) && info.alerts.map(a=>h.p.class("signal").children(String(a))),
    h.dl.class("book pager-book").children(readings),more(h,p,key,"Full view",data))
}

function book(h:H,p:Params,data:unknown,key:string,world:string) {
  if(world==="Pager") return pagerRead(h,p,data,key)
  const values=fields(data)
  if (values.cashCents===undefined) return jsonBlock(h,data)
  const names:Record<string,string>={cashCents:"Cash",machineUnits:"In machine",stockOnHand:"In storage",
    pendingStock:"Pending delivery",priceCents:"Price",unitsSold:"Units sold",dailyFeeCents:"Daily fee"}
  return h.div.children(h.dl.class("book").children(Object.keys(names).filter(k=>typeof values[k]==="number")
    .map(k=>h.div.children(h.dt(names[k]),h.dd(score("",k,Number(values[k])))))),
    more(h,p,key,"Full view",data))
}

function readAt(h:H,p:Params,r:ReadAt,day:string,world:string) {
  const age = r.ageTicks > 0 ? number(r.ageTicks)+" "+day.toLowerCase()+(r.ageTicks===1?"":"s")+" old" :
    r.ageEvents ? number(r.ageEvents)+" event"+(r.ageEvents===1?"":"s")+" old" : "Current"
  return h.div.class("observed").children(
    h.div.class("subhead").children(h.button.class("read-link").on("click",at(p,r.row)).children(
      operation(r.row)+" · Step "+r.row.step,icon(h,"right",13)),
      h.span.class(age==="Current"?"good":"stale").children(icon(h,"time",13),age)),
    h.p.class("note").children(day+" "+r.row.tick+" · Journal position "+r.row.viewVersion+
      (r.row.input==null ? "":" · Key "+JSON.stringify(r.row.input))),
    book(h,p,r.row.output,"read"+r.row.step,world))
}

export function knowledge(h:H,p:Params,b:Bundle,close?:Snapshot,info?:Inspection) {
  const day=dayName(b.episode.world)
  const tab=p.get("state") ?? (info?"reads":"role")
  const current=info?.after ?? (!info?close:undefined)
  const state=(name:string,label:string)=>h.button.class(name===tab && "on").attr("aria-pressed",name===tab?"true":"false")
    .on("click",set(p,{state:name})).children(label)
  const actor=info?.row.actor
  const priorTurn=info && b.episode.turns.findLast(t=>t.tick<info.row.tick && t.actor===info.row.actor && t.role===info.row.role)
  const last=priorTurn && b.snapshots.find(s=>s.tick===priorTurn.tick-1)
  const didRead=info && info.reads.length>0
  const oracle=info?.row.kind==="oracle" ? info.row : undefined
  const source=oracle?.source && b.trace.find(t=>t.commandId===oracle.source?.commandId && t.outcome==="accepted")
  const question=fields(oracle?.input).input
  const stateLabel=current && ("precision" in current && current.precision==="step" ?
    "After step "+info?.row.step : "Snapshot · "+day+" "+current.tick+(info?" · Tick-level approximation":""))
  return h.section.class("panel world").children(
    h.div.class("section-head").children(h.h2("World state"),icon(h,"eye",17)),
    h.div.class("inset").children(
      h.div.class("segments").children(state("reads",oracle?"Oracle input":"Actor reads"),state("role","Role state"),state("grader","Grader")),
      tab==="reads" && h.div.class("knowledge").children(
        oracle && h.div.class("observed").children(
          source && h.button.class("read-link").on("click",at(p,source)).children(operation(source)+" · Step "+source.step,icon(h,"right",13)),
          h.p.class("note").children("Input sent to "+oracle.operation+" · "+day+" "+oracle.tick),
          jsonBlock(h,question)),
        !oracle && !didRead && h.p.class("note").children("No accepted reads recorded for this actor by this decision."),
        info?.reads.map(r=>readAt(h,p,r,day,b.episode.world)),
        didRead && h.p.class("note").children("Last successful reads for "+(info?.row.role ?? actor)+". "+
          (info.model ? "Only reads available before the model replied are shown." : ""))),
      tab==="role" && h.div.class("knowledge").children(
        h.p.class("note").children("Available through the role. The actor may have skipped these views."),
        current && h.h4(stateLabel!),
        current && Object.entries(fields(current.visible)).map(([k,v])=>h.div.class("observed").children(
          h.strong(words(k)),book(h,p,v,"role"+k,b.episode.world))),
        current && !Object.keys(fields(current.visible)).length && jsonBlock(h,current.visible),
        !current && h.p.class("note").children("No prior state available."),
        info && last && info.before && h.div.class("changes").children(h.h4("Since the previous turn"),
          h.p.class("note").children(day+" "+(last.tick+1)+" opening → before step "+info.row.step+
            (info.before.eventCount===info.row.eventStart ? "" : " · Tick-level approximation")),
          diff(h,last.visible,info.before.visible))),
      tab==="grader" && h.div.class("knowledge").children(
        h.p.class("private").children(icon(h,"lock",14),"Private · Hidden from the actor"),
        current ? h.div.children(h.h4(stateLabel!),jsonBlock(h,current.grader)) :
          h.p.class("note").children("Grader state unavailable."),
        close && h.div.children(h.h4("Settled scores · "+day+" "+close.tick),jsonBlock(h,close.scores)))))
}
