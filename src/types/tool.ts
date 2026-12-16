import type { Tool as McpTool } from "@modelcontextprotocol/sdk/types.js";

// The SDK's Tool type no longer accepts keys it does not know, so a tool that carries its
// handler beside its schema needs its own type. The handler is never sent to a client.
export type Tool = McpTool & {
  handler?: (...args: any[]) => Promise<any>;
};
