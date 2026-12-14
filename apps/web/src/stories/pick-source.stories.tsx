import type { Meta, StoryObj } from '@storybook/react-vite'
import type { PickRequest } from '@sozos/cloud'
import { PickSource } from '@/components/steps/source/PickSource'
import { SignInDialog } from '@/components/steps/source/SignInDialog'

/**
 * The third shape a drive's sign-in can take: a folder or a handful of files on the
 * machine the page runs on.
 *
 * The control is drawn from the drive's `PickRequest`, so it names no provider. It
 * sits inside the same dialog as a form or a consent screen, because every answer a
 * sign-in waits for is asked in one place.
 */
const meta = {
  title: 'Source/Pick',
  component: PickSource,
  parameters: { frame: 'panel' }
} satisfies Meta<typeof PickSource>

export default meta
type Story = StoryObj<typeof meta>

const both: PickRequest = {
  targets: 'both',
  multiple: true,
  label: 'Choose what to copy',
  description:
    'The files stay on this computer until they are copied. Nothing is uploaded by picking.'
}

const filesOnly: PickRequest = {
  targets: 'files',
  multiple: true,
  label: 'Choose files',
  description: 'Pick the files to copy. Folders are not offered by this drive.'
}

const foldersOnly: PickRequest = {
  targets: 'folders',
  multiple: false,
  label: 'Choose a folder',
  description:
    'Pick one folder. Everything inside it is added to the selection.'
}

function picked(relative: string, bytes = 'x') {
  const name = relative.slice(relative.lastIndexOf('/') + 1)
  const file = new File([bytes], name)
  Object.defineProperty(file, 'webkitRelativePath', { value: relative })
  return file
}

function inDialog(request: PickRequest, children: React.ReactNode) {
  return (
    <SignInDialog
      open
      onClose={() => undefined}
      title={request.label}
      description={request.description}
    >
      {children}
    </SignInDialog>
  )
}

export const Empty: Story = {
  args: { request: both, onPicked: () => undefined, onCancel: () => undefined },
  render: (args) => inDialog(args.request, <PickSource {...args} />)
}

export const FilesOnly: Story = {
  args: {
    request: filesOnly,
    onPicked: () => undefined,
    onCancel: () => undefined
  },
  render: (args) => inDialog(args.request, <PickSource {...args} />)
}

export const FoldersOnly: Story = {
  args: {
    request: foldersOnly,
    onPicked: () => undefined,
    onCancel: () => undefined
  },
  render: (args) => inDialog(args.request, <PickSource {...args} />)
}

/**
 * One chosen name with no space in it to break at.
 *
 * A long name is one token for as far as the eye goes, and a row that cannot break
 * it pushes the dialog's edge sideways instead of pulling it in. Press Choose files
 * to fill the list: the dialog is the width it is, so nothing here may widen it.
 */
export const LongName: Story = {
  args: {
    request: filesOnly,
    onCancel: () => undefined,
    onPicked: () => undefined,
    pick: async () => [
      picked('synthetic-file-name-0001-abcdefghijklmnopqrstuvwxyz.md')
    ]
  },
  render: (args) => inDialog(args.request, <PickSource {...args} />)
}

/**
 * Two entries chosen from two folders, reached the way a person reaches them: each
 * press is a pick, and each pick is one row that can be taken back.
 */
export const WithSelection: Story = {
  args: {
    request: both,
    onCancel: () => undefined,
    onPicked: () => undefined,
    pick: async () => [
      picked('Synthetic Folder/one.txt'),
      picked('Synthetic Folder/2024/two.txt', 'yy'),
      picked('Other Folder/three.bin', 'zzz')
    ]
  },
  render: (args) => inDialog(args.request, <PickSource {...args} />)
}
