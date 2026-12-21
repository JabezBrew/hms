import { notifications } from './notifications'

async function clearClipboard() {
  if (!window.confirm('Replace the current clipboard contents with blank text? This cannot remove saved clipboard history.')) return
  try {
    await navigator.clipboard.writeText('')
    notifications.success('Clipboard cleared. Check your device for saved clipboard history.')
  } catch {
    notifications.error('Unable to clear the clipboard. Clear it on your device.')
  }
}

// Never inspect or overwrite unrelated clipboard content in the background.
export async function copySensitiveText(value) {
  if (!window.confirm('Copy sensitive information? Other apps and clipboard history may retain it. Only continue on a trusted device and clear clipboard history after use.')) return false
  await navigator.clipboard.writeText(value)
  notifications.action("Clear the clipboard after pasting.", "Clear clipboard", clearClipboard, { duration: 15000 })
  return true
}
