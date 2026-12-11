-- A new binding observes its retained current source. Existing bindings have no
-- recorded historical definition and must never be retrospectively populated.
ALTER TABLE lab_order_tests
    ADD COLUMN definition_snapshot_state text NOT NULL DEFAULT 'legacy_unknown',
    ADD COLUMN definition_catalog_version bigint,
    ADD COLUMN definition_captured_at timestamptz,
    ADD COLUMN definition_code text,
    ADD COLUMN definition_name text,
    ADD COLUMN definition_category text,
    ADD COLUMN definition_specimen_type text,
    ADD COLUMN definition_result_unit text;

-- A versioned pure predicate keeps the exact constraint/function seam auditable.
CREATE FUNCTION laboratory_ordered_definition_valid(
    state text, catalog_version bigint, captured_at timestamptz, code text,
    name text, category text, specimen_type text, result_unit text
) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
    SELECT ((state = 'legacy_unknown'
        AND catalog_version IS NULL AND captured_at IS NULL
        AND code IS NULL AND name IS NULL AND category IS NULL
        AND specimen_type IS NULL AND result_unit IS NULL)
    OR (state = 'captured' AND catalog_version IS NOT NULL AND catalog_version > 0
        AND captured_at IS NOT NULL AND isfinite(captured_at)
        AND code IS NOT NULL AND name IS NOT NULL AND specimen_type IS NOT NULL)) IS TRUE
$$;
ALTER TABLE lab_order_tests ADD CONSTRAINT laboratory_ordered_definition_shape CHECK (
    laboratory_ordered_definition_valid(definition_snapshot_state, definition_catalog_version,
        definition_captured_at, definition_code, definition_name, definition_category,
        definition_specimen_type, definition_result_unit)
);

-- Additive to033: do not replace its independently validated source guard.
-- The lock order is order -> exact existing binding -> current test. No panel
-- lock is acquired here, so complete panel selection remains the producer's job.
CREATE FUNCTION laboratory_ordered_definition_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    facility uuid;
    retained lab_order_tests%ROWTYPE;
    source lab_tests%ROWTYPE;
BEGIN
    IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
        RAISE EXCEPTION 'laboratory_ordered_definition_retained';
    END IF;
    IF TG_OP = 'UPDATE' THEN
        IF ROW(NEW.order_id, NEW.test_id) IS DISTINCT FROM ROW(OLD.order_id, OLD.test_id)
            OR ROW(NEW.definition_snapshot_state, NEW.definition_catalog_version,
                NEW.definition_captured_at, NEW.definition_code, NEW.definition_name,
                NEW.definition_category, NEW.definition_specimen_type, NEW.definition_result_unit)
            IS DISTINCT FROM ROW(OLD.definition_snapshot_state, OLD.definition_catalog_version,
                OLD.definition_captured_at, OLD.definition_code, OLD.definition_name,
                OLD.definition_category, OLD.definition_specimen_type, OLD.definition_result_unit) THEN
            RAISE EXCEPTION 'laboratory_ordered_definition_immutable';
        END IF;
        RETURN NEW;
    END IF;

    SELECT facility_id INTO facility FROM lab_orders WHERE id = NEW.order_id FOR SHARE NOWAIT;
    IF NOT FOUND THEN RAISE EXCEPTION 'laboratory_order_source_unavailable'; END IF;
    -- Serialize otherwise invisible concurrent inserts of this exact identity.
    -- A busy proof fails definitely; it does not wait on an uncommitted duplicate.
    IF NOT pg_try_advisory_xact_lock(hashtextextended(
        'laboratory-ordered-definition:' || NEW.order_id::text || ':' || NEW.test_id::text, 0)) THEN
        RAISE EXCEPTION 'laboratory_order_source_busy' USING ERRCODE = '55P03';
    END IF;
    SELECT * INTO retained FROM lab_order_tests
        WHERE order_id = NEW.order_id AND test_id = NEW.test_id FOR KEY SHARE NOWAIT;
    IF FOUND THEN
        -- An existing no-op retains its original unknown/captured observation,
        -- including when EXCLUDED was hostile or the current source is inactive.
        NEW.definition_snapshot_state := retained.definition_snapshot_state;
        NEW.definition_catalog_version := retained.definition_catalog_version;
        NEW.definition_captured_at := retained.definition_captured_at;
        NEW.definition_code := retained.definition_code;
        NEW.definition_name := retained.definition_name;
        NEW.definition_category := retained.definition_category;
        NEW.definition_specimen_type := retained.definition_specimen_type;
        NEW.definition_result_unit := retained.definition_result_unit;
        RETURN NEW;
    END IF;
    IF NEW.definition_snapshot_state IS DISTINCT FROM 'legacy_unknown'
        OR NEW.definition_catalog_version IS NOT NULL OR NEW.definition_captured_at IS NOT NULL
        OR NEW.definition_code IS NOT NULL OR NEW.definition_name IS NOT NULL
        OR NEW.definition_category IS NOT NULL OR NEW.definition_specimen_type IS NOT NULL
        OR NEW.definition_result_unit IS NOT NULL THEN
        RAISE EXCEPTION 'laboratory_ordered_definition_server_derived';
    END IF;
    SELECT * INTO source FROM lab_tests
        WHERE id = NEW.test_id AND facility_id = facility AND is_active FOR SHARE NOWAIT;
    IF NOT FOUND OR source.version <= 0 THEN
        RAISE EXCEPTION 'laboratory_order_source_unavailable';
    END IF;
    NEW.definition_snapshot_state := 'captured';
    NEW.definition_catalog_version := source.version;
    NEW.definition_captured_at := clock_timestamp();
    NEW.definition_code := source.code;
    NEW.definition_name := source.name;
    NEW.definition_category := source.category;
    NEW.definition_specimen_type := source.specimen_type;
    NEW.definition_result_unit := source.result_unit;
    RETURN NEW;
