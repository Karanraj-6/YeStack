import { randomUUID } from "node:crypto";
import { DEFAULT_MCP_NAME, DEFAULT_MCP_URL } from "@/lib/mcp-defaults";

export type DiscoveredTool = { name: string; title?: string; description?: string; readOnly: boolean; inputSchema?: Record<string, unknown> };

export type McpConnectionRecord = {
  _id: string;
  sessionId: string;
  name: string;
  url: string;
  enabled: boolean;
  discoveredTools: DiscoveredTool[];
  lastTestAt: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
};

export type McpConnectionConfig = {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  discoveredTools: DiscoveredTool[];
};

const DEFAULT_CONNECTION_ID = "northwind-policy-mcp";
const globalState = globalThis as typeof globalThis & {
  reconMcpConnections?: Map<string, McpConnectionRecord>;
  reconMcpInitializedSessions?: Set<string>;
};
const connections = globalState.reconMcpConnections ??= new Map<string, McpConnectionRecord>();
const initializedSessions = globalState.reconMcpInitializedSessions ??= new Set<string>();

function key(sessionId: string, id: string) {
  return `${sessionId}:${id}`;
}

function ensureDefaultConnection(sessionId: string) {
  if (initializedSessions.has(sessionId)) return;
  initializedSessions.add(sessionId);
  const now = Date.now();
  connections.set(key(sessionId, DEFAULT_CONNECTION_ID), {
    _id: DEFAULT_CONNECTION_ID,
    sessionId,
    name: DEFAULT_MCP_NAME,
    url: process.env.RECON_MCP_URL?.trim() || DEFAULT_MCP_URL,
    enabled: true,
    discoveredTools: [],
    lastTestAt: null,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  });
}

function publicView(row: McpConnectionRecord) {
  return {
    id: row._id,
    name: row.name,
    url: row.url,
    enabled: row.enabled,
    discoveredTools: row.discoveredTools,
    lastTestAt: row.lastTestAt,
    lastError: row.lastError,
    updatedAt: row.updatedAt,
  };
}

export async function listMcpConnections(sessionId: string) {
  ensureDefaultConnection(sessionId);
  return [...connections.values()]
    .filter((row) => row.sessionId === sessionId)
    .sort((left, right) => left.createdAt - right.createdAt)
    .map(publicView);
}

export async function getMcpConnectionConfigs(sessionId: string): Promise<McpConnectionConfig[]> {
  ensureDefaultConnection(sessionId);
  return [...connections.values()]
    .filter((row) => row.sessionId === sessionId && row.enabled)
    .map(({ _id, name, url, enabled, discoveredTools }) => ({ id: _id, name, url, enabled, discoveredTools }));
}

export async function getMcpConnection(sessionId: string, id: string) {
  ensureDefaultConnection(sessionId);
  const record = connections.get(key(sessionId, id));
  if (!record) return null;
  return {
    record,
    config: {
      id: record._id,
      name: record.name,
      url: record.url,
      enabled: record.enabled,
      discoveredTools: record.discoveredTools,
    } satisfies McpConnectionConfig,
  };
}

export async function saveMcpConnection(input: {
  sessionId: string;
  id?: string;
  name: string;
  url: string;
  enabled: boolean;
}) {
  ensureDefaultConnection(input.sessionId);
  const prior = input.id ? connections.get(key(input.sessionId, input.id)) : undefined;
  if (input.id && !prior) throw new Error("MCP connection was not found.");

  const now = Date.now();
  const record: McpConnectionRecord = {
    _id: prior?._id || randomUUID(),
    sessionId: input.sessionId,
    name: input.name.trim(),
    url: input.url.trim(),
    enabled: input.enabled,
    discoveredTools: prior?.discoveredTools || [],
    lastTestAt: prior?.lastTestAt || null,
    lastError: null,
    createdAt: prior?.createdAt || now,
    updatedAt: now,
  };
  connections.set(key(input.sessionId, record._id), record);
  return publicView(record);
}

export async function setMcpConnectionEnabled(sessionId: string, id: string, enabled: boolean) {
  ensureDefaultConnection(sessionId);
  const record = connections.get(key(sessionId, id));
  if (!record) return false;
  record.enabled = enabled;
  record.updatedAt = Date.now();
  return true;
}

export async function removeMcpConnection(sessionId: string, id: string) {
  ensureDefaultConnection(sessionId);
  return connections.delete(key(sessionId, id));
}

export async function recordMcpConnectionTest(sessionId: string, id: string, tools: DiscoveredTool[], error?: string) {
  ensureDefaultConnection(sessionId);
  const record = connections.get(key(sessionId, id));
  if (!record) return;
  record.discoveredTools = tools;
  record.lastTestAt = Date.now();
  record.lastError = error || null;
  record.updatedAt = Date.now();
}

export function connectionToolId(connectionId: string, toolName: string) {
  const safeConnectionId = connectionId.replace(/[^a-zA-Z0-9_-]/g, "").slice(-10) || randomUUID().slice(0, 10);
  const safeTool = toolName.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40);
  return `mcp_${safeConnectionId}_${safeTool}`.slice(0, 64);
}
