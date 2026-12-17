//! Production HTTP journeys against isolated provisioned facilities.
//! The owner creates a practitioner and grants access. Appointment, ward,
//! clinical, and discharge requests use the new employee's own login.
mod support;

use axum::response::Response;
use support::*;

const CAPABILITIES: &str = "/api/v2/system/deployment-capabilities";

const STAFF_EMAIL: &str = "synthetic.clinician@hms.local";

struct Employee {
    id: Uuid,
    practitioner: Uuid,
    password: String,
}

impl Employee {
    async fn login<'a>(&self, app: &'a TestApp) -> Session<'a> {
        let (token, _, _) = login_with_password(app.clone(), STAFF_EMAIL, &self.password).await;
        let session = Session { app, token };
        let account = session.get("employee access", "/api/v2/auth/me").await;
        assert!(uuid(&account["id"]) == self.id);
        let permissions = account["permissions"].as_array().unwrap();
        assert!(!permissions.contains(&json!("admin.staff.manage")));
        assert!(!permissions.contains(&json!("admin.authority.manage")));
        assert!(permissions.contains(&json!("clinical_documentation.manage")));
        assert!(account["patient_visibility"]
            .as_array()
            .unwrap()
            .contains(&json!("full_clinical")));
        let features = account["features"].as_array().unwrap();
        assert!(features.contains(&json!("encounters")));
        assert!(!features.contains(&json!("emergency")));
        session.get("employee capabilities", CAPABILITIES).await;
        session
    }
}

fn uuid(value: &Value) -> Uuid {
    value
        .as_str()
        .and_then(|s| s.parse().ok())
        .expect("UUID in response")
}

async fn data(step: &str, response: Response) -> Value {
    let status = response.status();
    let mut body = json_body(response).await;
    // Keep credentials, paths, IDs, and clinical fields out of failure reports.
    assert_eq!(
        status,
        StatusCode::OK,
        "{step} failed ({})",
        body["error"]["code"].as_str().unwrap_or("unknown error")
    );
    body["data"].take()
}

struct Session<'a> {
    app: &'a TestApp,
    token: String,
}

