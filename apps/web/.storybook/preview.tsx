/// <reference types="vite/client" />
import '../src/index.css'
import type { Preview } from '@storybook/react-vite'

/**
 * Full screen, because a story here is a screen or a panel; a centred card
 * would be a second layout the app does not have.
 *
 * A story that renders a panel's *contents* names its panel with
 * `parameters.frame`, because the space beside a file size comes from `p-pad`
 * on the run card and `p-file-main` on the picker. A story with no frame has no
 * right edge to measure, and a screen read for crowding would report the
 * decoration.
 */
const frames = {
  /** What `TransferProgress` puts around the run's lists and notices. */
  panel: 'rounded-xl border border-border bg-card p-pad shadow-panel',
  /** What `SelectFiles` puts around the picker, and the padding inside it. */
  'file-main':
    'min-h-85 rounded-xl border border-line-soft bg-card shadow-panel',
  /** The story is the screen, or a primitive that brings its own box. */
  none: ''
} as const

type Frame = keyof typeof frames

const preview: Preview = {
  parameters: {
    layout: 'fullscreen',
    frame: 'none'
  },
  decorators: [
    (Story, context) => {
      const frame = (context.parameters.frame ?? 'none') as Frame
      if (frame === 'none') return <Story />
      return (
        <div className="px-6 py-8">
          <div className={frames[frame]}>
            {frame === 'file-main' ? (
              <div className="p-file-main">
                <Story />
              </div>
            ) : (
              <Story />
            )}
          </div>
        </div>
      )
    }
  ]
}

export default preview
