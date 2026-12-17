import type { Tool } from "@modelcontextprotocol/sdk/types.js";

export interface DatabaseConnection {
  path: string;
  source: string;
  status: string;
}

/**
 * Centralized function for stringifying MCP responses without indentation.
 * A bigint, however deeply nested (a list of BIGINT, a struct field), is written as a number when it fits
 * the safe integer range and as a string otherwise, so JSON.stringify does not throw on it.
 * @param data The data to stringify
 * @returns Stringified data without indentation
 */
export function stringifyResponse(data: unknown): string {
  return JSON.stringify(data, (_key, value) => {
    if (typeof value === 'bigint') {
      return value <= Number.MAX_SAFE_INTEGER && value >= Number.MIN_SAFE_INTEGER ? Number(value) : value.toString();
    }
    return value;
  });
}

/**
 * Formats an argument list for debug output and error messages.
 * An argument with characters other than letters, digits and _ . / : = @ % + , - is shown in double quotes.
 */
export function formatCommand(argv: string[]): string {
  return argv.map(arg => /^[\w./:=@%+,-]+$/.test(arg) ? arg : JSON.stringify(arg)).join(' ');
}

export function validateAndFormat(output: string, cmd: string, resourceType: string) {
  // Just validate it's valid JSON
  const details = JSON.parse(output);
  
  return {
    content: [{
      type: "text",
      text: stringifyResponse({
        [resourceType]: details,
        debug: {
          command: cmd
        }
      })
    }]
  };
}

/**
 * Formats a list result with debug information in a consistent way
 * @param data The data to format (e.g. plugins, tables, partitions)
 * @param key The key to use in the response object (e.g. "plugins", "tables", "partitions")
 * @param cmd The command that was executed
 * @returns A formatted tool response
 */
export function formatListResult<T>(data: T[], key: string, cmd: string): Promise<{
  content: Array<{
    type: string;
    text: string;
  }>;
}> {
  return Promise.resolve({
    content: [{
      type: "text",
      text: stringifyResponse({
        [key]: data,
        debug: {
          command: cmd
        }
      })
    }]
  });
} 