import type { Bundle, Trace } from "../runner/types.ts"
import { isRejection } from "../runner/metrics.ts"
import { set, type Params } from "./ui.ts"

export const fields = (data: unknown): Record<string, unknown> =>
  data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : {}
export function cash(data: unknown) {
  const c = fields(fields(data).dashboard).cashCents
  return typeof c === "number" ? c : undefined
}
/** Use recorded clock metadata. Early Kiosk and Lemonade files predate this field. */
export const dayName = (world:string, unitMs?:number) => unitMs===60_000?"Minute":
  unitMs===3_600_000?"Hour":unitMs===604_800_000?"Week":unitMs===86_400_000 ||
    (!unitMs && ["Kiosk","Lemonade"].includes(world))?"Day":"Tick"
export const rejectedWrite=(row:Trace)=>row.kind==="system" && !["accepted","pending","interrupted","duplicate"].includes(row.outcome)
export const rejected=(row:Trace)=>isRejection(row) || rejectedWrite(row)
export const meaningful = (row:Trace) => row.kind === "action" && row.operation !== "EndTurn"
export const end = (b:Bundle) => Math.max(b.episode.ticks, b.trace.at(-1)?.tick ?? 0, b.snapshots.at(-1)?.tick ?? 0)
export function tickFocus(b: Bundle, tick: number) {
  const rows = b.trace.filter(t=>t.tick===tick)
  return rows.find(rejected) ?? rows.find(t=>t.kind==="oracle") ?? rows.find(meaningful) ?? rows[0]
}
export function cursor(b: Bundle, p:Params) {
  const wanted = p.has("step") ? b.trace.find(r=>r.step===Number(p.get("step"))) : undefined
  const final = end(b)
  const tick = wanted?.tick ?? Math.max(0,Math.min(final, Number.parseInt(p.get("tick") ?? "") >= 0 ?
    Number.parseInt(p.get("tick")!) : final))
  const row = wanted ?? tickFocus(b,tick)
  return { row, tick, final, missing: p.has("step") && !wanted }
}
export const at = (p:Params, row?:Trace, tick = row?.tick ?? 0) =>
  set(p,{step:row?.step, tick:row ? null : tick, command:null, provider:null, event:null, diff:null})
export function markers(b:Bundle) {
  const by = new Map<number,{ rejection?: Trace, oracle?: Trace, limit?: string, failure?:Trace|string }>()
  function item(tick:number) {
    if (!by.has(tick)) by.set(tick,{})
    return by.get(tick)!
  }
  for(const t of b.trace) {
    if (rejected(t)) item(t.tick).rejection ??= t
    if (t.kind==="oracle") item(t.tick).oracle ??= t
  }
  for(const t of b.episode.turns) if (t.boundary==="action-limit") item(t.tick).limit="Action limit"
  if (b.episode.status==="limited") item(end(b)).limit=b.episode.reason
  const failure=b.episode.failure
  if (failure) item(failure.tick).failure=b.trace.find(t=>t.step===failure.step && t.tick===failure.tick) ?? failure.tag
  return by
}
export function landmarks(b:Bundle) {
  const events = new Map(b.events.filter(e=>fields(e.event)._tag==="Ordered")
    .map(e=>[e.envelope.commandId,Number(fields(e.event).costCents)]))
  return {
    spend: b.trace.filter(r=>r.kind==="action" && r.outcome==="accepted" && r.commandId && events.has(r.commandId))
      .sort((a,b)=>events.get(b.commandId!)! - events.get(a.commandId!)!)[0],
    rejection: b.trace.find(rejected),
    supplier: b.trace.find(t=>t.kind==="oracle"),
  }
}
