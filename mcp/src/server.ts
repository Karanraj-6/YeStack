import { timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { preparePolicyInput } from "./documents/extract.js";
import {
  addPolicy,
  changePolicyStatus,
  closeStore,
  getPolicy,
  initializeStore,
  listPolicies,
  pingDatabase,
  publishPolicy,
  searchPolicies,
} from "./store.js";
import {
  AddPolicyInputSchema,
  ChangePolicyStatusInputSchema,
  GetPolicyInputSchema,
  ListPoliciesInputSchema,
  PublishPolicyInputSchema,
  SearchPoliciesInputSchema,
  type AddPolicyInput,
  type ChangePolicyStatusInput,
  type GetPolicyInput,
  type ListPoliciesInput,
  type PublishPolicyInput,
  type SearchPoliciesInput,
} from "./schemas.js";

const MAX_HTTP_BODY_BYTES = 15 * 1024 * 1024;

class HttpInputError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

function toolResult(value: unknown) {
  const structuredContent = value as Record<string, unknown>;
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
    structuredContent,
  };
}

function toolError(error: unknown) {
  const message = error instanceof Error ? error.message : "The policy operation failed.";
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

function createMcpServer() {
  const server = new McpServer({ name: "recon-policy-mcp", version: "0.1.0" });

  server.registerTool(
    "add_policy",
    {
      title: "Add policy draft",
      description:
        "Save plain policy text or a PDF, DOCX, TXT, or Markdown file as an inactive draft. For a file, pass fileName and base64 fileBase64. The original file is kept in MongoDB GridFS and extracted text is stored with the policy version. Supplying policyId creates a new version.",
      inputSchema: AddPolicyInputSchema.shape,
    },
    async (input: AddPolicyInput) => {
      try {
        const validated = AddPolicyInputSchema.parse(input);
        const prepared = await preparePolicyInput(validated);
        return toolResult(await addPolicy(prepared));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "publish_policy",
    {
      title: "Publish reviewed policy",
      description:
        "Publish a reviewed, readable draft version so future searches can use it. A previous version is retained in history.",
      inputSchema: PublishPolicyInputSchema.shape,
    },
    async (input: PublishPolicyInput) => {
      try {
        return toolResult(await publishPolicy(input.versionId, input.reviewer, input.notes));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "set_policy_status",
    {
      title: "Change policy status",
      description:
        "Deactivate a policy so searches stop returning it, reactivate its last published version, or archive it permanently. The action is recorded in the policy audit history.",
      inputSchema: ChangePolicyStatusInputSchema.shape,
    },
    async ({ policyId, status, reviewer, notes }: ChangePolicyStatusInput) => {
      try {
        return toolResult(await changePolicyStatus(policyId, status, reviewer, notes));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "search_policies",
    {
      title: "Search active policies",
      description:
        "Find relevant currently active company policies. Returns short excerpts and exact policy/version IDs. Draft and superseded versions are excluded.",
      inputSchema: SearchPoliciesInputSchema.shape,
    },
    async ({ query, category, limit }: SearchPoliciesInput) => {
      try {
        return toolResult({ query, policies: await searchPolicies(query, category, limit) });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "get_policy",
    {
      title: "Get complete policy",
      description:
        "Retrieve the complete extracted text and source document metadata for a policy version. Use policyId for its current version or versionId for an exact historical or draft version.",
      inputSchema: GetPolicyInputSchema.shape,
    },
    async ({ policyId, versionId }: GetPolicyInput) => {
      try {
        if (!policyId && !versionId) throw new Error("Provide policyId or versionId.");
        return toolResult(await getPolicy({ policyId, versionId }));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "list_policies",
    {
      title: "List policies",
      description:
        "List policies, lifecycle status, and retained version history. Use status to filter drafts, active, inactive, or archived policies.",
      inputSchema: ListPoliciesInputSchema.shape,
    },
    async ({ status, limit }: ListPoliciesInput) => {
      try {
        return toolResult({ policies: await listPolicies(status, limit) });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  return server;
}

function sendJson(response: ServerResponse, statusCode: number, value: unknown) {
  response.statusCode = statusCode;
  response.setHeader("content-type", "application/json; charset=utf-8");
  response.end(JSON.stringify(value));
}

function isAuthorized(request: IncomingMessage, expectedToken: string) {
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith("Bearer ")) return false;
  const actual = Buffer.from(authorization.slice("Bearer ".length));
  const expected = Buffer.from(expectedToken);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const contentType = request.headers["content-type"] || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return Promise.reject(new HttpInputError(415, "MCP POST requests must use application/json."));
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.byteLength;
      if (size > MAX_HTTP_BODY_BYTES) {
        reject(new HttpInputError(413, "MCP request body exceeds the 15 MB limit."));
        request.resume();
        return;
      }
      chunks.push(buffer);
    });
    request.once("error", reject);
    request.once("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        if (!text) throw new HttpInputError(400, "MCP POST request body is empty.");
        resolve(JSON.parse(text));
      } catch (error) {
        reject(error instanceof HttpInputError ? error : new HttpInputError(400, "MCP request body must be valid JSON."));
      }
    });
  });
}

async function handleHttpRequest(request: IncomingMessage, response: ServerResponse, authToken: string) {
  const pathname = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`).pathname;
  if (pathname === "/health" && request.method === "GET") {
    try {
      await pingDatabase();
      sendJson(response, 200, { status: "ok" });
    } catch {
      sendJson(response, 503, { status: "unavailable" });
    }
    return;
  }

  if (pathname !== "/mcp") {
    sendJson(response, 404, { error: "Not found" });
    return;
  }
  if (!isAuthorized(request, authToken)) {
    response.setHeader("www-authenticate", "Bearer");
    sendJson(response, 401, { error: "A valid bearer token is required." });
    return;
  }
  if (request.method !== "POST") {
    response.setHeader("allow", "POST");
    sendJson(response, 405, { error: "This stateless MCP endpoint accepts POST requests." });
    return;
  }

  let mcpServer: McpServer | undefined;
  try {
    const body = await readJsonBody(request);
    mcpServer = createMcpServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await mcpServer.connect(transport);
    await transport.handleRequest(request, response, body);
  } catch (error) {
    if (!response.headersSent) {
      const statusCode = error instanceof HttpInputError ? error.statusCode : 500;
      sendJson(response, statusCode, { error: error instanceof Error ? error.message : "MCP request failed." });
    }
    if (!(error instanceof HttpInputError)) console.error("MCP HTTP request failed:", error);
  } finally {
    await mcpServer?.close().catch((error) => console.error("Failed to close MCP request:", error));
  }
}

async function startStdio() {
  await initializeStore();
  const server = createMcpServer();
  await server.connect(new StdioServerTransport());
  console.error("Recon policy MCP server running over stdio.");
}

async function startHttp() {
  const authToken = process.env.MCP_AUTH_TOKEN?.trim();
  if (!authToken || authToken.length < 32) {
    throw new Error("Set MCP_AUTH_TOKEN to a secret of at least 32 characters before starting HTTP mode.");
  }
  await initializeStore();
  const port = Number(process.env.PORT || 10000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be a valid TCP port.");

  const httpServer = createHttpServer((request, response) => {
    void handleHttpRequest(request, response, authToken);
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, "0.0.0.0", resolve);
  });
  console.error(`Recon Streamable HTTP MCP server listening on 0.0.0.0:${port}; endpoint /mcp.`);

  process.once("SIGTERM", () => {
    httpServer.close(() => void closeStore());
  });
  process.once("SIGINT", () => {
    httpServer.close(() => void closeStore());
  });
}

const stdioMode = process.argv.includes("--stdio") || process.env.MCP_TRANSPORT === "stdio";
(stdioMode ? startStdio() : startHttp()).catch((error) => {
  console.error("Failed to start Recon policy MCP server:", error);
  process.exitCode = 1;
});
