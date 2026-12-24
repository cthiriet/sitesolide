import { describe, expect, test } from "bun:test";
import { isDeniedAddress, parseRange, unreachableResolvers } from "../cli/private-ranges";
import { validate, type Manifest } from "../cli/manifest";

const APP: Manifest = { slug: "budget", port: 3022, start: "/usr/local/bin/bun run server.ts" };

describe("the private ranges", () => {
  test("a range reads with its prefix, its address the network's own", () => {
    expect(parseRange("10.0.1.0/24")).not.toBeNull();
    expect(parseRange("fd12:3456::/48")).not.toBeNull();
    expect(parseRange("::/0")).not.toBeNull();
    for (const text of ["10.0.1.0", "10.0.1.1/24", "10.0.1.0/33", "fd12::/129", "010.0.0.0/8", "10.0.0.256/32", "10.0.0.0/08", "1:2:3:4:5:6:7:8:9/128", "fd12:::/48", "10.0.0.0/8 any", "", 10]) {
      expect({ text, read: parseRange(text) }).toEqual({ text, read: null });
    }
  });

  test("the metadata service, the loopback, private and link-local addresses are denied; a public resolver is not", () => {
    for (const address of ["169.254.169.254", "169.254.169.253", "10.0.0.2", "172.31.0.2", "192.168.1.1", "100.100.100.100", "127.0.0.1", "0.0.0.0", "fd00:ec2::254", "fe80::1", "::1", "224.0.0.251"]) {
      expect({ address, denied: isDeniedAddress(address) }).toEqual({ address, denied: true });
    }
    for (const address of ["185.12.64.1", "8.8.8.8", "168.63.129.16", "2a01:4ff:ff00::add:1", "2001:4860:4860::8888"]) {
      expect({ address, denied: isDeniedAddress(address) }).toEqual({ address, denied: false });
    }
  });

  test("the resolvers an install cannot reach, systemd-resolved's stub excepted", () => {
    expect(unreachableResolvers("nameserver 127.0.0.53\noptions edns0 trust-ad\nsearch .\n")).toEqual([]);
    expect(unreachableResolvers("# a provider's public resolvers\nnameserver 185.12.64.1\nnameserver 2a01:4ff:ff00::add:2\n")).toEqual([]);
    expect(unreachableResolvers("nameserver 169.254.169.254\n")).toEqual(["169.254.169.254"]);
    expect(unreachableResolvers("search ec2.internal\nnameserver 10.0.0.2\nnameserver 8.8.8.8\n")).toEqual(["10.0.0.2"]);
    expect(unreachableResolvers("  nameserver\tfe80::1%eth0\n")).toEqual(["fe80::1"]);
    expect(unreachableResolvers("nameserver 127.0.0.1\n")).toEqual(["127.0.0.1"]);
    expect(unreachableResolvers("")).toEqual([]);
  });

  test("an outbound app may open a private range again", () => {
    expect(validate({ ...APP, network: "outbound", privateNetworks: ["10.0.1.0/24", "192.168.0.0/16", "fd12:3456::/48"] })).toEqual([]);
  });

  test("never link-local, the loopback, a public range, nor AWS's IPv6 metadata address", () => {
    for (const range of ["169.254.0.0/16", "169.254.169.254/32", "127.0.0.0/8", "0.0.0.0/0", "8.8.8.0/24", "fe80::/10", "fc00::/7", "fd00:ec2::/32", "::/0", "10.0.0.0/7"]) {
      const errors = validate({ ...APP, network: "outbound", privateNetworks: [range] });
      expect({ range, refused: errors.some((error) => error.startsWith("privateNetworks:")) }).toEqual({ range, refused: true });
    }
  });

  test("needs network outbound, an app, a list, and each range once", () => {
    expect(validate({ ...APP, privateNetworks: ["10.0.1.0/24"] })).toContainEqual(expect.stringContaining('privateNetworks: needs "network": "outbound"'));
    expect(validate({ slug: "notes", publicDir: "dist", network: "outbound", privateNetworks: ["10.0.1.0/24"] })).toContainEqual(
      expect.stringContaining("privateNetworks: without `start`"),
    );
    expect(validate({ ...APP, network: "outbound", privateNetworks: [] })).toContainEqual(expect.stringContaining("privateNetworks: a non-empty list"));
    expect(validate({ ...APP, network: "outbound", privateNetworks: "10.0.1.0/24" as unknown as string[] })).toContainEqual(
      expect.stringContaining("privateNetworks: a non-empty list"),
    );
    expect(validate({ ...APP, network: "outbound", privateNetworks: ["10.0.1.0/24", "10.0.1.0/24"] })).toContainEqual(expect.stringContaining("listed twice"));
    expect(validate({ ...APP, network: "outbound", privateNetworks: ["10.0.1.1/24"] })).toContainEqual(expect.stringContaining("the network's own"));
  });
});
