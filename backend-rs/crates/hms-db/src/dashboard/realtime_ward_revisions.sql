-- One bounded placement window feeds both the batch wake-up fingerprint
-- and the actor-protected snapshot. No task data is returned by the sampler.
WITH ward_scope AS (
    SELECT ward.id
    FROM unnest($2::uuid[]) AS target(id)
    JOIN wards ward ON ward.id = target.id AND ward.facility_id = $1
), placements AS (
    SELECT ward.id AS ward_id, status.value AS admission_status, placement.*
    FROM ward_scope ward
    CROSS JOIN (VALUES ('admitted'), ('discharge_pending')) AS status(value)
    CROSS JOIN LATERAL (
        SELECT a.id, a.patient_id, a.placement_revision, a.admitted_at
        FROM admission_cases a
        JOIN patients p ON p.id = a.patient_id AND p.facility_id = a.facility_id
        WHERE a.facility_id = $1 AND a.ward_id = ward.id AND a.status = status.value
        ORDER BY a.admitted_at DESC, a.id DESC
        LIMIT 100
    ) placement
), placement_keys AS (
    SELECT ward_id, string_agg(
        id::text || ':' || placement_revision || ':' || admission_status,
        ',' ORDER BY admission_status, admitted_at DESC, id DESC
    ) AS fingerprint
    FROM placements
    GROUP BY ward_id
), revisions AS (
    SELECT ward.id AS ward_id, md5(concat(placement_keys.fingerprint, ';', (
        SELECT string_agg(
            task.id::text || ':' || extract(epoch FROM task.due_at) ||
            ':' || extract(epoch FROM task.updated_at),
            ',' ORDER BY task.due_at, task.id
        )
        FROM (
            SELECT t.id, t.due_at, t.updated_at
            FROM nursing_tasks t
            JOIN admission_cases a ON a.facility_id = t.facility_id
                AND a.id = t.admission_case_id AND a.patient_id = t.patient_id
                AND a.ward_id = t.service_ward_id
            JOIN patients p ON p.facility_id = a.facility_id AND p.id = a.patient_id
            WHERE t.facility_id = $1 AND t.service_ward_id = ward.id
              AND t.status = 'open' AND a.status IN ('admitted', 'discharge_pending')
            ORDER BY t.due_at, t.id
            LIMIT 100
        ) task
    ))) AS revision
    FROM ward_scope ward
    LEFT JOIN placement_keys ON placement_keys.ward_id = ward.id
)
