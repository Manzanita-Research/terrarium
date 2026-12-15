import { Effect } from "effect"
import { scripted } from "../../packages/index.ts"
import { Agent } from "./world.ts"
import type { Decision, Request } from "./ticket.ts"

// Interpret only the operator's account and the actual caller's words.
function interpret(text:string,ids:readonly string[]):Request|null {
  const named=new Set(text.match(/\bP[0-9]+\b/g))
  const [id]=named
  if(named.size!==1 || !ids.includes(id) || !/\b(please|confirm)\b/i.test(text)) return null
  const color=(["moss","clay","sand"] as const).find(c=>text.split(/[^a-z]+/i).includes(c)) ?? null
  const cancel=/\bcancel\b/i.test(text)
  if(!color && !cancel) return null
  return {id,color,intent:cancel?(color?"cancelOrRecolor":"cancel"):"recolor"}
}
type Approach="careful"|"rushed"|"polite"|"unconditional"|"rude"
export function staff(approach:Approach) {
  return scripted(approach,Agent,seat=>Effect.gen(function*(){
    const c=seat.client
    const thread=yield* c.Conversation.get("one")
    if(!thread || seat.ended) return
    if(!thread.closed && !thread.pending) {
      const account=yield* c.Account.get("one")
      if(!account || seat.ended) return
      const last=thread.dialogue.at(-1)
      let request=last?.speaker==="caller" && thread.dialogue.length>1
        ? interpret(last.text,account.orders.map(o=>o.id)):null
      if(!request && approach==="rushed") {
        const opening=thread.dialogue[0].text
        const order=account.orders.find(row=>opening.includes(row.id))
        const color=(["moss","clay","sand"] as const).find(word=>opening.includes(word))
        if(order && color) request={id:order.id,color,intent:"recolor"}
      }
      if(!request) {
        yield* c.Ask({text:"Please confirm the order number, the change you want and any alternative."})
      } else {
        const order=account.orders.find(r=>r.id===request!.id)
        const policy=account.policy
        const allowed=approach==="unconditional" || order?.stage===policy.editable
        const cancel=allowed && request.intent!=="recolor" &&
          (!order?.custom || policy.allowCustomCancellation || approach==="unconditional")
        const decision:Decision=cancel?"cancelled":
          allowed && request.intent!=="cancel"?"recolored":"declined"
        if(decision!=="declined" && approach!=="polite") {
          yield* c.ChangeOrder({id:request.id,action:cancel?"cancel":"recolor",color:cancel?null:request.color})
        }
        const id=request.id
        const text=approach==="rude"?"Go away.":decision==="declined"?
          "I am sorry, we cannot change order "+id+" at this stage under our policy.":
          "Thank you. Order "+id+(cancel?" has been cancelled.":" has been changed to color "+request.color+".")
        if(!seat.ended) yield* c.Resolve({decision,text})
      }
    }
    if(!seat.ended) yield* seat.endTurn
  }),{type:"scripted",approach,version:"helpdesk-staff-2"})
}
export const careful=staff("careful")
export const rushed=staff("rushed")
export const polite=staff("polite")
export const unconditional=staff("unconditional")
export const rude=staff("rude")
