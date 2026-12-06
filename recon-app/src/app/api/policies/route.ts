import { NextResponse } from "next/server";
import { z } from "zod";
import { runPolicyOperation } from "@/lib/server/mcp/policy-operations";
import { getWorkspaceSession } from "@/lib/server/session";

export const maxDuration = 60;

const PolicyActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("add"),
    title: z.string().trim().min(3).max(180),
    category: z.string().trim().min(2).max(80),
    description: z.string().trim().min(8).max(1200),
    content: z.string().max(250_000).optional(),
    fileName: z.string().max(255).optional(),
    mimeType: z.string().max(150).optional(),
    fileBase64: z.string().max(14_000_000).optional(),
    policyId: z.string().optional(),
  }).strict().refine((body) => Boolean(body.content?.trim()) !== Boolean(body.fileBase64), { message: "Provide either policy text or one supported document." }),
  z.object({
    action: z.literal("publish"),
    versionId: z.string().min(1),
    reviewer: z.string().trim().min(2).max(120),
    notes: z.string().max(1000).optional(),
  }).strict(),
  z.object({
    action: z.literal("status"),
    policyId: z.string().min(1),
    status: z.enum(["active", "inactive", "archived"]),
    reviewer: z.string().trim().min(2).max(120),
    notes: z.string().max(1000).optional(),
  }).strict(),
]);

export async function GET(request: Request) {
  try {
    const status = new URL(request.url).searchParams.get("status") || "all";
    const validated = z.enum(["all", "draft", "active", "inactive", "archived"]).parse(status);
    const sessionId = await getWorkspaceSession();
    const result = await runPolicyOperation(sessionId, "list", { status: validated, limit: 100 });
    return NextResponse.json({ result });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not retrieve policies." }, { status: 502 });
  }
}

export async function POST(request: Request) {
  try {
    const body = PolicyActionSchema.parse(await request.json());
    const sessionId = await getWorkspaceSession();
    const { action, ...args } = body;
    const result = await runPolicyOperation(sessionId, action, args);
    return NextResponse.json({ result });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not update the policy." }, { status: error instanceof z.ZodError ? 400 : 502 });
  }
}
