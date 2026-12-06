import assert from "node:assert/strict";
import test from "node:test";
import { getMcpConnectionConfigs, listMcpConnections, saveMcpConnection, setMcpConnectionEnabled } from "./connections";

test("the app defaults to the deployed Northwind MCP and sends no authentication headers", async () => {
  const sessionId = `default-${crypto.randomUUID()}`;
  const [connection] = await listMcpConnections(sessionId);
  assert.equal(connection?.url, process.env.RECON_MCP_URL || "https://yestack.onrender.com/mcp");
  assert.equal(connection?.enabled, true);
  assert.equal("headers" in (connection || {}), false);
  assert.deepEqual((await getMcpConnectionConfigs(sessionId))[0], {
    id: connection?.id,
    name: connection?.name,
    url: connection?.url,
    enabled: true,
    discoveredTools: [],
  });
});

test("connections are scoped to a session and disabled servers are not offered to the agent", async () => {
  const sessionId = `custom-${crypto.randomUUID()}`;
  const saved = await saveMcpConnection({ sessionId, name: "Test policy server", url: "https://example.com/mcp", enabled: true });
  assert.equal("headers" in saved, false);
  assert.equal((await getMcpConnectionConfigs(sessionId)).some((connection) => connection.id === saved.id && connection.url === "https://example.com/mcp"), true);
  assert.equal(await setMcpConnectionEnabled(sessionId, saved.id, false), true);
  assert.equal((await getMcpConnectionConfigs(sessionId)).some((connection) => connection.id === saved.id), false);
  assert.deepEqual(await getMcpConnectionConfigs(`${sessionId}-other`), [{
    id: "northwind-policy-mcp",
    name: process.env.RECON_MCP_NAME || "Northwind Policy MCP",
    url: process.env.RECON_MCP_URL || "https://yestack.onrender.com/mcp",
    enabled: true,
    discoveredTools: [],
  }]);
});
