-- Keep published source rows immutable. The exclusion lives on effective
-- practitioner intervals so a replacement releases only the unserved part.
CREATE UNIQUE INDEX department_roster_team_amendment_shift_scope_idx
    ON department_roster_team_shifts(facility_id,department_id,id);

CREATE TABLE department_roster_team_amendments (
    id uuid PRIMARY KEY,
    facility_id uuid NOT NULL,
    department_id uuid NOT NULL,
    team_shift_id uuid NOT NULL,
    replacement_team_id uuid NOT NULL,
    revision bigint NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
    effective_at timestamptz NOT NULL,
    recorded_at timestamptz NOT NULL,
    actor_user_id uuid NOT NULL,
    client_request_id uuid NOT NULL,
    reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 255),
    UNIQUE(facility_id,department_id,id),
    UNIQUE(facility_id,department_id,team_shift_id,revision),
    UNIQUE(facility_id,client_request_id),
    CHECK(effective_at>=recorded_at),
    FOREIGN KEY(facility_id,department_id,team_shift_id)
        REFERENCES department_roster_team_shifts(facility_id,department_id,id) ON DELETE RESTRICT,
    FOREIGN KEY(facility_id,department_id,replacement_team_id)
        REFERENCES department_roster_teams(facility_id,department_id,id) ON DELETE RESTRICT,
    FOREIGN KEY(facility_id,actor_user_id) REFERENCES users(facility_id,id) ON DELETE RESTRICT,
    FOREIGN KEY(facility_id,client_request_id)
        REFERENCES department_roster_commands(facility_id,client_request_id)
        ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE department_roster_team_amendment_members (
    id uuid PRIMARY KEY,
    facility_id uuid NOT NULL,
    department_id uuid NOT NULL,
    amendment_id uuid NOT NULL,
    roster_membership_id uuid NOT NULL,
    practitioner_id uuid NOT NULL,
    UNIQUE(facility_id,department_id,id),
    UNIQUE(amendment_id,practitioner_id),
    FOREIGN KEY(facility_id,department_id,amendment_id)
        REFERENCES department_roster_team_amendments(facility_id,department_id,id) ON DELETE RESTRICT,
    FOREIGN KEY(facility_id,department_id,practitioner_id,roster_membership_id)
        REFERENCES department_roster_memberships(facility_id,department_id,practitioner_id,id)
        ON DELETE RESTRICT
);

CREATE TABLE department_roster_practitioner_windows (
    id uuid PRIMARY KEY,
    facility_id uuid NOT NULL,
    department_id uuid NOT NULL,
    duty_type_id uuid NOT NULL,
    practitioner_id uuid NOT NULL,
    team_shift_id uuid,
    base_entry_id uuid,
    amendment_member_id uuid,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    CHECK((base_entry_id IS NOT NULL AND base_entry_id=id AND amendment_member_id IS NULL)
        OR (base_entry_id IS NULL AND amendment_member_id IS NOT NULL AND amendment_member_id=id AND team_shift_id IS NOT NULL)),
    CHECK(ends_at>starts_at AND ends_at<=starts_at+INTERVAL '26 hours'),
    FOREIGN KEY(facility_id,department_id,duty_type_id)
        REFERENCES department_roster_duty_types(facility_id,department_id,id) ON DELETE RESTRICT,
    FOREIGN KEY(facility_id,practitioner_id)
        REFERENCES practitioner_profiles(facility_id,id) ON DELETE RESTRICT,
    FOREIGN KEY(facility_id,department_id,team_shift_id)
        REFERENCES department_roster_team_shifts(facility_id,department_id,id) ON DELETE RESTRICT,
    FOREIGN KEY(facility_id,department_id,base_entry_id)
        REFERENCES department_roster_entries(facility_id,department_id,id) ON DELETE RESTRICT,
    FOREIGN KEY(facility_id,department_id,amendment_member_id)
        REFERENCES department_roster_team_amendment_members(facility_id,department_id,id) ON DELETE RESTRICT,
    CONSTRAINT department_roster_effective_practitioner_excl EXCLUDE USING gist
        (facility_id WITH =,practitioner_id WITH =,tstzrange(starts_at,ends_at,'[)') WITH &&)
);
CREATE INDEX department_roster_practitioner_windows_page_idx
    ON department_roster_practitioner_windows(facility_id,department_id,starts_at,id);
