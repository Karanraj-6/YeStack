import { NextResponse } from "next/server";
import { getWorkspaceSession } from "@/lib/server/session";

export async function GET() {
  try {
    await getWorkspaceSession();
    return NextResponse.json({ ready: true }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not initialize the workspace session." }, { status: 503 });
  }
}
