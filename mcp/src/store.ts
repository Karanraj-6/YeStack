import { createHash, randomUUID } from "node:crypto";
import { config } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GridFSBucket, MongoClient, ObjectId, type Collection, type Document } from "mongodb";
import type { PreparedPolicyInput } from "./documents/extract.js";

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../.env") });

export type PolicyStatus = "draft" | "active" | "inactive" | "archived";

type VersionStatus = "draft" | "active" | "superseded";

type PolicyVersion = {
  _id: string;
  versionNo: number;
  title: string;
  category: string;
  description: string;
  content: string;
  status: VersionStatus;
  contentHash: string;
  createdAt: number;
  publishedAt: number | null;
  extractionStatus: "complete" | "failed";
  extractionError?: string;
  sourceDocument?: {
    fileId: string;
    fileName: string;
    mimeType: string;
    byteLength: number;
    sha256: string;
  };
};

type PolicyActivation = {
  versionId: string;
  activatedAt: number;
  deactivatedAt: number | null;
  reviewer: string;
  notes: string;
};

type AuditEvent = {
  id: string;
  actor: string;
  action: string;
  versionId: string;
  details: unknown;
  createdAt: number;
};

type PolicyRecord = Document & {
  _id: string;
  lifecycleStatus: PolicyStatus;
  activeVersionId: string | null;
  createdAt: number;
  updatedAt: number;
  versions: PolicyVersion[];
  activations: PolicyActivation[];
  auditEvents: AuditEvent[];
};

const databaseName = process.env.MONGODB_DATABASE || "recon";
let client: MongoClient | undefined;
let fileBucket: GridFSBucket | undefined;
let collectionPromise: Promise<Collection<PolicyRecord>> | undefined;

function contentHash(input: PreparedPolicyInput) {
  return createHash("sha256")
    .update(`${input.title}\n${input.category}\n${input.description}\n${input.content}\n${input.sourceFile?.sha256 || ""}`)
    .digest("hex");
}

function createVersion(input: PreparedPolicyInput, versionNo: number, now: number): PolicyVersion {
  return {
    _id: randomUUID(),
    versionNo,
    title: input.title,
    category: input.category,
    description: input.description,
    content: input.content,
    status: "draft",
    contentHash: contentHash(input),
    createdAt: now,
    publishedAt: null,
    extractionStatus: input.extractionStatus,
    ...(input.extractionError ? { extractionError: input.extractionError } : {}),
  };
}

function appendAudit(record: PolicyRecord, action: string, versionId: string, details: unknown, actor = "recon-mcp") {
  record.auditEvents.push({ id: randomUUID(), actor, action, versionId, details, createdAt: Date.now() });
}

function nextTimestamp(previous: number) {
  return Math.max(Date.now(), previous + 1);
}

function activeVersion(record: PolicyRecord) {
  return record.versions.find((version) => version._id === record.activeVersionId);
}

function newestVersion(record: PolicyRecord) {
  return [...record.versions].sort((a, b) => b.versionNo - a.versionNo)[0];
}

function seedRecord(policyId: string, input: PreparedPolicyInput, now: number): PolicyRecord {
  const version = createVersion(input, 1, now);
  version.status = "active";
  version.publishedAt = now;
  return {
    _id: policyId,
    lifecycleStatus: "active",
    activeVersionId: version._id,
    createdAt: now,
    updatedAt: now,
    versions: [version],
    activations: [{
      versionId: version._id,
      activatedAt: now,
      deactivatedAt: null,
      reviewer: "Northwind seed",
      notes: "Fictional demonstration policy.",
    }],
    auditEvents: [{
      id: randomUUID(),
      actor: "recon-seed",
      action: "seeded",
      versionId: version._id,
      details: { title: input.title },
      createdAt: now,
    }],
  };
}

async function seedPolicies(collection: Collection<PolicyRecord>) {
  if (await collection.estimatedDocumentCount() > 0) return;
  const now = Date.now();
  const records = [
    seedRecord("northwind-release-policy", {
      title: "Northwind Release Procedure",
      category: "Release process",
      description: "Standard checks for deploying and monitoring production changes.",
      content: "Before a production release, review the change and target environment, confirm the CI pipeline passes, and follow the documented deployment procedure. Monitor service health after rollout and follow the rollback procedure if health checks fail. Record the release and outcome in the release log.",
      extractionStatus: "complete",
    }, now),
    seedRecord("northwind-engineering-practices", {
      title: "Northwind Engineering Practices",
      category: "Engineering",
      description: "Shared expectations for code changes and repository hygiene.",
      content: "Keep changes focused and explain their purpose. Run relevant checks before opening a change for review. Never commit credentials or customer data. Update documentation when behavior or setup instructions change.",
      extractionStatus: "complete",
    }, now),
  ];
  await collection.insertMany(records);
}

