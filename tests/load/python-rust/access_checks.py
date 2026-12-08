"""Check facility and patient authorization with the trial's disposable clinical actors."""
from importlib import import_module
from uuid import UUID


def check(ctx, arm, fixture, token):
    mod = import_module(arm + "_write")
    home_write, payload = mod.request(fixture)
    home_read = home_write.rsplit("/cancel", 1)[0] + ("/" if arm == "django" else "")
    foreign_write = home_write.replace(mod.TARGET, str(UUID(int=401)))
    initial, _ = ctx.http(arm, "GET", home_read, token)
    anonymous, _ = ctx.http(arm, "POST", home_write, body=payload)
    foreign, _ = ctx.http(arm, "POST", foreign_write, token, payload)
    if initial != 200 or anonymous not in (401, 403) or foreign not in (403, 404):
        raise RuntimeError(f"{arm} facility or anonymous authorization check failed")

    # Remove the grant specific to this backend on the fresh synthetic fixture.
    # Restart the API before using the same authenticated session so this check
    # measures policy enforcement without an in-process permissions cache.
    if arm == "django":
        change = ("UPDATE wards_encounter SET practitioner_id = NULL WHERE "
                  "facility_id = (SELECT id FROM core_facility WHERE code='TRIAL') RETURNING 1")
        table = "laboratory_laborder"
    else:
        from rust_read import ACTOR
        change = (f"DELETE FROM user_patient_visibility WHERE user_id='{ACTOR}' "
                  "AND visibility='demographics' RETURNING 1")
        table = "lab_orders"
    if ctx.sql(arm, change) != "1":
        raise RuntimeError(f"{arm} synthetic fixture had unexpected patient grants")
    ctx.restart(arm)
    patient_read, _ = ctx.http(arm, "GET", home_read, token)
    patient_write, _ = ctx.http(arm, "POST", home_write, token, payload)
    if patient_read not in (403, 404) or patient_write not in (403, 404):
        raise RuntimeError(f"{arm} missing patient grant returned {patient_read}/{patient_write}")
    state = ctx.sql(arm, f"SELECT count(*) FROM {table} WHERE status='ordered' AND cancelled_at IS NULL")
    if state != "401":
        raise RuntimeError(f"{arm} denied write altered the order fixture")
    return {"authorized_detail": initial, "anonymous_write": anonymous, "foreign_write": foreign,
            "missing_patient_grant_detail": patient_read, "missing_patient_grant_write": patient_write,
            "orders_still_ordered": int(state)}
