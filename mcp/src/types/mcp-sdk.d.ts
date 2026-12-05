declare module "@modelcontextprotocol/sdk/server/mcp.js" {
  export class McpServer {
    constructor(info: { name: string; version: string });
    registerTool(
      name: string,
      config: { title?: string; description?: string; inputSchema: Record<string, unknown> },
      handler: (input: any) => Promise<any>,
    ): void;
    connect(transport: unknown): Promise<void>;
    close(): Promise<void>;
  }
}

declare module "@modelcontextprotocol/sdk/server/stdio.js" {
  export class StdioServerTransport {
    constructor();
  }
}

declare module "@modelcontextprotocol/sdk/server/streamableHttp.js" {
  import type { IncomingMessage, ServerResponse } from "node:http";

  export class StreamableHTTPServerTransport {
    constructor(options?: { sessionIdGenerator?: (() => string) | undefined; enableJsonResponse?: boolean });
    handleRequest(request: IncomingMessage, response: ServerResponse, parsedBody?: unknown): Promise<void>;
  }
}
