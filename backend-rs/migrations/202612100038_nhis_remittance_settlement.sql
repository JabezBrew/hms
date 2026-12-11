ALTER TABLE nhis_batches
    ADD COLUMN submitted_at timestamptz,
    ADD COLUMN submitted_by_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
    ADD COLUMN submitted_reference text,
    ADD COLUMN submitted_client_request_id uuid,
    ADD CONSTRAINT nhis_batch_submission_all_or_none CHECK (
        num_nonnulls(submitted_at, submitted_by_user_id, submitted_reference, submitted_client_request_id) IN (0, 4)
        AND (submitted_at IS NULL OR export_checksum IS NOT NULL)
    );

CREATE UNIQUE INDEX nhis_batches_submitted_request_idx
    ON nhis_batches (facility_id, submitted_client_request_id)
    WHERE submitted_client_request_id IS NOT NULL;

CREATE UNIQUE INDEX nhis_batches_submitted_reference_idx
    ON nhis_batches (facility_id, submitted_reference)
    WHERE submitted_reference IS NOT NULL;

-- Historical summary-only imports have no reviewed allocations or original
-- command identity. Leave them readable without inventing settlement evidence.
ALTER TABLE remittance_imports
    ADD COLUMN reviewed_input jsonb,
    ADD CONSTRAINT nhis_remittance_reviewed_input_shape CHECK (
        reviewed_input IS NULL OR (
            imported_by_user_id IS NOT NULL
            AND jsonb_typeof(reviewed_input) = 'object'
            AND jsonb_typeof(reviewed_input->'client_request_id') IS NOT DISTINCT FROM 'string'
            AND reviewed_input->>'client_request_id' = id::text
        )
    );

ALTER TABLE remittance_import_lines
    ADD COLUMN ar_adjustment_id uuid REFERENCES nhis_claim_ar_adjustments(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX nhis_remittance_lines_adjustment_idx
    ON remittance_import_lines (ar_adjustment_id)
    WHERE ar_adjustment_id IS NOT NULL;
