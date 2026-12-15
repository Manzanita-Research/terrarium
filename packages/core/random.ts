type Path = readonly (string | number)[]
type Bounds = { min: number, max: number }

function safeInteger(value: number, name: string) {
  if (!Number.isSafeInteger(value)) throw new RangeError(`${name} must be a safe integer`)
}

// Replay format v1. JSON arrays preserve segment boundaries and distinguish
// numbers from strings. As in replay JSON, -0 and 0 are the same key.
// Hash the UTF-16LE bytes with FNV-1a-64, independent of host byte order.
function key(seed: number, path: Path, operation: "draw" | "shuffle") {
  if (!Array.isArray(path)) throw new TypeError("path must be an array")
  const segments = [...path]
  for (const part of segments) {
    if (typeof part !== "string" && !Number.isFinite(part)) {
      throw new TypeError("path segments must be strings or finite numbers")
    }
  }
  const encoded = JSON.stringify([seed, segments, operation])
  let hash = 0xcbf29ce484222325n
  for (let i = 0; i < encoded.length; i++) {
    const unit = encoded.charCodeAt(i)
    hash = BigInt.asUintN(64, (hash ^ BigInt(unit & 255)) * 0x100000001b3n)
    hash = BigInt.asUintN(64, (hash ^ BigInt(unit >>> 8)) * 0x100000001b3n)
  }
  return hash
}

// Each call starts its own SplitMix64 sequence. Use the top 54 bits to
// cover even [MIN_SAFE_INTEGER, MAX_SAFE_INTEGER]. Reject the incomplete
// last group so every residue has exactly the same number of preimages.
function sampler(state: bigint) {
  const size = 1n << 54n
  return (width: bigint) => {
    const limit = size - size % width
    for (;;) {
      state = BigInt.asUintN(64, state + 0x9e3779b97f4a7c15n)
      let z = state
      z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n)
      z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn)
      const draw = (z ^ (z >> 31n)) >> 10n
      if (draw < limit) return draw % width
    }
  }
}

/**
 * Stateless simulation draws. Give independent choices distinct paths.
 * Scalar helpers share the same draw for a path. Fisher-Yates uses a
 * separate sequence so its steps cannot alias user-supplied path suffixes.
 * Changing the algorithm changes replays. Unsuitable for cryptographic use.
 */
export class Random {
  readonly #seed: number

  constructor(seed: number) {
    safeInteger(seed, "seed")
    this.#seed = seed
  }

  /** Both endpoints are inclusive. */
  int(path: Path, { min, max }: Bounds): number {
    safeInteger(min, "min")
    safeInteger(max, "max")
    if (min > max) throw new RangeError("min must be <= max")
    const sample = sampler(key(this.#seed, path, "draw"))
    return Number(BigInt(min) + sample(BigInt(max) - BigInt(min) + 1n))
  }

  bps(path: Path): number {
    return this.int(path, { min: 0, max: 10_000 })
  }

  pick<T>(path: Path, values: readonly T[]): T {
    if (!values.length) throw new RangeError("cannot pick from an empty array")
    return values[this.int(path, { min: 0, max: values.length - 1 })]!
  }

  /** Nonnegative integer weights, with a positive safe integer total. */
  weighted<T>(path: Path, choices: readonly { value: T, weight: number }[]): T {
    let total = 0
    for (const { weight } of choices) {
      safeInteger(weight, "weight")
      if (weight < 0) throw new RangeError("weight must be nonnegative")
      total += weight
    }
    safeInteger(total, "total weight")
    if (!total) throw new RangeError("total weight must be positive")
    let ticket = this.int(path, { min: 0, max: total - 1 })
    for (const { value, weight } of choices) {
      if (ticket < weight) return value
      ticket -= weight
    }
    throw new RangeError("weights changed during selection")
  }

  shuffle<T>(path: Path, values: readonly T[]): T[] {
    const sample = sampler(key(this.#seed, path, "shuffle"))
    const result = [...values]
    for (let i = result.length - 1; i > 0; i--) {
      const j = Number(sample(BigInt(i + 1)))
      const value = result[i]!
      result[i] = result[j]!
      result[j] = value
    }
    return result
  }
}
