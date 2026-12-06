import assert from "node:assert/strict";
import test from "node:test";
import { createNativeFileTools } from "./native-file-tools";

test("file tools are exposed only when the active conversation has attachments", () => {
  assert.deepEqual(createNativeFileTools(false), []);
  const tools = createNativeFileTools(true);
  assert.deepEqual(tools.map((tool) => tool.name), ["search_uploaded_files", "read_uploaded_file"]);
  assert.ok(tools.every((tool) => tool.readOnly && !tool.approvalRequired));
});
