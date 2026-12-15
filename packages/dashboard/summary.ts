import { createHash } from "node:crypto"
import { canonical } from "../core/scenario.ts"
import { metrics } from "../runner/metrics.ts"
import { localPrices } from "../local/catalog.ts"
import { scanBundles } from "../store/index.ts"
import type { Run, Spend } from "./data.ts"

const hash = (data: unknown) => createHash("sha256").update(canonical(data)).digest("hex").slice(0, 12)
function spend(u: ReturnType<typeof metrics>["world"], unmetered: number): Spend {
  if ("callsKnown" in u && !u.callsKnown) return {calls:null,tokens:null,usd:u.usd,estimated:false}
  if (unmetered) return { calls: u.calls + unmetered, tokens: null, usd: null, estimated: false }
  return { calls: u.calls, tokens: u.input == null || u.output == null ? null : u.input + u.output,
    usd: u.usd, estimated: u.costSources.includes("estimated") }
}
export const inventory = (root: string) => scanBundles<Run>(root, ({ id, status, error, episode: e }, b) => {
  if (!e || status === "corrupt" || status === "unsupported") {
    // A corrupt path may be an absolute filesystem path. Only show the format error.
    const problem = error?.replace(/(?:\/[\w .-]+){2,}/g, "[file]")
    return { id, status: status === "ready" ? "corrupt" : status, error: problem }
  }
  const { seed, ...scenario } = e.scenario
  const actor = e.actorConfig as { type?: string } | null
  const parent = e.parent
  const info = b && metrics(b, localPrices)
  const missing = (kind: "model" | "oracle") => b?.trace.filter(t => t.kind === kind && !t.inherited && t.mode !== "replay" &&
    t.mode !== "stub" && t.outcome !== "playback" && !t.usage).length ?? 0
  return {
    id, status: status === "ready" ? e.status : status,
    world: e.world, unitMs:e.unitMs, version: e.version, actor: e.actor, role: e.role, type: actor?.type,
    scenario: scenario.name, scenarioVersion: scenario.version, parent: parent?.id, cut: parent?.tick, seedPolicy: parent?.policy,
    scenarioKey: hash([e.world, e.version, scenario, e.oracleConfig]), actorKey: hash([e.actor, e.role, e.actorConfig]),
    seed: parent?.seed ?? seed, epoch: e.epoch, grades: e.graders, budget: scenario.budget.ticks,
    ...(b && info && { reason: e.reason, ticks: e.ticks, durationMs: e.durationMs, scores: b.scores.final,
      actions: info.actionsUsed, attempts: info.attempts, medianLatency: info.callMs.median,
      medianTurn: info.turnMs.median, reportedUsd: info.actor.reportedUsd,
      rejections: info.rejections, agent: spend(info.actor,e.harness ? 0 : missing("model")), worldSpend: spend(info.world,missing("oracle")) }),
  }
})
