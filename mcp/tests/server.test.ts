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

async function getTools() {
  const server = createMcpServer();
  const client = new Client({ name: "mcp-description-test", version: "1.0.0" }, { capabilities: {} });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return (await client.listTools()).tools;
  } finally {
    await client.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  }
}

test("anonymous MCP discovery exposes policy upload, management, and read tools", async () => {
  assert.deepEqual(await listTools(), ["add_policy", "get_policy", "list_policies", "publish_policy", "search_policies", "set_policy_status"]);
});

test("the policy upload tool advertises direct activation and new-ID behavior", async () => {
  const upload = (await getTools()).find((tool) => tool.name === "add_policy");
  assert.equal(upload?.title, "Upload and activate policy");
  assert.match(upload?.description || "", /directly as an active company policy/);
  assert.match(upload?.description || "", /Omit policyId for a new policy/);
  assert.equal(upload?.inputSchema.properties && "policyId" in upload.inputSchema.properties, true);
});
