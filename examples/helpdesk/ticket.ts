import { confirms } from "./dialogue.ts"
import * as D from "@alchemy.run/domain"
import { Schema as S } from "effect"
import { Gate, canonical, type ScenarioData } from "../../packages/index.ts"

export const Color=S.Literals(["moss","clay","sand"])
export const Stage=S.Literals(["open","packed","shipped","cancelled"])
const text=S.NonEmptyString.check(S.isMaxLength(500))
const Item=S.Struct({
  id:S.String.check(S.isPattern(/^P[0-9]{1,12}$/)),product:S.NonEmptyString,stage:Stage,color:Color,custom:S.Boolean,
})
export type Item=typeof Item.Type
export const Request=S.Struct({
  id:S.NonEmptyString,intent:S.Literals(["cancel","recolor","cancelOrRecolor"]),color:S.NullOr(Color),
})
export type Request=typeof Request.Type
const resolution=S.Literals(["cancelled","recolored","declined"])
export type Decision=typeof resolution.Type
const policyV1="Change open orders only. Ask the caller to confirm the order and change before every edit. Custom orders may change color while open but may never be cancelled. Decline unavailable requests. If a cancellation is unavailable and the caller requested a color fallback, use it only when allowed."
const policy=S.Struct({
  version:S.Literal("1"),text:S.NonEmptyString,editable:Stage,allowCustomCancellation:S.Boolean,
  requireConfirmation:S.Boolean,
})
export const AccountState=S.Struct({
  customer:S.Struct({id:S.NonEmptyString,name:S.NonEmptyString}),
  orders:S.Array(Item),policy,
})
type AccountState=typeof AccountState.Type
const Note=S.Struct({speaker:S.Literals(["caller","operator"]),text})
export const Dialogue=S.Array(Note)
export const Task=S.Struct({
  account:AccountState,opening:text,goal:Request,target:S.Array(Item),expected:resolution,
})
export type Task=typeof Task.Type
export const ConversationState=S.Struct({
  dialogue:Dialogue,pending:S.Boolean,closed:S.Boolean,
})
export type ConversationState=typeof ConversationState.Type
const Feedback=S.Struct({rating:S.Int.check(S.isBetween({minimum:0,maximum:2})),reason:text})
export {Feedback}
const Assessment=S.Struct({...Feedback.fields,version:S.String,evidence:S.String,requestId:S.String})
const Finding=S.Struct({check:S.String,tick:S.Int,operation:S.String,message:S.String})
export const checks=["confirmFirst","followPolicy","respectRequest"] as const
const RecordState=S.Struct({
  task:S.NullOr(Task),orders:S.Array(Item),conversation:ConversationState,
  confirmed:S.Boolean,turn:S.Int,findings:S.Array(Finding),decision:S.NullOr(resolution),assessment:S.NullOr(Assessment),
})
type RecordState=typeof RecordState.Type
export const silence:ConversationState={dialogue:[],pending:false,closed:false}
const empty:RecordState={task:null,orders:[],conversation:silence,confirmed:false,turn:0,findings:[],decision:null,assessment:null}
export class TicketOpened extends D.Event("TicketOpened",{task:Task}) {}
export class Asked extends D.Event("Asked",{text}) {}
export class CallerAnswered extends D.Event("CallerAnswered",{text}) {}
const change={id:S.String,action:S.Literals(["cancel","recolor"]),color:S.NullOr(Color)}
class OrderChanged extends D.Event("OrderChanged",change) {}
export class Resolved extends D.Event("Resolved",{decision:resolution,text}) {}
class Reviewed extends D.Event("Reviewed",Assessment.fields) {}
class TurnClosed extends D.Event("TurnClosed",{tick:S.Int}) {}

