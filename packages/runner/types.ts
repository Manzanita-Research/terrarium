import { Context, Effect, type Schema as S } from "effect"
import type { RoleApi, ScenarioData, Operation, Work } from "../core/index.ts"

export interface Input {
  tick: number
  source: "actor" | "phase" | "control" | "scheduled" | "oracle"
  commandId: string
  command: string
  input: S.Json
  role?: string
  actor?: string
}
export interface Fact {
  tick: number
  event: S.Json
  envelope: { id: string, stream: string, seq: number, commandId: string, correlationId: string, at: number }
}
export type Scores = Record<string, number | boolean>
export interface Snapshot {
  tick: number
  visible: S.Json
  grader: S.Json
  scores: Scores
  eventCount: number
}
export interface Attempt {
  kind: "read" | "action"
  tick: number
  role: string
  actor: string
  step: number
  operation: string
  commandId?: string
  input: S.Json
  output: S.Json
  outcome: string
  startMs: number
  durationMs: number
  eventCount: number
  observation?: { visible: S.Json, grader: S.Json }
}
export type Trace = Attempt
export interface Bundle {
  episode: {
    schema: 1
    id: string
    world: string
    version: string
    scenario: ScenarioData
    actor: string
    role: string
    status: "completed" | "limited" | "abandoned" | "failed"
    reason: string
    ticks: number
    durationMs: number
    graders: { name: string, kind: string, higherIsBetter: boolean }[]
  }
  inputs: Input[]
  events: Fact[]
  trace: Trace[]
  snapshots: Snapshot[]
  scores: { final: Scores, curve: { tick: number, values: Scores }[] }
}

export interface Seat<A extends RoleApi = RoleApi> {
  readonly api: A
  readonly client: Effect.Success<A["clientInProcess"]>
  readonly brief: string
  readonly role: string
  readonly tick: number
  readonly remaining: number
  readonly ended: boolean
  readonly endTurn: Effect.Effect<void, unknown>
  send(command: Operation, commandId?: string): Effect.Effect<unknown, unknown>
  read(view: string, key: string): Effect.Effect<unknown, unknown>
}

export interface Actor {
  readonly name: string
  readonly role?: string
  /** Journal playback already includes every explicit turn boundary. */
  readonly recordedTurns?: boolean
  readonly play: (seat: Seat) => Work
}
export function scripted<A extends RoleApi>(name: string, api: A, play: (seat: Seat<A>) => Effect.Effect<void, unknown>): Actor {
  return { name, play(seat) {
    if (api !== seat.api) throw new Error("Scripted actor was given the wrong role")
    // The server behind the issued client owns the host context. A policy
    // written as a script receives the seat, not the runner's services.
    return play(seat as Seat<A>).pipe(Effect.updateContext(() => Context.empty()))
  } }
}

export interface RunOptions {
  readonly id?: string
  readonly settleTimeoutMs?: number
}
