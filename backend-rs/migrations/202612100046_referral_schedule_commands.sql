CREATE TABLE referral_schedule_commands (
    facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
    request_key_hash bytea NOT NULL CHECK (octet_length(request_key_hash) = 32),
    patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
    referral_id uuid NOT NULL,
    actor_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    appointment_id uuid NOT NULL UNIQUE REFERENCES appointments(id) ON DELETE RESTRICT,
    payload_digest bytea NOT NULL CHECK (octet_length(payload_digest) = 32),
    recorded_at timestamptz NOT NULL,
    receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object' AND octet_length(receipt::text) <= 4096),
    PRIMARY KEY (facility_id, request_key_hash),
    FOREIGN KEY (facility_id, referral_id) REFERENCES referrals(facility_id, id) ON DELETE RESTRICT
);

CREATE FUNCTION referral_schedule_command_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'referral_schedule_command_immutable';
    END IF;
    IF NOT EXISTS (
        SELECT 1
        FROM referrals r
        JOIN appointments a ON a.id = r.scheduled_appointment_id
        JOIN patients p ON p.id = r.patient_id AND p.facility_id = r.facility_id
        JOIN users u ON u.id = NEW.actor_user_id AND u.facility_id = r.facility_id
        WHERE r.id = NEW.referral_id AND r.facility_id = NEW.facility_id
          AND r.patient_id = NEW.patient_id AND r.status = 'scheduled'
          AND r.scheduled_by_user_id = u.id AND r.scheduled_at = NEW.recorded_at
          AND a.id = NEW.appointment_id AND a.facility_id = r.facility_id
          AND a.patient_id = r.patient_id AND a.created_by_user_id = u.id
          AND NEW.receipt - ARRAY['client_request_id','patient_id','referral_id','recorded_by_user_id','input_digest','recorded_at','appointment','replayed'] = '{}'::jsonb
          AND jsonb_typeof(NEW.receipt -> 'appointment') = 'object'
          AND (NEW.receipt -> 'appointment') ?& ARRAY['id','clinic_id','session_id','service_id','practitioner_user_id','starts_at','ends_at','overbook_reason_present','manual_booking_reason_present']
          AND (NEW.receipt -> 'appointment') - ARRAY['id','clinic_id','session_id','service_id','practitioner_user_id','starts_at','ends_at','overbook_reason_present','manual_booking_reason_present'] = '{}'::jsonb
          AND NEW.receipt ->> 'patient_id' = p.id::text
          AND NEW.receipt ->> 'referral_id' = r.id::text
          AND NEW.receipt ->> 'recorded_by_user_id' = u.id::text
          AND sha256(uuid_send((NEW.receipt ->> 'client_request_id')::uuid)) = NEW.request_key_hash
          AND NEW.receipt ->> 'input_digest' = encode(NEW.payload_digest, 'hex')
          AND NEW.receipt ->> 'replayed' = 'false'
          AND (NEW.receipt ->> 'recorded_at')::timestamptz = NEW.recorded_at
          AND NEW.receipt -> 'appointment' ->> 'id' = a.id::text
          AND (NEW.receipt -> 'appointment' ->> 'starts_at')::timestamptz = a.starts_at
          AND (NEW.receipt -> 'appointment' ->> 'ends_at')::timestamptz = a.ends_at
          AND (NEW.receipt -> 'appointment' ->> 'clinic_id')::uuid IS NOT DISTINCT FROM a.clinic_id
          AND (NEW.receipt -> 'appointment' ->> 'session_id')::uuid IS NOT DISTINCT FROM a.clinic_session_id
          AND (NEW.receipt -> 'appointment' ->> 'service_id')::uuid IS NOT DISTINCT FROM a.appointment_type_id
          AND (NEW.receipt -> 'appointment' ->> 'practitioner_user_id')::uuid IS NOT DISTINCT FROM a.practitioner_user_id
          AND (NEW.receipt -> 'appointment' ->> 'overbook_reason_present')::boolean = (a.overbook_reason IS NOT NULL)
          AND (NEW.receipt -> 'appointment' ->> 'manual_booking_reason_present')::boolean = EXISTS (
              SELECT 1 FROM appointment_history h
              WHERE h.facility_id = r.facility_id AND h.appointment_id = a.id
                AND h.event_type = 'manual_booked' AND h.actor_user_id = u.id
          )
    ) THEN
        RAISE EXCEPTION 'referral_schedule_command_scope_invalid';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER referral_schedule_command_scope BEFORE INSERT ON referral_schedule_commands
    FOR EACH ROW EXECUTE FUNCTION referral_schedule_command_guard();
CREATE TRIGGER referral_schedule_command_immutable BEFORE UPDATE OR DELETE ON referral_schedule_commands
    FOR EACH ROW EXECUTE FUNCTION referral_schedule_command_guard();
