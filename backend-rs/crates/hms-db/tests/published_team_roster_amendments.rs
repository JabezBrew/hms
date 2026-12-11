use chrono::{DateTime, Duration, NaiveDate, Timelike, Utc};
use hms_db::auth::{
    assurance::BusinessFactorActor, insert_refresh_session, NewRefreshSession, WebAuthnActor,
};
use hms_db::roster::{self, RosterError};
use hms_db::test_support::TestDb;
use hms_domain::deployment::DeploymentProfile;
use hms_domain::roster::{
    AddRosterMembership, AmendRosterTeamCoverage, ApplyRosterTeamPlan, CreateRosterDutyType,
    CreateRosterTeam, EndRosterMembership, PublishRoster, RosterCommandReceipt,
    RosterCommandResult, RosterDutyCategory, RosterEntry, RosterEntryVersion, RosterLocalHours,
    RosterMembership, RosterRotation, RosterTeamPlan, SaveRosterEntry,
};
use uuid::Uuid;

struct PublishedShift {
    db: TestDb,
    actor: BusinessFactorActor,
    department: Uuid,
    team_shift: Uuid,
    original: RosterEntry,
    publication: RosterCommandReceipt,
    replacement_team: Uuid,
    replacement: RosterMembership,
}

impl PublishedShift {
    async fn create() -> anyhow::Result<Self> {
        let db = TestDb::hospital().await?;
        let actor = new_actor(&db).await?;
        let department = new_department(&db, "AMENDMENT_ORIGINAL").await?;
        let duty_type_id = new_duty(&db, &actor, department).await?;
        let starts_at = (db_now(&db).await? - Duration::hours(1))
            .with_nanosecond(0)
            .unwrap();
        let ends_at = starts_at + Duration::hours(2);
        let date = starts_at.date_naive();
        let original_team = new_team(&db, &actor, department, "ORIGINAL").await?;
        let replacement_team = new_team(&db, &actor, department, "REPLACEMENT").await?;
        let original_practitioner = new_practitioner(&db).await?;
        let replacement_practitioner = new_practitioner(&db).await?;
        add_member(
            &db,
            &actor,
            department,
            original_team,
            original_practitioner,
            date,
        )
        .await?;
        let replacement = add_member(
            &db,
            &actor,
            department,
            replacement_team,
            replacement_practitioner,
            date,
        )
        .await?;
        let plan = RosterTeamPlan::Rotation {
            duty_type_id,
            from: date,
            through: date,
            utc_offset_minutes: 0,
            hours: RosterLocalHours {
                starts_local: starts_at.time(),
                ends_local: ends_at.time(),
                is_24_hour: false,
            },
            rotation: RosterRotation::Sequential {
                team_ids: vec![original_team],
                weekdays: vec![],
            },
        };
        let reviewed =
            roster::preview_team_plan(db.pool(), actor.identity.clone(), department, plan.clone())
                .await?;
        let draft = roster::apply_team_plan(
            db.pool(),
            actor.clone(),
            department,
            ApplyRosterTeamPlan {
                client_request_id: Uuid::new_v4(),
                plan,
                reviewed,
            },
        )
        .await?;
        let RosterCommandResult::ApplyTeamPlan { entries, .. } = draft.result else {
            anyhow::bail!("missing team draft");
        };
        assert_eq!(entries.len(), 1);
        let publication = publish(&db, &actor, department, &entries[0]).await?;
        let RosterCommandResult::Publish { entries } = &publication.result else {
            anyhow::bail!("missing published team shift");
        };
        let original = entries[0].clone();
        assert_eq!((original.starts_at, original.ends_at), (starts_at, ends_at));
        let team_shift = original.team_shift.as_ref().unwrap().id;
        Ok(Self {
            db,
            actor,
            department,
            team_shift,
            original,
            publication,
            replacement_team,
            replacement,
        })
    }

