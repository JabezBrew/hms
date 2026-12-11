-- Proposed breaking epoch 055. Custody exceptions close an in-transit transfer
-- without altering its booked debit, dispatched lot identity or ordinary receipts.
CREATE FUNCTION stock_transfer_exception_reason_valid(reason text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
    SELECT reason IN ('expired_in_transit','quantity_discrepancy','condition_unverified');
$$;

CREATE FUNCTION stock_transfer_exception_quantity_valid(quantity bigint) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
    SELECT quantity BETWEEN 0 AND 9007199254740991;
$$;

CREATE TABLE stock_transfer_exceptions (
    transfer_id uuid PRIMARY KEY REFERENCES stock_transfers(id) ON DELETE RESTRICT,
    facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
    client_request_id uuid NOT NULL,
    actor_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    reason text NOT NULL CONSTRAINT stock_transfer_exception_reason CHECK (stock_transfer_exception_reason_valid(reason)),
    command jsonb NOT NULL,
    receipt jsonb NOT NULL,
    recorded_at timestamptz NOT NULL,
    UNIQUE (facility_id,client_request_id)
);
CREATE TABLE stock_transfer_exception_lots (
    transfer_id uuid NOT NULL REFERENCES stock_transfer_exceptions(transfer_id) ON DELETE RESTRICT,
    allocation_no smallint NOT NULL,
    isolated_at_source bigint NOT NULL CONSTRAINT stock_transfer_exception_quantity_source
        CHECK (stock_transfer_exception_quantity_valid(isolated_at_source)),
    isolated_at_destination bigint NOT NULL CONSTRAINT stock_transfer_exception_quantity_destination
        CHECK (stock_transfer_exception_quantity_valid(isolated_at_destination)),
    unlocated bigint NOT NULL CONSTRAINT stock_transfer_exception_quantity_unlocated
        CHECK (stock_transfer_exception_quantity_valid(unlocated)),
    PRIMARY KEY (transfer_id,allocation_no),
    FOREIGN KEY (transfer_id,allocation_no)
        REFERENCES stock_transfer_dispatch_allocations(transfer_id,allocation_no) ON DELETE RESTRICT
);
CREATE TABLE stock_transfer_return_releases (
    facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
    client_request_id uuid NOT NULL,
    transfer_id uuid NOT NULL REFERENCES stock_transfer_exceptions(transfer_id) ON DELETE RESTRICT,
    actor_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    command jsonb NOT NULL,
    receipt jsonb NOT NULL,
    recorded_at timestamptz NOT NULL,
    PRIMARY KEY (facility_id,client_request_id),
    UNIQUE (transfer_id,facility_id,client_request_id)
);
CREATE TABLE stock_transfer_return_lots (
    transfer_id uuid NOT NULL,
    allocation_no smallint NOT NULL,
    facility_id uuid NOT NULL,
    client_request_id uuid NOT NULL,
    batch_id uuid NOT NULL UNIQUE REFERENCES stock_batches(id) ON DELETE RESTRICT,
    movement_id uuid NOT NULL UNIQUE REFERENCES stock_movements(id) ON DELETE RESTRICT,
    PRIMARY KEY (transfer_id,allocation_no),
    FOREIGN KEY (transfer_id,allocation_no)
        REFERENCES stock_transfer_exception_lots(transfer_id,allocation_no) ON DELETE RESTRICT,
    FOREIGN KEY (transfer_id,facility_id,client_request_id)
        REFERENCES stock_transfer_return_releases(transfer_id,facility_id,client_request_id) ON DELETE RESTRICT
);

CREATE FUNCTION stock_transfer_exception_close_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM t.id FROM stock_transfers t
    JOIN users u ON u.id=NEW.actor_user_id AND u.facility_id=t.facility_id AND u.is_active
    WHERE t.id=NEW.transfer_id AND t.facility_id=NEW.facility_id AND t.status='in_transit'
      AND t.requested_unit IS NOT NULL
      AND EXISTS (SELECT 1 FROM stock_transfer_commands c
                  WHERE c.transfer_id=t.id AND c.facility_id=t.facility_id AND c.status='in_transit')
    FOR NO KEY UPDATE OF t;
    IF NOT FOUND THEN RAISE EXCEPTION 'stock_transfer_exception_source_invalid'; END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION stock_transfer_exception_complete_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (
       SELECT 1 FROM stock_transfer_dispatch_allocations d
       LEFT JOIN stock_transfer_exception_lots e USING (transfer_id,allocation_no)
       WHERE d.transfer_id=NEW.transfer_id
         AND (e.transfer_id IS NULL OR
              e.isolated_at_source+e.isolated_at_destination+e.unlocated<>d.quantity)
    ) OR (SELECT SUM(d.quantity) FROM stock_transfer_dispatch_allocations d
          WHERE d.transfer_id=NEW.transfer_id) IS DISTINCT FROM
         (SELECT quantity::numeric FROM stock_transfers WHERE id=NEW.transfer_id) THEN
        RAISE EXCEPTION 'stock_transfer_exception_incomplete';
    END IF;
    IF NEW.reason='expired_in_transit' AND NOT EXISTS (
        SELECT 1 FROM stock_transfer_dispatch_allocations
        WHERE transfer_id=NEW.transfer_id
          AND expires_on < (NEW.recorded_at AT TIME ZONE 'UTC')::date
    ) THEN
        RAISE EXCEPTION 'stock_transfer_exception_expiry_unproved';
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER stock_transfer_exception_close
    BEFORE INSERT ON stock_transfer_exceptions
    FOR EACH ROW EXECUTE FUNCTION stock_transfer_exception_close_guard();
CREATE CONSTRAINT TRIGGER stock_transfer_exception_complete
    AFTER INSERT ON stock_transfer_exceptions DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION stock_transfer_exception_complete_guard();

CREATE FUNCTION stock_transfer_exception_block_normal_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status IS DISTINCT FROM OLD.status
       AND EXISTS (SELECT 1 FROM stock_transfer_exceptions e WHERE e.transfer_id=OLD.id) THEN
        RAISE EXCEPTION 'stock_transfer_exception_closed';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER stock_transfer_exception_block_normal_receipt
    BEFORE UPDATE OF status ON stock_transfers
    FOR EACH ROW EXECUTE FUNCTION stock_transfer_exception_block_normal_receipt();

CREATE FUNCTION stock_transfer_return_header_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM t.id FROM stock_transfers t
    JOIN stock_transfer_exceptions e ON e.transfer_id=t.id AND e.facility_id=t.facility_id
    JOIN users u ON u.id=NEW.actor_user_id AND u.facility_id=t.facility_id AND u.is_active
    WHERE t.id=NEW.transfer_id AND t.facility_id=NEW.facility_id AND t.status='in_transit'
      AND e.actor_user_id<>NEW.actor_user_id AND e.reason='quantity_discrepancy'
      AND EXISTS (SELECT 1 FROM inventory_items i WHERE i.id=t.item_id AND i.facility_id=t.facility_id
          AND i.is_active AND NOT i.controlled AND i.item_type IN ('medication','supply') AND i.unit=t.requested_unit)
      AND EXISTS (SELECT 1 FROM storage_locations l WHERE l.id=t.from_location_id AND l.facility_id=t.facility_id AND l.is_active)
    FOR NO KEY UPDATE OF t;
    IF NOT FOUND THEN RAISE EXCEPTION 'stock_transfer_return_ineligible'; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER stock_transfer_return_header_guard
    BEFORE INSERT ON stock_transfer_return_releases
    FOR EACH ROW EXECUTE FUNCTION stock_transfer_return_header_guard();

CREATE FUNCTION stock_transfer_return_lots_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM m.id FROM stock_movements m JOIN new_lots r ON r.movement_id=m.id ORDER BY m.id FOR SHARE OF m;
    IF EXISTS (
        SELECT 1 FROM new_lots r
        JOIN stock_transfer_return_releases c USING (transfer_id,facility_id,client_request_id)
        JOIN stock_transfers t ON t.id=r.transfer_id AND t.facility_id=r.facility_id
        JOIN stock_transfer_exception_lots e ON e.transfer_id=r.transfer_id AND e.allocation_no=r.allocation_no
        JOIN stock_transfer_dispatch_allocations d ON d.transfer_id=r.transfer_id AND d.allocation_no=r.allocation_no
        JOIN stock_batches b ON b.id=r.batch_id
        JOIN stock_movements m ON m.id=r.movement_id
        WHERE e.isolated_at_source<=0 OR d.expires_on IS NULL
           OR NOT COALESCE(((c.command #> '{request,lines}') @> jsonb_build_array(jsonb_build_object(
               'allocation_no',r.allocation_no,'source_batch_id',d.source_batch_id,
               'verified_physical_quantity',e.isolated_at_source))),false)
           OR d.expires_on < (clock_timestamp() AT TIME ZONE 'UTC')::date
           OR ROW(b.facility_id,b.item_id,b.location_id,b.batch_number,b.expires_on,b.quantity_on_hand,b.received_unit)
              IS DISTINCT FROM ROW(t.facility_id,t.item_id,t.from_location_id,d.batch_number,d.expires_on,e.isolated_at_source,t.requested_unit)
           OR ROW(m.facility_id,m.item_id,m.location_id,m.batch_id,m.movement_type,m.quantity,m.balance_after,m.reason,m.stock_unit,m.created_by_user_id)
              IS DISTINCT FROM ROW(t.facility_id,t.item_id,t.from_location_id,b.id,'transfer_in'::text,e.isolated_at_source,e.isolated_at_source,'stock_transfer_return_release'::text,t.requested_unit,c.actor_user_id)
    ) THEN
        RAISE EXCEPTION 'stock_transfer_return_lot_ineligible';
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER stock_transfer_return_lots_guard
    AFTER INSERT ON stock_transfer_return_lots REFERENCING NEW TABLE AS new_lots
    FOR EACH STATEMENT EXECUTE FUNCTION stock_transfer_return_lots_guard();

