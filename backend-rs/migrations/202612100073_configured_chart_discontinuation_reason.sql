ALTER TABLE configured_chart_assignment_changes
    ADD COLUMN discontinuation_reason text,
    ADD CONSTRAINT configured_chart_change_discontinuation_reason_check CHECK (
        discontinuation_reason IS NULL OR (
            status = 'discontinued'
            AND char_length(discontinuation_reason) BETWEEN 1 AND 1000
            AND discontinuation_reason ~ '[^[:space:]]'
        )
    );

CREATE UNIQUE INDEX configured_chart_assignment_discontinuation_idx
    ON configured_chart_assignment_changes (facility_id, patient_id, assignment_id, expected_version)
    WHERE status = 'discontinued';

CREATE FUNCTION configured_chart_assignment_change_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'configured_chart_assignment_change_immutable';
END $$;

CREATE TRIGGER configured_chart_assignment_change_immutable
    BEFORE UPDATE OR DELETE ON configured_chart_assignment_changes
    FOR EACH ROW EXECUTE FUNCTION configured_chart_assignment_change_immutable();

CREATE TRIGGER configured_chart_assignment_change_no_truncate
    BEFORE TRUNCATE ON configured_chart_assignment_changes
    FOR EACH STATEMENT EXECUTE FUNCTION configured_chart_assignment_change_immutable();
