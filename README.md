# Recon — Northwind policy-aware assistant

Recon is a chat assistant for Northwind. It can answer general questions, while checking company policy through the Northwind Policy MCP server when a request appears to involve a company-controlled decision. The Next.js app owns the agent harness and conversation experience; the independent MCP service is the source of truth for policy records.

This is a focused prototype of the **Guardrails** layer from the Recon assessment. It demonstrates that controlling an AI assistant means controlling the tools and evidence around the model, not only writing a better system prompt.

## What Recon does

- Answers ordinary requests, such as coding questions, without needlessly searching company policies.
- Looks up relevant active policies for likely company-work requests, retrieves complete policy versions from MCP, and gives that evidence to the model.
- Shows policy source citations and the agent's actual tool activity in the chat.
- Treats failed policy retrieval and an empty search as unknown, not as permission.
- Discovers MCP tools dynamically and executes them on the server.
- Requires an explicit **Allow once** or **Deny** action in the chat before a model-requested write runs.
- Uploads readable policy text or supported documents directly as active policy versions. A new policy gets a server-generated ID; updating a policy creates a new active version and preserves earlier versions.
- Stores chat history, summaries, working memory, and the compacted model transcript in local SQLite in the browser.

The current demo policy set lives in MCP. For example, the active Sunday production deployment restriction is stored as policy data, not embedded in the app's code. Policy content can be changed through MCP without changing the harness.

## Architecture

```text
Browser
  beUI chat workspace
  Zustand UI state + TanStack Query API state
  SQLite WASM / OPFS: conversations, transcript, summaries, working memory
          |
          | HTTPS chat request + selected provider credentials
          v
Next.js application (recon-app)
  streaming API route
  TypeScript agent runtime and context/memory modules
  dynamic tool registry, permissions, validation, approvals, cancellation
       |                                      |
       | native file/memory tools             | official model SDKs
       v                                      v
  server-side upload processing        Gemini / OpenRouter / LiteLLM
                                              |
                                              | MCP client: Streamable HTTP
                                              v
                                  Recon Policy MCP (mcp)
                                  MongoDB policies + GridFS documents
```

The app does not connect to the policy MongoDB. Policy reads and writes go through MCP tools. Chat storage is deliberately separate: it runs in the user's browser, so a conversation does not depend on a backend conversation database.

## How a policy-aware turn works

1. The user submits a message from the chat composer.
2. The server loads the supplied conversation summary, working memory, and recent transcript. Older model context can be compacted while the original chat remains in local SQLite.
3. A lightweight request classifier decides whether the request may involve company policy. Ordinary questions stay on the general assistant path.
4. For a likely policy request, Recon connects to enabled MCP servers, discovers their current tools, searches active policy records, and retrieves full matching versions where needed.
5. The model receives the user's request, relevant memory, the retrieved evidence, and the currently available tool schemas. The model can answer or ask for another tool round.
6. Read-only calls can run concurrently. Writes pause the turn and display the exact tool arguments in the UI. The app resumes the agent after the user chooses Allow or Deny.
7. The response streams back with text, activity, tool results, and citations. Conversation state is saved to the browser's local SQLite database.

The classifier is a small heuristic, not a formal policy engine. It keeps policy retrieval out of unrelated conversations, but an indirect or unusual policy request could be missed. The system prompt also instructs the model how to use evidence; the prototype does not translate every policy into a deterministic ruleset.

## Approach, decisions, and tradeoffs

### Keep policy authority in MCP

Northwind policies belong to the MCP service and its MongoDB store. The app never carries a second hardcoded policy catalog. It discovers tool schemas at connection time, calls `search_policies` for relevant active policies, then fetches complete content with `get_policy`. The full version ID is retained for citations and follow-up.

This makes policy content changeable independently of the chat app. The tradeoff is that an unavailable MCP service means Recon cannot make a grounded policy assessment; the assistant must say that the policy check is unavailable rather than guess.

### Build the harness in the application

Recon uses the official Google GenAI SDK for Gemini and the official OpenAI SDK for OpenRouter and LiteLLM-compatible endpoints. The application owns the orchestration loop, context construction, tool validation, permission checks, retries, timeouts, cancellation, and memory compaction. No external agent framework is used.

A provider adapter normalizes streaming text, tool calls, and token usage while retaining provider-specific requirements. Gemini tool-call thought signatures, for example, must be preserved on later tool rounds; OpenRouter and LiteLLM use the standard OpenAI-compatible tool history format.

### Use local SQLite for conversation history

SQLite WASM runs in a browser worker and stores its database in OPFS where supported. This avoids another server database for conversation history and keeps each user's chats on their own browser origin. The tradeoff is that conversations do not sync between devices and can be lost if site storage is cleared or evicted.

