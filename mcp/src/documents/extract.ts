import { createHash } from "node:crypto";
import { extname } from "node:path";
import mammoth from "mammoth";
import type { AddPolicyInput } from "../schemas.js";

const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const MAX_EXTRACTED_CHARACTERS = 1_000_000;

const mimeByExtension: Record<string, { mimeType: string; aliases: string[] }> = {
  ".pdf": { mimeType: "application/pdf", aliases: ["application/pdf"] },
  ".docx": {
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    aliases: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/octet-stream"],
  },
  ".txt": { mimeType: "text/plain", aliases: ["text/plain", "application/octet-stream"] },
  ".md": { mimeType: "text/markdown", aliases: ["text/markdown", "text/x-markdown", "text/plain", "application/octet-stream"] },
  ".markdown": { mimeType: "text/markdown", aliases: ["text/markdown", "text/x-markdown", "text/plain", "application/octet-stream"] },
};

export type PreparedPolicyInput = {
  title: string;
  category: string;
  description: string;
  content: string;
  policyId?: string;
  extractionStatus: "complete" | "failed";
  extractionError?: string;
  sourceFile?: {
    fileName: string;
    mimeType: string;
    bytes: Buffer;
    sha256: string;
  };
};

function extractPdf(buffer: Buffer): Promise<string> {
  process.env.PDF2JSON_DISABLE_LOGS = "1";
  return import("pdf2json").then(({ default: PDFParser }) => new Promise((resolve, reject) => {
    const parser = new PDFParser(null, true);
    parser.once("pdfParser_dataReady", () => {
      const text = parser.getRawTextContent();
      parser.destroy();
      resolve(text);
    });
    parser.once("pdfParser_dataError", (error) => {
      parser.destroy();
      reject(error instanceof Error ? error : error.parserError);
    });
    try {
      parser.parseBuffer(buffer, 0);
    } catch (error) {
      parser.destroy();
      reject(error);
    }
  }));
}

function decodeBase64(value: string) {
  const dataUrl = value.match(/^data:([^;,]+)?;base64,([\s\S]+)$/i);
  const encoded = (dataUrl?.[2] || value).replace(/\s/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw new Error("fileBase64 must contain valid base64 data.");
  const bytes = Buffer.from(encoded, "base64");
  if (!bytes.length || bytes.toString("base64").replace(/=+$/, "") !== encoded.replace(/=+$/, "")) {
    throw new Error("fileBase64 is empty or invalid.");
  }
  if (bytes.byteLength > MAX_DOCUMENT_BYTES) throw new Error("Documents must be 10 MB or smaller.");
  return { bytes, dataUrlMimeType: dataUrl?.[1]?.toLowerCase() };
}

async function extractByType(extension: string, bytes: Buffer) {
  if (extension === ".pdf") {
    if (bytes.indexOf("%PDF-") < 0) throw new Error("The file does not have a valid PDF header.");
    return extractPdf(bytes);
  }
  if (extension === ".docx") {
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error("The file does not look like a DOCX document.");
    const result = await mammoth.extractRawText({ buffer: bytes });
    return result.value;
  }
  const text = bytes.toString("utf8");
  if (text.includes("\u0000")) throw new Error("The text file contains binary data.");
  return text;
}

export async function preparePolicyInput(input: AddPolicyInput): Promise<PreparedPolicyInput> {
  if (input.content !== undefined) {
    return {
      title: input.title,
      category: input.category,
      description: input.description,
      content: input.content,
      policyId: input.policyId,
      extractionStatus: "complete",
    };
  }

  if (!input.fileBase64 || !input.fileName) throw new Error("Provide policy content or a supported document file.");
  const extension = extname(input.fileName).toLowerCase();
  const type = mimeByExtension[extension];
  if (!type) throw new Error("Supported document types are PDF, DOCX, TXT, and Markdown.");

  const { bytes, dataUrlMimeType } = decodeBase64(input.fileBase64);
  const providedMimeType = (input.mimeType || dataUrlMimeType || type.mimeType).toLowerCase();
  if (!type.aliases.includes(providedMimeType)) {
    throw new Error(`The MIME type does not match ${extension}.`);
  }

  const fileName = input.fileName.replace(/[\\/]/g, "_").slice(-255);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  let content = "";
  let extractionStatus: "complete" | "failed" = "complete";
  let extractionError: string | undefined;
  try {
    content = (await extractByType(extension, bytes)).trim();
    if (!content) {
      throw new Error(extension === ".pdf"
        ? "No selectable text was found. Scanned PDFs need OCR, which is not enabled."
        : "No readable text was found in the document.");
    }
    if (content.length > MAX_EXTRACTED_CHARACTERS) {
      throw new Error("Extracted text exceeds the 1 MB text limit; the original file was retained for review.");
    }
  } catch (error) {
    extractionStatus = "failed";
    extractionError = error instanceof Error ? error.message : "Document text extraction failed.";
    content = "";
  }

  return {
    title: input.title,
    category: input.category,
    description: input.description,
    content,
    policyId: input.policyId,
    extractionStatus,
    extractionError,
    sourceFile: { fileName, mimeType: type.mimeType, bytes, sha256 },
  };
}
