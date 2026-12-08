"""Observe a real Django cancellation and its durable, actor-bound audit evidence."""

import json
from uuid import UUID

TARGET = str(UUID(int=400))
REASON = "Paired backend trial cancellation"


def request(fixture):
    return f"/api/laboratory/orders/{TARGET}/cancel/", {"cancellation_reason": REASON}


def inspect_state(ctx, fixture):
    actor = str(UUID(fixture["actor_id"]))
    state = ctx.sql("django", f"""
        SELECT json_build_object(
            'status', o.status,
            'cancelled', o.status = 'cancelled' AND o.cancelled_at IS NOT NULL,
            'reason_matches', o.cancellation_reason = '{REASON}',
            'cancelled_at', o.cancelled_at,
            'audit_total', COUNT(a.id),
            'audit_count', COUNT(a.id) FILTER (WHERE a.user_id = '{actor}'
                                                  AND a.facility_id = o.facility_id)
        )::text
        FROM laboratory_laborder o
        LEFT JOIN audit_logs a ON a.resource_type = 'LabOrder' AND a.resource_id = o.id::text
                              AND a.category = 'LABORATORY' AND a.action = 'LAB_ORDER_CANCEL'
        WHERE o.id = '{TARGET}'
        GROUP BY o.id;
    """)
    if not state:
        raise ValueError("Django cancellation fixture is missing")
    return json.loads(state)
