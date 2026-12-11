use anyhow::Context;
use sqlx::{Postgres, Transaction};

const MIGRATION: &str =
    include_str!("../../../../migrations/202612100076_referral_destinations.sql");

pub(super) async fn layout(tx: &mut Transaction<'_, Postgres>) -> anyhow::Result<(bool, bool)> {
    let body = MIGRATION
        .split("$$")
        .nth(1)
        .context("Missing referral recipient function")?;
    Ok(sqlx::query_as(r#"
        WITH columns AS (
            SELECT attname FROM pg_attribute WHERE attrelid = to_regclass('public.referrals')
                AND attname IN ('destination_user_id', 'destination_unit_id') AND NOT attisdropped
        ), configured AS (
            SELECT to_regprocedure('public.referral_destination_reviewer(uuid,uuid,uuid,uuid)') AS fn,
                   to_regclass('public.referrals_recipient_user_idx') AS named,
                   to_regclass('public.referrals_recipient_unit_idx') AS unit,
                   to_regclass('public.referrals_sender_idx') AS sender,
                   to_regclass('public.organization_units_facility_referral_destination_idx') AS unit_key
        )
        SELECT EXISTS (SELECT 1 FROM columns) OR num_nonnulls(fn, named, unit, sender, unit_key) > 0,
            (SELECT count(*) FROM pg_attribute WHERE attrelid = to_regclass('public.referrals')
                AND attname IN ('destination_user_id', 'destination_unit_id') AND NOT attisdropped
                AND atttypid = 'uuid'::regtype AND NOT attnotnull AND NOT atthasdef) = 2
            AND (SELECT count(*) FROM pg_constraint WHERE conrelid = to_regclass('public.referrals') AND convalidated
                AND ((conname = 'referral_exact_destination' AND pg_get_constraintdef(oid) =
                       'CHECK ((num_nonnulls(destination_user_id, destination_unit_id) <= 1))')
                  OR (conname = 'referral_destination_user_facility_fk' AND contype = 'f'
                       AND confrelid = to_regclass('public.users') AND pg_get_constraintdef(oid) LIKE
                       'FOREIGN KEY (facility_id, destination_user_id) REFERENCES %users(facility_id, id) ON DELETE RESTRICT')
                  OR (conname = 'referral_destination_unit_facility_fk' AND contype = 'f'
                       AND confrelid = to_regclass('public.organization_units') AND pg_get_constraintdef(oid) LIKE
                       'FOREIGN KEY (facility_id, destination_unit_id) REFERENCES %organization_units(facility_id, id) ON DELETE RESTRICT'))) = 3
            AND EXISTS (SELECT 1 FROM pg_proc WHERE oid = fn AND prosrc = $1 AND provolatile = 's' AND NOT prosecdef AND prorettype = 'boolean'::regtype)
            AND (SELECT count(*) FROM pg_index WHERE indexrelid IN (named, unit, sender, unit_key) AND indisvalid AND indisready) = 4
        FROM configured
    "#).bind(body).fetch_one(&mut **tx).await?)
}
