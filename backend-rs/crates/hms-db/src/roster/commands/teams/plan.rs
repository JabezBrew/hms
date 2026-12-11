use super::{valid_code, RosterError, Tx};
use chrono::{DateTime, Datelike, Days, FixedOffset, NaiveDate, NaiveTime, Utc};
use hms_domain::roster::{
    RosterLocalHours, RosterRotation, RosterTeamDraftMember, RosterTeamDraftSkip,
    RosterTeamDraftSlot, RosterTeamPlan, RosterTeamPreview, MAX_PUBLISH_ENTRIES,
    MAX_ROSTER_CSV_BYTES, MAX_TEAM_MEMBERS, MAX_WINDOW_DAYS,
};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

mod csv;

type SlotKey = (NaiveDate, Uuid);

struct Slot {
    team_id: Uuid,
    duty_id: Uuid,
    date: NaiveDate,
    hours: RosterLocalHours,
    line: Option<u16>,
}

pub async fn resolve(
    tx: &mut Tx<'_>,
    facility: Uuid,
    department: Uuid,
    plan: &RosterTeamPlan,
) -> anyhow::Result<RosterTeamPreview> {
    let (slots, skipped, offset) = match plan {
        RosterTeamPlan::Rotation {
            duty_type_id,
            from,
            through,
            utc_offset_minutes,
            hours,
            rotation,
        } => {
            let offset = offset(*utc_offset_minutes)?;
            if !valid_range(*from, *through) {
                return Err(RosterError::Invalid.into());
            }
            let duties = [*duty_type_id];
            let existing =
                existing(tx, facility, department, &duties, *from, *through, offset).await?;
            let (slots, skipped) = expand_rotation(
                tx,
                facility,
                department,
                *duty_type_id,
                *from,
                *through,
                *hours,
                rotation,
                &existing,
            )
            .await?;
            (slots, skipped, offset)
        }
        RosterTeamPlan::Csv {
            csv,
            utc_offset_minutes,
            duty_hours,
            skip_existing,
        } => {
            let offset = offset(*utc_offset_minutes)?;
            if csv.is_empty()
                || csv.len() > MAX_ROSTER_CSV_BYTES
                || duty_hours.len() > MAX_PUBLISH_ENTRIES
            {
                return Err(RosterError::Invalid.into());
            }
            let parsed = csv::parse(csv)?;
            let defaults: BTreeMap<_, _> = duty_hours
                .iter()
                .map(|d| (d.duty_type_id, d.hours))
                .collect();
            if defaults.len() != duty_hours.len() {
                return Err(RosterError::Invalid.into());
            }
            let team_codes: Vec<_> = parsed.iter().map(|row| row.team_code.as_str()).collect();
            let duty_codes: Vec<_> = parsed.iter().map(|row| row.duty_code.as_str()).collect();
            let team_ids: BTreeMap<String,Uuid>=sqlx::query_as::<_,(String,Uuid)>(
                "SELECT code,id FROM department_roster_teams WHERE facility_id=$1 AND department_id=$2 AND code=ANY($3)"
            ).bind(facility).bind(department).bind(team_codes).fetch_all(&mut **tx).await?.into_iter().collect();
            let duty_ids: BTreeMap<String,Uuid>=sqlx::query_as::<_,(String,Uuid)>(
                "SELECT code,id FROM department_roster_duty_types WHERE facility_id=$1 AND department_id=$2 AND code=ANY($3)"
            ).bind(facility).bind(department).bind(duty_codes).fetch_all(&mut **tx).await?.into_iter().collect();
            let mut seen = BTreeSet::new();
            let mut slots = Vec::with_capacity(parsed.len());
            for row in parsed {
                let team_id = *team_ids.get(&row.team_code).ok_or(RosterError::NotFound)?;
                let duty_id = *duty_ids.get(&row.duty_code).ok_or(RosterError::NotFound)?;
                let hours = row
                    .hours
                    .or_else(|| defaults.get(&duty_id).copied())
                    .ok_or(RosterError::Invalid)?;
                if !seen.insert((row.date, duty_id)) {
                    return Err(RosterError::Conflict.into());
                }
                slots.push(Slot {
                    team_id,
                    duty_id,
                    date: row.date,
                    hours,
                    line: Some(row.line),
                });
            }
            slots.sort_by_key(|slot| (slot.date, slot.duty_id));
            let from = slots.first().ok_or(RosterError::Invalid)?.date;
            let through = slots.last().ok_or(RosterError::Invalid)?.date;
            if !valid_range(from, through) {
                return Err(RosterError::Invalid.into());
            }
            let duties = duty_ids.into_values().collect::<Vec<_>>();
            let existing =
                existing(tx, facility, department, &duties, from, through, offset).await?;
            let mut kept = Vec::with_capacity(slots.len());
            let mut skipped = Vec::new();
            for slot in slots {
                if existing.contains(&(slot.date, slot.duty_id)) {
                    if !skip_existing {
                        return Err(RosterError::Conflict.into());
                    }
                    skipped.push(skip(slot.date, slot.duty_id, slot.line));
                } else {
                    kept.push(slot);
                }
            }
            (kept, skipped, offset)
        }
    };
    let slots = with_members(tx, facility, department, slots, offset).await?;
    Ok(RosterTeamPreview { slots, skipped })
}

