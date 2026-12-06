import assert from "node:assert/strict";
import test from "node:test";
import { findPolicyGetTool, findPolicySearchTool, needsAttachmentLookup, needsCompanyPolicyLookup } from "./policy-intent";

test("ordinary coding requests stay in the general assistant path", () => {
  assert.equal(needsCompanyPolicyLookup("Show me a Python binary search implementation."), false);
  assert.equal(needsCompanyPolicyLookup("Explain the difference between a stack and a queue."), false);
});

test("company-controlled work is sent through policy retrieval", () => {
  assert.equal(needsCompanyPolicyLookup("Can I check production deployment status on Saturday?"), true);
  assert.equal(needsCompanyPolicyLookup("How do we handle customer data access?"), true);
  assert.equal(needsCompanyPolicyLookup("What should I check before releasing a change on Friday?"), true);
  assert.equal(needsCompanyPolicyLookup("Should I commit credentials to the repository?"), true);
});

test("uploaded files are retrieved when the user refers to them", () => {
  assert.equal(needsAttachmentLookup("Summarize the attached report."), true);
  assert.equal(needsAttachmentLookup("What does it say about refunds?"), true);
  assert.equal(needsAttachmentLookup("How do I implement binary search?"), false);
});

test("policy tools are discovered by their names or descriptions", () => {
  const tools = [
    { name: "search_rules", description: "Find currently active company policies and return relevant excerpts." },
    { name: "read_source", description: "Retrieve the complete policy text for a policy version." },
  ];
  assert.equal(findPolicySearchTool(tools)?.name, "search_rules");
  assert.equal(findPolicyGetTool(tools)?.name, "read_source");
});
