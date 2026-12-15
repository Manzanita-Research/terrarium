import { label, actorType, scenarioName } from "./guide.ts"
import { reliabilityRows } from "./reliability.ts"
import { dayName } from "./cursor.ts"
import { catalog, summarize, type Run, unique } from "./data.ts"
import { flagged, cost, duration, icon, identity, listUrl, number, score, actorName, words, type H, type Params } from "./ui.ts"

function distribution(h: H, values: number[], low: number, high: number) {
  const pos = (score: number) => 6 + (high === low ? .5 : (score - low) / (high - low)) * 108
  const bins = new Map<number, number>()
  const points = values.toSorted((a,b) => a - b).map(v => {
    const x = pos(v), bin = Math.round(x / 10), i = bins.get(bin) ?? 0
    bins.set(bin, i + 1)
    return { x, bin, i }
  })
  const lo = String(pos(Math.min(...values))), hi = String(pos(Math.max(...values)))
  return h.svg.class("distribution").attrs({ viewBox:"0 0 120 35", "aria-hidden":"true" }).children(
    h.path.attrs({ d:"M6 18H114", stroke:"#d6e0d9", "stroke-width":"1.5", "stroke-dasharray":"2 3" }),
    h.path.attrs({ d:"M" + lo + " 18H" + hi, stroke:"currentColor", "stroke-width":"1.6" }),
    points.map(({x, bin, i}) => {
      const n = bins.get(bin)!
      return h.circle.attrs({ cx:String(x), cy:String(18 + (i - (n - 1) / 2) * Math.min(7, 26/n)),
        r:n > 6 ? "2.1" : "3.3", fill:"currentColor", stroke:"#fff", "stroke-width":".8" })
    }))
}

const ranked = (r: Run) => r.type === "native" ? 0 : r.type === "scripted" ? 2 : 1
export function matrix(h: H, p: Params, rows: Run[], grade: string) {
  const base = rows.filter(r => r.scenarioKey && r.actorKey && !r.parent)
  const actors = [...new Map(base.map(r => [r.actorKey!, r])).values()].sort((a,b) =>
    ranked(a) - ranked(b) || a.actor!.localeCompare(b.actor!) || a.actorKey!.localeCompare(b.actorKey!))
  const groups = [...Map.groupBy(base, r => r.scenarioKey!).values()].sort((a,b) =>
    b.length - a.length || a[0].scenario!.localeCompare(b[0].scenario!))
  const direction = catalog(base).grades.find(g => g.name === grade)?.higherIsBetter
  function cell(group: Run[], actor: Run) {
    const subset = group.filter(r => r.actorKey === actor.actorKey)
    if (!subset.length) return h.td.class("unrun").children(h.div.class("cell-actor").children(identity(h,actor)), h.span("No runs"))
    const s = summarize(subset, grade, group)
    const rates=grade==="success" ? reliabilityRows(subset)[0] : undefined
    const first = subset[0]
    const value = (n: number | null) => score(first, grade, n)
    const statuses = [s.failed && s.failed + " failed", s.limited && s.limited + " limited",
      s.incomplete && s.incomplete + " incomplete", s.missing && s.missing + " missing"].filter(Boolean)
    const flaggedRows = Object.entries(s.outcomes).filter(([,rows])=>rows?.length && flagged(rows[0]))
    const rest = s.n - flaggedRows.reduce((sum,[,rows])=>sum+rows!.length,0)
    const status = [...flaggedRows.map(([reason,rows])=>rows!.length+" "+words(reason).toLowerCase()), rest && rest+" completed", ...statuses]
      .filter(Boolean).join(" · ")
    const total = (n: typeof s.costs.time, format:typeof cost) =>
      n.sum === null ? "Unknown" : format(n.sum) + (n.missing ? " +"+n.missing+" unknown" : "")
    const label = [actorName(first), first.scenarioMetadata?.label ?? first.scenario, words(grade), value(s.mean),
      s.n + " scored", "Seeds " + s.seeds.join(", "), "Epochs " + s.epochs.join(", "), status].join(" · ")
    const url = listUrl(p, { actorKey: actor.actorKey, scenarioKey: first.scenarioKey, status:null, reason:null,
      seed:null, q:null, parent:null, minScore:null, minTicks:null, minTokens:null, offset:null, filters:null, base:1 })
    return h.td.children(h.a.class("cell", s.n === 0 && "no-scores").attrs({
      href:url, "aria-label":label, title: label + " · Median " + value(s.median) + " · Standard error " + value(s.stderr),
    }).children(
      h.div.class("cell-actor").children(identity(h,actor)),
      h.div.class("mean").children(h.strong(value(s.mean)), s.n > 0 && distribution(h,s.values,s.min!,s.max!)),
      h.div.class("range").children(s.n > 1 ? value(s.min) + " – " + value(s.max) : s.n ? "Single trial" : "No complete scores",
        h.span("n=" + s.n)),
      rates && h.div.class("rate-pair").children(rates.results.filter(({k})=>k===2 || k===4).map(({k,value,eligible})=>
        h.span.attr("title",eligible+" eligible seeds").children("Pass^"+k+" "+(value==null?"—":number(value*100)+"%")))),
      h.div.class("coverage").children(number(s.seeds.length) + (s.seeds.length === 1 ? " seed" : " seeds"),
        " · ", String(s.epochs.length) + (s.epochs.length === 1 ? " epoch" : " epochs"), " · ", total(s.costs.time,duration)),
      h.div.class("cell-meta").children("Actor " + total(s.costs.actor,cost) + " · World " + total(s.costs.world,cost)),
      h.div.class("cell-foot").children(h.span.class(statuses.length ? "issue" : flaggedRows.length > 0 ? "bad" : "good")
        .children(h.span.class("dot"), status),
      icon(h,"arrow",15))))
  }
  return h.section.class("panel matrix").children(
    h.div.class("section-head").children(h.h2("Scenario × actor"), h.span.class("hint").children(
      "Mean ", words(grade).toLowerCase(), direction === undefined ? "" : direction ? " · Higher is better" : " · Lower is better",
      direction !== undefined && icon(h,direction ? "up" : "down",14))),
    h.div.class("scroll").children(h.table.style({minWidth: (135 + actors.length * 146) + "px"}).children(
      h.thead(h.tr(h.th("Scenario"), actors.map(a => h.th.children(label(h,p,a,true),h.small(actorType(a)+(a.runtime?.effort?" · "+a.runtime.effort+" effort":"")),
        actors.filter(r => actorName(r) === actorName(a)).length > 1 && h.small(a.actorKey!.slice(0,6)))))),
      h.tbody.children(groups.map(group => {
        const r = group[0]
        return h.tr.children(h.th.attr("scope","row").children(
          label(h,p,r,false),
          h.small("v" + r.scenarioVersion + " · " + number(r.budget) + " " + dayName(r.world??"",r.unitMs).toLowerCase()+(r.budget===1?"":"s")),
          groups.some(g => g !== group && scenarioName(g[0]) === scenarioName(r)) && h.small(r.scenarioKey!.slice(0, 6))),
          actors.map(a => cell(group,a)))
      })))),
    h.div.class("matrix-key").children(h.span.children(h.span.class("key-dot"),"Each dot is one scored run. Select a score to see its runs."),
      h.span(number(unique(base.map(r=>r.seed)).length)+" unique seed"+(unique(base.map(r=>r.seed)).length===1?"":"s")+" · "+number(base.length)+(base.length===1?" run":" runs"))))
}
