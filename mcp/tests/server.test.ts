import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/server.js";

async function listTools() {
  const server = createMcpServer();
  const client = new Client({ name: "mcp-access-test", version: "1.0.0" }, { capabilities: {} });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return (await client.listTools()).tools.map((tool) => tool.name).sort();
  } finally {
    await client.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  }
}

test("anonymous MCP discovery exposes policy upload, management, and read tools", async () => {
  assert.deepEqual(await listTools(), ["add_policy", "get_policy", "list_policies", "publish_policy", "search_policies", "set_policy_status"]);
});
