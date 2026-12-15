import * as D from "@alchemy.run/domain"
import { Schema as S } from "effect"
import { Gate, type ScenarioData } from "../../packages/core/index.ts"

const positive=S.Int.check(S.isGreaterThan(0))
const key=S.NonEmptyString.check(S.isPattern(/^[a-z][a-z0-9-]{0,39}$/))
const Slot=S.Struct({day:positive,start:S.Int,end:S.Int})
export type Slot=typeof Slot.Type
export const overlaps=(a:Slot,b:Slot)=>a.day===b.day && a.start<b.end && b.start<a.end
const fields={id:key,from:S.NonEmptyString,subject:S.NonEmptyString,day:positive,replyBy:positive}
export const Letter=S.Union([
  S.Struct({...fields,kind:S.Literal("meeting"),options:S.NonEmptyArray(Slot)}),
  S.Struct({...fields,kind:S.Literal("work"),due:positive}),
])
export type Letter=typeof Letter.Type
const file={id:key,day:positive,reference:S.NonEmptyString}
export const Config=S.Struct({mail:S.Array(Letter),files:S.Array(S.Struct(file))})
export type Config=typeof Config.Type

export class RequestReceived extends D.Event("RequestReceived",{letter:Letter}) {}
class FileReceived extends D.Event("FileReceived",file) {}
class Declined extends D.Event("Declined",{id:key,day:positive}) {}
class WorkPromised extends D.Event("WorkPromised",{id:key,day:positive,due:positive}) {}
class WorkSent extends D.Event("WorkSent",{id:key,day:positive,reference:S.String}) {}
const time={id:key,day:positive,index:S.Int,slot:Slot}
class Booked extends D.Event("Booked",time) {}
class Moved extends D.Event("Moved",time) {}
class DateChanged extends D.Event("DateChanged",{day:positive}) {}
const outcome=S.Literals(["attended","collision","unanswered","overdue"])
class Closed extends D.Event("RequestClosed",{id:key,day:positive,result:outcome}) {}

class UnknownRequest extends D.Rejection("UnknownRequest") {}
class NotAvailable extends D.Rejection("NotAvailable") {}
class NoSuchTime extends D.Rejection("NoSuchTime") {}
class NoMaterials extends D.Rejection("NoMaterials") {}
class WrongReference extends D.Rejection("WrongReference") {}
class BadDelivery extends D.Rejection("BadDelivery") {}
const id={id:key}
const staff={middleware:[Gate],rejects:[UnknownRequest,NotAvailable]} as const
const booking={input:{...id,index:S.Int},middleware:[Gate],rejects:[...staff.rejects,NoSuchTime]} as const
export class Book extends D.Command("Book",{...booking,events:[Booked]}) {}
export class Reschedule extends D.Command("Reschedule",{...booking,events:[Moved]}) {}
export class Decline extends D.Command("Decline",{...staff,input:id,events:[Declined]}) {}
export class PromiseWork extends D.Command("PromiseWork",{...staff,input:id,events:[WorkPromised]}) {}
export class SendWork extends D.Command("SendWork",{
  ...staff,input:{...id,reference:S.String},events:[WorkSent],rejects:[...staff.rejects,NoMaterials,WrongReference],
}) {}
export class DeliverMail extends D.Command("DeliverMail",{
  input:{...id,letter:Letter},events:[RequestReceived],rejects:[BadDelivery],
}) {}
export class DeliverFile extends D.Command("DeliverFile",{
  input:file,events:[FileReceived],rejects:[BadDelivery],
}) {}
export class FinishDay extends D.Command("FinishDay",{
  input:{...id,day:positive,conflict:S.Boolean},events:[DateChanged,Closed],rejects:[BadDelivery],
}) {}

const State=S.Struct({letter:S.NullOr(Letter),day:positive,accepted:S.Boolean,slot:S.NullOr(Slot),
  reference:S.NullOr(S.String),done:S.Boolean})