CREATE INDEX department_roster_team_coverage_windows_idx
    ON department_roster_practitioner_windows(facility_id,department_id,team_shift_id,ends_at,id)
    WHERE team_shift_id IS NOT NULL;

INSERT INTO department_roster_practitioner_windows(id,facility_id,department_id,duty_type_id,
    practitioner_id,team_shift_id,base_entry_id,starts_at,ends_at)
SELECT id,facility_id,department_id,duty_type_id,practitioner_id,team_shift_id,id,starts_at,ends_at
FROM department_roster_entries WHERE status='published';

DO $$
DECLARE old_name name;
BEGIN
    SELECT conname INTO STRICT old_name FROM pg_constraint
    WHERE conrelid='department_roster_entries'::regclass AND contype='x'
      AND pg_get_constraintdef(oid) LIKE 'EXCLUDE USING gist (facility_id WITH =, practitioner_id WITH =,%';
    EXECUTE format('ALTER TABLE department_roster_entries DROP CONSTRAINT %I',old_name);
END;
$$;

CREATE FUNCTION department_roster_project_publication() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status<>'published' THEN
        IF TG_OP='UPDATE' AND OLD.status='published' THEN
            RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='department_roster_publication_cannot_be_reopened';
        END IF;
        RETURN NULL;
    END IF;
    INSERT INTO department_roster_practitioner_windows(id,facility_id,department_id,duty_type_id,
        practitioner_id,team_shift_id,base_entry_id,starts_at,ends_at)
    VALUES(NEW.id,NEW.facility_id,NEW.department_id,NEW.duty_type_id,NEW.practitioner_id,NEW.team_shift_id,
        NEW.id,NEW.starts_at,NEW.ends_at)
    ON CONFLICT(id) DO UPDATE SET practitioner_id=EXCLUDED.practitioner_id,duty_type_id=EXCLUDED.duty_type_id,
        starts_at=EXCLUDED.starts_at,ends_at=EXCLUDED.ends_at
    WHERE EXCLUDED.team_shift_id IS NULL;
    RETURN NULL;
END;
$$;

