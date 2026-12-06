# Recon assistant application

`recon-app/` is the Next.js chat application and TypeScript agent harness. It connects to the independent Recon Policy MCP service as an MCP client; policy records remain in the MCP service's MongoDB and the app does not connect to that database.

The interface is based on the installed beUI Chat App source, including its prompt input, message scroller, streaming response, agent activity, tool approval/result, code block, and citation components. Zustand stores the active conversation and panel state. TanStack Query handles API data.

## Data and privacy model

- **Conversations:** SQLite WASM runs in a browser worker and stores data in OPFS when supported. It holds messages, tool activity, attachments metadata, summary, working memory, and the model transcript. Storage persists across reloads in the same browser profile but does not sync across devices.
- **Model credentials:** users enter Gemini, OpenRouter, or LiteLLM credentials at runtime. The provider selection is held in browser memory only and is sent with chat requests; Recon does not save it to SQLite.
- **Policies:** retrieved and uploaded through MCP only. The app has no MongoDB connection string.
- **Uploaded chat files and custom MCP connections:** currently held in app-process memory. They are not durable across serverless restarts and may not be shared by Vercel instances.
- **Sessions:** anonymous browser session cookie; there is no account login or organization RBAC.

## Run locally

```powershell
cd C:\Users\karan\Desktop\ReconWorkspace\recon-app
npm ci
npm run dev
```

Open `http://localhost:3000`. The default MCP URL is `https://yestack.onrender.com/mcp`; configure another Streamable HTTP server in **MCP connections** if needed. No MCP token is sent. Model providers are configured in **Model settings**.

## Policy behavior

Ordinary requests stay on the general assistant path. Likely company-controlled requests trigger dynamic MCP discovery, active-policy search, and full-version retrieval where needed. Recon shows source citations and does not treat an empty result or MCP failure as permission.

`add_policy` directly activates readable policy text or uploaded documents. Omit `policyId` for a new policy; the MCP service generates one. Supplying an existing ID creates a new active version and preserves the older version history. The chat requires explicit approval before the model runs a mutating tool. The policy library's **Upload and activate** button is itself an explicit user action. `publish_policy` remains available for legacy drafts from older service versions.

The MCP endpoint is public and unauthenticated. The in-chat approval protects model-requested writes in Recon, but direct MCP clients can call public write tools without that UI. Activations are audited as an anonymous MCP caller because this assessment app has no verified user identity.

## Environment variables

Create `recon-app/.env.local` only when overriding defaults:

| Variable | Default | Purpose |
|---|---:|---|
| `RECON_MCP_URL` | `https://yestack.onrender.com/mcp` | Default MCP endpoint. |
| `RECON_CONTEXT_BUDGET_TOKENS` | `18000` | Approximate model context budget. |
| `RECON_MAX_TOOL_ITERATIONS` | `6` | Maximum model/tool rounds (capped at 10). |
| `RECON_TURN_TIMEOUT_MS` | `120000` | Turn timeout. |

The app does not need `MONGODB_URI` or a provider API key in the environment. Users enter model credentials in the browser UI.

## Architecture

```text
beUI chat workspace
       |
       v
Next.js chat API -> TypeScript agent loop -> Gemini / OpenRouter / LiteLLM
                         |                       official SDKs
                         +-> context, memory, compaction, approvals
                         +-> dynamic tool registry
                                  |
                                  +-> MCP client -> policy MCP -> MongoDB/GridFS
       ^
       +--- structured streaming events

Browser SQLite WASM / OPFS: persistent local conversations and memory
```

The harness uses official provider SDKs and the MCP TypeScript SDK. Recon owns tool selection orchestration, schema validation, policy evidence retrieval, approval checks, retries/timeouts, cancellation, and context compaction; it does not use an external agent framework. Gemini thought signatures are retained between tool rounds. OpenRouter and LiteLLM use the OpenAI-compatible message shape.

## Deployment

For Vercel, set the project root directory to `recon-app` and use the default Next.js install/build settings. No custom build command, output directory, API key, or MongoDB URI is required. The default MCP URL can be overridden with `RECON_MCP_URL`.

The independent MCP deployment is in the sibling `mcp/` directory. Its Render root is `mcp`, with build command `npm ci && npm run build`, start command `npm start`, and required secret `MONGODB_URI`. See the repository [main README](../README.md) and [MCP README](../mcp/README.md) for full setup and operational detail.

## Checks

```powershell
npm run typecheck
npm run lint
npm test
npm run build
```
