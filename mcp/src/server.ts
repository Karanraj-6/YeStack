import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { preparePolicyInput } from "./documents/extract.js";
import {
  addPolicy,
  changePolicyStatus,
  getPolicy,
  initializeStore,
  listPolicies,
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

const server = new McpServer({
  name: "recon-policy-mcp",
  version: "0.1.0",
});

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

server.registerTool(
  "add_policy",
  {
    title: "Add policy draft",
    description:
      "Save policy text or a PDF, DOCX, TXT, or Markdown file as an inactive draft. For a file, pass fileName and base64 fileBase64. The original file is kept in MongoDB GridFS and extracted text is stored with the policy version. Supplying policyId creates a new version.",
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
      "Publish a reviewed draft version so future searches can use it. Publishing a new version supersedes the previous active version while retaining its history.",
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
      "Retrieve the full text of a policy. Use policyId for its current active version (or latest draft if it has never been published), or versionId to inspect an exact historical or draft version.",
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
      "List company policies and their lifecycle status, current version, and retained version history. Use status to filter drafts, active, inactive, or archived policies.",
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

async function main() {
  await initializeStore();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Recon policy MCP server running over stdio.");
}

main().catch((error) => {
  console.error("Failed to start Recon policy MCP server:", error);
  process.exitCode = 1;
});
