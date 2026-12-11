-- Keep original team shifts immutable. A separate live claim owns the duty
-- date until its reviewed draft is cancelled or the shift is published.
CREATE UNIQUE INDEX department_roster_team_shift_claim_scope_idx
    ON department_roster_team_shifts(facility_id,department_id,duty_type_id,roster_date,id);

CREATE TABLE department_roster_team_shift_claims (
    facility_id uuid NOT NULL,
    department_id uuid NOT NULL,
    duty_type_id uuid NOT NULL,
    roster_date date NOT NULL,
    team_shift_id uuid NOT NULL,
    PRIMARY KEY(facility_id,department_id,duty_type_id,roster_date),
    UNIQUE(team_shift_id),
    CONSTRAINT department_roster_live_claim_source_fk
        FOREIGN KEY(facility_id,department_id,duty_type_id,roster_date,team_shift_id)
        REFERENCES department_roster_team_shifts(facility_id,department_id,duty_type_id,roster_date,id)
        ON DELETE RESTRICT
);

CREATE TABLE department_roster_team_draft_cancellations (
    team_shift_id uuid PRIMARY KEY,
    facility_id uuid NOT NULL,
    department_id uuid NOT NULL,
    duty_type_id uuid NOT NULL,
    roster_date date NOT NULL,
    client_request_id uuid NOT NULL,
    actor_user_id uuid NOT NULL,
    reviewed_entries jsonb NOT NULL,
    reason text NOT NULL,
    cancelled_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT department_roster_draft_cancel_review_check
        CHECK(jsonb_typeof(reviewed_entries)='array' AND jsonb_array_length(reviewed_entries) BETWEEN 1 AND 25),
    CONSTRAINT department_roster_draft_cancel_reason_check CHECK(length(btrim(reason)) BETWEEN 1 AND 255),
    UNIQUE(facility_id,client_request_id),
    CONSTRAINT department_roster_draft_cancel_source_fk
        FOREIGN KEY(facility_id,department_id,duty_type_id,roster_date,team_shift_id)
        REFERENCES department_roster_team_shifts(facility_id,department_id,duty_type_id,roster_date,id)
        ON DELETE RESTRICT,
    CONSTRAINT department_roster_draft_cancel_actor_fk
        FOREIGN KEY(facility_id,actor_user_id) REFERENCES users(facility_id,id) ON DELETE RESTRICT,
    CONSTRAINT department_roster_draft_cancel_receipt_fk
        FOREIGN KEY(facility_id,client_request_id)
        REFERENCES department_roster_commands(facility_id,client_request_id)
        ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
);

DO $$
DECLARE
    old_name name;
BEGIN
    IF EXISTS (
        SELECT 1 FROM department_roster_team_shifts s
        WHERE NOT EXISTS (SELECT 1 FROM department_roster_entries e WHERE e.team_shift_id=s.id)
    ) THEN
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='department_roster_team_shift_has_no_entries';
    END IF;
    SELECT conname INTO STRICT old_name FROM pg_constraint
        WHERE conrelid='department_roster_team_shifts'::regclass AND contype='u'
          AND pg_get_constraintdef(oid)='UNIQUE (facility_id, department_id, duty_type_id, roster_date)';
    EXECUTE format('ALTER TABLE department_roster_team_shifts DROP CONSTRAINT %I',old_name);
END;
$$;

INSERT INTO department_roster_team_shift_claims(facility_id,department_id,duty_type_id,roster_date,team_shift_id)
SELECT facility_id,department_id,duty_type_id,roster_date,id FROM department_roster_team_shifts;

CREATE FUNCTION department_roster_claim_team_shift() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO department_roster_team_shift_claims(facility_id,department_id,duty_type_id,roster_date,team_shift_id)
    VALUES(NEW.facility_id,NEW.department_id,NEW.duty_type_id,NEW.roster_date,NEW.id);
    RETURN NEW;
END;
$$;

CREATE FUNCTION department_roster_guard_live_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='INSERT' THEN
        IF EXISTS(SELECT 1 FROM department_roster_team_draft_cancellations c WHERE c.team_shift_id=NEW.team_shift_id) THEN
            RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='department_roster_cancelled_claim_cannot_return';
        END IF;
        RETURN NEW;
    END IF;
    IF TG_OP='DELETE'
        AND EXISTS(SELECT 1 FROM department_roster_team_draft_cancellations c
            WHERE (c.facility_id,c.department_id,c.team_shift_id)=(OLD.facility_id,OLD.department_id,OLD.team_shift_id))
        AND NOT EXISTS(SELECT 1 FROM department_roster_entries e WHERE e.team_shift_id=OLD.team_shift_id)
    THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='department_roster_live_claim_requires_draft_cancellation';
END;
$$;