fn skip(date: NaiveDate, duty: Uuid, line: Option<u16>) -> RosterTeamDraftSkip {
    RosterTeamDraftSkip {
        duty_type_id: duty,
        roster_date: date,
        line,
    }
}

fn offset(minutes: i16) -> anyhow::Result<FixedOffset> {
    if !(-840..=840).contains(&minutes) {
        return Err(RosterError::Invalid.into());
    }
    FixedOffset::east_opt(i32::from(minutes) * 60).ok_or_else(|| RosterError::Invalid.into())
}

fn valid_range(from: NaiveDate, through: NaiveDate) -> bool {
    (0..MAX_WINDOW_DAYS).contains(&(through - from).num_days())
}

fn window(
    date: NaiveDate,
    hours: RosterLocalHours,
    offset: FixedOffset,
) -> anyhow::Result<(DateTime<Utc>, DateTime<Utc>)> {
    if (hours.ends_local == hours.starts_local) != hours.is_24_hour {
        return Err(RosterError::Invalid.into());
    }
    let end_day = if hours.ends_local <= hours.starts_local {
        date.succ_opt().ok_or(RosterError::Invalid)?
    } else {
        date
    };
    let at = |d: NaiveDate, h: NaiveTime| {
        d.and_time(h)
            .and_local_timezone(offset)
            .single()
            .map(|instant| instant.with_timezone(&Utc))
            .ok_or(RosterError::Invalid)
    };
    let start = at(date, hours.starts_local)?;
    let end = at(end_day, hours.ends_local)?;
    if start.timestamp_subsec_nanos() % 1000 != 0 || end.timestamp_subsec_nanos() % 1000 != 0 {
        return Err(RosterError::Invalid.into());
    }
    Ok((start, end))
}

async fn existing(
    tx: &mut Tx<'_>,
    facility: Uuid,
    department: Uuid,
    duties: &[Uuid],
    from: NaiveDate,
    through: NaiveDate,
    offset: FixedOffset,
) -> anyhow::Result<BTreeSet<SlotKey>> {
    let until = through.succ_opt().ok_or(RosterError::Invalid)?;
    let hours = NaiveTime::MIN;
    let first = from
        .and_time(hours)
        .and_local_timezone(offset)
        .single()
        .ok_or(RosterError::Invalid)?
        .with_timezone(&Utc);
    let last = until
        .and_time(hours)
        .and_local_timezone(offset)
        .single()
        .ok_or(RosterError::Invalid)?
        .with_timezone(&Utc);
    let rows=sqlx::query_as(
        "SELECT roster_date,duty_type_id FROM department_roster_team_shift_claims
         WHERE facility_id=$1 AND department_id=$2 AND duty_type_id=ANY($3) AND roster_date BETWEEN $4 AND $5
         UNION
         SELECT ((starts_at AT TIME ZONE 'UTC') + make_interval(mins=>$8))::date,duty_type_id
         FROM department_roster_entries WHERE facility_id=$1 AND department_id=$2
           AND duty_type_id=ANY($3) AND team_shift_id IS NULL AND starts_at>=$6 AND starts_at<$7"
    ).bind(facility).bind(department).bind(duties).bind(from).bind(through).bind(first).bind(last)
        .bind(offset.local_minus_utc()/60).fetch_all(&mut **tx).await?;
    Ok(rows.into_iter().collect())
}

