/**
 * The workstation's configuration, so that the CLI works from any repository.
 *
 * `~/.config/sitesolide/config.json`, written by `sitesolide init` and
 * `sitesolide setup`, describes every installation this workstation drives,
 * each under its zone:
 *
 *   { "installations": {
 *       "example.com": { "server": "me@203.0.113.10",
 *                        "email": "me@example.com",
 *                        "token": "op://Vault/item/field" },
 *       "example.org": { "server": "deploy@203.0.113.20",
 *                        "email": "me@example.com" } } }
 *
 * **The key of an entry is its zone**, and an entry carries no `zone` of its
 * own: two places for one name would end up disagreeing, and one that does
 * is refused rather than settled. Every command aims at one installation,
 * named by `--on <zone>` or `SITESOLIDE_ON` (see chooseInstallation). With a
 * single one in the file, that one; with several and none named, the command
 * stops and lists them. **Never a default entry, never the first one**: a
 * command that guessed would deploy, lock or remove on the wrong machine.
 *
 * A file of the earlier, flat shape (`server`, `zone`, `email` at the top) is
 * read as one installation named by its `zone`, so that the day the CLI is
 * updated breaks nothing; the next write, `init` or `setup`, rewrites it in
 * this shape.
 *
 * **Nothing has a default value that names a machine.** The server, the zone
 * and the contact address have none: a ready-made value here would aim at the
 * machine of whoever wrote the file, and a `deploy` run without configuration
 * would land on it. They stay missing until `sitesolide init` has run, and the
 * CLI says so.
 *
 * **No token is ever written here.** An installation's `token` is a 1Password
 * secret reference, `op://...`, which the CLI resolves through the `op` CLI
 * at the moment a command needs it: see bin/cli/remote.ts, readRemote.
 *
 * Nothing the machine holds is kept here. Its secrets live in /etc/sitesolide,
 * its units and Caddy blocks are generated from each project's manifest at
 * deploy time: no copy of them waits on the workstation, in this repository or
 * in another one.
 *
 * What is private to the workstation sits beside this file, outside every
 * repository: `secrets/`, the vault, holding the values a project's build or
 * `sitesolide run` takes from whoever deploys, one folder per installation
 * (`secrets/<zone>/`) so that the same slug on two machines never borrows the
 * other's values. Outside git, no `git add` can publish them. A `terraform/`
 * folder may sit there too, from before 0.3, when Terraform created the
 * machine: nothing reads it any more, and it holds tokens and the machine's
 * address all the same.
 *
 * `SITESOLIDE_CONFIG_DIR` moves that whole folder elsewhere, which the tests
 * use to keep away from the real one: see `privateFolder`.
 *
 * The keys and the environment variable names are the interface between this
 * module and the shell scripts of `bin/`.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export type Config = {
  /** `user@host`, as ssh takes it. */
  server: string;
  /** The DNS zone served, of which every project gets a subdomain. */
  zone: string;
  /**
   * The address the certificate authority warns: certificate expiry, changed
   * terms, revocation. Let's Encrypt asks for one.
   */
  email: string;
  /**
   * The address to ask for an access code, shown to a visitor landing on a
   * closed preview. Optional: absent, the line disappears from the page, which
   * stays usable for whoever already has their code.
   */
  contact: string | null;
  /**
   * The credentials the workstation itself presents to reach production, an
   * API token a command-line tool sends for instance, read by `sitesolide run`.
   * Never a copy of what only the machine uses.
   */
  vault: string;
  /**
   * A repository holding the code of several projects, if there is one.
   *
   * The CLI does not need it: it runs from a project's directory, anywhere. It
   * only serves the checks that read every project at once, and its absence
   * skips them rather than failing them.
   */
  sites: string | null;
  /**
   * Who serves the zone's DNS, as setup was told with `--dns`. Only a
   * machine set up before records one: `manual`, removed, which setup and
   * upgrade refuse, or a provider since removed, which setup refuses
   * (bin/cli/dns/registry.ts). Absent means Cloudflare; setup reads
   * it again when run without `--dns`, so that a run never switches a
   * machine to another way of obtaining its certificates unasked.
   */
  dns?: string;
  /**
   * `staging`: the zone's certificates come from Let's Encrypt's staging
   * environment, whose limits a test never reaches and whose certificates no
   * browser trusts, as setup was told with `--acme staging`. Absent means
   * production. A test installation's alone.
   */
  acme?: string;
  /**
   * The networks ssh is open to, comma separated, as setup was told with
   * `--ssh-from`; absent, ssh is open to all unless `sshInterface` says
   * otherwise. See bin/cli/ssh-access.ts.
   */
  sshFrom?: string;
  /** The interfaces ssh is open on, `tailscale0` for a tailnet, as setup was told with `--ssh-interface`. */
  sshInterface?: string;
  /** The tag the machine joined its tailnet with, as setup was told with `--tailscale`. See bin/cli/tailscale.ts. */
  tailscale?: string;
  /**
   * `true`: the machine is reached over its tailnet alone, as setup was told
   * with `--tailnet-only`: the records at its tailnet addresses, the web's
   * ports on tailscale0 alone. See bin/cli/tailnet-only.ts.
   */
  tailnetOnly?: string;
  /**
   * The dashboard's address, when it is not `https://dashboard.<zone>`. The
   * one address the installation's token is sent to: see bin/cli/remote.ts.
   */
  api?: string;
  /**
   * The 1Password secret reference of the installation's token,
   * `op://<vault>/<item>/<field>`, never the token itself: see TOKEN_REFERENCE.
   */
  token?: string;
};

