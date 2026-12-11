CREATE TABLE discharge_prescription_supply_orders (
    id uuid PRIMARY KEY,
    facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
    patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
    admission_case_id uuid NOT NULL REFERENCES admission_cases(id) ON DELETE RESTRICT,
    discharge_case_id uuid NOT NULL REFERENCES discharge_cases(id) ON DELETE RESTRICT,
    prescription_id uuid NOT NULL UNIQUE REFERENCES prescriptions(id) ON DELETE RESTRICT,
    item_id uuid NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
    quantity bigint NOT NULL CHECK (quantity BETWEEN 1 AND 9007199254740991),
    stock_unit text NOT NULL CHECK (char_length(stock_unit) BETWEEN 1 AND 100),
    source_signature jsonb NOT NULL,
    expected_snapshot_token text NOT NULL CHECK (expected_snapshot_token ~ '^[0-9a-f]{64}$'),
    ordered_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    client_request_id uuid NOT NULL,
    ordered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (facility_id, ordered_by_user_id, client_request_id)
);

CREATE INDEX discharge_supply_orders_facility_case_idx
ON discharge_prescription_supply_orders(facility_id, discharge_case_id, prescription_id);

CREATE INDEX discharge_supply_prescriptions_case_idx
ON prescriptions(facility_id, discharge_case_id, id)
WHERE discharge_case_id IS NOT NULL AND status <> 'stopped';

CREATE TABLE discharge_prescription_supply_issues (
    id uuid PRIMARY KEY,
    facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
    supply_order_id uuid NOT NULL UNIQUE REFERENCES discharge_prescription_supply_orders(id) ON DELETE RESTRICT,
    location_id uuid NOT NULL REFERENCES storage_locations(id) ON DELETE RESTRICT,
    dispense_id uuid NOT NULL UNIQUE REFERENCES pharmacy_dispenses(id) ON DELETE RESTRICT,
    issued_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    client_request_id uuid NOT NULL,
    issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (facility_id, issued_by_user_id, client_request_id)
);

CREATE TABLE discharge_prescription_supply_issue_lots (
    issue_id uuid NOT NULL REFERENCES discharge_prescription_supply_issues(id) ON DELETE RESTRICT,
    position integer NOT NULL CHECK (position > 0),
    stock_movement_id uuid NOT NULL UNIQUE REFERENCES stock_movements(id) ON DELETE RESTRICT,
    PRIMARY KEY (issue_id, position)
);

CREATE FUNCTION discharge_prescription_supply_retain_evidence() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'discharge_supply_evidence_immutable';
END
$$;

CREATE TRIGGER discharge_supply_orders_immutable
BEFORE UPDATE OR DELETE ON discharge_prescription_supply_orders
FOR EACH ROW EXECUTE FUNCTION discharge_prescription_supply_retain_evidence();

CREATE TRIGGER discharge_supply_issues_immutable
BEFORE UPDATE OR DELETE ON discharge_prescription_supply_issues
FOR EACH ROW EXECUTE FUNCTION discharge_prescription_supply_retain_evidence();

CREATE TRIGGER discharge_supply_issue_lots_immutable
BEFORE UPDATE OR DELETE ON discharge_prescription_supply_issue_lots
FOR EACH ROW EXECUTE FUNCTION discharge_prescription_supply_retain_evidence();

CREATE FUNCTION discharge_prescription_supply_source_signature(source prescriptions) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT AS $$
    SELECT jsonb_build_array(
        source.encounter_id, source.visit_id, source.medication_name, source.dose,
        source.route, source.frequency, source.inventory_item_id, source.start_date,
        source.duration_days, extract(epoch FROM source.first_dose_at), source.prn_policy,
        source.scheduled_stock_policy, source.instructions, source.reason
    );
$$;

