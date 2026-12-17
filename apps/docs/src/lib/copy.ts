/** The clipboard may be unavailable on HTTP or blocked by the browser. */
export async function copyText(text: string, fallback = 'Select code to copy') {
  try {
    await navigator.clipboard.writeText(text)
    return 'Copied'
  } catch {
    return fallback
  }
}
