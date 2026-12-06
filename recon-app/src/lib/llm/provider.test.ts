import assert from "node:assert/strict";
import test from "node:test";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { extractGeminiToolCalls, geminiContents, getProvider, openAiCompatibleMessages, providerErrorMessage } from "./provider";

test("Gemini selection builds the native Google SDK provider", () => {
  const provider = getProvider({ provider: "gemini", apiKey: "runtime-test-key", model: "gemini-2.5-flash" });
  assert.equal(provider.provider, "Gemini");
  assert.equal(provider.model, "gemini-2.5-flash");
});

test("Gemini function-call thought signatures survive provider normalization", () => {
  const signature = "opaque-signature-value";
  const calls = extractGeminiToolCalls([
    { functionCall: { id: "call-1", name: "search_policy", args: { query: "release" } }, thoughtSignature: signature },
    { functionCall: { id: "call-2", name: "get_policy", args: { policyId: "p-1" } } },
  ]);
  assert.equal(calls[0]?.thoughtSignature, signature);
  assert.equal(calls[1]?.thoughtSignature, undefined);

  const historyMessage = {
    role: "assistant",
    content: null,
    tool_calls: [{
      id: "call-1",
      type: "function",
      function: { name: "search_policy", arguments: "{\"query\":\"release\"}" },
      extra_content: { google: { thought_signature: signature } },
    }],
  } as unknown as ChatCompletionMessageParam;
  const normalized = geminiContents([historyMessage]);
  assert.equal(normalized.contents[0]?.parts?.[0]?.thoughtSignature, signature);
});

test("Gemini omits legacy unsigned policy-prefetch records from history", () => {
  const converted = geminiContents([
    { role: "user", content: "what are available policies" },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "legacy-prefetch", type: "function", function: { name: "mcp_policy_search_policies", arguments: JSON.stringify({ query: "policies" }) } }],
    },
    { role: "tool", tool_call_id: "legacy-prefetch", name: "mcp_policy_search_policies", content: JSON.stringify({ policies: [] }) },
  ] as unknown as ChatCompletionMessageParam[]);

  assert.equal(converted.contents.length, 1);
  assert.equal(converted.contents[0]?.role, "user");
  assert.equal(converted.contents[0]?.parts?.[0]?.text, "what are available policies");
});

test("provider errors unwrap nested JSON into readable messages", () => {
  const inner = JSON.stringify({ error: { message: "Function call is missing a thought signature." } });
  const error = new Error(JSON.stringify({ error: { message: inner } }));
  assert.equal(providerErrorMessage(error), "Function call is missing a thought signature.");
});

test("OpenRouter selection accepts a user-provided key and model", () => {
  const provider = getProvider({ provider: "openrouter", apiKey: "runtime-test-key", model: "openai/gpt-4o-mini" });
  assert.equal(provider.provider, "OpenRouter");
  assert.equal(provider.model, "openai/gpt-4o-mini");
});

test("OpenRouter and LiteLLM receive standard tool history without Gemini-only metadata", () => {
  const history = [{
    role: "assistant",
    content: null,
    tool_calls: [{
      id: "call-1",
      type: "function",
      function: { name: "mcp_policy_search", arguments: "{\"query\":\"release\"}" },
      extra_content: { google: { thought_signature: "gemini-private-signature" } },
    }],
  }, { role: "tool", tool_call_id: "call-1", name: "mcp_policy_search", content: "{\"policies\":[]}" }] as unknown as ChatCompletionMessageParam[];

  for (const provider of ["openrouter", "litellm"] as const) {
    const converted = openAiCompatibleMessages(history);
    const call = converted[0];
    assert.equal(call?.role, "assistant", `${provider} keeps the assistant tool-call round`);
    assert.equal("extra_content" in (call?.role === "assistant" ? call.tool_calls?.[0] || {} : {}), false, `${provider} does not receive Gemini metadata`);
    assert.equal(converted[1]?.role, "tool", `${provider} keeps the matching tool result`);
  }
});

test("LiteLLM accepts a proxy URL with or without an API key", () => {
  const provider = getProvider({ provider: "litellm", model: "my-deployment", baseUrl: "http://localhost:4000/v1" });
  assert.equal(provider.provider, "LiteLLM");
  assert.equal(provider.model, "my-deployment");
});

test("providers reject missing required credentials and unsafe LiteLLM schemes", () => {
  assert.throws(() => getProvider({ provider: "gemini", apiKey: "", model: "gemini-2.5-flash" }), /API key/);
  assert.throws(() => getProvider({ provider: "litellm", model: "my-deployment", baseUrl: "file:///etc/passwd" }), /HTTP or HTTPS/);
});
