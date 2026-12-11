ALTER TABLE inventory_procurement_receipts
    ADD COLUMN posted_version integer,
    ADD COLUMN posted_command_id uuid;

-- 051 completed an order with one accepted receipt. Retain that receipt and
-- use its existing terminal requisition version as the posting order.
UPDATE inventory_procurement_receipts AS receipt
SET posted_version = requisition.version
FROM inventory_purchase_requisitions AS requisition
WHERE receipt.facility_id = requisition.facility_id
  AND receipt.requisition_id = requisition.id
  AND receipt.status = 'accepted'
  AND requisition.status = 'completed';

ALTER TABLE inventory_procurement_receipts
    ADD CONSTRAINT inventory_procurement_receipt_posted_version
    CHECK (
        (status = 'accepted' AND posted_version IS NOT NULL AND posted_version > 0)
        OR (status <> 'accepted' AND posted_version IS NULL)
    ),
    ADD CONSTRAINT inventory_procurement_receipt_posting_order
    UNIQUE (facility_id, requisition_id, posted_version),
    ADD CONSTRAINT inventory_procurement_receipt_posting_command
    UNIQUE (facility_id, posted_command_id),
    ADD CONSTRAINT inventory_procurement_receipt_posting_command_fk
    FOREIGN KEY (facility_id, posted_command_id)
    REFERENCES inventory_procurement_commands(facility_id, client_request_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

DROP INDEX inventory_procurement_active_receipt_idx;
CREATE UNIQUE INDEX inventory_procurement_review_receipt_idx
    ON inventory_procurement_receipts(facility_id, requisition_id)
    WHERE status = 'in_review';
CREATE INDEX inventory_procurement_receipt_status_idx
    ON inventory_procurement_receipts(facility_id, requisition_id, status, posted_version DESC, id DESC);

-- Match 051's generated FK name through its referenced table, since the
-- relation and column names can be truncated in generated identifiers.
DO $$
DECLARE full_quantity_fk name;
BEGIN
    SELECT conname INTO STRICT full_quantity_fk
    FROM pg_constraint
    WHERE conrelid = 'inventory_procurement_receipt_lots'::regclass
      AND confrelid = 'inventory_purchase_requisition_lines'::regclass
      AND contype = 'f';
    EXECUTE format(
        'ALTER TABLE inventory_procurement_receipt_lots DROP CONSTRAINT %I',
        full_quantity_fk
    );
END $$;
ALTER TABLE inventory_procurement_receipt_lots
    ADD CONSTRAINT inventory_procurement_receipt_ordered_item
    FOREIGN KEY (facility_id, requisition_id, item_id)
    REFERENCES inventory_purchase_requisition_lines(facility_id, requisition_id, item_id)
    ON DELETE RESTRICT,
    ADD CONSTRAINT inventory_procurement_receipt_positive_quantity
    CHECK (quantity_received BETWEEN 1 AND 9007199254740991);

ALTER TABLE inventory_procurement_posted_stock
    ADD CONSTRAINT inventory_procurement_exact_posted_lot
    UNIQUE (facility_id, receipt_id, version, item_id);

CREATE TABLE inventory_procurement_delivery_progress (
    facility_id uuid NOT NULL,
    requisition_id uuid NOT NULL,
    item_id uuid NOT NULL,
    ordered_quantity bigint NOT NULL,
    posted_quantity bigint NOT NULL CHECK (posted_quantity BETWEEN 1 AND ordered_quantity),
    last_receipt_id uuid NOT NULL,
    last_receipt_version integer NOT NULL,
    PRIMARY KEY (facility_id, requisition_id, item_id),
    FOREIGN KEY (facility_id, requisition_id, item_id, ordered_quantity)
        REFERENCES inventory_purchase_requisition_lines(facility_id, requisition_id, item_id, quantity)
        ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, last_receipt_id, last_receipt_version, item_id)
        REFERENCES inventory_procurement_posted_stock(facility_id, receipt_id, version, item_id)
        ON DELETE RESTRICT
);

-- Only the accepted receipt's posted revision counts. Earlier review versions,
-- rejected receipts, other stock receipts and the lot's current on-hand balance
-- are independent evidence.
INSERT INTO inventory_procurement_delivery_progress
    (facility_id, requisition_id, item_id, ordered_quantity, posted_quantity, last_receipt_id, last_receipt_version)
