-- Until this release triage used the nursing flag. Encounters was a separate
-- check for consultation and handoff and must remain an independent choice.
INSERT INTO deployment_profile_features (profile_code, feature_key, enabled)
SELECT code, 'emergency', code IN ('hospital', 'district_hospital', 'regional_hospital',
                                   'teaching_hospital', 'hospital_network')
FROM deployment_profiles
ON CONFLICT DO NOTHING;

WITH old_services AS (
    SELECT f.id, defaults.enabled AS profile_default,
           COALESCE(nursing.enabled, nursing_default.enabled, defaults.enabled) AS emergency
    FROM facilities f
    JOIN deployment_profile_features defaults
      ON defaults.profile_code = f.deployment_profile AND defaults.feature_key = 'emergency'
    LEFT JOIN facility_feature_entitlements nursing
      ON nursing.facility_id = f.id AND nursing.feature_key = 'nursing'
    LEFT JOIN deployment_profile_features nursing_default
      ON nursing_default.profile_code = f.deployment_profile AND nursing_default.feature_key = 'nursing'
)
INSERT INTO facility_feature_entitlements (facility_id, feature_key, enabled)
SELECT id, 'emergency', emergency FROM old_services WHERE emergency <> profile_default
ON CONFLICT DO NOTHING;

-- Carry forward existing access once. Later changes to nursing do not change
-- emergency grants, and turning on emergency later grants nobody a new role.
INSERT INTO user_features (user_id, feature_key)
SELECT u.id, 'emergency'
FROM users u
JOIN user_features n ON n.user_id = u.id AND n.feature_key = 'nursing'
JOIN facilities f ON f.id = u.facility_id
JOIN deployment_profile_features d ON d.profile_code = f.deployment_profile AND d.feature_key = 'emergency'
LEFT JOIN facility_feature_entitlements e ON e.facility_id = f.id AND e.feature_key = 'emergency'
WHERE COALESCE(e.enabled, d.enabled)
ON CONFLICT DO NOTHING;

-- Every writer that can create or reopen outstanding work participates,
-- including delayed workers and transactions authorized before deactivation.
-- The facility row is the same serialization point used by privileged service
-- changes. Concurrent writers share the lock. The policy read MUST be a
-- separate statement after the lock, so READ COMMITTED sees a completed
-- shutdown even if the INSERT itself started before it. A policy change also
-- versions the locked row, forcing stale stronger snapshots to serialize.
CREATE FUNCTION public.hms_require_service_v1() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
    profile text;
    required_services text[];
    expected_retry public.inventory_standing_order_templates%ROWTYPE;
