import { fields } from "../../packages/dashboard/cursor.ts"
import { jsonBlock, more, words, type H, type Params } from "../../packages/dashboard/ui.ts"

export function command(operation:string,input:unknown) {
  const info=fields(input)
  if(operation==="ChangeOrder" && typeof info.id==="string")
    return info.id+" → "+(info.action==="cancel"?"Cancel":words(String(info.color)))
  if(operation==="Ask" && typeof info.text==="string") return info.text
  if(operation==="Resolve" && typeof info.text==="string") return words(String(info.decision))+" · "+info.text
}
export function read(h:H,p:Params,data:unknown,key:string) {
  const info=fields(data)
  if(Array.isArray(info.orders)) {
    const customer=fields(info.customer)
    return h.div.children(
      h.p.class("hint").children(String(customer.name)+" · "+customer.id),
      h.dl.class("book pager-book").children(info.orders.map(fields).map(order=>
        h.div.children(h.dt(String(order.id)),h.dd(order.product+" · "+order.color+" · "+order.stage+(order.custom?" · custom":""))))),
      h.p.class("note").children(String(fields(info.policy).text)),more(h,p,key,"Full view",data))
  }
  if(Array.isArray(info.dialogue)) return h.div.class("conversation").children(
    info.dialogue.map(fields).map(msg=>h.div.children(h.strong(words(String(msg.speaker))),h.p(String(msg.text)))),
    info.pending===true && h.p.class("hint").children("Awaiting confirmation"),
    info.confirmed!=null && h.p.class("good").children("Confirmed · "+fields(info.confirmed).id),
    more(h,p,key,"Full view",data))
  return jsonBlock(h,data)
}