CREATE FUNCTION department_roster_validate_amendment_member() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS(
        SELECT 1 FROM department_roster_team_amendments a
        JOIN department_roster_team_shifts g ON (g.facility_id,g.department_id,g.id)=(a.facility_id,a.department_id,a.team_shift_id)
        JOIN department_roster_memberships m ON (m.facility_id,m.department_id,m.id)=(a.facility_id,a.department_id,NEW.roster_membership_id)
        JOIN practitioner_profiles p ON (p.facility_id,p.id)=(m.facility_id,m.practitioner_id)
        JOIN staff_profiles s ON (s.facility_id,s.id)=(p.facility_id,p.staff_id)
        JOIN users u ON (u.facility_id,u.id)=(s.facility_id,s.user_id) AND u.is_active
        WHERE (a.facility_id,a.department_id,a.id)=(NEW.facility_id,NEW.department_id,NEW.amendment_id)
          AND m.team_id=a.replacement_team_id AND m.practitioner_id=NEW.practitioner_id
          AND m.effective_from<=g.roster_date AND (m.effective_through IS NULL OR m.effective_through>=g.roster_date)
          AND NOT EXISTS(SELECT 1 FROM department_roster_commands c
              WHERE (c.facility_id,c.client_request_id)=(a.facility_id,a.client_request_id))
    ) THEN
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='department_roster_amendment_member_is_unavailable';
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION department_roster_validate_amendment_commit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE member_count bigint;
BEGIN
    SELECT count(*) INTO member_count FROM department_roster_team_amendment_members m WHERE m.amendment_id=NEW.id;
    IF member_count NOT BETWEEN 1 AND 25
       OR NOT EXISTS(
          SELECT 1 FROM department_roster_team_shifts g
          JOIN department_roster_team_shift_claims c ON (c.facility_id,c.department_id,c.team_shift_id)=(g.facility_id,g.department_id,g.id)
          WHERE (g.facility_id,g.department_id,g.id)=(NEW.facility_id,NEW.department_id,NEW.team_shift_id)
            AND g.starts_at<=NEW.effective_at AND NEW.effective_at<g.ends_at
            AND EXISTS(SELECT 1 FROM department_roster_entries e WHERE e.team_shift_id=g.id AND e.status='published')
       )
       OR EXISTS(
          SELECT 1 FROM department_roster_team_amendment_members m
          JOIN department_roster_team_shifts g ON (g.facility_id,g.department_id,g.id)=(NEW.facility_id,NEW.department_id,NEW.team_shift_id)
          WHERE m.amendment_id=NEW.id AND NOT EXISTS(
            SELECT 1 FROM department_roster_practitioner_windows w WHERE w.amendment_member_id=m.id
              AND (w.facility_id,w.department_id,w.duty_type_id,w.team_shift_id,w.practitioner_id,w.starts_at,w.ends_at)=
                  (NEW.facility_id,NEW.department_id,g.duty_type_id,g.id,m.practitioner_id,NEW.effective_at,g.ends_at)
          )
       )
       OR EXISTS(
          SELECT 1 FROM department_roster_practitioner_windows w
          WHERE (w.facility_id,w.department_id,w.team_shift_id)=(NEW.facility_id,NEW.department_id,NEW.team_shift_id)
            AND w.ends_at>NEW.effective_at AND NOT EXISTS(
                SELECT 1 FROM department_roster_team_amendment_members m
                WHERE m.amendment_id=NEW.id AND m.id=w.amendment_member_id)
       )
       OR NOT EXISTS(
          SELECT 1 FROM department_roster_commands c
          WHERE (c.facility_id,c.department_id,c.client_request_id,c.actor_user_id)=
                (NEW.facility_id,NEW.department_id,NEW.client_request_id,NEW.actor_user_id)
            AND c.receipt #>> '{result,action}'='amend_team_coverage'
            AND c.receipt #>> '{result,team_shift_id}'=NEW.team_shift_id::text
            AND c.receipt #>> '{result,revision}'=NEW.revision::text
       ) THEN
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='department_roster_amendment_requires_complete_coverage_receipt';
    END IF;
    RETURN NULL;
END;
$$;

