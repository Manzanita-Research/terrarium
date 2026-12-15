import { catalog } from "./data.ts"
import { bindHints } from "./hints.ts"
import { Effect, Layer, Schema } from "effect"
import { Command } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import type { Bundle } from "../runner/types.ts"
import type { Run } from "./data.ts"
import { icon, listUrl, type H, type Params } from "./ui.ts"
import { detail } from "./detail.ts"
import { family } from "./family.ts"
import { pair } from "./pair.ts"
import { bindFork, pairUrl, treeUrl } from "./fork.ts"
import { overview } from "./overview.ts"

function nav(h: H, p: Params, rows: Run[]) {
  const count=rows.length
  const current = rows.find(r=>r.id===(p.get("run")??p.get("left")??p.get("root")))?.world ?? p.get("world") ?? (!p.has("page") ? catalog(rows).worlds[0] : null)
  const sweep=current?"?world="+encodeURIComponent(current):"./"
  const scoped=rows.filter(r=>!current||r.world===current)
  const branch=scoped.find(r=>r.parent) ?? scoped[0]
  const run = p.get("run")
  const page = run ? "runs" : p.get("page")
  return h.header.class("top").children(h.div.class("wrap nav").children(
    h.a.class("brand").attr("href","./").children(h.img.attrs({ src:"./leaf.svg", alt:"", width:"35", height:"35" }), "Terrarium"),
    h.nav.attr("aria-label", "Main").children(
      h.a.class(!page && "active").attr("href", sweep).attr("data-hint","Compare original runs grouped by scenario and actor.").children(icon(h,"grid"),"Sweeps"),
      h.a.class(page==="runs" && "active").attr("href", listUrl(p,{world:current})).attr("data-hint","Inspect individual attempts, including forks.").children(icon(h,"list"), "Runs"),
      h.a.class(page==="compare" && "active").attr("href",run ? pairUrl(run):current?"?page=compare&world="+encodeURIComponent(current):"?page=compare").children(icon(h,"compare"),"Compare"),
      h.a.class(page==="lineage" && "active").attr("href",run ? treeUrl(run):branch ? treeUrl(branch.id):"?page=lineage").children(icon(h,"branch"),"Lineage")),
    h.div.class("source").children(icon(h, "data", 15), "Local", h.span.class("source-count").children(String(count))),
    h.a.class("square refresh").attrs({ href: p.size ? "?" + p : "./", title:"Refresh runs", "aria-label":"Refresh runs" })
      .children(icon(h, "reload"))))
}

const remember = Command.make("RememberSelection", { args: { query: Schema.String } }, ({ query }) =>
  Effect.sync(() => history.replaceState(null, "", query)))
const root = document.getElementById("app")!
const query = location.search
const params = new URLSearchParams(query)
const run = params.get("run")
const comparison = params.get("page")==="compare" && !run
async function get<T>(path: string): Promise<T> {
  const response = await fetch(path)
  if (!response.ok) throw new Error("Unable to read local records")
  return response.json()
}
async function mount() {
  const load = (id:string|null)=>id ? get<Bundle>("./api/runs/"+encodeURIComponent(id)).catch(()=>undefined) : undefined
  const [rows, bundle, left, right] = await Promise.all([get<Run[]>("./api/runs"),load(run),
    load(comparison ? params.get("left") : null),load(comparison ? params.get("right") : null)])
  const App = Html.component({ name:"Terrarium", model: Schema.String, message: Schema.String }).make({
    init: () => query,
    update: ($, next) => $.set(next).run(remember.make({ query: next }).pipe(Command.asNoop)),
    view(h, model) {
      const p = new URLSearchParams(model)
      return h.div.class("shell").children(nav(h, p, rows), h.main.class("wrap").children(
        run ? detail(h,p,rows.find(r=>r.id===run),bundle) : comparison ? pair(h,p,rows,left,right) :
        p.get("page")==="lineage" ? family(h,p,rows) : overview(h, p, rows)))
    },
  })
  bindHints(root)
  if (run) bindFork(root)
  if (run || comparison) {
    document.addEventListener("keydown", e => {
      if (root.querySelector(".detail[inert]") || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented ||
          (e.target instanceof Element && e.target.closest("input,textarea,select,[contenteditable]"))) return
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return
      const direction = e.key === "ArrowLeft" ? "previous" : "next"
      const button = root.querySelector<HTMLButtonElement>("[data-move=" + direction + "]")
      if (button && !button.disabled) {
        e.preventDefault()
        button.click()
      }
    })
  }
  root.replaceChildren()
  Effect.runFork(Layer.launch(BrowserHost.mount(App, {}, root, { head: false })))
}
mount().catch(() => { root.textContent = "Could not load the local records. Check the runs directory and refresh." })
