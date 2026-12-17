import { fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { LoginFields } from '@/components/auth/LoginFields'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import UpdateNotice from '../UpdateNotice'

afterEach(() => vi.unstubAllGlobals())

function expectPrimitive(actual, primitive) {
  const reference = render(primitive).container.firstElementChild
  expect(actual.tagName).toBe(reference.tagName)
  expect(actual).toHaveAttribute('data-slot', reference.dataset.slot)
  expect(actual.className).toBe(reference.className)
}

it('keeps the public sign-in controls equivalent to their shared UI primitives', () => {
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' })
  const form = within(render(<LoginFields submit={vi.fn()} />).container)
  for (const [name, className] of [
    ['Email Address', 'h-11'],
    ['Facility Code', 'h-11 font-mono uppercase'],
    ['Password', 'h-11 pr-10'],
  ]) {
    const field = form.getByLabelText(name)
    expectPrimitive(field, <Input className={className} />)
    expectPrimitive(field.labels[0], <Label className="text-sm font-medium">{name}</Label>)
  }
  expectPrimitive(form.getByRole('button', { name: 'Sign In' }), <Button className="w-full h-11 font-medium" />)
  expectPrimitive(form.getByRole('button', { name: 'Set up first passkey' }), <Button variant="outline" className="w-full" />)
})

it('keeps the public update actions styled and dismissible before the workspace loads', () => {
  const notice = within(render(<UpdateNotice />).container)
  const later = notice.getByRole('button', { name: 'Later' })
  expectPrimitive(later, <Button size="sm" variant="ghost" />)
  expectPrimitive(notice.getByRole('button', { name: 'Reload' }), <Button size="sm" />)
  fireEvent.click(later)
  expect(notice.queryByRole('status')).toBeNull()
})
