import { Effect } from "effect"
import { run, replay } from "../../packages/index.ts"
import { Lemonade, seller, summer } from "./world.ts"

await Effect.gen(function* () {
  const bundle = yield* run(summer(), seller)
  const copy = yield* replay(Lemonade, JSON.parse(JSON.stringify(bundle)))
  console.log({
    world: Lemonade.name, days: copy.episode.ticks, cashCents: copy.scores.final.cash,
    events: copy.events.length, replay: "matched",
  })
}).pipe(Effect.runPromise)
