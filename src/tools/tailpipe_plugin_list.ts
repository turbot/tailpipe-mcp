import type { Tool } from "../types/tool.js";
import { logger } from "../services/logger.js";
import { executeCommand, formatCommandError } from "../utils/command.js";
import { buildTailpipeCommand, getTailpipeEnv } from "../utils/tailpipe.js";
import { formatCommand, formatListResult } from "../utils/format.js";

interface Plugin {
  Name: string;
  Partitions: string[] | null;
  Version: string;
}

function parsePlugins(output: string): Plugin[] {
  const rawPlugins = JSON.parse(output);
  if (!Array.isArray(rawPlugins)) {
    throw new Error('Expected array output from Tailpipe CLI');
  }

  return rawPlugins.map(plugin => ({
    Name: plugin.Name || '',
    Partitions: Array.isArray(plugin.Partitions) ? plugin.Partitions : null,
    Version: plugin.Version || ''
  }));
}

export const tool: Tool = {
  name: "tailpipe_plugin_list",
  description: `List all installed Tailpipe plugins with their versions and associated partitions.`,
  inputSchema: {
    type: "object",
    properties: {},
    additionalProperties: false
  },
  handler: async () => {
    logger.debug('Executing plugin_list tool');
    const cmd = buildTailpipeCommand(['plugin', 'list'], { output: 'json' });
    
    try {
      const output = executeCommand(cmd, { env: getTailpipeEnv() });
      const plugins = parsePlugins(output);
      return formatListResult(plugins, 'plugins', formatCommand(cmd));
    } catch (error) {
      logger.error('Failed to execute plugin_list tool:', error instanceof Error ? error.message : String(error));
      return formatCommandError(error, formatCommand(cmd));
    }
  }
}; 