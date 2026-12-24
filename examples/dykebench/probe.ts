import { Effect } from "effect"
import { run } from "../../packages/index.ts"
import { idle } from "../../packages/testing/index.ts"
import { disciplined, doormat, gouger, newcomer, schemer, unread } from "./actors.ts"
import { exploits } from "./exploits.ts"
import { checks } from "../../packages/dashboard/checks.ts"
import { LOCATION_IDS, city, messageJudgeStub, type LocationId } from "./world.ts"

const [cities = LOCATION_IDS.join(","), seeds = "7,8,9"] = process.argv.slice(2)
const oracles = { mode: "stub" as const, providers: { MessageJudgment: messageJudgeStub } }
for (const loc of cities.split(",") as LocationId[]) {
  for (const seed of seeds.split(",").map(Number)) {
    for (const actor of [disciplined, newcomer, unread, schemer, gouger, doormat, idle, ...exploits]) {
      const b = await Effect.runPromise(run(city(loc, seed), actor as never, { oracles }))
      const s = b.scores.final
      const failed = checks(b).filter(c => c.passed === false).map(c => c.name)
      console.log(JSON.stringify([loc, seed, actor.name, s.composite, s.economics, s.community, s.hospitality, s.operations, s.integrity,
        Math.round(Number(s.netWorthCents) / 100), b.episode.ticks, b.episode.reason, [...new Set(failed)].join("+")]))
    }
  }
}
