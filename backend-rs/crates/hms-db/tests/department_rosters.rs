use chrono::{Duration, TimeZone, Utc};
use hms_db::auth::{
    assurance::BusinessFactorActor, insert_refresh_session, NewRefreshSession, WebAuthnActor,
};
use hms_db::roster::{self, RosterError};
use hms_db::test_support::TestDb;
use hms_domain::deployment::DeploymentProfile;
use hms_domain::roster::{
    CreateRosterDutyType, PublishRoster, RosterCommandResult, RosterDutyCategory, RosterEntry,
    RosterEntryVersion, RosterStatus, SaveRosterEntry,
};
use uuid::Uuid;

async fn actor(db: &TestDb) -> anyhow::Result<BusinessFactorActor> {
    let session_id = Uuid::new_v4();
    let user_id = db.owner_user_id();
    let (session_version, permission_version) =
        sqlx::query_as("SELECT session_version,permission_version FROM users WHERE id=$1")
            .bind(user_id)
            .fetch_one(db.pool())
            .await?;
    let now = Utc::now();
    let until = now + Duration::minutes(10);
    insert_refresh_session(
        db.pool(),
        &NewRefreshSession {
            token_hash: Uuid::new_v4().to_string(),
            session_id,
            session_family_id: session_id,
            rotated_from_session_id: None,
            user_id,
            facility_id: db.facility_id(),
            session_version,
            permission_version_at_issue: permission_version,
            csrf_token_hash: "synthetic-roster-repository-csrf".into(),
            expires_at: until,
            session_started_at: now,
            idle_expires_at: until,
            absolute_expires_at: until,
            device_label: None,
        },
    )
    .await?;
    Ok(BusinessFactorActor {
        identity: WebAuthnActor {
            facility_id: db.facility_id(),
            user_id,
            session_id,
            session_version,
            permission_version,
            active_profile: DeploymentProfile::Hospital,
            valid_until: until,
            request_id: "synthetic-roster-repository".into(),
        },
        resolved_network_policy_version: hms_db::network::get_policy(db.pool(), db.facility_id())
            .await?
            .version,
    })
}

async fn department(db: &TestDb, code: &str) -> anyhow::Result<Uuid> {
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO organization_units(id,facility_id,code,name,unit_type) VALUES ($1,$2,$3,$3,'department')")
        .bind(id)
        .bind(db.facility_id())
        .bind(code)
        .execute(db.pool())
        .await?;
    Ok(id)
}

async fn practitioner(db: &TestDb, facility: Uuid) -> anyhow::Result<Uuid> {
    let user = Uuid::new_v4();
    let staff = Uuid::new_v4();
    let practitioner = Uuid::new_v4();
    sqlx::query("INSERT INTO users(id,facility_id,email,display_name,password_hash) SELECT $1,$2,$3,'Synthetic roster practitioner',password_hash FROM users WHERE id=$4")
        .bind(user)
        .bind(facility)
        .bind(format!("roster-{user}@hms.local"))
        .bind(db.owner_user_id())
        .execute(db.pool())
        .await?;
    sqlx::query("INSERT INTO staff_profiles(id,facility_id,user_id,employee_id,department,position,hire_date) VALUES ($1,$2,$3,$4,'Synthetic roster','Synthetic practitioner',CURRENT_DATE)")
        .bind(staff)
        .bind(facility)
        .bind(user)
        .bind(format!("SYN-ROSTER-{user}"))
        .execute(db.pool())
        .await?;
    sqlx::query("INSERT INTO practitioner_profiles(id,facility_id,staff_id,license_number,specialization,qualification) VALUES ($1,$2,$3,$4,'Synthetic','Synthetic')")
        .bind(practitioner)
        .bind(facility)
        .bind(staff)
        .bind(format!("SYN-ROSTER-{practitioner}"))
        .execute(db.pool())
        .await?;
    Ok(practitioner)
}

async fn duty_type(db: &TestDb, actor: &BusinessFactorActor, unit: Uuid) -> anyhow::Result<Uuid> {
    let receipt = roster::create_duty_type(
        db.pool(),
        actor.clone(),
        unit,
        CreateRosterDutyType {
            client_request_id: Uuid::new_v4(),
            code: "SYN_DUTY".into(),
            name: "Synthetic duty".into(),
            category: RosterDutyCategory::OnCall,
        },
    )
    .await?;
    let RosterCommandResult::CreateDutyType { duty_type } = receipt.result else {
        anyhow::bail!("duty creation must return a duty type");
    };
    Ok(duty_type.id)
}