BEGIN
    CASE TG_TABLE_NAME
        WHEN 'triage_queue' THEN
            required_services := ARRAY['emergency'];
        WHEN 'encounters' THEN
            CASE NEW.encounter_type
                WHEN 'emergency', 'triage' THEN required_services := ARRAY['emergency'];
                WHEN 'inpatient' THEN required_services := ARRAY['admissions','wards','nursing'];
                ELSE RETURN NULL;
            END CASE;
        WHEN 'admission_cases', 'discharge_cases', 'nursing_tasks', 'nursing_alerts',
             'medication_administrations', 'handoffs' THEN
            required_services := ARRAY['admissions','wards','nursing'];
        WHEN 'ward_stock_requests' THEN
            required_services := ARRAY['admissions','wards','nursing','inventory'];
        WHEN 'pharmacy_fulfillments' THEN
            required_services := ARRAY['admissions','wards','nursing','pharmacy','inventory'];
        WHEN 'prescriptions' THEN
            -- An external prescription remains clinical documentation.
            IF NEW.inventory_item_id IS NULL THEN RETURN NULL; END IF;
            required_services := ARRAY['pharmacy','inventory'];
        WHEN 'controlled_substance_discrepancies' THEN
            -- Inventory staff can still report discrepancies when the
            -- facility does not run a dispensing service.
            required_services := ARRAY['inventory'];
        WHEN 'lab_orders' THEN
            required_services := ARRAY['laboratory'];
        WHEN 'invoices' THEN
            required_services := ARRAY['billing'];
            -- An approved discharge exception can outlive the ward. Billing
            -- can still collect the balance. New inpatient charges need both.
            IF NEW.admission_case_id IS NOT NULL AND (
                TG_OP = 'INSERT' OR NEW.admission_case_id IS DISTINCT FROM OLD.admission_case_id
                OR NEW.gross_amount_minor > OLD.gross_amount_minor
                OR NEW.paid_amount_minor < OLD.paid_amount_minor
                OR (OLD.status = 'void' AND NEW.status <> 'void')
            ) THEN
                required_services := ARRAY['billing','admissions'];
            END IF;
        WHEN 'cash_sessions', 'psp_payment_intents' THEN
            required_services := ARRAY['billing'];
        WHEN 'nhis_claims', 'nhis_batches' THEN
            required_services := ARRAY['billing','nhis'];
        WHEN 'inventory_standing_order_templates' THEN
            -- A due scan only sets a one-hour cooldown. The worker checks
            -- inventory separately before generating any requisition.
            IF TG_OP = 'UPDATE' AND OLD.status = 'active'
               AND OLD.next_run_on::timestamp AT TIME ZONE 'UTC' <= now()
               AND (OLD.automatic_retry_at IS NULL OR OLD.automatic_retry_at <= now()) THEN
                expected_retry := OLD;
                expected_retry.automatic_retry_at := now() + interval '1 hour';
                IF NEW IS NOT DISTINCT FROM expected_retry THEN RETURN NULL; END IF;
            END IF;
            required_services := ARRAY['inventory'];
        WHEN 'stock_batches', 'stock_transfers', 'stock_requisitions',
             'purchase_orders', 'goods_received_notes', 'stock_check_queue',
             'inventory_standing_orders' THEN
            required_services := ARRAY['inventory'];
        WHEN 'department_roster_entries', 'department_roster_team_shifts' THEN
            required_services := ARRAY['department_rosters'];
        WHEN 'referrals', 'clinic_waitlist_entries' THEN
            required_services := ARRAY['referrals'];
    END CASE;

    SELECT deployment_profile INTO profile FROM public.facilities
    WHERE id = NEW.facility_id AND is_active FOR SHARE;

    IF profile IS NULL OR EXISTS (
        SELECT FROM unnest(required_services) AS service(key)
        LEFT JOIN public.facility_feature_entitlements AS override
          ON (override.facility_id, override.feature_key) = (NEW.facility_id, service.key)
        LEFT JOIN public.deployment_profile_features AS defaults
          ON (defaults.profile_code, defaults.feature_key) = (profile, service.key)
        WHERE COALESCE(override.enabled, defaults.enabled) IS DISTINCT FROM true
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'hms_service_unavailable',
            MESSAGE = 'The facility service is unavailable.';
    END IF;
    RETURN NULL;
END;
$$;

-- AFTER runs on the final row, and skips ON CONFLICT DO NOTHING replays.
-- Throwing here rolls back the entire command, including any other work,
-- authorization receipts and realtime notifications in the transaction.
DO $migration$
DECLARE
    source_name text;
BEGIN
    FOREACH source_name IN ARRAY ARRAY[
        'triage_queue', 'encounters', 'admission_cases', 'discharge_cases',
        'nursing_tasks', 'nursing_alerts', 'medication_administrations',
        'handoffs', 'ward_stock_requests', 'pharmacy_fulfillments', 'prescriptions',
        'controlled_substance_discrepancies', 'lab_orders', 'invoices', 'cash_sessions',
        'psp_payment_intents', 'nhis_claims', 'nhis_batches', 'stock_batches',
        'stock_transfers', 'stock_requisitions', 'purchase_orders', 'goods_received_notes',
        'stock_check_queue', 'inventory_standing_orders', 'inventory_standing_order_templates',
        'department_roster_entries', 'department_roster_team_shifts', 'referrals',
        'clinic_waitlist_entries'
    ] LOOP
        EXECUTE format(
            'CREATE TRIGGER hms_require_service_v1 AFTER INSERT OR UPDATE ON public.%I
             FOR EACH ROW EXECUTE FUNCTION public.hms_require_service_v1()', source_name
        );
    END LOOP;
END;
$migration$;
