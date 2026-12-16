-- Execute after the shared revision CTE in the same statement. Never
-- attach a more recent placement or task to an earlier sampled revision.
SELECT revision, COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
        'admission_id', p.id,
        'admission_status', p.admission_status,
        'placement_revision', p.placement_revision,
        'open_tasks', counts.open_tasks,
        'overdue', counts.overdue,
        'next_nursing_task_due_at', counts.next_due,
        'truncated', COALESCE(counts.inconsistent, false),
        'tasks', COALESCE(task_page.tasks, '[]'::jsonb)
    ) ORDER BY p.admission_status, p.admitted_at DESC, p.id DESC)
    FROM placements p
    CROSS JOIN LATERAL (
        -- Match ward_board_list_select. A malformed or out-of-scope open
        -- task prevents a patch rather than producing a partial total.
        SELECT count(*) AS open_tasks,
               count(*) FILTER (WHERE t.due_at <= now()) AS overdue,
               min(t.due_at) AS next_due,
               bool_or(t.patient_id <> p.patient_id OR t.service_ward_id <> p.ward_id) AS inconsistent
        FROM nursing_tasks t
        WHERE t.facility_id = $1 AND t.admission_case_id = p.id AND t.status = 'open'
    ) counts
    CROSS JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_array(t.id, t.status, t.updated_at)
                         ORDER BY t.status, t.id) AS tasks
        FROM (
            SELECT id, status, updated_at
            FROM nursing_tasks
            WHERE facility_id = $1 AND admission_case_id = p.id
              AND patient_id = p.patient_id AND service_ward_id = p.ward_id
            ORDER BY status, id
            LIMIT 21
        ) t
    ) task_page
    WHERE p.ward_id = revisions.ward_id
), '[]'::jsonb)
FROM revisions
