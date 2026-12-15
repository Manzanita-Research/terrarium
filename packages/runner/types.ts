import type { Effect, Schema as S } from "effect"
import type { RoleApi, ScenarioData, Operation } from "../core/index.ts"

export interface Input {
  tick: number
  source: "actor" | "implicit" | "phase" | "control" | "scheduled" | "oracle"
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
  kind: "read" | "action" | "system"
  turn: number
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
  eventStart: number
  eventCount: number
  /** Position in the ordered, fully applied event journal when read. */
  viewVersion?: number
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

type Surface<C> = {
  readonly [K in keyof C]: C[K] extends { get: (key: infer Id, ...args: infer _Args) => infer R }
    ? { get(key: Id): R }
    : C[K] extends (input: infer I, ...args: infer _Args) => infer R
      ? (input: I, options?: { commandId?: string }) => R
      : never
}
export interface Seat<A extends RoleApi = RoleApi> {
  readonly api: A
  readonly client: Surface<Effect.Success<A["clientInProcess"]>>
  readonly brief: string
  readonly role: string
  readonly tick: number
  readonly budget: ScenarioData["budget"]
  readonly remaining: number
  readonly ended: boolean
  readonly endTurn: Effect.Effect<void, unknown>
  /** An adapter failed to decode the request before RPC middleware could run. */
  reject(operation: string, input: unknown, reason: string, commandId?: string): Effect.Effect<never, import("../core/clock.ts").SeatError>
  send(command: Operation, commandId?: string): Effect.Effect<unknown, unknown>
  read(view: string, key: string): Effect.Effect<unknown, unknown>
}

export interface Actor {
  readonly name: string
  readonly role?: string
  /** Journal playback already includes every explicit turn boundary. */
  readonly recordedTurns?: boolean
  readonly play: (seat: Seat) => Effect.Effect<void, unknown>
}
export function scripted<A extends RoleApi>(name: string, api: A, play: (seat: Seat<A>) => Effect.Effect<void, unknown>): Actor {
  return { name, play(seat) {
    if (api !== seat.api) throw new Error("Scripted actor was given the wrong role")
    return play(seat as Seat<A>)
  } }
}

export type FailureStage = "setup" | "actor" | "settle" | "score" | "finalize"
export class RunFailure extends Error {
  readonly _tag = "RunFailure"
  constructor(readonly stage: FailureStage, readonly tick: number, readonly bundle: Bundle | undefined, cause: unknown) {
    const reason = cause instanceof Error ? cause.message || cause.name : String(cause)
    super(`Tick ${tick} ${stage} failed. ${reason}`, { cause })
  }
}
export interface RunOptions {
  readonly id?: string
  readonly settleTimeoutMs?: number
}
