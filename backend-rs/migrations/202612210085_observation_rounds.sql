-- A historical measurement has no reliable round provenance. Set the default
-- only after adding the column so existing rows keep their unknown identity.
ALTER TABLE chart_entries ADD COLUMN observation_round_id uuid;
ALTER TABLE chart_entries ALTER COLUMN observation_round_id SET DEFAULT gen_random_uuid();

-- A repeat measurement of the same kind belongs in a new round.
CREATE UNIQUE INDEX chart_entries_round_type_unique
    ON chart_entries (observation_round_id, entry_type)
    WHERE observation_round_id IS NOT NULL;
