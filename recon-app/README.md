# Recon assistant

`recon-app/` is the Next.js chat app and TypeScript agent harness. It uses the deployed policy MCP service as the only policy database; the app does not connect to MongoDB. It discovers policy tools over Streamable HTTP and fetches policy text through those tools.

The UI is a ChatGPT-style workspace built from the actual beUI Chat App registry source: Prompt Input, Message Scroller, Streaming Response, Agent Activity, Tool Approval, Tool Result, Code Block, and Citations. Zustand holds selected conversation and panel state. TanStack Query handles API data.

## Run locally

1. Copy `.env.example` to `.env.local` if you want to override runtime limits or the MCP URL. No MongoDB URI or MCP bearer token is needed by the app.
2. Start Next.js and choose Gemini, OpenRouter, or LiteLLM from **Model settings**. Enter the provider API key at runtime. It remains in tab memory and is not saved by Recon.
3. Start Next.js:

   ```powershell
   npm ci
   npm run dev
   ```

4. Open `http://localhost:3000`. The Northwind MCP endpoint is preconfigured and connects without a token. Redeploy the MCP service with the unauthenticated access described in the sibling `mcp/README.md`.
5. Ask a company-work question that matches a published MCP policy, then ask a normal coding question. Recon should retrieve full policy text for the first and skip policy search for the second.

To demonstrate a specific rule such as Friday release sign-off, add and publish that policy in the Policy Library. The text is stored by the MCP server, not hardcoded in the app or harness.

## Environment

- Model provider API key and model are selected in the app at runtime. Gemini uses Google's GenAI SDK; OpenRouter and LiteLLM use the OpenAI SDK with the provider's compatible API.
- `RECON_MCP_URL`: defaults to `https://yestack.onrender.com/mcp`.
- `RECON_CONTEXT_BUDGET_TOKENS`: approximate context budget; defaults to `18000`.
- `RECON_MAX_TOOL_ITERATIONS`: maximum model/tool rounds; defaults to `6`.
- `RECON_TURN_TIMEOUT_MS`: overall assistant-turn timeout; defaults to `120000`.

No model key? Recon returns a configuration error rather than a fake answer. Policy documents and versions are persisted by MCP in its MongoDB. Chat conversations, uploaded files, memories, and connection edits live in the Next.js process for this assessment build and reset when it restarts; they do not require a second database.

## Architecture

```text
beUI chat workspace
        |
        v
Next.js streaming route -> TypeScript agent runtime -> Gemini / OpenRouter / LiteLLM
                                  |
                                  +-> MCP client: discover, validate, search, retrieve, execute
                                                    |
                                                    +-> deployed MCP server -> policy MongoDB
```

- **Agent harness:** uses Google's GenAI SDK for Gemini and the OpenAI SDK for OpenRouter/LiteLLM. Recon owns the orchestration loop, context, permissions, timeouts, and cancellation; it does not use an agent framework.
- **MCP:** uses the official TypeScript SDK and remote Streamable HTTP. The default service is the deployed Northwind MCP endpoint; additional anonymous connections can be configured in the UI. Every MCP tool is public, including policy writes and uploads. Mutating tools requested by the model still wait for user approval in Recon.
- **Policy behavior:** ordinary questions do not retrieve policies. Company-controlled topics trigger dynamic tool discovery, policy search, and complete-version retrieval. The model receives the source text and the UI shows its citation. Failed retrieval or an empty search is never treated as permission.
- **Files and memory:** supported file text is extracted, chunked, and retrieved only when relevant; conversation compaction preserves the transcript while keeping the prompt smaller. These app-side artifacts are temporary in this assessment build.

## Limits

This is an assessment prototype. The browser session is anonymous, and in-process app state is lost on restart or when multiple server instances do not share memory. Policy content remains persistent in MCP. The assistant interprets retrieved policy prose; it is not a formal rules engine and cannot cryptographically verify an approver. Recon advises; it does not deploy code.

## Checks

```powershell
npm run typecheck
npm run lint
npm test
npm run build
```