impl Session<'_> {
    async fn request(
        &self,
        method: Method,
        path: impl AsRef<str>,
        payload: Option<Value>,
    ) -> Response {
        let mut request = Request::builder()
            .method(method)
            .uri(path.as_ref())
            .header(AUTHORIZATION, format!("Bearer {}", self.token));
        let body = match payload {
            Some(value) => {
                request = request.header("content-type", "application/json");
                Body::from(value.to_string())
            }
            None => Body::empty(),
        };
        self.app
            .clone()
            .oneshot(request.body(body).unwrap())
            .await
            .unwrap()
    }

    async fn get(&self, step: &str, path: impl AsRef<str>) -> Value {
        data(step, self.request(Method::GET, path, None).await).await
    }

    async fn post(&self, step: &str, path: impl AsRef<str>, payload: Value) -> Value {
        data(step, self.request(Method::POST, path, Some(payload)).await).await
    }

    async fn action(&self, path: impl AsRef<str>) -> Response {
        self.request(Method::POST, path, None).await
    }

    async fn expect_no_ward_access(&self) {
        let response = self
            .request(Method::GET, "/api/v2/wards?limit=1", None)
            .await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }

    async fn grant(&self, user: Uuid, codes: &[(&str, &str)]) {
        for &(permission, feature) in codes {
            let mut assignment = json!({
                "grantee_user_id": user,
                "permission_code": permission,
                "scope_type": "facility",
                "scope_id": null,
                "reason_code": "synthetic_staff_assignment",
                "service_features": [feature]
            });
            match permission {
                "patient.demographics.view" => {
                    assignment["patient_visibility"] = json!("demographics")
                }
                "clinical_documentation.view" => {
                    assignment["patient_visibility"] = json!("full_clinical")
                }
                _ => (),
            }
            self.post(
                permission,
                "/api/v2/admin/permission-assignments",
                assignment,
            )
            .await;
        }
    }

    async fn grant_clinical_access(&self, user: Uuid) {
        self.post(
            "staff capabilities",
            "/api/v2/admin/permission-assignments",
            json!({
                "grantee_user_id": user, "permission_code": "system.deployment_capabilities.view",
                "scope_type": "facility", "reason_code": "synthetic_staff_assignment"
            }),
        )
        .await;
        self.grant(
            user,
            &[
                ("patient.demographics.view", "patients"),
                ("patient.create", "patients"),
                ("encounter.view", "encounters"),
                ("encounter.manage", "encounters"),
                ("clinical_documentation.view", "encounters"),
                ("clinical_documentation.manage", "encounters"),
            ],
        )
        .await;
    }

    async fn register(&self) -> Uuid {
        // A second patient makes an unfiltered identity search fail this test.
        self.post(
            "register unrelated patient",
            "/api/v2/patients",
            json!({
                "first_name": "Unrelated", "last_name": "Control",
                "date_of_birth": "1984-08-17", "sex": "male"
            }),
        )
        .await;
        let record = self
            .post(
                "register patient",
                "/api/v2/patients",
                json!({
                    "first_name": "Synthetic", "last_name": "Journeytest",
                    "date_of_birth": "1992-04-12", "sex": "female"
                }),
            )
            .await;
        assert_eq!(record["record_status"], "registered");
        let patient = uuid(&record["id"]);
        let code = record["patient_code"]
            .as_str()
            .expect("registered patient has a code");
        let lookup = self
            .post(
                "look up registered patient by code",
                "/api/v2/patients/identity/lookup",
                json!({"patient_code": code}),
            )
            .await;
        let candidates = lookup["candidates"]
            .as_array()
            .expect("identity candidates");
        assert_eq!(
            candidates.len(),
            1,
            "code lookup must identify just the new patient"
        );
        assert!(uuid(&candidates[0]["patient_id"]) == patient);
        patient
    }

    async fn encounter(&self, patient: Uuid, kind: &str, visit: Option<Uuid>) -> Uuid {
        let result = self
            .post(
                "start encounter",
                "/api/v2/encounters",
                json!({
                    "patient_id": patient, "encounter_type": kind, "visit_id": visit
                }),
            )
            .await;
        assert_eq!(result["status"], "in_progress");
        uuid(&result["id"])
    }

    async fn close_encounter(&self, encounter: Uuid) {
        let response = self
            .action(format!("/api/v2/encounters/{encounter}/complete"))
            .await;
        let completed = data("complete encounter", response).await;
        assert_eq!(completed["status"], "completed");
    }

    async fn document(&self, patient: Uuid, encounter: Uuid, revision: Option<Uuid>) -> Uuid {
        let path = format!("/api/v2/patients/{patient}/clinical/notes/record");
        let payload = json!({
            "client_request_id": Uuid::new_v4(), "encounter_id": encounter,
            "template_revision_id": revision, "note_type": "doctor_note",
            "title": if revision.is_some() { "Discharge summary" } else { "Consultation" },
            "body": "Synthetic clinical review"
        });
        let saved = self
            .post("document encounter", &path, payload.clone())
            .await;
        let note = uuid(&saved["note"]["id"]);
        assert_eq!(saved["replayed"], false);
        let retry = self.post("retry note", &path, payload).await;
        assert_eq!(retry["replayed"], true);
        assert!(uuid(&retry["note"]["id"]) == note);
        let read = self
            .get("read note", format!("/api/v2/clinical/notes/{note}"))
            .await;
        assert!(uuid(&read["patient_id"]) == patient);
        assert!(uuid(&read["encounter_id"]) == encounter);
        assert!(uuid(&read["author_user_id"]) == access_claims(&self.token).sub);
        assert!(read["body"] == "Synthetic clinical review");
        note
    }
}