-- Current clearance only accepts the exact take-home order and its issue.
-- Generic pharmacy dispenses and bedside MAR supply carry no such linkage.
CREATE FUNCTION discharge_prescription_supply_clearance(
    facility uuid, discharge uuid, admission uuid, patient uuid, legacy_required boolean
) RETURNS TABLE (required boolean, completed_at timestamptz)
LANGUAGE sql STABLE AS $$
    SELECT legacy_required OR count(p.id) > 0,
        CASE WHEN count(p.id) > 0 AND count(p.id) = count(issue.id)
            THEN max(issue.issued_at) END
    FROM prescriptions p
    LEFT JOIN discharge_prescription_supply_orders o
        ON o.facility_id = p.facility_id AND o.patient_id = p.patient_id
        AND o.discharge_case_id = p.discharge_case_id AND o.admission_case_id = admission
        AND o.prescription_id = p.id AND o.item_id = p.inventory_item_id
        AND p.status IN ('active', 'completed')
        AND o.source_signature = discharge_prescription_supply_source_signature(p)
    LEFT JOIN discharge_prescription_supply_issues issue
        ON issue.facility_id = o.facility_id AND issue.supply_order_id = o.id
        AND EXISTS (
            SELECT 1 FROM pharmacy_dispenses dispense
            WHERE dispense.id = issue.dispense_id AND dispense.facility_id = o.facility_id
                AND dispense.patient_id = o.patient_id AND dispense.item_id = o.item_id
                AND dispense.location_id = issue.location_id AND dispense.quantity = o.quantity
                AND dispense.stock_unit = o.stock_unit AND dispense.status = 'dispensed'
                AND dispense.dispensed_by_user_id = issue.issued_by_user_id
        )
        AND EXISTS (
            SELECT 1 FROM discharge_prescription_supply_issue_lots lot
            JOIN stock_movements movement ON movement.id = lot.stock_movement_id
            WHERE lot.issue_id = issue.id
            HAVING sum(movement.quantity) = -o.quantity
                AND bool_and(movement.facility_id = o.facility_id AND movement.item_id = o.item_id
                    AND movement.location_id = issue.location_id AND movement.stock_unit IS NOT NULL
                    AND movement.stock_unit = o.stock_unit AND movement.quantity < 0
                    AND movement.movement_type = 'dispense'
                    AND movement.reason = 'discharge_prescription_supply'
                    AND movement.created_by_user_id IS NOT NULL
                    AND movement.created_by_user_id = issue.issued_by_user_id)
        )
    JOIN discharge_cases d ON d.id = p.discharge_case_id AND d.facility_id = p.facility_id
        AND d.patient_id = p.patient_id AND d.admission_case_id = admission
    WHERE p.facility_id = facility AND p.discharge_case_id = discharge
        AND p.patient_id = patient AND p.status <> 'stopped';
$$;

CREATE FUNCTION discharge_prescription_supply_fence_source() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    retained_case uuid;
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.discharge_case_id IS NOT NULL
       AND ROW(OLD.discharge_case_id, OLD.facility_id, OLD.patient_id)
           IS DISTINCT FROM ROW(NEW.discharge_case_id, NEW.facility_id, NEW.patient_id) THEN
        RAISE EXCEPTION 'discharge_prescription_scope_immutable';
    END IF;
    IF NEW.discharge_case_id IS NOT NULL THEN
        SELECT id INTO retained_case FROM discharge_cases
        WHERE id = NEW.discharge_case_id AND facility_id = NEW.facility_id
            AND patient_id = NEW.patient_id
        FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'discharge_prescription_scope_invalid';
        END IF;
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER discharge_prescription_supply_insert_fence
BEFORE INSERT ON prescriptions
FOR EACH ROW WHEN (NEW.discharge_case_id IS NOT NULL)
EXECUTE FUNCTION discharge_prescription_supply_fence_source();

CREATE TRIGGER discharge_prescription_supply_update_fence
BEFORE UPDATE ON prescriptions
FOR EACH ROW WHEN (OLD.discharge_case_id IS NOT NULL OR NEW.discharge_case_id IS NOT NULL)
EXECUTE FUNCTION discharge_prescription_supply_fence_source();
