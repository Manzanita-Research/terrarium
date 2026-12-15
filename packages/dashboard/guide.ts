import type { Run } from "./data.ts"
import type { Bundle } from "../runner/types.ts"
import { dayName, fields } from "./cursor.ts"
import { actorName, formatValue, icon, identity, listUrl, more, number, set, shortId, words, type H, type Params } from "./ui.ts"

export const scenarioName = (r:Run) => r.scenarioMetadata?.label ?? words(r.scenario)
export function describeWorld(rows: Run[]) {
  const descriptions = new Set(rows.map(r=>r.worldMetadata?.description).filter(Boolean))
  return descriptions.size===1 ? [...descriptions][0] : "Compare original runs across scenarios and actors."
}

export function actorType(r:Run) {
  switch (r.type) {
    case "native": return "Model"
    case "scripted": return "Script"
    case "mcp": return "MCP client"
    case "simultaneous": return "Team"
    default: return "Actor"
  }
}

export function explanation(r:Run, actor:boolean) {
  if (!actor) return r.scenarioMetadata?.description ??
    [r.world, scenarioName(r), "v"+r.scenarioVersion, "Limit of "+r.budget+" "+dayName(r.world??"",r.unitMs).toLowerCase()+(r.budget===1?"":"s")].join(" · ")
  return r.actorMetadata?.description ??
    [actorType(r), r.runtime?.model || r.actor, r.role, r.runtime?.provider].filter(Boolean).join(" · ")
}

export function label(h:H,p:Params,r:Run,actor:boolean) {
  const key=actor?r.actorKey:r.scenarioKey
  const current=p.get("about")===key
  return h.button.class("definition",current&&"chosen")
    .attrs({"data-hint":explanation(r,actor),"aria-expanded":current?"true":"false",
      "aria-label":"About "+(actor?actorName(r):scenarioName(r))})
    .on("click",set(p,{about:current?null:key})).children(
      actor?identity(h,r):h.span.class("scenario-label").children(icon(h,"box",16),scenarioName(r)),
      icon(h,"more",13))
}

const fact=(h:H,name:string,value:string)=>h.div.children(h.dt(name),h.dd(value))
function metadata(h:H,r:Run,actor:boolean) {
  const rt=r.runtime
  const unit=dayName(r.world??"",r.unitMs).toLowerCase()
  const meta=actor?r.actorMetadata:r.scenarioMetadata
  return h.div.class("guide-info").children(
    h.div.children(h.span.class("caption").children(actor?actorType(r)+" · "+words(r.role):(r.worldMetadata?.label??r.world)+" · Scenario"),
      h.h2(actor?actorName(r):scenarioName(r)),
      meta?.description && h.p(meta.description),
      meta?.source && h.a.class("def-source").attrs({href:meta.source,target:"_blank",rel:"noopener noreferrer"})
        .children("View definition",icon(h,"arrow",14))),
    h.dl.children(actor?[
      fact(h,"Controller",actorType(r)),
      fact(h,"Recorded name",r.actor??"—"),
      rt?.model && fact(h,"Model",rt.model),
      rt?.provider && fact(h,"Provider",rt.provider),
      rt?.model && fact(h,"Thinking effort",rt.effort??"Not recorded"),
      rt?.temperature!=null && fact(h,"Temperature",String(rt.temperature)),
      !!rt?.tokens && fact(h,"Response limit",number(rt.tokens)+" tokens"),
      !!rt?.context && fact(h,"Context window",number(rt.context)+" tokens"),
      rt?.version && fact(h,"Strategy",rt.version)
    ]:[
      fact(h,"Recorded name",r.scenario??"—"),
      fact(h,"Version",r.scenarioVersion??"—"),
      fact(h,"Limit",number(r.budget)+" "+unit+(r.budget===1?"":"s")),
      !!r.actionsPerTick && fact(h,"Actions per "+unit,String(r.actionsPerTick)),
      fact(h,"Grades",r.grades?.map(g=>words(g.name)).join(" · ")||"—")
    ],Object.entries(meta?.parameters??{}).map(([key,v])=>fact(h,words(key),String(v)))))
}

