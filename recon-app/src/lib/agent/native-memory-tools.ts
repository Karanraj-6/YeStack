import { z } from "zod";
import { rememberForWorkspace } from "@/lib/server/memory";

export type NativeMemoryTool = {
  id: string;
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: false;
  approvalRequired: true;
  source: "native";
};

const RememberInput = z.object({
  fact: z.string().trim().min(5).max(500),
  kind: z.enum(["preference", "context"]).default("preference"),
}).strict();

export function createNativeMemoryTools(): NativeMemoryTool[] {
  return [{
    id: "recon_native_remember_for_future",
    name: "remember_for_future",
    title: "Save information for future chats",
    description: "Save a user preference or fact across conversations only when the user explicitly asks Recon to remember it. Do not save information just because it appeared in chat. This write requires the user's confirmation.",
    inputSchema: {
      type: "object",
      properties: {
        fact: { type: "string", minLength: 5, maxLength: 500, description: "The concise preference or fact the user explicitly asked Recon to retain." },
        kind: { type: "string", enum: ["preference", "context"], description: "Preferences apply broadly; context facts are retrieved only for related requests." },
      },
      required: ["fact"],
      additionalProperties: false,
    },
    readOnly: false,
    approvalRequired: true,
    source: "native",
  }];
}

export async function executeNativeMemoryTool(input: { id: string; args: unknown; sessionId: string; conversationId: string }) {
  if (input.id !== "recon_native_remember_for_future") {
    return { isError: true, structuredContent: { error: "The memory tool is not available." }, content: [{ type: "text" as const, text: "The memory tool is not available." }] };
  }
  const { fact, kind } = RememberInput.parse(input.args);
  const saved = await rememberForWorkspace(input.sessionId, input.conversationId, fact, kind);
  const structuredContent = { status: "saved", ...saved };
  return { isError: false, structuredContent, content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }] };
}
