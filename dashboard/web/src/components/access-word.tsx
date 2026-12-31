/** The landing page's chip: 20 px, the hairline, the cell's surface, a 12 px word. */
export const CHIP = "inline-flex h-5 shrink-0 items-center gap-1.5 rounded-md border bg-cell px-1.5 text-xs font-medium whitespace-nowrap"

/**
 * An email that breaks right after its @ when the line is too narrow,
 * rather than at any letter: `alice@` then `example.com`.
 */
export function Who({ value }: { value: string }) {
  const at = value.indexOf("@")
  if (at <= 0 || at === value.length - 1) return <>{value}</>
  return (
    <>
      {value.slice(0, at + 1)}
      <wbr />
      {value.slice(at + 1)}
    </>
  )
}
