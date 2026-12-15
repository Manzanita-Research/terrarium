import { Schema as S } from "effect"

/** Public, data-only descriptions. Never serialize executable paths or the
 * world's private configuration into this surface. */
const text = S.NonEmptyString
const link = text.check(S.makeFilter(value => {
  try {
    const url = new URL(value)
    return url.protocol === "https:" && !url.username && !url.password
  } catch { return false }
}))
export const ValueFormat = S.Literals(["number", "usd-cents", "percent"])
export type ValueFormat = typeof ValueFormat.Type
const description = {
  label: S.optionalKey(text),
  description: S.optionalKey(text),
  source: S.optionalKey(link),
  parameters: S.optionalKey(S.Record(text, S.Union([S.String, S.Finite, S.Boolean]))),
}
export const Metadata = S.Struct(description)
export type Metadata = typeof Metadata.Type
export const WorldMetadata = S.Struct({
  ...description,
  formats: S.optionalKey(S.Record(text, ValueFormat)),
  /** Paths start at the opening role observation, never at the grader. */
  opening: S.optionalKey(S.Array(S.Struct({
    path: S.Array(text).check(S.isMinLength(1)), label: text, format: S.optionalKey(ValueFormat),
  }))),
})
export type WorldMetadata = typeof WorldMetadata.Type

export function publicMetadata(value: Metadata) {
  return S.decodeUnknownSync(Metadata)(value)
}
export function worldMetadata(value: WorldMetadata) {
  return S.decodeUnknownSync(WorldMetadata)(value)
}
