/**
 * Preloaded before every test of bin/ (bunfig.toml): no test reads the
 * configuration of the workstation it runs on.
 *
 * The tests name their machine through the environment, a fake one. A real
 * configuration file under the home folder used to stay out of their way,
 * the environment winning over it; one that describes several installations
 * stops a command that names none, whatever the environment says, and every
 * test spawning the CLI would stop with it. The private folder is therefore
 * moved to an empty one for the whole run, and the installation the shell
 * may have named is forgotten. A test that needs a configuration writes its
 * own and points at it, as before.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SITESOLIDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "sitesolide-no-workstation-"));
delete process.env.SITESOLIDE_ON;
