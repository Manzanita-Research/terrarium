import { fields } from "../../packages/dashboard/cursor.ts"
import { jsonBlock, more, type H, type Params } from "../../packages/dashboard/ui.ts"

export function command(operation:string,input:unknown) {
  const args=fields(input)
  if(operation==="Rollback" && typeof args.target==="number") return String(args.service)+" → v"+args.target
}

export function read(h:H,p:Params,data:unknown,key:string) {
  const info=fields(data)
  const items=(k:string)=>Array.isArray(info[k]) ? info[k].map(fields) : []
  const line=(left:string,right:string)=>h.div.children(h.dt(left),h.dd(right))
  const readings=[
    ...items("health").map(r=>line(String(r.service),r.status==="red"?"Degraded":"Healthy")),
    ...items("services").map(r=>line(String(r.service),Array.isArray(r.dependsOn) && r.dependsOn.length?
      "Uses "+r.dependsOn.join(", "):"Independent")),
    ...items("releases").map(r=>line(String(r.service),
      (r.previous==null?"":"v"+r.previous+" → ")+"v"+r.current+" · Minute "+r.changedAt)),
    ...items("entries").reverse().map(r=>line(r.minute+" · "+r.service,String(r.text))),
  ]
  if(!readings.length) return jsonBlock(h,data)
  return h.div.children(
    Array.isArray(info.alerts) && info.alerts.map(a=>h.p.class("signal").children(String(a))),
    h.dl.class("book pager-book").children(readings),more(h,p,key,"Full view",data))
}
