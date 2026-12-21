# BoardUI Table

Use [Table.jsx](Table.jsx) for interactive worklists and data grids. React
Aria owns the collection and keyboard navigation. Use the shared
[Radix and shadcn primitives](../../../components/ui/README.md) for forms,
menus, dialogs and shell controls. Keep each overlay and its nested layers
on the same engine, as described in the
[Ossal component guide](../../../../CHRONICLE_DESIGN_SYSTEM.md#component-sources).

## Worklist behavior

- Give the grid an accessible name and mark the identity column with
  `isRowHeader`. Use stable, opaque row IDs. Set `selectionMode="none"` when
  users open details or perform row actions without selecting rows.
- Keep search, sorting and cursor pagination on the server. The supplier
  directory keeps private contacts and current detail reads separate from
  its list rows.
- Use `stickyColumn={1}` to keep the first column visible during horizontal
  scrolling. The viewport contains the scroll controls and positions hidden
  labels locally. Keep the full set of columns reachable.

## Local adaptation

The adapter preserves the upstream root composition and direct React Aria
collection exports. It uses JavaScript, React 18 `forwardRef` and the HMS `cn`
helper. The ref points to the table inside [TableViewport](../../../components/ui/TableViewport.jsx).

The scoped [table styles](table.css) use semantic colors, the shared
[interface font](../../../../CHRONICLE_DESIGN_SYSTEM.md#type-and-density) and
[table sizes](../../../../CHRONICLE_DESIGN_SYSTEM.md#tables). They distinguish
column and row headers without changing global styles.

## Provenance

Adapted from the public [BoardUI Table registry](https://www.boardui.com/r/table.json).
See the [component documentation](https://www.boardui.com/components/table)
and [installation guide](https://www.boardui.com/installation).
Retrieved 2026-11-03. The original TSX
source SHA256 is `f960c50c679e3473328fb7e1c9c35f746a65c73011248c827274c1433a482419`.
BoardUI distributes this free component as copyable source. No SPDX license
identifier or license notice was included in the registry component. No
additional license is asserted here. React Aria Components is Apache-2.0.
Local release evidence retains the official registry snapshots and controlled
build-size comparison.
