/**
 * `editWithAI` — the text editor's AI toolkit (Ask AI menu). One streaming,
 * session-less, tool-less generation: the client sends an instruction plus
 * the selected markdown (or the text before the caret) and gets markdown back
 * as raw text deltas, which it previews and applies only when the user accepts.
 *
 * Same guards as a chat turn: verified auth + App Check, content-edit
 * capability on the workspace, the team budget gate, and per-team token
 * metering. Mutates nothing, so it isn't audit-logged; the accepted edit lands
 * through the editor's normal save/collab path.
 */

import { HttpsError, onCall } from "firebase-functions/v2/https"
import { z } from "genkit/beta"

import { requireVerifiedAuth } from "./auth.js"
import { authorize, requireAuthorized } from "./authorize.js"
import { loadTeamAgentConfig } from "./botAgentConfig.js"
import { buildTurnConfig } from "./botTurn.js"
import { ai, getModelProvider, resolveModel } from "./genkitClient.js"
import { aiMiddlewares } from "./genkitMiddleware.js"
import { Capabilities } from "./permissions.js"
import { GENKIT_OPTS } from "./runtimeConfig.js"
import { aiProviderSecrets } from "./secrets.js"
import {
  assertWithinBudget,
  flushUsageWrites,
  incrementTeamTokenUsage,
} from "./usageMetering.js"

const EditWithAIInput = z.object({
  teamId: z.string().min(1),
  workspaceId: z.string().min(1),
  instruction: z.string().trim().min(1).max(2000),
  /** Markdown the instruction acts on; empty = write at the caret. */
  selection: z.string().max(40_000).default(""),
  /** Markdown just before the target, so new text continues the doc's voice. */
  context: z.string().max(8000).default(""),
})

export type EditWithAIRequest = z.input<typeof EditWithAIInput>

const SYSTEM =
  "You are a writing assistant inside a rich-text document editor. Follow " +
  "the user's instruction and reply with ONLY the resulting document content " +
  "as GitHub-flavored Markdown: no preamble, no explanation, no code fence " +
  "around the whole reply, no quotes around it. When given a selection, " +
  "return a replacement for exactly that selection, keeping its language, " +
  "formatting and structure unless told otherwise. When there is no " +
  "selection, write new content that fits after the given context."

const TEMPERATURE = 0.7
const MIN_OUTPUT_TOKENS = 4096

export const editWithAI = onCall<EditWithAIRequest, Promise<string>, string>(
  {
    ...GENKIT_OPTS,
    secrets: aiProviderSecrets,
    enforceAppCheck: true,
  },
  async (request, response) => {
    const auth = requireVerifiedAuth(request.auth)
    const parsed = EditWithAIInput.safeParse(request.data)
    if (!parsed.success) {
      throw new HttpsError("invalid-argument", "Invalid AI edit request.")
    }
    const { teamId, workspaceId, instruction, selection, context } = parsed.data

    requireAuthorized(
      await authorize(auth.uid, Capabilities.MANAGE_WORKSPACE_CONTENT, {
        teamId,
        workspaceId,
      }),
      "You do not have permission to edit this document."
    )
    await assertWithinBudget(teamId)

    const { model, maxOutputTokens } = await loadTeamAgentConfig(teamId)

    const prompt = [
      context && `<context>\n${context}\n</context>`,
      selection && `<selection>\n${selection}\n</selection>`,
      `<instruction>\n${instruction}\n</instruction>`,
    ]
      .filter(Boolean)
      .join("\n\n")

    const { stream, response: final } = ai.generateStream({
      model: resolveModel(model),
      system: SYSTEM,
      prompt,
      config: buildTurnConfig({
        provider: getModelProvider(model),
        model,
        sampling: {
          temperature: TEMPERATURE,
          maxOutputTokens: Math.max(maxOutputTokens, MIN_OUTPUT_TOKENS),
        },
        thinkingEnabled: false,
      }),
      use: aiMiddlewares({
        onUsage: (u) =>
          void incrementTeamTokenUsage(
            teamId,
            model,
            u.inputTokens,
            u.outputTokens
          ),
      }),
      abortSignal: response?.signal,
    })

    try {
      for await (const chunk of stream) {
        if (chunk.text) await response?.sendChunk(chunk.text)
      }
      return (await final).text
    } finally {
      await flushUsageWrites()
    }
  }
)
