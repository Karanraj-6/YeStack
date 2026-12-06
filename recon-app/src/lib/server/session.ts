import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";

const SESSION_COOKIE = "recon_workspace";

export async function getWorkspaceSession(): Promise<string> {
  const jar = await cookies();
  const existing = jar.get(SESSION_COOKIE)?.value;
  if (existing && /^[a-zA-Z0-9-]{20,80}$/.test(existing)) return existing;

  const sessionId = randomUUID();
  jar.set(SESSION_COOKIE, sessionId, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
  return sessionId;
}