The stored chat is more than a message list: it includes tool activity, attachments, a conversation summary, working memory, and the transcript used to continue the agent loop. When the context grows, older turns can be summarized while recent turns remain in their original form. Original visible messages are not deleted by compaction.

### Pause writes instead of trusting model intent

A user asking the model to perform an action is not treated as approval. Mutating MCP tools pause in the UI before execution. The approval is resumed as a new chat request rather than waiting on process-local state; this is necessary because Vercel may route requests to different serverless instances. Successful mutations are tracked across resumed turns to prevent accidental duplicate execution.

The policy MCP endpoint is currently public and unauthenticated, as requested for this prototype. The chat UI's approval card protects writes made through Recon, but another client calling the public MCP endpoint directly can bypass that UI. MCP audit records therefore identify direct uploads as an anonymous MCP caller; there is no organization identity or RBAC in this assessment build.

### Activate policy uploads directly

`add_policy` now adds readable text or an extracted document directly to the active policy set. If `policyId` is omitted, the MCP server creates an ID. If an existing `policyId` is supplied, it creates and activates a new version, marking the previous active version as superseded. Unreadable documents are rejected rather than being activated with empty content. The older `publish_policy` tool remains for drafts created by earlier service versions.

In Recon chat, the user must still approve the write through the interface. In the Policy Library, the explicit **Upload and activate** action is the user's confirmation.

### What was deliberately left out

- **LangChain, LangGraph, and similar frameworks:** the core loop is short enough to own directly, and keeping it local makes provider-specific tool history, approvals, and cancellation easier to inspect.
- **A vector database:** the current policy and attachment sets are small. MCP uses MongoDB text search for policy discovery, and uploaded chat files use simple chunk ranking. Embeddings would add a service and operational burden without a clear need here.
- **A server-side chat database:** conversation sync across devices was not needed for this assessment; browser SQLite is sufficient for local history.
- **A full policy DSL or deterministic evaluator:** the prototype retrieves authoritative text and asks the model to explain it. A formal rules engine would need structured policy definitions and domain-specific evaluations.

## Learnings from implementation

- **Serverless memory is not shared state.** An approval waiter stored in one request process cannot reliably be resolved by a later Vercel request. Pausing and resuming with the saved tool call and conversation state made the flow work across instances.
- **Provider tool histories are not interchangeable.** Gemini requires its tool-call thought signature to accompany later turns. Stripping that field caused Gemini to reject an otherwise valid policy lookup.
- **MCP schemas are runtime contracts.** Sending a long pasted policy as a search query exceeded the MCP tool's 500-character limit. Policy authoring now skips an unnecessary active-policy pre-search, and long lookup queries are bounded.
- **An excerpt is not the whole policy.** Search results help identify candidate policies; the harness retrieves complete matching versions before grounding an answer.
- **No result is not a yes.** Empty search results or an MCP outage cannot be presented as policy approval.
- **Lifecycle behavior should match the user's task.** Creating an inactive draft required a second trip to the Policy Library. Direct activation removes that step while keeping version history and the chat approval boundary.
- **Persistence choices have visible limits.** Browser SQLite is simple and durable for one browser profile, but uploads and user-configured MCP connections still use app-process memory and need durable shared storage before multi-instance production use.

## Repository layout

- [`mcp/`](mcp/README.md) — standalone Streamable HTTP/stdio MCP server, policy tools, MongoDB persistence, document extraction, and direct activation behavior.
- [`recon-app/`](recon-app/README.md) — Next.js chat application, beUI components, provider adapters, TypeScript agent harness, browser SQLite store, and upload UI.

## Run locally

Use Node.js 24 for the MCP service, npm, a reachable MongoDB instance, and a modern browser with Web Workers and OPFS support for local conversation storage.

### 1. Start the policy MCP service

The MCP service requires MongoDB. Create `mcp/.env` with:

```dotenv
MONGODB_URI=<MongoDB connection string>
MONGODB_DATABASE=recon
```

Then run:

```powershell
cd C:\Users\karan\Desktop\ReconWorkspace\mcp
npm ci
npm run build
npm start
```

The local HTTP endpoint is `http://localhost:10000/mcp`. For an MCP client over stdio, use `node dist/server.js --stdio`. See [`mcp/README.md`](mcp/README.md) for the Render setup.

### 2. Start the Next.js application

```powershell
cd C:\Users\karan\Desktop\ReconWorkspace\recon-app
npm ci
npm run dev
```

Open `http://localhost:3000`. The app preconfigures the deployed MCP endpoint at `https://yestack.onrender.com/mcp`; change the connection in the MCP Connections panel if you want to use your local server. No MongoDB URI or MCP token is needed by the app.