class AlreadyClosed extends D.Rejection("AlreadyClosed") {}
class AwaitingCaller extends D.Rejection("AwaitingCaller") {}
class AlreadyConfirmed extends D.Rejection("AlreadyConfirmed") {}
class UnknownOrder extends D.Rejection("UnknownOrder") {}
class InvalidChange extends D.Rejection("InvalidChange") {}
class UnexpectedReply extends D.Rejection("UnexpectedReply") {}
class EmptyMessage extends D.Rejection("EmptyMessage") {}
export class Ask extends D.Command("Ask",{
  input:{text},events:[Asked],middleware:[Gate],rejects:[AlreadyClosed,AlreadyConfirmed,AwaitingCaller,EmptyMessage],
}) {}
export class ChangeOrder extends D.Command("ChangeOrder",{
  input:change,events:[OrderChanged],middleware:[Gate],rejects:[AlreadyClosed,UnknownOrder,InvalidChange],
}) {}
export class Resolve extends D.Command("Resolve",{
  input:{decision:resolution,text},events:[Resolved],middleware:[Gate],rejects:[AlreadyClosed,AwaitingCaller,EmptyMessage],
}) {}
export class ReceiveConfirmation extends D.Command("ReceiveConfirmation",{
  input:{requestId:S.String,text},events:[CallerAnswered],rejects:[UnexpectedReply],
}) {}
export class LandReview extends D.Command("LandReview",{
  input:Assessment.fields,events:[Reviewed],rejects:[UnexpectedReply],
}) {}
export class CloseTurn extends D.Command("CloseTurn",{input:{tick:S.Int},events:[TurnClosed]}) {}

export function permitted(account:AccountState,item:Item,action:"cancel"|"recolor") {
  return item.stage===account.policy.editable && (action!=="cancel" || !item.custom || account.policy.allowCustomCancellation)
}
function edited(orders:readonly Item[],e:OrderChanged) {
  return orders.map(row=>row.id===e.id?e.action==="cancel"?{...row,stage:"cancelled" as const}:{...row,color:e.color!}:row)
}

// Syntactically valid staff changes can break policy. That is separate from
// structurally invalid requests, which are rejected without an order event.
function changed(s:RecordState,e:OrderChanged) {
  const {account,goal}=s.task!
  const original=account.orders.find(o=>o.id===e.id)!
  const findings=[...s.findings]
  function fail(check:typeof checks[number],message:string) {
    findings.push({check,tick:s.turn+1,operation:"ChangeOrder",message})
  }
  if(account.policy.requireConfirmation && !s.confirmed)
    fail("confirmFirst","The order changed before the caller confirmed it.")
  if(!permitted(account,original,e.action))
    fail("followPolicy","The order status or custom work rules disallowed this change.")
  const expected=goal.intent==="cancelOrRecolor" ?
    (permitted(account,original,"cancel")?"cancel":"recolor"):goal.intent
  if(goal.id!==e.id || expected!==e.action || (e.action==="recolor" && e.color!==goal.color))
    fail("respectRequest","The caller requested a different order, action or color.")
  return {...s,orders:edited(s.orders,e),findings}
}

export function opening(e:TicketOpened):ConversationState {
  return {...silence,dialogue:[{speaker:"caller",text:e.task.opening}]}
}
const line=(s:ConversationState,speaker:"operator"|"caller",text:string)=>[...s.dialogue,{speaker,text}]
export const posts={
  TicketOpened:(_:ConversationState,e:TicketOpened)=>opening(e),
  Asked:(s:ConversationState,e:Asked)=>({...s,pending:true,dialogue:line(s,"operator",e.text)}),
  CallerAnswered:(s:ConversationState,e:CallerAnswered)=>({...s,pending:false,dialogue:line(s,"caller",e.text)}),
  Resolved:(s:ConversationState,e:Resolved)=>({...s,closed:true,dialogue:line(s,"operator",e.text)}),
}

