import { publicMetadata, worldMetadata } from "../core/metadata.ts"
import { groupKeys } from "../runner/identities.ts"
import { metrics } from "../runner/metrics.ts"
import { fields } from "./cursor.ts"
import type { Project } from "../cli/project.ts"
import { scanBundles } from "../store/index.ts"
import type { Run, Spend } from "./data.ts"

function spend(u: ReturnType<typeof metrics>["world"], unmetered: number): Spend {
  if ("callsKnown" in u && !u.callsKnown) return {calls:null,tokens:null,usd:u.usd,estimated:false}
  if (unmetered) return { calls: u.calls + unmetered, tokens: null, usd: null, estimated: false }
  return { calls: u.calls, tokens: u.input == null || u.output == null ? null : u.input + u.output,
    usd: u.usd, estimated: u.costSources.includes("estimated") }
}
// Only project declared names can start new runs. Never send a provider payload,
// private scenario configuration, or arbitrary model settings to the grid.
export function runtimeDetails(config: unknown) {
  const cfg=fields(config)
  const settings=fields(cfg.settings)
  const effort=settings.reasoningEffort ?? settings.reasoning_effort ?? fields(settings.reasoning).effort
  const context=fields(cfg.context).tokens
  return {
    model:typeof cfg.model==="string"?cfg.model:undefined,
    provider:typeof settings.provider==="string"?settings.provider:undefined,
    version:typeof cfg.version==="string"?cfg.version:undefined,
    effort:typeof effort==="string"?effort:undefined,
    temperature:typeof settings.temperature==="number"?settings.temperature:undefined,
    tokens:typeof settings.max_tokens==="number"?settings.max_tokens:undefined,
    context:typeof context==="number"?context:undefined,
  }
}

export const inventory = (root: string, project?:Project) => scanBundles<Run>(root, ({ id, status, error, episode: e }, b) => {
  if (!e || status === "corrupt" || status === "unsupported") {
    // A corrupt path may be an absolute filesystem path. Only show the format error.
    const problem = error?.replace(/(?:\/[\w .-]+){2,}/g, "[file]")
    return { id, status: status === "ready" ? "corrupt" : status, error: problem }
  }
  const { seed, ...scenario } = e.scenario
  const actor = e.actorConfig as { type?: string } | null
  const parent = e.parent
  const info = b && metrics(b, project?.prices)
  const missing = (kind: "model" | "oracle") => b?.trace.filter(t => t.kind === kind && !t.inherited && t.mode !== "replay" &&
    t.mode !== "stub" && t.outcome !== "playback" && !t.usage).length ?? 0
  return {
    id, status: status === "ready" ? e.status : status,
    worldMetadata:e.worldMetadata && worldMetadata(e.worldMetadata),
    actorMetadata:e.actorMetadata && publicMetadata(e.actorMetadata),
    scenarioMetadata:scenario.metadata && publicMetadata(scenario.metadata),
    actionsPerTick:scenario.budget.actionsPerTick, runtime:runtimeDetails(e.actorConfig),
    choices:project?.choices(e.world,e.version),
    providers:project?.supplierOptions?.(e.world,e.scenario),
    world: e.world, unitMs:e.unitMs, version: e.version, actor: e.actor, role: e.role, type: actor?.type,
    scenario: scenario.name, scenarioVersion: scenario.version, parent: parent?.id, cut: parent?.tick, seedPolicy: parent?.policy,
    ...groupKeys(e),
    seed: parent?.seed ?? seed, epoch: e.epoch, grades: e.graders, budget: scenario.budget.ticks,
    ...(b && info && { reason: e.reason, ticks: e.ticks, durationMs: e.durationMs, scores: b.scores.final,
      actions: info.actionsUsed, attempts: info.attempts, medianLatency: info.callMs.median,
      medianTurn: info.turnMs.median, reportedUsd: info.actor.reportedUsd,
      rejections: info.rejections, agent: spend(info.actor,e.harness ? 0 : missing("model")), worldSpend: spend(info.world,missing("oracle")) }),
  }
})
