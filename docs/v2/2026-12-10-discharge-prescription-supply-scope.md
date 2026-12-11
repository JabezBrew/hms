# Take-home prescription supply

Migration 050 adds separate reviewed orders and stock issue receipts for
prescriptions linked to the selected discharge. These records do not create or
complete any MAR dose. The prescriber reviews a current prescription, its linked
inventory item and the total whole units to send home. The pharmacy issues that
exact quantity from a selected active location. Each issue retains its pharmacy
dispense, the stock movements that supplied it, the issuing actor, and the
original request reference.

If the pharmacy issue response is lost, reopening the pharmacy queue lets the
issuing pharmacist find and acknowledge the original receipt after signing in
with current access. Receipt recovery matches the saved discharge, prescription,
location, quantity, unit and request. The browser retains the opaque request
reference and existing salted hashes. A queue refresh or an absent receipt
leaves the original issue unresolved.

Every applicable prescription must have current matching evidence before
pharmacy clearance completes. A held prescription requires clinical review.
Stopping a prescription retires it from clearance while retaining its original
order and dispensing history. Corrections require a reviewed replacement
prescription. The team should review any supply already issued before
authorizing replacement stock.

Older discharges with only the pharmacy-required flag remain unresolved until
the current team reconciles the actual take-home prescriptions. Record any
medication that still needs supply against the exact current discharge and
review its quantity before issuance. Consult the patient and pharmacist when
medication may already have been collected. Generic dispensary history and
earlier bedside supply never establish this clearance. An authorized decision
to proceed without complete evidence uses the existing recorded override and
retains its separate overridden status.

Completed historical discharge states stay recorded. Newly evaluated blocker
projections use the current explicit evidence rules. Controlled medications
remain subject to their existing dedicated workflow.
