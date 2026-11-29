import { PageColumn } from '@/components/layout/Page'

/**
 * The picker's three lines, whether it is asking or reviewing.
 *
 * Both states of this screen open the same way (a kicker saying where the files
 * come from, the question, and one sentence about what the screen will do), so
 * the type scale, the column width and the heading id are stated here once.
 */
export function PickerHeading({
  kicker,
  title,
  lead
}: {
  kicker: string
  title: string
  lead: string
}) {
  return (
    <PageColumn width="medium">
      <p className="mb-4 text-caption font-extrabold tracking-kicker text-warn-ink-soft uppercase">
        {kicker}
      </p>
      <h1 id="picker-title" className="text-page-title leading-heading">
        {title}
      </h1>
      <p className="mb-7.5 text-base leading-copy text-muted-foreground">
        {lead}
      </p>
    </PageColumn>
  )
}
