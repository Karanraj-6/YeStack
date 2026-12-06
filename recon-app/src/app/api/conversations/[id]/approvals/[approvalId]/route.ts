import { NextResponse } from "next/server";
import { resolvePendingApproval } from "@/lib/server/conversations";
import { getWorkspaceSession } from "@/lib/server/session";

type Context = { params: Promise<{ id: string; approvalId: string }> };

export async function POST(request: Request, { params }: Context) {
  try {
    const body = await request.json() as { approved?: unknown };
    if (typeof body.approved !== "boolean") return NextResponse.json({ error: "approved must be a boolean." }, { status: 400 });
    const sessionId = await getWorkspaceSession();
    const { id, approvalId } = await params;
    const updated = await resolvePendingApproval(sessionId, id, approvalId, body.approved);
    return updated
      ? NextResponse.json({ ok: true })
      : NextResponse.json({ error: "That tool approval is no longer pending." }, { status: 409 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not record the tool approval." }, { status: 503 });
  }
}
