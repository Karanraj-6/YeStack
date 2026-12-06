import { NextResponse } from "next/server";
import { z } from "zod";
import { listMcpConnections, saveMcpConnection } from "@/lib/server/mcp/connections";
import { validateRemoteMcpUrl } from "@/lib/server/mcp/safe-url";
import { getWorkspaceSession } from "@/lib/server/session";


const SaveSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(2).max(80),
  url: z.string().url().max(2048),
  enabled: z.boolean().default(true),
}).strict();

export async function GET() {
  try {
    const sessionId = await getWorkspaceSession();
    return NextResponse.json({ connections: await listMcpConnections(sessionId) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load MCP connections." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  try {
    const sessionId = await getWorkspaceSession();
    const body = SaveSchema.parse(await request.json());
    const url = await validateRemoteMcpUrl(body.url);
    const connection = await saveMcpConnection({
      sessionId,
      ...(body.id ? { id: body.id } : {}),
      name: body.name,
      url: url.toString(),
      enabled: body.enabled,
    });
    return NextResponse.json({ connection }, { status: body.id ? 200 : 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not save the MCP connection.";
    return NextResponse.json({ error: message }, { status: error instanceof z.ZodError ? 400 : 400 });
  }
}
