import { display } from "./display.ts"
import type { Bundle, Snapshot } from "../runner/types.ts"
import { at, dayName, fields } from "./cursor.ts"
import { forSeat, type Inspection, type ReadAt } from "./inspect.ts"
import { diff, fieldLabel, fieldValue } from "./evidence.ts"
import { icon, jsonBlock, more, number, operation, set, words, type H, type Params } from "./ui.ts"

function book(h:H,p:Params,data:unknown,key:string,world:Bundle["episode"]) {
  const custom=display(world.world)?.read?.(h,p,data,key)
  if(custom) return custom
  const entries=Array.isArray(data) ? Object.entries(data) : Object.entries(fields(data))
  if(!entries.length) return jsonBlock(h,data)
  return h.div.children(h.dl.class("book").children(entries.map(([name,value])=>
    h.div.children(h.dt.attr("title",name).children(Array.isArray(data)?"Item "+(Number(name)+1):fieldLabel(name)),
      h.dd(fieldValue(world,name,value))))),
    more(h,p,key,"Full view",data))
}

function readAt(h:H,p:Params,r:ReadAt,day:string,world:Bundle["episode"]) {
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
  const day=dayName(b.episode.world,b.episode.unitMs)
  const tab=p.get("state") ?? (info?"reads":"role")
  const current=info?.after ?? (!info?close:undefined)
  const state=(name:string,label:string)=>h.button.class(name===tab && "on").attr("aria-pressed",name===tab?"true":"false")
    .on("click",set(p,{state:name})).children(label)
  const actor=info?.row.actor
  const priorTurn=info && b.episode.turns.findLast(t=>t.tick<info.row.tick && (t.seats?
    t.seats.some(s=>s.role===info.row.role && s.actor===info.row.actor && s.boundary!=="absent"):
    t.actor===info.row.actor && t.role===info.row.role))
  const last=priorTurn && forSeat(b.snapshots.find(s=>s.tick===priorTurn.tick-1),info.row.role)
  const didRead=info && info.reads.length>0
  const system=info?.row.kind==="system" && b.episode.turnMode==="simultaneous"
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
        system && h.p.class("note").children("This is a settlement command. Select an actor’s step to see their observations."),
        !oracle && !system && !didRead && h.p.class("note").children("No accepted reads recorded for this actor by this decision."),
        info?.reads.map(r=>readAt(h,p,r,day,b.episode)),
        didRead && h.p.class("note").children("Last successful reads for "+(info?.row.role ?? actor)+". "+
          (info.model ? "Only reads available before the model replied are shown." : ""))),
      tab==="role" && system && h.p.class("note").children("No actor controls the settlement command."),
      tab==="role" && !system && h.div.class("knowledge").children(
        h.p.class("note").children(b.episode.turnMode==="simultaneous"?
          "Available to "+words(info?.row.role??b.episode.role)+". Check Actor reads to see which views the actor used.":
          "Available through the role. The actor may have skipped these views."),
        current && h.h4(stateLabel!),
        current && Object.entries(fields(current.visible)).map(([k,v])=>h.div.class("observed").children(
          h.strong(fieldLabel(k)),book(h,p,v,"role"+k,b.episode))),
        current && !Object.keys(fields(current.visible)).length && jsonBlock(h,current.visible),
        !current && h.p.class("note").children("No prior state available."),
        info && last && info.before && h.div.class("changes").children(h.h4("Since the previous turn"),
          h.p.class("note").children(day+" "+(last.tick+1)+" opening → before step "+info.row.step+
            (info.before.eventCount===info.row.eventStart ? "" : " · Tick-level approximation")),
          diff(h,last.visible,info.before.visible,b.episode))),
      tab==="grader" && h.div.class("knowledge").children(
        h.p.class("private").children(icon(h,"lock",14),"Private · Hidden from the actor"),
        current ? h.div.children(h.h4(stateLabel!),jsonBlock(h,current.grader)) :
          h.p.class("note").children("Grader state unavailable."),
        close && h.div.children(h.h4("Settled scores · "+day+" "+close.tick),jsonBlock(h,close.scores)))))
}
