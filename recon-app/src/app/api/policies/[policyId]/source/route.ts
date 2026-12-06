import { NextResponse } from "next/server";
import { runPolicyOperation } from "@/lib/server/mcp/policy-operations";
import { getWorkspaceSession } from "@/lib/server/session";

type Context = { params: Promise<{ policyId: string }> };

export async function GET(request: Request, { params }: Context) {
  try {
    const { policyId } = await params;
    const versionId = new URL(request.url).searchParams.get("versionId");
    const sessionId = await getWorkspaceSession();
    const policy = await runPolicyOperation(sessionId, "get", versionId ? { versionId } : { policyId }) as Record<string, unknown>;
    if (typeof policy.content !== "string") return NextResponse.json({ error: "The policy source contains no extracted text." }, { status: 404 });
    const title = typeof policy.title === "string" ? policy.title : "Company policy";
    const version = typeof policy.version === "number" ? `Version ${policy.version}` : "Version unavailable";
    return new Response(`${title} - ${version}\nPolicy ID: ${String(policy.policyId || policyId)}\nVersion ID: ${String(policy.versionId || versionId || "unknown")}\n\n${policy.content}`, {
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load policy source." }, { status: 502 });
  }
}