async function getCollection(): Promise<Collection<PolicyRecord>> {
  if (!collectionPromise) {
    collectionPromise = (async () => {
      const mongoUri = process.env.MONGODB_URI?.trim();
      if (!mongoUri) throw new Error("Set MONGODB_URI in mcp/.env to connect Recon to MongoDB.");
      client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5000 });
      await client.connect();
      const collection = client.db(databaseName).collection<PolicyRecord>("policies");
      fileBucket = new GridFSBucket(client.db(databaseName), { bucketName: "policy_documents" });
      await collection.createIndex({ "versions.title": "text", "versions.description": "text", "versions.content": "text" });
      await collection.createIndex({ lifecycleStatus: 1, updatedAt: -1 });
      await seedPolicies(collection);
      return collection;
    })().catch((error) => {
      collectionPromise = undefined;
      throw error;
    });
  }
  return collectionPromise;
}

async function saveSourceFile(input: PreparedPolicyInput, policyId: string, versionId: string) {
  if (!input.sourceFile || !fileBucket) return undefined;
  const upload = fileBucket.openUploadStream(input.sourceFile.fileName, {
    metadata: {
      policyId,
      versionId,
      mimeType: input.sourceFile.mimeType,
      sha256: input.sourceFile.sha256,
    },
  });
  await new Promise<void>((resolve, reject) => {
    upload.once("error", reject);
    upload.once("finish", resolve);
    upload.end(input.sourceFile!.bytes);
  });
  return {
    fileId: upload.id.toString(),
    fileName: input.sourceFile.fileName,
    mimeType: input.sourceFile.mimeType,
    byteLength: input.sourceFile.bytes.byteLength,
    sha256: input.sourceFile.sha256,
  };
}

async function removeSourceFile(fileId: string | undefined) {
  if (!fileId || !fileBucket) return;
  try {
    await fileBucket.delete(new ObjectId(fileId));
  } catch {
    // Preserve the original write error; a missing GridFS file needs no further action.
  }
}

export function activateUploadedVersion(record: PolicyRecord, version: PolicyVersion, now: number) {
  const previousVersionId = record.activeVersionId;
  if (previousVersionId) {
    const previous = record.versions.find((candidate) => candidate._id === previousVersionId);
    if (previous) previous.status = "superseded";
    for (const activation of record.activations) {
      if (activation.versionId === previousVersionId && activation.deactivatedAt === null) activation.deactivatedAt = now;
    }
  }
  version.status = "active";
  version.publishedAt = now;
  record.lifecycleStatus = "active";
  record.activeVersionId = version._id;
  record.activations.push({
    versionId: version._id,
    activatedAt: now,
    deactivatedAt: null,
    reviewer: "Anonymous MCP caller",
    notes: "Uploaded and activated directly through add_policy.",
  });
  appendAudit(record, previousVersionId ? "version_uploaded_and_activated" : "created_and_activated", version._id, { previousVersionId }, "Anonymous MCP caller");
}

export async function initializeStore() {
  await getCollection();
}

export async function pingDatabase() {
  await getCollection();
  await client?.db(databaseName).command({ ping: 1 });
}

export async function closeStore() {
  await client?.close();
  client = undefined;
  fileBucket = undefined;
  collectionPromise = undefined;
}