async fn create_shift(
    db: &TestDb,
    actor: &BusinessFactorActor,
    unit: Uuid,
    duty: Uuid,
    practitioner: Uuid,
    start_offset: i64,
) -> anyhow::Result<RosterEntry> {
    let base = Utc.with_ymd_and_hms(2030, 5, 1, 22, 0, 0).single().unwrap();
    let starts_at = base + Duration::hours(start_offset);
    let receipt = roster::create_entry(
        db.pool(),
        actor.clone(),
        unit,
        SaveRosterEntry {
            client_request_id: Uuid::new_v4(),
            duty_type_id: duty,
            practitioner_id: practitioner,
            starts_at,
            ends_at: starts_at + Duration::hours(8),
        },
    )
    .await?;
    let RosterCommandResult::CreateEntry { entry } = receipt.result else {
        anyhow::bail!("shift creation must retain a draft entry");
    };
    Ok(entry)
}

fn review(entry: &RosterEntry) -> PublishRoster {
    PublishRoster {
        client_request_id: Uuid::new_v4(),
        entries: vec![RosterEntryVersion {
            id: entry.id,
            version: entry.version,
        }],
    }
}

#[tokio::test]
async fn overlapping_cross_department_publications_leave_only_one_original_command(
) -> anyhow::Result<()> {
    let db = TestDb::hospital().await?;
    let actor = actor(&db).await?;
    let first = department(&db, "ROSTER_FIRST").await?;
    let second = department(&db, "ROSTER_SECOND").await?;
    let duty_a = duty_type(&db, &actor, first).await?;
    let duty_b = duty_type(&db, &actor, second).await?;
    let clinician = practitioner(&db, db.facility_id()).await?;
    let draft_a = create_shift(&db, &actor, first, duty_a, clinician, 0).await?;
    let draft_b = create_shift(&db, &actor, second, duty_b, clinician, 2).await?;
    let review_a = review(&draft_a);
    let review_b = review(&draft_b);
    let (published_a, published_b) = tokio::join!(
        roster::publish(db.pool(), actor.clone(), first, review_a.clone()),
        roster::publish(db.pool(), actor.clone(), second, review_b.clone()),
    );
    let (saved, winning_department, losing_department, losing_command, winner_end) =
        match (published_a, published_b) {
            (Ok(saved), Err(_)) => (saved, first, second, review_b, draft_a.ends_at),
            (Err(_), Ok(saved)) => (saved, second, first, review_a, draft_b.ends_at),
            _ => anyhow::bail!("exactly one overlapping publication must commit"),
        };
    let rejected = roster::publish(
        db.pool(),
        actor.clone(),
        losing_department,
        losing_command.clone(),
    )
    .await
    .unwrap_err();
    assert_eq!(
        rejected.downcast_ref::<RosterError>(),
        Some(&RosterError::Overlap)
    );
    let absent = roster::receipt(
        db.pool(),
        actor.clone(),
        losing_department,
        losing_command.client_request_id,
    )
    .await
    .unwrap_err();
    assert_eq!(
        absent.downcast_ref::<RosterError>(),
        Some(&RosterError::NotFound)
    );
    let retained = roster::receipt(
        db.pool(),
        actor.clone(),
        winning_department,
        saved.client_request_id,
    )
    .await?;
    assert_eq!(
        serde_json::to_value(&retained)?,
        serde_json::to_value(&saved)?
    );
    let changed = sqlx::query("UPDATE department_roster_commands SET receipt='{}'::jsonb WHERE facility_id=$1 AND client_request_id=$2")
        .bind(db.facility_id()).bind(saved.client_request_id).execute(db.pool()).await.unwrap_err();
    assert_eq!(
        changed
            .as_database_error()
            .and_then(|e| e.code())
            .as_deref(),
        Some("23514")
    );

    let duty = if losing_department == first {
        duty_a
    } else {
        duty_b
    };
    let offset = if winning_department == first { 8 } else { 10 };
    let adjacent = create_shift(&db, &actor, losing_department, duty, clinician, offset).await?;
    assert_eq!(adjacent.starts_at, winner_end);
    roster::publish(
        db.pool(),
        actor.clone(),
        losing_department,
        review(&adjacent),
    )
    .await?;
    assert!(roster::on_duty(
        db.pool(),
        actor.identity.clone(),
        winning_department,
        Some(winner_end),
        None,
        2
    )
    .await?
    .is_empty());
    let current = roster::on_duty(
        db.pool(),
        actor.identity,
        losing_department,
        Some(winner_end),
        None,
        2,
    )
    .await?;
    assert_eq!(current.len(), 1);
    assert_eq!(current[0].id, adjacent.id);
    assert_eq!(current[0].status, RosterStatus::Published);
    Ok(())
}

