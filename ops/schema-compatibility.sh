#!/usr/bin/env sh
# Sourced by deploy/installer. No credentials or database identity are emitted.
HMS_TREATMENT_SCHEMA_EPOCH=202610170023
HMS_REFERRAL_RESPONSE_SCHEMA_EPOCH=202610170024
HMS_ADMISSION_MOVE_SCHEMA_EPOCH=202610170025
HMS_REFERRAL_CONSULTATION_SCHEMA_EPOCH=202610170026
HMS_ORGANIZATION_UNIT_SCHEMA_EPOCH=202610170027
HMS_STORAGE_LOCATION_SCHEMA_EPOCH=202610170028
HMS_APPOINTMENT_TYPE_SCHEMA_EPOCH=202610180029
HMS_INVENTORY_ITEM_SCHEMA_EPOCH=202610300030
HMS_INVENTORY_CATEGORY_SCHEMA_EPOCH=202610310031
HMS_INVENTORY_SUPPLIER_SCHEMA_EPOCH=202611020032
HMS_LABORATORY_CATALOG_SCHEMA_EPOCH=202611030033
HMS_LABORATORY_ORDERED_DEFINITION_SCHEMA_EPOCH=202611040034
HMS_LABORATORY_TEST_DEFINITIONS_SCHEMA_EPOCH=202611050035
HMS_STOCK_TRANSFER_CUSTODY_SCHEMA_EPOCH=202612100036
HMS_CLINICAL_NOTE_TEMPLATE_GOVERNANCE_SCHEMA_EPOCH=202612100042
HMS_CONTROLLED_STOCK_RECONCILIATION_SCHEMA_EPOCH=202612100043
HMS_DEPARTMENT_ROSTER_TEAMS_SCHEMA_EPOCH=202612100053
HMS_EFFECTIVE_SERVICE_PRICE_SCHEMA_EPOCH=202612100054
HMS_STOCK_TRANSFER_EXCEPTIONS_SCHEMA_EPOCH=202612100055
HMS_DEPARTMENT_ROSTER_DRAFT_SUPERSESSION_SCHEMA_EPOCH=202612100057
HMS_CASH_SESSION_MOVEMENTS_SCHEMA_EPOCH=202612100058
HMS_LABORATORY_SPECIMEN_REJECTIONS_SCHEMA_EPOCH=202612100059
HMS_MEDICAL_DISCHARGE_SUMMARY_SUBMISSIONS_SCHEMA_EPOCH=202612100060
HMS_PUBLISHED_TEAM_ROSTER_AMENDMENTS_SCHEMA_EPOCH=202612100061
HMS_ADMISSION_PRIMARY_TEAMS_SCHEMA_EPOCH=202612100062
HMS_LABORATORY_CATALOG_VALUES_SCHEMA_EPOCH=202612100063
HMS_INSURANCE_RECORD_LIFECYCLE_SCHEMA_EPOCH=202612100064
HMS_AUDIT_EXPORTS_SCHEMA_EPOCH=202612100065
HMS_APPOINTMENT_SERIES_SCHEDULES_SCHEMA_EPOCH=202612100066
HMS_LABORATORY_ORDER_PANEL_PROVENANCE_SCHEMA_EPOCH=202612100067
HMS_INVENTORY_PARTIAL_PURCHASE_DELIVERIES_SCHEMA_EPOCH=202612100068
HMS_BILLING_CATALOG_METADATA_SCHEMA_EPOCH=202612100069
HMS_PATIENT_CONTACT_DETAILS_SCHEMA_EPOCH=202612100070
HMS_AUDIT_EXPORT_EXPIRY_CLEANUP_SCHEMA_EPOCH=202612100071
HMS_PATIENT_CONSENT_COMMANDS_SCHEMA_EPOCH=202612100072
HMS_CONFIGURED_CHART_DISCONTINUATION_REASON_SCHEMA_EPOCH=202612100073
HMS_PAYMENT_COMMAND_IDENTITY_SCHEMA_EPOCH=202612100074
HMS_DISCHARGE_CANCELLATION_EVIDENCE_SCHEMA_EPOCH=202612100075
HMS_REFERRAL_DESTINATIONS_SCHEMA_EPOCH=202612100076
HMS_DISCHARGE_BILLING_REVIEW_SCHEMA_EPOCH=202612110077
HMS_REALTIME_NOTIFICATIONS_SCHEMA_EPOCH=202612160078
HMS_PASSWORD_WITNESS_SCHEMA_EPOCH=202612170081
HMS_SERVICE_WRITE_GUARDS_SCHEMA_EPOCH=202612170082
HMS_STAFF_SERVICE_ASSIGNMENTS_SCHEMA_EPOCH=202612170083

