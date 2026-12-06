import assert from "node:assert/strict";
import test from "node:test";
import { getProvider } from "./provider";

test("Gemini selection builds the native Google SDK provider", () => {
  const provider = getProvider({ provider: "gemini", apiKey: "runtime-test-key", model: "gemini-2.5-flash" });
  assert.equal(provider.provider, "Gemini");
  assert.equal(provider.model, "gemini-2.5-flash");
});

test("OpenRouter selection accepts a user-provided key and model", () => {
  const provider = getProvider({ provider: "openrouter", apiKey: "runtime-test-key", model: "openai/gpt-4o-mini" });
  assert.equal(provider.provider, "OpenRouter");
  assert.equal(provider.model, "openai/gpt-4o-mini");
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
