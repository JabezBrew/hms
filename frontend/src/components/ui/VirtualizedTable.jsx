import { Fragment, useMemo, useRef } from 'react';
import { useVirtualizer, useWindowVirtualizer } from '@tanstack/react-virtual';
import { cn } from '@/lib/utils';
import { TableViewport } from './TableViewport';

/* oxlint-disable react-doctor/prefer-tag-over-role --
 * This component intentionally exposes ARIA table semantics over virtualized
 * CSS grid rows. Native table tags do not support the absolute-positioned
 * virtualizer layout used here.
 */

const EMPTY_ROWS = [];
const EMPTY_COLUMNS = [];

function parsePixelWidth(width) {
  if (typeof width !== 'string') return null;

  const match = width.trim().match(/^(\d+(?:\.\d+)?)px$/);
  if (!match) return null;

  return Number(match[1]);
}

function getScrollMargin(element) {
  if (!element) return 0;

  const rect = element.getBoundingClientRect?.();
  if (!rect) {
    return element.offsetTop ?? 0;
  }

  if (typeof window === 'undefined') {
    return rect.top;
  }

  return rect.top + window.scrollY;
}

export function VirtualizedTable({
  'aria-label': ariaLabel,
  rows = EMPTY_ROWS,
  columns = EMPTY_COLUMNS,
  rowKey,
  rowHeight = 48,
  overscan = 6,
  threshold = 40,
  useWindow = true,
  height = 500,
  className,
  headerClassName,
  rowClassName,
  getRowClassName,
  onRowClick,
  stickyColumn,
  renderRowDetails,
}) {
  const hasRows = rows && rows.length > 0;
  const columnMetrics = useMemo(
    () =>
      columns.map((column) => ({
        ...column,
        pixelWidth: parsePixelWidth(column.width),
      })),
    [columns]
  );
  const totalPixelWidth = useMemo(
    () => columnMetrics.reduce((sum, column) => sum + (column.pixelWidth || 0), 0),
    [columnMetrics]
  );
  const gridTemplateColumns = useMemo(
    () =>
      columnMetrics
        .map((column, index) => {
          const track = column.pixelWidth
            ? `minmax(0, ${Math.max(column.pixelWidth, 1)}fr)`
            : column.width || 'minmax(0, 1fr)';
          return index + 1 === stickyColumn ? `var(--hms-pin-track, ${track})` : track;
        })
        .join(' '),
    [columnMetrics, stickyColumn]
  );

  const shouldVirtualize = hasRows && rows.length >= threshold;
  const isRowClickable = typeof onRowClick === 'function';
  const desktopSurfaceStyle = totalPixelWidth
    ? { minWidth: `${Math.round(totalPixelWidth)}px` }
    : undefined;

  const resolveRowClassName = (row, index) => cn(
    rowClassName,
    getRowClassName ? getRowClassName(row, index) : null,
    isRowClickable ? 'cursor-pointer' : null
  );

  const handleRowKeyDown = (event, row, index) => {
    if (!isRowClickable || event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onRowClick(row, index);
    }
  };

  const parentRef = useRef(null);
  const scrollMargin = useWindow ? getScrollMargin(parentRef.current) : 0;
  const windowVirtualizer = useWindowVirtualizer({
    count: shouldVirtualize ? rows.length : 0,
    estimateSize: () => rowHeight,
    overscan,
    scrollMargin,
  });
  const elementVirtualizer = useVirtualizer({
    count: shouldVirtualize ? rows.length : 0,
    estimateSize: () => rowHeight,
    overscan,
    getScrollElement: () => parentRef.current,
  });
  const virtualizer = useWindow ? windowVirtualizer : elementVirtualizer;
  const virtualRows = virtualizer.getVirtualItems();
  const virtualScrollMargin = useWindow ? (virtualizer.options?.scrollMargin ?? scrollMargin) : 0;

  if (!hasRows) {
    return null;
  }

  const containerStyle = useWindow
    ? { minWidth: 0, maxWidth: '100%', width: '100%' }
    : {
        height,
        overflow: 'auto',
        minWidth: 0,
        maxWidth: '100%',
        width: '100%',
      };

  // Both rendering modes keep details next to the selected row. Dynamic
  // virtual row measurement must include the expansion, not just its trigger.
  const renderRow = (row, index, virtualRow) => {
    const key = rowKey ? rowKey(row, index) : index;
    const details = renderRowDetails?.(row, index);
    const content = (
      <>
        <div
          role="row"
          className={cn('grid border-t border-border/50', resolveRowClassName(row, index))}
          style={{ gridTemplateColumns }}
          onClick={isRowClickable ? () => onRowClick(row, index) : undefined}
          onKeyDown={(event) => handleRowKeyDown(event, row, index)}
          tabIndex={isRowClickable ? 0 : undefined}
        >
          {columnMetrics.map((column, columnIndex) => (
            <div
              key={column.key}
              role="cell"
              data-identity-cell={columnIndex + 1 === stickyColumn || undefined}
              className={cn('min-w-0 px-3 py-2 text-sm', column.cellClassName)}
            >
              {column.render ? column.render(row, index) : row[column.key]}
            </div>
          ))}
        </div>
        {details && (
          <div role="row">
            <div role="cell" aria-colspan={columnMetrics.length} className="hms-table-detail-cell">
              {details}
            </div>
          </div>
        )}
      </>
    );
    if (!virtualRow) return <Fragment key={key}>{content}</Fragment>;

    return (
      <div
        key={key}
        ref={virtualizer.measureElement}
        data-index={index}
        role="presentation"
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          width: '100%',
          transform: `translateY(${virtualRow.start - virtualScrollMargin}px)`,
        }}
      >
        {content}
      </div>
    );
  };

  return (
    <TableViewport
      viewportRef={parentRef}
      stickyColumn={stickyColumn}
      data-row-details={renderRowDetails ? true : undefined}
      className={cn('rounded-lg border border-border/60 overflow-x-auto', className)}
      style={containerStyle}
    >
      <div role="table" aria-label={ariaLabel} style={desktopSurfaceStyle}>
        <div
          role="row"
          className={cn('grid bg-muted/50 text-xs font-mono', shouldVirtualize && 'sticky top-0 z-10', headerClassName)}
          style={{ gridTemplateColumns }}
        >
          {columnMetrics.map((column, index) => (
            <div
              key={column.key}
              role="columnheader"
              data-identity-cell={index + 1 === stickyColumn || undefined}
              className={cn('min-w-0 px-3 py-2 text-muted-foreground', column.headerClassName)}
            >
              {column.header}
            </div>
          ))}
        </div>
        <div
          role="rowgroup"
          style={shouldVirtualize ? { height: virtualizer.getTotalSize(), position: 'relative' } : undefined}
        >
          {shouldVirtualize
            ? virtualRows.map((item) => renderRow(rows[item.index], item.index, item))
            : rows.map((row, index) => renderRow(row, index))}
        </div>
      </div>
    </TableViewport>
  );
}

export default VirtualizedTable;
