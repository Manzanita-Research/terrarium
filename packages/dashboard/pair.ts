import type { Bundle, Trace } from "../runner/types.ts"
import { compare, type Comparison } from "./comparison.ts"
import { changes } from "./inspect.ts"
import { dayName } from "./cursor.ts"
import type { Run } from "./data.ts"
import { scenarioName } from "./guide.ts"
import { runSelect } from "./family.ts"
import { pairUrl, treeUrl } from "./fork.ts"
import { percent } from "./timeline.ts"
import { cost, duration, icon, identity, more, number, operation, picker, score, set, actorName, shortActor, shortId, status, words,
  type H, type Params } from "./ui.ts"

const colors=["#17664d","#7961b0"]
const name=(r:Run)=>actorName(r)
const view=(b:Bundle,tick:number)=>"?run="+b.episode.id+"&tick="+tick
const label=(value:unknown)=>typeof value==="string"?value:JSON.stringify(value)??"—"
function action(t:Trace,owner:Bundle["episode"]) {
  if(t.kind!=="action" || !t.input || typeof t.input!=="object" || Array.isArray(t.input)) return operation(t)
  const args=Object.entries(t.input).map(([key,v])=>words(key).toLowerCase()+" = "+
    (typeof v==="number" ? score(owner,key,v) : label(v)))
  return [operation(t),...args].join(" · ")
}
const points=(b:Bundle,key:string)=>b.scores.curve.flatMap(({tick,values})=>
  typeof values[key]==="number" || typeof values[key]==="boolean" ? [{tick,value:Number(values[key])}]:[])

function plot(h:H,p:Params,items:Bundle[],grade:string,tick:number,diff:Comparison) {
  const {final,cut}=diff
  const data=items.map(b=>points(b,grade))
  const values=data.flat().map(v=>v.value)
  if(!values.length) return h.p.class("note").children("No shared score history.")
  const max=Math.max(...values), min=Math.min(...values)
  const x=(i:number)=>1000*i/Math.max(final,1)
  const y=(n:number)=>max===min?50:91-82*(n-min)/(max-min)
  const axis=Array.from({length:Math.min(final+1,9)},(_,i)=>Math.round(i*final/Math.max(1,Math.min(final,8))))
  const world=items[0].episode.world
  const day=dayName(world,items[0].episode.unitMs)
  const choose=(tick:number)=>set(p,{tick})
  return h.div.class("paired-plot").children(
    h.div.class("scale").children(h.span(score(items[0].episode,grade,max)),max!==min && h.span(score(items[0].episode,grade,min))),
    h.div.class("compare-tracks").children(
      h.div.class("overlap").children(
        axis.map(i=>h.i.class("ygrid").style({left:percent(i,final)})),
        h.svg.attrs({viewBox:"0 0 1000 100",preserveAspectRatio:"none",role:"img","aria-label":words(grade)+" by "+day.toLowerCase()}).children(
          data.map((series,i)=>series.length>1 && h.path.attrs({
            d:series.map((pt,j)=>(j && series[j-1].tick===pt.tick-1?"L":"M")+x(pt.tick)+" "+y(pt.value)).join(" "),
            fill:"none",stroke:colors[i],"stroke-width":"2.4","stroke-linecap":"round","stroke-linejoin":"round",
            "stroke-dasharray":i===1?"7 5":"none","vector-effect":"non-scaling-stroke"}))),
        cut!==undefined && h.div.class("cut-line").style({left:percent(cut,final)}).children(h.span("Cut "+cut)),
        h.div.class("crosshair").style({left:percent(tick,final)}),
        data.map((series,i)=>{
          const point=series.find(pt=>pt.tick===tick)
          return point && h.span.class("handle").style({left:percent(tick,final),top:y(point.value)+"%","--series":colors[i]})
        }),
        h.input.class("scrub").attrs({type:"range",min:"0",max:String(final),step:"1","aria-label":"Comparison "+day.toLowerCase()})
          .value(String(tick)).on("input",({value})=>choose(Number(value)))),
      h.div.class("time-axis").children(axis.map(i=>h.button.class(i===tick && "current").style({left:percent(i,final)})
        .on("click",choose(i)).children(i===0?"Start":String(i))))))
}

function harness(h:H,b:Bundle,r:Run) {
  const e=b.episode
  const external=e.harness
  const rate=(ms?:number|null)=>ms==null?"—":ms<1000?number(ms)+" ms":duration(ms)
  const metric=(name:string,value:string)=>h.div.children(h.dt(name),h.dd(value))
  return h.div.class("pair-metrics").children(
    h.dl.children(metric("Budget used",number(r.actions)+" / "+number(e.ticks*e.scenario.budget.actionsPerTick)),
      metric("Attempts",number(r.attempts)),metric("Rejected",number(r.rejections)),metric("Elapsed",duration(r.durationMs)),
      metric("Actor tokens",r.agent?.tokens==null?"Unknown":number(r.agent.tokens)),
      metric("Tool median",rate(r.medianLatency)),metric("Turn median",rate(r.medianTurn)),
      metric("Client estimate",r.reportedUsd!=null?cost(r.reportedUsd):"—")),
    h.p.children(external ? "MCP · "+(external.protocol.negotiated??"unconfirmed")+" · "+external.mode+
        (external.version?" · v"+external.version:"") : words(r.type)+" · "+e.role,
      " · "+words(e.reason)))
}

