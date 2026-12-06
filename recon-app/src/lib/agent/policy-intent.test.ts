import assert from "node:assert/strict";
import test from "node:test";
import { findPolicyGetTool, findPolicySearchTool, isPolicyAuthoringRequest, needsAttachmentLookup, needsCompanyPolicyLookup, policySearchQuery } from "./policy-intent";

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

test("policy draft requests do not trigger an unnecessary active-policy search", () => {
  assert.equal(isPolicyAuthoringRequest("Can you add these into the newpolicy?"), true);
  assert.equal(isPolicyAuthoringRequest("Please create a policy draft from this text."), true);
  assert.equal(isPolicyAuthoringRequest("What does our release policy say?"), false);
});

test("long policy lookup queries stay within the MCP schema limit and retain the end of the request", () => {
  const longRequest = `${"Sunday production deployment policy. ".repeat(20)}Please check whether this request is allowed.`;
  const query = policySearchQuery(longRequest);
  assert.ok(query.length <= 500);
  assert.match(query, /Sunday production deployment policy/);
  assert.match(query, /Please check whether this request is allowed/);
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
