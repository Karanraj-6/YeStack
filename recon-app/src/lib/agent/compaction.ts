import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import type { ConversationRecord } from "@/lib/server/conversations";
import type { ModelClient } from "@/lib/llm/provider";
import { compactionWindow, transcriptForSummary } from "./context";

export async function compactConversation(input: {
  modelClient: ModelClient;
  conversation: ConversationRecord;
  signal?: AbortSignal;
}) {
  const window = compactionWindow(input.conversation.transcript, input.conversation.compactedThrough);
  if (!window.shouldCompact) return false;
  const older = input.conversation.transcript.slice(input.conversation.compactedThrough, window.compactThrough);
  const text = transcriptForSummary(older);
  const summary = await input.modelClient.complete({
    temperature: 0.1,
    maxTokens: 900,
    signal: input.signal,
    messages: [
      { role: "system", content: "Compact the older conversation for future continuity. Preserve the user's objective, verified facts, decisions, unresolved questions, identifiers, constraints, and any exact company-policy titles/version identifiers. Do not infer or add facts. Return a concise, plain-text memory summary." },
      { role: "user", content: `Existing summary:\n${input.conversation.summary || "(none)"}\n\nOlder transcript to compact:\n${text}` },
    ],
  });
  if (!summary) throw new Error("The model returned an empty conversation summary.");
  const latestUser = [...input.conversation.messages].reverse().find((message) => message.role === "user");
  input.conversation.summary = summary;
  input.conversation.compactedThrough = window.compactThrough;
  input.conversation.workingMemory = {
    ...input.conversation.workingMemory,
    objective: latestUser?.content || input.conversation.workingMemory.objective,
    policyReferences: input.conversation.messages.flatMap((message) => message.citations || []).slice(-12),
  };
  return true;
}

export function asProviderMessages(messages: ChatCompletionMessageParam[]): ChatCompletionMessageParam[] {
  return messages;
}
