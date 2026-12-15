import type { ValueFormat } from "../core/metadata.ts"
import { display } from "./display.ts"
import type { Html } from "effect/ui/html"
import type { Run } from "./data.ts"

export type H = Html.H<string>
export type Params = URLSearchParams
export type Fields = Record<string, string | number | null | undefined>
export const number = (n?: number | null) => n == null ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: 2 })
export const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" })
export const cost = (n?: number | null) => n == null ? "Unknown" : n > 0 && n < .01 ? "<$0.01" : money(n)
export const duration = (ms?: number | null) => ms == null ? "—" : ms < 1000 ? Math.round(ms) + " ms" :
  ms < 60_000 ? (ms / 1000).toFixed(1) + "s" : Math.floor(ms / 60_000) + "m " + Math.floor(ms % 60_000 / 1000) + "s"
export function formatValue(value:number, format?:ValueFormat) {
  if (format==="usd-cents") return money(value/100)
  if (format==="percent") return number(value*100)+"%"
  return number(value)
}
type ScoreOwner = string | Pick<Run,"world"|"worldMetadata"> | undefined
export function score(owner: ScoreOwner, name: string, value?: number | boolean | null) {
  if (value == null) return "—"
  if (typeof value === "boolean") return value ? "Pass" : "Fail"
  const world=typeof owner==="string" ? owner : owner?.world
  const format=typeof owner==="object" ? owner.worldMetadata?.formats?.[name] : undefined
  return formatValue(value,format ?? display(world??"")?.formats?.[name])
}
export const words = (name = "") => name.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]/g," ")
  .trim().toLowerCase().replace(/^./, s => s.toUpperCase())
export const shortId = (id: string) => id.replace(/^(?:run|fork|mcp)-/, "").slice(0, 8)
export function shortActor(name = "", world = "") {
  return display(world)?.actorLabel?.(name) ?? name.replace(/^\w/, s => s.toUpperCase())
}
export function set(params: Params, patch: Fields) {
  const next = new URLSearchParams(params)
  if ("step" in patch || "run" in patch) {
    for (const key of [...next.keys()]) {
      if (/^(?:close|command|event|provider|diff|(?:prompt|answer|wire|read)\d+|role.+)$/.test(key)) next.delete(key)
    }
  }
  for (const [key, value] of Object.entries(patch)) {
    if (value == null || value === "") next.delete(key)
    else next.set(key, String(value))
  }
  return "?" + next
}
export const listUrl = (p: Params, fields: Fields = {}) => set(p,
  { about:null, setup:null, opening:null, left: null, right: null, root: null, fork: null, run: null, step: null, tick: null, state: null, tab: null, page: "runs", ...fields })
