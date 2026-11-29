import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

/**
 * The names `index.css` adds to Tailwind's theme, restated for `tailwind-merge`.
 *
 * `tailwind-merge` decides which of two classes that set the same property
 * survives, and it knows only Tailwind's own values. Given one it has not seen it
 * guesses from the shape of the name: `text-body` looks like a colour, so it is
 * dropped against `text-ink-muted`; `font-bold` looks like a family, so it is
 * dropped against `font-sans`. The class disappears from the list and the element
 * renders unstyled, with nothing in the markup to show it.
 *
 * So every theme name is declared here by what it sets. Adding a token to
 * `index.css` means adding it here, and `utils.test.ts` fails until it is.
 */
const themeNames = {
  'font-size': [
    'state',
    'caption',
    'body',
    'title',
    'title-lg',
    'display',
    'mark',
    'wordmark',
    'subtitle',
    'page-title'
  ],
  'font-weight': ['mild', 'mark'],
  leading: [
    'body',
    'copy',
    'prose',
    'compact',
    'label',
    'stack',
    'row',
    'heading',
    'display',
    'room'
  ],
  tracking: ['title', 'kicker', 'label', 'wordmark', 'mark'],
  rounded: ['xs', 'control', 'mark', 'note'],
  shadow: ['panel', 'toast', 'selected'],
  'max-w': ['shell', 'wide', 'medium', 'narrow', 'dialog', 'page', 'sheet']
} as const

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: [...themeNames['font-size']] }],
      'font-weight': [{ font: [...themeNames['font-weight']] }],
      leading: [{ leading: [...themeNames.leading] }],
      tracking: [{ tracking: [...themeNames.tracking] }],
      rounded: [{ rounded: [...themeNames.rounded] }],
      shadow: [{ shadow: [...themeNames.shadow] }],
      'max-w': [{ 'max-w': [...themeNames['max-w']] }]
    }
  }
})

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}

/** Bytes in the unit a person reads, to one decimal. */
export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`
}
