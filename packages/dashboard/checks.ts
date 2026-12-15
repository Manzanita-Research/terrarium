import type { Bundle, Trace } from "../runner/types.ts"
import { changes } from "./inspect.ts"

export interface Finding {
  name: string
  passed?: boolean
  tick?: number
  step?: number
  operation?: string
  message?: string
}

interface Breach {
  check: string
  tick: number
  operation: string
  message: string
}

function field(value: unknown, key: string): unknown {
  if (value && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, key)) {
    return (value as Record<string, unknown>)[key]
  }
}

function tickThrough(value: unknown, end: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= end
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

// The grader is arbitrary world JSON. Only copy the fields in the private contract.
function firstBreach(entries: unknown, name: string, through: number): Breach | undefined {
  if (!Array.isArray(entries)) return
  for (const entry of entries) {
    if (field(entry, "check") !== name) continue
    const tick = field(entry, "tick"), operation = field(entry, "operation"), message = field(entry, "message")
    if (tickThrough(tick, through) && nonempty(operation) && nonempty(message)) {
      return { check: name, tick, operation, message }
    }
  }
}

function observedEntries(row: Trace) {
  return field(field(field(row, "observation"), "grader"), "findings")
}

function recorded({ episode, snapshots, trace }: Bundle, name: string) {
  // Prefer settled evidence for the same breach tick, but a world may
  // record an earlier breach only in its step observations.
  let settled: Breach | undefined
  for (const s of snapshots) {
    if (!tickThrough(s?.tick, episode.ticks)) continue
    settled = firstBreach(field(s.grader, "findings"), name, s.tick)
    if (settled) break
  }
  for (const row of trace) {
    if (!tickThrough(row?.tick, episode.ticks)) continue
    const seen = firstBreach(observedEntries(row), name, row.tick)
    if (seen) return settled && settled.tick <= seen.tick ? settled : seen
  }
  return settled
}

function verifiedStep({ inputs, trace }: Bundle, row: Trace) {
  const { step, commandId, tick, operation } = row
  if (row.kind !== "action" || row.outcome !== "accepted" || tick === 0 || !Number.isSafeInteger(step) || step < 1 ||
      !nonempty(commandId) || /^(implicit|system|phase|seed|due|oracle)\//.test(commandId)) return

  // Rejections and duplicate attempts can reuse a committed ID. Inherited
  // commands still belong to the journal, even if the current actor changed.
  const accepted = trace.filter(t => t?.outcome === "accepted" && (t.kind === "action" || t.kind === "system"))
  if (!Array.isArray(inputs) || trace.filter(t => t?.step === step).length !== 1 ||
      accepted.filter(t => t.commandId === commandId).length !== 1) return
  const matches = inputs.filter(i => i?.commandId === commandId)
  const input = matches[0]
  if (matches.length !== 1 || input.source !== "actor" || input.tick !== tick || input.command !== operation ||
      (input.actor !== undefined && input.actor !== row.actor) || (input.role !== undefined && input.role !== row.role) ||
      changes(input.input, row.input).length) return

  // A missing or reordered attempt could hide the first of two identical calls.
  const calls = accepted.filter(t => t.kind === "action" && t.tick === tick && t.operation === operation)
  const commands = inputs.filter(i => i?.source === "actor" && i.tick === tick && i.command === operation)
  if (calls.length !== commands.length || calls.some((t, i) =>
    t.commandId !== commands[i].commandId || (i > 0 && t.step <= calls[i - 1].step))) return
  return step
}

function trigger(bundle: Bundle, breach: Breach) {
  for (const row of bundle.trace) {
    if (row?.tick !== breach.tick) continue
    const entries = observedEntries(row)
    const seen = firstBreach(entries, breach.check, row.tick)
    // Stop at the first appearance, even on a read or rejection. Later
    // observations can carry the same finding forward unchanged.
    if (seen) {
      if (seen.tick !== breach.tick || seen.operation !== breach.operation || seen.message !== breach.message ||
          row.operation !== breach.operation) return
      return verifiedStep(bundle, row)
    }
    if (row.operation === breach.operation && row.outcome === "accepted" &&
        (row.kind === "action" || row.kind === "system") &&
        (!Array.isArray(entries) || entries.some(e => field(e, "check") === breach.check))) return
  }
}

export function checks(bundle: Bundle): Finding[] {
  const { episode, scores } = bundle
  const results: Finding[] = []
  for (const grader of episode.graders) {
    if (grader?.kind !== "check" || typeof grader.name !== "string") continue
    const { name } = grader
    const finding: Finding = { name }
    results.push(finding)
    const passed = field(scores.final, name)
    if (typeof passed === "boolean") finding.passed = passed
    if (passed !== false) continue

    const point = scores.curve.find(p => tickThrough(p?.tick, episode.ticks) && field(p.values, name) === false)
    if (point) finding.tick = point.tick
    const breach = recorded(bundle, name)
    if (!breach || (point && breach.tick !== point.tick)) continue
    finding.tick = breach.tick
    finding.operation = breach.operation
    finding.message = breach.message
    const step = trigger(bundle, breach)
    if (step !== undefined) finding.step = step
  }
  return results
}
