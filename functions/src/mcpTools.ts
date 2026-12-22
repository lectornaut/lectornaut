/**
 * Remote MCP servers as chat tools (`@genkit-ai/mcp`).
 *
 * A team admin adds one custom-tool integration of kind `mcp` per server;
 * every tool that server lists becomes a chat tool named
 * `mcp__<wireName>__<tool>`. Our own name, not the plugin's `server/tool`:
 * Genkit sends only the part after the last `/` to the provider, so two
 * servers' `search` tools (or one shadowing a built-in) would collide.
 *
 * Connections are short-lived: turn prep connects, lists and closes; each
 * call connects, calls and closes. Nothing stays open on the instance and
 * there is no lifecycle to thread through sends, resumes, sub-agents and
 * workflow runs.
 * ponytail: ~2 extra round trips per call (initialize + tools/list). Keep one
 * client per turn if MCP latency starts to matter.
 *
 * Every call follows the chat's permission mode (Ask / Automatic / Allow),
 * the same pending → interrupt → restart channel as connection writes, with
 * confirm kind `mcpCall`. A server's own read-only hints are not trusted.
 */

import { createMcpClient } from "@genkit-ai/mcp"
import { logger } from "firebase-functions/v2"
import type { ToolAction } from "genkit"
import { tool, z } from "genkit/beta"
import type { BotActionContext } from "./botBuiltinTools.js"
import { resolveToolPermission } from "./botToolPermissions.js"
import { interpretResumedConfirmation } from "./connectionsCore.js"
import { ai } from "./genkitClient.js"
import { loadMcpAuthValue } from "./integrations.js"
import { BlockedDestinationError, safeStreamingFetch } from "./safeFetch.js"
import type { TeamCustomToolDoc } from "./teamCustomTools.js"

export const MCP_TOOL_PREFIX = "mcp__"
/** `metadata.interrupt.confirm` value on a paused MCP call. */
/** Confirm kind for calls to outside systems: MCP tools and webhook tools. */
export const MCP_CONFIRM_KIND = "mcpCall"

export const isMcpToolName = (name: string) => name.startsWith(MCP_TOOL_PREFIX)

const LIST_TIMEOUT_MS = 8_000
const CALL_TIMEOUT_MS = 30_000
/**
 * All MCP calls of one request share this budget so slow servers (LLM-backed
 * tools like DeepWiki's ask_wiki_question run 30s+) can't eat the 90s
 * TURN_DEADLINE_MS in bot.ts and abort the whole turn; the rest is left for
 * the model to answer.
 */
export const MCP_TURN_BUDGET_MS = 55_000
const MIN_CALL_MS = 3_000
const MAX_TOOLS_PER_SERVER = 40
/** Fixed plugin-side server name, so tool lookup is `srv/<tool>`. */
const PLUGIN_SERVER_NAME = "srv"

type McpDoc = TeamCustomToolDoc & {
  action: Extract<TeamCustomToolDoc["action"], { kind: "mcp" }>
}

export const isMcpDoc = (doc: TeamCustomToolDoc): doc is McpDoc =>
  doc.action.kind === "mcp"

/** Provider-safe (`[A-Za-z0-9_-]`, ≤64) and unique per server. */
function wireNameFor(serverWireName: string, toolName: string): string {
  const safe = toolName.replace(/[^A-Za-z0-9_-]/g, "_")
  return `${MCP_TOOL_PREFIX}${serverWireName}__${safe}`.slice(0, 64)
}

