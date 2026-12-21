import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { OssalLogo } from '../OssalLogo'

it('uses the shared artwork with or without layout classes', () => {
  const { rerender } = render(<OssalLogo />)
  const logo = screen.getByRole('img', { name: 'Ossal' })
  expect(logo).toHaveAttribute('class', 'ossal-logo')
  expect(logo.querySelector('use')).toHaveAttribute('href', '#ossal-logo')

  rerender(<OssalLogo className="h-12 w-auto" />)
  expect(logo).toHaveClass('ossal-logo', 'h-12', 'w-auto')
  expect(logo).not.toHaveClass('undefined')
})
