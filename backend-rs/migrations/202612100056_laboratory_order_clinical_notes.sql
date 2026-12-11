ALTER TABLE public.lab_orders
    ADD COLUMN clinical_notes text,
    ADD CONSTRAINT laboratory_order_clinical_notes_size
        CHECK (clinical_notes IS NULL OR octet_length(clinical_notes) BETWEEN 1 AND 4000);
