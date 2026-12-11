CREATE TABLE cash_session_movements (
    id uuid PRIMARY KEY,
    facility_id uuid NOT NULL,
    cash_session_id uuid NOT NULL,
    recorded_by_user_id uuid NOT NULL,
    client_request_id uuid NOT NULL,
    direction text NOT NULL CHECK (direction IN ('in', 'out')),
    movement_type text NOT NULL CHECK (
        (movement_type = 'float_in' AND direction = 'in')
        OR (movement_type IN ('float_out', 'cash_drop', 'expense') AND direction = 'out')
        OR movement_type = 'adjustment'
    ),
    amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 1 AND 9999999999),
    currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    reference text CHECK (reference IS NULL OR octet_length(reference) BETWEEN 1 AND 100),
    notes text CHECK (notes IS NULL OR octet_length(notes) BETWEEN 1 AND 1000),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT cash_session_movement_request_key UNIQUE (facility_id, recorded_by_user_id, client_request_id),
    FOREIGN KEY (facility_id, cash_session_id) REFERENCES cash_sessions(facility_id, id),
    FOREIGN KEY (facility_id, recorded_by_user_id) REFERENCES users(facility_id, id)
);

CREATE INDEX cash_session_movements_ledger_idx
    ON cash_session_movements (facility_id, cash_session_id, recorded_at DESC, id DESC);

CREATE FUNCTION guard_cash_session_movement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'cash movements are immutable' USING ERRCODE = '23514';
    END IF;
    PERFORM 1 FROM cash_sessions AS session
    WHERE session.facility_id = NEW.facility_id AND session.id = NEW.cash_session_id
      AND session.opened_by_user_id = NEW.recorded_by_user_id
      AND session.status = 'open' AND session.currency = NEW.currency
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'cash movement requires the original open session' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER cash_session_movement_guard
    BEFORE INSERT OR UPDATE OR DELETE ON cash_session_movements
    FOR EACH ROW EXECUTE FUNCTION guard_cash_session_movement();

CREATE TRIGGER cash_session_movement_truncate_guard
    BEFORE TRUNCATE ON cash_session_movements
    FOR EACH STATEMENT EXECUTE FUNCTION guard_cash_session_movement();
