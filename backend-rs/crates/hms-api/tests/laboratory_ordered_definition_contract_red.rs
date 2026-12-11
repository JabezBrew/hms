//! UNCOMPILED/UNRUN proposal. HTTP behavioral RED and wire-shape RED are separate.
mod support;
use support::*;

const NAME: &str = "Synthetic originally ordered HTTP test";
const CATALOG_UNIT: &str = "catalog-unit";
const ENTERED_UNIT: &str = "entered-unit";
struct Fixture {
    app: TestApp,
    actor: Actor,
    patient: Uuid,
    test: Uuid,
    order: Uuid,
    result: Uuid,
}
struct Reads {
    order: Value,
    result: Value,
    startup: Value,
    paged: Value,
}
fn identity(value: &Value) -> Uuid {
    Uuid::parse_str(value.as_str().expect("CONTROL_HTTP_ID_STRING")).expect("CONTROL_HTTP_ID_UUID")
}
async fn ok(response: axum::response::Response) -> Value {
    assert!(
        response.status() == StatusCode::OK,
        "CONTROL_HTTP_SUCCESS_200"
    );
    let body = json_body(response).await;
    assert!(!body["data"].is_null(), "CONTROL_HTTP_DATA_PRESENT");
    body["data"].clone()
}
fn row<'a>(rows: &'a Value, id: Uuid) -> &'a Value {
    let id = id.to_string();
    rows.as_array()
        .expect("CONTROL_HTTP_ARRAY")
        .iter()
        .find(|r| r["id"].as_str() == Some(id.as_str()))
        .expect("CONTROL_HTTP_EXACT_ROW")
}
impl Fixture {
    async fn new() -> Self {
        let app = app().await;
        grant_test_patient_visibility(
            &app,
            Uuid::from_u128(hms_db::provision::OWNER_USER_ID),
            PatientDataVisibility::ClinicalSummary,
        )
        .await;
        // Existing helper performs actual public password/factor lifecycle on a
        // synthetic fixture; no injected bearer or SQL factor/session rows.
        let actor = Actor::login(&app, "owner@hms.local").await;
        let patients = ok(api_get(app.clone(), &actor, "/api/v2/patients?limit=1").await).await;
        let patient = identity(&patients[0]["id"]);
        let test = Uuid::new_v4();
        let pool = app.db_pool().await;
        sqlx::query("INSERT INTO lab_tests(id,facility_id,code,name,specimen_type,result_unit,category)VALUES($1,$2,'S28_HTTP_SOURCE',$3,'serum',$4,NULL)").bind(test).bind(app.state().facility_id()).bind(NAME).bind(CATALOG_UNIT).execute(&pool).await.expect("CONTROL_HTTP_ACTIVE_CURRENT_SOURCE");
        let order = ok(api_post_json(
            app.clone(),
            &actor,
            "/api/v2/laboratory/orders",
            json!({"patient_id":patient,"test_ids":[test],"panel_ids":[],"priority":"routine"}),
        )
        .await)
        .await;
        let order = identity(&order["id"]);
        let specimen = ok(api_post_json(
            app.clone(),
            &actor,
            "/api/v2/laboratory/specimens",
            json!({"order_id":order,"specimen_type":"blood"}),
        )
        .await)
        .await;
        let specimen = identity(&specimen["id"]);
        ok(api_post_json(
            app.clone(),
            &actor,
            format!("/api/v2/laboratory/orders/{order}/collect"),
            json!({}),
        )
        .await)
        .await;
        ok(api_post_json(
            app.clone(),
            &actor,
            format!("/api/v2/laboratory/specimens/{specimen}/receive"),
            json!({}),
        )
        .await)
        .await;
        ok(api_post_json(
            app.clone(),
            &actor,
            format!("/api/v2/laboratory/orders/{order}/start-processing"),
            json!({}),
        )
        .await)
        .await;
        let result=ok(api_post_json(app.clone(),&actor,"/api/v2/laboratory/results",json!({"specimen_id":specimen,"test_id":test,"value":"Synthetic negative","unit":ENTERED_UNIT})).await).await;
        let result = identity(&result["id"]);
        let f = Self {
            app,
            actor,
            patient,
            test,
            order,
            result,
        };
        // Separate successful ordinary startup control; drift observations below
        // use the actual supported filter, not a fabricated cache-clear seam.
        ok(api_get(
            f.app.clone(),
            &f.actor,
            format!("/api/v2/patients/{patient}/chronicle?limit=20"),
        )
        .await)
        .await;
        f
    }
    async fn reads(&self) -> Reads {
        let get = |uri: String| api_get(self.app.clone(), &self.actor, uri);
        let order = ok(get(format!("/api/v2/laboratory/orders/{}", self.order)).await).await;
        let result = ok(get(format!("/api/v2/laboratory/results/{}", self.result)).await).await;
        // entry_type makes chronicle_startup_cacheable false in the real service.
        // This does not claim cross-process or unfiltered-cache invalidation.
        let startup = ok(get(format!(
            "/api/v2/patients/{}/chronicle?entry_type=lab_result&limit=20",
            self.patient
        ))
        .await)
        .await;
        let paged = ok(get(format!(
            "/api/v2/patients/{}/chronicle/timeline?entry_type=lab_result&limit=20",
            self.patient
        ))
        .await)
        .await;
        Reads {
            order,
            result,
            startup,
            paged,
        }
    }
    fn labels<'a>(&self, reads: &'a Reads) -> Vec<(&'static str, &'a str)> {
        let summary = row(&reads.startup["summaries"]["labs"], self.result);
        let startup_timeline = row(&reads.startup["timeline"]["data"], self.result);
        let paged = row(&reads.paged, self.result);
        vec![
            (
                "order_detail",
                reads.order["order_tests"][0]["test"]["name"]
                    .as_str()
                    .expect("CONTROL_HTTP_ORDER_LABEL"),
            ),
            (
                "result_detail",
                reads.result["test_name"]
                    .as_str()
                    .expect("CONTROL_HTTP_RESULT_LABEL"),
            ),
            (
                "startup_labs",
                summary["test_name"]
                    .as_str()
                    .expect("CONTROL_HTTP_SUMMARY_LABEL"),
            ),
            (
                "startup_timeline_title",
                startup_timeline["title"]
                    .as_str()
                    .expect("CONTROL_HTTP_STARTUP_TITLE"),
            ),
            (
                "startup_timeline_data",
                startup_timeline["data"]["test_name"]
                    .as_str()
                    .expect("CONTROL_HTTP_STARTUP_DATA"),
            ),
            (
                "paged_timeline_title",
                paged["title"].as_str().expect("CONTROL_HTTP_PAGED_TITLE"),
            ),
            (
                "paged_timeline_data",
                paged["data"]["test_name"]
                    .as_str()
                    .expect("CONTROL_HTTP_PAGED_DATA"),
            ),
        ]
    }
    async fn original_hash(&self) -> String {
        sqlx::query_scalar("SELECT md5(jsonb_build_object('order',(SELECT to_jsonb(o)FROM lab_orders o WHERE id=$1),'links',(SELECT jsonb_agg(to_jsonb(t)ORDER BY test_id)FROM lab_order_tests t WHERE order_id=$1),'specimens',(SELECT jsonb_agg(to_jsonb(s)ORDER BY id)FROM lab_specimens s WHERE order_id=$1),'results',(SELECT jsonb_agg(to_jsonb(r)ORDER BY id)FROM lab_results r WHERE order_id=$1))::text)").bind(self.order).fetch_one(&self.app.db_pool().await).await.expect("CONTROL_HTTP_ORIGINAL_CLINICAL_HASH")
    }
}