END $$;

CREATE TRIGGER laboratory_ordered_definition_guard
    BEFORE INSERT OR UPDATE OR DELETE ON lab_order_tests
    FOR EACH ROW EXECUTE FUNCTION laboratory_ordered_definition_guard();
CREATE TRIGGER laboratory_ordered_definition_truncate_guard
    BEFORE TRUNCATE ON lab_order_tests
    FOR EACH STATEMENT EXECUTE FUNCTION laboratory_ordered_definition_guard();

-- Existing result documents are disposable producer projections, never history.
-- Repair only exact owned result documents and retain UUID/unrelated metadata.
-- New bindings/normal rebuilds use the same captured/local-current label rule.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM search_documents d JOIN lab_results r ON r.id = d.resource_id
        WHERE d.resource_type = 'laboratory'
          AND (d.facility_id IS DISTINCT FROM r.facility_id
            OR d.patient_id IS DISTINCT FROM r.patient_id
            OR d.metadata->>'source_table' IS DISTINCT FROM 'lab_results')
    ) THEN RAISE EXCEPTION 'laboratory_result_search_owner_mismatch'; END IF;
    UPDATE search_documents d SET
        title = COALESCE(t.name, 'Laboratory test') || ' result',
        search_text = concat_ws(' ', p.patient_code, p.first_name, p.last_name, t.code,
            COALESCE(t.name, 'Laboratory test'), r.status),
        metadata = d.metadata || jsonb_build_object('source_table', 'lab_results',
            'test_id', r.test_id, 'test_name', COALESCE(t.name, 'Laboratory test')),
        feature_key = 'laboratory', permission_code = 'laboratory.result.verify',
        requires_patient_demographics = true
    FROM lab_results r
    JOIN patients p ON p.id = r.patient_id AND p.facility_id = r.facility_id
    LEFT JOIN lab_tests t ON t.id = r.test_id AND t.facility_id = r.facility_id
    WHERE d.resource_type = 'laboratory' AND d.resource_id = r.id
      AND d.facility_id = r.facility_id AND d.patient_id = r.patient_id
      AND d.metadata->>'source_table' = 'lab_results';
END $$;
