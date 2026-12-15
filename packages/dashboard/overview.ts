import { label,hints,about,describeWorld,scenarioName } from "./guide.ts"
import { catalog, selectRuns, type Run } from "./data.ts"
import { cost, duration, icon, identity, listUrl, number, picker, score, set, flagged, actorName, shortId, status, words,
  type H, type Params } from "./ui.ts"
import { rates } from "./reliability.ts"
import { matrix } from "./matrix.ts"

const clear = { about:null, actorKey:null, scenarioKey:null, seed:null, status:null, reason:null, q:null, minTokens:null, minScore:null,
  minTicks:null, parent:null, offset:null, base:null, filters:null }
const where = (field: string, collection: readonly string[]) => collection.map(s => [s, field === "parent"
  ? shortId(s) : words(s)] as const)
function filters(h:H,p:Params,rows:Run[]) {
  const menu = catalog(rows)
  const choice = (key: "scenarioKey"|"actorKey") => menu[key === "scenarioKey" ? "scenarios" : "actors"].map(id => {
    const r = rows.find(r => r[key] === id)!
    const name = key === "scenarioKey" ? scenarioName : actorName
    const repeated = rows.some(t => t[key] !== id && name(t) === name(r))
    return [id, name(r) + (repeated ? " · " + id.slice(0,5) : "")] as const
  }).sort((x,y) => x[1].localeCompare(y[1]))
  const extra = ["minScore","minTicks","minTokens","parent","reason","seed"].some(k=>p.get(k))
  const reset = Object.keys(clear).some(key => p.get(key) && key !== "filters")
  const field = (key:string, label:string) => h.label.class("field").children(label,
    h.input.attrs({type:"number", placeholder:"Any", "aria-label":label}).value(p.get(key) ?? "")
      .on("input", ({value}) => set(p,{[key]:value,offset:null})))
  return h.div.class("filter-list").children(h.div.class("filters").children(
    h.label.class("search").children(icon(h,"search",17),h.input.attrs({ type:"search", "aria-label":"Search runs",
      placeholder:"Find a run…" }).value(p.get("q") ?? "").on("input", ({value})=> set(p,{q:value,offset:null}))),
    picker(h,p,"scenarioKey","Scenario",[["","All scenarios"], ...choice("scenarioKey")]),
    picker(h,p,"actorKey","Actor",[["","All actors"], ...choice("actorKey")]),
    picker(h,p,"status","Status",[["","All statuses"], ...where("status",menu.statuses)]),
    h.button.class("control", (p.has("filters") || extra) && "on").attr("aria-expanded",p.has("filters")?"true":"false")
      .on("click",set(p,{filters:p.has("filters")?null:1})).children(icon(h,"filter"),"Filters",extra && h.span.class("dot")),
    reset && h.button.class("clear").on("click", set(p,clear)).children("Clear")),
    h.div.class("mobile-sort").children(
      picker(h,p,"sort","Sort runs",[["","Default order"],["actor","Actor"],["scenario","Scenario"],["seed","Seed"],
        ["status","Status"],["reason","End reason"],["grade","Score"],["ticks","Ticks"],["tokens","Tokens"],
        ["durationMs","Duration"],["cost","Actor cost"],["worldSpend","World cost"],["parent","Parent"]]),
      p.has("sort") && h.button.class("control").on("click",set(p,{dir:p.get("dir")==="desc"?"asc":"desc",offset:null}))
        .children(p.get("dir")==="desc"?"Descending":"Ascending",icon(h,"sort",14))),
    p.has("filters") && h.div.class("filters extra").children(
      picker(h,p,"seed","Seed",[["","Any seed"], ...menu.seeds.map(n=>[String(n),"Seed "+n] as const)]),
      picker(h,p,"reason","End reason",[["","Any end reason"], ...where("reason",menu.reasons)]),
      menu.parents.length > 0 && picker(h,p,"parent","Parent",[["","Any parent"], ...where("parent",menu.parents)]),
      field("minScore","Min score (raw)"),field("minTicks","Min ticks"),field("minTokens","Min tokens")),
    p.has("base") && menu.parents.length > 0 && h.button.class("clear").on("click",set(p,{base:null})).children("Original runs only ",icon(h,"close",13)))
}
function table(h:H,p:Params,rows:Run[],grade:string) {
  const hasParents = rows.some(r=>r.parent), hasIssues = rows.some(r=>r.error)
  const selected = selectRuns(p.has("base") ? rows.filter(r=>!r.parent) : rows, p, grade)
  const perPage = 30
  const offset = Math.max(0, Math.min(Number.parseInt(p.get("offset") ?? "0") || 0,
    Math.floor((selected.length-1) / perPage) * perPage))
  const heading = (label:string,key:string,cls = "") => {
    const active = p.get("sort") === key, desc = p.get("dir") === "desc"
    return h.th.class(cls).attrs({ "aria-sort":active ? desc ? "descending":"ascending" : "none" })
      .children(h.button.attr("data-hint",hints[key]).on("click",set(p,{ sort:key,dir:active && !desc ? "desc":"asc", offset:null })).children(
        label,icon(h,active ? desc ? "down" : "up" : "sort",12)))
  }
  function line(r:Run) {
    const details = r.error || r.reason || ""
    const rowUrl = set(p,{run:r.id})
    const sub = r.actor ? identity(h,r) : "Unknown"
    return h.tr.class("run-row").children(
      h.td(h.a.class("row-link").attrs({href:rowUrl,"aria-label":"Open run " + shortId(r.id),title:r.id}).children(shortId(r.id))),
      h.td(sub,r.runtime?.effort && h.small(" · "+r.runtime.effort+" effort")),h.td(scenarioName(r) || "—"),
      h.td.class("num").children(number(r.seed)),h.td.class("num").children(number(r.epoch)),
      h.td(status(h,r,false)),h.td.class("reason", flagged(r) && "bad").attr("title",details)
        .children(r.error ? "File error" : words(r.reason) || "—"),
      h.td.class("num metric").attr("data-label",words(grade) || "Score").attr("title",String(r.scores?.[grade] ?? "Unavailable")).children(score(r,grade,r.scores?.[grade])),
      h.td.class("num").children(number(r.ticks)),
      h.td.class("num").children(duration(r.durationMs)),
      h.td.class("num").children(r.agent?.tokens == null ? "Unknown" : number(r.agent.tokens)),
      h.td.class("num").children(cost(r.agent?.usd)),
      h.td.class("num").children(cost(r.worldSpend?.usd)),
      hasParents && h.td.class("parent").children(r.parent ? h.a.class("parent-link").attr("href","?page=lineage&root="+r.id).children(shortId(r.parent)) : "—"),
      h.td(icon(h,"right",14)))
  }
  return h.section.class("panel run-panel").children(h.div.class("section-head").children(
    h.h2.children("Runs",h.span.class("count").children(String(selected.length))),
    h.span.class("hint").children("Actor tokens · API cost in USD")),
    filters(h,p,rows),
    hasIssues && h.div.class("warning").children(icon(h,"alert"),"Some records are incomplete or damaged. Open a row for details."),
    selected.length > 0 ? h.div.class("scroll").children(h.table.class("run-table").children(
      h.thead(h.tr.children(h.th.children(h.span.attrs({"data-hint":hints.id, tabindex:"0"}).children("Run ID")),heading("Actor","actor"),heading("Scenario","scenario"),heading("Seed","seed","num"),
        heading("Epoch","epoch","num"),heading("Status","status"),heading("End reason","reason"),
        heading(words(grade)||"Score","grade","num"),heading("Ticks","ticks","num"),heading("Time","durationMs","num"),
        heading("Tokens","tokens","num"),heading("Actor $","cost","num"),heading("World $","worldSpend","num"),
        hasParents && heading("Parent","parent"),h.th())),
      h.tbody.children(selected.slice(offset,offset+perPage).map(line)))) :
      h.div.class("no-results").children("No matching runs. ", h.button.class("clear").on("click",set(p,clear)).children("Clear filters")),
    selected.length > perPage && h.div.class("pagination").children(number(offset+1)+"–"+number(Math.min(offset+perPage,selected.length))+
      " of "+number(selected.length), h.button.class("control").disabled(!offset).on("click",set(p,{offset:offset-perPage})).children("Previous"),
      h.button.class("control").disabled(offset+perPage>=selected.length).on("click",set(p,{offset:offset+perPage})).children("Next")))
}

