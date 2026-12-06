import assert from "node:assert/strict";
import test from "node:test";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { toolNeedsApproval } from "./client";

const tool = (name: string, annotations?: Tool["annotations"]) => ({ name, inputSchema: { type: "object" }, annotations }) as Tool;

test("only clearly read-only or explicitly annotated MCP tools bypass approval", () => {
  assert.equal(toolNeedsApproval(tool("search_policies")), false);
  assert.equal(toolNeedsApproval(tool("get_policy")), false);
  assert.equal(toolNeedsApproval(tool("add_policy")), true);
  assert.equal(toolNeedsApproval(tool("tool_with_unknown_effect")), true);
  assert.equal(toolNeedsApproval(tool("read_and_delete", { readOnlyHint: true, destructiveHint: true })), true);
});
