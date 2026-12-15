import { Cause, Context, Effect, Exit } from "effect"
import {
  OraclePort, RecordOracle, canonical, frozen, json, publicPayload, type AnyOracle, type OracleReply, type OracleRequest, type Provider,
  type Source, type Submission, type World, type Operation, type ScenarioData,
} from "../core/index.ts"
import type { Bundle, OracleOptions, Trace } from "./types.ts"

export function oracleConfig(scenario: ScenarioData, options?: OracleOptions) {
  const names = Object.keys(scenario.oracles ?? {}).sort()
  if (!names.length) return undefined
  return json({
    retries: options?.retries ?? 1, timeoutMs: options?.timeoutMs ?? 30_000,
    providers: Object.fromEntries(names.map(name => [name, options?.mode ?? options?.providers?.[name]?.mode ?? "record"])),
  })
}

export function requestId({ name, stream, seq, commandId, operation }: Submission) {
  return ["oracle", name, stream, seq, commandId, operation].map(x => encodeURIComponent(x)).join("/")
}
type Work = {
  request: OracleRequest
  source: Source
  api: AnyOracle
  tick: number
}
type Answer = { id: string, command: Operation }
class TimedOut extends Error {}
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const error = (id: string, reason: string) => new Error("Oracle " + id + " · " + reason)
function safe(data: unknown) {
  try { return json(data) } catch { return null }
}

/** Collect submissions from Domain policies. Resolve a frozen batch at the
 * barrier, then schedule validated commands in ID order for the next tick. */