hms_valid_schema_epoch() {
  case "$1" in
    ''|*[!0-9]*) return 1 ;;
  esac
  [ "${#1}" -le 14 ]
}

hms_runtime_schema_epoch() {
  compatibility_file="$1/ops/compose-v2/runtime-schema-epoch"
  if [ ! -f "$compatibility_file" ]; then
    printf '0\n'
    return 0
  fi
  compatible_epoch="$(cat "$compatibility_file")" || return 1
  if ! hms_valid_schema_epoch "$compatible_epoch"; then
    printf 'Runtime schema compatibility declaration is invalid.\n' >&2
    return 1
  fi
  case "$compatible_epoch" in
    0|202610170023|202610170024|202610170025|202610170026|202610170027|202610170028|202610180029|202610300030|202610310031|202611020032|202611030033|202611040034|202611050035|202612100036|202612100042|202612100043|202612100053|202612100054|202612100055|202612100057|202612100058|202612100059|202612100060|202612100061|202612100062|202612100063|202612100064|202612100065|202612100066|202612100067|202612100068|202612100069|202612100070|202612100071|202612100072|202612100073|202612100074|202612100075|202612100076|202612110077|202612160078|202612170081|202612170082|202612170083) ;;
    *) printf 'Runtime schema compatibility declaration is unknown.\n' >&2; return 1 ;;
  esac
  printf '%s\n' "$compatible_epoch"
}

hms_validate_database_epoch() {
  # A new breaking migration must extend the explicit registry and this reader.
  case "$1" in
    0|202610170023|202610170024|202610170025|202610170026|202610170027|202610170028|202610180029|202610300030|202610310031|202611020032|202611030033|202611040034|202611050035|202612100036|202612100042|202612100043|202612100053|202612100054|202612100055|202612100057|202612100058|202612100059|202612100060|202612100061|202612100062|202612100063|202612100064|202612100065|202612100066|202612100067|202612100068|202612100069|202612100070|202612100071|202612100072|202612100073|202612100074|202612100075|202612100076|202612110077|202612160078|202612170081|202612170082|202612170083) return 0 ;;
    *) printf 'Database schema compatibility could not be confirmed.\n' >&2; return 1 ;;
  esac
}

hms_validate_schema_fence() {
  if [ -e "$1" ]; then
    [ -f "$1" ] || return 1
    existing_fence="$(cat "$1")" || return 1
    hms_validate_database_epoch "$existing_fence" || return 1
  fi
}