SELECT receipt.facility_id, receipt.requisition_id, lot.item_id, line.quantity, lot.quantity_received,
       receipt.id, receipt.version
FROM inventory_procurement_receipts AS receipt
JOIN inventory_procurement_orders AS purchase_order
    ON purchase_order.facility_id = receipt.facility_id AND purchase_order.id = receipt.order_id
   AND purchase_order.requisition_id = receipt.requisition_id
JOIN inventory_procurement_receipt_lots AS lot
    ON lot.facility_id = receipt.facility_id AND lot.receipt_id = receipt.id
   AND lot.version = receipt.version
JOIN inventory_purchase_requisition_lines AS line
    ON line.facility_id = receipt.facility_id AND line.requisition_id = receipt.requisition_id
   AND line.item_id = lot.item_id
JOIN inventory_procurement_posted_stock AS posted
    ON posted.facility_id = receipt.facility_id AND posted.receipt_id = receipt.id
   AND posted.version = lot.version AND posted.item_id = lot.item_id
JOIN stock_batches AS batch ON batch.id = posted.stock_batch_id
JOIN stock_movements AS movement ON movement.id = posted.stock_movement_id
WHERE receipt.status = 'accepted'
  AND ROW(batch.facility_id,batch.item_id,batch.location_id,batch.batch_number,batch.expires_on)
      IS NOT DISTINCT FROM ROW(receipt.facility_id,lot.item_id,purchase_order.delivery_location_id,lot.batch_number,lot.expires_on)
  AND ROW(movement.facility_id,movement.item_id,movement.location_id,movement.batch_id,movement.movement_type,
          movement.quantity,movement.balance_after,movement.reason)
      IS NOT DISTINCT FROM ROW(receipt.facility_id,lot.item_id,purchase_order.delivery_location_id,batch.id,
                               'receipt'::text,lot.quantity_received,lot.quantity_received,'procurement_receipt'::text)
  AND movement.created_by_user_id IS NOT NULL
  AND (batch.received_unit IS NULL OR batch.received_unit=line.unit)
  AND (movement.stock_unit IS NULL OR movement.stock_unit=line.unit);

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM inventory_purchase_requisitions AS requisition
        JOIN inventory_purchase_requisition_lines AS line
            ON line.facility_id = requisition.facility_id AND line.requisition_id = requisition.id
        LEFT JOIN inventory_procurement_delivery_progress AS progress
            ON progress.facility_id = line.facility_id AND progress.requisition_id = line.requisition_id
           AND progress.item_id = line.item_id
        WHERE requisition.status = 'completed'
          AND progress.posted_quantity IS DISTINCT FROM line.quantity
    ) OR EXISTS (
        SELECT 1
        FROM inventory_purchase_requisitions AS requisition
        WHERE requisition.status = 'completed' AND (
            NOT EXISTS (
                SELECT 1 FROM inventory_procurement_receipts AS receipt
                WHERE receipt.facility_id = requisition.facility_id
                  AND receipt.requisition_id = requisition.id AND receipt.status = 'accepted'
            ) OR NOT EXISTS (
                SELECT 1 FROM inventory_purchase_requisition_lines AS line
                WHERE line.facility_id = requisition.facility_id AND line.requisition_id = requisition.id
            )
        )
    ) THEN
        RAISE EXCEPTION 'Completed procurement has incomplete posting evidence' USING ERRCODE = '23514';
    END IF;
END $$;

CREATE FUNCTION inventory_procurement_receipt_transition_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Procurement receipt is retained' USING ERRCODE = '23514';
    ELSIF TG_OP = 'INSERT' THEN
        IF NEW.status = 'in_review' AND NEW.version = 1
            AND NEW.posted_version IS NULL AND NEW.posted_command_id IS NULL
        THEN RETURN NEW;
        END IF;
    ELSIF OLD.status = 'in_review'
        AND ROW(NEW.facility_id,NEW.id,NEW.order_id,NEW.requisition_id,NEW.created_at)
            IS NOT DISTINCT FROM ROW(OLD.facility_id,OLD.id,OLD.order_id,OLD.requisition_id,OLD.created_at)
        AND (
            (NEW.status = 'in_review' AND NEW.version::bigint = OLD.version::bigint+1
             AND NEW.posted_version IS NULL AND NEW.posted_command_id IS NULL)
            OR (NEW.status = 'rejected' AND NEW.version = OLD.version
                AND NEW.posted_version IS NULL AND NEW.posted_command_id IS NULL)
            OR (NEW.status = 'accepted' AND NEW.version = OLD.version
                AND NEW.posted_version IS NOT NULL AND NEW.posted_command_id IS NOT NULL)
        )
    THEN RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Invalid procurement receipt transition' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER inventory_procurement_receipt_transition
    BEFORE INSERT OR UPDATE OR DELETE ON inventory_procurement_receipts
    FOR EACH ROW EXECUTE FUNCTION inventory_procurement_receipt_transition_guard();

