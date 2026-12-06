# Recon Policy MCP

An independent TypeScript MCP server for Northwind policy storage and retrieval. It uses the official MCP TypeScript SDK and MongoDB. The Next.js harness in the sibling `recon-app/` folder connects as an MCP client; it does not read MongoDB directly.

## Transports

- Remote deployment: Streamable HTTP MCP at `POST /mcp`, with no authentication. Every tool, including policy uploads and lifecycle changes, is available to anonymous clients.
- Health check: `GET /health`, which checks MongoDB connectivity.
- Local MCP client: run the same tool server over stdio with `--stdio`.

HTTP mode is the default for `npm start`. The server binds to `0.0.0.0` and reads Render's `PORT` (default `10000`). The HTTP transport is stateless, so requests do not depend on an in-memory session surviving a Render restart.

## Environment

The local `.env` is ignored by Git. It contains:

```dotenv
MONGODB_URI=your-atlas-connection-string
MONGODB_DATABASE=recon
```

Never commit `.env`. On Render, set `MONGODB_URI` as a secret environment variable; keep the MongoDB database in Atlas. The MCP endpoint does not use an authentication token.

## Deploy on Render

`render.yaml` configures a Free Node web service with `npm ci && npm run build`, `npm start`, and `/health`. Connect the `mcp/` folder as the repository root (or set it as the root directory in a monorepo), choose the Blueprint deployment flow, and provide the MongoDB URI. Render supplies `PORT` automatically. The free service can spin down after inactivity and take about a minute to wake.

After deployment, the MCP URL is:

```text
https://<your-render-service>.onrender.com/mcp
```

Configure any MCP client to use Streamable HTTP at that URL without credentials. All policy records and tools are public to anyone who can reach this endpoint, including adding/uploading, publishing, deactivating, reactivating, and archiving policies.

## Local setup

```powershell
cd C:\Users\karan\Desktop\ReconWorkspace\mcp
npm install
npm run build
```

For a local stdio MCP client, configure it to run `node` with `C:\Users\karan\Desktop\ReconWorkspace\mcp\dist\server.js` and `--stdio` as arguments. For a local HTTP server, run `npm start`; clients connect to `http://localhost:10000/mcp` without credentials.

## Tools

| Tool | Purpose |
|---|---|
| `add_policy` | Add readable plain text or a PDF, DOCX, TXT, or Markdown file directly as an active policy. Supplying an existing `policyId` activates a new version while preserving prior history. |
| `publish_policy` | Publish a readable draft created by an older version of the service. Previous versions remain in history. |
| `set_policy_status` | Deactivate, reactivate, or archive a policy while preserving its versions and audit history. |
| `search_policies` | Search active policy versions and return relevant excerpts and version IDs. |
| `get_policy` | Retrieve complete policy text and source metadata for current, historical, draft, or superseded versions. |
| `list_policies` | List policies, lifecycle status, and version history. |

For an uploaded document, `add_policy` accepts `fileName`, `mimeType`, and base64 `fileBase64`. The original file is retained in MongoDB GridFS; extracted text and version metadata are stored in the MongoDB `policies` collection. Uploads are limited to 10 MB. Documents with no readable extracted text are rejected instead of being activated; OCR is not included. Text may instead be sent directly in `content`.
