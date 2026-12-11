-- Breaking epoch 036: the stored transfer status now represents physical custody
-- for governed commands. Existing rows and their nullable recorded units are preserved.
CREATE FUNCTION stock_transfer_transition_valid(command_action text, before_status text, after_status text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
    SELECT
        (command_action = 'approve' AND before_status = 'requested' AND after_status = 'approved')
        OR (command_action = 'dispatch' AND before_status = 'approved' AND after_status = 'in_transit')
        OR (command_action = 'receive' AND before_status = 'in_transit' AND after_status = 'completed')
        OR (command_action = 'cancel' AND before_status IN ('requested', 'approved') AND after_status = 'cancelled');
$$;

CREATE FUNCTION stock_transfer_allocation_no_valid(ordinal smallint)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
    SELECT ordinal BETWEEN 1 AND 500;
$$;

CREATE TABLE stock_transfer_commands (
    facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
    client_request_id uuid NOT NULL CHECK (client_request_id <> '00000000-0000-0000-0000-000000000000'),
    transfer_id uuid NOT NULL REFERENCES stock_transfers(id) ON DELETE RESTRICT,
    actor_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    action text NOT NULL,
    expected_status text NOT NULL,
    status text NOT NULL,
    recorded_at timestamptz NOT NULL,
    PRIMARY KEY (facility_id, client_request_id),
    UNIQUE (transfer_id, status),
    CONSTRAINT stock_transfer_command_transition
        CHECK (stock_transfer_transition_valid(action, expected_status, status))
);

CREATE TABLE stock_transfer_dispatch_allocations (
    transfer_id uuid NOT NULL,
    allocation_no smallint NOT NULL CONSTRAINT stock_transfer_allocation_bound CHECK (stock_transfer_allocation_no_valid(allocation_no)),
    source_batch_id uuid NOT NULL REFERENCES stock_batches(id) ON DELETE RESTRICT,
    out_movement_id uuid NOT NULL UNIQUE REFERENCES stock_movements(id) ON DELETE RESTRICT,
    quantity bigint NOT NULL CHECK (quantity BETWEEN 1 AND 9007199254740991),
    batch_number text NOT NULL,
    expires_on date,
    source_balance_after bigint NOT NULL CHECK (source_balance_after >= 0),
    command_status text NOT NULL GENERATED ALWAYS AS ('in_transit'::text) STORED,
    PRIMARY KEY (transfer_id, allocation_no),
    UNIQUE (transfer_id, source_batch_id),
    FOREIGN KEY (transfer_id, command_status) REFERENCES stock_transfer_commands(transfer_id, status)
        ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE stock_transfer_receipt_allocations (
    transfer_id uuid NOT NULL,
    allocation_no smallint NOT NULL,
    destination_batch_id uuid NOT NULL UNIQUE REFERENCES stock_batches(id) ON DELETE RESTRICT,
    in_movement_id uuid NOT NULL UNIQUE REFERENCES stock_movements(id) ON DELETE RESTRICT,
    command_status text NOT NULL GENERATED ALWAYS AS ('completed'::text) STORED,
    PRIMARY KEY (transfer_id, allocation_no),
    FOREIGN KEY (transfer_id, allocation_no)
        REFERENCES stock_transfer_dispatch_allocations(transfer_id, allocation_no) ON DELETE RESTRICT,
    FOREIGN KEY (transfer_id, command_status) REFERENCES stock_transfer_commands(transfer_id, status)
        ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX stock_transfer_dispatch_source_batch_idx
    ON stock_transfer_dispatch_allocations(source_batch_id);

CREATE FUNCTION stock_transfer_evidence_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'stock_transfer_evidence_immutable';
END $$;

CREATE TRIGGER stock_transfer_commands_immutable
    BEFORE UPDATE OR DELETE ON stock_transfer_commands
    FOR EACH ROW EXECUTE FUNCTION stock_transfer_evidence_immutable();
CREATE TRIGGER stock_transfer_commands_no_truncate
    BEFORE TRUNCATE ON stock_transfer_commands
    FOR EACH STATEMENT EXECUTE FUNCTION stock_transfer_evidence_immutable();
CREATE TRIGGER stock_transfer_dispatch_immutable
    BEFORE UPDATE OR DELETE ON stock_transfer_dispatch_allocations
    FOR EACH ROW EXECUTE FUNCTION stock_transfer_evidence_immutable();
CREATE TRIGGER stock_transfer_dispatch_no_truncate
    BEFORE TRUNCATE ON stock_transfer_dispatch_allocations
    FOR EACH STATEMENT EXECUTE FUNCTION stock_transfer_evidence_immutable();
CREATE TRIGGER stock_transfer_receipt_immutable
    BEFORE UPDATE OR DELETE ON stock_transfer_receipt_allocations
    FOR EACH ROW EXECUTE FUNCTION stock_transfer_evidence_immutable();
CREATE TRIGGER stock_transfer_receipt_no_truncate
    BEFORE TRUNCATE ON stock_transfer_receipt_allocations
    FOR EACH STATEMENT EXECUTE FUNCTION stock_transfer_evidence_immutable();

CREATE FUNCTION stock_transfer_guard_linked_movement() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM stock_transfer_dispatch_allocations WHERE out_movement_id = OLD.id)
       OR EXISTS (SELECT 1 FROM stock_transfer_receipt_allocations WHERE in_movement_id = OLD.id) THEN
        RAISE EXCEPTION 'stock_transfer_movement_immutable';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER stock_transfer_linked_movement_immutable
    BEFORE UPDATE OR DELETE ON stock_movements
    FOR EACH ROW EXECUTE FUNCTION stock_transfer_guard_linked_movement();

CREATE FUNCTION stock_transfer_guard_linked_batch() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF ROW(OLD.id, OLD.facility_id, OLD.item_id, OLD.location_id, OLD.batch_number, OLD.expires_on, OLD.received_unit)
       IS DISTINCT FROM
       ROW(NEW.id, NEW.facility_id, NEW.item_id, NEW.location_id, NEW.batch_number, NEW.expires_on, NEW.received_unit)
       AND (
           EXISTS (SELECT 1 FROM stock_transfer_dispatch_allocations WHERE source_batch_id = OLD.id)
           OR EXISTS (SELECT 1 FROM stock_transfer_receipt_allocations WHERE destination_batch_id = OLD.id)
       ) THEN
        RAISE EXCEPTION 'stock_transfer_batch_identity_immutable';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER stock_transfer_linked_batch_identity
    BEFORE UPDATE OF id, facility_id, item_id, location_id, batch_number, expires_on, received_unit ON stock_batches
    FOR EACH ROW EXECUTE FUNCTION stock_transfer_guard_linked_batch();

CREATE FUNCTION stock_transfer_validate_dispatch() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    -- Stabilize the linked movement until evidence becomes visible at commit.
    PERFORM m.id FROM stock_movements m JOIN new_lots a ON a.out_movement_id = m.id
    ORDER BY m.id FOR SHARE OF m;
    IF EXISTS (
        SELECT 1 FROM new_lots a
        JOIN stock_transfers t ON t.id = a.transfer_id
        JOIN stock_batches b ON b.id = a.source_batch_id
        JOIN stock_movements m ON m.id = a.out_movement_id
        WHERE t.status <> 'approved'
           OR (b.received_unit IS NOT NULL AND b.received_unit IS DISTINCT FROM t.requested_unit)
           OR m.stock_unit IS DISTINCT FROM t.requested_unit
           OR ROW(b.facility_id,b.item_id,b.location_id,b.batch_number,b.expires_on,b.quantity_on_hand)
              IS DISTINCT FROM ROW(t.facility_id,t.item_id,t.from_location_id,a.batch_number,a.expires_on,a.source_balance_after)
           OR ROW(m.facility_id,m.item_id,m.location_id,m.batch_id,m.movement_type,m.quantity,m.balance_after,m.reason)
              IS DISTINCT FROM ROW(t.facility_id,t.item_id,t.from_location_id,a.source_batch_id,'transfer_out'::text,-a.quantity,a.source_balance_after,'stock_transfer_dispatch'::text)
    ) THEN
        RAISE EXCEPTION 'stock_transfer_dispatch_invalid';
    END IF;
    -- The deferred command FK will reject nonexistent parents, but must also
    -- exclude an append to an already dispatched transfer (the status check).
    RETURN NULL;
END $$;

CREATE TRIGGER stock_transfer_dispatch_validate
    AFTER INSERT ON stock_transfer_dispatch_allocations
    REFERENCING NEW TABLE AS new_lots
    FOR EACH STATEMENT EXECUTE FUNCTION stock_transfer_validate_dispatch();

CREATE FUNCTION stock_transfer_validate_receipt() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM m.id FROM stock_movements m JOIN new_lots a ON a.in_movement_id = m.id
    ORDER BY m.id FOR SHARE OF m;
    IF EXISTS (
        SELECT 1 FROM new_lots a
        JOIN stock_transfers t ON t.id = a.transfer_id
        JOIN stock_transfer_dispatch_allocations d USING (transfer_id,allocation_no)
        JOIN stock_batches b ON b.id = a.destination_batch_id
        JOIN stock_movements m ON m.id = a.in_movement_id
        WHERE t.status <> 'in_transit'
           OR b.received_unit IS DISTINCT FROM t.requested_unit
           OR m.stock_unit IS DISTINCT FROM t.requested_unit
           OR ROW(b.facility_id,b.item_id,b.location_id,b.batch_number,b.expires_on,b.quantity_on_hand)
              IS DISTINCT FROM ROW(t.facility_id,t.item_id,t.to_location_id,d.batch_number,d.expires_on,d.quantity)
           OR ROW(m.facility_id,m.item_id,m.location_id,m.batch_id,m.movement_type,m.quantity,m.balance_after,m.reason)
              IS DISTINCT FROM ROW(t.facility_id,t.item_id,t.to_location_id,a.destination_batch_id,'transfer_in'::text,d.quantity,d.quantity,'stock_transfer_receive'::text)
    ) THEN
        RAISE EXCEPTION 'stock_transfer_receipt_invalid';
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER stock_transfer_receipt_validate
    AFTER INSERT ON stock_transfer_receipt_allocations
    REFERENCING NEW TABLE AS new_lots
    FOR EACH STATEMENT EXECUTE FUNCTION stock_transfer_validate_receipt();

CREATE FUNCTION stock_transfer_validate_command() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM t.id FROM stock_transfers t
    JOIN users u ON u.id = NEW.actor_user_id AND u.facility_id = NEW.facility_id AND u.is_active
    WHERE t.id = NEW.transfer_id AND t.facility_id = NEW.facility_id
      AND t.status = NEW.expected_status
      AND t.requested_unit IS NOT NULL AND length(btrim(t.requested_unit)) > 0
      AND t.quantity BETWEEN 1 AND 9007199254740991 AND t.from_location_id <> t.to_location_id
      AND (NEW.action = 'cancel' OR (
          EXISTS (
              SELECT 1 FROM inventory_items i WHERE i.id = t.item_id AND i.facility_id = t.facility_id
                AND i.is_active AND NOT i.controlled AND i.item_type IN ('medication','supply')
                AND i.unit = t.requested_unit
          )
          AND (SELECT count(*) FROM storage_locations l WHERE l.facility_id = t.facility_id AND l.is_active
               AND l.id IN (t.from_location_id,t.to_location_id)) = 2
      ))
    FOR NO KEY UPDATE OF t;
    IF NOT FOUND THEN RAISE EXCEPTION 'stock_transfer_command_source_invalid'; END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER stock_transfer_command_validate
    BEFORE INSERT ON stock_transfer_commands
    FOR EACH ROW EXECUTE FUNCTION stock_transfer_validate_command();

CREATE FUNCTION stock_transfer_assert_command_applied() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM stock_transfers WHERE id = NEW.transfer_id
          AND facility_id = NEW.facility_id AND status = NEW.status
    ) THEN
        RAISE EXCEPTION 'stock_transfer_command_not_applied';
    END IF;
    RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER stock_transfer_command_applied
    AFTER INSERT ON stock_transfer_commands DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION stock_transfer_assert_command_applied();

CREATE FUNCTION stock_transfer_guard_status() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    actor uuid;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'requested' OR NEW.from_location_id = NEW.to_location_id THEN
            RAISE EXCEPTION 'stock_transfer_initial_status_invalid';
        END IF;
        RETURN NEW;
    END IF;
    IF ROW(OLD.id,OLD.facility_id,OLD.item_id,OLD.from_location_id,OLD.to_location_id,OLD.quantity,OLD.requested_unit,OLD.created_at)
       IS DISTINCT FROM
       ROW(NEW.id,NEW.facility_id,NEW.item_id,NEW.from_location_id,NEW.to_location_id,NEW.quantity,NEW.requested_unit,NEW.created_at) THEN
        RAISE EXCEPTION 'stock_transfer_reviewed_request_immutable';
    END IF;
    IF NEW.status = OLD.status THEN RETURN NEW; END IF;
    SELECT actor_user_id INTO actor FROM stock_transfer_commands
      WHERE facility_id = OLD.facility_id AND transfer_id = OLD.id
        AND expected_status = OLD.status AND status = NEW.status;
    IF NOT FOUND THEN RAISE EXCEPTION 'stock_transfer_command_required'; END IF;

    IF NEW.status = 'in_transit' THEN
        IF (SELECT SUM(quantity) FROM stock_transfer_dispatch_allocations WHERE transfer_id = OLD.id)
           IS DISTINCT FROM NEW.quantity::numeric
           OR EXISTS (
               SELECT 1 FROM stock_transfer_dispatch_allocations a
               JOIN stock_movements m ON m.id = a.out_movement_id
               WHERE a.transfer_id = OLD.id AND (m.created_by_user_id IS DISTINCT FROM actor
                   OR a.expires_on < (clock_timestamp() AT TIME ZONE 'UTC')::date)
           ) THEN
            RAISE EXCEPTION 'stock_transfer_dispatch_incomplete';
        END IF;
    ELSIF NEW.status = 'completed' THEN
        IF (SELECT SUM(d.quantity) FROM stock_transfer_receipt_allocations a
            JOIN stock_transfer_dispatch_allocations d USING (transfer_id,allocation_no)
            WHERE a.transfer_id = OLD.id) IS DISTINCT FROM NEW.quantity::numeric
           OR EXISTS (
               SELECT 1 FROM stock_transfer_receipt_allocations a
               JOIN stock_movements m ON m.id = a.in_movement_id
               JOIN stock_transfer_dispatch_allocations d USING (transfer_id,allocation_no)
               WHERE a.transfer_id = OLD.id AND (m.created_by_user_id IS DISTINCT FROM actor
                   OR d.expires_on < (clock_timestamp() AT TIME ZONE 'UTC')::date)
           ) THEN
            RAISE EXCEPTION 'stock_transfer_receipt_incomplete';
        END IF;
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER stock_transfer_status_governed
    BEFORE INSERT OR UPDATE ON stock_transfers
    FOR EACH ROW EXECUTE FUNCTION stock_transfer_guard_status();
