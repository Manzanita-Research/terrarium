import * as D from "@alchemy.run/domain"
import { Context, Effect, Schema as S } from "effect"
import { json, type Profile } from "./scenario.ts"
import type { Operation } from "./world.ts"

/** Only the author's explicit, public input and prompt cross this boundary. */
export interface OracleRequest<I = S.Json> extends Profile {
  readonly id: string
  readonly name: string
  readonly input: I
}
export interface OracleReply {
  readonly output: unknown
  readonly raw?: S.Json
  readonly usage?: {
    input?: number, output?: number, cached?: number, reasoning?: number,
    reportedUsd?: number, source: "measured" | "reported" | "estimated"
  }
}
// A decoder can reject the response before invoke() returns. Record the
// public body as soon as it exists, without retaining transport context.
export const RecordOracle = Context.Reference<(raw: S.Json, usage?: OracleReply["usage"]) => void>(
  "Terrarium/RecordOracle", { defaultValue: () => () => {} },
)

export interface Provider {
  readonly mode?: "live" | "record" | "stub"
  readonly invoke: (request: OracleRequest) => Effect.Effect<OracleReply, unknown>
}

const submission = {
  name: S.String, stream: S.String, seq: S.Int, commandId: S.String, operation: S.String, input: S.Json,
}
export class OraclePort extends D.ExternalSystem("TerrariumOracle", {
  submit: { args: submission, success: { accepted: S.Boolean } },
}) {}
export type Port = Effect.Success<typeof OraclePort>
const Submission = S.Struct(submission)
export type Submission = typeof Submission.Type
export interface Source { readonly stream: string, readonly seq: number, readonly commandId: string }
export interface AnyOracle {
  readonly name: string
  readonly version: string
  checkInput(data: unknown): S.Json
  checkOutput(data: unknown): S.Json
  landing(request: OracleRequest, output: S.Json): Operation
}

export function Oracle<I, O>(name: string, spec: {
  version: string
  input: S.Codec<I, unknown>
  output: S.Codec<O, unknown>
  lands: (request: OracleRequest<I>, output: O) => Operation
}) {
  if (!name || name.includes("/") || !spec.version) throw new Error("Invalid oracle name or version")
  const decodeInput = S.decodeUnknownSync(spec.input, { onExcessProperty: "error" })
  const decodeOutput = S.decodeUnknownSync(spec.output, { onExcessProperty: "error" })
  const typed = (r: OracleRequest): OracleRequest<I> => ({ ...r, input: decodeInput(r.input) })
  const api: AnyOracle = {
    name, version: spec.version,
    checkInput: input => json(decodeInput(input)),
    checkOutput: output => json(decodeOutput(output)),
    landing: (r, output) => spec.lands(typed(r), decodeOutput(output)),
  }
  return {
    ...api,
    request(port: Port, source: Source, input: I, operation = "reply") {
      const { stream, seq, commandId } = source
      return port.submit({ name, stream, seq, commandId, operation, input: api.checkInput(input) })
    },
    provider(invoke: (request: OracleRequest<I>) => Effect.Effect<OracleReply, unknown>,
      mode: Provider["mode"] = "record"): Provider {
      return { mode, invoke: r => invoke(typed(r)) }
    },
    stub(answer: (request: OracleRequest<I>) => O): Provider {
      return { mode: "stub", invoke: r => Effect.sync(() => ({ output: answer(typed(r)) })) }
    },
  }
}