CREATE FUNCTION inventory_procurement_requisition_transition_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='DELETE' THEN
        RAISE EXCEPTION 'Purchase requisition is retained' USING ERRCODE = '23514';
    ELSIF TG_OP='INSERT' THEN
        IF NEW.status='requested' AND NEW.version=1 THEN RETURN NEW; END IF;
    ELSIF ROW(NEW.facility_id,NEW.id,NEW.requesting_location_id,NEW.created_by_user_id,NEW.created_at)
          IS NOT DISTINCT FROM ROW(OLD.facility_id,OLD.id,OLD.requesting_location_id,OLD.created_by_user_id,OLD.created_at)
        AND NEW.version::bigint=OLD.version::bigint+1
        AND (CASE OLD.status
            WHEN 'requested' THEN NEW.status='requisition_approved'
            WHEN 'requisition_approved' THEN NEW.status='order_draft'
            WHEN 'order_draft' THEN NEW.status='order_approved'
            WHEN 'order_approved' THEN NEW.status='order_sent'
            WHEN 'order_sent' THEN NEW.status='receipt_review'
            WHEN 'receipt_review' THEN NEW.status IN ('receipt_review','order_sent','completed')
            ELSE false
        END)
    THEN RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Invalid purchase requisition transition' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER inventory_procurement_requisition_transition
    BEFORE INSERT OR UPDATE OR DELETE ON inventory_purchase_requisitions
    FOR EACH ROW EXECUTE FUNCTION inventory_procurement_requisition_transition_guard();

CREATE FUNCTION inventory_procurement_open_receipt_write_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    -- Receipt locks serialize draft evidence with acceptance even for direct SQL.
    PERFORM 1 FROM inventory_procurement_receipts AS receipt
    WHERE receipt.facility_id=NEW.facility_id AND receipt.id=NEW.receipt_id
      AND receipt.version=NEW.version AND receipt.status='in_review'
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Procurement receipt version is closed' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER inventory_procurement_open_lot_write
    BEFORE INSERT ON inventory_procurement_receipt_lots
    FOR EACH ROW EXECUTE FUNCTION inventory_procurement_open_receipt_write_guard();
CREATE TRIGGER inventory_procurement_open_posting_write
    BEFORE INSERT ON inventory_procurement_posted_stock
    FOR EACH ROW EXECUTE FUNCTION inventory_procurement_open_receipt_write_guard();

CREATE FUNCTION inventory_procurement_balance_write_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    -- The acceptance trigger is the only writer. It adds the exact posting delta.
    IF TG_OP IN ('INSERT','UPDATE') AND pg_trigger_depth()=2 THEN
        IF TG_OP='INSERT' OR (
            ROW(NEW.facility_id,NEW.requisition_id,NEW.item_id,NEW.ordered_quantity)
            IS NOT DISTINCT FROM ROW(OLD.facility_id,OLD.requisition_id,OLD.item_id,OLD.ordered_quantity)
            AND NEW.posted_quantity>OLD.posted_quantity
            AND NEW.last_receipt_id<>OLD.last_receipt_id
        ) THEN RETURN NEW;
        END IF;
    END IF;
    RAISE EXCEPTION 'Procurement delivery balance requires an exact new posting' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER inventory_procurement_balance_rows
    BEFORE INSERT OR UPDATE OR DELETE ON inventory_procurement_delivery_progress
    FOR EACH ROW EXECUTE FUNCTION inventory_procurement_balance_write_guard();
CREATE TRIGGER inventory_procurement_balance_no_truncate
    BEFORE TRUNCATE ON inventory_procurement_delivery_progress
    FOR EACH STATEMENT EXECUTE FUNCTION inventory_procurement_balance_write_guard();

