CREATE UNIQUE INDEX organization_units_facility_referral_destination_idx
    ON organization_units (facility_id, id);

ALTER TABLE referrals
    ADD COLUMN destination_user_id uuid,
    ADD COLUMN destination_unit_id uuid,
    ADD CONSTRAINT referral_exact_destination CHECK (num_nonnulls(destination_user_id, destination_unit_id) <= 1),
    ADD CONSTRAINT referral_destination_user_facility_fk FOREIGN KEY (facility_id, destination_user_id)
        REFERENCES users (facility_id, id) ON DELETE RESTRICT,
    ADD CONSTRAINT referral_destination_unit_facility_fk FOREIGN KEY (facility_id, destination_unit_id)
        REFERENCES organization_units (facility_id, id) ON DELETE RESTRICT;

CREATE INDEX referrals_recipient_user_idx ON referrals (facility_id, destination_user_id, created_at, id)
    WHERE destination_user_id IS NOT NULL;
CREATE INDEX referrals_recipient_unit_idx ON referrals (facility_id, destination_unit_id, created_at, id)
    WHERE destination_unit_id IS NOT NULL;
CREATE INDEX referrals_sender_idx ON referrals (facility_id, created_by_user_id, created_at, id);

CREATE FUNCTION referral_destination_reviewer(facility uuid, receiver uuid, named uuid, unit uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT COALESCE(receiver = named, false) OR EXISTS (
        SELECT 1 FROM organization_units u
        JOIN permission_assignments g ON (g.facility_id, g.scope_id) = (u.facility_id, u.id)
        WHERE (u.facility_id, u.id) = (facility, unit) AND u.is_active
          AND u.unit_type IN ('department', 'service')
          AND g.scope_type = 'organization_unit' AND g.permission_code = 'referral.manage'
          AND g.grantee_user_id = receiver AND g.status = 'active'
          AND g.starts_at <= statement_timestamp()
          AND (g.ends_at IS NULL OR g.ends_at > statement_timestamp())
    ) OR EXISTS (
        SELECT 1 FROM organization_units u
        JOIN positions p ON (p.facility_id, p.org_unit_id) = (u.facility_id, u.id)
        JOIN position_templates t ON (t.facility_id, t.id) = (p.facility_id, p.template_id)
        JOIN authority_appointments a ON (a.facility_id, a.position_id) = (p.facility_id, p.id)
        WHERE (u.facility_id, u.id) = (facility, unit) AND u.is_active
          AND u.unit_type IN ('department', 'service') AND p.status = 'active'
          AND 'referral.manage' = ANY(t.permission_codes) AND a.status = 'active' AND a.user_id = receiver
          AND a.starts_at <= statement_timestamp()
          AND (a.ends_at IS NULL OR a.ends_at > statement_timestamp())
    )
$$;
