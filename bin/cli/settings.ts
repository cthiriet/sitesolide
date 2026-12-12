#!/usr/bin/env bun
/**
 * Prints the workstation's configuration in a form `bin/config.sh` evaluates.
 *
 * The scripts in `bin/` need the same settings as the CLI, and a second reader
 * written in shell would end up diverging from the first: it would have neither
 * tilde expansion nor the precedence of the environment over the file. They
 * call this one instead.
 *
 * An incomplete configuration is not refused here: it prints what it has, and
 * it is `bin/config.sh` that stops on what is missing, with the message that
 * names the setting. What is refused is a file that describes several
 * installations when none is named, `SITESOLIDE_ON` unset, or one that names
 * an installation the file lacks: the script would otherwise run against a
 * machine nobody chose. That refusal prints nothing on standard output and
 * exits non-zero, and bin/config.sh captures the output before evaluating
 * it, so that a script stops whole rather than half-configured. The CLI sets
 * `SITESOLIDE_ON` for every script it starts.
 */
import { homedir } from "node:os";
import { ConfigurationProblem, defaultPaths, deploymentAccount, expandHome, readConfigFile, type Config } from "./config";
import { sshOptions } from "./ssh";
import { tailnetOnlyFromConfig } from "./tailnet-only";
import { TAILNET_ONLY_SET } from "../../api/src/tailnet-only";


/** A value quoted for a shell: everything but the single quote, which is recomposed. */
function quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function settings(
  file: Partial<Config>,
  environment: Record<string, string | undefined>,
  home = homedir(),
): Record<string, string> {
  const defaults = defaultPaths(home, environment);
  const path = (raw: string | undefined | null, fallback: string): string =>
    raw === undefined || raw === null || raw === "" ? fallback : expandHome(raw, home);

  const zone = environment.SITESOLIDE_ZONE ?? file.zone ?? "";
  const server = environment.SITESOLIDE_SERVER ?? file.server ?? "";
  const output: Record<string, string> = {
    SITESOLIDE_SERVER: server,
    // The account that connects, hence the owner of the served files. It is
    // derived from the server: declared separately, it would end up naming
    // another one, and the deployed files would be unreadable to Caddy. No
    // prefix: nobody declares it, it never leaves a script of bin/.
    DEPLOY_USER: server === "" ? "" : deploymentAccount(server),
    SITESOLIDE_ZONE: zone,
    SITESOLIDE_EMAIL: environment.SITESOLIDE_EMAIL ?? file.email ?? "",
    // The Caddy placeholder that carries the slug in `*.<zone>`. Caddy counts
    // labels from the right: `blog.example.com` has `com` at 0, `example` at 1,
    // `blog` at 2. The slug is therefore at the rank of the zone's label count,
    // and a three-label zone puts it at 3.
    SLUG_LABEL: zone === "" ? "" : `{labels.${zone.split(".").length}}`,
    SITESOLIDE_VAULT: path(environment.SITESOLIDE_VAULT ?? file.vault, defaults.vault),
  };

  // The certificate authority of the zone, `staging` on a test installation:
  // the scripts' probes over HTTPS then accept a certificate no browser trusts.
  output.SITESOLIDE_ACME = environment.SITESOLIDE_ACME ?? file.acme ?? "";

  // The machine reached over its tailnet alone, `setup --tailnet-only`:
  // bin/deploy-caddy.sh writes it into /etc/caddy/sitesolide.env, which the
  // shared service, the monitor and the installer read. From the file alone,
  // as setup and upgrade read it: a variable left in a shell must not make
  // the machine certify on demand again, nor stop it doing so.
  output.SITESOLIDE_TAILNET_ONLY = tailnetOnlyFromConfig(file as Record<string, unknown>) ? TAILNET_ONLY_SET : "";

  // The contact address is optional: left empty, it makes the line disappear
  // from the door page rather than putting a stranger's address there.
  output.SITESOLIDE_CONTACT = environment.SITESOLIDE_CONTACT ?? file.contact ?? "";

  // The projects repository has no default: it only exists for those who have
  // one, and an invented value would look for projects in a missing directory.
  const sites = environment.SITESOLIDE_SITES_REPO ?? file.sites;
  if (sites !== undefined && sites !== null && sites !== "") output.SITESOLIDE_SITES_REPO = expandHome(sites, home);

  return output;
}

export function printSettings(values: Record<string, string>): string {
  return Object.entries(values)
    .map(([key, value]) => `${key}=${quote(value)}`)
    .join("\n");
}

if (import.meta.main) {
  // The options that share one connection between the scripts' ssh and rsync,
  // see ./ssh.ts; empty when it cannot be shared. Read here and not in
  // `settings`, which touches no disk: the socket's folder is made on the way.
  let file: Partial<Config>;
  try {
    file = readConfigFile();
  } catch (error) {
    if (!(error instanceof ConfigurationProblem)) throw error;
    console.error(`!! ${error.message}`);
    for (const detail of error.details) console.error(`   ${detail}`);
    process.exit(1);
  }
  console.log(printSettings({ ...settings(file, process.env), SITESOLIDE_SSH_OPTIONS: sshOptions().join(" ") }));
}
