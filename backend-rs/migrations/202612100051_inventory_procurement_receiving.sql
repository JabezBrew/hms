CREATE TABLE inventory_purchase_requisitions (
    facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
    id uuid NOT NULL,
    requesting_location_id uuid NOT NULL REFERENCES storage_locations(id) ON DELETE RESTRICT,
    status text NOT NULL CHECK (status IN (
        'requested', 'requisition_approved', 'order_draft', 'order_approved',
        'order_sent', 'receipt_review', 'completed'
    )),
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    created_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL,
    PRIMARY KEY (facility_id, id)
);
CREATE INDEX inventory_purchase_requisitions_list_idx
    ON inventory_purchase_requisitions(facility_id, created_at DESC, id DESC);

CREATE TABLE inventory_purchase_requisition_lines (
    facility_id uuid NOT NULL,
    requisition_id uuid NOT NULL,
    item_id uuid NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
    item_name text NOT NULL,
    unit text NOT NULL CHECK (btrim(unit) <> ''),
    quantity bigint NOT NULL CHECK (quantity BETWEEN 1 AND 9007199254740991),
    PRIMARY KEY (facility_id, requisition_id, item_id),
    UNIQUE (facility_id, requisition_id, item_id, quantity),
    FOREIGN KEY (facility_id, requisition_id)
        REFERENCES inventory_purchase_requisitions(facility_id, id) ON DELETE RESTRICT
);

-- An order buys all lines of its single, immutable approved requisition.
CREATE TABLE inventory_procurement_orders (
    facility_id uuid NOT NULL,
    id uuid NOT NULL,
    requisition_id uuid NOT NULL,
    supplier_id uuid NOT NULL REFERENCES inventory_suppliers(id) ON DELETE RESTRICT,
    supplier_name text NOT NULL,
    delivery_location_id uuid NOT NULL REFERENCES storage_locations(id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL,
    PRIMARY KEY (facility_id, id),
    UNIQUE (facility_id, requisition_id),
    UNIQUE (facility_id, id, requisition_id),
    FOREIGN KEY (facility_id, requisition_id)
        REFERENCES inventory_purchase_requisitions(facility_id, id) ON DELETE RESTRICT
);

CREATE TABLE inventory_procurement_receipts (
    facility_id uuid NOT NULL,
    id uuid NOT NULL,
    order_id uuid NOT NULL,
    requisition_id uuid NOT NULL,
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    status text NOT NULL CHECK (status IN ('in_review', 'accepted', 'rejected')),
    created_at timestamptz NOT NULL,
    PRIMARY KEY (facility_id, id),
    UNIQUE (facility_id, id, requisition_id),
    FOREIGN KEY (facility_id, order_id, requisition_id)
        REFERENCES inventory_procurement_orders(facility_id, id, requisition_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX inventory_procurement_active_receipt_idx
    ON inventory_procurement_receipts(facility_id, requisition_id) WHERE status <> 'rejected';

-- Corrections append a new complete reviewed version, retaining each earlier lot.
CREATE TABLE inventory_procurement_receipt_lots (
    facility_id uuid NOT NULL,
    receipt_id uuid NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    requisition_id uuid NOT NULL,
    item_id uuid NOT NULL,
    batch_number text NOT NULL CHECK (length(batch_number) BETWEEN 1 AND 120),
    expires_on date,
    quantity_received bigint NOT NULL,
    PRIMARY KEY (facility_id, receipt_id, version, item_id),
    FOREIGN KEY (facility_id, receipt_id, requisition_id)
        REFERENCES inventory_procurement_receipts(facility_id, id, requisition_id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, requisition_id, item_id, quantity_received)
        REFERENCES inventory_purchase_requisition_lines(facility_id, requisition_id, item_id, quantity) ON DELETE RESTRICT
);

CREATE TABLE inventory_procurement_posted_stock (
    facility_id uuid NOT NULL,
    receipt_id uuid NOT NULL,
    version integer NOT NULL,
    item_id uuid NOT NULL,
    stock_batch_id uuid NOT NULL UNIQUE REFERENCES stock_batches(id) ON DELETE RESTRICT,
    stock_movement_id uuid NOT NULL UNIQUE REFERENCES stock_movements(id) ON DELETE RESTRICT,
    PRIMARY KEY (facility_id, receipt_id, item_id),
    FOREIGN KEY (facility_id, receipt_id, version, item_id)
        REFERENCES inventory_procurement_receipt_lots(facility_id, receipt_id, version, item_id) ON DELETE RESTRICT
);

CREATE TABLE inventory_procurement_commands (
    facility_id uuid NOT NULL,
    client_request_id uuid NOT NULL,
    actor_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    requisition_id uuid NOT NULL,
    reviewed_command jsonb NOT NULL CHECK (jsonb_typeof(reviewed_command) = 'object'),
    receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object'),
    recorded_at timestamptz NOT NULL,
    PRIMARY KEY (facility_id, client_request_id),
    FOREIGN KEY (facility_id, requisition_id)
        REFERENCES inventory_purchase_requisitions(facility_id, id) ON DELETE RESTRICT
);

CREATE FUNCTION inventory_procurement_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Procurement evidence is append-only' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER inventory_procurement_requisition_lines_append_only
    BEFORE UPDATE OR DELETE OR TRUNCATE ON inventory_purchase_requisition_lines
    FOR EACH STATEMENT EXECUTE FUNCTION inventory_procurement_append_only();
CREATE TRIGGER inventory_procurement_orders_append_only
    BEFORE UPDATE OR DELETE OR TRUNCATE ON inventory_procurement_orders
    FOR EACH STATEMENT EXECUTE FUNCTION inventory_procurement_append_only();
CREATE TRIGGER inventory_procurement_lots_append_only
    BEFORE UPDATE OR DELETE OR TRUNCATE ON inventory_procurement_receipt_lots
    FOR EACH STATEMENT EXECUTE FUNCTION inventory_procurement_append_only();
CREATE TRIGGER inventory_procurement_postings_append_only
    BEFORE UPDATE OR DELETE OR TRUNCATE ON inventory_procurement_posted_stock
    FOR EACH STATEMENT EXECUTE FUNCTION inventory_procurement_append_only();
CREATE TRIGGER inventory_procurement_commands_append_only
    BEFORE UPDATE OR DELETE OR TRUNCATE ON inventory_procurement_commands
    FOR EACH STATEMENT EXECUTE FUNCTION inventory_procurement_append_only();
