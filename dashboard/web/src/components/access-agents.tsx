import { useEffect, useId, useRef, useState, type SyntheticEvent } from "react"
import { Bot, Check, ChevronDown, Copy, Plus, UserRoundMinus } from "lucide-react"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { CopyFallback, useAnnounce, useCopy } from "@/components/copy"
import { Banner, INPUT_DIALOG, InlineEmpty, Panel } from "@/components/page"
import { useSecretsActions } from "@/components/secrets-actions"
import { LockGlyph } from "@/components/unlock"
import { putAgentKey, removeAgentKey } from "@/lib/api"
import {
  AGENT_KEY_NOTE,
  DEFAULT_PASSWORD_DURATION_S,
  PASSWORD_DURATIONS,
  agentBlockWarning,
  agentExample,
  agentInertNote,
  closeOutcome,
  givenText,
  guestExpiry,
  isExpired,
  planAgent,
  plannedEnd,
  sortAgents,
} from "@/lib/access"
import { dateTime } from "@/lib/format"
import { refusalOf } from "@/lib/secrets"
import { TONE_TEXT } from "@/lib/tones"
import type { AccessPageResponse, AgentView, GeneralAccess, Portal } from "@/lib/types"
import { cn } from "@/lib/utils"

/**
 * A site's agent keys: each lets a script or an AI agent open the site
 * without a browser, with the key in the `Sitesolide-Key` header of every
 * request. The site reads `X-Sitesolide-Role: agent` and the key's name.
 * The steward draws the key and it is shown once, as a guest's password
 * is; a key drawn again under the same name replaces the one before.
 *
 * Mirrors the guests' section (access-guests.tsx): drawing waits for the
 * unlock, removing never does, and is confirmed first.
 */

/** The native select the page styles, as the guests' section does. */
const SELECT =
  "h-10 w-full min-w-0 appearance-none rounded-lg border border-input bg-sunk pr-8 pl-2.5 text-base shadow-well transition-[color,background-color,border-color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/25 disabled:cursor-default disabled:opacity-60 sm:h-9 sm:text-sm"

const NONE = "none"
const toChoice = (seconds: number | null) => (seconds === null ? NONE : String(seconds))
const fromChoice = (choice: string) => (choice === NONE ? null : Number(choice))

type Created = { name: string; key: string; expiresAt: number | null; replaced: boolean }

