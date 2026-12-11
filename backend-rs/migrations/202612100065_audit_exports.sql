-- Bounded local administrative audit snapshots. No actor, patient, resource
-- identifier, request correlation, or audit metadata belongs in the projection.
CREATE TABLE audit_export_results (
    facility_id uuid NOT NULL,
    actor_user_id uuid NOT NULL,
    request_id uuid NOT NULL CHECK (request_id <> '00000000-0000-0000-0000-000000000000'),
    start_date date NOT NULL,
    end_date date NOT NULL,
    prepared_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    events jsonb NOT NULL,
    PRIMARY KEY (facility_id, actor_user_id, request_id),
    FOREIGN KEY (facility_id, actor_user_id) REFERENCES users (facility_id, id) ON DELETE CASCADE,
    CHECK (end_date >= start_date AND end_date - start_date <= 6),
    CHECK (expires_at = prepared_at + interval '15 minutes'),
    CHECK (jsonb_typeof(events) = 'array' AND jsonb_array_length(events) <= 250)
);

CREATE INDEX audit_export_results_active_by_actor_idx
    ON audit_export_results (facility_id, actor_user_id, expires_at);

-- Retain the original request evidence even after pruning an expired payload.
CREATE UNIQUE INDEX audit_export_prepared_request_idx
    ON audit_events (facility_id, actor_user_id, resource_id)
    WHERE event_type = 'admin.audit_export.prepared';

CREATE FUNCTION audit_export_result_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.expires_at <= clock_timestamp() OR NOT EXISTS (
            SELECT 1 FROM users WHERE facility_id=OLD.facility_id AND id=OLD.actor_user_id
        ) THEN
            RETURN OLD;
        END IF;
    END IF;
    RAISE EXCEPTION 'audit_export_result_immutable';
END $$;

CREATE TRIGGER audit_export_result_immutable
    BEFORE UPDATE OR DELETE ON audit_export_results
    FOR EACH ROW EXECUTE FUNCTION audit_export_result_immutable();

CREATE TRIGGER audit_export_result_no_truncate
    BEFORE TRUNCATE ON audit_export_results
    FOR EACH STATEMENT EXECUTE FUNCTION audit_export_result_immutable();