export const paths = {
  grid: "M3 3h7v7H3zm11 0h7v7h-7zM3 14h7v7H3zm11 0h7v7h-7z",
  list: "M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1",
  box: "M12 2 2 7v10l10 5 10-5V7L12 2ZM2 7l10 5 10-5M12 12v10M7 4.5l10 5",
  data: "M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0m0 0v12a8 3 0 1 0 16 0V6M4 12a8 3 0 1 0 16 0",
  reload: "M20 4v6h-6M4 20v-6h6M20 10a8.3 8.3 0 0 0-15-3M4 14a8.3 8.3 0 0 0 15 3",
  up: "M12 20V4m-6 6 6-6 6 6", down: "M12 4v16m-6-6 6 6 6-6",
  right: "M9 5l7 7-7 7", left: "M15 5l-7 7 7 7", arrow: "M4 12h16m-6-6 6 6-6 6",
  more: "M6 9l6 6 6-6", close: "M6 6l12 12M6 18 18 6", check: "M4 13l5 5L20 6",
  search: "M3 10a7 7 0 1 0 14 0 7 7 0 1 0-14 0m12 5 6 6",
  filter: "M3 6h8m4 0h6M3 12h3m4 0h11M3 18h10m4 0h4M11 4h4v4h-4zM6 10h4v4H6zM13 16h4v4h-4z",
  alert: "M12 3 2 20h20L12 3Zm0 6v4m0 3v.5",
  time: "M2.5 12a9.5 9.5 0 1 0 19 0 9.5 9.5 0 1 0-19 0m9.5-6v6l4.5 2.5",
  eye: "M2 12Q12-3 22 12 12 27 2 12Zm7 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
  tool: "M4 7l5 5-5 5m8 0h8", text: "M3 4h18v13H9l-5 4v-4H3zm4 5h10M7 12h6",
  sparkle: "m10 4 2.2 6.8L19 13l-6.8 2.2L10 22l-2.2-6.8L1 13l6.8-2.2L10 4Zm9-3v7m-3.5-3.5h7",
  branch: "M6 7v10M6 15c0-4 12-2 12-8M4 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0m0 14a2 2 0 1 0 4 0 2 2 0 1 0-4 0M16 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  chart: "M3 3v18h18M6 15l5-5 4 3 6-8",
  stop: "M21 12H3m6 6-6-6 6-6M21 5v14",
  lock: "M5 10h14v11H5zm3 0V7a4 4 0 0 1 8 0v3m-4 4v3",
  sort: "M8 4v16m-4-12 4-4 4 4m4 12V4m-4 12 4 4 4-4",
  compare: "M3 4h7v16H3zm11 0h7v16h-7z",
  leaf: "M4 20 15 9M6 18C-1 6 13 4 21 3c-1 8-3 22-15 15Z",
  dash: "M5 12h14",
}
export const icon = (h: H, name: keyof typeof paths, size = 16) => h.svg.class("icon").attrs({
  viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-linecap": "round",
  "stroke-linejoin": "round", "stroke-width": "1.8", width: String(size), height: String(size), "aria-hidden": "true",
}).children(h.path.attr("d", paths[name]))

export function picker(h: H, p: Params, key: string, label: string, values: readonly (readonly [string, string])[],
  current?: string, patch: Fields = {}) {
  return h.label.class("picker").children(
    h.select.attr("aria-label", label).value(current ?? p.get(key) ?? "")
      .on("change", ({ value }) => set(p, { offset: null, ...patch, [key]: value }))
      .children(values.map(([id, name]) => h.option.attr("value", id).children(name))),
    icon(h, "more", 14))
}
export function badge(h:H, r:Run) {
  const model=r.type==="native" || r.type==="mcp"
  return h.span.class("actor-badge",model?"violet":r.type==="simultaneous"?"aqua":"forest")
    .attr("aria-hidden","true").children(icon(h,model?"sparkle":"tool",14))
}
export const actorName = (r:Run) => r.actorMetadata?.label ?? (shortActor(r.actor,r.world) || "Unknown")
export const identity = (h:H, r:Run) => h.span.class("actor").children(badge(h,r), actorName(r))
export const flagged = (r:Run) => r.status === "completed" && r.reason && display(r.world??"")?.reasonInStatus?.(r.reason)
export function status(h: H, r: Run, showFailure = true) {
  const outcome = showFailure && flagged(r) ? r.reason! : r.status
  return h.span.class("status", outcome===r.status?r.status:"negative").attr("title", words(r.status) + (r.reason ? " · " + words(r.reason) : ""))
    .children(h.span.class("dot"), words(outcome))
}
export const jsonBlock = (h:H, data:unknown) => h.pre.class("json").children(JSON.stringify(data, null, 2) ?? "Unavailable")
export const more = (h: H, p: Params, key: string, label: string, data: unknown) =>
  h.div.class("disclosure").children(h.button.class("disclose")
    .attr("aria-expanded", p.has(key) ? "true" : "false").on("click", set(p, { [key]: p.has(key) ? null : "1" }))
    .children(icon(h, p.has(key) ? "more" : "right", 14), label), p.has(key) && jsonBlock(h, data))

export const operation = (r:import("../runner/types.ts").Trace) => r.kind==="model" ? "Model reply" :
  r.kind==="read" ? r.operation.replace(/\.get$/,"") : r.operation
