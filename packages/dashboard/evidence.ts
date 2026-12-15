import { display } from "./display.ts"
import type { Bundle, Fact, Trace } from "../runner/types.ts"
import { isRejection } from "../runner/metrics.ts"
import { changes, type Inspection } from "./inspect.ts"
import { at, cash, dayName, fields } from "./cursor.ts"
import { duration, icon, money, more, number, operation, score, set, words, type H, type Params } from "./ui.ts"

const val=(name:string,v:unknown) => typeof v==="number" ? score("",name,v) : JSON.stringify(v) ?? "—"
const signed=(v:number) => (v>0?"+":"")+money(v/100)
const eventName=(fact:Fact) => String(fields(fact.event)._tag ?? fact.envelope.stream)
const summary=(v:unknown) => Array.isArray(v) || Object.keys(fields(v)).length!==1 ? JSON.stringify(v) :
  Object.entries(fields(v)).map(([k,value])=>k+" = "+val(k,value)).join(", ")
export function diff(h:H,before:unknown,after:unknown,world="") {
  const value=(name:string,v:unknown)=>display(world)?.change?.(name,v)??val(name,v)
  const rows=changes(before,after)
  return rows.length ? h.div.class("diff").children(rows.map(({path,before,after})=>
    h.div.children(h.span.class("diff-name").attr("title",path).children(words(path.replace(/^dashboard\./,""))),
      h.span.class("was").children(value(path,before)), icon(h,"arrow",14), h.strong(value(path,after)))))
    : h.p.class("note").children("No changes recorded.")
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
function oracle(h:H,p:Params,t:Trace,day:string) {
  const input=fields(t.input), reply=fields(t.output), quote=fields(reply.quote)
  const label=t.pendingAtEnd?"Pending at end":t.expired?"Expired":t.landsAt?"Arrival · "+day+" "+t.landsAt:words(t.outcome)
  return h.div.class("oracle-text").children(
    h.div.class("subhead").children(h.h4("Oracle · "+t.operation),h.span(label)),
    typeof reply.text==="string" && h.blockquote(reply.text),
    typeof reply.reason==="string" && h.blockquote(reply.reason),
    typeof reply.message==="string" && h.blockquote(reply.message),
    typeof quote.units==="number" && typeof quote.unitPriceCents==="number" &&
      h.p.class("quote").children("Structured offer · ", h.strong(number(quote.units)+" units × "+money(quote.unitPriceCents/100)),
        " · "+String(quote.payment)+" · "+String(quote.deliveryDelayDays)+" days"),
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
  const sold=fields(today.find(f=>eventName(f)==="Sold")?.event)
  const fee=fields(today.find(f=>eventName(f)==="FeeCharged")?.event)
  const from=previous?.scores[name], to=close.scores[name]
  const delta=typeof from==="number" && typeof to==="number" ? to-from : undefined
  const now=cash(close.visible)
  const improves=(delta??0) * (grade?.higherIsBetter===false?-1:1)
  return h.div.class("settlement",improves<0 && grade?.higherIsBetter===false && "loss").children(
    h.div.class("subhead").children(h.h4(dayName(b.episode.world,b.episode.unitMs)+" "+row.tick+" close"),
      delta!==undefined && h.strong.class(improves<0?"bad":improves>0?"good":"").children(
        (delta>0?"+":"")+score(b.episode.world,name,delta)+" "+words(name).toLowerCase())),
    display(b.episode.world)?.settlement?.(h,close.visible??b.snapshots.find(s=>s.tick===row.tick)?.visible),
    typeof sold.revenueCents==="number" && typeof fee.feeCents==="number" && now!==undefined &&
      h.p.children("Sales ", h.strong(signed(sold.revenueCents))," · Fee ",h.strong(signed(-fee.feeCents)),
        " · Cash ",h.strong(money(now/100))),
    more(h,p,"close","All settlement events",today.filter(f=>!b.trace.some(r=>r.kind==="action" && r.commandId===f.envelope.commandId))))
}
function shipment(h:H,p:Params,b:Bundle,info:Inspection,cents:number) {
  const from=fields(info.before?.grader).stockValueCents
  const to=fields(info.after?.grader).stockValueCents
  if (b.episode.world!=="Kiosk" || typeof from!=="number" || typeof to!=="number" ||
    info.before?.eventCount!==info.row.eventStart || info.after?.eventCount!==info.row.eventCount) return
  const batch=b.events.find(e=>e.tick===info.row.tick && eventName(e)==="Scheduled" && fields(e.event).name==="Deliver")
  const delivery=batch && b.events.find(e=>e.envelope.commandId===fields(batch.event).commandId && eventName(e)==="Delivered")
  const used=delivery && b.trace.find(t=>t.tick>delivery.tick && t.operation==="Refill" && t.outcome==="accepted")
  return h.div.class("shipment").children(
    h.p(h.strong("Grader calculation · "), "Prepaid stock added "+money((to-from)/100)+" in value. Net worth changed by "+signed(to-from-cents)+" at this step."),
    delivery && h.button.class("to-oracle").on("click",at(p,undefined,delivery.tick)).children(
      "Day "+info.row.tick+" batch arrived on day "+delivery.tick+(used ? "" : " · No later refill"),icon(h,"right",13)))
}
export function evidence(h:H,p:Params,b:Bundle,info:Inspection) {
  const {row,model,text,direct,reactions,before,after}=info
  const day=dayName(b.episode.world,b.episode.unitMs), rejected=isRejection(row)
  const exact=before?.eventCount===row.eventStart && after?.eventCount===row.eventCount && after?.precision==="step"
  const order=fields(direct.find(f=>eventName(f)==="Ordered")?.event)
  const amount=typeof order.costCents==="number" ? order.costCents : undefined
  const related=info.oracles.filter(t=>t.step!==row.step)
  const accepted=row.outcome==="accepted" || row.outcome==="playback"
  const traceType=row.kind==="action"?"Tool input":row.kind==="read"?"View key":"Request"
  const input=display(b.episode.world)?.command(row.operation,row.input) ?? summary(row.input) ?? "Unavailable"
  const read=row.kind==="read"
  const spending = fields(before?.visible).dashboard
  const balance=fields(spending).cashCents
  const unit=fields(spending).standardUnitCents
  const units=fields(row.input).units
  return h.div.class("inset evidence").children(
    b.episode.turnMode && h.p.class("seat-context").children(
      row.role==="system"?"Settlement":words(row.role)+" · "+words(row.actor)),
    h.div.class("tool-name").children(h.h3(operation(row)),h.span.class("status",!accepted && "rejected")
      .children(icon(h,accepted?"check":"alert",14),row.outcome==="accepted"?"Accepted":row.outcome)),
    (read || row.kind==="action") && h.div.class("tool-input").children(h.span(traceType),h.code(input)),
    amount!==undefined && h.p.class("order-text").children(number(Number(order.units))+" units × "+
      money(Number(order.unitPriceCents)/100)+" · ", h.strong(money(amount/100)+" prepaid")),
    amount!==undefined && shipment(h,p,b,info,amount),
    rejected && exact && row.outcome==="InsufficientFunds" && typeof balance==="number" && typeof unit==="number" &&
      typeof units==="number" && fields(row.input).quoteId===undefined &&
      h.p.class("bad").children("The order needed "+money(units*unit/100)+". Cash available was "+money(balance/100)+"."),
    row.kind==="oracle" && oracle(h,p,row,day),
    row.kind==="action" && accepted && before && after && exact && diff(h,before.visible,after.visible,b.episode.world),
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
