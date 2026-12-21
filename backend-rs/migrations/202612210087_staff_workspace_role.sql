-- Presentation only. Authorization continues to use the current effective grants.
ALTER TABLE public.staff_profiles
    ADD COLUMN workspace_role text,
    ADD CONSTRAINT staff_profiles_workspace_role_check CHECK (
        workspace_role IN ('doctor', 'nurse', 'receptionist', 'lab_technician',
                           'pharmacist', 'store_keeper', 'billing', 'admin')
    );

-- Resolve existing clinical profiles once, using only exact, known job titles.
-- A future title change must never silently override a deliberate selection.
WITH titles AS (
    SELECT s.id, CASE
        WHEN lower(btrim(s.position)) IN (
            'nurse', 'registered nurse', 'staff nurse', 'ward nurse', 'emergency nurse',
            'head nurse', 'nurse practitioner', 'midwife'
        ) THEN 'nurse'
        WHEN lower(btrim(s.position)) IN (
            'doctor', 'physician', 'medical officer', 'consultant physician',
            'consultant cardiologist', 'consultant surgeon', 'consultant ob/gyn',
            'consultant paediatrician', 'emergency physician'
        ) THEN 'doctor'
    END AS role
    FROM public.staff_profiles s
    JOIN public.practitioner_profiles p ON p.staff_id = s.id AND p.facility_id = s.facility_id
)
UPDATE public.staff_profiles s SET workspace_role = titles.role
FROM titles WHERE s.id = titles.id AND titles.role IS NOT NULL;