    async fn review(&self) -> anyhow::Result<AmendRosterTeamCoverage> {
        let review = roster::team_coverage(
            self.db.pool(),
            self.actor.identity.clone(),
            self.department,
            self.team_shift,
            Some(self.replacement_team),
        )
        .await?;
        assert_eq!(review.team_shift_id, self.team_shift);
        let replacement = review.replacement.expect("replacement was requested");
        assert_eq!(replacement.team_id, self.replacement_team);
        Ok(AmendRosterTeamCoverage {
            client_request_id: Uuid::new_v4(),
            expected_revision: review.revision,
            replacement_team_id: self.replacement_team,
            members: replacement.members,
            reason: "Synthetic emergency coverage".into(),
        })
    }

    async fn amend(&self, body: AmendRosterTeamCoverage) -> anyhow::Result<RosterCommandReceipt> {
        roster::amend_team_coverage(
            self.db.pool(),
            self.actor.clone(),
            self.department,
            self.team_shift,
            body,
        )
        .await
    }

    async fn receipt(&self, id: Uuid) -> anyhow::Result<RosterCommandReceipt> {
        roster::receipt(self.db.pool(), self.actor.clone(), self.department, id).await
    }

    async fn on_duty(&self, at: DateTime<Utc>) -> anyhow::Result<Vec<RosterEntry>> {
        roster::on_duty(
            self.db.pool(),
            self.actor.identity.clone(),
            self.department,
            Some(at),
            None,
            5,
        )
        .await
    }

    async fn source_entry(&self) -> anyhow::Result<serde_json::Value> {
        Ok(sqlx::query_scalar(
            "SELECT to_jsonb(e) FROM department_roster_entries e
             WHERE (e.facility_id,e.department_id,e.id)=($1,$2,$3)",
        )
        .bind(self.db.facility_id())
        .bind(self.department)
        .bind(self.original.id)
        .fetch_one(self.db.pool())
        .await?)
    }
}

#[tokio::test]
async fn amendment_preserves_served_coverage_and_switches_at_the_effective_instant(
) -> anyhow::Result<()> {
    let shift = PublishedShift::create().await?;
    let source = shift.source_entry().await?;
    let reviewed = shift.review().await?;
    assert_eq!(reviewed.expected_revision, 0);
    assert_eq!(reviewed.members.len(), 1);
    assert_eq!(reviewed.members[0].membership_id, shift.replacement.id);
    let before_write = db_now(&shift.db).await?;
    let saved = shift.amend(reviewed.clone()).await?;
    let after_write = db_now(&shift.db).await?;
    let RosterCommandResult::AmendTeamCoverage {
        team_shift_id,
        revision,
        effective_at,
        entries,
    } = &saved.result
    else {
        anyhow::bail!("missing team amendment receipt");
    };
    assert_eq!(*team_shift_id, shift.team_shift);
    assert_eq!(*revision, 1);
    assert!((before_write..=after_write).contains(effective_at));

    let before = shift
        .on_duty(*effective_at - Duration::microseconds(1))
        .await?;
    assert_eq!(before.len(), 1);
    assert_eq!(before[0].id, shift.original.id);
    assert_eq!(before[0].practitioner_id, shift.original.practitioner_id);
    assert_eq!(before[0].team_shift, shift.original.team_shift);
    assert_eq!(before[0].starts_at, shift.original.starts_at);
    assert_eq!(before[0].ends_at, *effective_at);
    let after = shift.on_duty(*effective_at).await?;
    assert_eq!(after, *entries);
    assert_eq!(after.len(), 1);
    assert_eq!(after[0].practitioner_id, shift.replacement.practitioner_id);
    assert_eq!(after[0].team_shift.as_ref().unwrap().id, shift.team_shift);
    assert_eq!(
        after[0].team_shift.as_ref().unwrap().team_id,
        shift.replacement_team
    );
    assert_eq!(after[0].starts_at, *effective_at);
    assert_eq!(after[0].ends_at, shift.original.ends_at);
    assert!(shift.on_duty(shift.original.ends_at).await?.is_empty());

    assert_eq!(shift.source_entry().await?, source);
    let original = shift.receipt(shift.publication.client_request_id).await?;
    assert_eq!(
        serde_json::to_value(original)?,
        serde_json::to_value(&shift.publication)?
    );
    assert_eq!(
        serde_json::to_value(shift.receipt(saved.client_request_id).await?)?,
        serde_json::to_value(&saved)?
    );
    assert_eq!(
        serde_json::to_value(shift.amend(reviewed.clone()).await?)?,
        serde_json::to_value(&saved)?
    );

    let stale = AmendRosterTeamCoverage {
        client_request_id: Uuid::new_v4(),
        ..reviewed
    };
    assert_error(
        shift.amend(stale.clone()).await.unwrap_err(),
        RosterError::Stale,
    );
    assert_error(
        shift.receipt(stale.client_request_id).await.unwrap_err(),
        RosterError::NotFound,
    );
    Ok(())
}