/** The field that draws a key: its name, how long it lasts, and New agent key. */
function AddAgent({ page, agents, now, onAdded }: { page: AccessPageResponse; agents: readonly AgentView[]; now: number; onAdded: (created: Created) => void }) {
  const actions = useSecretsActions()
  const [text, setText] = useState("")
  const [duration, setDuration] = useState(toChoice(DEFAULT_PASSWORD_DURATION_S))
  const [tried, setTried] = useState(false)
  const [error, setError] = useState("")
  const [inProgress, setInProgress] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const id = useId()
  const hintId = `${id}-hint`

  const plan = planAgent(text, agents)
  const locked = !actions.state.open
  const fault = tried && plan.state === "invalid"

  async function send(name: string) {
    setInProgress(true)
    try {
      const { status, body } = await putAgentKey(page.slug, name, fromChoice(duration))
      if (status === 201 && body !== null && body.agent !== undefined && typeof body.key === "string") {
        setText("")
        setTried(false)
        onAdded({ name: body.agent.name, key: body.key, expiresAt: body.agent.expiresAt, replaced: body.change === "replace" })
        return
      }
      const message = actions.refusal(refusalOf(status, body))
      if (message !== null) {
        setError(message)
        field.current?.focus()
      }
    } finally {
      setInProgress(false)
    }
  }

  function add(event: SyntheticEvent) {
    event.preventDefault()
    if (inProgress) return
    setTried(true)
    setError("")
    if ((plan.state !== "ready" && plan.state !== "existing") || plan.name === null) return field.current?.focus()
    const name = plan.name
    actions.require(() => void send(name), { purpose: "create an agent key" })
  }

  return (
    <form noValidate onSubmit={add} className="grid gap-2">
      <label htmlFor={id} className="text-sm leading-none font-medium">
        New agent key
      </label>
      <div className="flex flex-wrap gap-2">
        <Input
          ref={field}
          id={id}
          value={text}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="Name, like claude"
          onChange={(event) => {
            setText(event.target.value)
            setError("")
          }}
          aria-invalid={fault || error !== "" || undefined}
          aria-describedby={hintId}
          className="h-10 min-w-0 flex-1 basis-56 sm:h-9"
        />
        <div className="relative w-32 shrink-0">
          <select aria-label="Key lasts" value={duration} onChange={(event) => setDuration(event.target.value)} className={SELECT}>
            {PASSWORD_DURATIONS.map((option) => (
              <option key={toChoice(option.seconds)} value={toChoice(option.seconds)} className="text-foreground">
                {option.label}
              </option>
            ))}
          </select>
          <ChevronDown aria-hidden="true" className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        </div>
        <Button type="submit" disabled={inProgress} className="h-10 shrink-0 sm:h-9">
          <Plus />
          {inProgress ? "Creating…" : plan.state === "existing" ? "Replace key" : "New agent key"}
          {locked && !inProgress && <LockGlyph />}
        </Button>
      </div>
      <div id={hintId} className="grid gap-0.5 text-xs text-pretty wrap-break-word">
        {error !== "" ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : (
          <p role={fault ? "alert" : undefined} className={fault ? "text-destructive" : plan.state === "existing" ? TONE_TEXT.attention : "text-muted-foreground"}>
            {plan.hint}
          </p>
        )}
        {(plan.state === "ready" || plan.state === "existing") && error === "" && <p className="text-muted-foreground tabular-nums">{plannedEnd(fromChoice(duration), now)}</p>}
      </div>
    </form>
  )
}

/** One agent key: its name, its expiry, when it was drawn, and Remove. */
function AgentLine({ agent, now, busy, onRemove }: { agent: AgentView; now: number; busy: boolean; onRemove: () => void }) {
  const expired = isExpired(agent, now)
  const expiry = guestExpiry(agent, now)
  return (
    <li className="flex min-h-11 items-center gap-3 py-1.5 pr-2 pl-4">
      <div className="grid min-w-0 flex-1 gap-0.5 @xl/agents:flex @xl/agents:items-baseline @xl/agents:gap-3">
        <span className={cn("min-w-0 font-mono font-medium wrap-break-word @xl/agents:shrink-0", expired ? "text-muted-foreground" : "text-strong")}>{agent.name}</span>
        <span className="min-w-0 text-xs text-muted-foreground @xl/agents:truncate @xl/agents:text-[0.8125rem]">
          <span title={agent.expiresAt === null ? undefined : dateTime(agent.expiresAt)} className={cn(!expired && expiry.tone === "attention" && TONE_TEXT.attention)}>
            {expiry.text}
          </span>
          <span aria-hidden="true"> · </span>
          <span title={dateTime(agent.createdAt)}>{givenText(agent, now).replace(/^Given/, "Created")}</span>
        </span>
      </div>
      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        aria-label={`Remove the agent key ${agent.name}`}
        onClick={onRemove}
        className="shrink-0 text-muted-foreground hover:text-destructive max-md:h-10"
      >
        <UserRoundMinus />
        <span className="max-sm:sr-only">Remove</span>
      </Button>
    </li>
  )
}

/**
 * The new key, shown only once, then a request ready to copy that reads it
 * from SITESOLIDE_KEY: the key itself never goes into a command line.
 * Closing it without having copied the key takes two gestures. No live
 * region: a screen reader would read the key out loud.
 */
