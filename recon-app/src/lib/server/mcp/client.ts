import Ajv, { type JSONSchemaType } from "ajv";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { McpConnectionConfig } from "./connections";
import { connectionToolId } from "./connections";
import { validateRemoteMcpUrl } from "./safe-url";

const ajv = new Ajv({ allErrors: true, strict: false, allowUnionTypes: true });
const MAX_TOOL_OUTPUT_CHARS = 80_000;

export type LiveMcpTool = {
  id: string;
  connectionId: string;
  connectionName: string;
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  approvalRequired: boolean;
  client: Client;
  transport: StreamableHTTPClientTransport;
};

export function toolNeedsApproval(tool: Tool) {
  if (tool.annotations?.readOnlyHint === true && tool.annotations?.destructiveHint !== true) return false;
  if (tool.annotations?.readOnlyHint === false || tool.annotations?.destructiveHint === true) return true;
  const nameAndTitle = `${tool.name.replace(/[_-]/g, " ")} ${tool.title || ""}`;
  if (/\b(add|create|update|delete|remove|publish|archive|write|send|run|execute|deploy|change|set|approve|transfer|purchase|modify|edit)\b/i.test(nameAndTitle)) return true;
  return !/\b(search|find|list|read|get|retrieve|fetch|lookup|query)\b/i.test(nameAndTitle);
}

export async function connectAndDiscover(
  connection: McpConnectionConfig,
  signal?: AbortSignal,
) {
  const url = await validateRemoteMcpUrl(connection.url);
  const transport = new StreamableHTTPClientTransport(url, {
    ...(signal ? { requestInit: { signal } } : {}),
    reconnectionOptions: { maxRetries: 1, initialReconnectionDelay: 250, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1.5 },
  });
  const client = new Client({ name: "recon-nextjs-agent", version: "0.1.0" }, { capabilities: {} });
  try {
    await client.connect(transport);
    const result = await client.listTools(undefined, { signal, timeout: 12_000 });
    const tools: LiveMcpTool[] = result.tools.map((tool) => {
      const approvalRequired = toolNeedsApproval(tool);
      return {
        id: connectionToolId(connection.id, tool.name),
        connectionId: connection.id,
        connectionName: connection.name,
        name: tool.name,
        title: tool.title || tool.name,
        description: tool.description || `Tool ${tool.name} from ${connection.name}`,
        inputSchema: tool.inputSchema as Record<string, unknown>,
        readOnly: !approvalRequired,
        approvalRequired,
        client,
        transport,
      };
    });
    return { client, transport, tools };
  } catch (error) {
    await client.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
    throw error;
  }
}

export async function executeMcpTool(
  tool: LiveMcpTool,
  args: unknown,
  signal?: AbortSignal,
): Promise<CallToolResult> {
  const schema = tool.inputSchema as JSONSchemaType<unknown>;
  const validate = ajv.compile(schema);
  if (!validate(args)) {
    const details = (validate.errors || []).map((entry) => `${entry.instancePath || "/"} ${entry.message || "invalid"}`).join("; ");
    throw new Error(`Tool arguments do not match its schema: ${details}`);
  }
  const result = await tool.client.callTool(
    { name: tool.name, arguments: args as Record<string, unknown> },
    undefined,
    { signal, timeout: 20_000 },
  );
  return result as CallToolResult;
}

export function resultText(result: CallToolResult) {
  const value = result.structuredContent ?? result.content;
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return text.length <= MAX_TOOL_OUTPUT_CHARS
    ? text
    : `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n\n[Tool output shortened to fit the model context.]`;
}

export function policyCitations(toolName: string, result: CallToolResult) {
  if (!/policy/i.test(toolName)) return [];
  const value = result.structuredContent as Record<string, unknown> | undefined;
  if (!value) return [];
  const candidates = Array.isArray(value.policies)
    ? value.policies
    : value.policyId && value.versionId
      ? [value]
      : [];
  return candidates.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const policy = item as Record<string, unknown>;
    if (typeof policy.policyId !== "string" || typeof policy.versionId !== "string") return [];
    return [{
      policyId: policy.policyId,
      versionId: policy.versionId,
      ...(typeof policy.version === "number" ? { version: policy.version } : {}),
      title: typeof policy.title === "string" ? policy.title : "Company policy",
      ...(typeof policy.excerpt === "string" ? { excerpt: policy.excerpt } : {}),
    }];
  });
}
