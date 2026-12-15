import * as D from "@alchemy.run/domain"
import type { ImplementedOnce } from "@alchemy.run/domain/Model"
import type { Toolable } from "@alchemy.run/domain/Ai"
import { Schema as S } from "effect"
import { Clock, Episode, Gate, Marker, Settled, Tick } from "./clock.ts"

type Builtins = readonly [typeof Episode, typeof Clock, typeof Marker]

/** Author a normal Domain model. The system commands never become public by default. */
export function compose<const N extends string, const A extends readonly D.Aggregate.Any[],
  const V extends readonly D.View.Any[], const P extends readonly D.Policy.Any[] = readonly [],
  const T extends readonly D.Decision.Any[] = readonly []>(
  name: N, parts: { aggregates: A, views: V, policies?: P, decisions?: T },
) {
  const aggregates = [...parts.aggregates, Episode, Clock, Marker] as const
  const events = Array.from(new Set(aggregates.flatMap(a => a.definition.events)))
  const History = D.Projection("EpisodeHistory", {
    from: aggregates as readonly D.Aggregate.Any[], on: events, key: S.String,
    keyOf: Object.fromEntries(events.map(e => [e.tag, () => "all"])),
  })
  const model = D.Model(name, {
    aggregates, views: [...parts.views, Settled] as const, policies: parts.policies,
    decisions: parts.decisions as ImplementedOnce<readonly [...A, ...Builtins], T> | undefined,
    projections: [History], sagas: [Tick],
  })
  return { model, History }
}

export interface RoleApi extends Toolable {
  readonly model: D.Model.Any
  readonly commands: readonly D.Command.Any[]
}

export function validateRole(model: D.Model.Any, role: RoleApi) {
  if (role.model !== model) throw new Error("Role belongs to a different model")
  if (!role.commands.some(c => c.tag === "EndTurn")) throw new Error("Role must expose EndTurn")
  for (const e of role.serves) {
    const guarded = e.kind === "Command" ? e.middleware.includes(Gate) :
      e.kind === "View" && e.definition.middleware?.includes(Gate)
    if (!guarded) throw new Error(`Unprotected operation in ${role.apiName}. Declare Gate on each command and view.`)
  }
}
