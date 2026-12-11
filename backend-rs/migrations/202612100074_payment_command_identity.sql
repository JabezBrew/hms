ALTER TABLE payments
    ADD COLUMN client_request_id uuid,
    ADD COLUMN command_actor_user_id uuid,
    ADD CONSTRAINT payments_command_identity_check CHECK (
        (client_request_id IS NULL AND command_actor_user_id IS NULL)
        OR (client_request_id IS NOT NULL AND command_actor_user_id IS NOT NULL
            AND client_request_id <> '00000000-0000-0000-0000-000000000000'::uuid
            AND command_actor_user_id <> '00000000-0000-0000-0000-000000000000'::uuid)
    );

CREATE UNIQUE INDEX payments_facility_client_request_idx
    ON payments (facility_id, client_request_id)
    WHERE client_request_id IS NOT NULL;

CREATE FUNCTION protect_payment_command_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (OLD.client_request_id IS NOT NULL OR NEW.client_request_id IS NOT NULL) AND
        ROW(OLD.id, OLD.facility_id, OLD.invoice_id, OLD.cash_session_id, OLD.receipt_number,
            OLD.amount_minor, OLD.currency, OLD.method, OLD.paid_at,
            OLD.client_request_id, OLD.command_actor_user_id)
        IS DISTINCT FROM
        ROW(NEW.id, NEW.facility_id, NEW.invoice_id, NEW.cash_session_id, NEW.receipt_number,
            NEW.amount_minor, NEW.currency, NEW.method, NEW.paid_at,
            NEW.client_request_id, NEW.command_actor_user_id)
    THEN
        RAISE EXCEPTION 'payment command identity and receipt values are immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER payment_command_identity_guard
BEFORE UPDATE OF id, facility_id, invoice_id, cash_session_id, receipt_number, amount_minor,
    currency, method, paid_at, client_request_id, command_actor_user_id ON payments
FOR EACH ROW EXECUTE FUNCTION protect_payment_command_identity();