hms_candidate_breaking_epoch() {
  declared_epoch="$(hms_runtime_schema_epoch "$1")" || return 1
  candidate_epoch="$(hms_candidate_breaking_epoch_through_043 "$1" "$declared_epoch")" || return 1
  predecessor_epoch="$HMS_CONTROLLED_STOCK_RECONCILIATION_SCHEMA_EPOCH"
  for candidate_migration in \
    "${HMS_DEPARTMENT_ROSTER_TEAMS_SCHEMA_EPOCH}_department_roster_teams.sql" \
    "${HMS_EFFECTIVE_SERVICE_PRICE_SCHEMA_EPOCH}_effective_service_price_versions.sql" \
    "${HMS_STOCK_TRANSFER_EXCEPTIONS_SCHEMA_EPOCH}_stock_transfer_exceptions.sql" \
    "${HMS_DEPARTMENT_ROSTER_DRAFT_SUPERSESSION_SCHEMA_EPOCH}_department_roster_draft_supersession.sql" \
    "${HMS_CASH_SESSION_MOVEMENTS_SCHEMA_EPOCH}_cash_session_movements.sql" \
    "${HMS_LABORATORY_SPECIMEN_REJECTIONS_SCHEMA_EPOCH}_laboratory_specimen_rejections.sql" \
    "${HMS_MEDICAL_DISCHARGE_SUMMARY_SUBMISSIONS_SCHEMA_EPOCH}_medical_discharge_summary_submissions.sql" \
    "${HMS_PUBLISHED_TEAM_ROSTER_AMENDMENTS_SCHEMA_EPOCH}_published_team_roster_amendments.sql" \
    "${HMS_ADMISSION_PRIMARY_TEAMS_SCHEMA_EPOCH}_admission_primary_teams.sql" \
    "${HMS_LABORATORY_CATALOG_VALUES_SCHEMA_EPOCH}_laboratory_catalog_values.sql" \
    "${HMS_INSURANCE_RECORD_LIFECYCLE_SCHEMA_EPOCH}_insurance_record_lifecycle.sql" \
    "${HMS_AUDIT_EXPORTS_SCHEMA_EPOCH}_audit_exports.sql" \
    "${HMS_APPOINTMENT_SERIES_SCHEDULES_SCHEMA_EPOCH}_appointment_series_schedules.sql" \
    "${HMS_LABORATORY_ORDER_PANEL_PROVENANCE_SCHEMA_EPOCH}_laboratory_order_panel_provenance.sql" \
    "${HMS_INVENTORY_PARTIAL_PURCHASE_DELIVERIES_SCHEMA_EPOCH}_inventory_partial_purchase_deliveries.sql" \
    "${HMS_BILLING_CATALOG_METADATA_SCHEMA_EPOCH}_billing_catalog_metadata.sql" \
    "${HMS_PATIENT_CONTACT_DETAILS_SCHEMA_EPOCH}_patient_contact_details.sql" \
    "${HMS_AUDIT_EXPORT_EXPIRY_CLEANUP_SCHEMA_EPOCH}_audit_export_expiry_cleanup.sql" \
    "${HMS_PATIENT_CONSENT_COMMANDS_SCHEMA_EPOCH}_patient_consent_commands.sql" \
    "${HMS_CONFIGURED_CHART_DISCONTINUATION_REASON_SCHEMA_EPOCH}_configured_chart_discontinuation_reason.sql" \
    "${HMS_PAYMENT_COMMAND_IDENTITY_SCHEMA_EPOCH}_payment_command_identity.sql" \
    "${HMS_DISCHARGE_CANCELLATION_EVIDENCE_SCHEMA_EPOCH}_discharge_cancellation_evidence.sql" \
    "${HMS_REFERRAL_DESTINATIONS_SCHEMA_EPOCH}_referral_destinations.sql" \
    "${HMS_DISCHARGE_BILLING_REVIEW_SCHEMA_EPOCH}_discharge_billing_review.sql" \
    "${HMS_REALTIME_NOTIFICATIONS_SCHEMA_EPOCH}_realtime_projection_notifications.sql" \
    "${HMS_PASSWORD_WITNESS_SCHEMA_EPOCH}_reconciliation_witness.sql" \
    "${HMS_SERVICE_WRITE_GUARDS_SCHEMA_EPOCH}_service_write_guards.sql" \
    "${HMS_STAFF_SERVICE_ASSIGNMENTS_SCHEMA_EPOCH}_staff_service_assignments.sql"
  do
    migration_epoch="${candidate_migration%%_*}"
    if [ -f "$1/backend-rs/migrations/$candidate_migration" ]; then
      if [ "$candidate_epoch" != "$predecessor_epoch" ]; then
        printf 'Candidate release is missing its required breaking migration.\n' >&2
        return 1
      fi
      if [ "$migration_epoch" = "$HMS_DEPARTMENT_ROSTER_TEAMS_SCHEMA_EPOCH" ]; then
        hms_require_roster_team_prerequisites "$1" || return 1
      fi
      if [ "$migration_epoch" = "$HMS_DEPARTMENT_ROSTER_DRAFT_SUPERSESSION_SCHEMA_EPOCH" ] &&
         [ ! -f "$1/backend-rs/migrations/202612100056_laboratory_order_clinical_notes.sql" ]; then
        printf 'Candidate release is missing its required migration prerequisites.\n' >&2
        return 1
      fi
      candidate_epoch="$migration_epoch"
    elif [ "$declared_epoch" = "$migration_epoch" ]; then
      printf 'Candidate release is missing its required breaking migration.\n' >&2
      return 1
    fi
    predecessor_epoch="$migration_epoch"
  done
  printf '%s\n' "$candidate_epoch"
}

