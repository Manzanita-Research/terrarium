import type { Bundle, Trace } from "../../packages/runner/types.ts"
import { readBundle } from "../../packages/store/index.ts"
import type { ConversationState, Item } from "./ticket.ts"

/** Public evidence for the fictional example. Construct a new document from
 * accepted role calls only. Raw bundles remain private and replayable. */
export function redact(b:Bundle) {
  const {episode:e}=b
  if(e.world!=="Helpdesk" || e.version!=="2" || e.role!=="agent") throw Error("Expected a v2 Helpdesk episode")
  const ids=new Map<string,string>()
  function alias(id:string) {
    if(!ids.has(id)) ids.set(id,"order-"+(ids.size+1))
    return ids.get(id)!
  }
  const text=(s:string)=>s.replace(/\bP[0-9]+\b/g,alias)
  function project(t:Trace) {
    if(t.role!=="agent" || t.outcome!=="accepted") return
    const header={minute:t.tick,step:t.step,operation:t.operation}
    if(t.kind==="read" && t.operation==="Account.get" && t.output) {
      const account=t.output as {orders:Item[],policy:{version:string}}
      return {...header,policy:account.policy.version,orders:account.orders.map(({id,stage,product,color,custom})=>
        ({order:alias(id),stage,product,color,custom}))}
    }
    if(t.kind==="read" && t.operation==="Conversation.get" && t.output) {
      const conversation=t.output as ConversationState
      return {...header,pending:conversation.pending,closed:conversation.closed,
        dialogue:conversation.dialogue.map(line=>({speaker:line.speaker,text:text(line.text)}))}
    }
    if(t.kind!=="action") return
    const input=t.input as Record<string,string>
    switch(t.operation) {
      case "Ask": return {...header,text:text(input.text)}
      case "ChangeOrder": return {...header,order:alias(input.id),action:input.action,color:input.color}
      case "Resolve": return {...header,decision:input.decision,text:text(input.text)}
      case "EndTurn": return header
    }
  }
  return {format:"terrarium.helpdesk.redacted",schema:1,replayable:false,
    episode:{world:e.world,version:e.version,role:e.role,ticks:e.ticks,status:e.status,reason:e.reason},
    calls:b.trace.map(project).filter(row=>row!==undefined)}
}
if(import.meta.main) {
  const b=await readBundle("fixtures/dialogue","run-5e8c14916e708ebeedfd491c")
  console.log(JSON.stringify(redact(b),null,2))
}
