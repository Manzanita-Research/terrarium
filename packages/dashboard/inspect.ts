import type { Bundle, Fact, Snapshot, Trace } from "../runner/types.ts"

export interface ReadAt {
  row: Trace
  ageTicks: number
  ageEvents: number
}

export interface AtState {
  visible: Snapshot["visible"]
  grader: Snapshot["grader"]
  eventCount: number
  tick: number
  precision: "step" | "tick"
}

export interface Inspection {
  row: Trace
  /** Newest first, partitioned below by turn after taking the latest per view and key. */
  reads: ReadAt[]
  currentReads: ReadAt[]
  priorReads: ReadAt[]
  before?: AtState
  after?: AtState
  previous?: Snapshot
  close?: Snapshot
  direct: Fact[]
  reactions: Fact[]
  oracles: Trace[]
  model?: Trace
  text?: string
}

// The model chooses all its calls at once. Measure staleness at execution,
// but never credit it with a read from another call in that response.
function knowledge(trace: Trace[], row: Trace): ReadAt[] {
  const frontier = row.kind === "action" || row.kind === "read" ? row.parentStep ?? row.step : row.step
  const reads: ReadAt[] = []
  const seen = new Set<string>()
  for (let i = trace.length - 1; i >= 0; i--) {
    const read = trace[i]
    if (!!read.inherited !== !!row.inherited || read.step > frontier || read.step > row.step || read.kind !== "read" || read.outcome !== "accepted" ||
        read.actor !== row.actor || read.role !== row.role) continue
    const key = JSON.stringify([read.operation, read.input])
    if (seen.has(key)) continue
    seen.add(key)
    reads.push({
      row: read, ageTicks: row.tick - read.tick,
      ageEvents: row.eventStart - (read.viewVersion ?? read.eventCount),
    })
  }
  return reads
}

export function forSeat(point:Snapshot|undefined,role:string):Snapshot|undefined {
  if(!point?.byRole) return point
  const {byRole,...rest}=point
  return {...rest,visible:Object.hasOwn(byRole,role)?byRole[role]:null}
}

