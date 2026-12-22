# Stock transfer requests

Rust requests use one explicitly selected active item, source and destination, a safe whole positive quantity and the exact raw unit the operator reviewed. A fresh item read confirms that basis before dispatch; the adapter never truncates a legacy multi-item array, substitutes a newly fetched unit or converts quantity. The backend rechecks exact source/unit and persists requested_unit transactionally. This creates a request, not physical movement or completion.

The existing transfer list purpose is broader than the create form and optional location-label lookup: at the current facility, InventoryView or InventoryManage with the Inventory feature is sufficient. The shared route also admits an InventoryView, InventoryManage, PharmacyDispense or ControlledSubstanceManage holder with Inventory or Pharmacy enabled and demographics visibility. The Rust route and sidebar use that exact list availability without changing inferred roles or shared authorization. The form separately keeps its narrower inventory view/manage, Inventory feature and current writable network policy. Optional labels use the existing conservative catalog-read availability; a broader list-only reader does not call a forbidden location endpoint or reuse retained labels. Recorded UUID fallback remains available. No new ordinary-password or factor requirement is added to transfers.

The route wrapper checks list availability and existing network readiness before mounting read hooks. The two compatibility list hooks accept an optional opaque scope and hash filter values; unscoped/Django callers retain their original signatures and cache behavior. A scoped pre-mount/unmount boundary clears only those scope's transfer/location list caches. Read identity/error notifications recheck the current clock before retaining a changed list or form view. Current denial hides retained content; old owner responses cannot populate the new scope. None of these UI fields grants transport or server authority.

Rust desktop cells and mobile cards show the actual request UUID, item name, quantity, request status/time and recorded requested_unit. NULL legacy units stay unrecorded; no live item fetch backfills them. Location UUIDs remain visible, with optional explicitly current labels from the bounded scoped location page. No requester identity or legacy transfer number is invented. Rust rows have no navigation into the absent detail route. Pagination describes records on the current cursor page, without a fabricated global total. Django retains its legacy columns, actions and genuine count behavior.

Request creation retains the unkeyed write-review barrier. The separately governed lifecycle supports approval, dispatch, receipt and cancellation before dispatch. Its BoardUI table and mobile cards show actions for the applicable request status when both generated command methods are available and the user has current onsite inventory management authority. Review displays the recorded quantity, raw unit and both location references. Current detail is checked on opening and before submission. Dispatch moves the full quantity out of available source stock. Receipt adds that quantity to available destination stock. Its review uses the existing authorized custody read to show each dispatched batch, expiry and quantity. The review checks those lots again before submission and the browser receives a compact action receipt.

Unconfirmed lifecycle commands retain an opaque UUID and hashed fingerprint in the shared write-review store. The current original receipt must match the action, starting status, transfer reference and request UUID before it can be reviewed. A separate acknowledgment clears the barrier. List and current detail reads cannot acknowledge the lifecycle command. Recovery submits no new stock action.

Host/transport controls use synthetic HTTP/data and real clock handling. Root separately owns actual backend/native checks and browser geometry/release acceptance.

Epoch 055 adds separately governed isolation and independent source release.
The review displays immutable dispatch lots and asks for explicit counts of
physically isolated and unlocated stock. Isolation closes ordinary receipt
without changing available stock. A different manager can review an entire
eligible source-isolated lot with a known current expiry, exact physical count
and fresh credential proof. Only a confirmed source release records usable
stock. The two actions share an original-receipt family separate from routine
transfer changes. Refreshing current isolation cannot acknowledge an unknown
command.