CREATE FUNCTION stock_transfer_return_complete_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF jsonb_typeof(NEW.command #> '{request,lines}') IS DISTINCT FROM 'array'
       OR jsonb_array_length(NEW.command #> '{request,lines}') NOT BETWEEN 1 AND 500
       OR (SELECT count(*) FROM stock_transfer_return_lots
           WHERE transfer_id=NEW.transfer_id AND facility_id=NEW.facility_id
             AND client_request_id=NEW.client_request_id)
          <> jsonb_array_length(NEW.command #> '{request,lines}')
       OR EXISTS (
           SELECT 1 FROM stock_transfer_return_lots r
           JOIN stock_transfer_dispatch_allocations d USING (transfer_id,allocation_no)
           WHERE r.transfer_id=NEW.transfer_id AND r.facility_id=NEW.facility_id
             AND r.client_request_id=NEW.client_request_id
             AND (d.expires_on IS NULL OR d.expires_on < (clock_timestamp() AT TIME ZONE 'UTC')::date)
       ) THEN
        RAISE EXCEPTION 'stock_transfer_return_incomplete';
    END IF;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER stock_transfer_return_complete
    AFTER INSERT ON stock_transfer_return_releases DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION stock_transfer_return_complete_guard();

CREATE FUNCTION stock_transfer_return_movement_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM stock_transfer_return_lots WHERE movement_id=OLD.id) THEN
        RAISE EXCEPTION 'stock_transfer_return_movement_immutable';
    END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER stock_transfer_return_movement_immutable
    BEFORE UPDATE OR DELETE ON stock_movements
    FOR EACH ROW EXECUTE FUNCTION stock_transfer_return_movement_immutable();

CREATE FUNCTION stock_transfer_return_batch_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF ROW(OLD.id,OLD.facility_id,OLD.item_id,OLD.location_id,OLD.batch_number,OLD.expires_on,OLD.received_unit)
       IS DISTINCT FROM ROW(NEW.id,NEW.facility_id,NEW.item_id,NEW.location_id,NEW.batch_number,NEW.expires_on,NEW.received_unit)
       AND EXISTS (SELECT 1 FROM stock_transfer_return_lots WHERE batch_id=OLD.id) THEN
        RAISE EXCEPTION 'stock_transfer_return_batch_immutable';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER stock_transfer_return_batch_immutable
    BEFORE UPDATE OF id,facility_id,item_id,location_id,batch_number,expires_on,received_unit ON stock_batches
    FOR EACH ROW EXECUTE FUNCTION stock_transfer_return_batch_immutable();

DO $$
DECLARE target text;
BEGIN
    FOREACH target IN ARRAY ARRAY[
        'stock_transfer_exceptions','stock_transfer_exception_lots',
        'stock_transfer_return_releases','stock_transfer_return_lots'
    ] LOOP
        EXECUTE format('CREATE TRIGGER transfer_exception_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION stock_transfer_evidence_immutable()',target);
        EXECUTE format('CREATE TRIGGER transfer_exception_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION stock_transfer_evidence_immutable()',target);
    END LOOP;
END $$;
