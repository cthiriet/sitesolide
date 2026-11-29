/**
 * The public addresses of the machine, which a project's own domain must
 * point to before `sitesolide domain --activate` switches it on.
 *
 * The SSH host alone is not enough: on a machine reached over the tailnet,
 * `server` is a MagicDNS name whose address is a tailnet one (100.64.0.0/10),
 * which no public domain ever resolves to, and every switch was refused
 * (measured on 29 November 2026). The project's preview name, under the zone's
 * wildcard record that setup points at the machine, gives its public address
 * whatever the SSH host is. Both count: an SSH host given as the public IP or
 * name still matches as before.
 */
export async function machineAddresses(
  sshHost: string,
  previewName: string,
  resolve: (name: string) => Promise<string[]>,
): Promise<Set<string>> {
  const found = new Set<string>();
  if (/^[\d.]+$/.test(sshHost)) found.add(sshHost);
  else for (const address of await resolve(sshHost)) found.add(address);
  for (const address of await resolve(previewName)) found.add(address);
  return found;
}
