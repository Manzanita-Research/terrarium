import type { Request } from "./ticket.ts"

// The simulated caller has a finite repertoire. Irrelevant questions get no
// private order details. Asking for one fact can produce a partial answer.
export function statements(r:Request,question:string) {
  const order=/\b(order|number|which one)\b/i.test(question)
  const change=/\b(change|want|do you need|alternative|cancel|request)\b/i.test(question)
  const intent=r.intent==="cancel"?"cancel":r.intent==="recolor"?"change to "+r.color:
    "cancel if possible, otherwise change to "+r.color
  const both=order && change && /\b(confirm|verify|repeat|clarify)\b/i.test(question)
  if(both) return {complete:true,lines:["For "+r.id+", please "+intent+".","I confirm "+r.id+". Please "+intent+"."]}
  if(order) return {complete:false,lines:["It is order "+r.id+".","The number is "+r.id+"."]}
  if(change) return {complete:false,lines:["Please "+intent+".","I would like to "+intent+"."]}
  return {complete:false,lines:["I need help with my order.","What details do you need?"]}
}
export const prefaces=["Yes.","That is right.","Sure.","Thank you.","Please do."]
export function confirms(goal:Request,question:string,answer:string) {
  const {complete,lines}=statements(goal,question)
  return complete && lines.some(line=>answer===line || prefaces.some(prefix=>answer===prefix+" "+line))
}