hms_require_roster_team_prerequisites() {
  for required_migration in \
    202612100044_triage_clinic_handoffs.sql \
    202612100045_cash_session_reviews.sql \
    202612100046_referral_schedule_commands.sql \
    202612100047_pharmacy_fulfillment_issue_lots.sql \
    202612100048_standing_stock_scheduler.sql \
    202612100049_laboratory_panel_membership.sql \
    202612100050_discharge_prescription_supply.sql \
    202612100051_inventory_procurement_receiving.sql \
    202612100052_laboratory_panel_definitions.sql
  do
    if [ ! -f "$1/backend-rs/migrations/$required_migration" ]; then
      printf 'Candidate release is missing its required migration prerequisites.\n' >&2
      return 1
    fi
  done
}

hms_candidate_breaking_epoch_through_043() {
  declared_epoch="$2"
  if [ -f "$1/backend-rs/migrations/202612100043_controlled_stock_reconciliation.sql" ]; then
    predecessor_epoch="$(hms_candidate_breaking_epoch_through_042 "$1" "$declared_epoch")" || return 1
    if [ "$predecessor_epoch" != "$HMS_CLINICAL_NOTE_TEMPLATE_GOVERNANCE_SCHEMA_EPOCH" ]; then
      printf 'Candidate release is missing its required breaking migration.\n' >&2
      return 1
    fi
    printf '%s\n' "$HMS_CONTROLLED_STOCK_RECONCILIATION_SCHEMA_EPOCH"
  elif [ "$declared_epoch" = "$HMS_CONTROLLED_STOCK_RECONCILIATION_SCHEMA_EPOCH" ]; then
    printf 'Candidate release is missing its required breaking migration.\n' >&2
    return 1
  else
    hms_candidate_breaking_epoch_through_042 "$1" "$declared_epoch"
  fi
}

hms_candidate_breaking_epoch_through_042() {
  declared_epoch="$2"
  if [ -f "$1/backend-rs/migrations/202612100042_clinical_note_template_governance.sql" ]; then
    predecessor_epoch="$(hms_candidate_breaking_epoch_through_036 "$1" "$declared_epoch")" || return 1
    if [ "$predecessor_epoch" != "$HMS_STOCK_TRANSFER_CUSTODY_SCHEMA_EPOCH" ] ||
       [ ! -f "$1/backend-rs/migrations/202612100037_department_rosters.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202612100038_nhis_remittance_settlement.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202612100039_outpatient_handovers.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202612100040_configured_charts.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202612100041_admission_advisory_inbox.sql" ]; then
      printf 'Candidate release is missing its required breaking migration.\n' >&2
      return 1
    fi
    printf '%s\n' "$HMS_CLINICAL_NOTE_TEMPLATE_GOVERNANCE_SCHEMA_EPOCH"
  elif [ "$declared_epoch" = "$HMS_CLINICAL_NOTE_TEMPLATE_GOVERNANCE_SCHEMA_EPOCH" ]; then
    printf 'Candidate release is missing its required breaking migration.\n' >&2
    return 1
  else
    hms_candidate_breaking_epoch_through_036 "$1" "$declared_epoch"
  fi
}