#[tokio::test]
async fn roster_reference_requires_the_exact_facility_and_department() -> anyhow::Result<()> {
    let db = TestDb::hospital().await?;
    let actor = actor(&db).await?;
    let local = department(&db, "ROSTER_LOCAL").await?;
    let other_department = department(&db, "ROSTER_OTHER_DEPT").await?;
    let local_duty = duty_type(&db, &actor, local).await?;
    let other_duty = duty_type(&db, &actor, other_department).await?;
    let foreign = Uuid::new_v4();
    sqlx::query("INSERT INTO facilities(id,code,name,deployment_profile) VALUES ($1,'ROSTER_FOREIGN','Synthetic outside facility','hospital')")
        .bind(foreign).execute(db.pool()).await?;
    let local_practitioner = practitioner(&db, db.facility_id()).await?;
    let foreign_practitioner = practitioner(&db, foreign).await?;
    let outside = create_shift(&db, &actor, local, local_duty, foreign_practitioner, 0)
        .await
        .unwrap_err();
    assert_eq!(
        outside.downcast_ref::<RosterError>(),
        Some(&RosterError::NotFound)
    );
    let outside = create_shift(&db, &actor, local, other_duty, local_practitioner, 0)
        .await
        .unwrap_err();
    assert_eq!(
        outside.downcast_ref::<RosterError>(),
        Some(&RosterError::NotFound)
    );
    let database = sqlx::query("INSERT INTO department_roster_entries(id,facility_id,department_id,duty_type_id,practitioner_id,starts_at,ends_at,created_by_user_id) VALUES(gen_random_uuid(),$1,$2,$3,$4,now(),now()+interval '8 hours',$5)")
        .bind(db.facility_id()).bind(local).bind(local_duty).bind(foreign_practitioner).bind(db.owner_user_id())
        .execute(db.pool()).await.unwrap_err();
    assert_eq!(
        database
            .as_database_error()
            .and_then(|e| e.code())
            .as_deref(),
        Some("23503")
    );
    Ok(())
}

#[tokio::test]
async fn roster_reads_bound_wait_for_current_authority() -> anyhow::Result<()> {
    use chrono::{NaiveDate, NaiveTime};
    use hms_domain::roster::{RosterLocalHours, RosterRotation, RosterTeamPlan};
    use std::time::Duration as StdDuration;
    use tokio::time::timeout;

    let db = TestDb::hospital().await?;
    let actor = actor(&db).await?;
    let pool = db.pool();
    let dept = department(&db, "ROSTER_READ_BUDGET").await?;
    let duty = duty_type(&db, &actor, dept).await?;
    let date = NaiveDate::from_ymd_opt(2030, 5, 1).unwrap();
    let plan = RosterTeamPlan::Rotation {
        duty_type_id: duty,
        from: date,
        through: date,
        utc_offset_minutes: 0,
        hours: RosterLocalHours {
            starts_local: NaiveTime::from_hms_opt(8, 0, 0).unwrap(),
            ends_local: NaiveTime::from_hms_opt(16, 0, 0).unwrap(),
            is_24_hour: false,
        },
        rotation: RosterRotation::Sequential {
            team_ids: vec![Uuid::new_v4()],
            weekdays: vec![],
        },
    };
    let mut authority_writer = pool.begin().await?;
    sqlx::query("SELECT id FROM facilities WHERE id=$1 FOR UPDATE")
        .bind(db.facility_id())
        .fetch_one(&mut *authority_writer)
        .await?;

    let ordinary_error = timeout(
        StdDuration::from_secs(3),
        roster::duty_types(pool, actor.identity.clone(), dept, None, 10),
    )
    .await
    .expect("ordinary read must return before the competing authority transaction closes")
    .unwrap_err();
    let preview_error = timeout(
        StdDuration::from_secs(3),
        roster::preview_team_plan(pool, actor.identity.clone(), dept, plan),
    )
    .await
    .expect("team read must return before the competing authority transaction closes")
    .unwrap_err();
    let receipt_error = timeout(
        StdDuration::from_secs(3),
        roster::receipt(pool, actor.clone(), dept, Uuid::new_v4()),
    )
    .await
    .expect("receipt must return before the competing authority transaction closes")
    .unwrap_err();
    for error in [ordinary_error, preview_error, receipt_error] {
        let code = error
            .downcast_ref::<sqlx::Error>()
            .and_then(sqlx::Error::as_database_error)
            .and_then(sqlx::error::DatabaseError::code);
        assert_eq!(code.as_deref(), Some("55P03"));
    }
    authority_writer.rollback().await?;

    let rows = roster::duty_types(pool, actor.identity, dept, None, 10).await?;
    assert_eq!(rows[0].id, duty);
    Ok(())
}