function lane(h:H,p:Params,b:Bundle,r:Run,side:"left"|"right",tick:number,key:string,showUsage:boolean,first?:Trace) {
  const {episode:e}=b
  const day=dayName(e.world,e.unitMs)
  const state=b.snapshots.find(row=>row.tick===tick)
  const rows=b.trace.filter(row=>row.tick===tick)
  const calls=rows.filter(row=>row.kind==="action" || row.kind==="read" || row.kind==="oracle")
  const active=tick<=e.ticks || rows.length>0
  const inherited=e.parent && tick<=e.parent.tick
  const actor=e.turns.find(t=>t.tick===tick)?.actor
  return h.section.class("panel lane",side).children(
    h.div.class("lane-head").children(
      h.div.children(h.a.attr("href",view(b,Math.min(e.ticks,tick))).children(identity(h,r),icon(h,"arrow",15)),
        h.span([shortId(r.id),"Seed "+r.seed,e.parent?"Forked "+day.toLowerCase()+" "+e.parent.tick:null].filter(Boolean).join(" · "))),
      h.div.class("lane-score").children(h.span(day+" "+tick+" · "+words(key)),h.strong(score(e,key,state?.scores[key])))),
    h.div.class("finish-line").children(status(h,r),h.span(day+" "+e.ticks+" · Final "+score(e,key,b.scores.final[key])),
      h.span(number(r.agent?.calls)+" actor calls · "+cost(r.agent?.usd))),
    showUsage && harness(h,b,r),
    !active ? h.p.class("branch-ended").children("Run ended on "+day.toLowerCase()+" "+e.ticks+". No later observations.") :
    h.div.class("turn-pair").children(
      inherited && h.div.class("inherit").children(icon(h,"branch",14),"Inherited"+(actor?" from "+shortActor(actor,e.world):"")+" · no new spend"),
      calls.length ? calls.map(row=>
        h.a.class("turn-call",first?.step===row.step && "diverged")
          .attrs({href:"?run="+r.id+"&step="+row.step,title:"Inspect step "+row.step+" · "+label(row.output)})
          .children(icon(h,row.kind==="read"?"eye":row.kind==="oracle"?"text":"tool",14),
            h.code(action(row,e)),h.span.class(row.outcome!=="accepted" && "bad").children(words(row.outcome)),icon(h,"right",13))) :
        h.p.class("note").children(tick===0?"Initial state":"No calls recorded."),
      more(h,p,side+"reads","Observations and tool results",calls.map(t=>({
        step:t.step,operation:t.operation,input:t.input,outcome:t.outcome,output:t.output,
      }))),
      state && more(h,p,side+"visible","Visible state at close",state.visible)))
}

function difference(h:H,a:Bundle,b:Bundle,tick:number,rows:Run[]) {
  const left=a.snapshots.find(r=>r.tick===tick),right=b.snapshots.find(r=>r.tick===tick)
  if (!left || !right) return h.section.class("panel branch-ended").children("No pair of settled states at this tick.")
  const diffs=changes({visible:left.visible,grader:left.grader,scores:left.scores},{visible:right.visible,grader:right.grader,scores:right.scores})
  return h.section.class("panel deltas").children(
    h.div.class("section-head").children(h.h2("Differences at close"),h.span.class("hint").children(dayName(a.episode.world,a.episode.unitMs)+" "+tick)),
    !diffs.length ? h.p.class("inset").children("Both snapshots and grades match.") :
    h.div.class("delta-table").children(
      h.div.children(h.strong("Field"),h.strong(name(rows[0])),h.strong(name(rows[1]))),
      diffs.map(({path,before,after})=>{
        const fields=path.split(".")
        const field=fields.at(-1)!
        const value=(x:unknown)=>typeof x==="number"||typeof x==="boolean"?score(a.episode,field,x):label(x)
        return h.div.children(
          h.span.attr("title",path).children(words(fields.slice(1).join(" · ")),
            fields[0]==="grader" && h.i("Private grader"),fields[0]==="scores" && h.i("Score")),
          h.code(value(before)),h.code(value(after)))
      })))
}