export function overview(h:H, p:Params, all:Run[]) {
  const list = p.get("page")==="runs"
  if (!all.length) return h.section.class("empty").children(icon(h,"leaf",42), h.h1("No recorded runs yet"),
    h.p("Run a scenario in this directory, then refresh."),h.code("terrarium run --project ./terrarium.ts"))
  const worlds = catalog(all).worlds
  const world = worlds.find(w=>w===p.get("world")) ?? (list ? "" : worlds[0] ?? "")
  const rows = world ? all.filter(r=>r.world===world) : all
  const groups = catalog(rows)
  const grade = (groups.grades.find(g=>g.name===p.get("grade")) ?? groups.grades[0])?.name ?? ""
  const page = new URLSearchParams(set(p,{world,grade}))
  const originals = catalog(rows.filter(r=>!r.parent))
  const top = list || !originals.actors.length
  const broken = all.filter(r => !r.world).length
  const worldOptions: [string,string][] = worlds.map(w=>[w,w])
  if (list) worldOptions.unshift(["","All worlds"])

  return h.div.class("overview").children(
    h.div.class("page-head").children(h.div.children(h.h1(list ? "Run explorer" : "Sweeps"),
      h.p(top ? "One row per attempt, including forks." : describeWorld(rows))),
      h.div.class("head-controls").children(
        (worlds.length > 1 || list) && h.span.class("hint").children("World"),(worlds.length > 1 || list) && picker(h,page,"world","World",worldOptions,world,{...clear,grade:null}),
        grade !== "" && [h.span.class("hint").children("Score"),picker(h,page,"grade","Score",
          groups.grades.map(g=>[g.name,words(g.name)] as const),grade)])),
    !top && broken > 0 && h.a.class("warning").attr("href",listUrl(p,{world:null,...clear})).children(icon(h,"alert"),
      number(broken)+" unreadable records · View all runs",icon(h,"right",13)),
    !top && h.div.class("reading").children(h.span.children(h.strong((rows.find(r=>r.worldMetadata?.label)?.worldMetadata?.label??world)+" · "), String(originals.scenarios.length)+" scenario"+(originals.scenarios.length===1?"":"s")+" · "+
      originals.actors.length+" actor"+(originals.actors.length===1?"":"s")+" · Select a name for its definition."),
      h.a.class("def-source").attr("href",listUrl(page)).children("All "+rows.length+" runs",icon(h,"arrow",14))),
    !top && about(h,page,rows),
    !top && rates(h,page,rows),
    !top && matrix(h,page,rows,grade),
    !top && h.div.class("mobile-actors").children(h.strong("Actor definitions"),
      [...new Map(rows.filter(r=>!r.parent).map(r=>[r.actorKey,r])).values()].map(r=>label(h,page,r,true))),
    !top && h.p.class("cost-note").children("Scores group original runs across seeds and repeats. Forks appear in Runs. Costs are API fees only. Hardware costs are excluded."),
    top && table(h,page,rows,grade))
}
