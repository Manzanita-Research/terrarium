import { display } from "./display.ts"
import type { Bundle, Fact, Trace } from "../runner/types.ts"
import { isRejection } from "../runner/metrics.ts"
import { changes, type Inspection } from "./inspect.ts"
import { at, dayName, fields } from "./cursor.ts"
import { duration, icon, more, operation, score, set, words, type H, type Params } from "./ui.ts"

// Arbitrary payload keys describe data, not grades. Keep their units and
// render booleans literally unless the world supplies presentation metadata.
export const fieldLabel=(key:string)=>key.replace(/([a-z0-9])([A-Z])/g,"$1 $2").replace(/[_-]+/g," ").toLowerCase()
  .trim().replace(/^./,s=>s.toUpperCase()) || JSON.stringify(key)

const numeric=new Intl.NumberFormat("en-US",{maximumSignificantDigits:17})
type Owner = string | Bundle["episode"]
const worldName = (owner:Owner) => typeof owner==="string" ? owner : owner.world
export function fieldValue(world:Owner,path:string,value:unknown,depth=0):string {
  if(typeof value==="number") {
    const name=path.split(".").at(-1)!
    const formats=(typeof world==="string"?undefined:world.worldMetadata?.formats) ?? display(worldName(world))?.formats
    return formats && Object.hasOwn(formats,name) ? score(world,name,value) : numeric.format(value)
  }
  if(typeof value==="string") return value || '""'
  if(value && typeof value==="object") {
    const items=Object.entries(value)
    if(items.length && depth>=2) return items.length+(Array.isArray(value)?" item":" field")+(items.length===1?"":"s")
    if(items.length) {
      const preview=items.slice(0,4).map(([key,v])=>
        (Array.isArray(value)?"":fieldLabel(key)+" = ")+fieldValue(world,key,v,depth+1))
      if(items.length>4) preview.push("+"+(items.length-4)+" more")
      return preview.join(" · ")
    }
  }
  return JSON.stringify(value) ?? "—"
}

function summary(world:Owner,data:unknown) {
  const entries=Object.entries(fields(data))
  return entries.length ? entries.map(([k,v])=>fieldLabel(k)+" = "+fieldValue(world,k,v)).join(" · ") :
    fieldValue(world,"",data)
}

