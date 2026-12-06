import { NextResponse } from "next/server";
import { runPolicyOperation } from "@/lib/server/mcp/policy-operations";
import { getWorkspaceSession } from "@/lib/server/session";

type Context = { params: Promise<{ policyId: string }> };

export async function GET(request: Request, { params }: Context) {
  try {
    const { policyId } = await params;
    const versionId = new URL(request.url).searchParams.get("versionId");
    const sessionId = await getWorkspaceSession();
    const result = await runPolicyOperation(sessionId, "get", versionId ? { versionId } : { policyId });
    return NextResponse.json({ result });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load policy." }, { status: 502 });
  }
}