function stateAt({ trace, snapshots, episode }: Bundle, row: Trace, after: boolean): AtState | undefined {
  const count = after ? row.eventCount : row.eventStart
  const step = trace.findLast(t => t.tick === row.tick && (after ? t.step <= row.step : t.step < row.step) &&
    (!episode.turnMode || row.role===t.role) && t.observation && t.eventCount <= count)
  if (step?.observation && (step.eventCount === count || row.kind === "read")) {
    return { ...step.observation, tick: step.tick, eventCount: step.eventCount,
      precision: step.eventCount === count ? "step" : "tick" }
  }
  const opening=episode.turns.find(t=>t.tick===row.tick)?.seats?.find(s=>s.role===row.role)?.opening
  if(opening && opening.eventCount<=count) {
    return {...opening,tick:row.tick,precision:opening.eventCount===count?"step":"tick"}
  }
  // A close happens after the turn, even if there were no more commits.
  const settled = forSeat(snapshots.findLast(s => s.tick < row.tick && s.eventCount <= count),row.role)
  if (!settled) return
  const { visible, grader, eventCount, tick } = settled
  return { visible, grader, eventCount, tick, precision: "tick" }
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function content(value: unknown): string | undefined {
  if (typeof value === "string") return value || undefined
  if (!Array.isArray(value)) return
  const parts: string[] = []
  for (const part of value) {
    if (object(part) && (part.type === "text" || part.type === "output_text") &&
        typeof part.text === "string") parts.push(part.text)
  }
  return parts.join("") || undefined
}

function assistantText(row: Trace): string | undefined {
  // Effect AI content can consist entirely of tool calls. The original
  // provider response may still contain the assistant's literal plan.
  if (row.kind === "model") {
    const text = content(row.output)
    if (text) return text
  }
  const response = object(row.provider) && row.provider.response
  if (!object(response)) return
  const choice = Array.isArray(response.choices) && response.choices[0]
  const message = object(choice) ? choice.message : response
  if (object(message) && (message.role === undefined || message.role === "assistant")) {
    return content(message.content)
  }
}

function effects({ trace, events }: Bundle, row: Trace): Pick<Inspection, "direct" | "reactions" | "oracles"> {
  const direct: Fact[] = []
  const reactions: Fact[] = []
  const request = row.kind === "oracle" ? row.requestId ?? row.commandId : undefined
  const accepted = row.outcome === "accepted" || (row.kind === "oracle" && row.outcome === "playback")
  // Duplicate and rejected calls can reuse the ID of a successful command.
  if (!request && (!accepted || !row.commandId)) return { direct, reactions, oracles: [] }
  const attempts = trace.filter(t => t.kind === "oracle")
  if (!accepted && !row.expired) {
    return { direct, reactions, oracles: attempts.filter(t => (t.requestId ?? t.commandId) === request) }
  }

  // Edges point from a cause to a command, never back to a shared
  // correlation (in particular, the phase driver uses the tick number).
  const edges = new Map<string, string[]>()
  function link(from: string | undefined, to: string | undefined) {
    if (!from || !to || from === to) return
    const children = edges.get(from) ?? []
    children.push(to)
    edges.set(from, children)
  }
  const related = new Set<string>()
  if (row.commandId) related.add(row.commandId)
  if (request) related.add(request)
  for (const t of attempts) {
    const id = t.requestId ?? t.commandId
    link(t.source?.commandId, id)
    link(id, t.commandId)
    if (!t.source && t.parentStep === row.step && id) related.add(id)
  }
  for (const { envelope: { commandId, correlationId, stream }, event, tick } of events) {
    // A caller can choose "1" as an ID. Tick 1's system commands still
    // belong to the tick saga, even though its correlation key is also "1".
    const phase = correlationId === String(tick) && /^(phase|system|due|oracle)\//.test(commandId)
    if (!phase) link(correlationId, commandId)
    // Only the runner clock defines scheduling edges. World payloads are opaque.
    if (stream === "Clock/clock" && object(event) && event._tag === "Scheduled" && typeof event.commandId === "string") {
      // The schedule names the deferred command. For oracle replies that
      // command is also the request ID, known before either fact exists.
      link(commandId, event.commandId)
      link(event.commandId, commandId)
    }
  }
  // Set iteration visits newly discovered descendants once, including retries.
  for (const id of related) {
    for (const child of edges.get(id) ?? []) related.add(child)
  }
  for (const fact of events) {
    const id = fact.envelope.commandId
    if (accepted && id === row.commandId) direct.push(fact)
    else if (related.has(id)) reactions.push(fact)
  }
  const oracles = attempts.filter(t => related.has(t.requestId ?? t.commandId ?? ""))
  return { direct, reactions, oracles }
}

export function inspect(bundle: Bundle, step: number): Inspection | undefined {
  const { trace, snapshots } = bundle
  const row = trace.find(t => t.step === step)
  if (!row) return
  const model = row.kind === "model" ? row : trace.find(t => t.kind === "model" && t.step === row.parentStep &&
    t.step < step && t.actor === row.actor && t.role === row.role && t.turn === row.turn)
  const reads = knowledge(trace, row)
  return {
    row, reads,
    currentReads: reads.filter(r => r.row.turn === row.turn),
    priorReads: reads.filter(r => r.row.turn < row.turn),
    before: stateAt(bundle, row, false), after: stateAt(bundle, row, true),
    previous: forSeat(snapshots.find(s => s.tick === row.tick - 1 && s.eventCount <= row.eventStart),row.role),
    close: forSeat(snapshots.find(s => s.tick === row.tick),row.role),
    ...effects(bundle, row), model,
    text: row.kind === "oracle" ? assistantText(row) : model && assistantText(model),
  }
}

export interface Change {
  path: string
  before: unknown
  after: unknown
}

export function changes(before: unknown, after: unknown): Change[] {
  const result: Change[] = []
  function visit(a: unknown, b: unknown, path: string) {
    if (Object.is(a, b)) return
    if (Array.isArray(a) && Array.isArray(b)) {
      for (let i = 0; i < Math.max(a.length, b.length); i++) visit(a[i], b[i], path + "[" + i + "]")
    } else if (object(a) && object(b)) {
      const keys = new Set([...Object.keys(a), ...Object.keys(b)])
      for (const key of [...keys].sort()) {
        visit(Object.hasOwn(a, key) ? a[key] : undefined, Object.hasOwn(b, key) ? b[key] : undefined,
          path ? path + "." + key : key)
      }
    } else result.push({ path: path || "$", before: a, after: b })
  }
  visit(before, after, "")
  return result
}