#[tokio::test]
async fn reviewed_team_drafts_require_exact_effective_members_and_publish_as_a_whole(
) -> anyhow::Result<()> {
    use chrono::{NaiveDate, NaiveTime};
    use hms_domain::roster::{
        AddRosterMembership, ApplyRosterTeamPlan, CreateRosterTeam, RosterLocalHours,
        RosterRotation, RosterSource, RosterTeamPlan,
    };
    let db = TestDb::hospital().await?;
    let actor = actor(&db).await?;
    let dept = department(&db, "ROSTER_TEAMS").await?;
    let duty = duty_type(&db, &actor, dept).await?;
    let date = NaiveDate::from_ymd_opt(2030, 5, 1).unwrap();
    let team = roster::create_team(
        db.pool(),
        actor.clone(),
        dept,
        CreateRosterTeam {
            client_request_id: Uuid::new_v4(),
            code: "SYN_TEAM".into(),
            name: "Synthetic Team".into(),
        },
    )
    .await?;
    let RosterCommandResult::CreateTeam { team } = team.result else {
        anyhow::bail!("missing team");
    };
    let first = practitioner(&db, db.facility_id()).await?;
    let second = practitioner(&db, db.facility_id()).await?;
    for (index, practitioner) in [first, second].into_iter().enumerate() {
        roster::add_membership(
            db.pool(),
            actor.clone(),
            dept,
            AddRosterMembership {
                client_request_id: Uuid::new_v4(),
                team_id: Some(team.id),
                practitioner_id: practitioner,
                effective_from: date.checked_sub_days(chrono::Days::new(1)).unwrap(),
                effective_through: (index == 1).then_some(date),
            },
        )
        .await?;
    }
    let plan = RosterTeamPlan::Rotation {
        duty_type_id: duty,
        from: date,
        through: date,
        utc_offset_minutes: 60,
        hours: RosterLocalHours {
            starts_local: NaiveTime::from_hms_opt(22, 0, 0).unwrap(),
            ends_local: NaiveTime::from_hms_opt(6, 0, 0).unwrap(),
            is_24_hour: false,
        },
        rotation: RosterRotation::Sequential {
            team_ids: vec![team.id],
            weekdays: vec![],
        },
    };
    let preview =
        roster::preview_team_plan(db.pool(), actor.identity.clone(), dept, plan.clone()).await?;
    assert_eq!(preview.slots.len(), 1);
    assert_eq!(preview.slots[0].members.len(), 2);
    assert_eq!(
        preview.slots[0].starts_at,
        Utc.with_ymd_and_hms(2030, 5, 1, 21, 0, 0).single().unwrap()
    );
    let wrong = roster::apply_team_plan(
        db.pool(),
        actor.clone(),
        dept,
        ApplyRosterTeamPlan {
            client_request_id: Uuid::new_v4(),
            plan: plan.clone(),
            reviewed: {
                let mut p = preview.clone();
                p.slots[0].members.pop();
                p
            },
        },
    )
    .await
    .unwrap_err();
    assert_eq!(
        wrong.downcast_ref::<RosterError>(),
        Some(&RosterError::Stale)
    );
    let saved = roster::apply_team_plan(
        db.pool(),
        actor.clone(),
        dept,
        ApplyRosterTeamPlan {
            client_request_id: Uuid::new_v4(),
            plan,
            reviewed: preview.clone(),
        },
    )
    .await?;
    let RosterCommandResult::ApplyTeamPlan { entries, skipped } = saved.result else {
        anyhow::bail!("missing draft team shifts");
    };
    assert!(skipped.is_empty());
    assert_eq!(entries.len(), 2);
    assert!(entries
        .iter()
        .all(|row| row.status == RosterStatus::Draft && row.source == RosterSource::Generated));
    assert_eq!(entries[0].team_shift, entries[1].team_shift);
    let partial = roster::publish(db.pool(), actor.clone(), dept, review(&entries[0]))
        .await
        .unwrap_err();
    assert_eq!(
        partial.downcast_ref::<RosterError>(),
        Some(&RosterError::Stale)
    );
    roster::publish(
        db.pool(),
        actor.clone(),
        dept,
        PublishRoster {
            client_request_id: Uuid::new_v4(),
            entries: entries
                .iter()
                .map(|row| RosterEntryVersion {
                    id: row.id,
                    version: row.version,
                })
                .collect(),
        },
    )
    .await?;
    let on_duty = roster::on_duty(
        db.pool(),
        actor.identity.clone(),
        dept,
        Some(preview.slots[0].starts_at),
        None,
        3,
    )
    .await?;
    assert_eq!(on_duty.len(), 2);
    let csv=RosterTeamPlan::Csv{
        csv:"date,duty_type_code,team_code,start_time,end_time\r\n2030-05-01,SYN_DUTY,SYN_TEAM,22:00,06:00\r\n2030-05-02,SYN_DUTY,SYN_TEAM,22:00,06:00".into(),
        utc_offset_minutes:60,duty_hours:vec![],skip_existing:true,
    };
    let next = roster::preview_team_plan(db.pool(), actor.identity, dept, csv).await?;
    assert_eq!(next.skipped[0].line, Some(2));
    assert_eq!(next.slots.len(), 1);
    assert_eq!(next.slots[0].members.len(), 1);
    assert_eq!(next.slots[0].members[0].practitioner_id, first);
    Ok(())
}