#[tokio::test]
async fn http_recorded_labels_survive_legitimate_current_source_rename() {
    let f = Fixture::new().await;
    let initial = f.reads().await;
    assert!(
        f.labels(&initial).iter().all(|(_, v)| *v == NAME),
        "CONTROL_HTTP_SEVEN_ORIGINAL_LABELS_POSITIVE"
    );
    assert!(
        initial.order["order_tests"][0]["test"]["specimen_type"] == "serum"
            && initial.order["order_tests"][0]["test"]["result_unit"] == CATALOG_UNIT,
        "CONTROL_HTTP_SOURCE_METADATA_POSITIVE"
    );
    let original = f.original_hash().await;
    let pool = f.app.db_pool().await;
    let before: i64 = sqlx::query_scalar("SELECT version FROM lab_tests WHERE id=$1")
        .bind(f.test)
        .fetch_one(&pool)
        .await
        .expect("CONTROL_HTTP_OBSERVED_VERSION");
    let changed=sqlx::query("WITH point AS MATERIALIZED(SELECT clock_timestamp()at)UPDATE lab_tests SET name='Synthetic later current HTTP label',version=version+1,updated_at=point.at,catalog_changed_at=point.at,catalog_changed_by_user_id=NULL FROM point WHERE id=$1 AND facility_id=$2 AND version=$3").bind(f.test).bind(f.app.state().facility_id()).bind(before).execute(&pool).await.expect("CONTROL_HTTP_LEGITIMATE_033_UPDATE");
    assert!(
        changed.rows_affected() == 1,
        "CONTROL_HTTP_EXACT_ONE_OBSERVED_CHANGE"
    );
    let proof:(i64,bool,bool)=sqlx::query_as("SELECT version,updated_at=catalog_changed_at,catalog_changed_by_user_id IS NULL FROM lab_tests WHERE id=$1").bind(f.test).fetch_one(&pool).await.expect("CONTROL_HTTP_TRANSITION_READ");
    assert!(
        proof == (before + 1, true, true),
        "CONTROL_HTTP_SINGLE_DB_CLOCK_UNKNOWN_ACTOR"
    );
    let current = ok(api_get(
        f.app.clone(),
        &f.actor,
        format!("/api/v2/laboratory/test-catalog/{}", f.test),
    )
    .await)
    .await;
    assert!(
        current["name"] == "Synthetic later current HTTP label",
        "CONTROL_HTTP_CURRENT_CATALOG_POSITIVE"
    );
    let after = f.reads().await;
    assert!(
        f.original_hash().await == original,
        "CONTROL_HTTP_ORIGINAL_ROWS_UNCHANGED"
    );
    assert!(
        after.result["unit"] == ENTERED_UNIT
            && after.order["specimens"][0]["specimen_type"] == "blood",
        "CONTROL_HTTP_ENTERED_AND_COLLECTED_FACTS_INDEPENDENT"
    );
    let failed: Vec<&'static str> = f
        .labels(&after)
        .into_iter()
        .filter_map(|(name, value)| (value != NAME).then_some(name))
        .collect();
    assert!(
        failed.is_empty(),
        "RED28_HTTP_BEHAVIOR_LABEL_DRIFT static reader labels only: {failed:?}"
    );
}

