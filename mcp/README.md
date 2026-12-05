# Recon Policy MCP

An independent TypeScript MCP server for Northwind policy storage and retrieval. It uses the official MCP TypeScript SDK and MongoDB. The Next.js harness in the sibling `recon-app/` folder will connect to it as an MCP client; the app will not read MongoDB directly.

## MongoDB connection

Edit this folder's `.env` and set `MONGODB_URI` to your MongoDB connection string. `MONGODB_DATABASE` defaults to `recon`. The server loads this `.env` by its own folder path, even when the MCP client starts it from another working directory.

## Run the MCP server

```powershell
cd C:\Users\karan\Desktop\ReconWorkspace\mcp
npm install
npm run build
```

The server uses stdio and is meant to be launched by an MCP client. Configure it to run `node` with `C:\Users\karan\Desktop\ReconWorkspace\mcp\dist\server.js` as its argument. On first connection, it creates MongoDB indexes and seeds two fictional Northwind policies: the release procedure and engineering practices. A valid MongoDB URI is required before connecting.

## Tools

| Tool | Purpose |
|---|---|
| `add_policy` | Save plain text or a PDF, DOCX, TXT, or Markdown file as an inactive draft. Supplying an existing `policyId` creates a new version without overwriting history. |
| `publish_policy` | Publish a reviewed draft so searches can use it. A previous version is retained in history. |
| `set_policy_status` | Deactivate, reactivate, or archive a policy while preserving its versions and audit history. |
| `search_policies` | Search active policy versions and return relevant excerpts and version IDs. |
| `get_policy` | Retrieve the complete text for a policy or an exact version, including drafts for review. |
| `list_policies` | List policies, lifecycle status, and version history. |

Drafts do not affect policy search until published. Extracted policy text and version metadata are stored in MongoDB; original uploaded files are stored in MongoDB GridFS. Uploads are limited to 10 MB. A scanned PDF with no selectable text is retained as a draft with an extraction error; OCR is not included. Policy text is treated as data and no model output is executed.

## Add a document through MCP

For plain text, call `add_policy` with `content`. For PDF, DOCX, TXT, or Markdown files, send the file bytes as base64 along with the file name and MIME type:

```json
{
  "title": "Deployment Procedure",
  "category": "Release process",
  "description": "Steps for deploying production changes.",
  "fileName": "deployment-procedure.pdf",
  "mimeType": "application/pdf",
  "fileBase64": "JVBERi0x..."
}
```

The response includes the extraction status and MongoDB file ID. `get_policy` returns the extracted text and original-file metadata.

## Connect an MCP client

Claude Code (PowerShell):

```powershell
claude mcp add --transport stdio recon-policy -- node "C:\Users\karan\Desktop\ReconWorkspace\mcp\dist\server.js"
```

Claude Desktop configuration (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "recon-policy": {
      "command": "node",
      "args": ["C:\\Users\\karan\\Desktop\\ReconWorkspace\\mcp\\dist\\server.js"]
    }
  }
}
```
