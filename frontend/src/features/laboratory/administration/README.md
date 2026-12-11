# Laboratory catalog administration

The catalogue values editor links to RCPA Table 6 and can add an adult sodium
or chloride draft for the matching test. It captures the facility assay and the
published specimen, population, and citation. Existing catalogue review applies
before saving. Catalogue drafts do not determine clinical result flags.

The availability workspace described below uses the 033 governance contract.
For custom test creation and scalar corrections using the 035 contract, see
[governed scalar test definitions](definitions/README.md).

Catalog configuration uses the 052 contract. Panel directories offer creation,
panel details offer renaming, and test details offer an optional turnaround
estimate in whole hours. Each editor opens from the current catalog authority,
previews the exact reviewed request, and requires separate confirmation. A lost
response keeps the original request pending until an authorized original receipt
can be reviewed. An unknown turnaround is an explicit `null` estimate.

Checkpoint 27 implements existing-definition availability administration against
the actual compiled 033 backend and generated 549-operation client. Nine catalog
operations support this scoped BoardUI workspace. Complete component checks pass:
1,245 Rust tests, 4,010 frontend tests, and 618 ops tests plus 25 separate canonical
storage-guard tests. The ops/guard total is 643 nonoverlapping checks. Final native
attempt 17, protected timing, 326 catalog and 80 Ward browser checks pass. Selected
visuals were inspected; all three owned databases were removed without force and
the 63 unrelated inventory entries remained exact. Whole
laboratory parity, Linux/hardware proof and deployment acceptance are not implied.

`/laboratory/catalog-administration/*` has separate tests/panels directory and
exact UUID detail paths. Current facility catalog management plus Laboratory is
the sole purpose: no patient identifier, demographics/clinical visibility,
ordering/verification, deployment administrator grant or role label is required.
The exact route and shortcut check the current user's Laboratory feature locally,
without the unrelated global deployment-metadata feature gate. That metadata
hook separately enforces its own Rust read permission, scopes cache/transport,
masks unadmitted data and preserves the legacy adapter behavior. Other route
feature requirements remain intact. The same phase repairs finite UI clock and
current-denial lifetimes: protected content stays concealed through pending proof
refresh after a response denial; definite expiry retires retained content even
after a failed refetch, and
current producer denials settle their own review state. Response classification
uses actual dispatch transport provenance; these UI facts confer no business
authority and never resolve an uncertain command by themselves.
The four clinical catalog operations retain their ordinary ordering purpose and
closed 10-field test and 8-field panel projections. Their unsupported legacy
editors remain guarded.

The real accepted BoardUI Table adapter and its clinical tokens are reused,
with direct collection exports, opaque row keys, accessible row headers and
selection disabled. Server cursors own 25-row paging/search/filtering; there is
no local sort, whole-directory fetch or dependency/global-theme migration.
Official source/provenance remains in shared/components/boardui/README.md.
Current official table guidance was consulted on 2026-11-04:
https://www.boardui.com/components/table . Native keyboard, actual 375 px scoped
scrolling and light/dark/long-label/reduced-motion rendering pass the finite browser
checks. Full-page captures do not establish sticky-header viewport placement;
an explicit viewport screenshot matrix remains queued.

The adapter uses exactly nine compiled/generated operations and loads their
descriptors
from the actual generated client. Missing compiled operations fail unavailable;
there is no hand-written transport URL, alternate producer or legacy fallback.
Lists use seven fields; test/panel definitions have 14/12 fields, ordering
observations two, history eight and original receipts eight. General history omits
reasons, actors and definition copies.
Nullable and old text observations stay exact. Current reads require actual
transport response identity and a live scoped lease, with AbortSignal retained.
Keys separate kind/authority and hash free text/cursors/identifiers.

Availability review snapshots raw reason before asynchronous work, normalizes
only server-defined surrounding whitespace, displays escaped exact recorded
text, confirms the current version and requires a separate consent gesture.
Positive safe integer revisions are required; public definition/price/TAT/range/
composition editing, create/delete and system resets are not offered.
No-op requests are explicit records. Their definition/version/time/attribution
must be unchanged. Panel ordering is independently validated as the command-time
observation: member availability can change it without a panel version increment.

Commands and own receipt reads use the server's fresh ordinary credential policy.
The current sign-in confirmation action invokes the existing application flow;
confirmation never grants authority. A synchronous latch locks dispatch and
dismissal. `laboratory_catalog_write_unconfirmed`, including HTTP 409, stays an
unknown outcome. Exact reviewed RAM intent is retained across close/navigation;
there is no automatic POST retry. An explicit unchanged retry uses the same
request UUID/body. Current details and general history never establish outcome.
Only the original actor/request/subject/version/digest receipt with final actual
read proof can reconcile it. Reload discovery locates one retained cross-kind
UUID without storing body or reason; separate shared acknowledgment is required.

Scoped focus restoration chooses the connected opener, then the stable current
page action after successful refetch. Denial, unmount, route or authority changes
invalidate the old lease and cannot focus a different workspace.

Ward-round compatibility keeps old unversioned targets readable and preserves
completed original shape/payload/replayed semantics. New lab commits require a
known positive server version for every selected and expanded source. An old
draft enables an explicit same-body save with NEW UUID/current round version;
the server supplies fresh observations. No client field is added to the draft
or commit wire, and no historical version is inferred from today's catalog.

Model, HTTP-boundary, component, navigation and Ward Round regressions pass with
the actual generated client. The complete frontend run passes 4,010 tests across
402 files; all 13 serial component gates pass, including lint, build, client check,
Doctor, required local quality and bundle budgets. Synthetic responses at the HTTP seam
do not prove actual authentication, native persistence, timing or rendered behavior;
separate final native attempt 17, timing and browser receipts provide that finite
proof, with selected visual inspection and exact cleanup. The earlier 290
focused clock/denial cases remain included coverage in the final full run and are
not added to its unique 4,010-test count. The 18 Chronicle route,
13 admission-linkage and nine initial-loading controls are also included subsets.
The final V10 Alert details class change (`col-start-2 min-w-0`) repairs the Ward
completion content column without changing dispatch, consent or UUID policy;
the final rendered flow opens the newly completed note and shows its narrative.

Epoch 033 does not capture historical ordered definitions. Public creation,
definition editing/reset, composition, price, ranges and TAT remain queued.
The optional nested order result summary remains NULL and needs a later selection
policy; public result detail remains separate. Snapshot capture and the normal
migrator live-layout check before all writes are checkpoint 28 proposals only.
See [scope](../../../../../docs/v2/2026-11-04-laboratory-catalog-governance-scope.md)
and [verification](../../../../../docs/v2/2026-11-04-checkpoint-27-verification.md).
This documentation supplement is separate from the tested 1,819-file release map;
the 13 existing local frontend files remain untouched and excluded from that map.
Source-confirmed self-verification, aggregate completion and malformed result/order
ownership gaps remain checkpoint 28 work. Reviewed source-only repairs are
uncompiled and unrun; this availability slice does not resolve them.
