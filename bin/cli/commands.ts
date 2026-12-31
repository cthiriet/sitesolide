/**
 * The commands `sitesolide` knows, and what it says of one it does not:
 * its name first, then, for a command a release took away, what replaced
 * it. Judged before the configuration is read, so that a mistyped command
 * on a workstation where `init` never ran is not answered "missing
 * settings", and a removed one does not print the whole list without
 * saying what was wrong.
 *
 * Pure: returns values, touches nothing.
 */

/** Every command bin/sitesolide.ts runs, by the owner over SSH or with a token. */
export const COMMANDS: ReadonlySet<string> = new Set([
  "help",
  "version",
  "--version",
  "setup",
  "upgrade",
  "restore",
  "init",
  "login",
  "detect",
  "deploy",
  "status",
  "logs",
  "backups",
  "passkey",
  "secrets",
  "restart",
  "domain",
  "refresh",
  "remove",
  "rename",
  "disable",
  "enable",
  "run",
]);

/** A command a release took away, and what to run instead. */
const REMOVED_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  share: [
    "sitesolide share is gone: the owner gives and removes access in the dashboard, in the site's Access section",
    "guests and agent keys are both there, and those already given still work",
  ],
  people: [
    "sitesolide people is gone, with company sign-in: the owner alone signs in to the dashboard",
    "a guest opens one site with a password, given in the dashboard, in the site's Access section",
    "an agent or a CI deploys with a token the owner mints on the dashboard's Tokens page",
  ],
  machine: [
    "sitesolide machine is gone: sitesolide no longer orders a machine, nor edits a provider's firewall",
    "order a Debian 13 machine at its provider, then: sitesolide setup <user@host> --zone <dns.zone> --email <address>",
    "a machine it ordered is listed, resized and deleted at the provider, and so is its firewall",
  ],
};

/** What to say of a command, or null for one this release runs. */
export function commandRefusal(command: string): { message: string; details: string[]; removed: boolean } | null {
  if (command === "" || COMMANDS.has(command)) return null;
  const removed = Object.hasOwn(REMOVED_COMMANDS, command) ? REMOVED_COMMANDS[command]! : null;
  return {
    message: `unknown command: ${command}`,
    details: removed === null ? ["run sitesolide with no argument to list the commands"] : [...removed],
    removed: removed !== null,
  };
}

/**
 * `--api`, on any command but `init`, whose dashboard address it is: it
 * chose the API over SSH while a command could go either way. Refused by
 * name, for the scripts and the agents that learned it.
 */
export function apiOptionRefusal(command: string, arguments_: readonly string[]): { message: string; details: string[] } | null {
  if (command === "init" || !arguments_.includes("--api")) return null;
  return {
    message: "--api is gone: nothing was sent",
    details: ["deploy, status, logs, secrets and restart always go through the dashboard's API: run the same command without it"],
  };
}

/**
 * The options each command takes over the owner's SSH, and whether one
 * carries a value. The commands that read their own arguments (`passkey`,
 * `refresh`, `run`) are not here, nor those that go through the API
 * (API_COMMANDS in ./remote.ts).
 *
 * Anything else is refused before the machine is reached, rather than passed
 * over: `--dryrun` passed over is a `remove` that removes, on the one machine
 * there is. The token's path refuses the same way (REMOTE_OPTIONS in
 * ./remote.ts).
 */
const SSH_OPTIONS: Readonly<Record<string, Readonly<Record<string, boolean>>>> = {
  deploy: { "--dry-run": false, "--build": false, "--compare": false, "--force": false, "--yes": false, "--slug": true, "--adopt": false },
  backups: { "--dry-run": false },
  domain: { "--dry-run": false, "--activate": false, "--deactivate": false, "--force": false },
  remove: { "--dry-run": false, "--confirm": true },
  rename: { "--dry-run": false },
  disable: { "--dry-run": false },
  enable: { "--dry-run": false },
};

/** Every command takes this one: the output, read before here. */
const SSH_GLOBAL_OPTIONS = ["--json"];

/** The refusal of an option the command does not take over SSH, or null. */
export function sshOptionRefusal(command: string, arguments_: readonly string[]): { message: string; details: string[] } | null {
  if (!Object.hasOwn(SSH_OPTIONS, command)) return null;
  const known = SSH_OPTIONS[command]!;
  const rest = arguments_[0] === command ? arguments_.slice(1) : arguments_;
  for (let i = 0; i < rest.length; i++) {
    const option = rest[i]!;
    if (SSH_GLOBAL_OPTIONS.includes(option)) continue;
    if (Object.hasOwn(known, option)) {
      if (known[option]) i++;
      continue;
    }
    if (!option.startsWith("-")) continue;
    const takes = Object.keys(known);
    return {
      message: `${option}: not an option of sitesolide ${command}: nothing was changed`,
      details: [takes.length === 0 ? `sitesolide ${command} takes no option` : `sitesolide ${command} takes ${takes.join(", ")}`],
    };
  }
  return null;
}
