import type { Tool } from "../types/tool.js";
import { logger } from "../services/logger.js";
import { executeCommand, formatCommandError } from "../utils/command.js";
import { buildTailpipeCommand, getTailpipeEnv, RESOURCE_NAME_PATTERN } from "../utils/tailpipe.js";
import { formatCommand, validateAndFormat } from "../utils/format.js";

export const tool: Tool = {
  name: "tailpipe_source_show",
  description: "Get detailed information about a specific Tailpipe data source, including its configuration and plugin details.",
  inputSchema: {
    type: "object",
    properties: {
      name: {
        type: "string",
        pattern: RESOURCE_NAME_PATTERN,
        description: "Name of the source to show details for"
      }
    },
    required: ["name"],
    additionalProperties: false
  },
  handler: async (args: { name: string }) => {
    logger.debug('Executing source_show tool');
    const cmd = buildTailpipeCommand(['source', 'show'], { output: 'json', name: args.name });
    
    try {
      const output = executeCommand(cmd, { env: getTailpipeEnv() });
      return validateAndFormat(output, formatCommand(cmd), 'source');
    } catch (error) {
      logger.error('Failed to execute source_show tool:', error instanceof Error ? error.message : String(error));
      return formatCommandError(error, formatCommand(cmd));
    }
  }
}; 