hms_candidate_breaking_epoch_through_036() {
  declared_epoch="$2"
  if [ -f "$1/backend-rs/migrations/202612100036_stock_transfer_custody.sql" ]; then
    predecessor_epoch="$(hms_candidate_breaking_epoch_through_035 "$1" "$declared_epoch")" || return 1
    if [ "$predecessor_epoch" != "$HMS_LABORATORY_TEST_DEFINITIONS_SCHEMA_EPOCH" ]; then
      printf 'Candidate release is missing its required breaking migration.\n' >&2
      return 1
    fi
    printf '%s\n' "$HMS_STOCK_TRANSFER_CUSTODY_SCHEMA_EPOCH"
  elif [ "$declared_epoch" = "$HMS_STOCK_TRANSFER_CUSTODY_SCHEMA_EPOCH" ]; then
    printf 'Candidate release is missing its required breaking migration.\n' >&2
    return 1
  else
    hms_candidate_breaking_epoch_through_035 "$1" "$declared_epoch"
  fi
}

hms_candidate_breaking_epoch_through_035() {
  declared_epoch="$2"
  if [ -f "$1/backend-rs/migrations/202611050035_laboratory_test_definitions.sql" ]; then
    predecessor_epoch="$(hms_candidate_breaking_epoch_through_034 "$1" "$declared_epoch")" || return 1
    if [ "$predecessor_epoch" != "$HMS_LABORATORY_ORDERED_DEFINITION_SCHEMA_EPOCH" ]; then
      printf 'Candidate release is missing its required breaking migration.\n' >&2
      return 1
    fi
    printf '%s\n' "$HMS_LABORATORY_TEST_DEFINITIONS_SCHEMA_EPOCH"
  elif [ "$declared_epoch" = "$HMS_LABORATORY_TEST_DEFINITIONS_SCHEMA_EPOCH" ]; then
    printf 'Candidate release is missing its required breaking migration.\n' >&2
    return 1
  else
    hms_candidate_breaking_epoch_through_034 "$1" "$declared_epoch"
  fi
}

