import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { Random } from "../packages/core/random.ts"

const full = { min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER }

test("replay v1 golden draws", () => {
  const random = new Random(7)
  assert.equal(random.int(["demand", "stand", 1], { min: 0, max: 40 }), 22)
  assert.equal(random.bps(["spoilage", 1]), 5171)
  assert.equal(random.pick(["weather", 1], ["sun", "rain", "heat"]), "rain")
  assert.equal(random.weighted(["fruit", 1], [
    { value: "lime", weight: 2 }, { value: "lemon", weight: 7 },
  ]), "lemon")
  assert.deepEqual(random.shuffle(["deck", 1], [1, 2, 3, 4, 5, 6, 7, 8]), [5, 3, 2, 6, 1, 7, 8, 4])
})

test("the same seed and path replay in any order, even after retries and shuffles", () => {
  const original = new Random(7)
  const fork = new Random(7)
  const paths = [["a"], ["a", 1], ["a", 2]] as const
  const expected = paths.map(path => original.int(path, full))
  fork.shuffle(["a"], paths)
  fork.int([0], { min: -1, max: full.max })
  for (const [i, path] of [...paths.entries()].reverse()) {
    assert.equal(fork.int(path, full), expected[i])
    assert.equal(original.int(path, full), expected[i])
  }
  assert.notEqual(new Random(7 + 2 ** 32).int(paths[0], full), expected[0])
})

test("path encoding preserves boundaries, types and UTF-16 code units", () => {
  const random = new Random(7)
  const paths = [[], [""], ["a", "b"], ["a/b"], ["a:b"], ["ab"], [1], ["1"],
    ["a\0b"], ["🍋", -1], ["\ud800"], ["\ufffd"], ["é"], ["e\u0301"]]
  const draws = paths.map(path => random.int(path, full))
  assert.equal(new Set(draws).size, paths.length)
  assert.equal(random.int(["🍋", -1], full), 5634198921719019)
  assert.equal(random.int([], full), -1784881820869475)
})

test("inclusive limits, wide ranges and rejection of the incomplete group", () => {
  const random = new Random(7)
  assert.equal(random.bps([4766]), 10_000)
  assert.equal(random.bps([8578]), 0)
  for (const bound of [full.min, -3, 0, full.max]) {
    assert.equal(random.int([], { min: bound, max: bound }), bound)
  }
  // Width 2^53 + 1. The first candidate 10879653727145916 must be discarded.
  assert.equal(random.int([0], { min: -1, max: full.max }), 8022315616801122)
})

test("invalid seeds, paths and bounds fail before drawing", () => {
  const random = new Random(-2)
  for (const bad of [NaN, Infinity, -Infinity, 0.1, full.max + 1, full.min - 1]) {
    assert.throws(() => new Random(bad), RangeError)
    assert.throws(() => random.int([], { min: bad, max: full.max }), RangeError)
    assert.throws(() => random.int([], { min: full.min, max: bad }), RangeError)
  }
  assert.throws(() => random.int([], { min: 2, max: 1 }), RangeError)
  for (const part of [NaN, Infinity, -Infinity]) {
    assert.throws(() => random.int([part], full), TypeError)
  }
  assert.throws(() => random.shuffle(Array(1), []), TypeError)
})

test("picks and Fisher-Yates preserve input references, duplicates and frozen arrays", () => {
  const random = new Random(-1)
  const path = Object.freeze(["deck", 1])
  const a = Object.freeze({ id: 1 })
  const b = Object.freeze({ id: 2 })
  const deck = Object.freeze([a, b, a])
  assert.throws(() => random.pick(path, []), RangeError)
  assert.equal(random.pick(path, [a]), a)
  assert.deepEqual(random.shuffle(path, []), [])
  assert.deepEqual(random.shuffle(path, [a]), [a])
  const result = random.shuffle(path, deck)
  assert.notEqual(result, deck)
  assert.deepEqual(random.shuffle(path, deck), result)
  assert.equal(result.filter(x => x === a).length, 2)
  assert.equal(result.filter(x => x === b).length, 1)
})

test("weighted picks use exact integer intervals and skip zero weights", () => {
  const random = new Random(7)
  const choices = Object.freeze([
    Object.freeze({ value: "a", weight: 1 }),
    Object.freeze({ value: "b", weight: 0 }),
    Object.freeze({ value: "c", weight: 2 }),
  ])
  for (let i = 0; i < 16; i++) {
    assert.equal(random.weighted([i], choices), random.pick([i], ["a", "c", "c"]))
  }
  assert.equal(random.weighted([], [{ value: 42, weight: full.max }]), 42)
  assert.throws(() => random.weighted([], []), RangeError)
  assert.throws(() => random.weighted([], [{ value: 1, weight: 0 }]), RangeError)
  for (const weight of [-1, 0.5, NaN, Infinity, full.max]) {
    assert.throws(() => random.weighted([], [{ value: 1, weight: 1 }, { value: 2, weight }]), RangeError)
  }
})

test("purity guard scans domain handlers, accepts simulated time and supports file arguments", t => {
  const cwd = mkdtempSync(join(tmpdir(), "terrarium-purity-"))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const script = fileURLToPath(new URL("../scripts/check-purity.mjs", import.meta.url))
  const run = (...files: string[]) => spawnSync(process.execPath, [script, ...files], { cwd, encoding: "utf8" })
  mkdirSync(join(cwd, "packages/core"), { recursive: true })
  mkdirSync(join(cwd, "examples"))
  writeFileSync(join(cwd, "packages/core/safe.ts"), `
    const phase = () => [Math.random(), Date.now(), new Date(), performance.now()]
    const model = {
      decide: { Post: (_, c, { now }) => [new Date(c.at), now] },
      evolve() { return "Math.random()" } // Date.now()
    }
  `)
  writeFileSync(join(cwd, "examples/bad.ts"), `
    function post() { return Math.random() }
    const events = { Posted: () => Date.now() } as const
    const model = { decide: { Post: post, Book() { return new Date() } }, evolve: events }
    const other = { decide() { return globalThis.performance["now"]() } }
    const evolve = () => crypto.randomUUID()
    function decide() { return process.hrtime.bigint() }
    const rule = { "evolve": () => Date() }
  `)
  const safe = run("packages/core/safe.ts")
  assert.equal(safe.status, 0, safe.stderr)
  const all = run()
  assert.equal(all.status, 1)
  assert.doesNotMatch(all.stderr, /safe\.ts/)
  assert.match(all.stderr, /bad\.ts:2:\d+: Math\.random/)
  for (const source of ["Date.now", "performance.now", "crypto.randomUUID", "process.hrtime"]) {
    assert.ok(all.stderr.includes(source), all.stderr)
  }
  assert.equal(all.stderr.match(/host Date/g)?.length, 2)
  writeFileSync(join(cwd, "broken.ts"), "const decide = (")
  const broken = run("broken.ts")
  assert.equal(broken.status, 1)
  assert.match(broken.stderr, /broken\.ts:1:/)
})
