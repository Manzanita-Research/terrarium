import type { View } from "effect/ui"
import type { Bundle, Fact, Trace } from "../runner/types.ts"
import type { Inspection } from "./inspect.ts"
import type { Line } from "./timeline.ts"
import type { H, Params } from "./ui.ts"

type Content = View.Content<string> | undefined

/** Browser presentation only. A recorded world name never loads code. */
export interface Display {
  actorLabel?(name:string): string
  formats?: Record<string, "usd-cents" | "percent" | "number">
  legacyUnitMs?: number
  command?(operation:string, input:unknown): string | undefined
  read?(h:H, p:Params, data:unknown, key:string): Content
  change?(path:string, value:unknown): string | undefined
  changeLabel?(path:string): string
  settlement?(h:H, visible:unknown, events:Fact[]): Content
  effects?(h:H, p:Params, bundle:Bundle, info:Inspection, exact:boolean): Content
  oracle?(h:H, output:unknown): Content
  judge?(settings:unknown, output:unknown): { version?:string, reason?:string }
  jump?: { label:string, find(bundle:Bundle): Trace | undefined }
  curves?(bundle:Bundle): Line[]
  stats?(bundle:Bundle): { label:string, value:string, negative?:boolean }[]
  reasonInStatus?(reason:string): boolean
}

const registry = new Map<string, Display>()
export function registerDisplay(world:string, plugin:Display) {
  registry.set(world, plugin)
}
export const display = (world:string) => registry.get(world)