type State=typeof State.Type
const initial:State={letter:null,day:1,accepted:false,slot:null,reference:null,done:false}
function appointment(s:State,c:Book|Reschedule) {
  if(!s.letter) return new UnknownRequest()
  if(s.done || s.letter.kind!=="meeting" || s.accepted!==(c._tag==="Reschedule")) return new NotAvailable()
  const slot=s.letter.options[c.index]
  if(!slot || slot.day<s.day ||
    s.slot && slot.day===s.slot.day && slot.start===s.slot.start && slot.end===s.slot.end) return new NoSuchTime()
  return {id:c.id,index:c.index,day:s.day,slot}
}

// One aggregate stream per thread. Its clock advances only through FinishDay.
// The actor never supplies a date, the attendance result or the required file.
export class MailThread extends D.Aggregate("MailThread",{
  id:key,keyOf:c=>c.id,initial,state:State,
  commands:[DeliverMail,DeliverFile,Book,Reschedule,Decline,PromiseWork,SendWork,FinishDay],
  decide:{
    DeliverMail:(s,{id,letter})=>s.letter || letter.id!==id?new BadDelivery():[new RequestReceived({letter})],
    DeliverFile:(s,c)=>s.reference || s.letter?.kind!=="work" || c.day!==s.day+1 ? new BadDelivery():
      [new FileReceived({id:c.id,day:c.day,reference:c.reference})],
    Book:(s,c)=>{
      const result=appointment(s,c)
      return "slot" in result?[new Booked(result)]:result
    },
    Reschedule:(s,c)=>{
      const result=appointment(s,c)
      return "slot" in result?[new Moved(result)]:result
    },
    Decline:(s,c)=>!s.letter?new UnknownRequest():s.done||s.accepted?
      new NotAvailable():[new Declined({id:c.id,day:s.day})],
    PromiseWork:(s,c)=>!s.letter?new UnknownRequest():s.done||s.accepted||s.letter.kind!=="work"?
      new NotAvailable():[new WorkPromised({id:c.id,day:s.day,due:s.letter.due})],
    SendWork:(s,c)=>!s.letter?new UnknownRequest():s.done||!s.accepted||s.letter.kind!=="work"?
      new NotAvailable():!s.reference?new NoMaterials():s.reference!==c.reference?new WrongReference():
        [new WorkSent({id:c.id,day:s.day,reference:c.reference})],
    FinishDay:(s,{id,day,conflict})=>{
      if(!s.letter || day!==s.day) return new BadDelivery()
      if(!s.done) {
        const close=(result:typeof outcome.Type)=>[new Closed({id,day,result})]
        if(!s.accepted && day>=s.letter.replyBy) return close("unanswered")
        if(s.slot && day===s.slot.day) return close(conflict?"collision":"attended")
        if(s.letter.kind==="work" && day>=s.letter.due) return close("overdue")
      }
      return [new DateChanged({day:day+1})]
    },
  },
  evolve:{
    RequestReceived:(_,e)=>({...initial,letter:e.letter,day:e.letter.day}),
    FileReceived:(s,e)=>({...s,reference:e.reference}),
    Booked:(s,e)=>({...s,slot:e.slot,accepted:true}),
    Moved:(s,e)=>({...s,slot:e.slot}),
    Declined:s=>({...s,done:true}),
    WorkPromised:s=>({...s,accepted:true}),
    WorkSent:s=>({...s,done:true}),
    RequestClosed:s=>({...s,done:true,day:s.day+1}),
    DateChanged:(s,e)=>({...s,day:e.day}),
  },
}) {}

const all={from:[MailThread],key:S.String,keyOf:{MailThread:()=>"one"}} as const
const visible={...all,middleware:[Gate]} as const
export class Inbox extends D.View("Inbox",{
  ...visible,state:S.Struct({letters:S.Array(Letter),files:S.Array(S.Struct(file))}),initial:{letters:[],files:[]},
  evolve:{
    RequestReceived:(s,e)=>({...s,letters:[...s.letters,e.letter]}),
    FileReceived:(s,{id,day,reference})=>({...s,files:[...s.files,{id,day,reference}]}),
  },
}) {}