export function about(h:H,p:Params,rows:Run[]) {
  const key=p.get("about")
  if(!key)return
  const actor=rows.some(r=>r.actorKey===key)
  const matches=rows.filter(r=>(actor?r.actorKey:r.scenarioKey)===key && !r.parent)
  const r=matches.find(r=>r.status==="completed")??matches[0]
  if(!r)return
  return h.section.class("panel guide").attr("aria-live","polite").children(
    h.button.class("square dismiss").attr("aria-label","Close definition").on("click",set(p,{about:null})).children(icon(h,"close")),
    metadata(h,r,actor),
    h.div.class("guide-foot").children(
      h.a.class("control").attr("href",listUrl(p,{[actor?"actorKey":"scenarioKey"]:key,base:1})).children("See "+matches.length+" original run"+(matches.length===1?"":"s"),icon(h,"arrow",14)),
      r.status==="completed" && h.a.class("def-source").attr("href",set(p,{run:r.id,about:null,tick:0,setup:actor?"actor":"scenario"}))
        .children("Open starting setup · "+shortId(r.id),icon(h,"arrow",14))))
}

/** A path can only read a scalar under the recorded visible observation. */
export function openingFacts(visible:unknown, specs:NonNullable<Run["worldMetadata"]>["opening"]) {
  return (specs??[]).flatMap(({label,path,format})=>{
    let value=visible
    for(const part of path) {
      const state=fields(value)
      if(!Object.hasOwn(state,part)) return []
      value=state[part]
    }
    if(typeof value==="number") return [{label,value:formatValue(value,format)}]
    if(typeof value==="string" || typeof value==="boolean") return [{label,value:String(value)}]
    return []
  })
}

export function setup(h:H,p:Params,r:Run,b:Bundle) {
  const active=p.get("setup")
  const actor=active==="actor"
  const original=b.snapshots.find(s=>s.tick===0)
  const opening=openingFacts(original?.visible,r.worldMetadata?.opening)
  const link=(name:string,title:string)=>h.button.class("control",active===name&&"on").attr("aria-expanded",active===name?"true":"false")
    .on("click",set(p,{setup:active===name?null:name})).children(icon(h,name==="actor"?"tool":"box",14),title,icon(h,"more",12))
  return h.div.class("setup").children(h.div.class("setup-row").children(link("scenario","Starting scenario"),link("actor","Actor settings")),
    active && h.section.class("panel guide").children(metadata(h,r,actor),
      !actor && h.div.class("brief").children(
        r.worldMetadata?.description && h.p(r.worldMetadata.description),
        r.worldMetadata?.source && h.a.class("def-source").attrs({href:r.worldMetadata.source,target:"_blank",rel:"noopener noreferrer"})
          .children("View world definition",icon(h,"arrow",14)),
        r.parent && h.p("This branch shares the original opening. The replacement took over after "+dayName(r.world??"",r.unitMs).toLowerCase()+" "+r.cut+"."),
        (opening.length>0 || r.worldMetadata?.parameters) && h.dl.children(
          Object.entries(r.worldMetadata?.parameters??{}).map(([key,v])=>fact(h,words(key),String(v))),
          opening.map(({label,value})=>fact(h,label,value))),
        h.h3("Scenario brief"),h.p(b.episode.scenario.brief),
        more(h,p,"opening","Opening observation",original?.visible))))
}
export const hints:Record<string,string>={
  id:"A run is one attempt. Open its ID to inspect the decisions and scores.",
  actor:"The model, script or team making decisions in this attempt.",
  scenario:"The starting conditions, rules, brief and limits for this world.",
  seed:"Controls random events in the world. Match seeds to compare strategies under the same draws.",
  epoch:"The repeat number for this actor, scenario and seed.",
  status:"Did the experiment finish? Completion is independent of the score.",
  reason:"What ended the simulation, such as reaching the time limit.",
  grade:"Final value of the selected score. Change the score above to inspect another metric.",
  ticks:"Simulated time steps completed. Each world defines its clock.",
  durationMs:"Elapsed real time, including model calls.",
  tokens:"Input and output tokens used by the actor. World characters are counted separately.",
  cost:"API fees for the actor, in USD. Hardware costs are excluded.",
  worldSpend:"API fees for simulated characters and judges. Unknown means pricing or usage was unavailable.",
  parent:"The run this branch continued from. A dash means this is an original run.",
}
