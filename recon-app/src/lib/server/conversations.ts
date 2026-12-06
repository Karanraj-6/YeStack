import { randomUUID } from "node:crypto";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";

export type Citation = {
  policyId: string;
  versionId: string;
  version?: number;
  title: string;
  excerpt?: string;
};

export type ToolActivity = {
  id: string;
  name: string;
  title: string;
  status: "running" | "pending" | "success" | "error" | "denied";
  input?: unknown;
  output?: string;
  durationMs?: number;
  approvalId?: string;
};

export type PendingToolApproval = {
  id: string;
  toolId: string;
  toolName: string;
  title: string;
  input: unknown;
  status: "pending" | "approved" | "denied";
  createdAt: number;
  resolvedAt?: number;
};

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  attachments?: Array<{ id: string; name: string; mimeType: string; kind?: "document" | "image"; size?: number }>;
  activities?: ToolActivity[];
  citations?: Citation[];
  stopped?: boolean;
  model?: string;
  usage?: { promptTokens: number; completionTokens: number };
};

export type ConversationRecord = {
  _id: string;
  sessionId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
  transcript: ChatCompletionMessageParam[];
  summary: string;
  workingMemory: {
    objective: string;
    keyFacts: string[];
    unresolvedQuestions: string[];
    policyReferences: Citation[];
  };
  compactedThrough: number;
  pendingApprovals: PendingToolApproval[];
};

// This assessment app keeps chat state in the Next.js process. Northwind policy
// records remain in the MCP service; no second MongoDB connection is needed.
const globalState = globalThis as typeof globalThis & { reconConversations?: Map<string, ConversationRecord> };
const conversations = globalState.reconConversations ??= new Map<string, ConversationRecord>();

function ownedConversation(sessionId: string, id: string) {
  const record = conversations.get(id);
  return record?.sessionId === sessionId ? record : null;
}

export async function createConversation(sessionId: string, requestedId?: string): Promise<ConversationRecord> {
  const now = Date.now();
  const record: ConversationRecord = {
    _id: requestedId || randomUUID(),
    sessionId,
    title: "New chat",
    createdAt: now,
    updatedAt: now,
    messages: [],
    transcript: [],
    summary: "",
    workingMemory: { objective: "", keyFacts: [], unresolvedQuestions: [], policyReferences: [] },
    compactedThrough: 0,
    pendingApprovals: [],
  };
  if (conversations.has(record._id)) throw new Error("Conversation ID is already in use.");
  conversations.set(record._id, record);
  return record;
}

export async function listConversations(sessionId: string) {
  return [...conversations.values()]
    .filter((record) => record.sessionId === sessionId)
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, 100)
    .map(({ _id, title, updatedAt }) => ({ id: _id, title, updatedAt }));
}

export async function getConversation(sessionId: string, id: string) {
  return ownedConversation(sessionId, id);
}

export async function updateConversation(
  sessionId: string,
  id: string,
  update: Partial<Pick<ConversationRecord, "title" | "messages" | "transcript" | "summary" | "workingMemory" | "compactedThrough">>,
) {
  const record = ownedConversation(sessionId, id);
  if (!record) return false;
  Object.assign(record, update, { updatedAt: Date.now() });
  return true;
}

export async function deleteConversation(sessionId: string, id: string) {
  const record = ownedConversation(sessionId, id);
  if (!record) return false;
  conversations.delete(id);
  return true;
}

export async function addPendingApproval(sessionId: string, id: string, approval: PendingToolApproval) {
  const record = ownedConversation(sessionId, id);
  if (!record || record.pendingApprovals.some((item) => item.id === approval.id)) return false;
  record.pendingApprovals.push(approval);
  record.updatedAt = Date.now();
  return true;
}

export async function resolvePendingApproval(sessionId: string, conversationId: string, approvalId: string, approved: boolean) {
  const record = ownedConversation(sessionId, conversationId);
  const approval = record?.pendingApprovals.find((item) => item.id === approvalId);
  if (!record || !approval || approval.status !== "pending") return false;
  approval.status = approved ? "approved" : "denied";
  approval.resolvedAt = Date.now();
  record.updatedAt = Date.now();
  return true;
}

export async function getPendingApproval(sessionId: string, conversationId: string, approvalId: string) {
  const record = ownedConversation(sessionId, conversationId);
  return record?.pendingApprovals.find((item) => item.id === approvalId) || null;
}