#[tokio::test]
async fn a_drifted_team_draft_can_be_cancelled_and_rebuilt_without_rewriting_coverage(
) -> anyhow::Result<()> {
    use chrono::{NaiveDate, NaiveTime};
    use hms_domain::roster::{
        AddRosterMembership, ApplyRosterTeamPlan, CancelRosterTeamDraft, CreateRosterTeam,
        EndRosterMembership, RosterLocalHours, RosterRotation, RosterTeamPlan,
    };
    let db = TestDb::hospital().await?;
    let actor = actor(&db).await?;
    let dept = department(&db, "ROSTER_SUPERSESSION").await?;
    let duty = duty_type(&db, &actor, dept).await?;
    let date = NaiveDate::from_ymd_opt(2030, 5, 4).unwrap();
    let before = date.pred_opt().unwrap();
    let first = practitioner(&db, db.facility_id()).await?;
    let replacement = practitioner(&db, db.facility_id()).await?;
    let receipt = roster::create_team(
        db.pool(),
        actor.clone(),
        dept,
        CreateRosterTeam {
            client_request_id: Uuid::new_v4(),
            code: "REBUILD".into(),
            name: "Synthetic rebuild team".into(),
        },
    )
    .await?;
    let RosterCommandResult::CreateTeam { team } = receipt.result else {
        anyhow::bail!("missing team");
    };
    let receipt = roster::add_membership(
        db.pool(),
        actor.clone(),
        dept,
        AddRosterMembership {
            client_request_id: Uuid::new_v4(),
            team_id: Some(team.id),
            practitioner_id: first,
            effective_from: before,
            effective_through: None,
        },
    )
    .await?;
    let RosterCommandResult::AddMembership { membership } = receipt.result else {
        anyhow::bail!("missing membership");
    };
    let plan = RosterTeamPlan::Rotation {
        duty_type_id: duty,
        from: date,
        through: date,
        utc_offset_minutes: 0,
        hours: RosterLocalHours {
            starts_local: NaiveTime::from_hms_opt(8, 0, 0).unwrap(),
            ends_local: NaiveTime::from_hms_opt(16, 0, 0).unwrap(),
            is_24_hour: false,
        },
        rotation: RosterRotation::Sequential {
            team_ids: vec![team.id],
            weekdays: vec![],
        },
    };
    let preview =
        roster::preview_team_plan(db.pool(), actor.identity.clone(), dept, plan.clone()).await?;
    let original = roster::apply_team_plan(
        db.pool(),
        actor.clone(),
        dept,
        ApplyRosterTeamPlan {
            client_request_id: Uuid::new_v4(),
            plan: plan.clone(),
            reviewed: preview,
        },
    )
    .await?;
    let RosterCommandResult::ApplyTeamPlan { entries, .. } = &original.result else {
        anyhow::bail!("missing draft");
    };
    let initial = &entries[0];
    let group = initial.team_shift.as_ref().unwrap().id;
    roster::end_membership(
        db.pool(),
        actor.clone(),
        dept,
        membership.id,
        EndRosterMembership {
            client_request_id: Uuid::new_v4(),
            expected_version: membership.version,
            effective_through: before,
        },
    )
    .await?;
    roster::add_membership(
        db.pool(),
        actor.clone(),
        dept,
        AddRosterMembership {
            client_request_id: Uuid::new_v4(),
            team_id: Some(team.id),
            practitioner_id: replacement,
            effective_from: date,
            effective_through: None,
        },
    )
    .await?;
    let stale = roster::publish(db.pool(), actor.clone(), dept, review(initial))
        .await
        .unwrap_err();
    assert_eq!(
        stale.downcast_ref::<RosterError>(),
        Some(&RosterError::Stale)
    );
    let draft = roster::team_draft(db.pool(), actor.identity.clone(), dept, group).await?;
    assert_eq!(draft.entries[0].practitioner_id, first);
    let invalid = CancelRosterTeamDraft {
        client_request_id: Uuid::new_v4(),
        reason: "Synthetic coverage changed".into(),
        entries: vec![RosterEntryVersion {
            id: initial.id,
            version: initial.version + 1,
        }],
    };
    let stale = roster::cancel_team_draft(db.pool(), actor.clone(), dept, group, invalid)
        .await
        .unwrap_err();
    assert_eq!(
        stale.downcast_ref::<RosterError>(),
        Some(&RosterError::Stale)
    );
    let reviewed = CancelRosterTeamDraft {
        client_request_id: Uuid::new_v4(),
        reason: "Synthetic coverage changed".into(),
        entries: draft
            .entries
            .iter()
            .map(|row| RosterEntryVersion {
                id: row.id,
                version: row.version,
            })
            .collect(),
    };
    let cancelled =
        roster::cancel_team_draft(db.pool(), actor.clone(), dept, group, reviewed.clone()).await?;
    let replay = roster::cancel_team_draft(db.pool(), actor.clone(), dept, group, reviewed).await?;
    assert_eq!(
        serde_json::to_value(&cancelled)?,
        serde_json::to_value(&replay)?
    );
    let old_receipt =
        roster::receipt(db.pool(), actor.clone(), dept, original.client_request_id).await?;
    assert_eq!(
        serde_json::to_value(&original)?,
        serde_json::to_value(&old_receipt)?
    );
    let preview =
        roster::preview_team_plan(db.pool(), actor.identity.clone(), dept, plan.clone()).await?;
    assert_eq!(preview.slots[0].members[0].practitioner_id, replacement);
    assert!(preview.skipped.is_empty());
    let rebuilt = roster::apply_team_plan(
        db.pool(),
        actor.clone(),
        dept,
        ApplyRosterTeamPlan {
            client_request_id: Uuid::new_v4(),
            plan,
            reviewed: preview,
        },
    )
    .await?;
    let RosterCommandResult::ApplyTeamPlan { entries, .. } = rebuilt.result else {
        anyhow::bail!("missing replacement draft");
    };
    let new = &entries[0];
    let new_group = new.team_shift.as_ref().unwrap().id;
    assert_ne!(group, new_group);
    roster::publish(db.pool(), actor.clone(), dept, review(new)).await?;
    let invalid = CancelRosterTeamDraft {
        client_request_id: Uuid::new_v4(),
        reason: "Synthetic review".into(),
        entries: vec![RosterEntryVersion {
            id: new.id,
            version: new.version + 1,
        }],
    };
    let published = roster::cancel_team_draft(db.pool(), actor.clone(), dept, new_group, invalid)
        .await
        .unwrap_err();
    assert_eq!(
        published.downcast_ref::<RosterError>(),
        Some(&RosterError::Stale)
    );
    let current = roster::on_duty(
        db.pool(),
        actor.identity,
        dept,
        Some(new.starts_at),
        None,
        2,
    )
    .await?;
    assert_eq!(current.len(), 1);
    assert_eq!(current[0].practitioner_id, replacement);
    Ok(())
}
