import { hydrateRoot } from "react-dom/client"
import { Application } from "@/components/application"

/**
 * The page's one script. The build wrote, in the element `root`, the shell
 * React renders before the session is known (scripts/build.ts, document.ts):
 * the application is hydrated from it rather than rendered anew, so the
 * skeleton the HTML shows is the one React takes over, with no second paint.
 * `data-path` is the path of the served file, the same the build rendered
 * with.
 */
const root = document.getElementById("root")
if (root !== null) hydrateRoot(root, <Application path={root.dataset.path ?? "/"} />)
