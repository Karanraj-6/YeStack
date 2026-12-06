import assert from "node:assert/strict";
import test from "node:test";
import { activateUploadedVersion } from "../src/store.js";

function makeVersion(id: string) {
  return { _id: id, versionNo: 1, title: "Policy", category: "Engineering", description: "Policy description", content: "Policy content", status: "draft", contentHash: "hash", createdAt: 10, publishedAt: null, extractionStatus: "complete" };
}

test("direct upload activates a new policy immediately", () => {
  const version = makeVersion("version-1");
  const record = { _id: "policy-1", lifecycleStatus: "draft", activeVersionId: null, createdAt: 10, updatedAt: 10, versions: [version], activations: [], auditEvents: [] };
  activateUploadedVersion(record as never, version as never, 20);
  assert.equal(record.lifecycleStatus, "active");
  assert.equal(record.activeVersionId, "version-1");
  assert.equal(version.status, "active");
  assert.equal(version.publishedAt, 20);
  assert.equal(record.activations[0]?.reviewer, "Anonymous MCP caller");
});

test("direct upload of a new version supersedes the previous active version", () => {
  const previous = { ...makeVersion("version-1"), status: "active", publishedAt: 10 };
  const next = { ...makeVersion("version-2"), versionNo: 2 };
  const record = {
    _id: "policy-1",
    lifecycleStatus: "active",
    activeVersionId: "version-1",
    createdAt: 10,
    updatedAt: 10,
    versions: [previous, next],
    activations: [{ versionId: "version-1", activatedAt: 10, deactivatedAt: null, reviewer: "Earlier caller", notes: "Created before direct activation." }],
    auditEvents: [],
  };
  activateUploadedVersion(record as never, next as never, 20);
  assert.equal(record.activeVersionId, "version-2");
  assert.equal(record.lifecycleStatus, "active");
  assert.equal(previous.status, "superseded");
  assert.equal(record.activations[0]?.deactivatedAt, 20);
  assert.equal(record.activations[1]?.versionId, "version-2");
});
