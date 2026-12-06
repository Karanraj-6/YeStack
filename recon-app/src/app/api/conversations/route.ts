import { NextResponse } from "next/server";
import { createConversation, listConversations } from "@/lib/server/conversations";
import { getWorkspaceSession } from "@/lib/server/session";


export async function GET() {
  try {
    const sessionId = await getWorkspaceSession();
    return NextResponse.json({ conversations: await listConversations(sessionId) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load conversations." }, { status: 503 });
  }
}

export async function POST() {
  try {
    const sessionId = await getWorkspaceSession();
    const conversation = await createConversation(sessionId);
    return NextResponse.json({ conversation: { id: conversation._id.toString(), title: conversation.title, messages: [] } }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not create a conversation." }, { status: 503 });
  }
}
