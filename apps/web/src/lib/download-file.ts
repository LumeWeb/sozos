/**
 * Hands a file to the browser, from a page that has nowhere to store it.
 *
 * The anchor is in the document so the browser treats the press as one, and the
 * address is dropped in a later task, after the file has been taken from it.
 */
export function downloadFile(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.style.display = 'none'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