export async function addPolicy(input: PreparedPolicyInput) {
  const collection = await getCollection();
  const now = Date.now();
  if (input.extractionStatus !== "complete" || !input.content.trim()) {
    throw new Error("The uploaded policy has no readable text and cannot be activated. Use a text-based document or paste its policy content.");
  }
  const policyId = input.policyId || randomUUID();
  const existing = await collection.findOne({ _id: policyId });

  if (input.policyId && (!existing || existing.lifecycleStatus === "archived")) {
    throw new Error("Unknown or archived policy. Omit policyId to add a new policy.");
  }

  if (!existing) {
    const version = createVersion(input, 1, now);
    const record: PolicyRecord = {
      _id: policyId,
      lifecycleStatus: "draft",
      activeVersionId: null,
      createdAt: now,
      updatedAt: now,
      versions: [version],
      activations: [],
      auditEvents: [],
    };
    activateUploadedVersion(record, version, now);
    try {
      const sourceDocument = await saveSourceFile(input, policyId, version._id);
      if (sourceDocument) version.sourceDocument = sourceDocument;
      await collection.insertOne(record);
      return {
        policyId, versionId: version._id, versionNo: 1, status: "active" as const,
        extractionStatus: version.extractionStatus, sourceDocument: version.sourceDocument,
      };
    } catch (error) {
      await removeSourceFile(version.sourceDocument?.fileId);
      throw error;
    }
  }

  const versionNo = Math.max(...existing.versions.map((version) => version.versionNo)) + 1;
  const version = createVersion(input, versionNo, now);
  const previousUpdatedAt = existing.updatedAt;
  const activatedAt = nextTimestamp(previousUpdatedAt);
  try {
    const sourceDocument = await saveSourceFile(input, policyId, version._id);
    if (sourceDocument) version.sourceDocument = sourceDocument;
    existing.versions.push(version);
    activateUploadedVersion(existing, version, activatedAt);
    existing.updatedAt = activatedAt;
    const result = await collection.replaceOne({ _id: policyId, updatedAt: previousUpdatedAt }, existing);
    if (result.matchedCount !== 1) throw new Error("Policy changed during this update. Please retry.");
    return {
      policyId, versionId: version._id, versionNo, status: "active" as const,
      extractionStatus: version.extractionStatus, sourceDocument: version.sourceDocument,
    };
  } catch (error) {
    await removeSourceFile(version.sourceDocument?.fileId);
    throw error;
  }
}

export async function publishPolicy(versionId: string, reviewer: string, notes = "") {
  const collection = await getCollection();
  const record = await collection.findOne({ "versions._id": versionId });
  if (!record) throw new Error("Policy version not found.");
  if (record.lifecycleStatus === "archived") throw new Error("Archived policies cannot be published.");
  const draft = record.versions.find((version) => version._id === versionId);
  if (!draft || draft.status !== "draft") throw new Error("Only a draft version can be published.");
  if (draft.extractionStatus !== "complete" || !draft.content.trim()) {
    throw new Error("This draft has no extracted text and cannot be published until its document is readable.");
  }

  const previousUpdatedAt = record.updatedAt;
  const now = nextTimestamp(previousUpdatedAt);
  const previousVersionId = record.activeVersionId;
  if (previousVersionId) {
    const previous = record.versions.find((version) => version._id === previousVersionId);
    if (previous) previous.status = "superseded";
    for (const activation of record.activations) {
      if (activation.versionId === previousVersionId && activation.deactivatedAt === null) activation.deactivatedAt = now;
    }
  }
  draft.status = "active";
  draft.publishedAt = now;
  record.lifecycleStatus = "active";
  record.activeVersionId = versionId;
  record.updatedAt = now;
  record.activations.push({ versionId, activatedAt: now, deactivatedAt: null, reviewer, notes });
  appendAudit(record, "published", versionId, { previousVersionId, reviewer, notes }, reviewer);

  const result = await collection.replaceOne({ _id: record._id, updatedAt: previousUpdatedAt }, record);
  if (result.matchedCount !== 1) throw new Error("Policy changed during publication. Please retry.");
  return { policyId: record._id, versionId, versionNo: draft.versionNo, status: "active" as const };
}

export async function changePolicyStatus(
  policyId: string,
  status: "active" | "inactive" | "archived",
  reviewer: string,
  notes = "",
) {
  const collection = await getCollection();
  const record = await collection.findOne({ _id: policyId });
  if (!record) throw new Error("Policy not found.");
  if (record.lifecycleStatus === "archived") throw new Error("Archived policies cannot be changed.");
  if (status === "active" && !record.activeVersionId) {
    throw new Error("A policy needs a published version before it can be activated.");
  }
  if (record.lifecycleStatus === status) {
    return { policyId, versionId: record.activeVersionId, status, action: "unchanged" as const };
  }

  const version = activeVersion(record) || newestVersion(record);
  if (!version) throw new Error("Policy has no version to update.");
  const previousStatus = record.lifecycleStatus;
  const previousUpdatedAt = record.updatedAt;
  const now = nextTimestamp(previousUpdatedAt);
  record.lifecycleStatus = status;
  record.updatedAt = now;

  if (status === "inactive" || status === "archived") {
    for (const activation of record.activations) {
      if (activation.versionId === version._id && activation.deactivatedAt === null) activation.deactivatedAt = now;
    }
  } else {
    record.activations.push({
      versionId: version._id,
      activatedAt: now,
      deactivatedAt: null,
      reviewer,
      notes: notes || "Policy reactivated.",
    });
  }

  const action = status === "active" ? "reactivated" : status === "inactive" ? "deactivated" : "archived";
  appendAudit(record, action, version._id, { previousStatus, status, reviewer, notes }, reviewer);
  const result = await collection.replaceOne({ _id: policyId, updatedAt: previousUpdatedAt }, record);
  if (result.matchedCount !== 1) throw new Error("Policy changed during this update. Please retry.");
  return { policyId, versionId: version._id, status, action };
}