#[tokio::test]
async fn http_successful_order_has_closed_eight_field_ordered_definition() {
    let f = Fixture::new().await;
    let reads = f.reads().await;
    assert!(
        reads.order["order_tests"][0]["test"]["name"] == NAME
            && reads.result["unit"] == ENTERED_UNIT,
        "CONTROL_HTTP_WIRE_ACTUAL_200_EXISTING_FIELDS"
    );
    // Missing current-Rust field is its own actual200 wire-shape RED, not proof
    // that the behavioral rename case or later shape assertions executed.
    let object = reads.order["order_tests"][0]["test"]
        .get("ordered_definition")
        .and_then(Value::as_object);
    assert!(
        object.is_some(),
        "RED28_WIRE_200_MISSING_ORDERED_DEFINITION"
    );
    let object = object.expect("ordered definition existence already checked");
    let keys: std::collections::BTreeSet<&str> = object.keys().map(String::as_str).collect();
    let expected: std::collections::BTreeSet<&str> = [
        "state",
        "catalog_version",
        "captured_at",
        "code",
        "name",
        "category",
        "specimen_type",
        "result_unit",
    ]
    .into_iter()
    .collect();
    assert!(keys == expected, "RED28_WIRE_CLOSED_EIGHT_FIELDS");
    assert!(
        object["state"] == "captured"
            && object["name"] == NAME
            && object["code"] == "S28_HTTP_SOURCE"
            && object["category"].is_null()
            && object["specimen_type"] == "serum"
            && object["result_unit"] == CATALOG_UNIT,
        "RED28_WIRE_SERVER_RECORDED_OBSERVATION"
    );
    let version = object["catalog_version"]
        .as_str()
        .and_then(|v| v.parse::<i64>().ok().filter(|n| *n > 0).map(|n| (v, n)));
    assert!(
        version.is_some_and(|(v, n)| v == n.to_string()),
        "RED28_WIRE_EXACT_POSITIVE_DECIMAL_STRING"
    );
    assert!(
        object["captured_at"]
            .as_str()
            .is_some_and(|v| chrono::DateTime::parse_from_rfc3339(v).is_ok()),
        "RED28_WIRE_CAPTURE_CLOCK_PRESENT"
    );
}
