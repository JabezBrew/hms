CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE UNIQUE INDEX department_roster_units_facility_identity_idx
    ON organization_units(facility_id, id);

CREATE TABLE department_roster_duty_types (
    id uuid PRIMARY KEY,
    facility_id uuid NOT NULL,
    department_id uuid NOT NULL,
    code text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{1,40}$'),
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    category text NOT NULL CHECK (category IN ('clinic', 'ward', 'on_call', 'theatre', 'admin')),
    created_by_user_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (facility_id, department_id, id),
    UNIQUE (facility_id, department_id, code),
    FOREIGN KEY (facility_id, department_id) REFERENCES organization_units(facility_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, created_by_user_id) REFERENCES users(facility_id, id) ON DELETE RESTRICT
);

CREATE INDEX department_roster_duty_types_page_idx
    ON department_roster_duty_types(facility_id, department_id, created_at, id);

CREATE TABLE department_roster_entries (
    id uuid PRIMARY KEY,
    facility_id uuid NOT NULL,
    department_id uuid NOT NULL,
    duty_type_id uuid NOT NULL,
    practitioner_id uuid NOT NULL,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
    version bigint NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 9007199254740991),
    source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'override')),
    created_by_user_id uuid NOT NULL,
    published_by_user_id uuid,
    published_at timestamptz,
    UNIQUE (facility_id, department_id, id),
    UNIQUE (facility_id, department_id, duty_type_id, starts_at),
    CHECK (ends_at > starts_at AND ends_at <= starts_at + INTERVAL '26 hours'),
    CHECK ((status = 'published' AND published_by_user_id IS NOT NULL AND published_at IS NOT NULL)
        OR (status = 'draft' AND published_by_user_id IS NULL AND published_at IS NULL)),
    FOREIGN KEY (facility_id, department_id, duty_type_id)
        REFERENCES department_roster_duty_types(facility_id, department_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, practitioner_id) REFERENCES practitioner_profiles(facility_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, created_by_user_id) REFERENCES users(facility_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, published_by_user_id) REFERENCES users(facility_id, id) ON DELETE RESTRICT,
    EXCLUDE USING gist (facility_id WITH =, department_id WITH =, duty_type_id WITH =,
        tstzrange(starts_at, ends_at, '[)') WITH &&) WHERE (status = 'published'),
    EXCLUDE USING gist (facility_id WITH =, practitioner_id WITH =,
        tstzrange(starts_at, ends_at, '[)') WITH &&) WHERE (status = 'published')
);

CREATE INDEX department_roster_entries_page_idx
    ON department_roster_entries(facility_id, department_id, starts_at, id);
CREATE INDEX department_roster_entries_published_page_idx
    ON department_roster_entries(facility_id, department_id, starts_at, id)
    WHERE status = 'published';

CREATE TABLE department_roster_overrides (
    facility_id uuid NOT NULL,
    department_id uuid NOT NULL,
    entry_id uuid NOT NULL,
    entry_version bigint NOT NULL CHECK (entry_version > 1),
    previous_practitioner_id uuid NOT NULL,
    replacement_practitioner_id uuid NOT NULL,
    changed_by_user_id uuid NOT NULL,
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 255),
    changed_at timestamptz NOT NULL,
    PRIMARY KEY (facility_id, department_id, entry_id, entry_version),
    CHECK (previous_practitioner_id <> replacement_practitioner_id),
    FOREIGN KEY (facility_id, department_id, entry_id)
        REFERENCES department_roster_entries(facility_id, department_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, previous_practitioner_id)
        REFERENCES practitioner_profiles(facility_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, replacement_practitioner_id)
        REFERENCES practitioner_profiles(facility_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, changed_by_user_id) REFERENCES users(facility_id, id) ON DELETE RESTRICT
);

CREATE TABLE department_roster_commands (
    facility_id uuid NOT NULL,
    department_id uuid NOT NULL,
    client_request_id uuid NOT NULL,
    actor_user_id uuid NOT NULL,
    digest bytea NOT NULL CHECK (octet_length(digest) = 32),
    receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object'),
    recorded_at timestamptz NOT NULL,
    PRIMARY KEY (facility_id, client_request_id),
    FOREIGN KEY (facility_id, department_id) REFERENCES organization_units(facility_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, actor_user_id) REFERENCES users(facility_id, id) ON DELETE RESTRICT
);

CREATE FUNCTION department_roster_keep_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'department_roster_history_is_immutable';
END;
$$;

CREATE TRIGGER department_roster_keep_override_history
    BEFORE UPDATE OR DELETE OR TRUNCATE ON department_roster_overrides
    FOR EACH STATEMENT EXECUTE FUNCTION department_roster_keep_history();
CREATE TRIGGER department_roster_keep_command_history
    BEFORE UPDATE OR DELETE OR TRUNCATE ON department_roster_commands
    FOR EACH STATEMENT EXECUTE FUNCTION department_roster_keep_history();
