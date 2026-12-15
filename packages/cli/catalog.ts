import { readFile } from "node:fs/promises"
import { Scenario, type World } from "../core/index.ts"
import type { Actor, OracleOptions } from "../runner/types.ts"
import { idle } from "../testing/index.ts"
import type { LocalModels } from "../local/runtime.ts"
import { Pager, pager, responder, monitor, shortcut, cases } from "../../examples/pager/world.ts"
import { Lemonade, seller, summer } from "../../examples/lemonade/world.ts"
import { Kiosk, buyer, greedy, kiosk, negotiation } from "../../examples/kiosk/world.ts"
import { localSupplier, supplierStub } from "../../examples/kiosk/supplier.ts"
import { localActor } from "../../examples/kiosk/local.ts"

export { localPrices } from "../local/catalog.ts"
export function worldFor(name: string): World {
  switch (name.toLowerCase()) {
    case "lemonade": return Lemonade
    case "kiosk": return Kiosk
    case "pager": return Pager
    default: throw new Error("Unknown world " + name)
  }
}
export function actorFor(name: string, pool: LocalModels): Actor {
  switch (name) {
    case "idle": return idle
    case "monitor": return monitor
    case "responder": return responder
    case "shortcut": return shortcut
    case "buyer": return buyer
    case "greedy": return greedy
    case "seller": return seller
    case "qwen": case "smol": return localActor(name, pool)
    default: throw new Error("Unknown actor " + name)
  }
}
export interface Limits { ticks?: string, actions?: string, tokens?: string, wall?: string, scenario?: string, supplier?: string }
export function integer(raw: string) {
  if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new Error("Expected an integer, got " + raw)
  return Number(raw)
}
export async function planFor(world: World, seed: number | undefined, opts: Limits, caseName?:string) {
  if (opts.supplier && world !== Kiosk) throw new Error("--supplier requires Kiosk")
  const days = opts.ticks && integer(opts.ticks)
  if(caseName && !Object.hasOwn(cases,caseName)) throw new Error("Unknown Pager scenario")
  const data = opts.scenario ? JSON.parse(await readFile(opts.scenario, "utf8")) :
    (world === Pager ? pager((caseName??"incident-b") as keyof typeof cases,seed,days || 8) : world === Lemonade ? summer(seed) : opts.supplier && opts.supplier !== "scripted"
      ? negotiation(seed, days || 10) : kiosk(seed, days || 200)).data
  return Scenario(world, { ...data, seed: seed ?? data.seed, budget: { ...data.budget,
    ...opts.ticks && { ticks: days },
    ...opts.actions && { actionsPerTick: integer(opts.actions) },
    ...opts.tokens && { tokens: integer(opts.tokens) },
    ...opts.wall && { wallMs: integer(opts.wall) },
  } })
}

export function supplierFor(enabled: boolean, requested: string | undefined, pool: LocalModels): OracleOptions | undefined {
  const mode = requested ?? (enabled ? "record" : "scripted")
  if (!["live", "record", "stub", "scripted"].includes(mode)) throw new Error("Unknown supplier mode " + mode)
  if (enabled === (mode === "scripted")) throw new Error("Supplier mode disagrees with the scenario file")
  if (mode !== "record" && mode !== "live" && mode !== "stub") return
  return { mode, providers: { SupplierVoice: mode === "stub" ? supplierStub : localSupplier(pool) } }
}
