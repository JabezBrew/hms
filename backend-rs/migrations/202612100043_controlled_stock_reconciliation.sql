-- Epoch 043 adds a dual-actor review and a distinct reconciliation register entry.
CREATE TABLE controlled_stock_reconciliation_reviews (
    facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
    id uuid NOT NULL,
    prepared_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    witness_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    original_entry_id uuid NOT NULL REFERENCES controlled_substance_register(id) ON DELETE RESTRICT,
    reviewed_input jsonb NOT NULL CHECK (jsonb_typeof(reviewed_input) = 'object'),
    intent_digest bytea NOT NULL CHECK (octet_length(intent_digest) = 32),
    prepared_authority jsonb NOT NULL CHECK (jsonb_typeof(prepared_authority) = 'object'),
    prepared_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (facility_id, id),
    CHECK (prepared_by_user_id <> witness_user_id),
    CHECK (expires_at > prepared_at)
);

CREATE TABLE controlled_stock_reconciliation_receipts (
    facility_id uuid NOT NULL,
    id uuid NOT NULL,
    entry_id uuid NOT NULL UNIQUE REFERENCES controlled_substance_register(id) ON DELETE RESTRICT,
    witness_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    witness_passkey_verified_at timestamptz NOT NULL,
    approved_at timestamptz NOT NULL,
    quantity_delta bigint NOT NULL CHECK (quantity_delta <> 0),
    balance_after bigint NOT NULL CHECK (balance_after >= 0),
    PRIMARY KEY (facility_id, id),
    FOREIGN KEY (facility_id, id) REFERENCES controlled_stock_reconciliation_reviews(facility_id, id) ON DELETE RESTRICT,
    CHECK (witness_passkey_verified_at <= approved_at)
);

CREATE FUNCTION controlled_stock_reconciliation_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'controlled_stock_reconciliation_evidence_immutable';
END $$;

CREATE TRIGGER controlled_stock_reconciliation_review_immutable
BEFORE UPDATE OR DELETE ON controlled_stock_reconciliation_reviews
FOR EACH ROW EXECUTE FUNCTION controlled_stock_reconciliation_immutable();

CREATE TRIGGER controlled_stock_reconciliation_receipt_immutable
BEFORE UPDATE OR DELETE ON controlled_stock_reconciliation_receipts
FOR EACH ROW EXECUTE FUNCTION controlled_stock_reconciliation_immutable();

CREATE TRIGGER controlled_stock_reconciliation_review_no_truncate
BEFORE TRUNCATE ON controlled_stock_reconciliation_reviews
FOR EACH STATEMENT EXECUTE FUNCTION controlled_stock_reconciliation_immutable();

CREATE TRIGGER controlled_stock_reconciliation_receipt_no_truncate
BEFORE TRUNCATE ON controlled_stock_reconciliation_receipts
FOR EACH STATEMENT EXECUTE FUNCTION controlled_stock_reconciliation_immutable();

CREATE FUNCTION controlled_stock_reconciliation_protect_entries() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.movement_type = 'reconciliation'
       OR EXISTS (SELECT 1 FROM controlled_stock_reconciliation_reviews WHERE original_entry_id = OLD.id)
       OR EXISTS (SELECT 1 FROM controlled_stock_reconciliation_receipts WHERE entry_id = OLD.id) THEN
        RAISE EXCEPTION 'controlled_stock_reconciliation_entry_immutable';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    IF NEW.movement_type = 'reconciliation' THEN
        RAISE EXCEPTION 'controlled_stock_reconciliation_entry_immutable';
    END IF;
    RETURN NEW;
END $$;

CREATE INDEX controlled_stock_reconciliation_reviews_origin_idx
    ON controlled_stock_reconciliation_reviews(original_entry_id);

CREATE INDEX controlled_stock_reconciliation_audit_idx
    ON audit_events(facility_id, resource_id) WHERE resource_type = 'controlled_stock_reconciliation';

CREATE TRIGGER controlled_stock_reconciliation_preserve_entries
BEFORE UPDATE OR DELETE ON controlled_substance_register
FOR EACH ROW EXECUTE FUNCTION controlled_stock_reconciliation_protect_entries();

CREATE FUNCTION controlled_stock_reconciliation_validate_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM controlled_stock_reconciliation_reviews review
        JOIN controlled_substance_register original ON original.id = review.original_entry_id
           AND original.facility_id = review.facility_id
        JOIN controlled_substance_register correction ON correction.id = NEW.entry_id
           AND correction.facility_id = review.facility_id
           AND correction.item_id = original.item_id
           AND correction.location_id = original.location_id
        WHERE review.facility_id = NEW.facility_id AND review.id = NEW.id
          AND review.witness_user_id = NEW.witness_user_id
          AND correction.witness_user_id = NEW.witness_user_id
          AND correction.created_by_user_id = review.prepared_by_user_id
          AND correction.movement_type = 'reconciliation'
          AND correction.created_at = NEW.approved_at
          AND correction.created_at > original.created_at
          AND correction.quantity_delta = NEW.quantity_delta
          AND correction.balance_after = NEW.balance_after
          AND NEW.balance_after = (review.reviewed_input->>'counted_quantity')::bigint
          AND NEW.quantity_delta = NEW.balance_after - original.balance_after
          AND NEW.witness_passkey_verified_at > review.prepared_at
          AND NEW.approved_at < review.expires_at
    ) THEN
        RAISE EXCEPTION 'controlled_stock_reconciliation_receipt_invalid';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER controlled_stock_reconciliation_receipt_matches_review
BEFORE INSERT ON controlled_stock_reconciliation_receipts
FOR EACH ROW EXECUTE FUNCTION controlled_stock_reconciliation_validate_receipt();

CREATE FUNCTION controlled_stock_reconciliation_require_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM controlled_stock_reconciliation_receipts receipt
        JOIN audit_events audit ON audit.facility_id = receipt.facility_id
           AND audit.resource_type = 'controlled_stock_reconciliation'
           AND audit.resource_id = receipt.id
           AND audit.actor_user_id = receipt.witness_user_id
           AND audit.event_type = 'controlled_stock.reconciliation.approved'
        WHERE receipt.entry_id = NEW.id AND receipt.facility_id = NEW.facility_id
    ) THEN
        RAISE EXCEPTION 'controlled_stock_reconciliation_receipt_missing';
    END IF;
    RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER controlled_stock_reconciliation_entry_receipt
AFTER INSERT ON controlled_substance_register DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW.movement_type = 'reconciliation')
EXECUTE FUNCTION controlled_stock_reconciliation_require_receipt();