#[tokio::test]
async fn stale_membership_and_overlapping_replacement_leave_published_coverage_intact(
) -> anyhow::Result<()> {
    let shift = PublishedShift::create().await?;
    let source = shift.source_entry().await?;
    let stale = shift.review().await?;
    let date = shift.original.starts_at.date_naive();
    roster::end_membership(
        shift.db.pool(),
        shift.actor.clone(),
        shift.department,
        shift.replacement.id,
        EndRosterMembership {
            client_request_id: Uuid::new_v4(),
            expected_version: shift.replacement.version,
            effective_through: date.pred_opt().unwrap(),
        },
    )
    .await?;
    let conflicting = new_practitioner(&shift.db).await?;
    let available = new_practitioner(&shift.db).await?;
    for practitioner in [conflicting, available] {
        add_member(
            &shift.db,
            &shift.actor,
            shift.department,
            shift.replacement_team,
            practitioner,
            date,
        )
        .await?;
    }
    assert_error(
        shift.amend(stale.clone()).await.unwrap_err(),
        RosterError::Stale,
    );
    assert_error(
        shift.receipt(stale.client_request_id).await.unwrap_err(),
        RosterError::NotFound,
    );

    let other = new_department(&shift.db, "AMENDMENT_CONFLICT").await?;
    let other_duty = new_duty(&shift.db, &shift.actor, other).await?;
    let draft = roster::create_entry(
        shift.db.pool(),
        shift.actor.clone(),
        other,
        SaveRosterEntry {
            client_request_id: Uuid::new_v4(),
            duty_type_id: other_duty,
            practitioner_id: conflicting,
            starts_at: shift.original.starts_at,
            ends_at: shift.original.ends_at,
        },
    )
    .await?;
    let RosterCommandResult::CreateEntry { entry } = draft.result else {
        anyhow::bail!("missing conflicting draft");
    };
    publish(&shift.db, &shift.actor, other, &entry).await?;
    let reviewed = shift.review().await?;
    assert_eq!(reviewed.expected_revision, 0);
    assert_eq!(reviewed.members.len(), 2);
    assert_error(
        shift.amend(reviewed.clone()).await.unwrap_err(),
        RosterError::Overlap,
    );
    assert_error(
        shift.receipt(reviewed.client_request_id).await.unwrap_err(),
        RosterError::NotFound,
    );
    assert_eq!(shift.review().await?.expected_revision, 0);
    assert_eq!(shift.source_entry().await?, source);
    assert_eq!(
        shift
            .on_duty(shift.original.ends_at - Duration::microseconds(1))
            .await?,
        vec![shift.original]
    );
    Ok(())
}

fn assert_error(error: anyhow::Error, expected: RosterError) {
    assert_eq!(
        error.downcast_ref::<RosterError>(),
        Some(&expected),
        "{error:#}"
    );
}

async fn db_now(db: &TestDb) -> anyhow::Result<DateTime<Utc>> {
    Ok(sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(db.pool())
        .await?)
}

async fn new_actor(db: &TestDb) -> anyhow::Result<BusinessFactorActor> {
    let user_id = db.owner_user_id();
    let session_id = Uuid::new_v4();
    let (session_version, permission_version) =
        sqlx::query_as("SELECT session_version,permission_version FROM users WHERE id=$1")
            .bind(user_id)
            .fetch_one(db.pool())
            .await?;
    let now = db_now(db).await?;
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
            csrf_token_hash: "synthetic-amendment-csrf".into(),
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
            request_id: "synthetic-amendment".into(),
        },
        resolved_network_policy_version: hms_db::network::get_policy(db.pool(), db.facility_id())
            .await?
            .version,
    })
}

