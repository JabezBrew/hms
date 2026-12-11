CREATE TABLE department_roster_teams (
    id uuid PRIMARY KEY,
    facility_id uuid NOT NULL,
    department_id uuid NOT NULL,
    code text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{1,40}$'),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    created_by_user_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (facility_id, department_id, id),
    UNIQUE (facility_id, department_id, code),
    FOREIGN KEY (facility_id, department_id) REFERENCES organization_units(facility_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, created_by_user_id) REFERENCES users(facility_id, id) ON DELETE RESTRICT
);

CREATE INDEX department_roster_teams_page_idx
    ON department_roster_teams(facility_id, department_id, created_at, id);

CREATE TABLE department_roster_memberships (
    id uuid PRIMARY KEY,
    facility_id uuid NOT NULL,
    department_id uuid NOT NULL,
    team_id uuid,
    practitioner_id uuid NOT NULL,
    effective_from date NOT NULL,
    effective_through date,
    version bigint NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 9007199254740991),
    created_by_user_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (facility_id, department_id, practitioner_id, id),
    CHECK (effective_through IS NULL OR effective_through >= effective_from),
    FOREIGN KEY (facility_id, department_id) REFERENCES organization_units(facility_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, department_id, team_id)
        REFERENCES department_roster_teams(facility_id, department_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, practitioner_id) REFERENCES practitioner_profiles(facility_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, created_by_user_id) REFERENCES users(facility_id, id) ON DELETE RESTRICT,
    EXCLUDE USING gist (facility_id WITH =, department_id WITH =, practitioner_id WITH =,
        (COALESCE(team_id,'00000000-0000-0000-0000-000000000000'::uuid)) WITH =,
        daterange(effective_from,effective_through,'[]') WITH &&)
);

CREATE INDEX department_roster_memberships_page_idx
    ON department_roster_memberships(facility_id, department_id, created_at, id);
CREATE INDEX department_roster_team_memberships_lookup_idx
    ON department_roster_memberships(facility_id, department_id, team_id, effective_from, practitioner_id)
    WHERE team_id IS NOT NULL;

CREATE TABLE department_roster_team_shifts (
    id uuid PRIMARY KEY,
    facility_id uuid NOT NULL,
    department_id uuid NOT NULL,
    team_id uuid NOT NULL,
    duty_type_id uuid NOT NULL,
    roster_date date NOT NULL,
    utc_offset_minutes smallint NOT NULL CHECK (utc_offset_minutes BETWEEN -840 AND 840),
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    source text NOT NULL CHECK (source IN ('generated','imported')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    created_by_user_id uuid NOT NULL,
    CHECK (ends_at > starts_at AND ends_at <= starts_at + INTERVAL '26 hours'),
    CHECK (((starts_at AT TIME ZONE 'UTC') + make_interval(mins => utc_offset_minutes))::date = roster_date),
    UNIQUE (facility_id, department_id, duty_type_id, roster_date),
    UNIQUE (facility_id, department_id, duty_type_id, starts_at, ends_at, source, id),
    FOREIGN KEY (facility_id, department_id, team_id)
        REFERENCES department_roster_teams(facility_id, department_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, department_id, duty_type_id)
        REFERENCES department_roster_duty_types(facility_id, department_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, created_by_user_id) REFERENCES users(facility_id, id) ON DELETE RESTRICT
);

-- Migration 037 used PostgreSQL-generated names for its duty uniqueness,
-- exclusion, and source checks. Locate their exact layout before replacing.
DO $$
DECLARE
    old_name name;
BEGIN
    SELECT conname INTO STRICT old_name FROM pg_constraint
        WHERE conrelid='department_roster_entries'::regclass AND contype='u'
          AND pg_get_constraintdef(oid)='UNIQUE (facility_id, department_id, duty_type_id, starts_at)';
    EXECUTE format('ALTER TABLE department_roster_entries DROP CONSTRAINT %I',old_name);

    SELECT conname INTO STRICT old_name FROM pg_constraint
        WHERE conrelid='department_roster_entries'::regclass AND contype='x'
          AND pg_get_constraintdef(oid) LIKE 'EXCLUDE USING gist (facility_id WITH =, department_id WITH =, duty_type_id WITH =,%';
    EXECUTE format('ALTER TABLE department_roster_entries DROP CONSTRAINT %I',old_name);

    SELECT conname INTO STRICT old_name FROM pg_constraint
        WHERE conrelid='department_roster_entries'::regclass AND contype='c'
          AND conkey=ARRAY[(SELECT attnum FROM pg_attribute
            WHERE attrelid='department_roster_entries'::regclass AND attname='source')];
    EXECUTE format('ALTER TABLE department_roster_entries DROP CONSTRAINT %I',old_name);
END;
$$;

ALTER TABLE department_roster_entries
    ADD COLUMN team_shift_id uuid,
    ADD COLUMN roster_membership_id uuid,
    ADD CONSTRAINT department_roster_entry_membership_fk
        FOREIGN KEY (facility_id,department_id,practitioner_id,roster_membership_id)
        REFERENCES department_roster_memberships(facility_id,department_id,practitioner_id,id)
        ON DELETE RESTRICT,
    ADD CONSTRAINT department_roster_entry_team_source_check CHECK (
        (team_shift_id IS NULL AND roster_membership_id IS NULL AND source IN ('manual','override'))
        OR (team_shift_id IS NOT NULL AND roster_membership_id IS NOT NULL AND source IN ('generated','imported'))
    ),
    ADD CONSTRAINT department_roster_entry_team_shift_fk
        FOREIGN KEY (facility_id,department_id,duty_type_id,starts_at,ends_at,source,team_shift_id)
        REFERENCES department_roster_team_shifts(facility_id,department_id,duty_type_id,starts_at,ends_at,source,id)
        ON DELETE RESTRICT,
    ADD CONSTRAINT department_roster_distinct_duty_start_excl
        EXCLUDE USING gist (facility_id WITH =, department_id WITH =, duty_type_id WITH =,
            starts_at WITH =, (COALESCE(team_shift_id,id)) WITH <>),
    ADD CONSTRAINT department_roster_distinct_published_duty_excl
        EXCLUDE USING gist (facility_id WITH =, department_id WITH =, duty_type_id WITH =,
            tstzrange(starts_at,ends_at,'[)') WITH &&, (COALESCE(team_shift_id,id)) WITH <>)
        WHERE (status='published');

CREATE UNIQUE INDEX department_roster_team_shift_practitioners_idx
    ON department_roster_entries(team_shift_id,practitioner_id) WHERE team_shift_id IS NOT NULL;

CREATE FUNCTION department_roster_team_publication_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.team_shift_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM department_roster_entries r
        WHERE r.team_shift_id=NEW.team_shift_id AND r.status<>NEW.status
    ) THEN
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='department_roster_team_shift_requires_whole_publication';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER department_roster_team_publication_guard
    AFTER INSERT OR UPDATE ON department_roster_entries
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    EXECUTE FUNCTION department_roster_team_publication_guard();

CREATE TRIGGER department_roster_team_shifts_keep_history
    BEFORE UPDATE OR DELETE OR TRUNCATE ON department_roster_team_shifts
    FOR EACH STATEMENT EXECUTE FUNCTION department_roster_keep_history();