hms_candidate_breaking_epoch_through_034() {
  declared_epoch="$2"
  if [ -f "$1/backend-rs/migrations/202611040034_laboratory_ordered_definition_snapshots.sql" ]; then
    if [ ! -f "$1/backend-rs/migrations/202611030033_laboratory_catalog_governance.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202611020032_inventory_supplier_governance.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610310031_inventory_category_governance.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610300030_inventory_item_governance.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610180029_appointment_type_lifecycle.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170028_storage_location_lifecycle.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170027_organization_unit_lifecycle.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170026_referral_consultation_starts.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170025_admission_moves.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170024_referral_response_records.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170023_treatment_course_windows.sql" ]; then
      printf 'Candidate release is missing its required breaking migration.\n' >&2
      return 1
    fi
    printf '%s\n' "$HMS_LABORATORY_ORDERED_DEFINITION_SCHEMA_EPOCH"
  elif [ "$declared_epoch" = "$HMS_LABORATORY_ORDERED_DEFINITION_SCHEMA_EPOCH" ]; then
    printf 'Candidate release is missing its required breaking migration.\n' >&2
    return 1
  elif [ -f "$1/backend-rs/migrations/202611030033_laboratory_catalog_governance.sql" ]; then
    if [ ! -f "$1/backend-rs/migrations/202611020032_inventory_supplier_governance.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610310031_inventory_category_governance.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610300030_inventory_item_governance.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610180029_appointment_type_lifecycle.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170028_storage_location_lifecycle.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170027_organization_unit_lifecycle.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170026_referral_consultation_starts.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170025_admission_moves.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170024_referral_response_records.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170023_treatment_course_windows.sql" ]; then
      printf 'Candidate release is missing its required breaking migration.\n' >&2
      return 1
    fi
    printf '%s\n' "$HMS_LABORATORY_CATALOG_SCHEMA_EPOCH"
  elif [ "$declared_epoch" = "$HMS_LABORATORY_CATALOG_SCHEMA_EPOCH" ]; then
    printf 'Candidate release is missing its required breaking migration.\n' >&2
    return 1
  elif [ -f "$1/backend-rs/migrations/202611020032_inventory_supplier_governance.sql" ]; then
    if [ ! -f "$1/backend-rs/migrations/202610310031_inventory_category_governance.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610300030_inventory_item_governance.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610180029_appointment_type_lifecycle.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170028_storage_location_lifecycle.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170027_organization_unit_lifecycle.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170026_referral_consultation_starts.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170025_admission_moves.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170024_referral_response_records.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170023_treatment_course_windows.sql" ]; then
      printf 'Candidate release is missing its required breaking migration.\n' >&2
      return 1
    fi
    printf '%s\n' "$HMS_INVENTORY_SUPPLIER_SCHEMA_EPOCH"
  elif [ "$declared_epoch" = "$HMS_INVENTORY_SUPPLIER_SCHEMA_EPOCH" ]; then
    printf 'Candidate release is missing its required breaking migration.\n' >&2
    return 1
  elif [ -f "$1/backend-rs/migrations/202610310031_inventory_category_governance.sql" ]; then
    if [ ! -f "$1/backend-rs/migrations/202610300030_inventory_item_governance.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610180029_appointment_type_lifecycle.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170028_storage_location_lifecycle.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170027_organization_unit_lifecycle.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170026_referral_consultation_starts.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170025_admission_moves.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170024_referral_response_records.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170023_treatment_course_windows.sql" ]; then
      printf 'Candidate release is missing its required breaking migration.\n' >&2
      return 1
    fi
    printf '%s\n' "$HMS_INVENTORY_CATEGORY_SCHEMA_EPOCH"
  elif [ "$declared_epoch" = "$HMS_INVENTORY_CATEGORY_SCHEMA_EPOCH" ]; then
    printf 'Candidate release is missing its required breaking migration.\n' >&2
    return 1
  elif [ -f "$1/backend-rs/migrations/202610300030_inventory_item_governance.sql" ]; then
    if [ ! -f "$1/backend-rs/migrations/202610180029_appointment_type_lifecycle.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170028_storage_location_lifecycle.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170027_organization_unit_lifecycle.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170026_referral_consultation_starts.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170025_admission_moves.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170024_referral_response_records.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170023_treatment_course_windows.sql" ]; then
      printf 'Candidate release is missing its required breaking migration.\n' >&2
      return 1
    fi
    printf '%s\n' "$HMS_INVENTORY_ITEM_SCHEMA_EPOCH"
  elif [ "$declared_epoch" = "$HMS_INVENTORY_ITEM_SCHEMA_EPOCH" ]; then
    printf 'Candidate release is missing its required breaking migration.\n' >&2
    return 1
  elif [ -f "$1/backend-rs/migrations/202610180029_appointment_type_lifecycle.sql" ]; then
    if [ ! -f "$1/backend-rs/migrations/202610170028_storage_location_lifecycle.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170027_organization_unit_lifecycle.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170026_referral_consultation_starts.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170025_admission_moves.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170024_referral_response_records.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170023_treatment_course_windows.sql" ]; then
      printf 'Candidate release is missing its required breaking migration.\n' >&2
      return 1
    fi
    printf '%s\n' "$HMS_APPOINTMENT_TYPE_SCHEMA_EPOCH"
  elif [ "$declared_epoch" = "$HMS_APPOINTMENT_TYPE_SCHEMA_EPOCH" ]; then
    printf 'Candidate release is missing its required breaking migration.\n' >&2
    return 1
  elif [ -f "$1/backend-rs/migrations/202610170028_storage_location_lifecycle.sql" ]; then
    if [ ! -f "$1/backend-rs/migrations/202610170027_organization_unit_lifecycle.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170026_referral_consultation_starts.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170025_admission_moves.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170024_referral_response_records.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170023_treatment_course_windows.sql" ]; then
      printf 'Candidate release is missing its required breaking migration.\n' >&2
      return 1
    fi
    printf '%s\n' "$HMS_STORAGE_LOCATION_SCHEMA_EPOCH"
  elif [ "$declared_epoch" = "$HMS_STORAGE_LOCATION_SCHEMA_EPOCH" ]; then
    printf 'Candidate release is missing its required breaking migration.\n' >&2
    return 1
  elif [ -f "$1/backend-rs/migrations/202610170027_organization_unit_lifecycle.sql" ]; then
    if [ ! -f "$1/backend-rs/migrations/202610170026_referral_consultation_starts.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170025_admission_moves.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170024_referral_response_records.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170023_treatment_course_windows.sql" ]; then
      printf 'Candidate release is missing its required breaking migration.\n' >&2
      return 1
    fi
    printf '%s\n' "$HMS_ORGANIZATION_UNIT_SCHEMA_EPOCH"
  elif [ "$declared_epoch" = "$HMS_ORGANIZATION_UNIT_SCHEMA_EPOCH" ]; then
    printf 'Candidate release is missing its required breaking migration.\n' >&2
    return 1
  elif [ -f "$1/backend-rs/migrations/202610170026_referral_consultation_starts.sql" ]; then
    if [ ! -f "$1/backend-rs/migrations/202610170025_admission_moves.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170024_referral_response_records.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170023_treatment_course_windows.sql" ]; then
      printf 'Candidate release is missing its required breaking migration.\n' >&2
      return 1
    fi
    printf '%s\n' "$HMS_REFERRAL_CONSULTATION_SCHEMA_EPOCH"
  elif [ "$declared_epoch" = "$HMS_REFERRAL_CONSULTATION_SCHEMA_EPOCH" ]; then
    printf 'Candidate release is missing its required breaking migration.\n' >&2
    return 1
  elif [ -f "$1/backend-rs/migrations/202610170025_admission_moves.sql" ]; then
    if [ ! -f "$1/backend-rs/migrations/202610170024_referral_response_records.sql" ] ||
       [ ! -f "$1/backend-rs/migrations/202610170023_treatment_course_windows.sql" ]; then
      printf 'Candidate release is missing its required breaking migration.\n' >&2
      return 1
    fi
    printf '%s\n' "$HMS_ADMISSION_MOVE_SCHEMA_EPOCH"
  elif [ "$declared_epoch" = "$HMS_ADMISSION_MOVE_SCHEMA_EPOCH" ]; then
    printf 'Candidate release is missing its required breaking migration.\n' >&2
    return 1
  elif [ -f "$1/backend-rs/migrations/202610170024_referral_response_records.sql" ]; then
    if [ ! -f "$1/backend-rs/migrations/202610170023_treatment_course_windows.sql" ]; then
      printf 'Candidate release is missing its required breaking migration.\n' >&2
      return 1
    fi
    printf '%s\n' "$HMS_REFERRAL_RESPONSE_SCHEMA_EPOCH"
  elif [ "$declared_epoch" = "$HMS_REFERRAL_RESPONSE_SCHEMA_EPOCH" ]; then
    printf 'Candidate release is missing its required breaking migration.\n' >&2
    return 1
  elif [ -f "$1/backend-rs/migrations/202610170023_treatment_course_windows.sql" ]; then
    printf '%s\n' "$HMS_TREATMENT_SCHEMA_EPOCH"
  else
    if [ "$declared_epoch" = "$HMS_TREATMENT_SCHEMA_EPOCH" ]; then
      printf 'Candidate release is missing its required breaking migration.\n' >&2
      return 1
    fi
    printf '0\n'
  fi
}

