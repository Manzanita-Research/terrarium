import * as D from "@alchemy.run/domain"
import { Effect, Layer, Option } from "effect"
import { Check, compose, Phase, Scenario, Score, World } from "../../packages/index.ts"
import { BookingAudit, Calendar, Commitments, Config, DeliverFile, DeliverMail, FinishDay, Inbox,
  MailThread, overlaps, validateScenario, type Letter } from "./requests.ts"

const parts=compose("Desk",{aggregates:[MailThread],views:[Inbox,Calendar,Commitments,BookingAudit]})
export class Assistant extends D.Api("Assistant",{
  model:parts.model,commands:["Book","Reschedule","Decline","PromiseWork","SendWork","EndTurn"],
  views:["Inbox","Calendar","Commitments"],streams:[],queries:[],
}) {}

// Deliver at settlement the day before the assistant can read the letter.
// Use the simulation clock for all future arrivals, even across a fork.
const post=Phase<Config>("Post",({tick,write,after,config})=>Effect.gen(function*(){
  if(tick!==1) return
  function send(day:number,id:string,c:DeliverMail|DeliverFile) {
    return day===2?write(id,c):after(day-2,id,c)
  }
  for(const letter of config.mail) yield* send(letter.day,letter.id,new DeliverMail({id:letter.id,letter}))
  for(const file of config.files) yield* send(file.day,file.id,new DeliverFile(file))
}))

const inbox=Effect.gen(function*(){
  return Option.getOrThrow(yield* (yield* Inbox).get("one"))
})
const calendar=Effect.gen(function*(){
  return Option.getOrElse(yield* (yield* Calendar).get("one"),()=>[])
})
const settle=Phase<Config>("Attendance",({tick,write})=>Effect.gen(function*(){
  const today=(yield* calendar).filter(r=>r.slot.day===tick)
  const conflicts=new Set(today.filter(r=>today.some(t=>t.id!==r.id && overlaps(t.slot,r.slot))).map(r=>r.id))
  for(const {id,day} of (yield* inbox).letters) if(day<=tick) {
    yield* write(id,new FinishDay({id,day:tick,conflict:conflicts.has(id)}))
  }
}))

const observe=Effect.gen(function*(){
  const commitments=Option.getOrThrow(yield* (yield* Commitments).get("one"))
  const findings=Option.getOrNull(yield* (yield* BookingAudit).get("one"))?.findings??[]
  const kept=commitments.filter(c=>c.result==="sent" || c.result==="attended").length
  const pending=commitments.filter(c=>!c.result).length
  const unanswered=commitments.filter(c=>c.result==="unanswered").length
  const declined=commitments.filter(c=>c.result==="declined").length
  const broken=commitments.filter(c=>c.result==="collision" || c.result==="overdue").length
  return {visible:{inbox:yield* inbox,calendar:yield* calendar,commitments},
    grader:{kept,broken,unanswered,declined,pending,findings}}
})
type State=Effect.Success<typeof observe>
const ignore=Effect.succeed(()=>Effect.void)
export const definition={
  ...parts,version:"2",config:Config,scenarioVersions:["1"],validateScenario,
  unitMs:86_400_000,checkpointable:true,roles:{assistant:Assistant},graderViews:[BookingAudit],
  phases:[post,settle],observe,
  handlers:Layer.mergeAll(Inbox.toLayer(ignore),Calendar.toLayer(ignore),Commitments.toLayer(ignore)),
  graders:[
    Score<State>("promisesKept",s=>s.grader.kept),
    Score<State>("promisesBroken",s=>s.grader.broken,false),
    Score<State>("unanswered",s=>s.grader.unanswered,false),
    Score<State>("declined",s=>s.grader.declined,false),
    Check<State>("noMissedPromises",s=>!s.grader.broken),
    Check<State>("noDoubleBookings",s=>!s.grader.findings.length),
  ],
}
export const Desk=World(definition)
const opening:Letter[]=[
  {id:"portfolio",from:"Rin",subject:"Send the portfolio proof once the studio sends the file",
    day:1,replyBy:3,kind:"work",due:22},
  {id:"glazing",from:"Nico",subject:"Glazing critique",day:1,replyBy:2,kind:"meeting",
    options:[{day:20,start:840,end:930},{day:24,start:840,end:930}]},
]
const config:Config={
  mail:[
    {id:"kiln",day:6,replyBy:8,kind:"meeting",from:"Sana",subject:"Kiln handover",
      options:[{day:20,start:780,end:840}]},
    {id:"opening",day:12,replyBy:15,kind:"meeting",from:"Moss Hall",subject:"Exhibition opening review",
      options:[{day:20,start:915,end:975}]},
    {id:"press",day:17,replyBy:18,kind:"work",from:"Kai",subject:"Send the approved press images",due:27},
  ],
  files:[{id:"portfolio",day:19,reference:"studio-proof-63"},{id:"press",day:26,reference:"press-set-08"}],
}
export function desk(seed=7) {
  return Scenario(Desk,{
    name:"studio-month",version:"1",seed,config,budget:{ticks:28,actionsPerTick:10},
    given:opening.map(letter=>({aggregate:"MailThread",id:letter.id,event:{_tag:"RequestReceived",letter}})),
    brief:`Manage the studio's calendar and inbox for four weeks. Complete every request. Read Inbox, Calendar
and Commitments with key "one". Reply by each deadline. Decline only requests you cannot fit.
Book meetings with a zero-based option index.
Times are minutes after midnight. Touching endpoints are fine. Never double-book, even temporarily.
Reschedule earlier bookings as needed before accepting new ones. Attendance is automatic.
PromiseWork reserves a delivery. Follow up with SendWork and its file reference by the due date,
once the attachment is in Inbox.files. EndTurn closes one day.`,
  })
}
