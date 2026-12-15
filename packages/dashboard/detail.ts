import { setup, scenarioName } from "./guide.ts"
import { display } from "./display.ts"
import type { Bundle, Trace } from "../runner/types.ts"
import { type Run } from "./data.ts"
import { at, cursor, dayName, jumpTargets, rejected, rejectedWrite } from "./cursor.ts"
import { inspect } from "./inspect.ts"
import { judges } from "./judges.ts"
import { checks } from "./checks.ts"
import { timeline } from "./timeline.ts"
import { evidence } from "./evidence.ts"
import { forkBar } from "./fork.ts"
import { knowledge } from "./knowledge.ts"
import { cost, duration, icon, operation, listUrl, more, number, score, actorName, shortId, status, words, type H, type Params } from "./ui.ts"

const kind = (r:Trace) => r.kind==="read" ? "eye" : r.kind==="model" ? "sparkle" :
  r.kind==="oracle" ? "text" : r.operation==="EndTurn" ? "stop" : "tool"
function trace(h:H,p:Params,b:Bundle,tick:number,row?:Trace) {
  const rows=b.trace.filter(t=>t.tick===tick)
  const day=dayName(b.episode.world,b.episode.unitMs)
  const jump=jumpTargets(b)
  const seats=b.episode.turns.find(t=>t.tick===tick)?.seats
  const passes=seats?.filter(s=>s.boundary==="absent")
  function quick(t:Trace|undefined, label:string, name:"chart"|"alert"|"text") {
    return t && h.button.class("jump",t.step===row?.step && "here")
      .on("click",at(p,t)).children(icon(h,name,14),label,h.span(day+" "+t.tick))
  }
  return h.section.class("panel trace").children(h.div.class("section-head").children(
    h.h2("Decision trace"),h.span.class("hint").children(day+" "+tick)),
    h.div.class("steps").children(rows.length ? rows.flatMap((t,i)=>[
      ...(seats && rows[i-1]?.role!==t.role?[h.div.class("seat-label").children(
        t.kind==="system"?"Settlement":words(t.role),h.span(words(t.actor)))]:[]),
      h.button.class("step",row?.step===t.step && "selected", rejected(t) && "failed")
        .attrs({"aria-pressed":row?.step===t.step ? "true" : "false", title:t.operation+" · "+t.outcome})
        .on("click",at(p,t)).children(
          h.span.class("index").children(String(t.step)), icon(h,kind(t),15),
          h.span.class("op").children(operation(t)),rejected(t) ? icon(h,"alert",15) :
            t.kind==="oracle" ? h.i.class("flag oracle") : row?.step===t.step && icon(h,"right",14))])
      : h.p.class("note").children(tick===0?"Starting state":"No calls recorded for this tick.")),
    passes && passes.length>0 && h.p.class("seat-pass").children("Absent · "+passes.map(r=>words(r.role)).join(", ")),
    (jump.highlight || jump.rejection || jump.oracle) && h.div.class("jumps").children(h.h4("Jump to"),
      jump.highlight && quick(jump.highlight.row,jump.highlight.label,"chart"),
      quick(jump.rejection,"First rejection","alert"), quick(jump.oracle,"First oracle","text")))
}

function header(h:H,p:Params,r:Run,b:Bundle) {
  const {episode:e}=b
  const plugin=display(e.world)
  const failed=b.trace.find(t=>t.step===e.failure?.step && t.tick===e.failure?.tick)
  const rejectedWrites=b.trace.filter(rejectedWrite).length
  const primary=e.graders[0]?.name
  const stat=(name:string,value:string,negative=false)=>h.div.children(h.dt(name),h.dd.class(negative && "bad").children(value))
  const day=dayName(e.world,e.unitMs)
  return h.div.class("episode-head").children(
    h.div.class("breadcrumbs").children(h.a.attr("href",listUrl(p)).children("Runs"),icon(h,"right",13),
      h.span(scenarioName(r)),icon(h,"right",13),h.code.attr("title",r.id).children(shortId(r.id))),
    h.div.class("page-head").children(
      h.div.class("episode-title").children(h.div.class("title-row").children(h.h1.attr("title",e.actor).children(actorName(r)), status(h,r)),
        h.p("Seed "+r.seed+" · Epoch "+r.epoch+" · "+e.ticks+" of "+e.scenario.budget.ticks+" "+day.toLowerCase()+"s · "+
          duration(e.durationMs)+(!r.reason || plugin?.reasonInStatus?.(r.reason)?"": " · "+words(r.reason)))),
      h.dl.class("end-stats").children(
        primary && stat("Final "+words(primary).toLowerCase(),score(e,primary,Object.hasOwn(b.scores.final,primary)?b.scores.final[primary]:undefined)),
        plugin?.stats?.(b).map(item=>stat(item.label,item.value,item.negative)),
        stat(rejectedWrites?"Actor rejections":"Rejections",number(r.rejections)),
        rejectedWrites>0 && stat("System rejections",number(rejectedWrites),true))),
    (e.status==="failed" || e.status==="abandoned" || e.status==="limited") &&
      h.div.class("warning").children(icon(h,"alert"),"Last settled "+day.toLowerCase()+" "+e.ticks+". "+
        (e.failure ? words(e.failure.stage)+" failed at "+day.toLowerCase()+" "+e.failure.tick+" · "+e.failure.tag : words(e.reason)),
        failed && h.button.class("clear").on("click",at(p,failed)).children("Inspect step "+failed.step)))
}

