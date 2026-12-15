import { reliability, verdict, type Trial } from "../runner/reliability.ts"
import { identity, listUrl, number, type H, type Params } from "./ui.ts"
import type { Run } from "./data.ts"

const task=(r:Run)=> JSON.stringify([r.scenarioKey,r.seed])
const ks=[1,2,4,5]
const percent=(n:number|null)=>n==null?"Unavailable":number(n*100)+"%"

/** A directory can contain unrelated sweeps and forks. Never count a branch as
 * an independent draw, or choose a winner among duplicate attempts. */
export function reliabilityRows(rows:readonly Run[]) {
  const valid=rows.filter(r=>!r.parent && r.actorKey && r.scenarioKey && Number.isSafeInteger(r.seed) &&
    r.grades?.some(g=>g.name==="success"))
  const planned=[...new Set(valid.map(task))]
  const groups=Map.groupBy(valid,r=>r.actorKey!)
  return [...groups.values()].map(group=>{
    const trials:Trial[]=[]
    let ambiguous=0
    for(const matches of Map.groupBy(group,r=>JSON.stringify([task(r),r.epoch])).values()) {
      const [r]=matches
      if(matches.length>1 || !Number.isSafeInteger(r.epoch) || r.epoch!<1) {
        ambiguous+=matches.length
        continue
      }
      trials.push({task:task(r),epoch:r.epoch!,status:r.status,success:verdict(r.scores?.success)})
    }
    const report=reliability(trials,ks,planned)
    return {...report,example:group[0],ambiguous,excluded:report.excluded+ambiguous}
  }).sort((a,b)=>(a.example.actor??"").localeCompare(b.example.actor??"") ||
    a.example.actorKey!.localeCompare(b.example.actorKey!))
}

export function rates(h:H,p:Params,rows:readonly Run[]) {
  const reports=reliabilityRows(rows)
  if(!reports.length) return
  const heads=["Actor","Successes","Mean","Std. error","Median","Range",...ks.map(k=>"Pass^"+k)]
  const scripted=reports.every(r=>r.example.type==="scripted")
  return h.section.class("panel reliability").children(
    h.div.class("section-head").children(
      h.h2("Reliability"),h.span.class("hint").children("Pass^k · Probability of succeeding on all k attempts")),
    h.div.class("scroll").children(h.table.attr("aria-label","Reliability by actor").children(
      h.thead(h.tr.children(heads.map(name=>h.th.attr("scope","col").children(name)))),
      h.tbody.children(reports.map(({example:r,successes,trials,limited,excluded,ambiguous,stats,results})=>{
        const again=reports.some(other=>other.example.actor===r.actor && other.example.actorKey!==r.actorKey)
        const href=listUrl(p,{actorKey:r.actorKey,scenarioKey:null,base:1,seed:null,status:null,reason:null,
          q:null,parent:null,minScore:null,minTokens:null,minTicks:null,offset:null,filters:null})
        const cell=(i:number,value:string)=>h.td.attr("data-label",heads[i]).children(value)
        return h.tr.children(
          h.th.attr("scope","row").children(h.a.attr("href",href).children(identity(h,r),again && h.small(r.actorKey!.slice(0,6))),
            (limited>0 || excluded>0) && h.small.class("issue").children(number(limited)+" limited · "+number(excluded)+" excluded"+
              (ambiguous?" ("+number(ambiguous)+" ambiguous)":""))),
          cell(1,number(successes)+" / "+number(trials)),cell(2,number(stats.mean)),cell(3,number(stats.stderr)),
          cell(4,number(stats.median)),cell(5,trials?number(stats.min)+" – "+number(stats.max):"—"),
          results.map(({value,eligible,total,stats},i)=>h.td.class("estimate").attr("data-label",heads[i+6])
            .attr("title",number(eligible)+" of "+number(total)+" tasks eligible · Standard error "+number(stats.stderr))
            .children(h.strong.class(value==null?"muted":"good").children(percent(value)),
              h.small(number(eligible)+"/"+number(total)+" tasks"))))
      })))),
    h.div.class("rate-notes").children(
      h.p("Each eligible scenario and seed counts equally in pass^k. Coverage shows tasks with at least k trials."),
      h.p("Trial statistics count budget limits as failures. Failed, abandoned, incomplete, ambiguous and ungraded records are excluded. Forks are separate."),
      scripted && h.p("Scripted actors can repeat identical outcomes across epochs.")))
}
