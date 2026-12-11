-- An older exception has no verifiable invoice snapshot. Leave its reason and
-- audit history intact and return outstanding balances for a fresh review.
ALTER TABLE discharge_blocker_overrides ADD COLUMN billing_revision text;