async fn clinic() -> TestApp {
    let database = Arc::new(hms_db::test_support::TestDatabase::create().unwrap());
    let mut config = Config::for_tests_with_database_url(database.database_url().to_owned());
    config.deployment_profile = DeploymentProfile::Clinic;
    app_with_config(config, database).await
}

async fn setup(app: &TestApp) -> (Session<'_>, Employee) {
    enroll_owner_test_passkey(app).await;
    let (token, _, _) = login(app.clone(), "owner@hms.local").await;
    let owner = Session { app, token };
    let staff = owner
        .post(
            "create practitioner",
            "/api/v2/admin/staff",
            json!({
                "email": STAFF_EMAIL, "display_name": "Synthetic Clinician",
                "department": "Clinical", "position": "Medical Officer", "hire_date": "2024-01-01",
                "practitioner_profile": {
                    "license_number": "SYN-CLINICIAN-1",
                    "specialization": "General", "qualification": "Synthetic"
                }
            }),
        )
        .await;
    let id = uuid(&staff["user_id"]);
    let practitioner = uuid(&staff["practitioner_profile"]["id"]);
    let setup = app
        .state()
        .latest_test_account_setup_delivery(id, AccountSetupDeliveryPurpose::StaffAccountSetup)
        .expect("isolated account setup sink receives the invitation");
    let password = format!("Synthetic7!{}", Uuid::new_v4().simple());
    let response = fixture_json_post(
        app,
        None,
        "/api/v2/auth/password-reset/complete",
        json!({"token": setup.token, "new_password": password}),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    (
        owner,
        Employee {
            id,
            practitioner,
            password,
        },
    )
}

#[tokio::test]
async fn clinic_registration_consultation_and_checkout() {
    let app = clinic().await;
    let (owner, employee) = setup(&app).await;
    let capabilities = owner.get("clinic capabilities", CAPABILITIES).await;
    assert_eq!(capabilities["deployment_profile"], "clinic");
    for feature in ["wards", "admissions", "nursing", "emergency"] {
        assert_eq!(capabilities["features"][feature], false, "{feature}");
    }
    owner.expect_no_ward_access().await;
    owner.grant_clinical_access(employee.id).await;
    owner
        .grant(
            employee.id,
            &[
                ("appointment.view", "appointments"),
                ("appointment.manage", "appointments"),
            ],
        )
        .await;
    let staff = employee.login(&app).await;
    staff.expect_no_ward_access().await;
    let patient = staff.register().await;
    let clinics = staff.get("list clinics", "/api/v2/clinics?limit=1").await;
    let clinic = uuid(&clinics[0]["id"]);
    let intake =
        json!({"patient_id": patient, "clinic_id": clinic, "idempotency_key": Uuid::new_v4()});
    let path = "/api/v2/care-areas/outpatient/intake";
    let accepted = staff.post("walk-in", path, intake.clone()).await;
    let visit = uuid(&accepted["visit"]["id"]);
    assert_eq!(accepted["visit"]["status"], "waiting");
    let retry = staff.post("retry walk-in", path, intake).await;
    assert!(uuid(&retry["visit"]["id"]) == visit);
    for (action, status) in [
        ("call", "called"),
        ("start-consultation", "in_consultation"),
    ] {
        let result = data(
            action,
            staff
                .action(format!("/api/v2/visits/{visit}/{action}"))
                .await,
        )
        .await;
        assert_eq!(result["status"], status);
    }
    let encounter = staff.encounter(patient, "outpatient", Some(visit)).await;
    let attached = staff
        .get(
            "visit after consultation",
            format!("/api/v2/visits/{visit}"),
        )
        .await;
    assert!(uuid(&attached["encounter_id"]) == encounter);
    staff.document(patient, encounter, None).await;
    staff.close_encounter(encounter).await;
    for (action, status) in [
        ("ready-checkout", "ready_checkout"),
        ("checkout", "checked_out"),
    ] {
        let result = data(
            action,
            staff
                .action(format!("/api/v2/visits/{visit}/{action}"))
                .await,
        )
        .await;
        assert_eq!(result["status"], status);
    }
    let contexts = staff
        .get(
            "contexts after checkout",
            format!("/api/v2/patients/{patient}/current-contexts"),
        )
        .await;
    assert!(contexts["outpatient"].as_array().unwrap().is_empty());
    let record = staff
        .get(
            "record after checkout",
            format!("/api/v2/patients/{patient}"),
        )
        .await;
    assert_eq!(record["record_status"], "registered");
}

#[tokio::test]
async fn hospital_registration_admission_and_discharge() {
    let app = app().await;
    let (owner, employee) = setup(&app).await;
    let capabilities = owner.get("hospital capabilities", CAPABILITIES).await;
    assert_eq!(capabilities["deployment_profile"], "hospital");
    for feature in ["wards", "admissions", "nursing", "emergency"] {
        assert_eq!(capabilities["features"][feature], true, "{feature}");
    }
    inpatient(&owner, &employee).await;
}

#[tokio::test]
async fn clinic_adds_inpatient_care_without_opening_emergency_or_granting_staff_access() {
    let app = clinic().await;
    let (owner, employee) = setup(&app).await;
    owner.expect_no_ward_access().await;
    data(
        "enable admissions",
        owner
            .request(
                Method::PATCH,
                "/api/v2/admin/features/admissions",
                Some(json!({"enabled": true})),
            )
            .await,
    )
    .await;
    let capabilities = owner.get("upgraded clinic", CAPABILITIES).await;
    assert_eq!(capabilities["deployment_profile"], "clinic");
    for feature in ["wards", "admissions", "nursing"] {
        assert_eq!(capabilities["features"][feature], true, "{feature}");
    }
    assert_eq!(capabilities["features"]["emergency"], false);
    inpatient(&owner, &employee).await;
}

async fn inpatient(owner: &Session<'_>, employee: &Employee) {
    owner.grant_clinical_access(employee.id).await;
    employee
        .login(owner.app)
        .await
        .expect_no_ward_access()
        .await;
    owner
        .grant(
            employee.id,
            &[
                ("ward.view", "wards"),
                ("ward.manage_beds", "wards"),
                ("admission.manage", "admissions"),
                ("nursing.task.manage", "nursing"),
            ],
        )
        .await;
    let staff = employee.login(owner.app).await;
    let ward = staff
        .post(
            "create ward",
            "/api/v2/wards",
            json!({"code": "SYN-WARD", "name": "Synthetic ward"}),
        )
        .await;
    assert_eq!(ward["active_bed_count"], 0);
    let ward = uuid(&ward["id"]);
    let bed = staff
        .post(
            "create bed",
            format!("/api/v2/wards/{ward}/beds"),
            json!({"bed_code": "SYN-01", "section_id": null}),
        )
        .await;
    assert_eq!(bed["status"], "available");
    let bed = uuid(&bed["id"]);
    let choices = owner
        .get("staff ward options", "/api/v2/admin/staff/ward-options")
        .await;
    let selected = choices
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["code"] == "SYN-WARD")
        .expect("newly configured ward available to the assigning administrator");
    let selected_id = uuid(&selected["id"]);
    assert!(selected_id == ward);
    owner
        .post(
            "assign ward staff",
            "/api/v2/wards/staff-assignments",
            json!({"ward_id": selected_id, "practitioner_id": employee.practitioner,
               "role_code": "staff_nurse", "is_primary": true}),
        )
        .await;
    let board = staff
        .get("staff ward access", "/api/v2/wards/my-board-context")
        .await;
    assert!(board["assigned_wards"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| uuid(&row["ward_id"]) == ward));
    let patient = staff.register().await;
    let encounter = staff.encounter(patient, "inpatient", None).await;
    let intake = staff
        .post(
            "inpatient intake",
            "/api/v2/care-areas/inpatient/intake",
            json!({
                "patient_id": patient, "ward_id": ward,
                "encounter_id": encounter, "idempotency_key": Uuid::new_v4()
            }),
        )
        .await;
    assert_eq!(intake["admission_case"]["status"], "ready_for_activation");
    let admission = uuid(&intake["admission_case"]["id"]);
    let path = format!("/api/v2/admissions/cases/{admission}");
    staff
        .post(
            "reserve bed",
            format!("{path}/reserve-bed"),
            json!({"bed_id": bed}),
        )
        .await;
    let active = data(
        "activate admission",
        staff.action(format!("{path}/activate")).await,
    )
    .await;
    assert_eq!(active["status"], "admitted");
    assert!(uuid(&active["encounter_id"]) == encounter);
    let census = format!("/api/v2/wards/board?ward_id={ward}&limit=10");
    let board = staff.get("ward census", &census).await;
    assert_eq!(board.as_array().unwrap().len(), 1);
    assert!(uuid(&board[0]["admission_id"]) == admission);
    assert!(uuid(&board[0]["patient_id"]) == patient);
    assert!(uuid(&board[0]["bed_id"]) == bed);

    let blocked = staff
        .action(format!("/api/v2/encounters/{encounter}/complete"))
        .await;
    assert_eq!(blocked.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(blocked).await["error"]["code"],
        "encounter_admission_workflow_required"
    );
    discharge(&staff, admission, ward, patient, encounter).await;
    staff.close_encounter(encounter).await;

    let contexts = staff
        .get(
            "contexts after discharge",
            format!("/api/v2/patients/{patient}/current-contexts"),
        )
        .await;
    assert!(contexts["inpatient"].as_array().unwrap().is_empty());

    let case = staff.get("discharged admission", path).await;
    assert_eq!(case["status"], "discharged");
    let bed = staff
        .get("released bed", format!("/api/v2/wards/beds/{bed}"))
        .await;
    assert_eq!(bed["status"], "cleaning");
    let board = staff.get("ward census after release", census).await;
    assert!(board.as_array().unwrap().is_empty());
}