CREATE FUNCTION department_roster_guard_team_draft_entries() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='DELETE' THEN
        IF OLD.team_shift_id IS NULL THEN
            RETURN OLD;
        END IF;
        IF OLD.status='draft' AND EXISTS(
            SELECT 1 FROM department_roster_team_draft_cancellations c
            WHERE (c.facility_id,c.department_id,c.team_shift_id)=(OLD.facility_id,OLD.department_id,OLD.team_shift_id)
        ) THEN
            RETURN OLD;
        END IF;
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='department_roster_team_entry_requires_draft_cancellation';
    END IF;
    IF TG_OP='UPDATE' AND (OLD.team_shift_id IS NOT NULL OR NEW.team_shift_id IS NOT NULL)
        AND ROW(OLD.id,OLD.facility_id,OLD.department_id,OLD.duty_type_id,OLD.team_shift_id,
                OLD.roster_membership_id,OLD.practitioner_id,OLD.starts_at,OLD.ends_at,OLD.source,OLD.created_by_user_id)
            IS DISTINCT FROM
            ROW(NEW.id,NEW.facility_id,NEW.department_id,NEW.duty_type_id,NEW.team_shift_id,
                NEW.roster_membership_id,NEW.practitioner_id,NEW.starts_at,NEW.ends_at,NEW.source,NEW.created_by_user_id)
    THEN
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='department_roster_team_entry_identity_is_immutable';
    END IF;
    IF TG_OP='UPDATE' AND OLD.team_shift_id IS NOT NULL AND OLD.status='published'
        AND ROW(OLD.status,OLD.version,OLD.published_by_user_id,OLD.published_at)
            IS DISTINCT FROM ROW(NEW.status,NEW.version,NEW.published_by_user_id,NEW.published_at)
    THEN
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='department_roster_published_team_entry_is_immutable';
    END IF;
    IF TG_OP='INSERT' AND NEW.team_shift_id IS NOT NULL THEN
        PERFORM 1 FROM department_roster_team_shift_claims c
        WHERE (c.facility_id,c.department_id,c.team_shift_id)=(NEW.facility_id,NEW.department_id,NEW.team_shift_id)
        FOR SHARE;
        IF NOT FOUND OR EXISTS(
            SELECT 1 FROM department_roster_team_draft_cancellations c WHERE c.team_shift_id=NEW.team_shift_id
        ) OR NEW.status<>'draft' THEN
            RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='department_roster_new_team_entry_requires_live_draft';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION department_roster_verify_draft_cancellation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    actual_entries jsonb;
    has_published boolean;
BEGIN
    PERFORM 1 FROM department_roster_team_shift_claims c
    WHERE (c.facility_id,c.department_id,c.duty_type_id,c.roster_date,c.team_shift_id)=
        (NEW.facility_id,NEW.department_id,NEW.duty_type_id,NEW.roster_date,NEW.team_shift_id)
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='department_roster_draft_claim_is_unavailable';
    END IF;
    SELECT jsonb_agg(jsonb_build_object('id',e.id,'version',e.version) ORDER BY e.id),bool_or(e.status<>'draft')
    INTO actual_entries,has_published
    FROM (
        SELECT id,version,status FROM department_roster_entries
        WHERE (facility_id,department_id,team_shift_id)=(NEW.facility_id,NEW.department_id,NEW.team_shift_id)
        ORDER BY id LIMIT 26 FOR UPDATE
    ) e;
    IF actual_entries IS NULL OR has_published OR actual_entries IS DISTINCT FROM NEW.reviewed_entries THEN
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='department_roster_team_draft_review_is_stale';
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION department_roster_require_draft_cancellation_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS(SELECT 1 FROM department_roster_entries e WHERE e.team_shift_id=NEW.team_shift_id)
       OR EXISTS(SELECT 1 FROM department_roster_team_shift_claims c WHERE c.team_shift_id=NEW.team_shift_id)
       OR NOT EXISTS(
           SELECT 1 FROM department_roster_commands c
           WHERE (c.facility_id,c.department_id,c.client_request_id,c.actor_user_id)=
                 (NEW.facility_id,NEW.department_id,NEW.client_request_id,NEW.actor_user_id)
             AND c.receipt #>> '{result,action}'='cancel_team_draft'
             AND c.receipt #>> '{result,team_shift_id}'=NEW.team_shift_id::text
       )
    THEN
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='department_roster_draft_cancellation_requires_complete_receipt';
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER department_roster_team_claim_insert AFTER INSERT ON department_roster_team_shifts
    FOR EACH ROW EXECUTE FUNCTION department_roster_claim_team_shift();
CREATE TRIGGER department_roster_live_claim_guard BEFORE INSERT OR UPDATE OR DELETE ON department_roster_team_shift_claims
    FOR EACH ROW EXECUTE FUNCTION department_roster_guard_live_claim();
CREATE TRIGGER department_roster_live_claim_no_truncate BEFORE TRUNCATE ON department_roster_team_shift_claims
    FOR EACH STATEMENT EXECUTE FUNCTION department_roster_keep_history();
CREATE TRIGGER department_roster_team_entry_guard BEFORE INSERT OR UPDATE OR DELETE ON department_roster_entries
    FOR EACH ROW EXECUTE FUNCTION department_roster_guard_team_draft_entries();
CREATE TRIGGER department_roster_team_entry_no_truncate BEFORE TRUNCATE ON department_roster_entries
    FOR EACH STATEMENT EXECUTE FUNCTION department_roster_keep_history();
CREATE TRIGGER department_roster_draft_cancellation_review BEFORE INSERT ON department_roster_team_draft_cancellations
    FOR EACH ROW EXECUTE FUNCTION department_roster_verify_draft_cancellation();
CREATE TRIGGER department_roster_draft_cancellation_keep_history BEFORE UPDATE OR DELETE OR TRUNCATE
    ON department_roster_team_draft_cancellations
    FOR EACH STATEMENT EXECUTE FUNCTION department_roster_keep_history();
CREATE CONSTRAINT TRIGGER department_roster_draft_cancellation_receipt AFTER INSERT ON department_roster_team_draft_cancellations
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    EXECUTE FUNCTION department_roster_require_draft_cancellation_receipt();
