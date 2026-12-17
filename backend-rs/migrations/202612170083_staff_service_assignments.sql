-- Legacy grants retain their exact meaning. Service and visibility rights
-- belong to the new grant itself and never become independent direct rights.
ALTER TABLE public.permission_assignments
    ADD COLUMN service_features text[] NOT NULL DEFAULT '{}'::text[],
    ADD COLUMN patient_visibility text,
    ADD CONSTRAINT permission_assignment_service_scope CHECK (
        (service_features = '{}'::text[] AND patient_visibility IS NULL)
        OR (
            scope_type = 'facility' AND scope_id IS NULL
            AND granted_by_user_id <> grantee_user_id
            AND CASE permission_code
                WHEN 'patient.demographics.view' THEN service_features = ARRAY['patients']
                WHEN 'patient.create' THEN service_features = ARRAY['patients']
                WHEN 'patient.update' THEN service_features = ARRAY['patients']
                WHEN 'appointment.view' THEN service_features = ARRAY['appointments']
                WHEN 'appointment.manage' THEN service_features = ARRAY['appointments']
                WHEN 'encounter.view' THEN service_features = ARRAY['encounters']
                WHEN 'encounter.manage' THEN service_features = ARRAY['encounters']
                WHEN 'clinical_documentation.view' THEN service_features = ARRAY['encounters']
                WHEN 'clinical_documentation.manage' THEN service_features = ARRAY['encounters']
                WHEN 'ward.view' THEN service_features = ARRAY['wards']
                WHEN 'ward.manage_beds' THEN service_features = ARRAY['wards']
                WHEN 'admission.manage' THEN service_features = ARRAY['admissions']
                WHEN 'nursing.task.manage' THEN service_features IN (
                    ARRAY['nursing'], ARRAY['emergency'], ARRAY['emergency','nursing'])
                WHEN 'referral.manage' THEN service_features = ARRAY['referrals']
                ELSE false
            END
            AND (
                patient_visibility IS NULL OR
                (permission_code = 'patient.demographics.view' AND patient_visibility = 'demographics') OR
                (permission_code = 'clinical_documentation.view'
                 AND patient_visibility IN ('clinical_summary', 'full_clinical'))
            )
        )
    );

-- A single authority window drives the HTTP context and transaction proofs.
-- Scope and staff eligibility are checked again on reads. The existing active
-- grant index bounds the lookup by grantee and facility.
CREATE VIEW public.active_staff_service_assignments AS
SELECT a.grantee_user_id AS user_id, a.service_features, a.patient_visibility
FROM public.permission_assignments a
JOIN public.users u ON u.id = a.grantee_user_id AND u.facility_id = a.facility_id
JOIN public.staff_profiles s ON s.user_id = u.id AND s.facility_id = u.facility_id
WHERE a.scope_type = 'facility' AND a.scope_id IS NULL AND u.is_active
  AND a.status = 'active' AND a.revoked_at IS NULL
  AND a.starts_at <= statement_timestamp()
  AND (a.ends_at IS NULL OR a.ends_at > statement_timestamp())
  AND cardinality(a.service_features) > 0
  AND (a.service_features <@ ARRAY['patients','appointments'] OR EXISTS (
      SELECT 1 FROM public.practitioner_profiles p
      WHERE p.staff_id = s.id AND p.facility_id = s.facility_id
  ));

-- UNION keeps independently provisioned rights when a grant is removed and
-- avoids duplicate rows in clinical proofs that require an exact feature set.
CREATE VIEW public.effective_user_features AS
SELECT user_id, feature_key FROM public.user_features
UNION
SELECT a.user_id, f.feature_key FROM public.active_staff_service_assignments a
CROSS JOIN LATERAL unnest(a.service_features) AS f(feature_key);

CREATE VIEW public.effective_user_patient_visibility AS
SELECT user_id, visibility FROM public.user_patient_visibility
UNION
SELECT user_id, patient_visibility FROM public.active_staff_service_assignments
WHERE patient_visibility IS NOT NULL;
