#!/usr/bin/env bun
/**
 * The status an address answers with, for the scripts that check the sites
 * after a change: 000 when nothing answers, as curl writes it.
 *
 *   bun bin/probe.ts <url>
 *
 * Bun rather than the workstation's curl: the dashboard and the portal take
 * the hybrid X25519MLKEM768 alone, which macOS's own curl does not speak. It
 * read 000 there, and a healthy Caddyfile was restored.
 *
 * SITESOLIDE_ACME=staging accepts the certificate unverified: a test
 * installation's come from an authority no store trusts, and the probe carries
 * nothing secret. A redirect is an answer, and is not followed.
 */
export async function probe(url: string, unverified: boolean, timeoutMs = 15_000): Promise<string> {
  try {
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      tls: { rejectUnauthorized: !unverified },
    });
    return String(response.status);
  } catch {
    return "000";
  }
}

if (import.meta.main) {
  const url = process.argv[2];
  if (url === undefined) {
    console.error("usage: probe.ts <url>");
    process.exit(2);
  }
  process.stdout.write(await probe(url, process.env.SITESOLIDE_ACME === "staging"));
  // The body is not read: leave rather than wait for it.
  process.exit(0);
}