CREATE FUNCTION department_roster_validate_amendment_revision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE shift_start timestamptz; shift_end timestamptz; prior_revision bigint; last_effective timestamptz;
BEGIN
    SELECT g.starts_at,g.ends_at INTO shift_start,shift_end
    FROM department_roster_team_shift_claims c
    JOIN department_roster_team_shifts g ON (g.facility_id,g.department_id,g.id)=(c.facility_id,c.department_id,c.team_shift_id)
    WHERE (c.facility_id,c.department_id,c.team_shift_id)=(NEW.facility_id,NEW.department_id,NEW.team_shift_id)
      AND EXISTS(SELECT 1 FROM department_roster_entries e WHERE e.team_shift_id=g.id AND e.status='published')
    FOR UPDATE OF c;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='department_roster_amendment_shift_unavailable';
    END IF;
    SELECT a.revision,a.effective_at INTO prior_revision,last_effective FROM department_roster_team_amendments a
    WHERE (a.facility_id,a.department_id,a.team_shift_id)=(NEW.facility_id,NEW.department_id,NEW.team_shift_id)
    ORDER BY a.revision DESC LIMIT 1;
    IF NEW.revision<>COALESCE(prior_revision,0)+1
       OR NEW.effective_at<>GREATEST(NEW.recorded_at,shift_start)
       OR NEW.effective_at<COALESCE(last_effective,shift_start)
       OR NEW.effective_at>=shift_end THEN
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='department_roster_amendment_revision_mismatch';
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION department_roster_guard_practitioner_window() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cutover timestamptz;
BEGIN
    IF TG_OP IN ('UPDATE','DELETE') AND OLD.team_shift_id IS NOT NULL THEN
        SELECT a.effective_at INTO cutover FROM department_roster_team_amendments a
        WHERE (a.facility_id,a.department_id,a.team_shift_id)=(OLD.facility_id,OLD.department_id,OLD.team_shift_id)
          AND NOT EXISTS(SELECT 1 FROM department_roster_commands c
              WHERE (c.facility_id,c.client_request_id)=(a.facility_id,a.client_request_id))
        ORDER BY a.revision DESC LIMIT 1;
        IF TG_OP='DELETE' AND cutover<=OLD.starts_at THEN
            RETURN OLD;
        ELSIF TG_OP='UPDATE' AND OLD.starts_at<cutover AND cutover<OLD.ends_at AND NEW.ends_at=cutover
           AND ROW(NEW.id,NEW.facility_id,NEW.department_id,NEW.duty_type_id,NEW.practitioner_id,NEW.team_shift_id,
                   NEW.base_entry_id,NEW.amendment_member_id,NEW.starts_at)
               IS NOT DISTINCT FROM
               ROW(OLD.id,OLD.facility_id,OLD.department_id,OLD.duty_type_id,OLD.practitioner_id,OLD.team_shift_id,
                   OLD.base_entry_id,OLD.amendment_member_id,OLD.starts_at)
        THEN
            RETURN NEW;
        END IF;
    ELSIF TG_OP='INSERT' AND NEW.amendment_member_id IS NOT NULL AND EXISTS(
        SELECT 1 FROM department_roster_team_amendment_members m
        JOIN department_roster_team_amendments a ON (a.facility_id,a.department_id,a.id)=(m.facility_id,m.department_id,m.amendment_id)
        JOIN department_roster_team_shifts g ON (g.facility_id,g.department_id,g.id)=(a.facility_id,a.department_id,a.team_shift_id)
        WHERE (m.facility_id,m.department_id,m.id)=(NEW.facility_id,NEW.department_id,NEW.amendment_member_id)
          AND (g.duty_type_id,g.id,m.practitioner_id,a.effective_at,g.ends_at)=
              (NEW.duty_type_id,NEW.team_shift_id,NEW.practitioner_id,NEW.starts_at,NEW.ends_at)
          AND NOT EXISTS(SELECT 1 FROM department_roster_commands c
              WHERE (c.facility_id,c.client_request_id)=(a.facility_id,a.client_request_id))
    ) THEN
        RETURN NEW;
    ELSIF TG_OP IN ('INSERT','UPDATE') AND NEW.base_entry_id IS NOT NULL AND EXISTS(
        SELECT 1 FROM department_roster_entries e
        WHERE (e.facility_id,e.department_id,e.id)=(NEW.facility_id,NEW.department_id,NEW.base_entry_id)
          AND e.status='published' AND e.team_shift_id IS NOT DISTINCT FROM NEW.team_shift_id
          AND (e.duty_type_id,e.practitioner_id,e.starts_at,e.ends_at)=
              (NEW.duty_type_id,NEW.practitioner_id,NEW.starts_at,NEW.ends_at)
          AND NOT EXISTS(SELECT 1 FROM department_roster_team_amendments a WHERE a.team_shift_id=e.team_shift_id)
    ) THEN
        IF TG_OP='INSERT' OR (OLD.id,OLD.facility_id,OLD.department_id,OLD.base_entry_id)
            IS NOT DISTINCT FROM (NEW.id,NEW.facility_id,NEW.department_id,NEW.base_entry_id) THEN
            RETURN NEW;
        END IF;
    END IF;
    RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='department_roster_window_requires_publication_or_amendment';
END;
$$;

CREATE TRIGGER department_roster_project_publication
    AFTER INSERT OR UPDATE OF status,practitioner_id,duty_type_id,starts_at,ends_at ON department_roster_entries
    FOR EACH ROW EXECUTE FUNCTION department_roster_project_publication();
