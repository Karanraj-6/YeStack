import assert from "node:assert/strict";
import test from "node:test";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { completedMutationKeys, mutationKey, unresolvedToolCalls } from "./approval-flow";

test("approval resume selects only unanswered calls from the latest model turn", () => {
  const transcript = [
    { role: "user", content: "Add this policy." },
    { role: "assistant", content: null, tool_calls: [
      { id: "read-1", type: "function", function: { name: "search", arguments: "{}" } },
      { id: "write-1", type: "function", function: { name: "add_policy", arguments: "{}" } },
    ] },
    { role: "tool", tool_call_id: "read-1", content: "{}" },
    { role: "assistant", content: "Previous turn completed." },
    { role: "assistant", content: null, tool_calls: [
      { id: "write-2", type: "function", function: { name: "add_policy", arguments: JSON.stringify({ title: "Sunday" }) } },
    ] },
  ] as unknown as ChatCompletionMessageParam[];

  assert.deepEqual(unresolvedToolCalls(transcript).map((call) => call.id), ["write-2"]);
});

test("successful mutations remain deduplicated when an approval resumes in another request", () => {
  const transcript = [{
    role: "assistant",
    content: null,
    tool_calls: [{ id: "write-1", type: "function", function: { name: "mcp_policy_add_policy", arguments: JSON.stringify({ title: "Sunday", content: "Policy" }) } }],
  }] as unknown as ChatCompletionMessageParam[];
  const activities = [
    { id: "write-1", name: "mcp_policy_add_policy", title: "Add policy", status: "success", approvalId: "write-1" },
    { id: "write-2", name: "mcp_policy_add_policy", title: "Add another policy", status: "denied", approvalId: "write-2" },
  ] as const;
  const keys = completedMutationKeys(transcript, [...activities]);
  assert.equal(keys.has(mutationKey("mcp_policy_add_policy", { content: "Policy", title: "Sunday" })), true);
  assert.equal(keys.size, 1);
});
