import { executeMcpTool, connectAndDiscover } from "./client";
import { getMcpConnectionConfigs } from "./connections";
import type { McpConnectionConfig } from "./connections";

const ACTION_TO_TOOL = {
  list: "list_policies",
  get: "get_policy",
  add: "add_policy",
  publish: "publish_policy",
  status: "set_policy_status",
} as const;

export type PolicyAction = keyof typeof ACTION_TO_TOOL;

export async function runPolicyOperation(sessionId: string, action: PolicyAction, args: Record<string, unknown>) {
  const configs = await getMcpConnectionConfigs(sessionId);
  if (!configs.length) throw new Error("Add and enable the Recon Policy MCP connection in Settings first.");
  const failures: string[] = [];
  for (const config of configs) {
    let connection: Awaited<ReturnType<typeof connectAndDiscover>> | undefined;
    try {
      connection = await connectAndDiscover(config);
      const target = connection.tools.find((tool) => tool.name === ACTION_TO_TOOL[action]);
      if (!target) continue;
      if (action !== "list" && action !== "get" && target.readOnly) {
        throw new Error("The requested policy operation is not marked as a write tool.");
      }
      const result = await executeMcpTool(target, args);
      if (result.isError) throw new Error(result.content.map((item) => item.type === "text" ? item.text : "").join("\n") || "Policy MCP returned an error.");
      return result.structuredContent ?? result.content;
    } catch (error) {
      failures.push(`${config.name}: ${error instanceof Error ? error.message : "connection failed"}`);
    } finally {
      await connection?.client.close().catch(() => undefined);
      await connection?.transport.close().catch(() => undefined);
    }
  }
  if (failures.length) throw new Error(`Could not complete the policy request. ${failures.join("; ")}`);
  throw new Error(`No enabled MCP server exposes the ${ACTION_TO_TOOL[action]} tool.`);
}

export function operationConnectionConfigs(configs: McpConnectionConfig[]) {
  return configs.map((config) => ({ id: config.id, name: config.name, url: config.url }));
}