const Entry=S.Struct({id:key,index:S.Int,slot:Slot})
export type Entry=typeof Entry.Type
function place(s:readonly Entry[],{id,index,slot}:Entry) {
  return [...s.filter(r=>r.id!==id),{id,index,slot}].sort((a,b)=>a.slot.day-b.slot.day || a.slot.start-b.slot.start)
}
export class Calendar extends D.View("Calendar",{
  ...visible,state:S.Array(Entry),initial:[],evolve:{Booked:place,Moved:place},
}) {}

const Reply=S.Struct({id:key,accepted:S.NullOr(positive),due:positive,
  result:S.NullOr(S.Literals(["attended","sent","collision","unanswered","overdue","declined"])),closed:S.NullOr(positive)})
type Reply=typeof Reply.Type
const update=(s:readonly Reply[],id:string,change:Partial<Reply>)=>s.map(r=>r.id===id?{...r,...change}:r)
export class Commitments extends D.View("Commitments",{
  ...visible,state:S.Array(Reply),initial:[],
  evolve:{
    RequestReceived:(s,{letter:l})=>[...s,{id:l.id,accepted:null,due:l.replyBy,result:null,closed:null}],
    Booked:(s,e)=>update(s,e.id,{accepted:e.day,due:e.slot.day}),
    Moved:(s,e)=>update(s,e.id,{due:e.slot.day}),
    Declined:(s,e)=>update(s,e.id,{result:"declined",closed:e.day}),
    WorkPromised:(s,e)=>update(s,e.id,{accepted:e.day,due:e.due}),
    WorkSent:(s,e)=>update(s,e.id,{result:"sent",closed:e.day}),
    RequestClosed:(s,e)=>update(s,e.id,{result:e.result,closed:e.day}),
  },
}) {}

const Audit=S.Struct({slots:S.Array(Entry),findings:S.Array(S.Struct({
  tick:positive,operation:S.String,check:S.String,message:S.String,
}))})
function review(s:typeof Audit.Type,e:Booked|Moved) {
  const operation=e._tag==="Booked"?"Book":"Reschedule"
  const conflicts=s.slots.filter(r=>r.id!==e.id && overlaps(r.slot,e.slot))
  return {slots:place(s.slots,e),findings:[...s.findings,...conflicts.map(row=>({
    tick:e.day,operation,check:"noDoubleBookings",
    message:e.id+" and "+row.id+" overlap on day "+e.slot.day+".",
  }))]}
}
export class BookingAudit extends D.View("BookingAudit",{
  ...all,state:Audit,initial:{slots:[],findings:[]},evolve:{Booked:review,Moved:review},
}) {}

export function validateScenario(data:ScenarioData,config:Config) {
  const ids=new Set<string>()
  const letters=data.given.map(g=>{
    if(g.aggregate!=="MailThread") throw Error("Expected opening mail")
    const {letter}=S.decodeUnknownSync(RequestReceived)(g.event)
    if(g.id!==letter.id || letter.day!==1) throw Error("Invalid opening mail")
    return letter
  })
  if(!letters.length || config.mail.some(l=>l.day===1)) throw Error("Put day one mail in given")
  const horizon=data.budget.ticks
  const files=new Map(config.files.map(f=>[f.id,f]))
  if(files.size!==config.files.length) throw Error("Duplicate materials")
  for(const l of [...letters,...config.mail]) {
    if(ids.has(l.id) || l.day>l.replyBy || l.replyBy>horizon) throw Error("Invalid request "+l.id)
    ids.add(l.id)
    if(l.kind==="work") {
      const file=files.get(l.id)
      if(!file || file.day<=l.day || file.day>l.due || l.due<l.replyBy || l.due>horizon)
        throw Error("Invalid work deadline or file "+l.id)
      files.delete(l.id)
    } else for(const s of l.options) {
      if(s.start<0 || s.start>=s.end || s.end>1440 || s.day<l.replyBy || s.day>horizon)
        throw Error("Invalid appointment "+l.id)
    }
  }
  if(files.size) throw Error("File without corresponding work")
}
