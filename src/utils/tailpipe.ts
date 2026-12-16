/**
 * Pattern for the name of a Tailpipe table, partition, source or plugin, e.g. aws_cloudtrail_log,
 * aws_cloudtrail_log.prod or hub.tailpipe.io/plugins/turbot/aws@latest.
 * It allows no whitespace and no leading "-", so a name can never become a CLI flag.
 */
export const RESOURCE_NAME_PATTERN = "^[A-Za-z0-9_][A-Za-z0-9_.@/-]*$";

/**
 * Constructs the argument list for a Tailpipe CLI call. executeCommand runs it without a shell.
 * @param command The subcommand words (e.g. ['source', 'list'], ['table', 'show'])
 * @param options Output format, and the name of the resource to act on
 * @returns The program name followed by its arguments
 */
export function buildTailpipeCommand(command: string[], options: { output?: string; name?: string } = {}): string[] {
  const argv = ['tailpipe', ...command];

  // Add output format if specified
  if (options.output) {
    argv.push('--output', options.output);
  }

  // "--" ends flag parsing, so the CLI always reads the name as a name
  if (options.name) {
    argv.push('--', options.name);
  }

  return argv;
}

/**
 * Gets the environment variables for Tailpipe CLI execution
 * @returns Environment variables object
 */
export function getTailpipeEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    // Disable automatic update checking if needed
    TAILPIPE_UPDATE_CHECK: 'false',
  };
} 