/** The one value of `acme` that changes anything. */
export const ACME_STAGING = "staging";

/** Whether the zone's certificates are staging's, which the workstation's own probes then accept unverified. */
export function acmeStaging(config: Pick<Config, "acme">): boolean {
  return config.acme === ACME_STAGING;
}

/** What `mergeConfig` requires, and only the user can know. */
const REQUIRED_SETTINGS = ["server", "zone", "email"] as const;

/**
 * The variable that moves the whole private folder elsewhere: the
 * configuration and the vault with it.
 *
 * The tests set it, so that nothing they run reads or writes the real
 * folder, and so does whoever keeps that folder somewhere else. It is not
 * how a second installation is driven any more: that one is an entry of the
 * same file, named with `--on` (see INSTALLATION_VARIABLE). One variable read
 * here, where every path of the CLI and of the scripts of bin/ comes from,
 * rather than an option each command would have to learn: a command that
 * forgot it would silently read the other folder.
 */
export const CONFIG_DIR_VARIABLE = "SITESOLIDE_CONFIG_DIR";

/**
 * The variable that names the installation a command aims at, the key of its
 * entry in the file: what `--on <zone>` sets, the option winning, and what
 * the CLI hands every script it starts, so that bin/config.sh reads the same
 * entry the command chose. A variable rather than an argument for the same
 * reason as CONFIG_DIR_VARIABLE: every reader of the file sees it, the
 * scripts' included, and none can forget to pass it on.
 */
export const INSTALLATION_VARIABLE = "SITESOLIDE_ON";

/** The option every command takes, anywhere on its line, to name the installation. */
export const INSTALLATION_OPTION = "--on";

/** What an installation's `token` starts with: a 1Password secret reference, resolved by `op read`. */
export const TOKEN_REFERENCE = "op://";

/** The folder of everything private to the workstation, beside the configuration file. */
export function privateFolder(home = homedir(), environment: Record<string, string | undefined> = process.env): string {
  const chosen = environment[CONFIG_DIR_VARIABLE];
  if (chosen !== undefined && chosen !== "") return expandHome(chosen, home);
  return join(home, ".config", "sitesolide");
}

/**
 * The default paths, outside every repository: the vault of a workstation
 * with no installation, or with a configuration of the flat shape, which
 * keeps the folder it always had so that nothing moves under it.
 */
