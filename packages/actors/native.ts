import { Cause, Context as Services, Effect, Exit, Layer, Schema as S, Stream } from "effect"
import { LanguageModel, Prompt, type Response } from "effect/ai"
import { canonical, json } from "../core/index.ts"
import { adapter, RecordExchange } from "../runner/adapter.ts"
import type { Actor, Bundle, Seat, Trace, Usage } from "../runner/types.ts"
import { Context, conversation, estimate, type ContextPolicy } from "./context.ts"
import { resolve } from "./tools.ts"

export interface NativeOptions {
  id: string
  model: Layer.Layer<LanguageModel.LanguageModel, unknown>
  role?: string
  name?: string
  system?: string
  settings?: S.Json
  context?: ContextPolicy
  maxStepsPerTurn?: number
  retries?: number
  record?: boolean
  initialReads?: readonly { view: string, key: string }[]
}
interface Config {
  type: "native"
  version: 1
  model: string
  settings: S.Json
  context: ContextPolicy
  system: string
  maxStepsPerTurn: number
  retries: number
  record: boolean
  initialReads: readonly { view: string, key: string }[]
}
type Model = NativeOptions["model"]

function publicPayload(value: unknown): S.Json {
  return JSON.parse(JSON.stringify(value, (key, item) =>
    /^(?:authorization|headers|api[-_]?key|token|password|cookie|secret|access[-_]?token)$/i.test(key)
      ? undefined : item))
}
function playbackLayer(output: S.Json): Model {
  if (!Array.isArray(output)) throw new Error("Invalid recorded model response")
  return Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
    generateText: () => Effect.succeed(output as Response.PartEncoded[]),
    streamText: () => Stream.empty,
  }))
}
function failureTag(cause: Cause.Cause<unknown>) {
  const error = Cause.squash(cause)
  const reason = error && typeof error === "object" && "reason" in error ? error.reason : error
  return reason && typeof reason === "object" && "_tag" in reason ? String(reason._tag) : "ModelError"
}