function eventName(fact:Fact) {
  const tag=fields(fact.event)._tag
  return typeof tag==="string" ? tag : fact.envelope.stream
}
export function diff(h:H,before:unknown,after:unknown,world:Owner="") {
  const plugin=display(worldName(world))
  const value=(path:string,v:unknown)=>plugin?.change?.(path,v) ??
    (v && typeof v==="object" ? JSON.stringify(v) : fieldValue(world,path,v))
  const rows=changes(before,after)
  if(!rows.length) return h.p.class("note").children("No changes recorded.")
  return h.div.class("diff").children(rows.map(({path,before,after})=>
    h.div.children(h.span.class("diff-name").attr("title",path).children(plugin?.changeLabel?.(path) ?? fieldLabel(path)),
      h.span.class("was").children(value(path,before)), icon(h,"arrow",14), h.strong(value(path,after)))))
}
function facts(h:H,p:Params,values:Fact[],group:string,day:string) {
  return values.map(f=>{
    const key=group+"-"+f.envelope.stream+"-"+f.envelope.seq
    const active=p.get("event")===key
    return h.div.class("event").children(h.button.class("event-toggle").attr("aria-expanded",active?"true":"false")
      .on("click",set(p,{event:active?null:key})).children(icon(h,active?"more":"right",14),
        h.strong(eventName(f)), h.span(f.envelope.stream+" #"+f.envelope.seq), h.span(day+" "+f.tick)),
      active && h.pre.class("json").children(JSON.stringify(f,null,2)))
  })
}
function oracle(h:H,p:Params,t:Trace,day:string,world:Owner) {
  const input=fields(t.input)
  const label=t.pendingAtEnd?"Pending at end":t.expired?"Expired":t.landsAt?"Arrival · "+day+" "+t.landsAt:words(t.outcome)
  return h.div.class("oracle-text").children(
    h.div.class("subhead").children(h.h4("Oracle · "+t.operation),h.span(label)),
    display(worldName(world))?.oracle?.(h,t.output) ?? h.p(summary(world,t.output)),
    typeof input.model==="string" && h.p.class("note").children(input.model+" · "+(t.mode ?? "recorded")+
      " · Attempt "+String(t.attempt ?? 1)+" · "+duration(t.durationMs)),
    more(h,p,"prompt"+t.step,"Prompt and request",t.input),
    more(h,p,"answer"+t.step,"Output and usage",{output:t.output,usage:t.usage,source:t.source,requestId:t.requestId}),
    t.provider !== undefined && more(h,p,"wire"+t.step,"Original exchange",t.provider))
}
function settlement(h:H,p:Params,b:Bundle,info:Inspection) {
  const {row,previous,close}=info
  const grade=b.episode.graders.find(g=>g.role===row.role)??b.episode.graders[0]
  const name=grade?.name
  if (!close) return h.p.class("note").children("This tick did not settle.")
  const today=b.events.slice(previous?.eventCount ?? 0,close.eventCount)
  const from=previous?.scores[name], to=close.scores[name]
  const delta=typeof from==="number" && typeof to==="number" ? to-from : undefined
  const improves=(delta??0) * (grade?.higherIsBetter===false?-1:1)
  return h.div.class("settlement",improves<0 && grade?.higherIsBetter===false && "loss").children(
    h.div.class("subhead").children(h.h4(dayName(b.episode.world,b.episode.unitMs)+" "+row.tick+" close"),
      delta!==undefined && h.strong.class(improves<0?"bad":improves>0?"good":"").children(
        (delta>0?"+":"")+score(b.episode,name,delta)+" "+words(name).toLowerCase())),
    display(b.episode.world)?.settlement?.(h,close.visible??b.snapshots.find(s=>s.tick===row.tick)?.visible,today),
    more(h,p,"close","All settlement events",today.filter(f=>!b.trace.some(r=>r.kind==="action" && r.commandId===f.envelope.commandId))))
}
export function evidence(h:H,p:Params,b:Bundle,info:Inspection) {
  const {row,model,text,direct,reactions,before,after}=info
  const day=dayName(b.episode.world,b.episode.unitMs), rejected=isRejection(row)
  const exact=before?.eventCount===row.eventStart && after?.eventCount===row.eventCount && after?.precision==="step"
  const plugin=display(b.episode.world)
  const related=info.oracles.filter(t=>t.step!==row.step)
  const accepted=row.outcome==="accepted" || row.outcome==="playback"
  const traceType=row.kind==="action"?"Tool input":row.kind==="read"?"View key":"Request"
  const read=row.kind==="read"
  const input=(read || row.kind==="action") && (plugin?.command?.(row.operation,row.input) ?? summary(b.episode,row.input))
  return h.div.class("inset evidence").children(
    b.episode.turnMode && h.p.class("seat-context").children(
      row.kind==="system"?"Settlement":words(row.role)+" · "+words(row.actor)),
    h.div.class("tool-name").children(h.h3(operation(row)),h.span.class("status",!accepted && "rejected")
      .children(icon(h,accepted?"check":"alert",14),row.outcome==="accepted"?"Accepted":row.outcome)),
    (read || row.kind==="action") && h.div.class("tool-input").children(h.span(traceType),h.code(input)),
    row.kind==="action" && plugin?.effects?.(h,p,b,info,exact),
    row.kind==="oracle" && oracle(h,p,row,day,b.episode),
    row.kind==="action" && accepted && before && after && exact && diff(h,before.visible,after.visible,b.episode),
    row.kind==="action" && accepted && !exact &&
      h.p.class("note").children("Tick-level approximation only. No step-level change available."),
    (read || row.kind==="harness" || row.kind==="summary" || row.kind==="system") &&
      h.pre.class("json").children(JSON.stringify(row.output,null,2)),
    (row.kind==="action" || row.kind==="oracle") &&
      h.div.class("events").children(h.h4("Resulting events"),
        !direct.length && h.p.class("note").children(rejected ? "Rejected · No event was committed." :
          row.expired ? "No validated answer." : "No direct event recorded."),
        facts(h,p,direct,"direct",day),
        reactions.length>0 && h.h4("Linked reactions"), facts(h,p,reactions,"reaction",day)),
    related.map(t=>h.button.class("to-oracle").on("click",at(p,t)).children(icon(h,"text",14),
      t.operation+" · Step "+t.step+(t.landsAt?" · "+day+" "+t.landsAt:""),icon(h,"right",14))),
    settlement(h,p,b,info),
    model && text && h.div.class("returned").children(h.h4("Model output · Step "+model.step),h.pre(text)),
    model && more(h,p,"provider","Model exchange",model.provider ?? {input:model.input,output:model.output}),
    more(h,p,"command","Recorded "+row.kind,{ input:row.input, output:row.output, durationMs:row.timing==="unknown"?null:row.durationMs, timing:row.timing,
      operation:row.operation,commandId:row.commandId, callId:row.callId, outcome:row.outcome, usage:row.usage }))
}