CREATE FUNCTION inventory_procurement_accept_posting() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    lot_count bigint;
    credited bigint;
BEGIN
    IF NEW.status<>'accepted' THEN RETURN NULL; END IF;
    PERFORM 1 FROM inventory_purchase_requisitions AS requisition
    WHERE requisition.facility_id=NEW.facility_id AND requisition.id=NEW.requisition_id
      AND requisition.status='receipt_review' AND requisition.version::bigint+1=NEW.posted_version
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Procurement posting version was not reviewed' USING ERRCODE = '23514';
    END IF;

    SELECT count(*) INTO lot_count FROM inventory_procurement_receipt_lots AS lot
    WHERE lot.facility_id=NEW.facility_id AND lot.receipt_id=NEW.id AND lot.version=NEW.version;
    IF lot_count NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'Procurement receipt has invalid lot evidence' USING ERRCODE = '23514';
    END IF;

    -- Stabilize the exact newly published stock, including against direct SQL
    -- using a pre-existing batch. Later on-hand movements remain supported.
    PERFORM batch.id FROM inventory_procurement_posted_stock AS posting
    JOIN stock_batches AS batch ON batch.id=posting.stock_batch_id
    WHERE posting.facility_id=NEW.facility_id AND posting.receipt_id=NEW.id
    ORDER BY batch.id FOR UPDATE OF batch;
    PERFORM movement.id FROM inventory_procurement_posted_stock AS posting
    JOIN stock_movements AS movement ON movement.id=posting.stock_movement_id
    WHERE posting.facility_id=NEW.facility_id AND posting.receipt_id=NEW.id
    ORDER BY movement.id FOR SHARE OF movement;

    INSERT INTO inventory_procurement_delivery_progress AS progress
        (facility_id,requisition_id,item_id,ordered_quantity,posted_quantity,last_receipt_id,last_receipt_version)
    SELECT NEW.facility_id,NEW.requisition_id,lot.item_id,line.quantity,lot.quantity_received,NEW.id,NEW.version
    FROM inventory_procurement_receipt_lots AS lot
    JOIN inventory_purchase_requisition_lines AS line USING (facility_id,requisition_id,item_id)
    JOIN inventory_procurement_posted_stock AS posting
        ON posting.facility_id=lot.facility_id AND posting.receipt_id=lot.receipt_id
       AND posting.version=lot.version AND posting.item_id=lot.item_id
    JOIN stock_batches AS batch ON batch.id=posting.stock_batch_id
    JOIN stock_movements AS movement ON movement.id=posting.stock_movement_id
    JOIN inventory_procurement_orders AS purchase_order
        ON purchase_order.facility_id=NEW.facility_id AND purchase_order.id=NEW.order_id
       AND purchase_order.requisition_id=NEW.requisition_id
    WHERE lot.facility_id=NEW.facility_id AND lot.receipt_id=NEW.id AND lot.version=NEW.version
      AND ROW(batch.facility_id,batch.item_id,batch.location_id,batch.batch_number,batch.expires_on,batch.quantity_on_hand,batch.received_unit)
          IS NOT DISTINCT FROM ROW(NEW.facility_id,lot.item_id,purchase_order.delivery_location_id,
                                   lot.batch_number,lot.expires_on,lot.quantity_received,line.unit)
      AND ROW(movement.facility_id,movement.item_id,movement.location_id,movement.batch_id,movement.movement_type,
              movement.quantity,movement.balance_after,movement.reason,movement.stock_unit)
          IS NOT DISTINCT FROM ROW(NEW.facility_id,lot.item_id,purchase_order.delivery_location_id,batch.id,'receipt'::text,
                                   lot.quantity_received,lot.quantity_received,'procurement_receipt'::text,line.unit)
      AND (lot.expires_on IS NULL OR lot.expires_on >= (clock_timestamp() AT TIME ZONE 'UTC')::date)
    ORDER BY lot.item_id
    ON CONFLICT (facility_id,requisition_id,item_id)
    DO UPDATE SET posted_quantity=progress.posted_quantity+EXCLUDED.posted_quantity,
                  last_receipt_id=EXCLUDED.last_receipt_id,
                  last_receipt_version=EXCLUDED.last_receipt_version
    WHERE progress.posted_quantity<=progress.ordered_quantity-EXCLUDED.posted_quantity;
    GET DIAGNOSTICS credited = ROW_COUNT;
    IF credited<>lot_count THEN
        RAISE EXCEPTION 'Procurement stock evidence is incomplete' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER inventory_procurement_posting_credit
    AFTER UPDATE OF status ON inventory_procurement_receipts
    FOR EACH ROW EXECUTE FUNCTION inventory_procurement_accept_posting();

