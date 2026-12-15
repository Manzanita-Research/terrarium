import { display } from "./display.ts"
import type { Bundle } from "../runner/types.ts"
import { at } from "./cursor.ts"
import { icon, score, words, type H, type Params } from "./ui.ts"

/** Only link a scored Judge to a landed, uniquely identifiable answer. */
export function judges(h:H,p:Params,b:Bundle) {
  const {episode:e,scores:{final}}=b
  const result=(name:string)=>Object.hasOwn(final,name)?final[name]:undefined
  const judges=e.graders.filter(g=>g.kind==="judge")
  if(!judges.length) return
  const grades=e.graders.filter(g=>g.kind==="score")
  return h.section.class("panel judge-panel").children(
    h.div.class("check-title").children(h.h2("Final scores"),h.span.children(icon(h,"lock",13),"Private grader")),
    h.dl.children(grades.map(({name})=>h.div.children(h.dt(words(name)),h.dd(score(e.world,name,result(name)))))),
    judges.map(({name})=>{
      const profiles=e.scenario.oracles
      const profile=profiles && Object.hasOwn(profiles,name)?profiles[name]:undefined
      const verdict=result(name)
      const matching=b.trace.filter(t=>t.kind==="oracle" && t.operation===name && t.requestId && !t.expired &&
        ["accepted","playback"].includes(t.outcome) && !t.pendingAtEnd && b.events.some(f=>
          f.tick===t.landsAt && f.envelope.commandId===t.requestId))
      const row=matching.length===1 && verdict!==undefined?matching[0]:undefined
      const detail=display(e.world)?.judge?.(profile?.settings,row?.output)
      const version=detail?.version ?? "v"+profile?.version
      return h.div.class("judge-result").children(
        h.div.children(h.strong(words(name)),h.b(verdict==null?"Unscored":score(e.world,name,verdict)),
          profile && h.span("Judge · "+version+" · "+profile.model)),
        detail?.reason && h.p(detail.reason),
        row && h.button.class("check-jump").on("click",at(p,row)).children(
          "Review evidence · Step "+row.step,icon(h,"right",13)))
    }))
}
