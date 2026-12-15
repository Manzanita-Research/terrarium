#!/usr/bin/env node
// Project files can live in either ESM or CommonJS package scopes.
import "tsx"
const command = process.argv[2] === "--project" ? 4 : process.argv[2]?.startsWith("--project=") ? 3 : 2
const { main } = process.argv[command] === "dash"
  ? await import("../packages/dashboard/server.ts")
  : await import("../packages/cli/main.ts")
const controller = new AbortController()
const cancel = () => controller.abort()
process.once("SIGINT", cancel)
process.once("SIGTERM", cancel)
try {
  await main(process.argv.slice(2), controller.signal)
} catch (error) {
  console.error(controller.signal.aborted ? "Interrupted. Completed runs are safe. Repeat the command to resume." :
    error instanceof Error ? error.message : String(error))
  process.exitCode = controller.signal.aborted ? 130 : 1
} finally {
  process.off("SIGINT", cancel)
  process.off("SIGTERM", cancel)
}
