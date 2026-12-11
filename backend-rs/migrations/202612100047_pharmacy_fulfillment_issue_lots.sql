-- Existing single-lot and manual issue rows have no provable per-issue lot
-- association. Retain their original records without reconstructing receipts.
CREATE TABLE pharmacy_fulfillment_issues (
    id uuid PRIMARY KEY REFERENCES pharmacy_dispenses(id) ON DELETE RESTRICT,
    facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
    fulfillment_id uuid NOT NULL REFERENCES pharmacy_fulfillments(id) ON DELETE RESTRICT,
    actor_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    item_id uuid NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
    location_id uuid NOT NULL REFERENCES storage_locations(id) ON DELETE RESTRICT,
    client_request_id uuid NOT NULL CHECK (client_request_id <> '00000000-0000-0000-0000-000000000000'),
    dose_count integer NOT NULL CHECK (dose_count > 0),
    requested_dose_count integer NOT NULL,
    dispensed_dose_count_after integer NOT NULL,
    stock_units_per_dose bigint NOT NULL CHECK (stock_units_per_dose > 0),
    stock_quantity bigint NOT NULL CHECK (stock_quantity BETWEEN 1 AND 9007199254740991),
    stock_unit text NOT NULL CHECK (length(trim(stock_unit)) > 0),
    recorded_at timestamptz NOT NULL,
    CONSTRAINT pharmacy_fulfillment_issues_request_unique UNIQUE (facility_id, client_request_id),
    CHECK (dose_count <= dispensed_dose_count_after AND dispensed_dose_count_after <= requested_dose_count),
    CHECK (stock_quantity = dose_count::numeric * stock_units_per_dose)
);

CREATE INDEX pharmacy_fulfillment_issues_source_idx
    ON pharmacy_fulfillment_issues(fulfillment_id);

CREATE TABLE pharmacy_fulfillment_issue_lots (
    issue_id uuid NOT NULL REFERENCES pharmacy_fulfillment_issues(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
    sequence_number integer NOT NULL CHECK (sequence_number BETWEEN 1 AND 100),
    stock_movement_id uuid NOT NULL UNIQUE REFERENCES stock_movements(id) ON DELETE RESTRICT,
    batch_id uuid NOT NULL REFERENCES stock_batches(id) ON DELETE RESTRICT,
    batch_number text NOT NULL,
    expires_on date,
    quantity bigint NOT NULL CHECK (quantity > 0),
    balance_after bigint NOT NULL CHECK (balance_after >= 0),
    PRIMARY KEY (issue_id, sequence_number),
    UNIQUE (issue_id, batch_id)
);

CREATE FUNCTION pharmacy_fulfillment_issue_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'pharmacy_fulfillment_issue_immutable';
END $$;

CREATE TRIGGER pharmacy_fulfillment_issues_append_only
    BEFORE UPDATE OR DELETE ON pharmacy_fulfillment_issues
    FOR EACH ROW EXECUTE FUNCTION pharmacy_fulfillment_issue_append_only();
CREATE TRIGGER pharmacy_fulfillment_issue_lots_append_only
    BEFORE UPDATE OR DELETE ON pharmacy_fulfillment_issue_lots
    FOR EACH ROW EXECUTE FUNCTION pharmacy_fulfillment_issue_append_only();
CREATE TRIGGER pharmacy_fulfillment_issues_no_truncate
    BEFORE TRUNCATE ON pharmacy_fulfillment_issues
    FOR EACH STATEMENT EXECUTE FUNCTION pharmacy_fulfillment_issue_append_only();
CREATE TRIGGER pharmacy_fulfillment_issue_lots_no_truncate
    BEFORE TRUNCATE ON pharmacy_fulfillment_issue_lots
    FOR EACH STATEMENT EXECUTE FUNCTION pharmacy_fulfillment_issue_append_only();

CREATE FUNCTION pharmacy_fulfillment_issue_lot_before_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    -- Serialize publication against extra lots added using an existing issue ID.
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.issue_id::text, 214047));
    IF EXISTS (SELECT 1 FROM pharmacy_fulfillment_issues WHERE id = NEW.issue_id) THEN
        RAISE EXCEPTION 'pharmacy_fulfillment_issue_immutable';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER pharmacy_fulfillment_issue_lots_unpublished
    BEFORE INSERT ON pharmacy_fulfillment_issue_lots
    FOR EACH ROW EXECUTE FUNCTION pharmacy_fulfillment_issue_lot_before_insert();

