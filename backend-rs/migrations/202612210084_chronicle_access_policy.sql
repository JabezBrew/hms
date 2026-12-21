-- Facilities without a policy retain the original care-team requirement.
-- Version zero is reserved for that implicit policy.
CREATE TABLE chronicle_access_policies (
    facility_id uuid PRIMARY KEY REFERENCES facilities(id) ON DELETE RESTRICT,
    require_care_team boolean NOT NULL DEFAULT true,
    version bigint NOT NULL CHECK (version > 0),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_by_user_id uuid NOT NULL,
    FOREIGN KEY (facility_id, updated_by_user_id)
        REFERENCES users(facility_id, id) ON DELETE RESTRICT
);
