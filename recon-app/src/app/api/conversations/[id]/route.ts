import { NextResponse } from "next/server";
import { deleteConversation, getConversation, updateConversation } from "@/lib/server/conversations";
import { deleteAttachmentsForConversation } from "@/lib/server/attachments";
import { getWorkspaceSession } from "@/lib/server/session";


type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Context) {
  try {
    const sessionId = await getWorkspaceSession();
    const { id } = await params;
    const conversation = await getConversation(sessionId, id);
    if (!conversation) return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
    return NextResponse.json({
      conversation: {
        id: conversation._id.toString(),
        title: conversation.title,
        messages: conversation.messages,
        updatedAt: conversation.updatedAt,
      },
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load conversation." }, { status: 503 });
  }
}

export async function PATCH(request: Request, { params }: Context) {
  try {
    const sessionId = await getWorkspaceSession();
    const { id } = await params;
    const body = await request.json() as { title?: unknown };
    if (typeof body.title !== "string" || !body.title.trim() || body.title.length > 100) {
      return NextResponse.json({ error: "Title must be 1 to 100 characters." }, { status: 400 });
    }
    const changed = await updateConversation(sessionId, id, { title: body.title.trim() });
    return changed ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not update conversation." }, { status: 503 });
  }
}

export async function DELETE(_request: Request, { params }: Context) {
  try {
    const sessionId = await getWorkspaceSession();
    const { id } = await params;
    await deleteAttachmentsForConversation(sessionId, id);
    const deleted = await deleteConversation(sessionId, id);
    return deleted ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not delete conversation." }, { status: 503 });
  }
}
