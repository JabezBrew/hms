CREATE UNIQUE INDEX cash_sessions_facility_id_pair_idx ON cash_sessions(facility_id, id);

CREATE TABLE cash_session_reviews (
    facility_id uuid NOT NULL,
    cash_session_id uuid NOT NULL,
    reviewed_by_user_id uuid NOT NULL,
    request_id uuid NOT NULL,
    reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    notes text CHECK (notes IS NULL OR octet_length(notes) BETWEEN 1 AND 1000),
    closed_at timestamptz NOT NULL,
    counted_cash_minor bigint NOT NULL,
    variance_minor bigint NOT NULL,
    currency text NOT NULL,
    PRIMARY KEY (facility_id, cash_session_id),
    UNIQUE (facility_id, reviewed_by_user_id, request_id),
    FOREIGN KEY (facility_id, cash_session_id) REFERENCES cash_sessions(facility_id, id),
    FOREIGN KEY (facility_id, reviewed_by_user_id) REFERENCES users(facility_id, id)
);

CREATE FUNCTION guard_cash_session_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'cash session reviews are immutable' USING ERRCODE = '23514';
    END IF;
    PERFORM 1 FROM cash_sessions AS session
    WHERE session.facility_id = NEW.facility_id AND session.id = NEW.cash_session_id
        AND session.status = 'closed' AND session.closed_at = NEW.closed_at
        AND session.counted_cash_minor = NEW.counted_cash_minor
        AND session.variance_minor = NEW.variance_minor AND session.currency = NEW.currency
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'cash session review requires matching close evidence' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER cash_session_review_guard
BEFORE INSERT OR UPDATE OR DELETE ON cash_session_reviews
FOR EACH ROW EXECUTE FUNCTION guard_cash_session_review();
