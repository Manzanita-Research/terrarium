import { homedir } from "node:os"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { external, type Options } from "./session.ts"
import { child } from "./child.ts"

export interface ClaudeOptions extends Options {
  command?: string
  model: string
  /** Optional opening instruction for a directed harness check. */
  opening?: string
  /** Optional custom system prompt. */
  systemPrompt?: string
  /** A local, unauthenticated Anthropic Messages-compatible endpoint. Omit to use authenticated live Claude Code. */
  baseUrl?: string
  /** Narrow the explicit allowlist, e.g. to exercise a denied call. */
  allow?: readonly string[]
  onTerminal?: () => void
  observations?: () => { observedTools: string[], requests: number, finalRequests: number }
}

export function claudeCode(opts: ClaudeOptions) {
  let base: URL | undefined
  if (opts.baseUrl !== undefined) {
    base = new URL(opts.baseUrl)
    if (base.protocol !== "http:" || base.hostname !== "127.0.0.1" || !base.port || base.href !== base.origin + "/") {
      throw new Error("Use an explicit loopback model endpoint")
    }
  }
  const name = opts.name ?? "Claude Code · " + opts.model
  const local = base !== undefined
  return external({
    ...opts,
    name,
    finishMs: opts.finishMs ?? 15_000,
    mode: "spawn",
    launch: child(async (c, dir) => {
      const file = join(dir, "mcp.json")
      const selected = opts.allow ?? c.tools
      if (selected.some(tool => !c.tools.includes(tool))) throw new Error("Permission outside this role")
      const allowed = selected.map(tool => "mcp__terrarium__" + tool)
      await writeFile(
        file,
        JSON.stringify({ mcpServers: { terrarium: { type: "http", url: c.url, headers: c.headers } } }),
        { mode: 0o600, flag: "wx" },
      )
      const endTool = c.tools.find(t => t.endsWith("_EndTurn_send")) ?? "Operator_EndTurn_send"
      const unit = c.brief.toLowerCase().includes("week") ? "week" : "day"
      const prompt =
        c.brief +
        "\nUse only the terrarium MCP tools. Call ONE tool at a time and wait for its result before the next call. You have " +
        c.budget.actionsPerTick +
        " calls per " +
        unit +
        " including reads and EndTurn. Complete " +
        c.budget.ticks +
        " " +
        unit +
        "s. " +
        'For every read, pass only {"key":"one"}. Omit atLeast, where and consistency. ' +
        'For every command use {"commandId":"unique-id","input":{...}} with a new ID. ' +
        (opts.opening
          ? ""
          : "End each " +
            unit +
            " by calling mcp__terrarium__" +
            endTool +
            ' with {"commandId":"end-1","input":{}} for ' +
            unit +
            " 1, then end-2, etc. ") +
        "Keep calling tools until the last " +
        unit +
        " ends. " +
        (opts.opening ?? (local
          ? 'Begin by calling mcp__terrarium__Operator_Dashboard_get with exactly {"key":"one"}.'
          : 'Begin by reading the available views (e.g. Dashboard, Ledger, Inbox) with {"key":"one"}.'))
      const systemPrompt =
        opts.systemPrompt ??
        (local
          ? "You operate a vending machine. Every response must call one MCP tool. Never summarize or describe results. After reading the dashboard, take an action, then use EndTurn. Keep going until the simulation ends."
          : "You are playing a Terrarium simulation. Use only the terrarium MCP tools, calling one tool at a time. Never stop early — keep advancing with EndTurn until the simulation finishes.")
      return {
        observations: opts.observations,
        command: opts.command ?? "claude",
        model: opts.model,
        transcript: "claude-code" as const,
        ...(local ? {} : { home: homedir() }),
        allowed,
        disabledBuiltins: true,
        args: [
          ...(local ? ["--bare", "--restricted"] : []),
          "--disable-slash-commands",
          "--no-session-persistence",
          "--tools",
          "",
          "--strict-mcp-config",
          "--mcp-config",
          file,
          "--permission-mode",
          "dontAsk",
          ...(allowed.length ? ["--allowedTools", ...allowed] : []),
          "--model",
          opts.model,
          "--output-format",
          "stream-json",
          "--verbose",
          "--include-partial-messages",
          "--system-prompt",
          systemPrompt,
          "--print",
          prompt,
        ],
        env: {
          ...(local
            ? {
                ANTHROPIC_BASE_URL: base!.origin,
                ANTHROPIC_API_KEY: "local-only",
                CLAUDE_CONFIG_DIR: dir,
              }
            : {
                ...(process.env.USER ? { USER: process.env.USER } : {}),
                ...(process.env.LOGNAME ? { LOGNAME: process.env.LOGNAME } : {}),
              }),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          DISABLE_AUTOUPDATER: "1",
          DISABLE_ERROR_REPORTING: "1",
          DISABLE_TELEMETRY: "1",
          ENABLE_TOOL_SEARCH: "false",
        },
      }
    }),
  })
}
