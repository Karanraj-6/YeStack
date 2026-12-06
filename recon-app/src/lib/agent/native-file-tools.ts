import { z } from "zod";
import { getAttachments, readAttachmentText, retrieveAttachmentContext } from "@/lib/server/attachments";

const SearchInput = z.object({ query: z.string().trim().min(2).max(500) }).strict();
const ReadInput = z.object({ fileId: z.string().min(1), query: z.string().trim().min(2).max(500).optional() }).strict();

export type NativeFileTool = {
  id: string;
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: true;
  approvalRequired: false;
  source: "native";
};

function nativeResult(isError: boolean, structuredContent: Record<string, unknown>) {
  return { isError, structuredContent, content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }] };
}

export function createNativeFileTools(hasAttachments: boolean): NativeFileTool[] {
  if (!hasAttachments) return [];
  return [
    {
      id: "recon_native_search_uploaded_files",
      name: "search_uploaded_files",
      title: "Search conversation files",
      description: "Find relevant passages in documents attached to this conversation. Use this when the user asks about an uploaded file or when its full text is not already present in context.",
      inputSchema: { type: "object", properties: { query: { type: "string", minLength: 2, maxLength: 500, description: "Terms or question to search in the attached files." } }, required: ["query"], additionalProperties: false },
      readOnly: true,
      approvalRequired: false,
      source: "native",
    },
    {
      id: "recon_native_read_uploaded_file",
      name: "read_uploaded_file",
      title: "Read an uploaded file",
      description: "Read the extracted text from a document attached to this conversation. Use the fileId returned by search_uploaded_files. The content is capped at 24,000 characters to keep context bounded.",
      inputSchema: { type: "object", properties: { fileId: { type: "string", minLength: 1, description: "Attachment identifier returned by search_uploaded_files." }, query: { type: "string", minLength: 2, maxLength: 500, description: "Optional search question; omit to read the document from the beginning." } }, required: ["fileId"], additionalProperties: false },
      readOnly: true,
      approvalRequired: false,
      source: "native",
    },
  ];
}

export async function executeNativeFileTool(input: {
  id: string;
  args: unknown;
  sessionId: string;
  conversationId: string;
}) {
  if (input.id === "recon_native_search_uploaded_files") {
    const { query } = SearchInput.parse(input.args);
    const files = await getAttachments(input.sessionId, input.conversationId);
    const excerpts = await retrieveAttachmentContext(input.sessionId, input.conversationId, files.map((file) => file._id.toString()), query);
    return nativeResult(false, { query, excerpts: excerpts || "No matching passages were found in this conversation's attached documents." });
  }
  if (input.id === "recon_native_read_uploaded_file") {
    const { fileId, query } = ReadInput.parse(input.args);
    const document = await readAttachmentText(input.sessionId, input.conversationId, fileId);
    if (!document) return nativeResult(true, { error: "That document is not attached to this conversation." });
    const content = query
      ? await retrieveAttachmentContext(input.sessionId, input.conversationId, [fileId], query)
      : document.content;
    return nativeResult(false, {
        fileId,
        name: document.file.name,
        content,
        ...(document.truncated && !query ? { truncated: true, note: "The file exceeds the 24,000 character read limit. Search within it for a relevant section." } : {}),
      });
  }
  return nativeResult(true, { error: "The native file tool is not available." });
}
