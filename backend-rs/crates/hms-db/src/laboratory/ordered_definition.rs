//! Fixed SQL fragments shared by current clinical readers. No user SQL is accepted.
//! `ordered_binding` must be the exact optional order/test link, through the local
//! order matching the result's facility AND patient; `lab_tests` is a local fallback.
pub(crate) fn render(sql: &str) -> String {
    let captured = "(ordered_binding.definition_snapshot_state = 'captured' AND ordered_binding.definition_catalog_version > 0 AND isfinite(ordered_binding.definition_captured_at) AND ordered_binding.definition_code IS NOT NULL AND ordered_binding.definition_name IS NOT NULL AND ordered_binding.definition_specimen_type IS NOT NULL)";
    let observed = format!("CASE WHEN {captured} THEN jsonb_build_object('state','captured','catalog_version',ordered_binding.definition_catalog_version::text,'captured_at',ordered_binding.definition_captured_at,'code',ordered_binding.definition_code,'name',ordered_binding.definition_name,'category',ordered_binding.definition_category,'specimen_type',ordered_binding.definition_specimen_type,'result_unit',ordered_binding.definition_result_unit) ELSE jsonb_build_object('state','legacy_unknown','catalog_version',NULL,'captured_at',NULL,'code',NULL,'name',NULL,'category',NULL,'specimen_type',NULL,'result_unit',NULL) END");
    let mut rendered = sql.replace("@ordered_definition@", &observed);
    for (token, column, fallback) in [
        (
            "@definition_name@",
            "name",
            "COALESCE(lab_tests.name, 'Laboratory test')",
        ),
        ("@definition_code@", "code", "COALESCE(lab_tests.code, '')"),
        (
            "@definition_specimen_type@",
            "specimen_type",
            "COALESCE(lab_tests.specimen_type, '')",
        ),
        (
            "@definition_result_unit@",
            "result_unit",
            "lab_tests.result_unit",
        ),
    ] {
        rendered = rendered.replace(
            token,
            &format!(
                "CASE WHEN {captured} THEN ordered_binding.definition_{column} ELSE {fallback} END"
            ),
        );
    }
    rendered
}
