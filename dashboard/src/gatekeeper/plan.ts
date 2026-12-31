/**
 * What the gatekeeper must do, decided before touching anything at all.
 *
 * Pure: what the machine carries comes in as text, a decision comes out. The
 * transaction executes only this plan, and every refusal is checked here
 * without a disk or Caddy.
 *
 * Three outcomes:
 *
 *   - `refusal`: nothing will be touched, and `message` says why;
 *   - `nothing`: the wanted state is already in place, `ok` answer with no reload;
 *   - `change`: the new manifest, and what must be done with the block.
 *
 * A site's general access lives in two files, and a switch changes
 * every one it must in the same plan:
 *
 *   /srv/sites/<slug>/sitesolide.json   `portal`
 *   /etc/caddy/sites/<slug>.caddy       the portal's guard, for Restricted
 *
 * The new block is generated exactly as `sitesolide deploy` generates it, by
 * the same `generateFragment` borrowed from bin/cli/fragment.ts: the
 * next deployment writes the same block, and nothing diverges.
 */
import { compareDirectives, sameDirectives } from "../../borrowed/comparison";
import { generateFragment, isEarlierGeneration } from "../../borrowed/fragment";
import { isProtected, readManifest, setPortal, validate, type Manifest } from "../../borrowed/manifest";
import { fragmentIsProtected } from "../../borrowed/portal";
import { targetOf, type Action, type GeneralAccess } from "./instance";
import { fixedRefusal, targetRefusal } from "./rules";

/** What the machine carries before the action: `null` for a missing file. */
export type Deployed = {
  manifest: string | null;
  block: string | null;
};

type BlockAction =
  | { kind: "write"; text: string }
  /** A static site that loses its door: `installerFragment` puts no block in place for it. */
  | { kind: "remove" }
  | { kind: "none" };

export type Plan =
  | { kind: "rejects"; message: string }
  | { kind: "nothing"; message: string; target: GeneralAccess }
  | {
      kind: "change";
      target: GeneralAccess;
      /** The new manifest. */
      manifest: string;
      block: BlockAction;
    };

export type Generator = (manifest: Manifest) => string | null;

export type PlanOptions = {
  /** Exists only for the tests: it lets the block-removal branch be tried out. */
  generate?: Generator;
};

function read(raw: string | null): Manifest | null {
  if (raw === null) return null;
  return readManifest(raw).manifest ?? null;
}

const ALREADY: Record<GeneralAccess, string> = {
  public: "already public",
  restricted: "already restricted",
};

export function planGeneral(slug: string, action: Action, deployed: Deployed, options: PlanOptions = {}): Plan {
  const generate = options.generate ?? generateFragment;
  const target = targetOf(action);

  const manifest = read(deployed.manifest);
  const fixed = fixedRefusal(slug, manifest);
  if (fixed !== null || manifest === null || deployed.manifest === null) {
    return { kind: "rejects", message: fixed ?? "no readable sitesolide.json on the server" };
  }

  // The block in service must be the one the current manifest generates. A
  // block touched up by hand carries a decision the manifest knows nothing
  // about, and rewriting it would erase it without anyone having seen it. The
  // directives alone count, as for `sitesolide deploy`: a changed comment is
  // not a touch-up. Nor is the same block as an earlier release generated it,
  // a protected site deployed before the identity headers: the generator's
  // own, which the new block replaces as `deploy` would.
  const expected = generate(manifest);
  if (expected === null && deployed.block !== null) {
    return {
      kind: "rejects",
      message: `/etc/caddy/sites/${slug}.caddy exists but sitesolide.json generates no block, fix it by hand first`,
    };
  }
  if (expected !== null && deployed.block === null) {
    return { kind: "rejects", message: `/etc/caddy/sites/${slug}.caddy is missing, redeploy the site first` };
  }
  if (
    expected !== null &&
    deployed.block !== null &&
    !sameDirectives(deployed.block, expected) &&
    !isEarlierGeneration(deployed.block, manifest)
  ) {
    const { lost, added } = compareDirectives(deployed.block, expected);
    return {
      kind: "rejects",
      message: `the Caddy block in service differs from what sitesolide.json generates (${lost.length} line(s) not generated, ${added.length} missing), redeploy the site first`,
    };
  }

  // Already in the wanted state: nothing to do, even for an action the rules
  // would refuse in the other direction. Taking away the door of a static site
  // that has none is not an error.
  if (isProtected(manifest) === (target === "restricted")) return { kind: "nothing", message: ALREADY[target], target };

  const refusal = targetRefusal(manifest, target);
  if (refusal !== null) return { kind: "rejects", message: refusal };

  // The rewritten text is re-read and judged again: it is the one that goes
  // onto the disk, and it must say exactly what `targetRefusal` judged on the
  // object. Only the field that changes is rewritten.
  const next = setPortal(deployed.manifest, target === "restricted");
  const newManifest = read(next);
  if (newManifest === null) return { kind: "rejects", message: "the rewritten sitesolide.json is unreadable" };
  const errors = validate(newManifest);
  if (errors.length > 0 || isProtected(newManifest) !== (target === "restricted")) {
    return { kind: "rejects", message: `the rewritten sitesolide.json is invalid: ${errors[0] ?? "portal"}` };
  }

  // The last lock: a manifest that asks for the door must generate a block
  // that carries it. The day `validate()` would admit a static site behind
  // the portal without the generator knowing how to close it, the gatekeeper
  // would write `portal: true` for a site served in the clear, the worst
  // possible state.
  const block = generate(newManifest);
  if (fragmentIsProtected(block ?? "") !== (target === "restricted")) {
    return {
      kind: "rejects",
      message:
        target === "restricted"
          ? "the generated Caddy block would not carry the portal guard"
          : "the generated Caddy block would still carry the portal guard",
    };
  }
  const blockAction: BlockAction = block !== null ? { kind: "write", text: block } : deployed.block !== null ? { kind: "remove" } : { kind: "none" };
  return { kind: "change", target, manifest: next, block: blockAction };
}

/**
 * The site's own domain when it is served, read from the deposited manifest:
 * its name, which the gatekeeper checks beside the preview. Null without one,
 * inactive, or a manifest that does not read.
 */
export function activeDomain(raw: string | null): string | null {
  const domain = read(raw)?.domain;
  return domain?.active === true && typeof domain.name === "string" ? domain.name : null;
}

/** What the machine carries, read as the dashboard reads it. */
export function portalState(deployed: Pick<Deployed, "manifest" | "block">): { requested: boolean; installed: boolean } {
  const manifest = read(deployed.manifest);
  return {
    requested: manifest !== null && isProtected(manifest),
    installed: deployed.block !== null && fragmentIsProtected(deployed.block),
  };
}
