import { NextResponse } from "next/server";
import { getMcpConnection, recordMcpConnectionTest } from "@/lib/server/mcp/connections";
import { connectAndDiscover } from "@/lib/server/mcp/client";
import { getWorkspaceSession } from "@/lib/server/session";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Context) {
  const sessionId = await getWorkspaceSession();
  const { id } = await params;
  const found = await getMcpConnection(sessionId, id);
  if (!found) return NextResponse.json({ error: "Connection not found." }, { status: 404 });
  let discovered: Awaited<ReturnType<typeof connectAndDiscover>> | undefined;
  try {
    discovered = await connectAndDiscover(found.config, request.signal);
    const tools = discovered.tools.map(({ name, title, description, readOnly, inputSchema }) => ({ name, title, description, readOnly, inputSchema }));
    await recordMcpConnectionTest(sessionId, id, tools);
    return NextResponse.json({ ok: true, tools });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not connect to the MCP server.";
    await recordMcpConnectionTest(sessionId, id, [], message);
    return NextResponse.json({ error: message }, { status: 502 });
  } finally {
    await discovered?.client.close().catch(() => undefined);
    await discovered?.transport.close().catch(() => undefined);
  }
}