export function defaultPaths(home = homedir(), environment: Record<string, string | undefined> = process.env): { vault: string } {
  return {
    vault: join(privateFolder(home, environment), "secrets"),
  };
}

/**
 * The default vault of an installation of the file's current shape: a folder
 * of its own under `secrets/`, named after its zone. The same slug deployed
 * on two machines would otherwise read one `<slug>.env` for both, and a build
 * aimed at one would carry the other's values.
 */
export function installationVault(zone: string, home = homedir(), environment: Record<string, string | undefined> = process.env): string {
  return join(defaultPaths(home, environment).vault, zone);
}

/** A problem with the configuration that stops the command: its message, and what to do about it. */
export class ConfigurationProblem extends Error {
  constructor(
    message: string,
    readonly details: string[],
  ) {
    super(message);
    this.name = "ConfigurationProblem";
  }
}

/**
 * The file as read, every installation under its name. `flat` is a file of
 * the earlier shape, one installation at the top, kept apart because its
 * default vault stays where it was and because the next write rewrites it.
 * A flat file that names no zone, as `login` once left one holding only the
 * dashboard's address, is one installation without a name, under "".
 */
export type ConfigDocument = {
  path: string;
  format: "absent" | "flat" | "installations";
  installations: Record<string, Record<string, unknown>>;
};

/** One installation, chosen: its name, the key of its entry, and its settings as written. */
export type Installation = { name: string | null; settings: Record<string, unknown>; flat: boolean };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads the file's contents, refusing a shape the CLI would have to guess about. */
export function parseConfigDocument(raw: unknown, path: string): ConfigDocument {
  if (!isObject(raw)) throw new ConfigurationProblem(`${path} does not hold a JSON object`, ["sitesolide init writes it again"]);
  if (raw.installations === undefined) {
    const { zone, ...rest } = raw;
    const name = typeof zone === "string" ? zone : "";
    return { path, format: "flat", installations: { [name]: rest } };
  }
  if (!isObject(raw.installations)) {
    throw new ConfigurationProblem(`installations in ${path} is not an object`, ["it maps each zone to its installation's settings: see docs/commands.md"]);
  }
  const installations: Record<string, Record<string, unknown>> = {};
  for (const [name, entry] of Object.entries(raw.installations)) {
    if (!isObject(entry) || name === "") {
      throw new ConfigurationProblem(`the installation ${JSON.stringify(name)} in ${path} is not a zone and its settings`, ["each key is a zone, each value an object of settings"]);
    }
    // The key is the zone. One written inside too is tolerated when it
    // says the same, and refused when it does not: which of the two the
    // scripts, the dashboard's address and the vault would follow is not a
    // question to answer by guessing.
    const { zone, ...settings } = entry;
    if (zone !== undefined && zone !== name) {
      throw new ConfigurationProblem(`the installation ${name} in ${path} names another zone: ${String(zone)}`, [
        "an entry's zone is its key: remove the zone field, or move the entry under the key of the zone it serves",
      ]);
    }
    installations[name] = settings;
  }
  return { path, format: "installations", installations };
}

/**
 * The configuration file, read synchronously: the tests and the scripts need
 * it without waiting, and the file is a few lines long. Its absence is an
 * empty document, the state of a workstation that has not run `sitesolide
 * init` yet.
 */
export function readConfigDocument(home = homedir(), environment: Record<string, string | undefined> = process.env): ConfigDocument {
  const path = configPath(home, environment);
  if (!existsSync(path)) return { path, format: "absent", installations: {} };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new ConfigurationProblem(`${path} is not valid JSON: ${(error as Error).message}`, ["fix it by hand, or write it again with sitesolide init"]);
  }
  return parseConfigDocument(raw, path);
}

/** The names a message lists: the file's installations, the unnamed one of a flat file shown as such. */
function names(document: ConfigDocument): string {
  const listed = Object.keys(document.installations).map((name) => (name === "" ? "(one with no zone)" : name));
  return listed.length === 0 ? "none" : listed.join(", ");
}

