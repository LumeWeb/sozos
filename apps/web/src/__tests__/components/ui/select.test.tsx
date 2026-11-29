import { describe, expect, it, vi } from 'vitest'

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { render } from 'vitest-browser-react'
import { page, userEvent } from 'vitest/browser'

/**
 * The two things this control has to get right are the ones a person notices:
 * the trigger already says what is chosen, and the list is reachable without a
 * mouse. Everything else here is the contract the two screens will rely on.
 */
const folders = [
  { value: 'pictures', label: 'Pictures' },
  { value: 'documents', label: 'Documents' }
]

function FolderSelect({
  value,
  defaultValue,
  onValueChange,
  disabled
}: {
  value?: string
  defaultValue?: string
  onValueChange?: (value: string | null) => void
  disabled?: boolean
}) {
  return (
    <Select
      value={value}
      defaultValue={defaultValue}
      onValueChange={onValueChange}
      disabled={disabled}
      items={folders}
    >
      <SelectTrigger aria-label="Folder">
        <SelectValue placeholder="Choose a folder" />
      </SelectTrigger>
      <SelectContent>
        {folders.map((folder) => (
          <SelectItem key={folder.value} value={folder.value}>
            {folder.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

const trigger = () => page.getByRole('combobox')

describe('Select', async () => {
  it('shows the current value in the trigger', async () => {
    await render(<FolderSelect value="pictures" />)
    expect(trigger().element().textContent).toContain('Pictures')
    expect(trigger().element().textContent).not.toContain('Choose a folder')
  })

  it('shows the placeholder when nothing is chosen', async () => {
    await render(<FolderSelect />)
    expect(trigger().element().textContent).toContain('Choose a folder')
  })

  it('opens the list on click', async () => {
    await render(<FolderSelect value="pictures" />)
    await userEvent.click(trigger())
    await expect.element(page.getByRole('listbox')).toBeVisible()
    expect(
      page
        .getByRole('option')
        .all()
        .map((option) => option.element().textContent)
    ).toEqual(['Pictures', 'Documents'])
  })

  it('opens the list from the keyboard', async () => {
    await render(<FolderSelect value="pictures" />)
    await userEvent.tab()
    expect(trigger().element()).toBe(document.activeElement)
    await userEvent.keyboard('{Enter}')
    await expect.element(page.getByRole('listbox')).toBeVisible()
  })

  it('opens the list with the arrow keys', async () => {
    await render(<FolderSelect value="pictures" />)
    await userEvent.tab()
    await userEvent.keyboard('{ArrowDown}')
    await expect.element(page.getByRole('listbox')).toBeVisible()
  })

  it('reports the chosen value and shows it', async () => {
    const onValueChange = vi.fn()
    await render(
      <FolderSelect defaultValue="pictures" onValueChange={onValueChange} />
    )
    await userEvent.click(trigger())
    await userEvent.click(page.getByRole('option', { name: 'Documents' }))
    expect(onValueChange).toHaveBeenCalledWith('documents', expect.anything())
    expect(trigger().element().textContent).toContain('Documents')
  })

  it('does not open while disabled', async () => {
    await render(<FolderSelect value="pictures" disabled />)
    // A disabled trigger takes no press and no focus, so the list cannot open.
    await expect.element(trigger()).toBeDisabled()
    await expect.element(page.getByRole('listbox')).not.toBeInTheDocument()
  })
})
