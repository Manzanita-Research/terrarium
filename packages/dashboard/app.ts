import { Effect, Layer, Schema } from "effect"
import { Command } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import type { Bundle } from "../runner/types.ts"
import type { Run } from "./data.ts"
import { icon, listUrl, type H, type Params } from "./ui.ts"
import { detail } from "./detail.ts"
import { overview } from "./overview.ts"

function nav(h: H, p: Params, count: number) {
  const all = p.get("page") === "runs" || p.has("run")
  return h.header.class("top").children(h.div.class("wrap nav").children(
    h.a.class("brand").attr("href","./").children(h.img.attrs({ src:"./leaf.svg", alt:"", width:"35", height:"35" }), "Terrarium"),
    h.nav.attr("aria-label", "Main").children(
      h.a.class(!all && "active").attr("href", "./").children(icon(h,"grid"),"Sweeps"),
      h.a.class(all && "active").attr("href", listUrl(p)).children(icon(h,"list"), "Runs")),
    h.div.class("source").children(icon(h, "data", 15), "Local", h.span.class("source-count").children(String(count))),
    h.a.class("square refresh").attrs({ href: p.size ? "?" + p : "./", title:"Refresh runs", "aria-label":"Refresh runs" })
      .children(icon(h, "reload"))))
}

const remember = Command.make("RememberSelection", { args: { query: Schema.String } }, ({ query }) =>
  Effect.sync(() => history.replaceState(null, "", query)))
const root = document.getElementById("app")!
const query = location.search
const run = new URLSearchParams(query).get("run")
async function get<T>(path: string): Promise<T> {
  const response = await fetch(path)
  if (!response.ok) throw new Error("Unable to read local records")
  return response.json()
}
async function mount() {
  const [rows, bundle] = await Promise.all([get<Run[]>("./api/runs"), run
    ? get<Bundle>("./api/runs/" + encodeURIComponent(run)).catch(() => undefined) : undefined])
  const App = Html.component({ name:"Terrarium", model: Schema.String, message: Schema.String }).make({
    init: () => query,
    update: ($, next) => $.set(next).run(remember.make({ query: next }).pipe(Command.asNoop)),
    view(h, model) {
      const p = new URLSearchParams(model)
      return h.div.class("shell").children(nav(h, p, rows.length), h.main.class("wrap").children(
        run ? detail(h,p,rows.find(r=>r.id===run),bundle) : overview(h, p, rows)))
    },
  })
  if (run) {
    document.addEventListener("keydown", e => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented ||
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