async fn new_department(db: &TestDb, code: &str) -> anyhow::Result<Uuid> {
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO organization_units(id,facility_id,code,name,unit_type) VALUES ($1,$2,$3,$3,'department')")
        .bind(id).bind(db.facility_id()).bind(code).execute(db.pool()).await?;
    Ok(id)
}

async fn new_practitioner(db: &TestDb) -> anyhow::Result<Uuid> {
    let user = Uuid::new_v4();
    let staff = Uuid::new_v4();
    let practitioner = Uuid::new_v4();
    sqlx::query("INSERT INTO users(id,facility_id,email,display_name,password_hash) SELECT $1,$2,$3,'Synthetic roster practitioner',password_hash FROM users WHERE id=$4")
        .bind(user).bind(db.facility_id()).bind(format!("roster-{user}@hms.local")).bind(db.owner_user_id())
        .execute(db.pool()).await?;
    sqlx::query("INSERT INTO staff_profiles(id,facility_id,user_id,employee_id,department,position,hire_date) VALUES ($1,$2,$3,$4,'Synthetic roster','Synthetic practitioner',CURRENT_DATE)")
        .bind(staff).bind(db.facility_id()).bind(user).bind(format!("SYN-ROSTER-{user}")).execute(db.pool()).await?;
    sqlx::query("INSERT INTO practitioner_profiles(id,facility_id,staff_id,license_number,specialization,qualification) VALUES ($1,$2,$3,$4,'Synthetic','Synthetic')")
        .bind(practitioner).bind(db.facility_id()).bind(staff).bind(format!("SYN-ROSTER-{practitioner}")).execute(db.pool()).await?;
    Ok(practitioner)
}

async fn new_team(
    db: &TestDb,
    actor: &BusinessFactorActor,
    department: Uuid,
    code: &str,
) -> anyhow::Result<Uuid> {
    let result = roster::create_team(
        db.pool(),
        actor.clone(),
        department,
        CreateRosterTeam {
            client_request_id: Uuid::new_v4(),
            code: code.into(),
            name: code.into(),
        },
    )
    .await?;
    let RosterCommandResult::CreateTeam { team } = result.result else {
        anyhow::bail!("missing team");
    };
    Ok(team.id)
}

async fn new_duty(
    db: &TestDb,
    actor: &BusinessFactorActor,
    department: Uuid,
) -> anyhow::Result<Uuid> {
    let result = roster::create_duty_type(
        db.pool(),
        actor.clone(),
        department,
        CreateRosterDutyType {
            client_request_id: Uuid::new_v4(),
            code: "SYN_DUTY".into(),
            name: "Synthetic duty".into(),
            category: RosterDutyCategory::OnCall,
        },
    )
    .await?;
    let RosterCommandResult::CreateDutyType { duty_type } = result.result else {
        anyhow::bail!("missing duty type");
    };
    Ok(duty_type.id)
}

async fn add_member(
    db: &TestDb,
    actor: &BusinessFactorActor,
    department: Uuid,
    team: Uuid,
    practitioner: Uuid,
    date: NaiveDate,
) -> anyhow::Result<RosterMembership> {
    let result = roster::add_membership(
        db.pool(),
        actor.clone(),
        department,
        AddRosterMembership {
            client_request_id: Uuid::new_v4(),
            team_id: Some(team),
            practitioner_id: practitioner,
            effective_from: date - Duration::days(2),
            effective_through: None,
        },
    )
    .await?;
    let RosterCommandResult::AddMembership { membership } = result.result else {
        anyhow::bail!("missing membership");
    };
    Ok(membership)
}

async fn publish(
    db: &TestDb,
    actor: &BusinessFactorActor,
    department: Uuid,
    entry: &RosterEntry,
) -> anyhow::Result<RosterCommandReceipt> {
    roster::publish(
        db.pool(),
        actor.clone(),
        department,
        PublishRoster {
            client_request_id: Uuid::new_v4(),
            entries: vec![RosterEntryVersion {
                id: entry.id,
                version: entry.version,
            }],
        },
    )
    .await
}