#[allow(clippy::too_many_arguments)]
async fn expand_rotation(
    tx: &mut Tx<'_>,
    facility: Uuid,
    department: Uuid,
    duty: Uuid,
    from: NaiveDate,
    through: NaiveDate,
    hours: RosterLocalHours,
    rotation: &RosterRotation,
    existing: &BTreeSet<SlotKey>,
) -> anyhow::Result<(Vec<Slot>, Vec<RosterTeamDraftSkip>)> {
    let duty_exists=sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT 1 FROM department_roster_duty_types WHERE facility_id=$1 AND department_id=$2 AND id=$3)")
        .bind(facility).bind(department).bind(duty).fetch_one(&mut **tx).await?;
    if !duty_exists {
        return Err(RosterError::NotFound.into());
    }
    let ids: BTreeSet<_> = match rotation {
        RosterRotation::Sequential { team_ids, weekdays } => {
            let unique: BTreeSet<_> = team_ids.iter().copied().collect();
            let unique_days: BTreeSet<_> = weekdays.iter().copied().collect();
            if unique.is_empty()
                || unique.len() != team_ids.len()
                || unique.len() > MAX_PUBLISH_ENTRIES
                || unique_days.len() != weekdays.len()
                || unique_days.iter().any(|day| *day > 6)
            {
                return Err(RosterError::Invalid.into());
            }
            unique
        }
        RosterRotation::FixedWeekly { assignments } => {
            let days: BTreeSet<_> = assignments.iter().map(|rule| rule.weekday).collect();
            if days.is_empty() || days.len() != assignments.len() || days.iter().any(|day| *day > 6)
            {
                return Err(RosterError::Invalid.into());
            }
            assignments.iter().map(|rule| rule.team_id).collect()
        }
    };
    let retained=sqlx::query_scalar::<_,i64>("SELECT count(*) FROM department_roster_teams WHERE facility_id=$1 AND department_id=$2 AND id=ANY($3)")
        .bind(facility).bind(department).bind(ids.iter().copied().collect::<Vec<_>>()).fetch_one(&mut **tx).await?;
    if retained != ids.len() as i64 {
        return Err(RosterError::NotFound.into());
    }
    let prior = sqlx::query_scalar::<_, Uuid>(
        "SELECT COALESCE(changed.replacement_team_id,t.team_id)
        FROM department_roster_team_shift_claims c
        JOIN department_roster_team_shifts t ON t.id=c.team_shift_id
           AND (t.facility_id,t.department_id)=(c.facility_id,c.department_id)
        LEFT JOIN LATERAL (
            SELECT a.replacement_team_id FROM department_roster_team_amendments a
            WHERE (a.facility_id,a.department_id,a.team_shift_id)=(t.facility_id,t.department_id,t.id)
            ORDER BY a.revision DESC LIMIT 1
        ) changed ON TRUE
        WHERE c.facility_id=$1 AND c.department_id=$2 AND c.duty_type_id=$3 AND c.roster_date<$4
        ORDER BY c.roster_date DESC LIMIT 1",
    )
    .bind(facility)
    .bind(department)
    .bind(duty)
    .bind(from)
    .fetch_optional(&mut **tx)
    .await?;
    let mut position = match rotation {
        RosterRotation::Sequential { team_ids, .. } => prior
            .and_then(|last| team_ids.iter().position(|team| *team == last))
            .map_or(0, |n| n + 1),
        RosterRotation::FixedWeekly { .. } => 0,
    };
    let mut slots = Vec::new();
    let mut skipped = Vec::new();
    let len = (through - from).num_days() as u64;
    for distance in 0..=len {
        let date = from
            .checked_add_days(Days::new(distance))
            .ok_or(RosterError::Invalid)?;
        let weekday = date.weekday().num_days_from_monday() as u8;
        let candidate = match rotation {
            RosterRotation::Sequential { team_ids, weekdays }
                if weekdays.is_empty() || weekdays.contains(&weekday) =>
            {
                Some(team_ids[position % team_ids.len()])
            }
            RosterRotation::Sequential { .. } => None,
            RosterRotation::FixedWeekly { assignments } => assignments
                .iter()
                .find(|rule| rule.weekday == weekday)
                .map(|rule| rule.team_id),
        };
        let Some(team_id) = candidate else { continue };
        if existing.contains(&(date, duty)) {
            skipped.push(skip(date, duty, None));
        } else {
            slots.push(Slot {
                team_id,
                duty_id: duty,
                date,
                hours,
                line: None,
            });
            position += 1;
        }
    }
    Ok((slots, skipped))
}

