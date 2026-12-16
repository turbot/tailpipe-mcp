import type { Tool } from "../types/tool.js";
import { logger } from "../services/logger.js";
import { executeCommand, formatCommandError } from "../utils/command.js";
import { buildTailpipeCommand, getTailpipeEnv, RESOURCE_NAME_PATTERN } from "../utils/tailpipe.js";
import { formatCommand, validateAndFormat } from "../utils/format.js";

export const tool: Tool = {
  name: "tailpipe_partition_show",
  description: "Get detailed information about a specific Tailpipe partition, including its configuration and statistics.",
  inputSchema: {
    type: "object",
    properties: {
      name: { 
        type: "string",
        pattern: RESOURCE_NAME_PATTERN,
        description: "Name of the partition to show details for"
      }
    },
    required: ["name"],
    additionalProperties: false
  },
  handler: async (args: { name: string }) => {
    logger.debug('Executing partition_show tool');
    const cmd = buildTailpipeCommand(['partition', 'show'], { output: 'json', name: args.name });
    
    try {
      const output = executeCommand(cmd, { env: getTailpipeEnv() });
      return validateAndFormat(output, formatCommand(cmd), 'partition');
    } catch (error) {
      logger.error('Failed to execute partition_show tool:', error instanceof Error ? error.message : String(error));
      return formatCommandError(error, formatCommand(cmd));
    }
  }
}; 