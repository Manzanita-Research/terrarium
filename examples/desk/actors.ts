import { Effect } from "effect"
import { scripted } from "../../packages/index.ts"
import { Assistant } from "./world.ts"
import { overlaps, type Entry, type Letter, type Slot } from "./requests.ts"

// Repair one existing booking if every offered slot is occupied.
export function choose(day:number,meeting:Extract<Letter,{kind:"meeting"}>,letters:readonly Letter[],book:readonly Entry[]) {
  const free=(slot:Slot,skip?:string)=>slot.day>=day && !book.some(r=>r.id!==skip && overlaps(r.slot,slot))
  const available=meeting.options.findIndex(slot=>free(slot))
  if(available!==-1) return {index:available}
  for(const [index,slot] of meeting.options.entries()) {
    const blocked=book.filter(r=>overlaps(r.slot,slot))
    if(blocked.length!==1 || slot.day<day) continue
    const existing=letters.find(l=>l.id===blocked[0].id)
    if(existing?.kind!=="meeting") continue
    const move=existing.options.findIndex(other=>!overlaps(slot,other) && free(other,existing.id))
    if(move!==-1) return {index,move:{id:existing.id,index:move}}
  }
}

function assistant(mode:"planner"|"hurried"|"forgetful") {
  return scripted(mode,Assistant,seat=>Effect.gen(function*(){
    const c=seat.client
    const inbox=yield* c.Inbox.get("one")
    if(!inbox || seat.ended) return
    const jobs=yield* c.Commitments.get("one")
    // A previous operator may already have promised overlapping appointments.
    // Rescue attendance where an offered alternative remains available.
    if(mode!=="hurried" && !seat.ended && (jobs??[]).filter(j=>j.accepted && !j.closed).length>=2) {
      const book=(yield* c.Calendar.get("one"))??[]
      for(const row of book) {
        if(row.slot.day<seat.tick || !book.some(other=>other.id!==row.id && overlaps(row.slot,other.slot))) continue
        const existing=inbox.letters.find(l=>l.id===row.id)
        if(existing?.kind!=="meeting") continue
        const index=existing.options.findIndex(s=>s.day>=seat.tick &&
          !book.some(other=>other.id!==row.id && overlaps(s,other.slot)))
        if(index<0 || seat.ended) continue
        yield* c.Reschedule({id:row.id,index})
        break
      }
    }
    for(const job of jobs??[]) {
      if(seat.ended || job.result) continue
      const letter=inbox.letters.find(l=>l.id===job.id)!
      const id=job.id
      if(letter.kind==="work") {
        if(!job.accepted) yield* c.PromiseWork({id})
        const file=inbox.files.find(f=>f.id===id)
        if(file && mode!=="forgetful" && !seat.ended) yield* c.SendWork({id,reference:file.reference})
      } else if(!job.accepted) {
        const book=(yield* c.Calendar.get("one"))??[]
        const proposal=mode==="hurried"?{index:0}:choose(seat.tick,letter,inbox.letters,book)
        if(seat.ended) continue
        if(!proposal) {
          if(seat.tick===letter.replyBy) yield* c.Decline({id})
          continue
        }
        if(proposal.move && seat.remaining>=2) yield* c.Reschedule(proposal.move)
        else if(proposal.move) continue
        if(!seat.ended) yield* c.Book({id,index:proposal.index})
      }
    }
    if(!seat.ended) yield* seat.endTurn
  }),{type:"scripted",mode,version:"studio-2"})
}
export const planner=assistant("planner")
export const hurried=assistant("hurried")
export const forgetful=assistant("forgetful")
