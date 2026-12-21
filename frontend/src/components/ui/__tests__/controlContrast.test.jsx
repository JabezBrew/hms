import { readFileSync } from 'node:fs'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Button } from '../button'
import { Checkbox } from '../checkbox'
import { Input } from '../input'
import { RadioGroup, RadioGroupItem } from '../radio-group'
import { Select, SelectTrigger } from '../select'
import { Switch } from '../switch'
import { Textarea } from '../textarea'

const css = readFileSync('src/index.css', 'utf8')

// The theme declares opaque sRGB colors in hex and translucent badge fills in rgb().
function color(value) {
  if (/^#[\da-f]{6}$/i.test(value)) return value.slice(1).match(/../g).map(pair => parseInt(pair, 16))
  const rgba = /^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/.exec(value)
  if (!rgba) throw new Error(`Unexpected color token ${value}`)
  return rgba.slice(1).map(Number)
}

function luminance(rgb) {
  const [r, g, b] = rgb.map(channel => {
    const v = channel / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function ratio(a, b) {
  const x = luminance(a)
  const y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

describe.each([':root', '.dark'])('%s contrast', selector => {
  const declarations = css.split(selector + ' {')[1].split('}')[0]
  const tokens = Object.fromEntries([...declarations.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value]))
  const rgb = name => color(tokens[name])
  const check = (ink, surface, minimum) => {
    expect(ratio(rgb(ink), rgb(surface)), `${ink} on ${surface}`).toBeGreaterThanOrEqual(minimum)
  }

  it('keeps control boundaries, focus and text readable on each shared field surface', () => {
    for (const surface of ['background', 'card', 'popover', 'muted', 'accent', 'secondary', 'surface-selected']) {
      for (const ink of ['input', 'ring']) check(ink, surface, 3)
      for (const ink of ['foreground', 'muted-foreground', 'destructive', 'primary']) check(ink, surface, 4.5)
    }
  })

  it('keeps paired text, checked indicators and inactive labels legible', () => {
    for (const role of ['sidebar', 'sidebar-primary', 'sidebar-accent', 'card', 'popover', 'muted', 'accent', 'primary', 'secondary', 'destructive']) {
      check(role + '-foreground', role, 4.5)
    }
    check('primary-foreground', 'primary-hover', 4.5)
    check('primary-foreground', 'muted-foreground', 3)
  })

  it('preserves the clinical status label against its composited background', () => {
    for (const hue of ['amber', 'emerald', 'rose', 'sky']) {
      const fill = rgb(`chronicle-${hue}-bg`)
      const alpha = fill[3] ?? 1
      const background = rgb('card').map((channel, i) => alpha * fill[i] + (1 - alpha) * channel)
      expect(ratio(rgb(`chronicle-${hue}-foreground`), background), hue).toBeGreaterThanOrEqual(4.5)
    }
  })
})

it('preserves the tested opaque field and focus colors after class merging', () => {
  render(<>
    <Input aria-label="Name" />
    <Textarea aria-label="Comment" />
    <Button variant="outline">Review</Button>
    <Select><SelectTrigger aria-label="Category" /></Select>
    <Checkbox aria-label="Include" />
    <RadioGroup aria-label="Priority"><RadioGroupItem value="normal" aria-label="Normal" /></RadioGroup>
    <Switch aria-label="Notify" />
  </>)
  for (const name of ['Name', 'Comment', 'Review', 'Category', 'Include', 'Normal', 'Notify']) {
    const control = name === 'Review' ? screen.getByRole('button', { name }) : screen.getByLabelText(name)
    expect(control).toHaveClass('focus-visible:ring-ring')
    expect(control.className).not.toMatch(/bg-input\/|disabled:opacity-/)
  }
})

it('keeps the 24px button floor without adding padding to compact icons', () => {
  render(<Button size="icon" className="size-4 p-0" aria-label="Dismiss" />)
  expect(screen.getByRole('button', { name: 'Dismiss' })).toHaveClass('min-w-6', 'min-h-6', 'p-0')
})