function harness(name: string, role: string | undefined, config: Config, model?: Model, playback?: Bundle): Actor {
  if (!config.model.trim()) throw new Error("A pinned model identifier is required")
  if (!Number.isSafeInteger(config.maxStepsPerTurn) || config.maxStepsPerTurn < 1 ||
      !Number.isSafeInteger(config.retries) || config.retries < 0) throw new Error("Invalid native limits")
  function create(): Actor {
    const chat = conversation(config.context, config.system)
    const replies = playback?.trace.filter(r => r.kind === "model" && r.tick <= playback.episode.ticks) ?? []
    const summaries = playback?.trace.filter(r => r.kind === "summary" && r.tick <= playback.episode.ticks) ?? []
    let index = 0, summaryIndex = 0
    const play = (seat: Seat) => Effect.gen(function* () {
      const log = adapter(seat)
      const toolkit = yield* seat.toolkit
      const reads: Prompt.Message[] = []
      for (const { view, key } of config.initialReads) {
        if (seat.ended) return
        const observation = yield* seat.read(view, key)
        reads.push(...Prompt.make(view + "(" + key + ") = " + JSON.stringify(observation)).content)
      }
      const turn = chat.start(seat, reads)
      if (playback && turn.summary !== undefined) {
        const expected = summaries[summaryIndex++]
        if (expected?.tick !== seat.tick || expected.output !== turn.summary) {
          throw new Error("Model replay diverged at summary on tick " + seat.tick)
        }
      }
      for (let step = 0; step < config.maxStepsPerTurn && !seat.ended && log.remaining() > 0; step++) {
        const prompt = turn.prompt()
        const request = { prompt: prompt.content, tools: Object.keys(toolkit.tools) }
        const cache = !playback && config.record ? log.cache : undefined
        const saved = cache && (yield* Effect.tryPromise(() => cache.read(seat.tick, step)))
        if (saved && (saved.operation !== config.model || saved.tick !== seat.tick ||
            canonical(saved.input) !== canonical(request))) {
          throw new Error("Recovery prompt differs at tick " + seat.tick + ", generation " + step)
        }
        for (let attempt = 0; ; attempt++) {
          const expected = replies[index++]
          const row: Trace = log.begin("model", config.model, config.record ? request : null)
          if (playback) {
            if (!expected || expected.tick !== seat.tick || canonical(row.input) !== canonical(expected.input)) {
              throw new Error(`Model replay diverged at request ${index} on tick ${seat.tick}`)
            }
            if (expected.outcome === "provider-error") {
              log.finish(row, expected.outcome, expected.output)
              if (attempt >= config.retries) throw new Error("Recorded retries exhausted")
              continue
            }
          }
          if (saved) { row.reused = true; row.provider = saved.provider }
          const provider = saved ? playbackLayer(saved.output) : model ?? playbackLayer(expected.output)
          const result = yield* Effect.exit(LanguageModel.generateText({
            prompt, toolkit, disableToolCallResolution: true, toolCallValidation: "deferred",
          }).pipe(Effect.provide(provider), Effect.provideService(RecordExchange, payload => {
            if (config.record) row.provider = publicPayload(payload)
          })))
          if (Exit.isFailure(result)) {
            const tag = failureTag(result.cause)
            log.finish(row, "provider-error", { tag })
            if (playback || saved || attempt >= config.retries || Cause.hasInterrupts(result.cause)) {
              if (Cause.hasInterrupts(result.cause)) return yield* Effect.interrupt
              throw new Error(`Provider ${config.model} failed with ${tag} after ${attempt + 1} attempts`)
            }
            continue
          }
          const response = result.value
          const { inputTokens, outputTokens } = response.usage
          const meta = response.content.find(p => p.type === "response-metadata")
          const usage: Usage = {
            model: meta?.modelId ?? config.model, bucket: "actor",
            input: inputTokens.total ?? estimate(request), output: outputTokens.total ?? estimate(response.content),
            cached: inputTokens.cacheRead, reasoning: outputTokens.reasoning,
            source: inputTokens.total == null || outputTokens.total == null ? "estimated" : "measured",
          }
          const content = publicPayload(response.content)
          log.finish(row, playback ? "playback" : "accepted", config.record ? content : null, saved?.usage ?? usage)
          if (!saved && cache) {
            const { tick, operation, input, output, provider, usage } = row
            yield* Effect.tryPromise(() => cache.write(tick, step, { tick, operation, input, output, provider, usage }))
          }
          if (log.remaining() <= 0) return
          const results: Array<Response.AnyPart> = []
          for (const call of response.toolCalls) {
            if (call.providerExecuted) continue
            results.push(yield* resolve(seat, row.step, call))
          }
          row.results = json(results.map(r => r.type === "tool-result"
            ? { id: r.id, name: r.name, isFailure: r.isFailure, result: r.encodedResult } : null))
          if (playback && canonical(row.results) !== canonical(expected.results)) {
            throw new Error(`Model replay diverged at tool results for request ${index}`)
          }
          turn.append(Prompt.fromResponseParts([...response.content, ...results]))
          if (!response.toolCalls.length) return
          break
        }
      }
    })
    // Domain has already captured its handlers. Its dynamic Record<string, Tool.Any>
    // exposes an erased service requirement, so supply only the caller's empty context.
    return { name, role, config: json(config), create, recordedEnd: playback?.episode,
      play: seat => play(seat).pipe(
        Effect.updateContext((_: Services.Context<never>) => Services.empty() as Services.Context<unknown>),
        Effect.tap(() => Effect.sync(() => {
          if (playback && seat.tick === playback.episode.ticks &&
              (index !== replies.length || summaryIndex !== summaries.length)) {
            throw new Error("Model replay ended with unconsumed requests or summaries")
          }
        })),
      ),
    }
  }
  return create()
}

export function native(options: NativeOptions): Actor {
  return harness(options.name ?? options.id, options.role, {
    type: "native", version: 1, model: options.id, settings: publicPayload(options.settings ?? {}),
    initialReads: options.initialReads ?? [], system: options.system ?? "", context: options.context ?? Context.full, record: options.record ?? true,
    maxStepsPerTurn: options.maxStepsPerTurn ?? 30, retries: options.retries ?? 2,
  }, options.model)
}

/** Re-inject recorded model responses into the native tool loop. There is no live fallback. */
export function nativeReplay(bundle: Bundle): Actor {
  const cfg = bundle.episode.actorConfig as unknown as Config
  if (cfg?.type !== "native" || cfg.version !== 1 || !cfg.record) throw new Error("No supported native recording")
  return harness(bundle.episode.actor, bundle.episode.role, cfg, undefined, bundle)
}