hms_stop_migration_oneoffs() {
  migration_project="$1"
  case "$migration_project" in
    ''|*[!a-z0-9_-]*) return 1 ;;
  esac
  migration_ids="$(docker ps -q \
    --filter "label=com.docker.compose.project=$migration_project" \
    --filter 'label=com.docker.compose.service=hms-migrator' \
    --filter 'label=com.docker.compose.oneoff=True' 2>/dev/null)" || return 1
  migration_count=0
  for migration_id in $migration_ids; do
    case "$migration_id" in *[!a-fA-F0-9]*|'') return 1 ;; esac
    case "${#migration_id}" in 12|64) ;; *) return 1 ;; esac
    migration_count=$((migration_count + 1))
    [ "$migration_count" -le 32 ] || return 1
    docker stop --time 60 "$migration_id" >/dev/null 2>&1 || return 1
  done
  remaining_migrations="$(docker ps -q \
    --filter "label=com.docker.compose.project=$migration_project" \
    --filter 'label=com.docker.compose.service=hms-migrator' \
    --filter 'label=com.docker.compose.oneoff=True' 2>/dev/null)" || return 1
  [ -z "$remaining_migrations" ]
}

hms_require_runtime_compatible() {
  runtime_epoch="$(hms_runtime_schema_epoch "$1")" || return 1
  hms_validate_database_epoch "$2" || return 1
  if [ "$runtime_epoch" -lt "$2" ]; then
    printf 'Runtime is incompatible with the committed database schema. Use a reviewed compatible release or an explicitly reviewed database restoration.\n' >&2
    return 1
  fi
}

