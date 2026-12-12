/**
 * The configuration file a test lays in a temporary folder, in the one shape
 * the CLI reads: one installation, written as the entry of its zone. The
 * settings come with their `zone`, the way a test describes one machine.
 */
export function configFile({ zone, ...settings }: { zone: string } & Record<string, unknown>): string {
  return `${JSON.stringify({ installations: { [zone]: settings } })}\n`;
}
