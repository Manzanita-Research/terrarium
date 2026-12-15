import { scenarioName } from "./guide.ts"
import { lineage } from "./comparison.ts"
import { ready, type Run } from "./data.ts"
import { dayName } from "./cursor.ts"
import { pairUrl } from "./fork.ts"
import { icon, identity, score, shortId, actorName, status, words, type H, type Params } from "./ui.ts"

export function runSelect(h:H, name:string, label:string, rows:Run[], id?:string) {
  return h.label.class("picker run-choice").children(
    h.select.attrs({name,"aria-label":label, required:""})
      .children(h.option.attr("value","").children(label),rows.filter(ready).map(r=>{
        const option=h.option.attr("value",r.id)
        return (id===r.id ? option.attr("selected","") : option)
          .children([r.world, actorName(r), shortId(r.id), "Seed "+r.seed, scenarioName(r)].join(" · "))
      })),
    icon(h,"more",14))
}

export function family(h:H,p:Params,rows:Run[]) {
  const id=p.get("root") ?? rows.find(r=>r.parent)?.id ?? rows.find(ready)?.id
  const nodes=id?lineage(rows,id):[]
  const root=nodes[0]?.run
  const key=root?.grades?.[0]?.name
  const day=dayName(root?.world??"",root?.unitMs)
  const longest=Math.max(1,...nodes.map(n=>n.run.ticks??0))
  const usable=nodes.filter(n=>ready(n.run)).map(n=>n.run)
  const byId=new Map(usable.map(r=>[r.id,r]))
  return h.article.class("detail").children(
    h.div.class("page-head").children(
      h.div.children(h.h1("Lineage"),h.p(root ? [root.world,scenarioName(root)!==root.world && scenarioName(root),
        nodes.length+ (nodes.length===1?" run":" runs"),"Through "+day.toLowerCase()+" "+longest].filter(Boolean).join(" · ") :
        "Choose a recorded episode to see related runs.")),
      h.form.class("head-controls").attr("method","get").children(
        h.input.attrs({type:"hidden",name:"page",value:"lineage"}),runSelect(h,"root","Run to trace",rows,id),
        h.button.class("control").attr("type","submit").children("Show family",icon(h,"arrow",14)))),
    root && h.p.class("family-intro").children(nodes.length===1 ? "This run has no recorded forks. Fork a settled step from its detail page to try another strategy." :
      "The original run is the parent. Each indented branch shares its parent’s history through the marked point, then continues independently."),
    !root ? h.section.class("panel empty").children(h.h2("No family to display"),h.p("Choose a recorded run above.")) :
    h.section.class("panel family").children(
      h.div.class("family-key").children(h.span("Actor and run"),h.span("Branch point"),h.span("Simulation time"),
        h.span(key ? "Final "+words(key).toLowerCase() : "Final score"),h.span("Outcome"),h.span("Inspect")),
      nodes.map(({run:r,depth,cycle,missingParent})=>{
        const parent=r.parent && byId.get(r.parent)
        const cut=r.cut??0
        const seed=parent && parent.seed!==r.seed ? "Seed "+parent.seed+" → "+r.seed :
          r.seedPolicy==="reseed" ? "Reseeded to "+r.seed : "Seed "+r.seed
        return h.div.class("family-item").children(
          (missingParent || cycle) && h.div.class("warning").children(icon(h,"alert",14),missingParent ?
            "Parent "+shortId(missingParent)+" is missing. The child still contains its history." : "Cycle detected in lineage."),
          h.div.class("family-row",r.id===id && "focus").children(
            h.a.class("family-name").attr("href","?run="+r.id).style({"--depth":String(Math.min(depth,5))}).children(
              depth>0 && h.i.class("elbow"),h.div.children(identity(h,r),h.code.attr("title",r.id).children(shortId(r.id)))),
            h.div.class("family-cut").children(r.parent ?
              h.a.class("clear").attr("href","?run="+(parent?parent.id:r.id)+"&tick="+cut).children(icon(h,"branch",14)," "+day+" "+cut)
              : h.strong("Original"), h.span(seed)),
            h.div.class("family-track").children(
              h.div.class("life").children(h.i.class("span").style({width:100*(r.ticks??0)/longest+"%"}),
                cut>0 && h.i.class("past").style({width:100*cut/longest+"%"})),
              h.span(day+" "+(r.ticks??"—"))),
            h.strong.class("family-grade").children(key && r.grades?.some(g=>g.name===key)?score(r,key,r.scores?.[key]):"—"),
            status(h,r),
            h.div.class("family-open").children(
              parent && h.a.class("control").attr("href",pairUrl(parent.id,r.id)).children(icon(h,"compare",14),"Compare"),
              h.a.class("square").attrs({href:"?run="+r.id,"aria-label":"Open run "+shortId(r.id)}).children(icon(h,"arrow")))))
      }),
      nodes.length===1 && !root.parent && h.div.class("family-note").children(
        icon(h,"branch"),"This run has no branches yet. Open an earlier "+day.toLowerCase()+" to create one.",
        h.a.class("clear").attr("href","?run="+root.id+"&tick="+Math.max(0,(root.ticks??0)-1)).children("Open run ",icon(h,"arrow",14)))),
    usable.length>1 && h.form.class("panel pair-select").attr("method","get").children(
      h.h2("Compare any two runs"),h.input.attrs({type:"hidden",name:"page",value:"compare"}),
      runSelect(h,"left","First run",usable,usable[0].id),icon(h,"compare"),runSelect(h,"right","Second run",usable,
        usable.find(r=>r.id===id && r.id!==usable[0].id)?.id ?? usable[1].id),
      h.button.class("control primary").attr("type","submit").children("Compare pair",icon(h,"arrow",14))))
}