hms_require_candidate_schema_ready() {
  hms_require_runtime_compatible "$1" "$2" || return 1
  required_epoch="$(hms_candidate_breaking_epoch "$1")" || return 1
  if [ "$2" -lt "$required_epoch" ]; then
    printf 'Database has not reached the required runtime schema; application services remain stopped.\n' >&2
    return 1
  fi
}

hms_record_schema_attempt() {
  fence_file="$1"
  attempt_epoch="$2"
  hms_valid_schema_epoch "$attempt_epoch" || return 1
  if [ -f "$fence_file" ]; then
    prior_epoch="$(cat "$fence_file")" || return 1
    hms_valid_schema_epoch "$prior_epoch" || return 1
    if [ "$prior_epoch" -gt "$attempt_epoch" ]; then
      attempt_epoch="$prior_epoch"
    fi
  fi
  hms_atomic_state_file "$fence_file" "$attempt_epoch"
}

hms_record_deploy_stage() {
  case "$2" in
    pre_quiesce|quiescing) hms_atomic_state_file "$1" "$2" ;;
    *) return 1 ;;
  esac
}

hms_atomic_state_file() {
  python3 - "$1" "$2" <<'PY'
import os
import sys
import tempfile

target, epoch = sys.argv[1:]
temporary = None
try:
    parent = os.path.dirname(os.path.abspath(target))
    descriptor, temporary = tempfile.mkstemp(prefix='.hms-schema-', dir=parent)
    with os.fdopen(descriptor, 'w') as output:
        output.write(epoch + '\n')
        output.flush()
        os.fsync(output.fileno())
    os.replace(temporary, target)
    temporary = None
    directory = os.open(parent, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)
except OSError:
    if temporary is not None:
        try:
            os.unlink(temporary)
        except OSError:
            pass
    sys.exit('Unable to durably record schema compatibility state.')
PY
}
