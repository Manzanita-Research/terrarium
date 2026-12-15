import * as D from "@alchemy.run/domain"
import { Schema as S } from "effect"
import { RpcMiddleware } from "effect/rpc"

export class SeatError extends S.TaggedError<SeatError>()("SeatError", { reason: S.String }) {}
export class Gate extends RpcMiddleware.Service<Gate>()("Terrarium/Gate", { error: SeatError }) {}

const StartFields = { scenario: S.String, seed: S.Int, ticks: S.Int, actionsPerTick: S.Int }
class Started extends D.Event("EpisodeStarted", StartFields) {}
class TurnEnded extends D.Event("TurnEnded", {}) {}
class Stopped extends D.Event("EpisodeStopped", { reason: S.String }) {}
export class Start extends D.Command("StartEpisode", { input: StartFields, events: [Started] }) {}
export class EndTurn extends D.Command("EndTurn", { input: {}, middleware: [Gate], events: [TurnEnded] }) {}
export class Stop extends D.Command("StopEpisode", { input: { reason: S.String }, events: [Stopped] }) {}

export class Episode extends D.Aggregate("Episode", {
  id: S.String,
  state: S.Struct({ ...StartFields, status: S.String, turns: S.Int }),
  initial: { scenario: "", seed: 0, ticks: 0, actionsPerTick: 0, status: "pending", turns: 0 },
  commands: [Start, EndTurn, Stop], keyOf: () => "run",
  decide: {
    StartEpisode: (_, c) => [new Started({ scenario: c.scenario, seed: c.seed, ticks: c.ticks, actionsPerTick: c.actionsPerTick })],
    EndTurn: () => [new TurnEnded()],
    StopEpisode: (_, c) => [new Stopped({ reason: c.reason })],
  },
  evolve: {
    EpisodeStarted: (s, e) => ({ ...s, scenario: e.scenario, seed: e.seed, ticks: e.ticks,
      actionsPerTick: e.actionsPerTick, status: "running" }),
    TurnEnded: s => ({ ...s, turns: s.turns + 1 }),
    EpisodeStopped: (s, e) => ({ ...s, status: e.reason }),
  },
}) {}

// The queue is world state. An item has a stable identity even across checkpoint restore.
const Due = { due: S.Int, commandId: S.String, name: S.String, input: S.Json }
export class Scheduled extends D.Event("Scheduled", Due) {}
export class Schedule extends D.Command("Schedule", { input: Due, events: [Scheduled] }) {}
class Advanced extends D.Event("Advanced", { tick: S.Int }) {}
export class Advance extends D.Command("Advance", { input: {}, events: [Advanced] }) {}
export class Clock extends D.Aggregate("Clock", {
  id: S.String, state: S.Struct({ tick: S.Int, pending: S.Array(S.Struct(Due)) }),
  initial: { tick: 0, pending: [] }, commands: [Advance, Schedule], keyOf: () => "clock",
  decide: {
    Advance: s => [new Advanced({ tick: s.tick + 1 })],
    Schedule: (_, c) => [new Scheduled({ due: c.due, commandId: c.commandId, name: c.name, input: c.input })],
  },
  evolve: {
    Advanced: (s, e) => ({ tick: e.tick, pending: s.pending.filter(d => d.due > e.tick) }),
    Scheduled: (s, { due, commandId, name, input }) => ({
      ...s, pending: [...s.pending, { due, commandId, name, input }],
    }),
  },
}) {}

class TickSettled extends D.Event("TickSettled", {}) {}
export class Settle extends D.Command("Settle", { input: { id: S.String }, events: [TickSettled] }) {}
export class Marker extends D.Aggregate("TickMarker", {
  id: S.String, state: S.Boolean, initial: false, commands: [Settle], keyOf: c => c.id,
  decide: { Settle: done => done ? [] : [new TickSettled()] },
  evolve: { TickSettled: () => true },
}) {}
export class Settled extends D.View("Settled", {
  from: [Marker], key: Marker, state: S.Boolean, initial: false,
  evolve: { TickSettled: () => true },
}) {}
export class Tick extends D.Saga("Tick", { key: S.String }) {}
