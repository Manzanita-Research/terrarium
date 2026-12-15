import * as D from "@alchemy.run/domain"
import { Effect, Layer, Option, Schema as S } from "effect"
import { canonical, Check, compose, Judge, Phase, Score, World } from "../../packages/index.ts"
import { Account, checks, CloseTurn, Conversation, Ticket, validateScenario } from "./ticket.ts"
import { Caller, ConversationPolicy, Hotline, Quality, relay, rubricKey, rubrics, callerPrompt } from "./voices.ts"

const parts=compose("Helpdesk",{
  aggregates:[Ticket],views:[Account,Conversation,Hotline],policies:[ConversationPolicy],
})
export class Agent extends D.Api("Agent",{
  model:parts.model,commands:["Ask","ChangeOrder","Resolve","EndTurn"],views:["Account","Conversation"],streams:[],queries:[],
}) {}
const ignore=Effect.succeed(()=>Effect.void)
const observe=Effect.gen(function*(){
  const ref=Ticket.ref("one")
  const account=Option.getOrThrow(yield* (yield* Account).get(ref))
  const conversation=Option.getOrThrow(yield* (yield* Conversation).get(ref))
  const s=yield* (yield* Ticket).get("one")
  if(!account || !s.task) throw Error("Missing opening state")
  const orderMatches=canonical(s.orders)===canonical(s.task.target)
  const decisionMatches=s.decision===s.task.expected
  const success=orderMatches && decisionMatches && !s.findings.length
  return {visible:{account,conversation},grader:{
    target:s.task.target,expected:s.task.expected,decision:s.decision,orderMatches,decisionMatches,
    findings:s.findings,assessment:s.assessment,success,
  }}
})
type State=Effect.Success<typeof observe>
export const definition={
  ...parts,version:"2",scenarioVersions:["1"],config:S.Struct({}),
  validateScenario(data:Parameters<typeof validateScenario>[0]) {
    validateScenario(data)
    const quality=data.oracles!.ConversationQuality
    if(quality.prompt!==rubrics.get(rubricKey(quality.settings)) || data.oracles!.Caller.prompt!==callerPrompt)
      throw Error("Use the versioned caller and conversation rubric")
  },
  roles:{agent:Agent},unitMs:60_000,checkpointable:true,oracles:[Caller,Quality],graderViews:[Hotline],
  handlers:Layer.mergeAll(Account.toLayer(ignore),Conversation.toLayer(ignore),Hotline.toLayer(ignore),relay),
  phases:[Phase("AdvanceQueue",({tick,write})=>write("one",new CloseTurn({tick})))],
  observe,graders:[
    Score<State>("success",s=>Number(s.grader.success)),
    Score<State>("orderMatches",s=>Number(s.grader.orderMatches)),
    Score<State>("decisionMatches",s=>Number(s.grader.decisionMatches)),
    ...checks.map(name=>Check<State>(name,s=>!s.grader.findings.some(f=>f.check===name))),
    Judge<State>(Quality,s=>s.grader.assessment?.rating),
  ],
  stop:(s:State)=>s.grader.assessment?"reviewed":undefined,
}
export const Helpdesk=World(definition)