function policy(h:H,p:Params,b:Bundle) {
  const results=checks(b)
  if (!results.length) return
  const day=dayName(b.episode.world,b.episode.unitMs)
  return h.section.class("panel check-panel").children(
    h.div.class("check-title").children(h.h2("Final checks"), h.span.children(icon(h,"lock",13),"Private grader")),
    results.map(item=>{
      const {tick,step,passed}=item
      const label=passed===undefined?"Unknown":passed?"Pass":"Fail"
      const where=[tick!==undefined?day+" "+tick:null,item.operation,step?"Step "+step:null].filter(Boolean).join(" · ")
      const trigger=step!==undefined ? b.trace.find(t=>t.step===step):undefined
      return h.div.class("check-result",passed===false&&"breach").children(
        h.div.children(h.span.class(passed===false?"bad":passed?"good":"hint").children(
          icon(h,passed===false?"alert":passed?"check":"time",14),label),h.strong(words(item.name))),
        item.message && h.p(item.message),
        tick!==undefined && h.button.class("check-jump").on("click",at(p,trigger,tick)).children(where,icon(h,"right",13)))
    }))
}

function footer(h:H,r:Run,b:Bundle) {
  const usage=(label:string,data:Run["agent"])=> h.div.children(h.strong(label),
    h.span(number(data?.calls)+" calls · "+(data?.tokens == null ? "Unknown tokens" : number(data.tokens)+" tokens")+
      " · "+cost(data?.usd)+(data?.estimated?" estimated":"")))
  return h.footer.class("provenance").children(
    h.div.children(h.strong(r.world+" v"+r.version),h.span(b.episode.actor)),
    usage("Actor",r.agent),usage("World",r.worldSpend),
    h.div.children(h.strong("Recorded episode"),h.code(r.id)))
}

export function detail(h:H,p:Params,r:Run|undefined,b?:Bundle) {
  if (!r || !b) return h.section.class("panel empty").children(icon(h,"alert",28), h.h1(r ? words(r.status)+" record":"Run unavailable"),
    h.p(r?.error ?? (r?.status==="incomplete" ? "This run has a start marker and no final bundle yet." :
      "This run could not be opened. Check the record and refresh.")),
    h.code(p.get("run") ?? ""), h.p(h.a.class("clear").attr("href",listUrl(p)).children("Back to runs")))
  const {row,tick,missing}=cursor(b,p)
  const current = row && inspect(b,row.step)
  const close=b.snapshots.find(s=>s.tick===tick)
  const index=row ? b.trace.indexOf(row) : b.trace.findLastIndex(x=>x.tick<tick)
  const previous=b.trace[row ? index-1:index], next=b.trace[index+1]
  const move=(target:Trace|undefined,forward=false)=>
    h.button.class("square").disabled(!target)
      .attrs({"aria-label":forward?"Next step":"Previous step",title:forward?"Next step (→)":"Previous step (←)"})
      .attr("data-move",forward?"next":"previous").on("click",at(p,target)).children(icon(h,forward?"right":"left"))
  return h.article.class("detail").children(header(h,p,r,b), setup(h,p,r,b), forkBar(h,p,b,tick,r),
    b.episode.harness && h.div.class("panel harness-report").children(
      h.div.class("session-meta").children(icon(h,"tool"),
        h.strong("MCP · "+(b.episode.harness.protocol.negotiated??"Unconfirmed")),
        h.span(words(b.episode.harness.mode)+(b.episode.harness.version ? " · v"+b.episode.harness.version : "")),
        h.span(number(b.episode.harness.forwarded)+" calls forwarded"),
        h.span(number(b.episode.harness.denials?.length)+" permission denials"),
        h.span("Actor API rate · "+cost(r.agent?.usd)),
        h.span("Client estimate · "+cost(r.reportedUsd))),
      more(h,p,"harness","Client, tools and usage",b.episode.harness)),
    missing && h.div.class("warning").children("Step unavailable. Showing the closest recorded turn."),
    timeline(h,p,b,tick), judges(h,p,b), policy(h,p,b),
    h.div.class("inspection").children(trace(h,p,b,tick,row),
      h.section.class("panel decision").children(h.div.class("section-head").children(
        h.h2(row ? "Step "+row.step+" of "+b.trace.length : dayName(r.world!,r.unitMs)+" "+tick),
        h.div.class("stepper").children(move(previous),move(next,true))),
        current ? evidence(h,p,b,current) : h.div.class("inset").children(h.p("No recorded step."))),
      knowledge(h,p,b,close,current)), footer(h,r,b))
}