Open **Model settings** and choose Gemini, OpenRouter, or LiteLLM. Enter the provider credentials and model at runtime. LiteLLM also needs its API base URL and may use an optional key. The provider selection is memory-only in the browser and is not written to local storage or SQLite. The key is sent with each chat request so the server can call the provider; it is not returned to the browser by the server.

For a local app override, create `recon-app/.env.local` from `recon-app/.env.example`. The default deployed MCP URL works without adding any environment file.

## File uploads

The chat composer accepts PDF, DOCX, TXT, Markdown, CSV, JSON, PNG, JPEG, and WebP files up to 10 MB each. The app validates type and size, extracts text server-side, keeps source references where available, and chunks large text so the model only receives relevant excerpts. Images can be included with providers that support image input. Unsupported or unreadable files return an error instead of being treated as successfully processed.

Policy uploads use the MCP service's document pipeline and support PDF, DOCX, TXT, and Markdown. The MCP service stores originals in GridFS and extracted content in MongoDB. Scanned PDFs without selectable text are rejected because OCR is not configured.

## Configuration

### Next.js app

The app reads these optional variables from `recon-app/.env.local` or the deployment environment:

| Variable | Default | Purpose |
|---|---:|---|
| `RECON_MCP_URL` | `https://yestack.onrender.com/mcp` | Default remote MCP endpoint. |
| `RECON_CONTEXT_BUDGET_TOKENS` | `18000` | Approximate context budget before compaction. |
| `RECON_MAX_TOOL_ITERATIONS` | `6` | Maximum model/tool rounds for a turn, capped at 10. |
| `RECON_TURN_TIMEOUT_MS` | `120000` | Overall turn timeout, bounded by the route/runtime limits. |

Model API keys are entered in the UI, not configured as deployment environment variables. The app needs no `MONGODB_URI` and sends no MCP authentication header.

### Policy MCP service

| Variable | Required | Purpose |
|---|---|---|
| `MONGODB_URI` | Yes | MongoDB connection string used only by the MCP service. |
| `MONGODB_DATABASE` | No | Database name; defaults to `recon`. |
| `PORT` | No | HTTP listener port; Render supplies it, local default is `10000`. |

Do not add MongoDB credentials to the Next.js/Vercel project. Keep `MONGODB_URI` only in the MCP service's secret environment.

## Deployment

### Vercel — chat app

- Import the repository and set **Root Directory** to `recon-app`.
- Select Next.js. Use the default install and build settings; no custom build command or output directory is needed.
- No provider key or MongoDB URI is required at deployment time. Users enter model credentials in Model settings. `RECON_MCP_URL` is optional when using the preconfigured endpoint.

### Render — policy MCP

- Set the service root directory to `mcp`.
- Use `npm ci && npm run build` as the build command and `npm start` as the start command.
- Set `MONGODB_URI` as a secret and optionally `MONGODB_DATABASE` (default `recon`). Render supplies `PORT`.
- The public endpoint is `https://yestack.onrender.com/mcp`; health check is `/health`.

The app's default MCP connection is anonymous. Every tool on that endpoint—including direct activation, status changes, and uploads—is reachable by anyone who can reach the URL. The app's in-chat approval is an app-level user interaction, not authentication enforced by the MCP server.

## Tests and verification

Run the Next.js app checks:

```powershell
cd C:\Users\karan\Desktop\ReconWorkspace\recon-app
npm run typecheck
npm run lint
npm test
npm run build
```

Run the MCP checks:

```powershell
cd C:\Users\karan\Desktop\ReconWorkspace\mcp
npm test
npm run build
```

The app tests cover provider normalization, policy-intent decisions, context/compaction behavior, tool approval resumption, MCP connection metadata, and native file tools. The MCP tests cover tool discovery and direct activation/version replacement state transitions. Use configured API credentials for live model checks; MCP read-only discovery/search can be checked against the deployed endpoint without a model key.

## Current limits and next steps

This is an assessment prototype, not an organization-wide secured product:

- Browser sessions are anonymous; there is no sign-in, membership, or RBAC.
- Conversations are local to one browser profile and do not sync across devices.
- Uploaded files and user-added MCP connection configurations are held in app-process memory. They may disappear on a serverless restart or differ between instances; durable shared storage is needed before relying on them in production.
- The MCP endpoint accepts anonymous writes. Add authentication, authorization, and a verified reviewer identity before exposing real company policies broadly.
- Policy interpretation is model-based. A formal policy evaluator, stronger audit trail, and policy-specific integration tests would strengthen the guardrail.
- OCR and vector search are not included. Documents with no extractable text are rejected, and retrieval uses lightweight chunk ranking.

The next useful step is adding authenticated user identity and durable shared storage for app-side files and MCP connection settings, then testing policy decisions against a broader set of realistic requests and provider configurations.
