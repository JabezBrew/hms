import { afterEach, expect, it, vi } from 'vitest'
import { copySensitiveText } from '../sensitiveClipboard'
import { notifications } from '../notifications'

vi.mock('../notifications', () => ({
  notifications: { action: vi.fn(), success: vi.fn(), error: vi.fn() },
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('requires consent to copy and separate consent to overwrite the current clipboard', async () => {
  const writeText = vi.fn()
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  expect(await copySensitiveText('synthetic')).toBe(false)
  expect(writeText).not.toHaveBeenCalled()
  confirm.mockReturnValueOnce(true)
  expect(await copySensitiveText('synthetic')).toBe(true)
  const clear = notifications.action.mock.calls[0][2]
  await clear()
  expect(writeText.mock.calls).toEqual([['synthetic']])
  confirm.mockReturnValueOnce(true)
  await clear()
  expect(writeText.mock.calls).toEqual([['synthetic'], ['']])
  expect(JSON.stringify(confirm.mock.calls)).not.toContain('synthetic')
})
