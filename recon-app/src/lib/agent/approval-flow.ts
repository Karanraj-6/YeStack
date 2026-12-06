import { createHash } from "node:crypto";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import type { ToolActivity } from "@/lib/server/conversations";

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, stableValue(item)]));
}

export function mutationKey(toolId: string, args: unknown) {
  return createHash("sha256").update(`${toolId}\n${JSON.stringify(stableValue(args))}`).digest("hex");
}

export function unresolvedToolCalls(messages: ChatCompletionMessageParam[]) {
  const assistantIndex = messages.findLastIndex((message) => message.role === "assistant" && "tool_calls" in message && message.tool_calls?.length);
  if (assistantIndex < 0) return [];
  const assistant = messages[assistantIndex];
  if (!assistant || assistant.role !== "assistant" || !("tool_calls" in assistant) || !assistant.tool_calls?.length) return [];
  const completed = new Set(messages.slice(assistantIndex + 1).flatMap((message) => message.role === "tool" ? [message.tool_call_id] : []));
  return assistant.tool_calls.filter((call) => !completed.has(call.id));
}

export function completedMutationKeys(messages: ChatCompletionMessageParam[], activities: ToolActivity[]) {
  const completedCallIds = new Set(activities.filter((activity) => activity.approvalId && activity.status === "success").map((activity) => activity.id));
  const keys = new Set<string>();
  for (const message of messages) {
    if (message.role !== "assistant" || !("tool_calls" in message) || !message.tool_calls) continue;
    for (const call of message.tool_calls) {
      if (call.type !== "function" || !completedCallIds.has(call.id)) continue;
      try {
        keys.add(mutationKey(call.function.name, call.function.arguments ? JSON.parse(call.function.arguments) : {}));
      } catch {
        // Ignore malformed history; it cannot be replayed as a validated tool call.
      }
    }
  }
  return keys;
}
