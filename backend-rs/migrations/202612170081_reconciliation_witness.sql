-- A witness must confirm after preparation, regardless of authentication method.
ALTER TABLE controlled_stock_reconciliation_receipts
    RENAME COLUMN witness_passkey_verified_at TO witness_verified_at;

CREATE OR REPLACE FUNCTION controlled_stock_reconciliation_validate_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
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
          AND NEW.witness_verified_at > review.prepared_at
          AND NEW.approved_at < review.expires_at
    ) THEN
        RAISE EXCEPTION 'controlled_stock_reconciliation_receipt_invalid';
    END IF;
    RETURN NEW;
END $$;