CREATE FUNCTION inventory_procurement_check_delivery_state() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    parent_id uuid;
    requisition inventory_purchase_requisitions;
    has_open_receipt boolean;
    all_received boolean;
    line_count bigint;
BEGIN
    IF TG_TABLE_NAME='inventory_purchase_requisitions' THEN parent_id:=NEW.id;
    ELSE parent_id:=NEW.requisition_id;
    END IF;
    SELECT * INTO STRICT requisition FROM inventory_purchase_requisitions AS r
    WHERE r.facility_id=NEW.facility_id AND r.id=parent_id;
    SELECT EXISTS (
        SELECT 1 FROM inventory_procurement_receipts AS receipt
        WHERE receipt.facility_id=requisition.facility_id AND receipt.requisition_id=requisition.id
          AND receipt.status='in_review'
    ) INTO has_open_receipt;
    SELECT count(*),bool_and(progress.posted_quantity IS NOT DISTINCT FROM line.quantity)
    INTO line_count,all_received
    FROM inventory_purchase_requisition_lines AS line
    LEFT JOIN inventory_procurement_delivery_progress AS progress USING (facility_id,requisition_id,item_id)
    WHERE line.facility_id=requisition.facility_id AND line.requisition_id=requisition.id;
    IF line_count NOT BETWEEN 1 AND 100
        OR has_open_receipt<>(requisition.status='receipt_review')
        OR all_received<>(requisition.status='completed') THEN
        RAISE EXCEPTION 'Purchase requisition does not match receipt progress' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER inventory_procurement_requisition_deliveries
    AFTER INSERT OR UPDATE ON inventory_purchase_requisitions DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION inventory_procurement_check_delivery_state();
CREATE CONSTRAINT TRIGGER inventory_procurement_receipt_deliveries
    AFTER INSERT OR UPDATE ON inventory_procurement_receipts DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION inventory_procurement_check_delivery_state();

CREATE FUNCTION inventory_procurement_check_posted_command() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    command inventory_procurement_commands;
    requisition inventory_purchase_requisitions;
BEGIN
    IF NEW.status<>'accepted' THEN RETURN NULL; END IF;
    SELECT * INTO command FROM inventory_procurement_commands AS c
    WHERE c.facility_id=NEW.facility_id AND c.client_request_id=NEW.posted_command_id;
    SELECT * INTO STRICT requisition FROM inventory_purchase_requisitions AS r
    WHERE r.facility_id=NEW.facility_id AND r.id=NEW.requisition_id;
    IF command.requisition_id IS DISTINCT FROM NEW.requisition_id
        OR command.reviewed_command IS DISTINCT FROM jsonb_build_object(
            'action','post_receipt','requisition_id',NEW.requisition_id,'expected_version',NEW.posted_version-1)
        OR requisition.version<>NEW.posted_version
        OR command.receipt->'client_request_id' IS DISTINCT FROM to_jsonb(NEW.posted_command_id)
        OR command.receipt->'reviewed_command' IS DISTINCT FROM command.reviewed_command
        OR command.receipt #> '{result,requisition,id}' IS DISTINCT FROM to_jsonb(NEW.requisition_id)
        OR command.receipt #> '{result,requisition,version}' IS DISTINCT FROM to_jsonb(NEW.posted_version)
        OR command.receipt #> '{result,requisition,status}' IS DISTINCT FROM to_jsonb(requisition.status)
        OR command.receipt #> '{result,receipt,id}' IS DISTINCT FROM to_jsonb(NEW.id)
        OR command.receipt #> '{result,receipt,version}' IS DISTINCT FROM to_jsonb(NEW.version)
        OR command.receipt #> '{result,receipt,lots}' IS DISTINCT FROM (
            SELECT jsonb_agg(jsonb_build_object('item_id',lot.item_id,'batch_number',lot.batch_number,
                    'expires_on',lot.expires_on,'quantity_received',lot.quantity_received) ORDER BY lot.item_id)
            FROM inventory_procurement_receipt_lots AS lot
            WHERE lot.facility_id=NEW.facility_id AND lot.receipt_id=NEW.id AND lot.version=NEW.version
        )
        OR EXISTS (
            SELECT 1 FROM inventory_procurement_posted_stock AS posting
            JOIN stock_movements AS movement ON movement.id=posting.stock_movement_id
            WHERE posting.facility_id=NEW.facility_id AND posting.receipt_id=NEW.id
              AND movement.created_by_user_id IS DISTINCT FROM command.actor_user_id
        ) OR EXISTS (
            SELECT 1 FROM inventory_procurement_receipt_lots AS lot
            WHERE lot.facility_id=NEW.facility_id AND lot.receipt_id=NEW.id AND lot.version=NEW.version
              AND lot.expires_on < (clock_timestamp() AT TIME ZONE 'UTC')::date
        )
    THEN
        RAISE EXCEPTION 'Procurement posting has no exact reviewed command' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER inventory_procurement_posting_command
    AFTER UPDATE ON inventory_procurement_receipts DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION inventory_procurement_check_posted_command();

