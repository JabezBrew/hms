use super::*;

pub(super) async fn admit(
    tx: &mut Transaction<'_, Postgres>,
    c: &Context,
    ward: ChronicleDemoWard,
    id: Uuid,
    bed: u32,
    case: &Case,
    e: &Encounter,
) -> anyhow::Result<()> {
    let changed=sqlx::query("UPDATE beds SET status='occupied' WHERE facility_id=$1 AND ward_id=$2 AND id=$3 AND status='available'")
            .bind(c.facility)
            .bind(ward.id())
            .bind(ward.bed_id(bed))
            .execute(&mut **tx).await?;
    ensure!(changed.rows_affected() == 1, "clinical bed unavailable");
    sqlx::query("INSERT INTO admission_cases(id,facility_id,patient_id,ward_id,bed_id,status,admitted_at,attending_user_id,created_by_user_id,created_at,updated_at,encounter_id,placement_revision)
        VALUES($1,$2,$3,$4,$5,'admitted',$6,$7,$7,$6,$6,$8,1)")
            .bind(id)
            .bind(c.facility)
            .bind(c.patient)
            .bind(ward.id())
            .bind(ward.bed_id(bed))
            .bind(c.start)
            .bind(c.doctor)
            .bind(c.encounter)
            .execute(&mut **tx).await?;
    sqlx::query("INSERT INTO admission_placements(id,facility_id,admission_case_id,patient_id,ward_id,bed_id,placement_revision,started_at,origin,legacy_unknown_prefix)
        VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,1,$6,'activation',false)")
            .bind(c.facility)
            .bind(id)
            .bind(c.patient)
            .bind(ward.id())
            .bind(ward.bed_id(bed))
            .bind(c.start)
            .execute(&mut **tx).await?;
    for (staff, code, name, category) in [
        (case.doctor, "attending", "Attending doctor", "medical"),
        (case.nurse, "nurse", "Registered nurse", "nursing"),
    ] {
        sqlx::query("INSERT INTO ward_staff_assignments(id,facility_id,ward_id,practitioner_profile_id,role_code,role_name,role_category,is_active,is_primary,assigned_by_user_id,assigned_at)
            VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6,true,true,$7,$8)")
            .bind(c.facility)
            .bind(ward.id())
            .bind(demo_practitioner_profile_id(staff))
            .bind(code)
            .bind(name)
            .bind(category)
            .bind(Uuid::from_u128(OWNER_USER_ID))
            .bind(c.start)
            .execute(&mut **tx).await?;
    }
    let [title, instruction] = e
        .task
        .as_ref()
        .ok_or_else(|| anyhow::anyhow!("missing nursing task"))?;
    sqlx::query("INSERT INTO nursing_tasks(id,facility_id,admission_case_id,patient_id,ward_id,task_type,title,instruction,status,due_at,assigned_to_user_id,created_by_user_id,created_at,updated_at,service_ward_id)
        VALUES(gen_random_uuid(),$1,$2,$3,$4,'observation',$5,$6,'open',$7,$8,$9,$10,$10,$4)")
            .bind(c.facility)
            .bind(id)
            .bind(c.patient)
            .bind(ward.id())
            .bind(title)
            .bind(instruction)
            .bind(c.end+Duration::minutes(45))
            .bind(c.nurse)
            .bind(c.doctor)
            .bind(c.end-Duration::minutes(15))
            .execute(&mut **tx).await?;
    sqlx::query("INSERT INTO treatment_sheets(id,facility_id,admission_case_id,patient_id,sheet_date,status,created_by_user_id,created_at,updated_at)
        VALUES(gen_random_uuid(),$1,$2,$3,$4,'active',$5,$6,$6)")
            .bind(c.facility)
            .bind(id)
            .bind(c.patient)
            .bind(c.end.date_naive())
            .bind(c.doctor)
            .bind(c.end)
            .execute(&mut **tx).await?;
    Ok(())
}

pub(super) async fn record(
    tx: &mut Transaction<'_, Postgres>,
    c: &Context,
    h: &DemoHospitalContext,
    e: &Encounter,
) -> anyhow::Result<()> {
    for Note(minute, author, title, body) in &e.notes {
        let (user, kind) = match author {
            Author::Doctor => (c.doctor, "doctor_note"),
            Author::Nurse => (c.nurse, "nursing_note"),
        };
        let t = c.time(*minute)?;
        sqlx::query("WITH note AS (
            INSERT INTO clinical_notes(id,facility_id,patient_id,encounter_id,note_type,title,body,status,version,created_by_user_id,created_at,updated_at)
            VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6,'signed',1,$7,$8,$8) RETURNING *)
            INSERT INTO clinical_note_versions(id,facility_id,note_id,version,body,created_by_user_id,created_at)
            SELECT gen_random_uuid(),facility_id,id,version,body,created_by_user_id,created_at FROM note")
            .bind(c.facility)
            .bind(c.patient)
            .bind(c.encounter)
            .bind(kind)
            .bind(title)
            .bind(body)
            .bind(user)
            .bind(t)
            .execute(&mut **tx).await?;
    }
    for &Observation(minute, sbp, dbp, pulse, rr, spo2, temp) in &e.observations {
        let t = c.time(minute)?;
        let round_id = Uuid::new_v4();
        if let Some(admission) = c.admission {
            sqlx::query("INSERT INTO patient_vitals(id,facility_id,admission_case_id,patient_id,recorded_at,temperature_c,systolic_bp,diastolic_bp,pulse,respiratory_rate,oxygen_saturation,recorded_by_user_id,created_at)
                VALUES($12,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$4)")
            .bind(c.facility)
            .bind(admission)
            .bind(c.patient)
            .bind(t)
            .bind(temp)
            .bind(sbp)
            .bind(dbp)
            .bind(pulse)
            .bind(rr)
            .bind(spo2)
            .bind(c.nurse)
            .bind(round_id)
            .execute(&mut **tx).await?;
        }
        for (kind, value, unit) in [
            ("blood_pressure", format!("{sbp}/{dbp}"), "mmHg"),
            ("pulse", pulse.to_string(), "bpm"),
            ("respiratory_rate", rr.to_string(), "/min"),
            ("oxygen_saturation", spo2.to_string(), "%"),
            ("temperature", format!("{temp:.1}"), "C"),
        ] {
            sqlx::query("INSERT INTO chart_entries(id,facility_id,patient_id,entry_type,measured_at,value,unit,created_by_user_id,created_at,encounter_id,visit_id,observation_round_id)
                VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,$4,$8,$9,$10)")
            .bind(c.facility)
            .bind(c.patient)
            .bind(kind)
            .bind(t)
            .bind(value)
            .bind(unit)
            .bind(c.nurse)
            .bind(c.encounter)
            .bind(c.visit)
            .bind(round_id)
            .execute(&mut **tx).await?;
        }
    }
    for lab in &e.labs {
        laboratory(tx, c, h, lab).await?;
    }
    for drug in &e.drugs {
        prescription(tx, c, drug).await?;
    }
    Ok(())
}

async fn laboratory(
    tx: &mut Transaction<'_, Postgres>,
    c: &Context,
    h: &DemoHospitalContext,
    lab: &Lab,
) -> anyhow::Result<()> {
    let order = Uuid::new_v4();
    let t = c.time(lab.at)?;
    let verified = lab.tests.values().all(Option::is_some);
    ensure!(
        !lab.tests.is_empty() && (verified || lab.tests.values().all(Option::is_none)),
        "incomplete lab fixture"
    );
    let mut tests = Vec::new();
    for code in lab.tests.keys() {
        let row:(Uuid,String,Option<String>)=sqlx::query_as("SELECT id,specimen_type,result_unit FROM lab_tests WHERE facility_id=$1 AND code=$2 AND is_active FOR SHARE NOWAIT")
            .bind(c.facility)
            .bind(code)
            .fetch_one(&mut **tx).await?;
        tests.push(row);
    }
    let sources: Vec<_> = tests.iter().map(|test| test.0).collect();
    ensure!(
        tests.iter().all(|test| test.1 == tests[0].1)
            && begin_seed_lab_journey(tx, c.facility, c.patient, order, &sources).await?,
        "clinical laboratory source mismatch"
    );
    let updated = if verified { c.time(lab.at + 65)? } else { t };
    sqlx::query("INSERT INTO lab_orders(id,facility_id,patient_id,priority,status,ordered_by_user_id,ordered_at,updated_at,encounter_id,visit_id,clinical_notes)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)")
            .bind(order)
            .bind(c.facility)
            .bind(c.patient)
            .bind(if c.admission.is_some(){"urgent"}else{"routine"})
            .bind(if verified{"verified"}else{"ordered"})
            .bind(c.doctor)
            .bind(t)
            .bind(updated)
            .bind(c.encounter)
            .bind(c.visit)
            .bind(&lab.reason)
            .execute(&mut **tx).await?;
    for id in sources {
        sqlx::query("INSERT INTO lab_order_tests(order_id,test_id) VALUES($1,$2)")
            .bind(order)
            .bind(id)
            .execute(&mut **tx)
            .await?;
    }
    if !verified {
        return Ok(());
    }
    let specimen = Uuid::new_v4();
    sqlx::query("INSERT INTO lab_specimens(id,facility_id,order_id,patient_id,specimen_type,status,collected_by_user_id,collected_at,updated_at)
        VALUES($1,$2,$3,$4,$5,'received',$6,$7,$8)")
            .bind(specimen)
            .bind(c.facility)
            .bind(order)
            .bind(c.patient)
            .bind(&tests[0].1)
            .bind(c.nurse)
            .bind(t+Duration::minutes(10))
            .bind(t+Duration::minutes(19))
            .execute(&mut **tx).await?;
    for ((id, _, unit), (code, value)) in tests.into_iter().zip(&lab.tests) {
        let value = value
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("missing demo result"))?;
        let unit = match value {
            demo_panels::LabValue::Single(_) => unit,
            _ => None,
        };
        let value = value.report(code)?;
        sqlx::query("INSERT INTO lab_results(id,facility_id,order_id,specimen_id,patient_id,test_id,value,unit,status,entered_by_user_id,entered_at,verified_by_user_id,verified_at,updated_at)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,'verified',$9,$10,$11,$12,$12)")
            .bind(Uuid::new_v4())
            .bind(c.facility)
            .bind(order)
            .bind(specimen)
            .bind(c.patient)
            .bind(id)
            .bind(value)
            .bind(unit)
            .bind(h.lab_techs[0].user_id)
            .bind(t+Duration::minutes(52))
            .bind(h.lab_techs[1].user_id)
            .bind(updated)
            .execute(&mut **tx).await?;
    }
    Ok(())
}

async fn prescription(
    tx: &mut Transaction<'_, Postgres>,
    c: &Context,
    d: &Drug,
) -> anyhow::Result<()> {
    let id = Uuid::new_v4();
    let t = c.time(d.at)?;
    let status = if d.completed || t + Duration::days(d.days.into()) <= Utc::now() {
        "completed"
    } else {
        "active"
    };
    sqlx::query("INSERT INTO prescriptions(id,facility_id,patient_id,medication_name,dose,route,frequency,status,prescribed_at,created_by_user_id,updated_at,encounter_id,visit_id,start_date,duration_days,reason)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$9,$11,$12,$13,$14,$15)")
            .bind(id)
            .bind(c.facility)
            .bind(c.patient)
            .bind(&d.name)
            .bind(&d.dose)
            .bind(&d.route)
            .bind(&d.frequency)
            .bind(status)
            .bind(t)
            .bind(c.doctor)
            .bind(c.encounter)
            .bind(c.visit)
            .bind(t.date_naive())
            .bind(d.days)
            .bind(&d.reason)
            .execute(&mut **tx).await?;
    for minute in &d.given {
        let given = c.time(*minute)?;
        ensure!(
            given >= t && c.admission.is_some(),
            "invalid administration"
        );
        sqlx::query("INSERT INTO medication_administrations(id,facility_id,admission_case_id,patient_id,medication_name,scheduled_at,administered_at,status,administered_by_user_id,created_by_user_id,created_at,updated_at,prescription_id,dose,route,frequency,outcome_recorded_at,outcome_recorded_by_user_id)
            VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$5,'administered',$6,$7,$8,$5,$9,$10,$11,$12,$5,$6)")
            .bind(c.facility)
            .bind(c.admission)
            .bind(c.patient)
            .bind(&d.name)
            .bind(given)
            .bind(c.nurse)
            .bind(c.doctor)
            .bind(t)
            .bind(id)
            .bind(&d.dose)
            .bind(&d.route)
            .bind(&d.frequency)
            .execute(&mut **tx).await?;
    }
    Ok(())
}

// Charge only a service we can identify in the baseline price list. External
// imaging described in a note is not a billable local radiology order.
pub(super) async fn consultation(
    tx: &mut Transaction<'_, Postgres>,
    c: &Context,
    clerk: Uuid,
    number: u32,
) -> anyhow::Result<()> {
    let price = seed_base_price_id(tx, c.facility, DEFAULT_SERVICE_CONSULTATION_CODE).await?;
    let amount: i64 = sqlx::query_scalar(
        "SELECT amount_minor FROM service_prices WHERE id=$1 AND facility_id=$2",
    )
    .bind(price)
    .bind(c.facility)
    .fetch_one(&mut **tx)
    .await?;
    let invoice = Uuid::new_v4();
    let payment = Uuid::new_v4();
    let receipt = format!("DEMO-RCPT-{number:08}");
    let issued = c.time(1)?;
    let paid = c.end - Duration::minutes(2);
    sqlx::query("INSERT INTO invoices(id,facility_id,patient_id,invoice_number,status,gross_amount_minor,paid_amount_minor,currency,issued_by_user_id,issued_at,updated_at,encounter_id,visit_id)
        VALUES($1,$2,$3,$4,'paid',$5,$5,'GHS',$6,$7,$8,$9,$10)")
        .bind(invoice).bind(c.facility).bind(c.patient).bind(format!("DEMO-{number:08}"))
        .bind(amount).bind(clerk).bind(issued).bind(paid).bind(c.encounter).bind(c.visit)
        .execute(&mut **tx).await?;
    sqlx::query("INSERT INTO invoice_lines(id,facility_id,invoice_id,service_price_id,description,quantity,unit_amount_minor,line_amount_minor,currency,created_at)
        VALUES(gen_random_uuid(),$1,$2,$3,'Outpatient consultation',1,$4,$4,'GHS',$5)")
        .bind(c.facility).bind(invoice).bind(price).bind(amount).bind(issued).execute(&mut **tx).await?;
    sqlx::query("INSERT INTO payments(id,facility_id,invoice_id,receipt_number,amount_minor,currency,method,status,recorded_by_user_id,paid_at)
        VALUES($1,$2,$3,$4,$5,'GHS','cash','recorded',$6,$7)")
        .bind(payment).bind(c.facility).bind(invoice).bind(&receipt).bind(amount).bind(clerk).bind(paid)
        .execute(&mut **tx).await?;
    sqlx::query("INSERT INTO receipts(id,facility_id,payment_id,invoice_id,receipt_number,amount_minor,currency,issued_at)
        VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,'GHS',$6)")
        .bind(c.facility).bind(payment).bind(invoice).bind(receipt).bind(amount).bind(paid+Duration::minutes(1))
        .execute(&mut **tx).await?;
    Ok(())
}