/** Connect, hand the listed tools to `fn`, always disconnect. */
async function withMcpTools<T>(
  doc: McpDoc,
  authValue: string,
  timeoutMs: number,
  fn: (tools: ToolAction[]) => Promise<T>
): Promise<T> {
  const headers: Record<string, string> =
    doc.action.authHeaderName && authValue
      ? { [doc.action.authHeaderName]: authValue }
      : {}
  const client = createMcpClient({
    name: "lectornaut",
    serverName: PLUGIN_SERVER_NAME,
    mcpServer: {
      url: doc.action.url,
      requestInit: { headers },
      fetch: safeStreamingFetch,
    },
  })
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      (async () => {
        await client.ready()
        // The plugin swallows connect errors: it disables the client and
        // keeps the message, so check rather than list nothing silently.
        if (!client.isEnabled()) {
          throw new Error(client._server?.error ?? "Could not connect.")
        }
        return fn((await client.getActiveTools(ai)) as ToolAction[])
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out after ${timeoutMs / 1000}s.`)),
          timeoutMs
        )
      }),
    ])
  } finally {
    clearTimeout(timer)
    await client.disable().catch(() => {})
  }
}

const authValueOf = (doc: McpDoc) =>
  doc.action.hasAuth ? loadMcpAuthValue(doc.teamId, doc.id) : ""

const originalName = (t: ToolAction) =>
  t.__action.name.slice(PLUGIN_SERVER_NAME.length + 1)

const failure = (error: string, status?: "declined") => ({
  ok: false as const,
  error,
  ...(status ? { status } : {}),
})

/**
 * The current turn's tool result skips history compression (it only trims
 * older responses), so cap it here at the same 20k chars.
 */
const MAX_RESULT_CHARS = 20_000

function capResult(result: unknown): unknown {
  const text = JSON.stringify(result) ?? ""
  if (text.length <= MAX_RESULT_CHARS) return result
  return {
    truncated: true,
    note: `Result cut to ${MAX_RESULT_CHARS} of ${text.length} characters.`,
    partial: text.slice(0, MAX_RESULT_CHARS),
  }
}

/**
 * Stand-in for an approved MCP call whose server no longer lists the tool
 * when the turn resumes (outage, rename, cap): the restart must find a tool
 * by that name or Genkit fails the whole turn.
 */
export function mcpUnavailableTool(name: string) {
  return tool(
    {
      name,
      description: "Unavailable MCP tool.",
      inputSchema: z.any(),
      outputSchema: z.any(),
    },
    async () =>
      failure(
        "The MCP server didn't offer this tool when the call resumed (unreachable or removed). Nothing was sent."
      )
  )
}

const errorText = (e: unknown) =>
  e instanceof BlockedDestinationError
    ? "The MCP server address is not allowed (private or invalid)."
    : e instanceof Error
      ? e.message
      : String(e)

/**
 * The chat tools for one MCP integration. Best-effort: an unreachable or
 * misconfigured server logs and contributes no tools, so it never fails the
 * turn. `allowInterrupts` is false on headless runs, where Ask mode can't
 * prompt anyone.
 */
export async function buildMcpToolsForChat(
  doc: McpDoc,
  opts: { allowInterrupts: boolean; deadlineAt: number }
) {
  let listed: { name: string; description: string; inputJsonSchema: unknown }[]
  try {
    const authValue = await authValueOf(doc)
    listed = await withMcpTools(
      doc,
      authValue,
      LIST_TIMEOUT_MS,
      async (tools) =>
        tools.slice(0, MAX_TOOLS_PER_SERVER).map((t) => ({
          name: originalName(t),
          description: t.__action.description ?? "",
          inputJsonSchema: t.__action.inputJsonSchema,
        }))
    )
  } catch (e) {
    logger.warn("[mcp] Skipping MCP server for this turn", {
      teamId: doc.teamId,
      integrationId: doc.id,
      error: errorText(e),
    })
    return []
  }

  const seen = new Set<string>()
  return listed.flatMap((meta) => {
    const name = wireNameFor(doc.name, meta.name)
    if (seen.has(name)) return []
    seen.add(name)
    return [
      tool(
        {
          name,
          description:
            `[${doc.displayName || doc.name} · MCP] ${meta.description}`.trim(),
          inputJsonSchema: (meta.inputJsonSchema as object | undefined) ?? {
            type: "object",
          },
          outputSchema: z.any(),
        },
        async (input, ctx) => {
          const actionContext = ctx.context as BotActionContext | undefined
          const decision = interpretResumedConfirmation(ctx.resumed)
          if (decision === "declined") {
            return failure(
              "The user declined this call. Nothing was sent. Do not retry unless the user asks.",
              "declined"
            )
          }
          let permission
          try {
            permission = await resolveToolPermission({
              mode: actionContext?.toolPermissionMode,
              resumedDecision: decision,
              toolName: name,
              input,
              evaluate: actionContext?.evaluateToolPermission,
            })
          } catch (error) {
            logger.error("[mcp] Tool permission evaluation failed", {
              toolName: name,
              error,
            })
            return failure(
              "Permission evaluation failed. Nothing was sent. Try again or switch Permissions to Ask."
            )
          }
          if (permission.decision === "declined") {
            return failure(
              `Automatic permission denied: ${permission.reason}. Nothing was sent. Do not retry unless the user asks.`,
              "declined"
            )
          }
          if (permission.decision === "pending") {
            if (!opts.allowInterrupts) {
              return failure(
                "This MCP tool needs approval, and nobody can approve it in a background run. Set Permissions to Automatic or Allow to use it here."
              )
            }
            ctx.interrupt({ confirm: MCP_CONFIRM_KIND })
          }
          const timeoutMs = Math.min(
            CALL_TIMEOUT_MS,
            opts.deadlineAt - Date.now()
          )
          if (timeoutMs < MIN_CALL_MS) {
            return failure(
              "No time left for MCP calls in this turn. Answer with what you have; don't call MCP tools again this turn."
            )
          }
          try {
            const authValue = await authValueOf(doc)
            return await withMcpTools(
              doc,
              authValue,
              timeoutMs,
              async (tools) => {
                const target = tools.find((t) => originalName(t) === meta.name)
                if (!target) {
                  return failure(
                    `The MCP server no longer offers "${meta.name}".`
                  )
                }
                return capResult(await target(input))
              }
            )
          } catch (e) {
            // Returned, not thrown: a throwing tool aborts the whole turn.
            const text = errorText(e)
            return failure(
              text.startsWith("Timed out")
                ? `MCP call failed: ${text} This tool is too slow for chat; don't call it again this turn.`
                : `MCP call failed: ${text}`
            )
          }
        }
      ),
    ]
  })
}