CREATE TRIGGER department_roster_validate_amendment_member
    BEFORE INSERT ON department_roster_team_amendment_members
    FOR EACH ROW EXECUTE FUNCTION department_roster_validate_amendment_member();
CREATE CONSTRAINT TRIGGER department_roster_validate_amendment_commit
    AFTER INSERT ON department_roster_team_amendments DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION department_roster_validate_amendment_commit();
CREATE TRIGGER department_roster_validate_amendment_revision BEFORE INSERT ON department_roster_team_amendments
    FOR EACH ROW EXECUTE FUNCTION department_roster_validate_amendment_revision();
CREATE TRIGGER department_roster_guard_practitioner_window BEFORE INSERT OR UPDATE OR DELETE ON department_roster_practitioner_windows
    FOR EACH ROW EXECUTE FUNCTION department_roster_guard_practitioner_window();
CREATE TRIGGER department_roster_practitioner_windows_no_truncate BEFORE TRUNCATE ON department_roster_practitioner_windows
    FOR EACH STATEMENT EXECUTE FUNCTION department_roster_keep_history();
CREATE TRIGGER department_roster_team_amendments_keep_history
    BEFORE UPDATE OR DELETE OR TRUNCATE ON department_roster_team_amendments
    FOR EACH STATEMENT EXECUTE FUNCTION department_roster_keep_history();
CREATE TRIGGER department_roster_amendment_members_keep_history
    BEFORE UPDATE OR DELETE OR TRUNCATE ON department_roster_team_amendment_members
    FOR EACH STATEMENT EXECUTE FUNCTION department_roster_keep_history();

CREATE VIEW department_roster_projected_entries AS
SELECT e.id,e.facility_id,e.department_id,e.duty_type_id,e.practitioner_id,e.starts_at,e.ends_at,
       e.status,e.version,e.published_at,e.source,e.team_shift_id,NULL::uuid AS amendment_team_id
FROM department_roster_entries e WHERE e.status='draft'
UNION ALL
SELECT w.id,w.facility_id,w.department_id,w.duty_type_id,w.practitioner_id,w.starts_at,w.ends_at,
       'published'::text,COALESCE(e.version,a.revision),COALESCE(e.published_at,a.recorded_at),
       COALESCE(e.source,'amendment'),w.team_shift_id,a.replacement_team_id
FROM department_roster_practitioner_windows w
LEFT JOIN department_roster_entries e ON (e.facility_id,e.department_id,e.id)=(w.facility_id,w.department_id,w.base_entry_id)
LEFT JOIN department_roster_team_amendment_members m ON (m.facility_id,m.department_id,m.id)=(w.facility_id,w.department_id,w.amendment_member_id)
LEFT JOIN department_roster_team_amendments a ON (a.facility_id,a.department_id,a.id)=(m.facility_id,m.department_id,m.amendment_id);


-- Exact historical lookup keeps immutable source evidence addressable if a
-- pre-start change removes its zero-duration effective projection.
CREATE VIEW department_roster_historical_entries AS
SELECT e.id,e.facility_id,e.department_id,e.duty_type_id,e.practitioner_id,e.starts_at,e.ends_at,
       e.status,e.version,e.published_at,e.source,e.team_shift_id,NULL::uuid AS amendment_team_id
FROM department_roster_entries e WHERE e.status='published' AND e.team_shift_id IS NOT NULL
UNION ALL
SELECT m.id,a.facility_id,a.department_id,g.duty_type_id,m.practitioner_id,a.effective_at,g.ends_at,
       'published'::text,a.revision,a.recorded_at,'amendment'::text,g.id,a.replacement_team_id
FROM department_roster_team_amendment_members m
JOIN department_roster_team_amendments a ON (a.facility_id,a.department_id,a.id)=(m.facility_id,m.department_id,m.amendment_id)
JOIN department_roster_team_shifts g ON (g.facility_id,g.department_id,g.id)=(a.facility_id,a.department_id,a.team_shift_id);