async fn discharge(
    staff: &Session<'_>,
    admission: Uuid,
    ward: Uuid,
    patient: Uuid,
    encounter: Uuid,
) {
    let case = staff
        .post(
            "request discharge",
            "/api/v2/discharges",
            json!({"admission_case_id": admission}),
        )
        .await;
    let discharge = uuid(&case["id"]);
    let path = format!("/api/v2/discharges/{discharge}");
    let blocked = staff.action(format!("{path}/complete")).await;
    assert_eq!(blocked.status(), StatusCode::CONFLICT);
    assert_eq!(
        json_body(blocked).await["error"]["code"],
        "discharge_blockers_open"
    );

    let template = staff
        .post(
            "record summary template",
            "/api/v2/clinical/note-templates/record",
            json!({
                "client_request_id": Uuid::new_v4(),
                "title": "Discharge summary", "note_type": "doctor_note",
                "is_active": true, "visibility": "private",
                "body_template": "Synthetic discharge summary template"
            }),
        )
        .await;
    let revision = uuid(&template["template"]["current_revision_id"]);
    let note = staff.document(patient, encounter, Some(revision)).await;
    let summary = staff
        .post(
            "submit medical summary",
            format!("{path}/medical-summary"),
            json!({
                "client_request_id": Uuid::new_v4(), "note_id": note,
                "expected_template_revision_id": revision, "expected_version": 1
            }),
        )
        .await;
    assert_eq!(summary["note_version"], 1);
    staff
        .post(
            "nursing release",
            format!("{path}/nursing-release"),
            json!({
                "education": "Synthetic education", "instructions": "Synthetic instructions",
                "expected_ward_id": ward
            }),
        )
        .await;
    let completed = data(
        "complete discharge",
        staff.action(format!("{path}/complete")).await,
    )
    .await;
    assert_eq!(completed["status"], "completed");
}
