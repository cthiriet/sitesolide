/**
 * What a command needs to take a DNS provider's credentials and call its
 * API: the credentials' fields and where they are read from, the failure a
 * call ends with, and the scrubbing of every secret from what is printed.
 *
 * A credential is never part of a message, an URL or an argument. Each
 * secret the program reads is scrubbed from every line it prints.
 */

/**
 * Why a call failed, in a shape a program can show: `error` is a code
 * bin/cli/hints.ts explains, `message` a sentence, `details` the lines under
 * it, `wait` the seconds a rate limit asks for.
 */
export type Failure = { error: string; message: string; details?: string[]; wait?: number };

export function isFailure(value: object): value is Failure {
  return "error" in value && "message" in value;
}

/** Time, injected so that tests neither wait nor depend on the wall clock. */
export type Clock = { now: () => number; sleep: (milliseconds: number) => Promise<void> };

export const realClock: Clock = { now: () => Date.now(), sleep: (milliseconds) => Bun.sleep(milliseconds) };

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** One value a provider needs to be reached: a token, a key and its secret, a project. */
export type CredentialField = {
  /** The environment variable the provider's own tools read it from: `CLOUDFLARE_API_TOKEN`. */
  variable: string;
  /** As a person says it, for a prompt: `API token`. */
  label: string;
  /**
   * Never printed, never an option, typed at a prompt that does not echo,
   * and scrubbed from every line the command prints.
   */
  secret: boolean;
  /** What it is made of: a value that does not match is refused before anything leaves, and is not repeated. */
  shape: RegExp;
  /** Absent, it is not asked for: a session token, a value with a default. */
  optional?: boolean;
};

/** The values a provider is opened with, by variable. */
export type Credentials = Readonly<Record<string, string>>;

/** Thrown by a provider: `failure.error` is one of FAILURE_CODES. */
export class ProviderError extends Error {
  constructor(readonly failure: Failure) {
    super(failure.message);
  }
}

/**
 * The API's address: the default, or the variable's for a local fake. The
 * credentials only leave over https, or over http to the loopback, and the
 * address carries nothing but an origin and a path.
 */
export function apiAddress(environment: Record<string, string | undefined>, variable: string, fallback: string): string {
  const raw = environment[variable]?.trim() || fallback;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ProviderError({ error: "provider-endpoint", message: `${variable} is not an address` });
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new ProviderError({ error: "provider-endpoint", message: `${variable}: credentials only leave over https, or over http to the loopback` });
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new ProviderError({ error: "provider-endpoint", message: `${variable} carries more than an address` });
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** What reading credentials needs to know of whoever takes them: a DNS provider (bin/cli/dns/dns.ts). */
export type CredentialSource = {
  /** As a person writes it: `Cloudflare`. */
  title: string;
  credentials: readonly CredentialField[];
  /** For a provider that takes its credentials in several forms: the variables of each, the first one asked for. */
  alternatives?: readonly (readonly string[])[];
  /** Where those credentials are made, one line each. */
  credentialHelp: string[];
};

/** The secret values of a set of credentials: what is scrubbed from every line. */
export function secretValues(entry: CredentialSource, credentials: Credentials): string[] {
  const secret = new Set(entry.credentials.filter((field) => field.secret).map((field) => field.variable));
  return Object.entries(credentials)
    .filter(([variable, value]) => value !== "" && (secret.has(variable) || !entry.credentials.some((field) => field.variable === variable)))
    .map(([, value]) => value);
}

function required(entry: CredentialSource): CredentialField[] {
  return entry.credentials.filter((field) => field.optional !== true);
}

/** What the environment holds of a provider's credentials, the empty ones left out. */
export function fromEnvironment(entry: CredentialSource, environment: Record<string, string | undefined>): Record<string, string> {
  const found: Record<string, string> = {};
  for (const field of entry.credentials) {
    const value = environment[field.variable]?.trim();
    if (value !== undefined && value !== "") found[field.variable] = value;
  }
  return found;
}

/**
 * The fields a set of credentials lacks: the required ones, and, for a
 * provider that takes them in several forms, the rest of the first form
 * when none is whole.
 */
export function missingFields(entry: CredentialSource, credentials: Credentials): CredentialField[] {
  const has = (variable: string): boolean => (credentials[variable] ?? "") !== "";
  const missing = required(entry).filter((field) => !has(field.variable));
  const forms = entry.alternatives ?? [];
  if (forms.length === 0 || forms.some((form) => form.every(has))) return missing;
  return [...missing, ...entry.credentials.filter((field) => forms[0]!.includes(field.variable) && !has(field.variable))];
}

/** What a prompt asks for when nothing is found: the required fields, then the first form's. */
export function fieldsToAsk(entry: CredentialSource): CredentialField[] {
  return missingFields(entry, {});
}

/**
 * Standard input, read: a single secret alone on its line for a provider
 * that needs one value, `VARIABLE=value` lines otherwise, as an environment
 * file holds them. A line naming a variable the provider does not read is
 * refused without being repeated, it may be a secret pasted in the wrong
 * place.
 */
export function parseStdinCredentials(entry: CredentialSource, text: string): Record<string, string> | Failure {
  const lines = text.split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("#"));
  const fields = fieldsToAsk(entry);
  const assignments = lines.every((line) => /^(export\s+)?[A-Z][A-Z0-9_]*=/.test(line));
  if (!assignments) {
    if (fields.length === 1 && lines.length === 1) return { [fields[0]!.variable]: lines[0]! };
    if (lines.length === 0) return {};
    return {
      error: "no-provider-token",
      message: `what standard input holds is not ${entry.title} credentials`,
      details: [`one VARIABLE=value line each: ${entry.credentials.map((field) => field.variable).join(", ")}`, ...entry.credentialHelp],
    };
  }
  const found: Record<string, string> = {};
  for (const line of lines) {
    const bare = line.replace(/^export\s+/, "");
    const equal = bare.indexOf("=");
    const variable = bare.slice(0, equal);
    const value = bare.slice(equal + 1).trim().replace(/^(["'])(.*)\1$/, "$2");
    if (!entry.credentials.some((field) => field.variable === variable)) {
      return {
        error: "no-provider-token",
        message: `standard input names a variable ${entry.title} does not read`,
        details: [`the variables read: ${entry.credentials.map((field) => field.variable).join(", ")}`],
      };
    }
    if (value !== "") found[variable] = value;
  }
  return found;
}

/**
 * The text, with every known secret replaced before it is printed. Values
 * shorter than eight characters are not scrubbed: they are no token, and
 * replacing them would mangle every line.
 */
export function scrubSecrets(text: string, secrets: readonly string[]): string {
  // The longest first: a secret that holds a shorter one would otherwise
  // keep its remainder once the shorter one is replaced.
  return [...secrets].sort((a, b) => b.length - a.length).reduce((done, secret) => {
    if (secret.length < 8) return done;
    // A secret with a line break or a quote, a service account's key, is
    // escaped inside a JSON event: both spellings are scrubbed.
    const escaped = JSON.stringify(secret).slice(1, -1);
    return done.split(secret).join("[token]").split(escaped).join("[token]");
  }, text);
}
