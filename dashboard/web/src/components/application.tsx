import { TooltipProvider } from "@/components/ui/tooltip"
import { Announcements } from "@/components/copy"
import { Shell, PendingShell } from "@/components/shell"
import { DataProvider } from "@/components/data"
import { Router } from "@/components/navigation"

/**
 * The dashboard's one application, mounted by every page of the build with
 * the path of the served file (main.tsx, document.ts): a reload or a direct
 * link lands on the right file, then navigation stays inside the application.
 *
 * From the outside in: the shared `aria-live` region, the current address, the
 * tooltips, the session and the data, the shell.
 */
export function Application({ path }: { path: string }) {
  return (
    <Announcements>
      <Router path={path}>
        <TooltipProvider delay={300}>
          <DataProvider wait={<PendingShell path={path} />}>
            <Shell />
          </DataProvider>
        </TooltipProvider>
      </Router>
    </Announcements>
  )
}
