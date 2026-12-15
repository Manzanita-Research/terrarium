import { fields } from "../../packages/dashboard/cursor.ts"
import { jsonBlock, more, words, type H, type Params } from "../../packages/dashboard/ui.ts"

function time(raw:unknown) {
  const minutes=Number(raw)
  return String(Math.floor(minutes/60)).padStart(2,"0")+":"+String(minutes%60).padStart(2,"0")
}
function slot(data:unknown) {
  const row=fields(data)
  return "Day "+row.day+" · "+time(row.start)+"–"+time(row.end)
}
export function command(operation:string,input:unknown) {
  const row=fields(input)
  if(operation==="Book" || operation==="Reschedule") return words(String(row.id))+" → option "+row.index
  if(operation==="PromiseWork" || operation==="Decline") return words(String(row.id))
  if(operation==="SendWork") return words(String(row.id))+" · "+row.reference
}

export function read(h:H,p:Params,data:unknown,key:string) {
  const box=fields(data)
  const line=(subject:unknown,label:string)=>h.div.children(h.dt(words(String(subject))),h.dd(label))
  if(Array.isArray(data)) return h.div.children(data.length?h.dl.class("book view-list").children(
    data.map(fields).map(r=>line(r.id,r.slot?slot(r.slot):r.result?words(String(r.result))+" · Day "+r.closed:
      (r.accepted?"Due":"Reply by")+" day "+r.due))):h.p.class("note").children("No entries yet."),
    more(h,p,key,"Full view",data))
  if(!Array.isArray(box.letters) || !Array.isArray(box.files)) return jsonBlock(h,data)
  return h.div.class("desk-mail").children(
    box.files.length>0 && h.dl.class("book view-list").children(box.files.map(fields).reverse().map(r=>
      line(r.id,"Day "+r.day+" · "+r.reference))),
    box.letters.map(fields).reverse().map(row=>h.div.class("letter").children(
      h.strong(row.from+" · "+words(String(row.id))),h.p(String(row.subject)),
      h.p.class("note").children("Day "+row.day+" · Reply by day "+row.replyBy+(row.due?" · Due day "+row.due:"")),
      Array.isArray(row.options) && row.options.map((entry,i)=>
        h.p.class("option").children("Option "+i+" · "+slot(entry))))),
    more(h,p,key,"Full view",data))
}
