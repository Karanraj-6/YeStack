import { NextResponse } from "next/server";
import { deleteAttachment, getAttachment, readAttachmentBytes } from "@/lib/server/attachments";
import { getWorkspaceSession } from "@/lib/server/session";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Context) {
  try {
    const sessionId = await getWorkspaceSession();
    const { id } = await params;
    const file = await getAttachment(sessionId, id);
    if (!file || file.kind !== "image") return NextResponse.json({ error: "Image attachment not found." }, { status: 404 });
    const bytes = await readAttachmentBytes(file);
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": file.mimeType,
        "Content-Length": String(file.byteLength),
        "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load this image." }, { status: 503 });
  }
}

export async function DELETE(request: Request, { params }: Context) {
  const conversationId = new URL(request.url).searchParams.get("conversationId");
  if (!conversationId) return NextResponse.json({ error: "conversationId is required." }, { status: 400 });
  try {
    const sessionId = await getWorkspaceSession();
    const { id } = await params;
    const removed = await deleteAttachment(sessionId, conversationId, id);
    return removed ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Attachment not found." }, { status: 404 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not remove attachment." }, { status: 503 });
  }
}
