import { choices } from "../cli/choices.ts"
import { fromRun } from "../core/scenario.ts"
import type { Bundle } from "../runner/types.ts"
import { dayName } from "./cursor.ts"
import { duration, icon, number, set, shortId, type Params, type H } from "./ui.ts"

const labels: Record<string,string> = {
  disciplined:"Disciplined", schemer:"Schemer", gouger:"Gouger", doormat:"Doormat",
  market:"Market", reversed:"Reversed", absent:"Absent", overbid:"Overbid",
  planner:"Planner", hurried:"Hurried", forgetful:"Forgetful",
  careful:"Careful", rushed:"Rushed", polite:"Polite", unconditional:"Unconditional", rude:"Rude",
  monitor:"Monitor health",responder:"Trace dependencies", shortcut:"Follow the alert",
  greedy:"Greedy", buyer:"Buyer", idle:"Idle", qwen:"Qwen2.5 0.5B", smol:"SmolLM2 360M", seller:"Seller",
}

export const pairUrl = (left: string, right?: string) => set(new URLSearchParams(), {page:"compare", left, right})
export const treeUrl = (id: string) => set(new URLSearchParams(), {page:"lineage", root:id})

export function forkBar(h:H, p:Params, b:Bundle, tick:number) {
  const {episode:e}=b
  const day=dayName(e.world,e.unitMs).toLowerCase()
  const name=day+" "+tick
  const actors=choices(e.world)
  const link=e.parent
  const open=p.has("fork")
  let rest: ReturnType<typeof fromRun>["remaining"]|undefined
  let error=""
  try { rest=fromRun(b,{at:{tick}}).remaining } catch (err) { error=String(err).replace(/^Error: /,"") }
  const hint = !actors.length ? "This world has no local actors" : error || "Create a new run after "+name
  const seed=e.seeds?.findLast(row=>row.after<=tick)?.seed ?? e.scenario.seed
  const close=set(p,{fork:null})
  return h.div.class("branch-tools").children(
    h.div.class("branch-bar").children(
      link && h.a.class("branch-back").attr("href","?run="+link.id+"&tick="+link.tick).children(
        icon(h,"branch",14),"From ",h.code(shortId(link.id))," · "+day+" "+link.tick,
        tick<=link.tick ? " · Inherited" : link.policy==="reseed" ? " · New seed" : " · Same seed"),
      h.a.class("control").attr("href",treeUrl(e.id)).children(icon(h,"branch",15),"Lineage"),
      h.a.class("control").attr("href",link ? pairUrl(link.id,e.id) : pairUrl(e.id)).children(icon(h,"compare",15),"Compare"),
      h.button.class("control primary").disabled(!rest || !actors.length)
        .attrs({title:hint,"aria-expanded":open?"true":"false"}).on("click",open?close:set(p,{fork:1}))
        .children(icon(h,"branch",15),"Fork after "+name)),
    open && rest && !!actors.length && h.form.class("panel fork-form").attrs({"data-bundle":e.id,"data-cut":String(tick)})
      .children(
        h.div.class("fork-header").children(h.h2("Continue after "+name),
          h.button.class("square").attrs({type:"button","aria-label":"Close fork"}).on("click",close).children(icon(h,"close",15))),
        h.p("The new run starts on "+day+" "+(tick+1)+". It keeps the settled history and pending work. "+(e.turnMode?"Each new actor receives its own settled history.":"The replacement actor starts with fresh context.")),
        h.div.class("fork-fields").children(
          h.label.children(e.turnMode?"Replacement roster":"Replacement actor",h.select.attr("name","actor")
            .children(actors.map(a=>h.option.attr("value",a).children(labels[a]??a)))),
          h.label.children("Future seed",h.input.attrs({type:"number",step:"1",placeholder:"Keep "+seed,name:"reseed"})),
          e.scenario.oracles?.SupplierVoice && h.label.children("Supplier",h.select.attr("name","supplier").children(
            h.option.attr("value","stub").children("Stub"),h.option.attr("value","record").children("Local Qwen · record"))),
          h.div.class("allowance").children(h.span("Remaining budget"),
            h.strong([number(rest.ticks)+" "+day+(rest.ticks===1?"":"s"),
              rest.tokens!=null && number(rest.tokens)+" tokens",rest.wallMs!=null && duration(rest.wallMs)].filter(Boolean).join(" · "))),
          h.button.class("control primary").attr("type","submit").children("Create fork",icon(h,"arrow"))),
        h.p.class("fork-result").attr("role","status")))
}

export function bindFork(root: HTMLElement) {
  let active = false
  root.addEventListener("submit", async event=>{
    const form=event.target
    if (!(form instanceof HTMLFormElement) || !form.matches(".fork-form")) return
    event.preventDefault()
    if (active) return
    const data=new FormData(form)
    const button=form.querySelector<HTMLButtonElement>('button[type="submit"]')!
    const output=form.querySelector<HTMLElement>(".fork-result")!
    const id=form.dataset.bundle!
    active=button.disabled=true
    root.querySelector<HTMLElement>(".detail")?.setAttribute("inert","")
    output.textContent="Verifying the journal and running the new branch locally…"
    try {
      const response=await fetch("./api/fork",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({id,tick:Number(form.dataset.cut),actor:data.get("actor"),
          reseed:data.get("reseed") ? Number(data.get("reseed")) : undefined,
          supplier:data.get("supplier") ?? undefined})})
      if (!response.ok) throw new Error(await response.text())
      const result=await response.json() as {id:string}
      location.assign(pairUrl(id,result.id))
    } catch (e) {
      output.textContent=e instanceof Error ? e.message : "Unable to create a local fork"
      active=button.disabled=false
      root.querySelector<HTMLElement>(".detail")?.removeAttribute("inert")
    }
  })
}
