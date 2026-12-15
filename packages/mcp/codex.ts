import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { external, type Options } from "./session.ts"
import { child } from "./child.ts"
import { seatHeader } from "./http.ts"

export interface CodexOptions extends Options {
  command?: string
  /** Optional explicit Codex model override; omit to use ~/.codex/config.toml default. */
  model?: string
  reasoningEffort?: "low" | "medium" | "high"
  opening?: string
  systemPrompt?: string
}

function defaultCodexModel(codexHome: string): string {
  try {
    const raw = readFileSync(join(codexHome, "config.toml"), "utf8")
    const match = raw.match(/^\s*model\s*=\s*"([^"]+)"/m)
    return match?.[1] ?? "codex-default"
  } catch {
    return "codex-default"
  }
}

/** Run the authenticated local Codex CLI against a Terrarium Streamable HTTP MCP seat. */
export function codexExec(opts: CodexOptions = {}) {
  const codexHome = process.env.CODEX_HOME ?? join(homedir(), ".codex")
  const detectedModel = opts.model ?? defaultCodexModel(codexHome)
  const name = opts.name ?? "Codex · " + detectedModel
  return external({
    ...opts,
    name,
    model: detectedModel,
    finishMs: opts.finishMs ?? 15_000,
    mode: "spawn",
    launch: child(async c => {
      const token = c.headers[seatHeader] ?? ""
      const unit = c.brief.toLowerCase().includes("week") ? "week" : "turn"
      const endTool = c.tools.find(t => t.endsWith("_EndTurn_send")) ?? "Operator_EndTurn_send"
      const prompt = [
        opts.systemPrompt ?? c.brief,
        "",
        "Play this Terrarium simulation using ONLY the MCP tools from the 'terrarium' server.",
        "- Call ONE tool at a time and wait for its response before calling the next tool (parallel calls return 409).",
        "- You have " + c.budget.actionsPerTick + " calls per " + unit + " including reads and EndTurn. Complete all " + c.budget.ticks + " " + unit + "s.",
        '- For reads (*_get), pass ONLY {"key":"one"}. Omit atLeast and where.',
        '- For commands (*_send), pass {"commandId":"unique-id","input":{...}} using a fresh commandId every call.',
        "- End each " + unit + " by calling " + endTool + ' with {"commandId":"end-1","input":{}} (incrementing each ' + unit + ").",
        "- Stop calling tools immediately once the final week's EndTurn returns, and write a brief 1-sentence closing summary.",
        opts.opening ?? 'Begin by reading the available views with key "one".',
      ].join("\n")
      const args = [
        "exec",
        "--skip-git-repo-check",
        "--ephemeral",
        "--ignore-user-config",
        "--dangerously-bypass-approvals-and-sandbox",
        "--json",
        ...(opts.model ? ["-m", opts.model] : []),
        "-c", "model_reasoning_effort=" + JSON.stringify(opts.reasoningEffort ?? "low"),
        "-c", "mcp_servers.terrarium.url=" + JSON.stringify(c.url),
        "-c", "mcp_servers.terrarium.http_headers={" + JSON.stringify(seatHeader) + "=" + JSON.stringify(token) + "}",
        prompt,
      ]
      return {
        command: opts.command ?? "codex",
        model: detectedModel,
        transcript: "codex" as const,
        home: homedir(),
        allowed: [...c.tools],
        args,
        env: {
          CODEX_HOME: codexHome,
          ...(process.env.USER ? { USER: process.env.USER } : {}),
          ...(process.env.LOGNAME ? { LOGNAME: process.env.LOGNAME } : {}),
        },
      }
    }),
  })
}