CREATE FUNCTION pharmacy_fulfillment_issue_before_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.id::text, 214047));
    IF NOT EXISTS (
        SELECT 1
        FROM pharmacy_dispenses d JOIN pharmacy_fulfillments f
          ON f.id = NEW.fulfillment_id AND f.facility_id = d.facility_id
         AND f.patient_id = d.patient_id AND f.inventory_item_id = d.item_id
        WHERE d.id = NEW.id AND d.facility_id = NEW.facility_id
          AND d.item_id = NEW.item_id AND d.location_id = NEW.location_id
          AND d.status = 'dispensed' AND d.dispensed_by_user_id = NEW.actor_user_id
          AND d.quantity = NEW.stock_quantity AND d.stock_unit = NEW.stock_unit
          AND d.dispensed_at = NEW.recorded_at
          AND f.requested_dose_count = NEW.requested_dose_count
          AND f.dispensed_dose_count = NEW.dispensed_dose_count_after
    ) OR NOT EXISTS (
        SELECT 1 FROM pharmacy_fulfillment_issue_lots l
        WHERE l.issue_id = NEW.id
        GROUP BY l.issue_id
        HAVING count(*) = max(l.sequence_number) AND sum(l.quantity) = NEW.stock_quantity
    ) OR EXISTS (
        SELECT 1 FROM pharmacy_fulfillment_issue_lots l
        JOIN stock_movements m ON m.id = l.stock_movement_id
        JOIN stock_batches b ON b.id = l.batch_id
        WHERE l.issue_id = NEW.id AND (
            ROW(m.facility_id, m.item_id, m.location_id, m.batch_id, m.movement_type,
                m.quantity, m.balance_after, m.stock_unit, m.created_by_user_id)
            IS DISTINCT FROM ROW(NEW.facility_id, NEW.item_id, NEW.location_id, l.batch_id,
                'dispense'::text, -l.quantity, l.balance_after, NEW.stock_unit, NEW.actor_user_id)
            OR ROW(b.facility_id, b.item_id, b.location_id, b.batch_number, b.expires_on, b.quantity_on_hand)
                IS DISTINCT FROM ROW(NEW.facility_id, NEW.item_id, NEW.location_id,
                    l.batch_number, l.expires_on, l.balance_after)
        )
    ) THEN
        RAISE EXCEPTION 'pharmacy_fulfillment_issue_evidence_incomplete';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER pharmacy_fulfillment_issues_complete_evidence
    BEFORE INSERT ON pharmacy_fulfillment_issues
    FOR EACH ROW EXECUTE FUNCTION pharmacy_fulfillment_issue_before_insert();

CREATE FUNCTION pharmacy_fulfillment_issue_movement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM pharmacy_fulfillment_issue_lots WHERE stock_movement_id = OLD.id) THEN
        RAISE EXCEPTION 'pharmacy_fulfillment_issue_movement_immutable';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER pharmacy_fulfillment_issue_movement_immutable
    BEFORE UPDATE ON stock_movements
    FOR EACH ROW EXECUTE FUNCTION pharmacy_fulfillment_issue_movement_guard();

CREATE FUNCTION pharmacy_fulfillment_issue_dispense_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM pharmacy_fulfillment_issues WHERE id = OLD.id) THEN
        RAISE EXCEPTION 'pharmacy_fulfillment_issue_dispense_immutable';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER pharmacy_fulfillment_issue_dispense_immutable
    BEFORE UPDATE ON pharmacy_dispenses
    FOR EACH ROW EXECUTE FUNCTION pharmacy_fulfillment_issue_dispense_guard();
