import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useVirtualizer, useWindowVirtualizer } from '@tanstack/react-virtual'
import VirtualizedTable from '@/components/ui/VirtualizedTable'

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: vi.fn(),
  useWindowVirtualizer: vi.fn(),
}))

describe('VirtualizedTable', () => {
  beforeEach(() => {
    useVirtualizer.mockReturnValue({
      getVirtualItems: () => [],
      getTotalSize: () => 0,
      measureElement: vi.fn(),
      options: {},
    })

    useWindowVirtualizer.mockReturnValue({
      getVirtualItems: () => [],
      getTotalSize: () => 0,
      measureElement: vi.fn(),
      options: { scrollMargin: 0 },
    })
  })

  it('renders all rows when below threshold', () => {
    const rows = Array.from({ length: 5 }, (_, id) => ({ id, name: `Row ${id}` }))

    render(
      <VirtualizedTable
        rows={rows}
        columns={[{ key: 'name', header: 'Name' }]}
        rowKey={(row) => row.id}
        threshold={10}
      />
    )

    expect(screen.getByText('Row 0')).toBeInTheDocument()
    expect(screen.getByText('Row 4')).toBeInTheDocument()
  })

  it('uses proportional grid tracks while preserving a minimum width from pixel columns', () => {
    const rows = [{ id: 1, name: 'Visible row', status: 'Active' }]

    const { container } = render(
      <VirtualizedTable
        rows={rows}
        columns={[
          { key: 'name', header: 'Name', width: '240px' },
          { key: 'status', header: 'Status', width: '120px' },
        ]}
        rowKey={(row) => row.id}
        threshold={10}
      />
    )

    const table = container.querySelector('[role="table"]')
    const headerRow = container.querySelector('[role="columnheader"]')?.parentElement

    expect(table).toHaveStyle({ minWidth: '360px' })
    expect(headerRow).toHaveStyle({ gridTemplateColumns: 'minmax(0, 240fr) minmax(0, 120fr)' })
  })

  it.each([true, false])('keeps identity and adjacent details together (virtual=%s)', (virtual) => {
    useWindowVirtualizer.mockReturnValue({
      getVirtualItems: () => [{ index: 0, start: 0 }, { index: 1, start: 60 }],
      getTotalSize: () => 120,
      measureElement: vi.fn(),
      options: { scrollMargin: 0 },
    })

    const { container } = render(
      <VirtualizedTable
        rows={[{ id: 1, name: 'First' }, { id: 2, name: 'Second' }]}
        columns={[{ key: 'id', header: 'Select' }, { key: 'name', header: 'Subject' }]}
        stickyColumn={2}
        threshold={virtual ? 1 : 10}
        renderRowDetails={(row, index) => index === 0 ? <button>Review {row.name}</button> : null}
      />
    )
    const first = screen.getByText('First')
    expect(first).toHaveAttribute('data-identity-cell')
    expect(screen.getByText('Subject')).toHaveAttribute('data-identity-cell')
    expect(screen.getByText('Select')).not.toHaveAttribute('data-identity-cell')
    expect(container.querySelectorAll('[data-identity-cell]')).toHaveLength(3)
    const details = screen.getByRole('button', { name: 'Review First' })
    expect(first.closest('[role="row"]').nextElementSibling).toContainElement(details)
    expect(details.closest('[role="cell"]')).toHaveAttribute('aria-colspan', '2')
    if (virtual) expect(first.closest('[data-index="0"]')).toContainElement(details)
  })

  it('does not intercept Enter from a keyboard user invoking a nested action', async () => {
    const onOpen = vi.fn()
    const user = userEvent.setup()
    const onReview = vi.fn(event => event.stopPropagation())
    render(
      <VirtualizedTable
        rows={[{ id: 1 }]}
        columns={[{ key: 'action', header: 'Action', render: () => <button onClick={onReview}>Review</button> }]}
        onRowClick={onOpen}
      />
    )

    const action = screen.getByRole('button', { name: 'Review' })
    await user.tab()
    await user.tab()
    expect(action).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(onReview).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled()
    await user.tab({ shift: true })
    await user.keyboard('{Enter}')
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('subtracts window scroll margin from virtual row positioning', () => {
    useWindowVirtualizer.mockReturnValue({
      getVirtualItems: () => [{ index: 0, start: 240 }],
      getTotalSize: () => 320,
      measureElement: vi.fn(),
      options: { scrollMargin: 180 },
    })

    render(
      <VirtualizedTable
        rows={[{ id: 1, name: 'Visible row' }]}
        columns={[{ key: 'name', header: 'Name' }]}
        rowKey={(row) => row.id}
        threshold={1}
      />
    )

    const measuredRow = screen.getByText('Visible row').closest('[data-index="0"]')
    expect(measuredRow).toHaveStyle({ transform: 'translateY(60px)' })
  })

  it('keeps row styling classes off the measured positioning wrapper', () => {
    useWindowVirtualizer.mockReturnValue({
      getVirtualItems: () => [{ index: 0, start: 240 }],
      getTotalSize: () => 320,
      measureElement: vi.fn(),
      options: { scrollMargin: 180 },
    })

    render(
      <VirtualizedTable
        rows={[{ id: 1, name: 'Visible row' }]}
        columns={[{ key: 'name', header: 'Name' }]}
        rowKey={(row) => row.id}
        rowClassName="animate-chronicle-enter hover:bg-muted/20"
        threshold={1}
      />
    )

    const measuredRow = screen.getByText('Visible row').closest('[data-index="0"]')
    const styledRow = screen.getByText('Visible row').closest('[role="row"]')

    expect(measuredRow).toHaveAttribute('role', 'presentation')
    expect(measuredRow).not.toHaveClass('animate-chronicle-enter')
    expect(styledRow).toHaveClass('animate-chronicle-enter')
  })
})
