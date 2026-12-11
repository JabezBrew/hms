-- Preserve earlier rows without inventing their original assignment.
ALTER TABLE admission_advisories
    ADD COLUMN assigned_role text CHECK (
        assigned_role IN ('pharmacy', 'laboratory', 'nursing', 'admission_operations')
    );

CREATE INDEX admission_advisories_pending_role_idx
    ON admission_advisories (facility_id, assigned_role, created_at DESC, id DESC)
    WHERE status = 'pending' AND assigned_role IS NOT NULL;

CREATE FUNCTION admission_advisory_assignment_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'admission_advisory_assignment_immutable';
END $$;

CREATE TRIGGER admission_advisory_assignment_immutable
    BEFORE UPDATE OF assigned_role ON admission_advisories
    FOR EACH ROW WHEN (OLD.assigned_role IS DISTINCT FROM NEW.assigned_role)
    EXECUTE FUNCTION admission_advisory_assignment_immutable();