export function oracles(world: World, bundle: Bundle, now: () => number, start: number, options: OracleOptions) {
  const { episode, events, trace } = bundle
  const { retries = 1, timeoutMs = 30_000, concurrency = 4 } = options
  if (![retries, timeoutMs, concurrency].every(Number.isSafeInteger) || retries < 0 || timeoutMs <= 0 || concurrency <= 0) {
    throw new Error("Invalid oracle limits")
  }
  const past = options.mode === "replay" ? Infinity : options.replayThrough ?? -1
  const expected = new Map<string, Trace[]>()
  for (const row of options.records ?? []) {
    if (row.kind !== "oracle" || row.tick > past || !row.requestId) continue
    const rows = expected.get(row.requestId) ?? []
    rows.push(row)
    expected.set(row.requestId, rows)
  }
  const seen = new Map<string, string>()
  const pending = new Map<string, Work>()
  function submit(item: Submission) {
    const api = world.oracles.find(o => o.name === item.name)
    if (!api) throw new Error("Oracle not declared by world " + item.name)
    const profiles = episode.scenario.oracles
    if (!profiles || !Object.hasOwn(profiles, item.name)) return { accepted: false }
    const id = requestId(item)
    const request = frozen({ ...profiles[item.name], name: item.name, id, input: api.checkInput(item.input) })
    const signature = canonical(request)
    const previous = seen.get(id)
    if (previous !== undefined) {
      if (signature !== previous) throw error(id, "duplicate ID has a different input")
      return { accepted: false }
    }
    const { stream, seq, commandId } = item
    pending.set(id, { request, api, tick: now(), source: { stream, seq, commandId } })
    seen.set(id, signature)
    return { accepted: true }
  }
  const layer = OraclePort.toLayer(Effect.succeed({ submit: item => Effect.sync(() => submit(item)) }))

  function begin({ request, tick, source }: Work, mode: Trace["mode"], attempt: number) {
    const row: Trace = {
      kind: "oracle", tick, turn: tick, step: trace.length + 1, role: "world", actor: request.name,
      operation: request.name, requestId: request.id, commandId: request.id, source, mode, attempt,
      parentStep: trace.find(t => t.kind === "action" && t.commandId === source.commandId)?.step,
      input: json(request), output: null, outcome: "pending",
      startMs: performance.now() - start, durationMs: 0, eventStart: events.length, eventCount: events.length,
    }
    trace.push(row)
    return row
  }

  function validate({ request, api }: Work, row: Trace, raw: unknown): Answer {
    const output = api.checkOutput(raw)
    row.output = output
    row.landsAt = now() + 1
    return { id: request.id, command: api.landing(request, output) }
  }

  function expire({ request, api }: Work, row: Trace): Answer {
    const reason = row.outcome
    if (!api.expire || !(reason === "timeout" || reason === "provider-error" || reason === "invalid-output")) {
      throw error(request.id, reason + " after " + row.attempt + " attempt(s)")
    }
    row.expired = true
    row.landsAt = now() + 1
    return { id: request.id, command: api.expire(request, reason) }
  }

  function playback(work: Work) {
    const { id } = work.request
    const saved = expected.get(id)
    if (!saved?.length) throw error(id, "missing recorded response")
    expected.delete(id)
    for (const [n, part] of saved.entries()) {
      if (part.tick !== work.tick || part.commandId !== id || canonical(part.input) !== canonical(work.request) ||
          canonical(part.source) !== canonical(work.source)) throw error(id, "recorded input or source differs")
      if (part.attempt !== n + 1) throw error(id, "recorded retry order differs")
      const row = begin(work, "replay", n + 1)
      row.output = part.output
      row.outcome = part.outcome
      if (part.expired) {
        if (n !== saved.length - 1 || part.landsAt !== now() + 1) throw error(id, "misplaced expiration")
        return expire(work, row)
      }
      if (!["accepted", "playback"].includes(part.outcome)) {
        if (!["timeout", "provider-error", "invalid-output"].includes(part.outcome)) throw error(id, "unknown attempt outcome")
        continue
      }
      if (n !== saved.length - 1) throw error(id, "duplicate recorded response")
      if (!Object.hasOwn(part, "output") || part.landsAt !== now() + 1) throw error(id, "missing or mistimed output")
      row.outcome = "playback"
      try { return validate(work, row, part.output) }
      catch { throw error(id, "invalid recorded output") }
    }
    throw error(id, "missing successful response")
  }

  function providerFor(work: Work) {
    const name = work.request.name
    const providers = options.providers
    const provider = providers && Object.hasOwn(providers, name) ? providers[name] : undefined
    if (!provider) throw error(work.request.id, "no provider configured")
    if (options.mode === "stub" && provider.mode !== "stub") throw error(work.request.id, "expected a stub provider")
    if (provider.mode === "stub" && (options.mode === "record" || options.mode === "live")) {
      throw error(work.request.id, "expected a live provider")
    }
    return provider
  }

  const call = (work: Work, row: Trace, provider: Provider) => Effect.gen(function* () {
    function account(usage?: OracleReply["usage"]) {
      if (!usage) return
      for (const value of [usage.input, usage.output, usage.reasoning, usage.cached]) {
        if (value != null && (!Number.isSafeInteger(value) || value < 0)) throw error(work.request.id, "invalid usage")
      }
      if (usage.reportedUsd != null && (!Number.isFinite(usage.reportedUsd) || usage.reportedUsd < 0)) {
        throw error(work.request.id, "invalid cost")
      }
      row.usage = { ...usage, bucket: "world", model: work.request.model }
    }
    if (row.mode !== "stub") account({ source: "unknown" })
    const result = yield* Effect.exit(Effect.suspend(() => provider.invoke(work.request)).pipe(
      Effect.provideService(RecordOracle, (raw, usage) => {
        if (row.mode === "record") row.provider = publicPayload(raw)
        account(usage)
      }),
      Effect.updateContext(() => Context.empty()),
      Effect.timeoutOrElse({ duration: timeoutMs, orElse: () => Effect.fail(new TimedOut()) }),
    ))
    row.durationMs = performance.now() - start - row.startMs
    if (Exit.isFailure(result)) {
      if (Cause.hasInterruptsOnly(result.cause)) return yield* Effect.interrupt
      row.outcome = Cause.squash(result.cause) instanceof TimedOut ? "timeout" : "provider-error"
      return
    }
    const { output, raw, usage } = result.value
    account(usage)
    if (row.mode === "record" && raw !== undefined) row.provider = publicPayload(raw)
    try {
      const answer = validate(work, row, output)
      row.outcome = "accepted"
      return answer
    } catch {
      row.output = safe(output)
      row.outcome = "invalid-output"
      return
    }
  })

  const resolve = Effect.gen(function* () {
    const answers: Answer[] = []
    let batch = [...pending.values()].sort((a, b) => compare(a.request.id, b.request.id))
    pending.clear()
    if (now() <= past) {
      for (const item of batch) answers.push(playback(item))
      for (const [id, rows] of expected) if (rows[0].tick <= now()) throw error(id, "unexpected recorded request")
      return answers
    }
    for (let n = 1; batch.length; n++) {
      const jobs = batch.map(work => {
        const provider = providerFor(work)
        const row = begin(work, options.mode ?? provider.mode ?? "record", n)
        return { work, provider, row }
      })
      const replies = yield* Effect.forEach(jobs, ({ work, row, provider }) => call(work, row, provider), { concurrency })
      batch = []
      for (const [i, job] of jobs.entries()) {
        const reply = replies[i]
        if (reply) answers.push(reply)
        else if (n > retries) answers.push(expire(job.work, job.row))
        else batch.push(job.work)
      }
    }
    return answers.sort((a, b) => compare(a.id, b.id))
  })
  function settled() {
    const id = pending.keys().next().value
    if (id) throw error(id, "request submitted after the oracle barrier")
  }
  function check() {
    const unresolved = pending.keys().next().value ?? expected.keys().next().value
    if (unresolved) throw error(unresolved, "unresolved request at termination")
  }
  function restore(through: number) {
    if (pending.size) throw new Error("Checkpoint restored work outside the clock")
    for (const [id, records] of expected) if (records[0].tick <= through) {
      seen.set(id, canonical(records[0].input))
      expected.delete(id)
    }
  }
  return { layer, resolve, settled, check, restore }
}
