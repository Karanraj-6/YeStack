import path from "node:path";
import mammoth from "mammoth";
import { PDFParse } from "pdf-parse";
import { NextResponse } from "next/server";
import { getConversation } from "@/lib/server/conversations";
import { chunkDocument, saveAttachment, type AttachmentChunk } from "@/lib/server/attachments";
import { getWorkspaceSession } from "@/lib/server/session";

export const maxDuration = 60;
const MAX_BYTES = 10 * 1024 * 1024;
const TEXT_EXTENSIONS = new Set([".pdf", ".docx", ".txt", ".md", ".markdown", ".csv", ".json"]);
const IMAGE_MIMES = new Map([[".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"], [".webp", "image/webp"]]);

function supportedMime(extension: string, mime: string) {
  if (extension === ".pdf") return mime === "application/pdf" || mime === "application/octet-stream";
  if (extension === ".docx") return mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || mime === "application/octet-stream";
  if ([".txt", ".md", ".markdown", ".csv", ".json"].includes(extension)) return mime.startsWith("text/") || mime === "application/json" || mime === "application/octet-stream";
  return IMAGE_MIMES.get(extension) === mime;
}

function validFileSignature(extension: string, bytes: Buffer) {
  if (extension === ".pdf") return bytes.subarray(0, 1_024).includes(Buffer.from("%PDF-"));
  if (extension === ".docx") return bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  if (extension === ".png") return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if ([".jpg", ".jpeg"].includes(extension)) return bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  if (extension === ".webp") return bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  return !bytes.includes(0);
}

async function extractDocument(extension: string, bytes: Buffer): Promise<{ text: string; chunks?: AttachmentChunk[] }> {
  if (extension === ".pdf") {
    const parser = new PDFParse({ data: bytes });
    try {
      const parsed = await parser.getText();
      let remaining = 300_000;
      const chunks: AttachmentChunk[] = [];
      for (const page of parsed.pages) {
        if (remaining <= 0) break;
        const text = page.text.slice(0, remaining);
        for (const chunk of chunkDocument(text)) {
          chunks.push({ ...chunk, index: chunks.length, source: `page ${page.num}` });
        }
        remaining -= text.length;
      }
      return { text: parsed.text.slice(0, 300_000), chunks };
    }
    finally { await parser.destroy(); }
  }
  if (extension === ".docx") return { text: (await mammoth.extractRawText({ buffer: bytes })).value };
  return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
}

export async function POST(request: Request) {
  try {
    const form = await request.formData();
    const file = form.get("file");
    const conversationId = form.get("conversationId");
    if (!(file instanceof File) || typeof conversationId !== "string") return NextResponse.json({ error: "Attach one file to a conversation." }, { status: 400 });
    if (file.size < 1 || file.size > MAX_BYTES) return NextResponse.json({ error: "Files must be between 1 byte and 10 MB." }, { status: 413 });
    const name = path.basename(file.name.replaceAll("\\", "/")).slice(0, 180);
    const extension = path.extname(name).toLowerCase();
    const mimeType = IMAGE_MIMES.get(extension) || file.type || "application/octet-stream";
    if (!TEXT_EXTENSIONS.has(extension) && !IMAGE_MIMES.has(extension)) return NextResponse.json({ error: "Supported attachments: PDF, DOCX, TXT, Markdown, CSV, JSON, PNG, JPG and WebP." }, { status: 415 });
    if (!supportedMime(extension, mimeType)) return NextResponse.json({ error: "The file extension and MIME type do not match." }, { status: 415 });
    const sessionId = await getWorkspaceSession();
    const conversation = await getConversation(sessionId, conversationId);
    if (!conversation) return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
    const bytes = Buffer.from(await file.arrayBuffer());
    if (!validFileSignature(extension, bytes)) return NextResponse.json({ error: "The uploaded file content does not match its file type." }, { status: 415 });
    const image = IMAGE_MIMES.has(extension);
    let chunks: AttachmentChunk[] = [];
    if (!image) {
      let extracted: { text: string; chunks?: AttachmentChunk[] };
      try { extracted = await extractDocument(extension, bytes); }
      catch { return NextResponse.json({ error: "Recon could not extract readable text from this file. Scanned PDFs need OCR, which is not enabled." }, { status: 422 }); }
      if (!extracted.text.trim()) return NextResponse.json({ error: "This file contains no extractable text." }, { status: 422 });
      chunks = extracted.chunks?.length
        ? extracted.chunks
        : chunkDocument(extracted.text.slice(0, 300_000)).map((chunk) => ({ ...chunk, source: `section ${chunk.index + 1}` }));
    }
    const saved = await saveAttachment({
      sessionId,
      conversationId,
      name,
      mimeType,
      kind: image ? "image" : "document",
      byteLength: bytes.byteLength,
      chunks,
    }, bytes);
    return NextResponse.json({ attachment: { id: saved._id.toString(), name: saved.name, mimeType: saved.mimeType, kind: saved.kind, size: saved.byteLength } }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not process this attachment." }, { status: 503 });
  }
}
