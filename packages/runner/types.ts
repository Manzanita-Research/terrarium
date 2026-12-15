import type { Metadata, WorldMetadata } from "../core/metadata.ts"
import type { Tool, Toolkit } from "effect/ai"
import type { Effect, Schema as S } from "effect"
import type { RoleApi, ScenarioData, Operation, Provider, Source } from "../core/index.ts"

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
  /** For simultaneous turns. The main visible field stays on the primary role. */
  byRole?:Record<string,S.Json>
  tick: number
  visible: S.Json
  grader: S.Json
  scores: Scores
  eventCount: number
}
export type Provenance = "measured" | "reported" | "estimated" | "unknown"
export interface Usage {
  bucket: "actor" | "world"
  model: string
  input?: number
  output?: number
  cached?: number
  cacheWrite?: number
  reasoning?: number
  source: Provenance
  reportedUsd?: number
}
export interface Trace {
  /** Historical evidence copied after verification, excluded from this branch's spend. */
  inherited?: boolean
  kind: "read" | "action" | "system" | "model" | "summary" | "oracle" | "harness"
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
  timing?: "reported" | "unknown"
  eventStart: number
  eventCount: number
  /** Position in the ordered, fully applied event journal when read. */
  viewVersion?: number
  observation?: { visible: S.Json, grader: S.Json }
  usage?: Usage
  /** Provider tool-call id and parent trace step link a decision to every call it generated. */
  callId?: string
  parentStep?: number
  provider?: S.Json
  results?: S.Json
  requestId?: string
  source?: Source
  mode?: "live" | "stub" | "record" | "replay"
  attempt?: number
  landsAt?: number
  expired?: boolean
  pendingAtEnd?: boolean
  reused?: boolean
}
export type Attempt = Trace
export interface SeatTurn {
  opening?:{eventCount:number,visible:S.Json,grader:S.Json}
  role:string
  actor:string
  startMs:number
  durationMs:number
  actions:number
  boundary:Turn["boundary"]|"absent"
}
export interface Turn {
  seats?: SeatTurn[]
  tick: number
  actor: string
  role: string
  startMs: number
  durationMs: number
  settleMs: number
  actions: number
  boundary: "explicit" | "implicit" | "action-limit" | "abandoned" | "partial"
}
export interface SeedChange { after: number, seed: number }
export interface ForkOrigin {
  id: string
  tick: number
  policy?: "keep" | "reseed"
  seedChanged?: boolean
  restored?: "journal" | "checkpoint" | "fallback"
  checkpointTick?: number
  prefix?: string
}
export interface Parent {
  id: string
  tick: number
  actor: string
  seed: number
  priorSeed: number
  policy: "keep" | "reseed"
  worldVersion: string
  scenarioVersion: string
  remaining: { ticks: number, tokens?: number, wallMs?: number }
  prefix: string
  prefixCalls?: number
  ancestors?: ForkOrigin[]
  restored: "journal" | "checkpoint" | "fallback"
  checkpointTick?: number
}
export interface Checkpoint {
  version: 1
  tick: number
  eventCount: number
  digest: string
  pending: S.Json
}
export interface Bundle {
  episode: {
    schema: 1
    id: string
    world: string
    unitMs?: number
    version: string
    scenario: ScenarioData
    epoch: number
    worldMetadata?: WorldMetadata
    actorMetadata?: Metadata
    actorConfig: S.Json
    oracleConfig?: S.Json
    harness?: HarnessReport
    byRoleHarness?:Record<string,HarnessReport>
    parent?: Parent
    seeds?: SeedChange[]
    checkpoints?: Checkpoint[]
    scenarioDigest?: string
    turnMode?: "simultaneous"
    turns: Turn[]
    actor: string
    role: string
    status: "completed" | "limited" | "abandoned" | "failed" | "suspended"
    reason: string
    ticks: number
    durationMs: number
    failure?: { stage: FailureStage, tick: number, tag: string, step?: number }
    graders: { name: string, kind: string, higherIsBetter: boolean, role?: string }[]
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
  readonly scopeCommandId?: (id:string)=>string
  readonly client: Surface<Effect.Success<A["clientInProcess"]>>
  readonly toolkit: Effect.Effect<Toolkit.WithHandler<Record<string, Tool.Any>>>
  /** Public, settled observations preceding a change of operator. No transcripts or graders. */
  readonly history?: readonly { readonly tick: number, readonly visible: S.Json }[]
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

export interface HarnessReport {
  name: string
  version?: string
  mode: "spawn" | "attach"
  protocol: { offered: string[], negotiated?: string, requested?: string }
  tools: string[]
  observedTools?: string[]
  requests?: number
  finalRequests?: number
  allowed?: string[]
  disabledBuiltins?: boolean
  model?: string
  status?: string
  endReason?: string
  calls?: number
  usage?: Usage[]
  totalUsd?: number
  malformed?: number
  denials?: { tool: string, id?: string }[]
  forwarded?: number
  unlinked?: number
  exitCode?: number
}

/** A trusted transport adapter. Its client only receives a connection and the public brief. */
export interface ActorSession {
  readonly authorize: (headers: Readonly<Record<string, string>>, tick: number) => boolean
  readonly play: Actor["play"]
  readonly finish: (reason: string) => Effect.Effect<void, unknown>
}
export interface SessionHost {
  api: RoleApi
  role: string
  budget: ScenarioData["budget"]
  brief: string
  /** Adapter-only publication. Never send the control journal to the client. */
  progress: () => { tick: number, step: number, elapsed: number, eventCount: number }
  report: (report: HarnessReport, annotate?: (trace: Trace[]) => void) => void
}

export interface Actor {
  readonly metadata?: Metadata
  /** A sealed round seats these roles in the declared order before one settlement. */
  readonly roster?:Readonly<Record<string,Actor|null>>
  readonly name: string
  readonly config?: S.Json
  /** Fork fresh per-episode state for actors that keep chat history. */
  readonly create?: () => Actor
  readonly connect?: (host: SessionHost) => Effect.Effect<ActorSession, unknown, unknown>
  /** A shared device can serialize whole episodes before their clocks begin. */
  readonly exclusiveResource?: object
  readonly role?: string
  /** Journal playback already includes every explicit turn boundary. */
  readonly recordedTurns?: boolean
  readonly recordedWorld?: readonly Trace[]
  readonly recording?: Bundle
  readonly recordedEnd?: Pick<Bundle["episode"], "ticks" | "reason" | "status">
  readonly play: (seat: Seat) => Effect.Effect<void, unknown>
}
export function scripted<A extends RoleApi>(name: string, api: A, play: (seat: Seat<A>) => Effect.Effect<void, unknown>,
  config?: S.Json, metadata?: Metadata): Actor {
  return { name, config, metadata, play(seat) {
    if (api !== seat.api) throw new Error("Scripted actor was given the wrong role")
    return play(seat as Seat<A>)
  } }
}

export type FailureStage = "restore" | "setup" | "actor" | "oracle" | "settle" | "score" | "finalize"
export class RunFailure extends Error {
  readonly _tag = "RunFailure"
  constructor(readonly stage: FailureStage, readonly tick: number, readonly bundle: Bundle | undefined, cause: unknown) {
    const reason = cause instanceof Error ? cause.message || cause.name : String(cause)
    super(`Tick ${tick} ${stage} failed. ${reason}`, { cause })
  }
}
export type SavedReply = Pick<Trace, "tick" | "operation" | "input" | "output" | "provider" | "usage">
export interface ResponseCache {
  read(tick: number, step: number): Promise<SavedReply | undefined>
  write(tick: number, step: number, value: SavedReply): Promise<void>
}

export interface OracleOptions {
  readonly mode?: "live" | "stub" | "record" | "replay"
  readonly providers?: Readonly<Record<string, Provider>>
  readonly records?: readonly Trace[]
  /** Replay through this tick inclusively, then use the configured providers. */
  readonly replayThrough?: number
  readonly timeoutMs?: number
  readonly retries?: number
  readonly concurrency?: number
}
export interface RunOptions {
  readonly oracles?: OracleOptions
  readonly responseCache?: ResponseCache
  readonly id?: string
  readonly epoch?: number
  readonly settleTimeoutMs?: number
  /** Zero disables building new checkpoints. Enabled for opt-in worlds every 25 ticks. */
  readonly checkpointEvery?: number
}
