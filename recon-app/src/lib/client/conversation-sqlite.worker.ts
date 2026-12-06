import sqlite3InitModule, { type Sqlite3Static } from "@sqlite.org/sqlite-wasm";
import type { LocalConversation } from "./conversation-store";

type WorkerScope = {
  addEventListener(type: "message", handler: (event: MessageEvent<{ id: number; method: string; payload?: unknown }>) => void): void;
  postMessage(message: unknown): void;
};

type Database = InstanceType<Sqlite3Static["oo1"]["OpfsDb"]>;
const scope = self as unknown as WorkerScope;
let database: Database | undefined;
let startupError: string | undefined;

function parseConversationState(value: string) {
  return JSON.parse(value) as Omit<LocalConversation, "messages">;
}

function saveConversation(conversation: LocalConversation) {
  if (!database) throw new Error(startupError || "Local SQLite is not ready.");
  database.exec("BEGIN IMMEDIATE");
  try {
    database.exec({
      sql: `INSERT INTO conversations (id, title, created_at, updated_at, state_json)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET title=excluded.title, updated_at=excluded.updated_at, state_json=excluded.state_json`,
      bind: [conversation.id, conversation.title, conversation.createdAt, conversation.updatedAt, JSON.stringify({
        summary: conversation.summary,
        workingMemory: conversation.workingMemory,
        contextTranscript: conversation.contextTranscript,
      })],
    });
    database.exec({ sql: "DELETE FROM messages WHERE conversation_id = ?", bind: [conversation.id] });
    conversation.messages.forEach((message, position) => {
      database?.exec({
        sql: "INSERT INTO messages (conversation_id, id, position, role, content, created_at, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
        bind: [conversation.id, message.id, position, message.role, message.content, message.createdAt, JSON.stringify(message)],
      });
    });
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function handleRequest(method: string, payload: unknown) {
  if (!database) throw new Error(startupError || "Local SQLite is not ready.");
  const args = (payload || {}) as Record<string, unknown>;
  if (method === "list") {
    return database.selectObjects("SELECT id, title, updated_at AS updatedAt FROM conversations ORDER BY updated_at DESC")
      .map((row) => ({ id: String(row.id), title: String(row.title), updatedAt: Number(row.updatedAt) }));
  }
  if (method === "get") {
    const id = String(args.id || "");
    const rows = database.selectObjects("SELECT id, title, created_at AS createdAt, updated_at AS updatedAt, state_json AS stateJson FROM conversations WHERE id = ?", [id]);
    const row = rows[0];
    if (!row) return null;
    const messages = database.selectObjects("SELECT payload_json AS payloadJson FROM messages WHERE conversation_id = ? ORDER BY position ASC", [id])
      .map((message) => JSON.parse(String(message.payloadJson)) as LocalConversation["messages"][number]);
    return {
      ...parseConversationState(String(row.stateJson)),
      id: String(row.id),
      title: String(row.title),
      createdAt: Number(row.createdAt),
      updatedAt: Number(row.updatedAt),
      messages,
    } satisfies LocalConversation;
  }
  if (method === "save") {
    saveConversation(payload as LocalConversation);
    return true;
  }
  if (method === "rename") {
    const id = String(args.id || "");
    const title = String(args.title || "").trim();
    if (!title || title.length > 100) throw new Error("Conversation title must be 1 to 100 characters.");
    database.exec({ sql: "UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?", bind: [title, Date.now(), id] });
    return true;
  }
  if (method === "delete") {
    database.exec({ sql: "DELETE FROM conversations WHERE id = ?", bind: [String(args.id || "")] });
    return true;
  }
  throw new Error(`Unknown local SQLite operation: ${method}`);
}

void (async () => {
  try {
    const sqlite3 = await sqlite3InitModule();
    database = new sqlite3.oo1.OpfsDb("/recon-conversations.sqlite3");
    database.exec("PRAGMA foreign_keys = ON");
    database.exec(`CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      state_json TEXT NOT NULL
    )`);
    database.exec(`CREATE TABLE IF NOT EXISTS messages (
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      position INTEGER NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      PRIMARY KEY (conversation_id, id)
    )`);
    database.exec("CREATE INDEX IF NOT EXISTS idx_messages_conversation_position ON messages(conversation_id, position)");
    scope.postMessage({ kind: "ready", version: sqlite3.version.libVersion, persistent: true });
  } catch (error) {
    startupError = error instanceof Error ? error.message : "Could not initialize local SQLite storage.";
    scope.postMessage({ kind: "ready", error: `${startupError} Check that this browser supports OPFS and the website allows cross-origin isolation.` });
  }

  scope.addEventListener("message", (event) => {
    const { id, method, payload } = event.data;
    try {
      scope.postMessage({ id, kind: "result", value: handleRequest(method, payload) });
    } catch (error) {
      scope.postMessage({ id, kind: "error", error: error instanceof Error ? error.message : "Local SQLite request failed." });
    }
  });
})();
