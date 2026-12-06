import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import type { ChatMessage, Citation } from "@/lib/server/conversations";

export type LocalConversation = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: Array<ChatMessage & { streaming?: boolean }>;
  summary: string;
  workingMemory: {
    objective: string;
    keyFacts: string[];
    unresolvedQuestions: string[];
    policyReferences: Citation[];
  };
  contextTranscript: ChatCompletionMessageParam[];
};

export type LocalConversationSummary = Pick<LocalConversation, "id" | "title" | "updatedAt">;

type WorkerResponse = { id?: number; kind: "ready" | "result" | "error"; value?: unknown; error?: string; version?: string; persistent?: boolean };
type PendingRequest = { resolve: (value: unknown) => void; reject: (error: Error) => void };

let worker: Worker | null = null;
let readyPromise: Promise<WorkerResponse> | null = null;
let requestId = 0;
const pending = new Map<number, PendingRequest>();

function startWorker() {
  if (readyPromise) return readyPromise;
  if (typeof window === "undefined" || typeof Worker === "undefined") {
    return Promise.reject(new Error("Local SQLite requires a browser with Web Worker support."));
  }

  worker = new Worker("/recon-sqlite-worker.js", {
    type: "module",
    name: "recon-local-sqlite",
  });

  readyPromise = new Promise<WorkerResponse>((resolve, reject) => {
    worker?.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
      const message = event.data;
      if (message.kind === "ready") {
        if (message.error) reject(new Error(message.error));
        else resolve(message);
        return;
      }
      if (message.id === undefined) return;
      const waiting = pending.get(message.id);
      if (!waiting) return;
      pending.delete(message.id);
      if (message.kind === "error") waiting.reject(new Error(message.error || "Local SQLite request failed."));
      else waiting.resolve(message.value);
    });
    worker?.addEventListener("error", (event) => reject(new Error(event.message || "Local SQLite worker failed.")));
    worker?.addEventListener("messageerror", () => reject(new Error("Local SQLite worker returned an unreadable response.")));
  });

  return readyPromise;
}

async function callWorker<T>(method: string, payload?: unknown): Promise<T> {
  await startWorker();
  if (!worker) throw new Error("Local SQLite worker is unavailable.");
  const id = ++requestId;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: (value) => resolve(value as T), reject });
    worker?.postMessage({ id, method, payload });
  });
}

export async function initializeConversationStore() {
  const status = await startWorker();
  if (navigator.storage?.persist) await navigator.storage.persist().catch(() => false);
  return { version: status.version || "unknown", persistent: status.persistent === true };
}

export function listLocalConversations() {
  return callWorker<LocalConversationSummary[]>("list");
}

export function getLocalConversation(id: string) {
  return callWorker<LocalConversation | null>("get", { id });
}

export async function createLocalConversation(): Promise<LocalConversation> {
  const now = Date.now();
  const conversation: LocalConversation = {
    id: crypto.randomUUID(),
    title: "New chat",
    createdAt: now,
    updatedAt: now,
    messages: [],
    summary: "",
    workingMemory: { objective: "", keyFacts: [], unresolvedQuestions: [], policyReferences: [] },
    contextTranscript: [],
  };
  await callWorker("save", conversation);
  return conversation;
}

export function saveLocalConversation(conversation: LocalConversation) {
  return callWorker<void>("save", { ...conversation, updatedAt: Date.now() });
}

export function renameLocalConversation(id: string, title: string) {
  return callWorker<void>("rename", { id, title });
}

export function deleteLocalConversation(id: string) {
  return callWorker<void>("delete", { id });
}
