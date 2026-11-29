import type { Meta, StoryObj } from '@storybook/react-vite'
import {
  SignInFieldKind,
  type SignInConsent,
  type SignInPrompt
} from '@sozos/cloud'
import { SignInConsentDialog } from '@/components/steps/source/SignInConsentDialog'
import { SignInPromptDialog } from '@/components/steps/source/SignInPromptDialog'

/**
 * The two shapes a drive's sign-in can take, drawn from what a drive declared.
 *
 * Both stories use a synthetic drive, because neither dialog knows which drive it
 * is asking for: a field, a note and a permission arrive as values and leave as
 * markup.
 */
const meta = {
  title: 'Source/Sign in',
  component: SignInPromptDialog,
  parameters: { frame: 'panel' }
} satisfies Meta<typeof SignInPromptDialog>

export default meta
type Story = StoryObj<typeof meta>

const prompt: SignInPrompt = {
  title: 'Connect to a drive',
  description:
    'Enter your server address and an app password. Your main account password isn’t needed.',
  fields: [
    {
      name: 'serverUrl',
      label: 'Server URL',
      kind: SignInFieldKind.Url,
      autoComplete: 'url',
      placeholder: 'https://cloud.example.com'
    },
    { name: 'account', label: 'Account', kind: SignInFieldKind.Email },
    {
      name: 'appPassword',
      label: 'App password',
      kind: SignInFieldKind.Password,
      autoComplete: 'off'
    }
  ],
  notes: [
    'This server has to allow https://sozos.example.test first, for example with a proxy rule. Sozos won’t save your app password.'
  ],
  submitLabel: 'Connect to server'
}

export const ADriveAsksForItsFields: Story = {
  args: {
    open: true,
    onClose: () => {},
    prompt,
    error: null,
    busy: false,
    onSubmit: () => {}
  }
}

export const AFieldsWereRefused: Story = {
  args: {
    ...ADriveAsksForItsFields.args,
    error:
      'The server refused this account. Check the user ID and app password.'
  }
}

const consent: SignInConsent = {
  title: 'Before you connect a drive',
  description:
    'The drive will ask you to approve read-only access. Here is what that ask means before you see it.',
  points: [
    {
      term: 'What you approve',
      detail: 'Read-only access, which the drive words as “see and download”.'
    },
    {
      term: 'Why it can’t be narrower',
      detail:
        'Walking a folder tree means listing what is inside it, and the narrower permission reaches only files opened one at a time.'
    },
    {
      term: 'Where your files go',
      detail:
        'Nowhere but this tab: they travel from the drive to your Sia app in your browser.'
    }
  ],
  submitLabel: 'Continue'
}

export const APermissionIsExplainedFirst = {
  render: () => (
    <SignInConsentDialog
      open
      onClose={() => {}}
      consent={consent}
      onContinue={() => {}}
    />
  )
}
