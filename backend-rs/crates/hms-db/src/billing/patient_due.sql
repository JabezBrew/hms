-- NULL means the split needs review. It must never authorize collection or clearance.
CASE
    WHEN i.status NOT IN ('issued', 'partially_paid', 'paid')
      OR i.paid_amount_minor NOT BETWEEN 0 AND i.gross_amount_minor THEN NULL
    WHEN c.id IS NULL THEN i.gross_amount_minor::numeric - i.paid_amount_minor
    WHEN c.patient_id = i.patient_id AND c.currency = i.currency
      AND c.status IN ('ready', 'submitted', 'remitted')
      AND c.amount_minor BETWEEN 0 AND i.gross_amount_minor
      AND c.patient_liability_minor >= 0 AND c.payer_receivable_minor >= 0 AND c.written_off_minor >= 0
      AND c.patient_liability_minor::numeric + c.payer_receivable_minor + c.written_off_minor <= c.amount_minor
      AND i.paid_amount_minor <= i.gross_amount_minor::numeric - c.amount_minor + c.patient_liability_minor
    THEN i.gross_amount_minor::numeric - c.amount_minor + c.patient_liability_minor - i.paid_amount_minor
END