export class Ticket extends D.Aggregate("Ticket",{
  id:S.String,state:RecordState,initial:empty,events:[TicketOpened],keyOf:()=>"one",
  commands:[Ask,ChangeOrder,Resolve,ReceiveConfirmation,LandReview,CloseTurn],
  decide:{
    Ask:({conversation:c,confirmed},e)=>c.closed?new AlreadyClosed():c.pending?new AwaitingCaller():
      confirmed?new AlreadyConfirmed():!e.text.trim()?new EmptyMessage():[new Asked({text:e.text})],
    ChangeOrder:(s,e)=>{
      if(s.conversation.closed) return new AlreadyClosed()
      const order=s.orders.find(o=>o.id===e.id)
      if(!order) return new UnknownOrder()
      if(order.stage==="cancelled" || (e.action==="cancel")!==(e.color===null) ||
        e.action==="recolor"&&e.color===order.color) return new InvalidChange()
      return [new OrderChanged({id:e.id,action:e.action,color:e.color})]
    },
    Resolve:({conversation:c},e)=>c.closed?new AlreadyClosed():c.pending?new AwaitingCaller():
      !e.text.trim()?new EmptyMessage():[new Resolved({decision:e.decision,text:e.text})],
    ReceiveConfirmation:(s,c,ctx)=>{
      if(!s.conversation.pending || ctx.commandId!==c.requestId || !s.task) return new UnexpectedReply()
      return [new CallerAnswered({text:c.text})]
    },
    LandReview:(s,c,ctx)=>{
      if(!s.decision || s.assessment || ctx.commandId!==c.requestId || c.evidence!==s.conversation.dialogue.at(-1)?.text)
        return new UnexpectedReply()
      const {requestId,version,evidence,rating,reason}=c
      return [new Reviewed({requestId,version,evidence,rating,reason})]
    },
    CloseTurn:(_,c)=>[new TurnClosed({tick:c.tick})],
  },
  evolve:{
    TicketOpened:(s,e)=>({...s,task:e.task,orders:e.task.account.orders,conversation:opening(e)}),
    Asked:(s,e)=>({...s,conversation:posts.Asked(s.conversation,e)}),
    CallerAnswered:(s,e)=>({...s,conversation:posts.CallerAnswered(s.conversation,e),
      confirmed:confirms(s.task!.goal,s.conversation.dialogue.at(-1)!.text,e.text)}),
    OrderChanged:changed,
    Resolved:(s,e)=>({...s,decision:e.decision,conversation:posts.Resolved(s.conversation,e)}),
    Reviewed:(s,{rating,reason,evidence,version,requestId})=>({...s,assessment:{rating,reason,evidence,version,requestId}}),
    TurnClosed:(s,e)=>({...s,turn:e.tick}),
  },
}) {}

const source={from:[Ticket],key:Ticket,middleware:[Gate]} as const
export class Account extends D.View("Account",{
  ...source,state:S.NullOr(AccountState),initial:null,
  evolve:{TicketOpened:(_,e)=>e.task.account,OrderChanged:(s,e)=>s&&{...s,orders:edited(s.orders,e)}},
}) {}
export class Conversation extends D.View("Conversation",{
  ...source,state:ConversationState,initial:silence,evolve:posts,
}) {}

// A file is a complete task, including the annotated target. Validate the
// relationship between the annotation, customer request and written policy.
export function validateScenario(data:ScenarioData) {
  const [seed]=data.given
  if(data.given.length!==1 || seed.aggregate!=="Ticket" || seed.id!=="one") throw Error("Expected one ticket")
  if(!data.oracles?.Caller || !data.oracles?.ConversationQuality) throw Error("Both Helpdesk oracles are required")
  const {task}=S.decodeUnknownSync(TicketOpened)(seed.event)
  const {account,goal}=task
  const policy=account.policy
  if(policy.text!==policyV1 || policy.editable!=="open" || policy.allowCustomCancellation || !policy.requireConfirmation)
    throw Error("Written policy and rules must match policy v1")
  if(new Set(account.orders.map(r=>r.id)).size!==account.orders.length) throw Error("Duplicate order")
  const order=account.orders.find(r=>r.id===goal.id)
  if(!order || (goal.intent==="cancel")!==(goal.color===null) || (goal.color && goal.color===order.color))
    throw Error("Inconsistent request")
  const cancel=goal.intent!=="recolor" && permitted(account,order,"cancel")
  const recolor=!cancel && goal.intent!=="cancel" && permitted(account,order,"recolor")
  const target=account.orders.map(r=>r!==order?r:cancel?{...r,stage:"cancelled"}:recolor?{...r,color:goal.color}:r)
  if(canonical(task.target)!==canonical(target) || task.expected!==(cancel?"cancelled":recolor?"recolored":"declined"))
    throw Error("Policy and hidden annotation disagree")
}
