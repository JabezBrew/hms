import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { UI_Z_INDEX } from '../zIndex'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../select'
import { Popover, PopoverContent, PopoverTrigger } from '../popover'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../dropdown-menu'

describe('UI overlay z-index hierarchy', () => {
  it('stacks popover overlays strictly above slide-over panels', () => {
    const parseZ = (cls) => Number.parseInt(cls.replace(/[^0-9]/g, ''), 10)
    expect(parseZ(UI_Z_INDEX.POPOVER_OVERLAY)).toBeGreaterThan(parseZ(UI_Z_INDEX.SLIDE_OVER))
    expect(parseZ(UI_Z_INDEX.MODAL)).toBeGreaterThan(parseZ(UI_Z_INDEX.POPOVER_OVERLAY))
    expect(parseZ(UI_Z_INDEX.TOAST)).toBeGreaterThan(parseZ(UI_Z_INDEX.MODAL))
  })

  it('defaults SelectContent to z-[200] so slide-over selects are never hidden', () => {
    render(
      <Select defaultOpen value="a">
        <SelectTrigger><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="a">Option A</SelectItem>
        </SelectContent>
      </Select>
    )
    const content = document.querySelector('[data-slot="select-content"]')
    expect(content).toBeTruthy()
    expect(content.className).toContain('z-[200]')
  })

  it('defaults PopoverContent to z-[200]', () => {
    render(
      <Popover defaultOpen>
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverContent>Inside popover</PopoverContent>
      </Popover>
    )
    const content = document.querySelector('[data-slot="popover-content"]')
    expect(content).toBeTruthy()
    expect(content.className).toContain('z-[200]')
  })

  it('defaults DropdownMenuContent to z-[200]', () => {
    render(
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Item</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    )
    const content = document.querySelector('[data-slot="dropdown-menu-content"]')
    expect(content).toBeTruthy()
    expect(content.className).toContain('z-[200]')
  })
})