CREATE FUNCTION inventory_procurement_check_posting_accepted() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM inventory_procurement_receipts AS receipt
        WHERE receipt.facility_id=NEW.facility_id AND receipt.id=NEW.receipt_id
          AND receipt.version=NEW.version AND receipt.status='accepted'
    ) THEN
        RAISE EXCEPTION 'Procurement posting was not accepted' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER inventory_procurement_posting_accepted
    AFTER INSERT ON inventory_procurement_posted_stock DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION inventory_procurement_check_posting_accepted();

CREATE FUNCTION inventory_procurement_posted_movement_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM inventory_procurement_posted_stock WHERE stock_movement_id=OLD.id) THEN
        RAISE EXCEPTION 'Procurement stock movement is immutable' USING ERRCODE = '23514';
    END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER inventory_procurement_posted_movement
    BEFORE UPDATE OR DELETE ON stock_movements
    FOR EACH ROW EXECUTE FUNCTION inventory_procurement_posted_movement_guard();

CREATE FUNCTION inventory_procurement_posted_batch_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF ROW(OLD.id,OLD.facility_id,OLD.item_id,OLD.location_id,OLD.batch_number,OLD.expires_on,OLD.received_unit,OLD.received_at)
       IS DISTINCT FROM ROW(NEW.id,NEW.facility_id,NEW.item_id,NEW.location_id,NEW.batch_number,NEW.expires_on,NEW.received_unit,NEW.received_at)
       AND EXISTS (SELECT 1 FROM inventory_procurement_posted_stock WHERE stock_batch_id=OLD.id) THEN
        RAISE EXCEPTION 'Procurement stock batch identity is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER inventory_procurement_posted_batch
    BEFORE UPDATE OF id,facility_id,item_id,location_id,batch_number,expires_on,received_unit,received_at ON stock_batches
    FOR EACH ROW EXECUTE FUNCTION inventory_procurement_posted_batch_guard();

CREATE FUNCTION inventory_procurement_order_line_insert_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM inventory_purchase_requisitions AS requisition
    WHERE requisition.facility_id=NEW.facility_id AND requisition.id=NEW.requisition_id
      AND requisition.status='requested'
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Reviewed procurement order lines are immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER inventory_procurement_order_line_insert
    BEFORE INSERT ON inventory_purchase_requisition_lines
    FOR EACH ROW EXECUTE FUNCTION inventory_procurement_order_line_insert_guard();


CREATE FUNCTION inventory_procurement_movement_has_posting() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM inventory_procurement_posted_stock AS posting
        WHERE posting.stock_movement_id=NEW.id AND posting.facility_id=NEW.facility_id
    ) THEN
        RAISE EXCEPTION 'Procurement stock movement lacks posting evidence' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER inventory_procurement_movement_posting
    AFTER INSERT ON stock_movements DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW WHEN (NEW.movement_type='receipt' AND NEW.reason='procurement_receipt')
    EXECUTE FUNCTION inventory_procurement_movement_has_posting();
