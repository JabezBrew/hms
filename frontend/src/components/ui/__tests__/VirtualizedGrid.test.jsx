import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import VirtualizedGrid from '@/components/ui/VirtualizedGrid'

describe('VirtualizedGrid', () => {
  it('renders all items when below threshold', () => {
    const items = Array.from({ length: 8 }, (_, i) => ({ id: i }))

    render(
      <VirtualizedGrid
        items={items}
        threshold={20}
        minItemWidth={200}
        renderItem={(item) => (
          <div data-testid="grid-item">Item {item.id}</div>
        )}
      />
    )

    expect(screen.getAllByTestId('grid-item')).toHaveLength(items.length)
  })

  it('virtualizes items when above threshold', () => {
    const items = Array.from({ length: 60 }, (_, i) => ({ id: i }))

    render(
      <VirtualizedGrid
        items={items}
        threshold={10}
        useWindow={false}
        height={220}
        rowHeight={80}
        minItemWidth={200}
        overscan={1}
        renderItem={(item) => (
          <div data-testid="grid-item">Item {item.id}</div>
        )}
      />
    )

    const rendered = screen.getAllByTestId('grid-item')
    expect(rendered.length).toBeLessThan(items.length)
  })

  it('keeps the vertical gap after actual row heights replace the estimates', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(50)
    try {
      const { container } = render(
        <VirtualizedGrid
          items={[1, 2, 3]}
          threshold={1}
          useWindow={false}
          rowHeight={80}
          gap={9}
          renderItem={item => <span>{item}</span>}
        />
      )
      expect(container.querySelector('[data-index="1"]')).toHaveStyle({ transform: 'translateY(59px)' })
    } finally {
      height.mockRestore()
    }
  })
})
