import { lookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";

export async function validateRemoteMcpUrl(rawUrl: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Enter a valid MCP server URL.");
  }
  if (url.protocol !== "https:") throw new Error("Remote MCP connections must use HTTPS.");
  if (url.username || url.password) throw new Error("Put credentials in the authentication field, not in the URL.");
  if (url.port && url.port !== "443") throw new Error("Custom ports are not supported for remote MCP URLs.");
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw new Error("Local and private network MCP hosts are not allowed.");
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new Error("The MCP host could not be resolved.");
  }
  if (!addresses.length) throw new Error("The MCP host did not resolve to a public address.");
  for (const { address } of addresses) {
    const parsed = ipaddr.parse(address);
    if (parsed.range() !== "unicast") {
      throw new Error("MCP URLs must resolve only to public IP addresses.");
    }
  }
  return url;
}