function KeyDialog({ created, url, onClose }: { created: Created | null; url: string; onClose: () => void }) {
  const announce = useAnnounce()
  const example = useCopy("Example copied")
  const key = useCopy("Key copied")
  const [copied, setCopied] = useState(false)
  const [warned, setWarned] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const code = useRef<HTMLElement>(null)
  const text = agentExample(url)

  useEffect(() => {
    setCopied(false)
    setWarned(false)
  }, [created])

  function askToClose() {
    if (closeOutcome(copied, warned) === "close") return onClose()
    setWarned(true)
    announce("You haven't copied the key. It can't be shown again.")
  }

  async function copyExample() {
    await example.copy(text)
  }

  async function copyKey() {
    if (created === null) return
    if (await key.copy(created.key)) return setCopied(true)
    if (code.current !== null) window.getSelection()?.selectAllChildren(code.current)
  }

  return (
    <Dialog open={created !== null} onOpenChange={(next) => !next && askToClose()}>
      <DialogContent className={cn("gap-5 sm:max-w-lg", INPUT_DIALOG)} initialFocus={() => button.current}>
        {created !== null && (
          <>
            <DialogHeader>
              <DialogTitle className="pr-8 leading-snug wrap-break-word">
                Agent key for <span className="font-mono">{created.name}</span>
              </DialogTitle>
              <DialogDescription className="text-pretty">
                {AGENT_KEY_NOTE} It opens this site only.
                {created.replaced ? " The previous key of this name no longer works." : ""}
              </DialogDescription>
            </DialogHeader>

            <dl className="divide-y divide-divider rounded-lg border bg-cell text-sm">
              <div className="grid gap-0.5 py-1.5 pr-1.5 pl-3 sm:grid-cols-[6rem_minmax(0,1fr)] sm:items-center sm:gap-3">
                <dt className="text-xs text-muted-foreground">Key</dt>
                <dd className="flex min-w-0 items-center justify-between gap-2">
                  <code ref={code} className="min-w-0 font-mono text-sm font-semibold select-all wrap-anywhere">
                    {created.key}
                  </code>
                  <Button
                    variant="ghost"
                    size="icon-lg"
                    aria-label={key.state === "copied" ? "Key copied" : "Copy key"}
                    title="Copy key"
                    onClick={() => void copyKey()}
                    className="text-muted-foreground hover:text-foreground max-sm:size-11"
                  >
                    {key.state === "copied" ? <Check className="text-ok-text" /> : <Copy />}
                  </Button>
                </dd>
              </div>
              <div className="grid gap-0.5 px-3 py-2.5 sm:grid-cols-[6rem_minmax(0,1fr)] sm:items-center sm:gap-3">
                <dt className="text-xs text-muted-foreground">Example</dt>
                <dd className="flex min-w-0 items-center justify-between gap-2">
                  <code className="min-w-0 font-mono text-xs select-all wrap-anywhere">{text}</code>
                  <Button
                    variant="ghost"
                    size="icon-lg"
                    aria-label={example.state === "copied" ? "Example copied" : "Copy example"}
                    title="Copy example"
                    onClick={() => void copyExample()}
                    className="text-muted-foreground hover:text-foreground max-sm:size-11"
                  >
                    {example.state === "copied" ? <Check className="text-ok-text" /> : <Copy />}
                  </Button>
                </dd>
              </div>
              <div className="grid gap-0.5 px-3 py-2.5 sm:grid-cols-[6rem_minmax(0,1fr)] sm:items-center sm:gap-3">
                <dt className="text-xs text-muted-foreground">Valid until</dt>
                <dd className="tabular-nums">{created.expiresAt === null ? "Until removed" : dateTime(created.expiresAt)}</dd>
              </div>
            </dl>

            {key.state === "failure" && <CopyFallback text={created.key} lines={2} onClose={key.reset} />}
            {example.state === "failure" && <CopyFallback text={text} lines={2} onClose={example.reset} />}
            {warned && !copied && <Banner tone="attention">You haven't copied the key. It can't be shown again.</Banner>}

            <DialogFooter>
              <Button variant="outline" onClick={askToClose} className="max-sm:h-10">
                {warned && !copied ? "Close without copying" : "Done"}
              </Button>
              <Button ref={button} onClick={() => void copyKey()} className="max-sm:h-10">
                {key.state === "copied" ? <Check /> : <Copy />}
                {key.state === "copied" ? "Copied" : "Copy key"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

type Pending = { agent: AgentView; open: boolean; inProgress: boolean; error: string }

/**
 * The project's agent keys. `page` is the steward's answer to `/api/access`;
 * `onChanged` reads it again after each change.
 */
export function Agents({
  page,
  general,
  portal,
  now,
  onChanged,
}: {
  page: AccessPageResponse
  /** How the site opens now, from the snapshot: keys only matter when it is restricted. */
  general: GeneralAccess
  /** The site's running block, from the snapshot: one from before agent keys refuses them all. */
  portal: Pick<Portal, "installed" | "passesAgents">
  now: number
  onChanged: () => void
}) {
  const actions = useSecretsActions()
  const announce = useAnnounce()
  const [created, setCreated] = useState<Created | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)

  // A steward older than agent keys sends none.
  const agents = sortAgents(page.agents ?? [], now)
  const stale = agentBlockWarning(portal)

  async function confirm() {
    if (pending === null) return
    const { agent } = pending
    setPending({ ...pending, inProgress: true, error: "" })
    const { status, body } = await removeAgentKey(page.slug, agent.name)
    if (status === 200) {
      setPending({ ...pending, open: false, inProgress: false })
      announce(`The agent key ${agent.name} no longer opens ${page.slug}.`)
      return onChanged()
    }
    const message = actions.refusal(refusalOf(status, body))
    if (message === null) return setPending({ ...pending, open: false, inProgress: false })
    setPending({ ...pending, inProgress: false, error: message })
  }

  return (
    <Panel title="Agent keys" count={agents.length > 0 ? agents.length : undefined} description={agentInertNote(page.slug, general) ?? undefined} full>
      {stale !== null && (
        <div className="border-b p-4">
          <Banner tone="attention">{stale}</Banner>
        </div>
      )}
      <div className="border-b p-4">
        <AddAgent
          page={page}
          agents={agents}
          now={now}
          onAdded={(given) => {
            setCreated(given)
            announce(`Agent key drawn for ${given.name}. Copy it now: it won't be shown again.`)
            onChanged()
          }}
        />
      </div>

      {agents.length === 0 ? (
        <InlineEmpty icon={Bot}>No agent key yet. A script or an AI agent opens {page.slug} with one, without a browser.</InlineEmpty>
      ) : (
        <ul className="@container/agents divide-y divide-divider" aria-label={`Agent keys of ${page.slug}`}>
          {agents.map((agent) => (
            <AgentLine
              key={agent.name}
              agent={agent}
              now={now}
              busy={pending?.inProgress === true && pending.agent.name === agent.name}
              onRemove={() => setPending({ agent, open: true, inProgress: false, error: "" })}
            />
          ))}
        </ul>
      )}

      <KeyDialog created={created} url={page.url} onClose={() => setCreated(null)} />

      <AlertDialog
        open={pending?.open ?? false}
        onOpenChange={(next) => {
          if (!next && pending !== null && !pending.inProgress) setPending({ ...pending, open: false })
        }}
      >
        <AlertDialogContent className="sm:max-w-md">
          <AlertDialogHeader className="text-left max-sm:place-items-start">
            <AlertDialogTitle className="wrap-break-word">
              Remove the agent key <span className="font-mono">{pending?.agent.name ?? ""}</span>?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-pretty">The key stops opening {page.slug} at its next request.</AlertDialogDescription>
          </AlertDialogHeader>
          {pending !== null && pending.error !== "" && <Banner tone="error">{pending.error}</Banner>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending?.inProgress ?? false} className="max-sm:h-11">Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={pending?.inProgress ?? false} onClick={() => void confirm()} className="max-sm:h-11">
              {pending?.inProgress ? "Removing…" : "Remove"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Panel>
  )
}
