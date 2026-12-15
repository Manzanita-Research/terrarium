// Run from the repo root, or pass specific files. This is a syntax guard:
// it follows simple same-file handler bindings, not imports or call graphs.
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parseSync, visitorKeys } from "oxc-parser"

function* sources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!["node_modules", "dist", "coverage"].includes(entry.name)) yield* sources(file)
    } else if (entry.isFile() && /\.[cm]?[jt]sx?$/.test(file)) {
      yield file
    }
  }
}

function walk(node, visit) {
  if (!node) return
  visit(node)
  for (const key of visitorKeys[node.type] ?? []) {
    const child = node[key]
    if (Array.isArray(child)) child.forEach(item => walk(item, visit))
    else walk(child, visit)
  }
}

function name(node, computed = false) {
  if (node.type === "Literal") return node.value
  if (!computed && node.type === "Identifier") return node.name
}

function reference(node) {
  if (node.type === "Identifier") return node.name
  if (node.type === "MemberExpression") {
    const base = reference(node.object)
    const key = name(node.property, node.computed)
    return ["globalThis", "global", "window", "self"].includes(base) ? key : `${base}.${key}`
  }
  if (node.expression) return reference(node.expression)
}

const forbidden = new Set([
  "Math.random", "Date.now", "performance.now", "performance.timeOrigin",
  "process.hrtime", "process.uptime", "Temporal.Now",
  "crypto.randomUUID", "crypto.getRandomValues", "crypto.randomBytes",
])

function check(file) {
  const source = readFileSync(file, "utf8")
  const { program, errors } = parseSync(file, source)
  function report(offset, message) {
    const lines = source.slice(0, offset).split(/\r\n?|\n/)
    console.error(`${file}:${lines.length}:${lines.at(-1).length + 1}: ${message}`)
    process.exitCode = 1
  }
  for (const error of errors) report(error.labels[0]?.start ?? 0, error.message)
  if (errors.length) return

  const bindings = new Map()
  const handlers = []
  function register(key, value) {
    if (key === "decide" || key === "evolve") handlers.push(value)
  }
  walk(program, node => {
    if (node.type === "FunctionDeclaration" || node.type === "VariableDeclarator") {
      const id = node.id?.name
      const value = node.type === "FunctionDeclaration" ? node : node.init
      if (!id || !value) return
      register(id, value)
      // Don't guess between multiple declarations in different scopes.
      bindings.set(id, bindings.has(id) ? null : value)
    } else if (["Property", "MethodDefinition", "PropertyDefinition"].includes(node.type)) {
      register(name(node.key, node.computed), node.value)
    } else if (node.type === "AssignmentExpression") {
      const left = node.left
      register(left.type === "MemberExpression" ? name(left.property, left.computed) : left.name, node.right)
    } else if (node.type === "FunctionExpression") {
      register(node.id?.name, node)
    }
  })

  const seen = new Set()
  function inspect(node) {
    if (!node || seen.has(node)) return
    seen.add(node)
    if (node.type === "Identifier") return inspect(bindings.get(node.name))
    if (node.type === "ObjectExpression") {
      for (const prop of node.properties) inspect(prop.value ?? prop.argument)
      return
    }
    if (["ParenthesizedExpression", "TSAsExpression", "TSSatisfiesExpression"].includes(node.type)) {
      return inspect(node.expression)
    }
    walk(node, part => {
      if (part.type === "MemberExpression") {
        const ref = reference(part)
        if (forbidden.has(ref)) report(part.start, `${ref} in decide/evolve`)
      } else if (part.type === "CallExpression" || part.type === "NewExpression") {
        if (reference(part.callee) !== "Date") return
        // Date() reads the clock even if passed an argument.
        if (part.type === "CallExpression" || !part.arguments.length) {
          report(part.start, "host Date in decide/evolve")
        }
      }
    })
  }
  handlers.forEach(inspect)
}

const files = process.argv.slice(2)
if (files.length) files.forEach(check)
else for (const dir of ["packages", "examples"]) {
  if (existsSync(dir)) for (const file of sources(dir)) check(file)
}
