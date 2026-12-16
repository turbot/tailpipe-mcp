import type { Tool } from "../types/tool.js";
import { logger } from "../services/logger.js";
import { executeCommand, formatCommandError } from "../utils/command.js";
import { buildTailpipeCommand, getTailpipeEnv, RESOURCE_NAME_PATTERN } from "../utils/tailpipe.js";
import { formatCommand, validateAndFormat } from "../utils/format.js";

export const tool: Tool = {
  name: "tailpipe_table_show",
  description: `Get detailed information about a specific Tailpipe table, including its schema, column definitions, data types, and descriptions.`,
  inputSchema: {
    type: "object",
    properties: {
      name: {
        type: "string",
        pattern: RESOURCE_NAME_PATTERN,
        description: "Name of the table to show details for"
      }
    },
    required: ["name"],
    additionalProperties: false
  },
  handler: async (args: { name: string }) => {
    logger.debug('Executing table_show tool');
    const cmd = buildTailpipeCommand(['table', 'show'], { output: 'json', name: args.name });
    
    try {
      const output = executeCommand(cmd, { env: getTailpipeEnv() });
      return validateAndFormat(output, formatCommand(cmd), 'table');
    } catch (error) {
      logger.error('Failed to execute table_show tool:', error instanceof Error ? error.message : String(error));
      return formatCommandError(error, formatCommand(cmd));
    }
  }
}; 