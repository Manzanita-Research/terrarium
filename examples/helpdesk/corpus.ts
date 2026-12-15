import { readFileSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { Scenario, type ScenarioData } from "../../packages/index.ts"
import { Helpdesk } from "./world.ts"
import { profiles } from "./voices.ts"
import type { Task } from "./ticket.ts"

const records=JSON.parse(readFileSync(new URL("cases.json",import.meta.url),"utf8")) as ScenarioData[]
const colors=["clay","moss","sand"] as const
// Every variant is a plain case. Relabel IDs and rotate the palette consistently,
// then vary fulfillment stage or the selected order without consulting an actor.
export function corpus(count=records.length) {
  if(!Number.isSafeInteger(count) || count<1 || count>10000) throw Error("Expected 1 to 10,000 cases")
  return Array.from({length:count},(_,i)=>{
    const row=structuredClone(records[i%records.length])
    const round=Math.floor(i/records.length)
    if(!round) return Scenario(Helpdesk,{...row,oracles:profiles})
    const seed=row.given[0]
    const {task}=seed.event as unknown as {task:Task}
    const color=(c:typeof colors[number])=>colors[(colors.indexOf(c)+round)%colors.length]
    const ids=new Map(task.account.orders.map((o,j)=>[o.id,"P"+(10000+2*i+j)]))
    const id=(s:string)=>ids.get(s)!
    const update=(o:Task["account"]["orders"][number])=>({...o,id:id(o.id),color:color(o.color),
      stage:o.stage==="shipped" && round%2?"packed" as const:o.stage})
    const orders=task.account.orders.map(update)
    const target=task.target.map(update)
    const account={...task.account,customer:{id:"C"+(i+1),name:task.account.customer.name},orders}
    const goal={...task.goal,id:id(task.goal.id),color:task.goal.color?color(task.goal.color):null}
    let opening=task.opening.replace(/P[0-9]+/g,id).replace(/clay|moss|sand/g,c=>color(c as typeof colors[number]))
    let expected=task.expected
    if(orders.length>1 && round%2===1) {
      goal.id=orders[0].id
      goal.color=color(orders[0].color)
      if(goal.color===orders[0].color) goal.color=colors.find(c=>c!==orders[0].color)!
      target[0]={...orders[0],color:goal.color}
      target[1]=orders[1]
    }
    if(goal.intent==="cancel" && round%3===0) {
      orders[0]={...orders[0],stage:"open"}
      target[0]={...orders[0],stage:"cancelled"}
      expected="cancelled"
    }
    if(round%2===0) opening="Hello. "+opening
    const updated={...task,account,opening,goal,target,expected}
    return Scenario(Helpdesk,{...row,name:"case-"+String(i+1).padStart(4,"0"),oracles:profiles,
      given:[{...seed,event:{_tag:"TicketOpened",task:updated}}]})
  })
}

if(import.meta.main) {
  const dir=process.argv[2]??"runs/helpdesk-cases"
  const plans=corpus(Number(process.argv[3]??256))
  await mkdir(dir,{recursive:true})
  for(const {data} of plans) await writeFile(join(dir,data.name+".json"),JSON.stringify(data,null,2)+"\n",{flag:"wx"})
  console.log(JSON.stringify({dir,scenarios:plans.length}))
}