export function pair(h:H,p:Params,rows:Run[],a?:Bundle,b?:Bundle) {
  const left=p.get("left")??undefined,right=p.get("right")??undefined
  const pairRows=[rows.find(r=>r.id===left),rows.find(r=>r.id===right)]
  const world=a?.episode.world??b?.episode.world??p.get("world")
  const options=world ? rows.filter(r=>r.world===world):rows
  const form=h.form.class("pair-select").attr("method","get").children(
    h.input.attrs({type:"hidden",name:"page",value:"compare"}),
    runSelect(h,"left","First run",options,left),icon(h,"compare"),runSelect(h,"right","Second run",options,right),
    h.button.class("control primary").attr("type","submit").children("Compare",icon(h,"arrow",14)))
  const missing=!!((left&&!a)||(right&&!b))
  const title=h.div.class("page-head").children(h.div.children(h.h1("Compare runs"),
    h.p(a && b ? [a.episode.world,a.episode.scenario.metadata?.label ?? (words(a.episode.scenario.name)!==a.episode.world && words(a.episode.scenario.name)),
      pairRows[0] && pairRows[1] && scenarioName(pairRows[0])!==scenarioName(pairRows[1]) && scenarioName(pairRows[1]),
      a.episode.scenario.seed===(b.episode.parent?.seed??b.episode.scenario.seed) && !a.episode.parent ? "Seed "+a.episode.scenario.seed : null,
      a.episode.version===b.episode.version ? "World v"+a.episode.version : "Different world versions"].filter(Boolean).join(" · "):(world?world+" · ":"")+"Align decisions and outcomes by simulation tick.")),form)
  if (!a || !b || !pairRows[0] || !pairRows[1] || left===right || a.episode.world!==b.episode.world) {
    const sample=a??b
    const child=sample && rows.find(r=>r.parent===sample.episode.id)
    return h.article.class("detail").children(title,
      h.section.class("panel empty compare-empty").children(icon(h,"compare",30),
        h.h2(missing?"A record is unavailable":left && left===right?"Select two different runs":
          a && b?"Choose runs in the same world":sample?"Choose a second run":"Choose two runs"),
        h.p("Select two records above or follow a branch from Lineage."),
        sample && h.a.class("clear").attr("href","?run="+sample.episode.id).children("Open "+(sample.episode.actorMetadata?.label ?? shortActor(sample.episode.actor,sample.episode.world))," ",icon(h,"arrow",14)),
        child && h.a.class("control").attr("href",pairUrl(sample!.episode.id,child.id)).children("Compare with "+name(child))))
  }
  const showUsage=!!(a.episode.harness || b.episode.harness)
  const diff=compare(a,b,rows)
  const {firstAction,firstState,firstScore,cut,final}=diff
  const tick=Math.max(0,Math.min(final,p.has("tick") && Number.isSafeInteger(Number(p.get("tick"))) ? Number(p.get("tick")) :
    firstAction?.tick??firstState?.tick??firstScore?.tick??cut??0))
  const day=dayName(a.episode.world,a.episode.unitMs)
  const grades=a.episode.graders.filter(g=>b.episode.graders.some(other=>other.name===g.name))
  const grade=grades.find(g=>g.name===p.get("grade"))?.name ?? grades[0]?.name ?? "score"
  const jump=(title:string,i?:number)=>h.button.class("diff-link",i===tick&&"active").disabled(i===undefined)
    .on("click",set(p,{tick:i})).children(title,h.strong(i!==undefined?day+" "+i:"None"))
  const move=(to:number)=>h.button.class("square").disabled(to<0||to>final).attrs({"data-move":to<tick?"previous":"next",
    "aria-label":(to<tick?"Previous ":"Next ")+day.toLowerCase()}).on("click",set(p,{tick:to})).children(icon(h,to<tick?"left":"right"))
  const one=pairRows[0],two=pairRows[1]
  return h.article.class("detail compare-page").children(title,
    one.scenarioKey!==two.scenarioKey && h.div.class("warning").children(icon(h,"alert"),"Different scenario settings · ",
      scenarioName(one)+" ("+one.budget+" "+day.toLowerCase()+"s) and "+scenarioName(two)+" ("+two.budget+" "+day.toLowerCase()+"s). Starting conditions or rules may differ. Use matching scenarios and seeds to isolate actor performance."),
    h.div.class("diff-nav").children(cut!==undefined && jump("Shared through",cut),jump("First action change",firstAction?.tick),
      jump("First state change",firstState?.tick),jump("First score change",firstScore?.tick),
      h.a.class("clear").attr("href",treeUrl(b.episode.id)).children(icon(h,"branch",14)," Lineage")),
    h.section.class("panel pair-chart").children(
      h.div.class("timeline-head").children(
        picker(h,p,"grade","Comparison score",grades.map(g=>[g.name,words(g.name)]),grade),
        h.div.class("legend").children([a,b].map((bundle,i)=>h.span.class("legend-item").children(
          h.i.class("swatch").style({"--line-color":colors[i]}),(bundle.episode.actorMetadata?.label ?? shortActor(bundle.episode.actor,bundle.episode.world))))),
        h.div.class("stepper").children(move(tick-1),h.strong(day+" "+tick+" / "+final),move(tick+1))),
      plot(h,p,[a,b],grade,tick,diff)),
    h.div.class("lanes").children(lane(h,p,a,pairRows[0],"left",tick,grade,showUsage,firstAction?.left),
      lane(h,p,b,pairRows[1],"right",tick,grade,showUsage,firstAction?.right)),
    showUsage && h.p.class("pair-note").children("Budget used includes reads and rejected requests within the limit. "+
      "Attempts include requests made after the budget ran out. Turn time includes the actor and its tools, ending before world settlement. "+
      "Client estimates are reported separately from API rates."),
    difference(h,a,b,tick,[pairRows[0],pairRows[1]]))
}
