import { fields } from "../../packages/dashboard/cursor.ts"
import { jsonBlock, money, more, words, type H, type Params } from "../../packages/dashboard/ui.ts"

const cents=(n:unknown)=>typeof n==="number"?money(n/100):"—"
function outcome(r:Record<string,unknown>) {
  if(r.winner) return words(String(r.winner))+" paid "+cents(r.paidCents)
  if(r.reason==="rejected") return "Trade rejected · No transfer"
  if(r.reason==="below-ask") return "Bid below ask"
  return words(String(r.reason))
}
export function change(path:string,value:unknown) {
  const row=fields(value)
  if(path.startsWith("board[") && row.reason) return "Round "+row.round+" · "+outcome(row)
}
export function command(operation:string,input:unknown) {
  const price=fields(input).priceCents
  if(typeof price==="number") return (operation==="AskVendor"?"Sealed ask · ":"Sealed bid · ")+cents(price)
}

export function settlement(h:H,state:unknown) {
  const board=fields(state).board
  if(Array.isArray(board) && board.length) {
    const row=fields(board.at(-1))
    return h.div.children(h.p(h.strong(outcome(row))),
      h.p.class("note").children("Best bid "+cents(row.topBidCents)+" · Ask "+cents(row.askCents)),
      Array.isArray(row.unfundedCents) && h.p.class("note").children("Unfunded · "+row.unfundedCents.map(cents).join(", ")))
  }
}
export function read(h:H,p:Params,data:unknown,key:string) {
  const line=(name:string,label:string)=>h.div.children(h.dt(name),h.dd(label))
  if(Array.isArray(data)) return h.div.children(data.length?h.dl.class("book view-list").children(
    data.map(fields).reverse().map(r=>line("Round "+r.round,outcome(r)))):h.p.class("note").children("No closed rounds."),
    more(h,p,key,"Full board",data))
  const box=fields(data)
  if(typeof box.cashCents!=="number") return jsonBlock(h,data)
  return h.div.children(h.dl.class("book").children(line("Cash",cents(box.cashCents)),line("Lots",String(box.units)),
    line("Sealed offer",cents(box.offerCents))),more(h,p,key,"Full purse",data))
}
