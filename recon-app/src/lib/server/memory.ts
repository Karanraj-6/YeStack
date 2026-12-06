import { randomUUID } from "node:crypto";

type WorkspaceMemory = {
  id: string;
  sessionId: string;
  conversationId: string;
  fact: string;
  normalized: string;
  kind: "preference" | "context";
  createdAt: number;
  updatedAt: number;
};

const globalState = globalThis as typeof globalThis & { reconWorkspaceMemories?: Map<string, WorkspaceMemory> };
const memories = globalState.reconWorkspaceMemories ??= new Map<string, WorkspaceMemory>();
const STOP_WORDS = new Set(["the", "and", "for", "with", "that", "this", "from", "what", "when", "where", "which", "will", "your", "you", "about", "into", "have", "does", "can"]);

function terms(text: string) {
  return [...new Set((text.toLowerCase().match(/[a-z0-9]{3,}/g) || []).filter((word) => !STOP_WORDS.has(word)))];
}

export async function rememberForWorkspace(sessionId: string, conversationId: string, fact: string, kind: "preference" | "context") {
  const cleanFact = fact.replace(/\s+/g, " ").trim().slice(0, 500);
  if (cleanFact.length < 5) throw new Error("A saved memory must contain at least 5 characters.");
  const normalized = cleanFact.toLowerCase();
  const existing = [...memories.values()].find((memory) => memory.sessionId === sessionId && memory.normalized === normalized);
  const now = Date.now();
  if (existing) {
    existing.fact = cleanFact;
    existing.kind = kind;
    existing.conversationId = conversationId;
    existing.updatedAt = now;
    return { id: existing.id, fact: cleanFact, kind, updated: true };
  }
  const memory: WorkspaceMemory = { id: randomUUID(), sessionId, conversationId, fact: cleanFact, normalized, kind, createdAt: now, updatedAt: now };
  memories.set(memory.id, memory);
  const older = [...memories.values()].filter((item) => item.sessionId === sessionId).sort((left, right) => right.createdAt - left.createdAt).slice(40);
  for (const item of older) memories.delete(item.id);
  return { id: memory.id, fact: cleanFact, kind, updated: false };
}

export async function findRelevantWorkspaceMemories(sessionId: string, query: string) {
  const queryTerms = terms(query);
  return [...memories.values()]
    .filter((memory) => memory.sessionId === sessionId)
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, 40)
    .map((memory) => ({ memory, score: terms(memory.fact).reduce((score, word) => score + (queryTerms.includes(word) ? 1 : 0), 0) }))
    .filter(({ memory, score }) => memory.kind === "preference" || score > 0)
    .sort((left, right) => right.score - left.score || right.memory.updatedAt - left.memory.updatedAt)
    .slice(0, 5)
    .map(({ memory }) => ({ fact: memory.fact, kind: memory.kind }));
}
