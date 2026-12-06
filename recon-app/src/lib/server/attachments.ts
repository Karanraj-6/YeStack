import { randomUUID } from "node:crypto";

export type AttachmentChunk = { index: number; text: string; source?: string };
export type AttachmentRecord = {
  _id: string;
  sessionId: string;
  conversationId: string;
  fileId: string;
  name: string;
  mimeType: string;
  kind: "document" | "image";
  byteLength: number;
  chunks: AttachmentChunk[];
  createdAt: number;
};

const globalState = globalThis as typeof globalThis & {
  reconAttachments?: Map<string, AttachmentRecord>;
  reconAttachmentBytes?: Map<string, Buffer>;
};
const attachments = globalState.reconAttachments ??= new Map<string, AttachmentRecord>();
const attachmentBytes = globalState.reconAttachmentBytes ??= new Map<string, Buffer>();

export async function saveAttachment(input: {
  sessionId: string;
  conversationId: string;
  name: string;
  mimeType: string;
  kind: AttachmentRecord["kind"];
  byteLength: number;
  chunks: AttachmentChunk[];
}, bytes: Buffer) {
  const id = randomUUID();
  const safeName = input.name.replace(/[^a-zA-Z0-9._ -]/g, "_").slice(0, 120) || "attachment";
  const record: AttachmentRecord = { ...input, name: safeName, _id: id, fileId: id, createdAt: Date.now() };
  attachments.set(id, record);
  attachmentBytes.set(id, Buffer.from(bytes));
  return record;
}

export async function getAttachments(sessionId: string, conversationId: string, ids?: string[]) {
  const selected = new Set(ids || []);
  return [...attachments.values()]
    .filter((file) => file.sessionId === sessionId && file.conversationId === conversationId && (!ids || selected.has(file._id)))
    .sort((left, right) => left.createdAt - right.createdAt);
}

export async function getAttachment(sessionId: string, id: string) {
  const file = attachments.get(id);
  return file?.sessionId === sessionId ? file : null;
}

export async function readAttachmentBytes(file: AttachmentRecord) {
  const bytes = attachmentBytes.get(file._id);
  if (!bytes) throw new Error("The uploaded file is no longer available in this app session.");
  return Buffer.from(bytes);
}

export async function retrieveAttachmentContext(sessionId: string, conversationId: string, ids: string[], queryText: string) {
  const selected = await getAttachments(sessionId, conversationId, ids);
  const terms = [...new Set((queryText.toLowerCase().match(/[a-z0-9]{3,}/g) || []).filter((term) => !["the", "and", "for", "with", "that", "this", "from", "what", "about", "file", "document"].includes(term)))];
  const ranked = selected.flatMap((file) => file.chunks.map((chunk) => ({ file, chunk, score: terms.reduce((score, term) => score + (chunk.text.toLowerCase().includes(term) ? 1 : 0), 0) })))
    .sort((left, right) => right.score - left.score || left.file.createdAt - right.file.createdAt)
    .slice(0, 6);
  return ranked.map(({ file, chunk }) => {
    const source = chunk.source || `section ${chunk.index + 1}`;
    return `[fileId=${file._id}; ${file.name} / ${source}]\n${chunk.text}`;
  }).join("\n\n---\n\n");
}

export async function readAttachmentText(sessionId: string, conversationId: string, id: string, maximumCharacters = 24_000) {
  const file = attachments.get(id);
  if (!file || file.sessionId !== sessionId || file.conversationId !== conversationId || file.kind !== "document") return null;
  const content = file.chunks.map((chunk) => `[${chunk.source || `section ${chunk.index + 1}`} ]\n${chunk.text}`).join("\n\n");
  return { file, content: content.slice(0, maximumCharacters), truncated: content.length > maximumCharacters };
}

export async function getImageDataUrl(sessionId: string, conversationId: string, ids: string[]) {
  const images = await getAttachments(sessionId, conversationId, ids);
  return Promise.all(images.filter((file) => file.kind === "image").map(async (file) => {
    const bytes = await readAttachmentBytes(file);
    return { id: file._id, name: file.name, mimeType: file.mimeType, url: `data:${file.mimeType};base64,${bytes.toString("base64")}` };
  }));
}

export async function deleteAttachment(sessionId: string, conversationId: string, id: string) {
  const file = attachments.get(id);
  if (!file || file.sessionId !== sessionId || file.conversationId !== conversationId) return false;
  attachments.delete(id);
  attachmentBytes.delete(id);
  return true;
}

export async function deleteAttachmentsForConversation(sessionId: string, conversationId: string) {
  for (const file of await getAttachments(sessionId, conversationId)) {
    attachments.delete(file._id);
    attachmentBytes.delete(file._id);
  }
}

export function chunkDocument(text: string, size = 1_200, overlap = 180): AttachmentChunk[] {
  const clean = text.replace(/\u0000/g, "").trim();
  const chunks: AttachmentChunk[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(clean.length, start + size);
    if (end < clean.length) {
      const boundary = clean.lastIndexOf(" ", end);
      if (boundary > start + size * 0.65) end = boundary;
    }
    chunks.push({ index: chunks.length, text: clean.slice(start, end) });
    if (end >= clean.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return chunks;
}
