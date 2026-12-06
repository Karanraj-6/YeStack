import { NextResponse } from "next/server";
import { removeMcpConnection, setMcpConnectionEnabled } from "@/lib/server/mcp/connections";
import { getWorkspaceSession } from "@/lib/server/session";

type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: Context) {
  try {
    const sessionId = await getWorkspaceSession();
    const { id } = await params;
    const body = await request.json() as { enabled?: unknown };
    if (typeof body.enabled !== "boolean") return NextResponse.json({ error: "enabled must be a boolean." }, { status: 400 });
    const changed = await setMcpConnectionEnabled(sessionId, id, body.enabled);
    return changed ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Connection not found." }, { status: 404 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not update connection." }, { status: 503 });
  }
}

export async function DELETE(_request: Request, { params }: Context) {
  try {
    const sessionId = await getWorkspaceSession();
    const { id } = await params;
    const removed = await removeMcpConnection(sessionId, id);
    return removed ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Connection not found." }, { status: 404 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not remove connection." }, { status: 503 });
  }
}
