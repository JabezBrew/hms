# BoardUI Table pilot

This is an adapted copy of the public official BoardUI Table component, not a
theme-only imitation. Upstream registry: https://www.boardui.com/r/table.json;
documentation: https://www.boardui.com/components/table and
https://www.boardui.com/installation. Retrieved 2026-11-03. The original TSX
source SHA256 is `f960c50c679e3473328fb7e1c9c35f746a65c73011248c827274c1433a482419`.
BoardUI distributes this free component as copyable source. No SPDX license
identifier or license notice was included in the registry component; no
additional license is asserted here. React Aria Components is Apache-2.0.

The adapter preserves the upstream root composition and direct React Aria
collection exports. It uses JavaScript, React 18 `forwardRef` and the HMS `cn`
helper. The ref points to the table inside [TableViewport](../../../components/ui/TableViewport.jsx).

Only the Table CSS is adapted. It uses the shared semantic colors,
[interface font](../../../../CHRONICLE_DESIGN_SYSTEM.md#type-and-density) and
[table sizes](../../../../CHRONICLE_DESIGN_SYSTEM.md#tables). Scoped selectors
distinguish column and row headers without changing global styles.

The supplier pilot explicitly disables selection and offers no local sorting,
filtering or pagination. Its server cursor/search and exact detail controls own
those workflows. Row IDs remain opaque domain IDs; lean directory values stay
separate from private contacts and exact current details. Other app tables and
Radix dialog primitives are unchanged. The exact official registry snapshots and
controlled build-size comparison are retained in local release evidence. The
scoped positioning context retains horizontal scrolling and prevents the hidden
Actions label from using an ancestor outside the scroll container as its
containing block. No global overflow mask or content removal is used.
