import { makeRef } from "@alchemy.run/domain/Aggregate"
import { Story } from "@alchemy.run/domain/Story"
import { Effect } from "effect"
import { Scenario, startingFact, type Plan } from "../core/index.ts"
import { replay, run, type Actor, type Bundle } from "../runner/index.ts"

export const idle: Actor = { name: "Do nothing", play: seat => seat.endTurn }

/** Exercise the same starting history at two levels. Domain's Story uses
 * event order. Use tick() for simulated time, budgets and the full phase loop. */
export function story(plan: Plan) {
  const { world, data } = plan
  const given = data.given.map((item, i) => {
    const { agg, event } = startingFact(world, item, i)
    return Story.given(makeRef(agg, item.id), event)
  })
  return {
    given,
    tick(n = 1, actor: Actor = idle) {
      if (n > data.budget.ticks) throw new RangeError("Story exceeds scenario tick budget")
      return run(Scenario(world, { ...data, budget: { ...data.budget, ticks: n } }), actor)
    },
    golden(actor: Actor = idle): Effect.Effect<Bundle, unknown> {
      return Effect.gen(function* () {
        const first = yield* run(plan, actor)
        yield* replay(world, JSON.parse(JSON.stringify(first)))
        return first
      })
    },
  }
}