/**
 * The installation a command aims at, or null when the file describes none.
 *
 * The name comes from SITESOLIDE_ON, which `--on` sets on its way in. With
 * one installation in the file and none named, that one; with several and
 * none named, a stop that lists them: never the first, never a default,
 * whatever else the environment says. SITESOLIDE_SERVER and its siblings
 * keep winning over the entry's settings, the tests and the end-to-end suite
 * depend on it, but they do not choose the entry.
 *
 * A name the file does not hold stops too, unless SITESOLIDE_ZONE names the
 * same zone: the environment then describes that installation itself, which
 * is how setup and upgrade hand the scripts an installation the file does not
 * hold yet, a first setup's dry run, with no entry written.
 */
export function chooseInstallation(document: ConfigDocument, environment: Record<string, string | undefined> = process.env): Installation | null {
  const named = environment[INSTALLATION_VARIABLE] ?? "";
  const entries = Object.entries(document.installations);
  const flat = document.format === "flat";
  if (named !== "") {
    const entry = document.installations[named];
    if (entry !== undefined) return { name: named, settings: entry, flat };
    if (environment.SITESOLIDE_ZONE === named) return { name: named, settings: {}, flat: false };
    throw new ConfigurationProblem(`no installation named ${named} in ${document.path}`, [
      `the installations it describes: ${names(document)}`,
      `name one of them with ${INSTALLATION_OPTION} <zone> or ${INSTALLATION_VARIABLE}=<zone>; sitesolide init or setup adds another`,
    ]);
  }
  if (entries.length === 0) return null;
  if (entries.length === 1) {
    const [name, settings] = entries[0]!;
    return { name: name === "" ? null : name, settings, flat };
  }
  throw new ConfigurationProblem(`${document.path} describes several installations, and none was named: ${names(document)}`, [
    `name one on every command: ${INSTALLATION_OPTION} <zone>, or ${INSTALLATION_VARIABLE}=<zone> in the environment; the option wins`,
  ]);
}

/**
 * `--on <zone>` taken out of a command line, anywhere before `--`, which
 * hands what follows to the command `run` starts: the arguments without it,
 * and the name it gives, null when none. Taken out so that no command has to
 * learn it, and so that no option refusal of a command quotes it back.
 */
export function takeInstallationOption(arguments_: readonly string[]): { arguments: string[]; name: string | null } | { problem: string } {
  const separator = arguments_.indexOf("--");
  const own = separator === -1 ? [...arguments_] : arguments_.slice(0, separator);
  const rest = separator === -1 ? [] : arguments_.slice(separator);
  const kept: string[] = [];
  let name: string | null = null;
  for (let index = 0; index < own.length; index++) {
    const argument = own[index]!;
    if (argument !== INSTALLATION_OPTION) {
      kept.push(argument);
      continue;
    }
    const value = own[index + 1];
    if (value === undefined || value === "" || value.startsWith("-")) return { problem: `${INSTALLATION_OPTION} needs the zone of an installation of config.json` };
    if (name !== null && name !== value) return { problem: `${INSTALLATION_OPTION} given twice: ${name} and ${value}` };
    name = value;
    index++;
  }
  return { arguments: [...kept, ...rest], name };
}

/**
 * An installation's settings as the rest of the CLI reads them: its zone, the
 * key, and its vault when the entry names none, a folder of its own under
 * `secrets/` (installationVault). A flat file keeps `secrets/` itself.
 */
export function installationSettings(installation: Installation | null, home = homedir(), environment: Record<string, string | undefined> = process.env): Partial<Config> {
  if (installation === null) return {};
  const settings = { ...installation.settings } as Partial<Config>;
  if (installation.name !== null) settings.zone = installation.name;
  const vault = settings.vault;
  if ((vault === undefined || vault === "") && installation.name !== null && !installation.flat) settings.vault = installationVault(installation.name, home, environment);
  return settings;
}