function matchingTerms(query: string) {
  return [...new Set(query.toLowerCase().match(/[a-z0-9]{2,}/g) || [])].slice(0, 12);
}

function makeExcerpt(version: PolicyVersion, terms: string[]) {
  const source = [version.content, version.description, version.title].find((text) =>
    terms.some((term) => text.toLowerCase().includes(term)),
  ) || version.content;
  const lower = source.toLowerCase();
  const index = terms.map((term) => lower.indexOf(term)).filter((match) => match >= 0).sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, index - 100);
  const end = Math.min(source.length, index + 220);
  return `${start > 0 ? "..." : ""}${source.slice(start, end)}${end < source.length ? "..." : ""}`;
}

export async function searchPolicies(query: string, category?: string, limit = 6) {
  const collection = await getCollection();
  const terms = matchingTerms(query);
  if (!terms.length) return [];
  const candidates = await collection.find(
    { lifecycleStatus: "active", $text: { $search: terms.join(" ") } },
    { projection: { score: { $meta: "textScore" } } },
  ).sort({ score: { $meta: "textScore" } }).limit(Math.max(limit * 5, 25)).toArray();

  const results = [];
  for (const record of candidates) {
    const version = activeVersion(record);
    if (!version || (category && version.category.toLowerCase() !== category.toLowerCase())) continue;
    const searchable = `${version.title}\n${version.description}\n${version.content}`.toLowerCase();
    if (!terms.some((term) => searchable.includes(term))) continue;
    results.push({
      policyId: record._id,
      versionId: version._id,
      version: version.versionNo,
      title: version.title,
      category: version.category,
      description: version.description,
      excerpt: makeExcerpt(version, terms),
    });
    if (results.length >= limit) break;
  }
  return results;
}

function policyVersionDetails(record: PolicyRecord, version: PolicyVersion) {
  return {
    policyId: record._id,
    lifecycleStatus: record.lifecycleStatus,
    versionId: version._id,
    version: version.versionNo,
    title: version.title,
    category: version.category,
    description: version.description,
    content: version.content,
    versionStatus: version.status,
    contentHash: version.contentHash,
    createdAt: version.createdAt,
    publishedAt: version.publishedAt,
    extractionStatus: version.extractionStatus,
    extractionError: version.extractionError || null,
    sourceDocument: version.sourceDocument || null,
  };
}

export async function getPolicy(input: { policyId?: string; versionId?: string }) {
  const collection = await getCollection();
  const record = input.versionId
    ? await collection.findOne({ "versions._id": input.versionId })
    : input.policyId
      ? await collection.findOne({ _id: input.policyId })
      : null;
  if (!record) throw new Error("Policy or version not found.");
  const version = input.versionId
    ? record.versions.find((candidate) => candidate._id === input.versionId)
    : activeVersion(record) || newestVersion(record);
  if (!version) throw new Error("Policy or version not found.");
  return policyVersionDetails(record, version);
}

export async function listPolicies(status: "all" | PolicyStatus = "all", limit = 50) {
  const collection = await getCollection();
  const filter = status === "all" ? {} : { lifecycleStatus: status };
  const records = await collection.find(filter).sort({ updatedAt: -1 }).limit(limit).toArray();
  return records.map((record) => {
    const latest = activeVersion(record) || newestVersion(record);
    return {
      policyId: record._id,
      status: record.lifecycleStatus,
      activeVersionId: record.activeVersionId,
      title: latest?.title || "Untitled policy",
      category: latest?.category || "Uncategorized",
      latestVersion: latest?.versionNo ?? null,
      versions: [...record.versions]
        .sort((a, b) => b.versionNo - a.versionNo)
        .map((version) => ({
          versionId: version._id,
          version: version.versionNo,
          title: version.title,
          category: version.category,
          status: version.status,
          createdAt: version.createdAt,
          publishedAt: version.publishedAt,
          extractionStatus: version.extractionStatus,
          sourceDocument: version.sourceDocument || null,
        })),
    };
  });
}
