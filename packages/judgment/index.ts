import { TypeSafeClient, TypeSafeConfig, TypeSafeDecisionModel } from "@effect/ai-typesafe"
import { Effect, Layer, Record as R, Schema as S } from "effect"
import { Decision, DecisionModel } from "effect/ai"
import { HttpClient } from "effect/http"
import { Oracle, RecordOracle, type OracleReply, type OracleRequest, type Provider } from "../core/oracle.ts"
import { canonical, frozen, type Profile } from "../core/scenario.ts"
import type { Operation } from "../core/world.ts"

export const model = "jev-1.14.0"

export const probability = (instructions: string, criteria: { true: string, false: string }) =>
  Decision.probability({ instructions, criteria })

export const choice = <L extends string>(instructions: string, criteria: Record<L, string>) =>
  Decision.classify({ instructions, criteria })

export const score = <const L extends string>(instructions: string,
  criteria: readonly { label: L, description: string }[]) => Decision.rate({ instructions, criteria })

type Question = Decision.Probability | Decision.Classify<string> | Decision.Rate<string>
type Questions = Record<string, Question>

const withinScale = (maximum: number) => S.Finite.check(S.isBetween({ minimum: 0, maximum }))
const unit = withinScale(1)

// Stubs and stored outputs pass through Oracle without going through DecisionModel.
function answerSchema(question: Question) {
  if (question._tag === "Probability") return S.Struct({ probability: unit })
  const labels = question._tag === "Classify"
    ? Object.keys(question.criteria) : question.criteria.map(level => level.label)
  const label = S.Literals(labels)
  const common = {
    label, confidence: S.optionalKey(unit),
    probabilities: S.Record(label, unit).check(S.makeFilter(values =>
      Math.abs(Object.values(values).reduce((sum, p) => sum + p, 0) - 1) <= 1e-6 ||
      "Probabilities must sum to one")),
  }
  if (question._tag === "Classify") return S.Struct(common)
  return S.Struct({ ...common, rating: withinScale(labels.length - 1) }).check(
    S.makeFilter(({ label, probabilities }) => {
      // DecisionModel breaks ties in criteria order, independent of the weighted rating.
      const best = labels.reduce((a, b) => probabilities[b] > probabilities[a] ? b : a)
      return label === best || "Score label must match the most probable level"
    }),
  )
}

type Distribution<L extends string> = {
  readonly label: L
  readonly probabilitiesBps: Readonly<Record<L, number>>
  readonly confidenceBps?: number
}
type RuleAnswer<Q> = Q extends Decision.Probability ? { readonly probabilityBps: number }
  : Q extends Decision.Classify<infer L> ? Distribution<L>
  : Q extends Decision.Rate<infer L> ? Distribution<L> & { readonly rating: number }
  : never
export type RuleAnswers<Q extends Questions> = { readonly [K in keyof Q]: RuleAnswer<Q[K]> }

const bps = (p: number) => Math.round(p * 10_000)
/** Largest remainder with stable label ordering makes cumulative draws cover 0..9999. */
export function basisPoints(probabilities: Readonly<Record<string, number>>): Record<string, number> {
  const entries = Object.entries(probabilities)
  const total = entries.reduce((sum, [, p]) => sum + p, 0)
  if (!(total > 0) || !Number.isFinite(total) || entries.some(([, p]) => !Number.isFinite(p) || p < 0)) {
    throw new RangeError("Expected a finite probability distribution")
  }
  const quotas = entries.map(([key, p]) => {
    const exact = (p / total) * 10_000
    return { key, floor: Math.floor(exact), fraction: exact % 1 }
  }).sort((a, b) => b.fraction - a.fraction || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const missing = 10_000 - quotas.reduce((sum, q) => sum + q.floor, 0)
  return Object.fromEntries(quotas.map((q, i) => [q.key, q.floor + Number(i < missing)]))
}
function forRules(answer: Decision.Answer<Question>): RuleAnswer<Question> {
  if ("probability" in answer) return { probabilityBps: bps(answer.probability) }
  return {
    label: answer.label, probabilitiesBps: basisPoints(answer.probabilities),
    ...(answer.confidence === undefined ? {} : { confidenceBps: bps(answer.confidence) }),
    ...("rating" in answer ? { rating: answer.rating } : {}),
  }
}

export function Judgment<I, Q extends Questions>(name: string, spec: {
  version: string
  view: S.Codec<I, unknown>
  questions: Q
  lands: (request: OracleRequest<I>, answers: RuleAnswers<Q>) => Operation
}) {
  const questions = frozen(structuredClone(spec.questions))
  const definition = Decision.make({ input: spec.view, decisions: questions })
  const profile: Profile = frozen({ model, version: spec.version, prompt: canonical(questions), settings: {} })
  // Record.map preserves the keys but widens their distinct answer types to a union.
  const schema: S.Codec<Decision.Answers<Questions>, unknown> = S.Struct(R.map(questions, answerSchema))
  const output = schema as S.Codec<Decision.Answers<Q>, unknown>
  const oracle = Oracle(name, {
    version: spec.version, input: spec.view, output,
    lands: (request, answers) => spec.lands(request, R.map(answers, forRules) as RuleAnswers<Q>),
  })
  return { ...oracle, profile, definition }
}

/** Supply the direct TypeSafe client explicitly. No ambient transport or credentials. */
export function jev<I, Q extends Questions, E>(
  judgment: ReturnType<typeof Judgment<I, Q>>,
  client: Layer.Layer<TypeSafeClient.TypeSafeClient, E>,
  mode: "record" | "live" = "record",
): Provider {
  return judgment.provider(Effect.fn("Judgment.jev")(function* (request): Effect.fn.Return<OracleReply, unknown> {
    if (request.name !== judgment.name || request.model !== model || request.version !== judgment.version ||
      request.prompt !== judgment.profile.prompt || canonical(request.settings) !== canonical(judgment.profile.settings)) {
      return yield* Effect.fail(new Error(`Mismatched judgment profile for ${request.id}`))
    }
    // Capture the response before the client drops extra fields and DecisionModel
    // relabels score indices and rescales rounded distributions.
    const capture = yield* RecordOracle
    let raw: S.Json | undefined
    const { answers, usage } = yield* DecisionModel.decide(judgment.definition, { input: request.input }).pipe(
      TypeSafeConfig.withClientTransform(HttpClient.tap(response =>
        Effect.map(response.json, body => {
          if (response.status < 200 || response.status >= 300) return
          raw = body
          const { input_tokens, output_tokens } = (body as { usage?: Record<string, unknown> } | null)?.usage ?? {}
          const count = (value: unknown) =>
            typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined
          const input = count(input_tokens), output = count(output_tokens)
          capture(body, input == null && output == null ? undefined : { source: "reported", input, output })
        }))),
      Effect.provide(TypeSafeDecisionModel.model(model)),
      Effect.provide(client),
    )
    const { inputTokens: input, outputTokens: output } = usage
    return {
      output: answers, raw,
      ...(input === undefined && output === undefined ? {} : { usage: { input, output, source: "reported" } }),
    }
  }), mode)
}