/**
 * The settings of the installation the environment chooses, read
 * synchronously: an empty object when the file describes none, which is the
 * state of an install that has not run `sitesolide init` yet. Throws a
 * ConfigurationProblem when it cannot tell which one: see chooseInstallation.
 */
export function readConfigFile(home = homedir(), environment: Record<string, string | undefined> = process.env): Partial<Config> {
  return installationSettings(chooseInstallation(readConfigDocument(home, environment), environment), home, environment);
}

/**
 * The repository holding the code of several projects. `null` when there is
 * none, which is the ordinary case: the CLI runs from a project's directory,
 * and only needs this setting for the checks that read all of them together.
 */
export function projectsRepo(home = homedir()): string | null {
  // Several installations and none named: no repository, which only skips
  // the checks it serves. The commands that aim at a machine have stopped on
  // that already, and the tests that read it at load time must not.
  let file: Partial<Config> = {};
  try {
    file = readConfigFile(home);
  } catch (error) {
    if (!(error instanceof ConfigurationProblem)) throw error;
  }
  const raw = process.env.SITESOLIDE_SITES_REPO ?? file.sites ?? null;
  if (raw === null || raw === "") return null;
  return expandHome(raw, home);
}

/**
 * The account that connects to the machine, taken from `server`.
 *
 * It owns `/srv/sites/<slug>` and the files a deployment puts there: the
 * service runs as `site-<slug>`, and must therefore not be able to rewrite what
 * Caddy serves for it. Deriving it avoids declaring it twice, which would end
 * up naming two different accounts.
 */
export function deploymentAccount(server: string): string {
  const separator = server.indexOf("@");
  return separator === -1 ? server : server.slice(0, separator);
}

/**
 * The dashboard's address, derived from the configured zone. No default: a
 * ready-made value would send a user towards someone else's dashboard.
 */
export function dashboardAddress(zone: string): string {
  return `https://dashboard.${zone}`;
}

export function configPath(home = homedir(), environment: Record<string, string | undefined> = process.env): string {
  return join(privateFolder(home, environment), "config.json");
}

/** The settings `init` writes only when they are given or already set. */
export const OPTIONAL_SETTINGS = ["contact", "vault", "sites", "api", "dns", "acme", "token"] as const;

/**
 * What setup alone writes, with options of its own that check their values,
 * and what every other writer carries over as it is: `init` run again must
 * not drop the restriction on ssh, or the next setup would open it to all,
 * nor the tailnet-only mode, or it would open the web's ports to all.
 */
const SETUP_SETTINGS = ["sshFrom", "sshInterface", "tailscale", "tailnetOnly"] as const;

/**
 * The file `sitesolide init` writes, and `sitesolide setup` too: the three
 * settings that name the machine, then each optional one given now or already
 * in the file. A file that stays silent about a path lets the defaults play,
 * and therefore never lies; the flag and the key carry the same name, so that
 * what is typed is what lands in the file. `previous` is the file as read:
 * what it already sets is carried over, and a key not among the settings is
 * left out.
 */
export function composeConfig(
  required: { server: string; zone: string; email: string },
  given: Partial<Record<(typeof OPTIONAL_SETTINGS)[number], string>>,
  previous: Record<string, unknown>,
): Record<string, string> {
  const config: Record<string, string> = { ...required };
  for (const key of OPTIONAL_SETTINGS) {
    const value = given[key] ?? previous[key];
    if (typeof value === "string" && value !== "") config[key] = value;
  }
  for (const key of SETUP_SETTINGS) {
    const value = previous[key];
    if (typeof value === "string" && value !== "") config[key] = value;
  }
  return config;
}

/**
 * Writes the configuration at `path`, its folder made if missing. The folder
 * is the owner's alone, 0700, and the file 0600: the folder holds `secrets/`
 * and names the machine, and the umask would leave both readable by every
 * account of the workstation. Set again on each write, which closes what an
 * earlier release left open.
 */
export function writeConfigFile(path: string, config: Record<string, unknown>): void {
  const folder = dirname(path);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o700);
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