#[derive(sqlx::FromRow)]
struct ResolvedMember {
    ordinal: i64,
    duty_name: String,
    team_name: String,
    membership_id: Uuid,
    practitioner_id: Uuid,
    display_name: String,
}

async fn with_members(
    tx: &mut Tx<'_>,
    facility: Uuid,
    department: Uuid,
    slots: Vec<Slot>,
    offset: FixedOffset,
) -> anyhow::Result<Vec<RosterTeamDraftSlot>> {
    if slots.is_empty() {
        return Ok(Vec::new());
    }
    let team_ids = slots.iter().map(|slot| slot.team_id).collect::<Vec<_>>();
    let duty_ids = slots.iter().map(|slot| slot.duty_id).collect::<Vec<_>>();
    let dates = slots.iter().map(|slot| slot.date).collect::<Vec<_>>();
    let mut rows=sqlx::query_as::<_,ResolvedMember>(
        "SELECT plan.ordinal,d.name AS duty_name,t.name AS team_name,
                  resolved.membership_id,resolved.practitioner_id,resolved.display_name
           FROM unnest($3::uuid[],$4::uuid[],$5::date[]) WITH ORDINALITY AS plan(team_id,duty_id,roster_date,ordinal)
           JOIN department_roster_teams t ON t.facility_id=$1 AND t.department_id=$2 AND t.id=plan.team_id
           JOIN department_roster_duty_types d ON d.facility_id=$1 AND d.department_id=$2 AND d.id=plan.duty_id
           CROSS JOIN LATERAL (
               SELECT m.id AS membership_id,m.practitioner_id,u.display_name
                 FROM department_roster_memberships m
                 JOIN practitioner_profiles p ON (p.facility_id,p.id)=(m.facility_id,m.practitioner_id)
                 JOIN staff_profiles s ON (s.facility_id,s.id)=(p.facility_id,p.staff_id)
                 JOIN users u ON (u.facility_id,u.id)=(s.facility_id,s.user_id) AND u.is_active
                WHERE m.facility_id=$1 AND m.department_id=$2 AND m.team_id=plan.team_id
                  AND m.effective_from<=plan.roster_date
                  AND (m.effective_through IS NULL OR m.effective_through>=plan.roster_date)
                ORDER BY m.practitioner_id,m.id LIMIT $6
           ) resolved ORDER BY plan.ordinal,resolved.practitioner_id,resolved.membership_id LIMIT $7"
    ).bind(facility).bind(department).bind(team_ids).bind(duty_ids).bind(dates).bind(MAX_TEAM_MEMBERS+1)
        .bind(MAX_PUBLISH_ENTRIES as i64+1).fetch_all(&mut **tx).await?.into_iter().peekable();
    if rows.len() > MAX_PUBLISH_ENTRIES {
        return Err(RosterError::Invalid.into());
    }
    let mut out = Vec::with_capacity(slots.len());
    for (index, slot) in slots.into_iter().enumerate() {
        let (starts_at, ends_at) = window(slot.date, slot.hours, offset)?;
        let ordinal = index as i64 + 1;
        let first = rows
            .peek()
            .filter(|row| row.ordinal == ordinal)
            .ok_or(RosterError::NotFound)?;
        let mut listed = RosterTeamDraftSlot {
            team_id: slot.team_id,
            team_name: first.team_name.clone(),
            duty_type_id: slot.duty_id,
            duty_type_name: first.duty_name.clone(),
            roster_date: slot.date,
            starts_at,
            ends_at,
            members: Vec::new(),
        };
        while rows.peek().is_some_and(|row| row.ordinal == ordinal) {
            let row = rows.next().ok_or(RosterError::Conflict)?;
            listed.members.push(RosterTeamDraftMember {
                membership_id: row.membership_id,
                practitioner_id: row.practitioner_id,
                practitioner_name: row.display_name,
            });
        }
        if listed.members.len() > MAX_TEAM_MEMBERS as usize {
            return Err(RosterError::Invalid.into());
        }
        out.push(listed);
    }
    if rows.next().is_some() {
        return Err(RosterError::Conflict.into());
    }
    Ok(out)
}
