-- Existing assignments and command receipts retain their original null cadence.
ALTER TABLE configured_chart_assignments
    ADD COLUMN initial_interval_minutes integer,
    ADD COLUMN interval_minutes integer CHECK (interval_minutes BETWEEN 0 AND 1440);
ALTER TABLE configured_chart_assignment_changes
    ADD COLUMN interval_minutes integer CHECK (interval_minutes BETWEEN 0 AND 1440),
    ADD COLUMN result_interval_minutes integer CHECK (result_interval_minutes BETWEEN 0 AND 1440);

-- System definitions have no human publisher. Preserve historical provenance.
ALTER TABLE configured_chart_template_versions
    ALTER COLUMN published_by DROP NOT NULL,
    ALTER COLUMN client_request_id DROP NOT NULL,
    ADD CONSTRAINT monitoring_provenance CHECK ((published_by IS NULL) = (client_request_id IS NULL));

-- A paused chart must be resumed or closed before starting another.
CREATE UNIQUE INDEX monitoring_active_once ON configured_chart_assignments
    (facility_id,patient_id,template_id,scope,(COALESCE(admission_id,encounter_id,patient_id)))
    WHERE initial_interval_minutes IS NOT NULL AND status IN ('active','paused');