/**
 * The entry a writer starts from for this zone: the file's entry of that
 * name, or, in a flat file, its settings when they are that zone's or name
 * none, which the write then carries into the entry.
 */
export function installationEntry(document: ConfigDocument, zone: string): Record<string, unknown> {
  const entry = document.installations[zone];
  if (entry !== undefined) return { ...entry };
  if (document.format === "flat" && document.installations[""] !== undefined) return { ...document.installations[""] };
  return {};
}

/**
 * Writes the entry of one installation, every other entry left as it was,
 * in the file's current shape: a flat file is rewritten as `installations`,
 * its own installation carried under its zone. The entry is written without
 * a `zone`, which its key says.
 */
export function writeInstallation(document: ConfigDocument, zone: string, entry: Record<string, unknown>): void {
  const installations: Record<string, Record<string, unknown>> = {};
  for (const [name, settings] of Object.entries(document.installations)) {
    // A flat file's unnamed installation was carried into this entry by
    // installationEntry: written under no name, it would be a second one.
    if (name !== "") installations[name] = settings;
  }
  const { zone: _ignored, ...settings } = entry;
  installations[zone] = settings;
  writeConfigFile(document.path, { installations });
}

/** `~/Code/x` and `$HOME/Code/x` mean the same thing once written here. */
export function expandHome(path: string, home = homedir()): string {
  if (path === "~") return home;
  if (path.startsWith("~/")) return join(home, path.slice(2));
  return resolve(path);
}

/** What the CLI throws when the configuration is missing, with what repairs it. */
export class IncompleteConfig extends Error {
  constructor(readonly missing: readonly string[]) {
    super(
      `incomplete configuration: ${missing.join(", ")}\n` +
        `declare them with "sitesolide init", which writes ${configPath()}`,
    );
    this.name = "IncompleteConfig";
  }
}

/**
 * Merges the three sources, from least to most authoritative: the defaults, the
 * file, the environment. `SITESOLIDE_SERVER` keeps the precedence it already
 * has in the scripts under `bin/`, so that a test against another machine is
 * set up the same way everywhere.
 *
 * Throws if the server, the zone or the contact address is missing: going on
 * without them would amount to guessing a machine.
 */
export function mergeConfig(file: Partial<Config> | null, environment: Record<string, string | undefined>, home = homedir()): Config {
  const defaults = defaultPaths(home, environment);
  const adopted = file ?? {};

  const required: Record<(typeof REQUIRED_SETTINGS)[number], string | undefined> = {
    server: environment.SITESOLIDE_SERVER ?? adopted.server,
    zone: environment.SITESOLIDE_ZONE ?? adopted.zone,
    email: environment.SITESOLIDE_EMAIL ?? adopted.email,
  };

  const missing = REQUIRED_SETTINGS.filter((name) => required[name] === undefined || required[name] === "");
  if (missing.length > 0) throw new IncompleteConfig(missing);

  const sites = environment.SITESOLIDE_SITES_REPO ?? adopted.sites ?? null;
  const contact = environment.SITESOLIDE_CONTACT ?? adopted.contact ?? null;
  const acme = environment.SITESOLIDE_ACME ?? adopted.acme;
  return {
    ...(acme === ACME_STAGING ? { acme } : {}),
    server: required.server as string,
    zone: required.zone as string,
    email: required.email as string,
    contact: contact === null || contact === "" ? null : contact,
    vault: expandHome(environment.SITESOLIDE_VAULT ?? adopted.vault ?? defaults.vault, home),
    sites: sites === null || sites === "" ? null : expandHome(sites, home),
  };
}

/**
 * The configuration of the installation the environment chooses. Its absence
 * is not an error in itself: the environment may suffice. Throws a
 * ConfigurationProblem when the file describes several and none is named.
 */
export async function readConfig(home = homedir()): Promise<Config> {
  return mergeConfig(readConfigFile(home, process.env), process.env, home);
}
