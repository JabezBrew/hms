use axum::http::StatusCode;
use base64::Engine;
use chrono::{DateTime, Datelike, Days, Duration, NaiveDate, Utc};
use hms_db::auth::{AuditBreakGlassChronicleView, EndBreakGlassGrants, StartBreakGlassGrant};
use hms_db::patients::{
    DuplicateOverrideAudit, InvalidCanonicalPatient, NewPatient, NewPatientIdentityLookupSession,
    PatientContextCursor, PatientContextFilters, PatientCursor, PatientIdentityLookupFilters,
    PatientListOrdering, PatientRegistryFilters, PatientUpdate,
};
use hms_domain::auth::{
    BreakGlassGrant, BreakGlassGrantDenialReason, BreakGlassGrantOutcome,
    ClinicalPatientAccessDecision, ClinicalPatientAccessSource, CurrentBreakGlassStatus,
    EndBreakGlassGrantsResponse, StartBreakGlassGrantRequest,
};
use hms_domain::authorization_clock::AuthorizationClock;
use hms_domain::clinical::PatientChronicleSummary;
use hms_domain::deployment::{FeatureKey, PermissionCode};
use hms_domain::patients::{
    CreatePatientRequest, DuplicateReviewDecision, PatientContextListItem, PatientContextListQuery,
    PatientCurrentContexts, PatientDetail, PatientIdentityCandidate, PatientIdentityLookupRequest,
    PatientIdentityLookupResponse, PatientIdentityMatchStrength, PatientListItem, PatientListQuery,
    PatientRecord, PatientRecordStatus, PatientRegistrationValidationRule, Sex,
    UpdatePatientRequest,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as JsonValue};
use sha2::{Digest, Sha256};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::cursor_list;
use crate::error::ApiError;
use crate::response::{list, object, CachedJsonBytes, ListResponse, ObjectResponse, PageInfo};
use crate::state::AppState;

mod contact_details;

const DEFAULT_LIMIT: u8 = 25;
const DEFAULT_CONTEXT_LIMIT: u8 = 10;
const MAX_LIMIT: u8 = 100;
const MAX_PATIENT_REGISTRY_AGE_FILTER: u16 = 130;
const VALIDATION_RULE_LIMIT: u8 = 50;
const CHRONICLE_SUMMARY_LIMIT: i64 = 25;
const CHRONICLE_STARTUP_SUMMARY_LIMIT: i64 = 5;
const CHRONICLE_TIMELINE_DEFAULT_LIMIT: u8 = 20;
const CHRONICLE_TIMELINE_MAX_LIMIT: u8 = 50;
const MAX_BREAK_GLASS_REASON_LEN: usize = 500;
const IDENTITY_LOOKUP_TTL_MINUTES: i64 = 15;
const DEFAULT_IDENTITY_LOOKUP_LIMIT: i64 = 10;
const MAX_IDENTITY_LOOKUP_LIMIT: i64 = 25;
const MAX_IDENTITY_LOOKUP_TEXT_LEN: usize = 128;
const MAX_DUPLICATE_REASON_LEN: usize = 500;

#[derive(Clone, Debug, Deserialize, IntoParams, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct ChronicleTimelineQuery {
    pub cursor: Option<String>,
    pub limit: Option<u8>,
    #[serde(alias = "entry_type", rename = "type")]
    pub entry_type: Option<String>,
    pub search: Option<String>,
    pub encounter_id: Option<Uuid>,
}

#[derive(Clone, Debug, Serialize, ToSchema)]
pub struct PatientChronicleStartup {
    pub access_source: ClinicalPatientAccessSource,
    pub patient: PatientDetail,
    pub generated_at: DateTime<Utc>,
    pub active_context: PatientChronicleActiveContext,
    pub encounters: Vec<PatientChronicleEncounterSummary>,
    pub care_team: Vec<PatientChronicleCareTeamMember>,
    pub summaries: PatientChronicleSummarySlices,
    pub timeline: ListResponse<PatientChronicleTimelineEntry>,
    pub permissions: PatientChronicleActionAvailability,
    pub notes: Vec<hms_domain::clinical::ClinicalNoteListItem>,
    pub prescriptions: Vec<hms_domain::clinical::PrescriptionListItem>,
}

#[derive(Clone, Debug, Serialize, ToSchema)]
pub struct PatientChronicleActiveContext {
    pub encounter: Option<PatientChronicleEncounterSummary>,
    pub admission: Option<PatientChronicleAdmissionSummary>,
}

#[derive(Clone, Debug, Serialize, ToSchema)]
pub struct PatientChronicleEncounterSummary {
    pub id: Uuid,
    pub patient_id: Uuid,
    pub visit_id: Option<Uuid>,
    pub encounter_type: String,
    pub status: String,
    pub started_at: DateTime<Utc>,
    pub ended_at: Option<DateTime<Utc>>,
    pub admission: Option<PatientChronicleAdmissionSummary>,
    pub admission_link_ambiguous: bool,
}

#[derive(Clone, Debug, Serialize, ToSchema)]
pub struct PatientChronicleAdmissionSummary {
    pub admission_id: Uuid,
    pub encounter_id: Option<Uuid>,
    pub placement_revision: i64,
    pub patient_id: Uuid,
    pub ward_id: Uuid,
    pub ward_name: String,
    pub bed_id: Option<Uuid>,
    pub bed_code: Option<String>,
    pub status: String,
    pub admitted_at: Option<DateTime<Utc>>,
    pub discharged_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Serialize, ToSchema)]
pub struct PatientChronicleCareTeamMember {
    pub assignment_id: Uuid,
    pub encounter_id: Uuid,
    pub user_id: Uuid,
    pub display_name: String,
    pub role: String,
    pub is_active: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Serialize, ToSchema)]
pub struct PatientChronicleLabSummary {
    pub investigation_total: i64,
    pub is_critical: bool,
    pub panels: Vec<hms_domain::clinical::ChroniclePanel>,
    pub previous: Vec<hms_domain::clinical::ChronicleLabPoint>,
    pub ordered_definition: hms_domain::laboratory::LabOrderedDefinition,
    pub id: Uuid,
    pub order_id: Uuid,
    pub specimen_id: Uuid,
    pub patient_id: Uuid,
    pub patient_code: String,
    pub test_id: Uuid,
    pub test_name: String,
    pub value: String,
    pub unit: Option<String>,
    pub status: String,
    pub entered_at: DateTime<Utc>,
    pub verified_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Serialize, ToSchema)]
pub struct PatientChronicleSummarySlices {
    pub problems: Vec<hms_domain::clinical::ProblemListItem>,
    pub allergies: Vec<hms_domain::clinical::AllergyListItem>,
    pub medications: Vec<hms_domain::clinical::ChronicleRegimen>,
    pub labs: Vec<PatientChronicleLabSummary>,
    pub vitals: Vec<hms_domain::clinical::ChartEntryListItem>,
}

#[derive(Clone, Debug, Serialize, ToSchema)]
pub struct PatientChronicleTimelineEntry {
    pub id: Uuid,
    pub r#type: String,
    pub occurred_at: DateTime<Utc>,
    pub encounter_id: Option<Uuid>,
    pub title: String,
    pub summary: Option<String>,
    pub data: JsonValue,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, ToSchema)]
pub struct PatientChronicleActionAvailability {
    pub can_view_chronicle: bool,
    pub can_view_full_clinical: bool,
    pub can_add_note: bool,
    pub can_record_vitals: bool,
    pub can_prescribe: bool,
    pub can_order_labs: bool,
    pub can_manage_admission: bool,
    pub can_request_break_glass: bool,
    pub read_only: bool,
}

#[derive(Clone)]
pub struct CachedChronicleStartup {
    pub(crate) response: CachedJsonBytes,
    pub permissions: PatientChronicleActionAvailability,
    access_source: ClinicalPatientAccessSource,
    patient_updated_at: DateTime<Utc>,
    include_unverified_lab_values: bool,
}

#[derive(Clone)]
pub struct PatientsService {
    state: AppState,
}

impl PatientsService {
    pub fn new(state: AppState) -> Self {
        Self { state }
    }

    fn facility_id(&self) -> Uuid {
        self.state.facility_id()
    }

    fn pool(&self) -> &hms_db::PgPool {
        self.state.db_pool()
    }

    pub async fn list_patients(
        &self,
        ctx: &hms_access::RequestContext,
        query: PatientListQuery,
    ) -> Result<CachedJsonBytes, ApiError> {
        require_patient_registry_access(ctx, self.facility_id())?;
        let include_total = query.include_total.unwrap_or(false);
        let search = query
            .search
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty());
        let filters = patient_registry_filters(&query)?;
        let status = filters.status.clone();
        let ordering = patient_list_ordering(&query)?;
        let page = patient_page_request(&query)?;
        let page_size = page.limit;
        let cacheable_hot_page = page.cursor.is_none()
            && filters.patient_id.is_none()
            && !has_extended_patient_registry_filters(&filters)
            && !include_total;
        if cacheable_hot_page {
            if let Some(response) = self.state.cached_patient_list(
                ctx,
                search,
                &status,
                ordering.cache_key(),
                page_size,
            ) {
                return Ok(response);
            }
        }
        let _cache_guard = if cacheable_hot_page {
            let lock = self.state.patient_list_cache_lock(
                ctx,
                search,
                &status,
                ordering.cache_key(),
                page_size,
            );
            let guard = lock.lock_owned().await;
            if let Some(response) = self.state.cached_patient_list(
                ctx,
                search,
                &status,
                ordering.cache_key(),
                page_size,
            ) {
                return Ok(response);
            }
            Some(guard)
        } else {
            None
        };
        let generation = self.state.hot_read_generation();
        let fetch_limit = page.fetch_limit();
        let patients = hms_db::patients::list_patient_registry(
            self.pool(),
            self.facility_id(),
            page.cursor,
            fetch_limit,
            filters.clone(),
            ordering,
        )
        .await
        .map_err(|_| ApiError::conflict("patient_list_failed", "Patients could not be loaded."))?;
        let total_count = if include_total {
            Some(
                hms_db::patients::count_patients(self.pool(), self.facility_id(), filters)
                    .await
                    .map_err(|_| {
                        ApiError::conflict(
                            "patient_count_failed",
                            "Patient registry count could not be loaded.",
                        )
                    })?,
            )
        } else {
            None
        };

        let page = cursor_list::page_response(patients, page.limit, |patient| {
            cursor_list::encode_cursor(patient.patient.created_at, patient.patient.id)
        });

        let mut response = list(
            page.data
                .iter()
                .map(patient_list_item_from_record)
                .collect(),
            page.page,
        );
        if let Some(total_count) = total_count {
            response.meta = json!({
                "count_exact": true,
                "total_count": total_count,
            });
        }
        let response = CachedJsonBytes::new(&response)?;
        if cacheable_hot_page {
            self.state.put_cached_patient_list(
                ctx,
                search,
                &status,
                ordering.cache_key(),
                page_size,
                response.clone(),
                generation,
            );
        }
        Ok(response)
    }

    pub async fn list_context_patients(
        &self,
        ctx: &hms_access::RequestContext,
        query: PatientContextListQuery,
    ) -> Result<ListResponse<PatientContextListItem>, ApiError> {
        require_patient_context_list_access(ctx, self.facility_id())?;
        let page = patient_context_page_request(&query)?;
        let fetch_limit = page.fetch_limit();
        let patients = hms_db::patients::list_context_patients(
            self.pool(),
            self.facility_id(),
            ctx.user_id,
            page.cursor,
            fetch_limit,
            PatientContextFilters {
                patient_id: query.patient_id,
                search: query.search.clone(),
            },
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "patient_context_list_failed",
                "Context patients could not be loaded.",
            )
        })?;

        Ok(cursor_list::page_response(
            patients,
            page.limit,
            |patient| cursor_list::encode_cursor(patient.updated_at, patient.id),
        ))
    }

    pub async fn list_patient_validation_rules(
        &self,
        ctx: &hms_access::RequestContext,
    ) -> Result<ListResponse<PatientRegistrationValidationRule>, ApiError> {
        require_patient_validation_rule_access(ctx, self.facility_id())?;
        let rules = hms_db::patients::list_patient_registration_validation_rules(
            self.pool(),
            self.facility_id(),
            VALIDATION_RULE_LIMIT as i64,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "patient_validation_rules_failed",
                "Patient validation rules could not be loaded.",
            )
        })?;

        Ok(list(
            rules,
            PageInfo {
                next_cursor: None,
                has_next: false,
                limit: VALIDATION_RULE_LIMIT,
            },
        ))
    }

    pub async fn lookup_identity(
        &self,
        ctx: &hms_access::RequestContext,
        payload: PatientIdentityLookupRequest,
    ) -> Result<ObjectResponse<PatientIdentityLookupResponse>, ApiError> {
        require_patient_registry_access(ctx, self.facility_id())?;
        let filters = patient_identity_lookup_filters(payload)?;
        let response = self.run_identity_lookup(ctx, filters).await.map_err(|_| {
            ApiError::conflict(
                "patient_identity_lookup_failed",
                "Patient identity lookup failed.",
            )
        })?;
        Ok(object(response))
    }

    pub async fn get_identity_lookup(
        &self,
        ctx: &hms_access::RequestContext,
        lookup_id: Uuid,
    ) -> Result<ObjectResponse<PatientIdentityLookupResponse>, ApiError> {
        require_patient_registry_access(ctx, self.facility_id())?;
        let session = hms_db::patients::get_identity_lookup_session(
            self.pool(),
            self.facility_id(),
            ctx.user_id,
            lookup_id,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "patient_identity_lookup_failed",
                "Patient identity lookup failed.",
            )
        })?
        .ok_or_else(|| {
            ApiError::not_found(
                "patient_identity_lookup_not_found",
                "Patient identity lookup was not found or has expired.",
            )
        })?;
        let candidates = hms_db::patients::get_identity_lookup_candidates_by_ids(
            self.pool(),
            self.facility_id(),
            &session.candidate_patient_ids,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "patient_identity_lookup_failed",
                "Patient identity lookup failed.",
            )
        })?;

        Ok(object(PatientIdentityLookupResponse {
            lookup_id: session.id,
            expires_at: session.expires_at,
            candidates,
            strong_duplicate_found: session.strong_duplicate_found,
        }))
    }

    pub async fn get_current_contexts(
        &self,
        ctx: &hms_access::RequestContext,
        patient_id: Uuid,
    ) -> Result<ObjectResponse<PatientCurrentContexts>, ApiError> {
        require_patient_registry_access(ctx, self.facility_id())?;
        let patient = load_patient_for_access(
            &self.state,
            ctx,
            patient_id,
            "You do not have access to this patient.",
        )
        .await?;
        let mut contexts = hms_db::patients::get_patient_current_contexts(
            self.pool(),
            self.facility_id(),
            patient.id,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "patient_current_contexts_failed",
                "Patient current contexts could not be loaded.",
            )
        })?;
        // Routing and location are operational facts. Triage acuity is clinical.
        if !ctx.has_patient_visibility(hms_domain::auth::PatientDataVisibility::FullClinical)
            || hms_access::require_chronicle_read_access(ctx, self.facility_id()).is_err()
        {
            for emergency in &mut contexts.emergency {
                emergency.acuity = None;
            }
        }
        Ok(object(contexts))
    }

    pub async fn create_patient(
        &self,
        ctx: &hms_access::RequestContext,
        payload: CreatePatientRequest,
    ) -> Result<ObjectResponse<PatientDetail>, ApiError> {
        hms_access::can_create_patient(ctx, self.facility_id()).map_err(|_| {
            ApiError::forbidden(
                "permission_denied",
                "You do not have permission to register patients.",
            )
        })?;
        require_patient_registry_access(ctx, self.facility_id())?;

        let first_name = normalize_name(payload.first_name, "first_name")?;
        let last_name = normalize_name(payload.last_name, "last_name")?;
        let duplicate_filters = PatientIdentityLookupFilters {
            patient_code: None,
            first_name: Some(first_name.clone()),
            last_name: Some(last_name.clone()),
            date_of_birth: Some(payload.date_of_birth),
            sex: Some(payload.sex),
            limit: DEFAULT_IDENTITY_LOOKUP_LIMIT,
        };
        let candidates = hms_db::patients::find_identity_candidates(
            self.pool(),
            self.facility_id(),
            duplicate_filters.clone(),
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "patient_identity_lookup_failed",
                "Patient identity lookup failed.",
            )
        })?;
        let duplicate_override = match (candidates.is_empty(), payload.duplicate_review.as_ref()) {
            (true, _) => None,
            (false, None) => {
                let response = self
                    .record_identity_lookup_session(ctx, &duplicate_filters, candidates)
                    .await
                    .map_err(|_| {
                        ApiError::conflict(
                            "patient_identity_lookup_failed",
                            "Patient identity lookup failed.",
                        )
                    })?;
                return Err(patient_duplicate_review_required(response));
            }
            (false, Some(review)) => {
                validate_duplicate_review(review)?;
                let session = hms_db::patients::get_identity_lookup_session(
                    self.pool(),
                    self.facility_id(),
                    ctx.user_id,
                    review.lookup_id,
                )
                .await
                .map_err(|_| {
                    ApiError::conflict(
                        "patient_identity_lookup_failed",
                        "Patient identity lookup failed.",
                    )
                })?
                .ok_or_else(|| {
                    ApiError::conflict(
                        "patient_identity_lookup_stale",
                        "Patient identity lookup has expired. Run lookup again.",
                    )
                })?;
                let fingerprint = patient_identity_lookup_fingerprint(&duplicate_filters);
                if session.lookup_fingerprint != fingerprint {
                    return Err(ApiError::conflict(
                        "patient_identity_lookup_stale",
                        "Patient identity lookup no longer matches this registration.",
                    ));
                }
                let candidate_ids = candidates
                    .iter()
                    .map(|candidate| candidate.patient_id)
                    .collect::<Vec<_>>();
                if session.candidate_patient_ids != candidate_ids {
                    return Err(ApiError::conflict(
                        "patient_identity_lookup_stale",
                        "Patient identity candidates changed. Run lookup again.",
                    ));
                }
                Some(DuplicateOverrideAudit {
                    lookup_id: review.lookup_id,
                    reason_code: normalize_duplicate_reason_code(&review.reason_code)?,
                    reason_note_present: review
                        .reason_note
                        .as_deref()
                        .map(str::trim)
                        .filter(|value| !value.is_empty())
                        .is_some(),
                    candidate_count: candidate_ids.len(),
                })
            }
        };
        let id = Uuid::new_v4();
        let patient_code = format!("P-{}", &id.simple().to_string()[..10].to_uppercase());
        let patient = hms_db::patients::create_patient(
            self.pool(),
            NewPatient {
                id,
                facility_id: self.facility_id(),
                created_by_user_id: ctx.user_id,
                request_id: Some(ctx.request_id.clone()),
                patient_code,
                first_name,
                last_name,
                date_of_birth: payload.date_of_birth,
                sex: payload.sex,
                duplicate_override,
            },
        )
        .await
        .map_err(|_| {
            ApiError::conflict("patient_create_failed", "Patient could not be created.")
        })?;

        self.state.invalidate_patient_registry_cache();
        Ok(object(PatientDetail::from(&patient)))
    }

    async fn run_identity_lookup(
        &self,
        ctx: &hms_access::RequestContext,
        filters: PatientIdentityLookupFilters,
    ) -> anyhow::Result<PatientIdentityLookupResponse> {
        let candidates = hms_db::patients::find_identity_candidates(
            self.pool(),
            self.facility_id(),
            filters.clone(),
        )
        .await?;
        self.record_identity_lookup_session(ctx, &filters, candidates)
            .await
    }

    async fn record_identity_lookup_session(
        &self,
        ctx: &hms_access::RequestContext,
        filters: &PatientIdentityLookupFilters,
        candidates: Vec<PatientIdentityCandidate>,
    ) -> anyhow::Result<PatientIdentityLookupResponse> {
        let lookup_id = Uuid::new_v4();
        let expires_at = Utc::now() + Duration::minutes(IDENTITY_LOOKUP_TTL_MINUTES);
        let strong_duplicate_found = candidates.iter().any(|candidate| {
            matches!(
                candidate.match_strength,
                PatientIdentityMatchStrength::Strong
            )
        });
        let candidate_patient_ids = candidates
            .iter()
            .map(|candidate| candidate.patient_id)
            .collect::<Vec<_>>();
        let session = hms_db::patients::create_identity_lookup_session(
            self.pool(),
            NewPatientIdentityLookupSession {
                id: lookup_id,
                facility_id: self.facility_id(),
                lookup_fingerprint: patient_identity_lookup_fingerprint(filters),
                candidate_patient_ids,
                strong_duplicate_found,
                created_by_user_id: ctx.user_id,
                expires_at,
            },
        )
        .await?;
        Ok(PatientIdentityLookupResponse {
            lookup_id: session.id,
            expires_at: session.expires_at,
            candidates,
            strong_duplicate_found: session.strong_duplicate_found,
        })
    }

    pub async fn get_patient(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<PatientDetail>, ApiError> {
        require_patient_registry_access(ctx, self.facility_id())?;
        let patient = load_patient_for_access(
            &self.state,
            ctx,
            id,
            "You do not have access to this patient.",
        )
        .await?;

        Ok(object(PatientDetail::from(&patient)))
    }

    pub async fn get_patient_chronicle(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        query: ChronicleTimelineQuery,
    ) -> Result<CachedChronicleStartup, ApiError> {
        let page = chronicle_timeline_page_request(&query)?;
        let cacheable_startup = chronicle_startup_cacheable(&query);
        let generation = self.state.hot_read_generation();
        let (patient, access) = load_patient_for_chronicle_access(&self.state, ctx, id).await?;
        let decision = &access.decision;
        let permissions = chronicle_permissions(ctx, self.facility_id(), decision);
        let filters = chronicle_timeline_filters(&query, ctx, self.facility_id())?;
        let include_unverified_lab_values = filters.include_unverified_lab_values;
        // Audit and evaluate access on every request. Immutable bytes must match
        // both the current projection and the authority reflected in the body.
        let cached_startup = || {
            self.state
                .cached_patient_chronicle_startup(ctx, id, page.limit)
                .filter(|cached| {
                    cached.patient_updated_at == patient.updated_at
                        && cached.access_source == decision.source
                        && cached.permissions == permissions
                        && cached.include_unverified_lab_values == include_unverified_lab_values
                })
        };
        let _cache_guard = if cacheable_startup {
            if let Some(response) = cached_startup() {
                access.check_grant_deadline()?;
                return Ok(response);
            }
            let lock = self
                .state
                .patient_chronicle_startup_cache_lock(ctx, id, page.limit);
            let guard = lock.lock_owned().await;
            let cached = cached_startup();
            access.check_grant_deadline()?;
            if let Some(response) = cached {
                return Ok(response);
            }
            Some(guard)
        } else {
            None
        };

        let startup = hms_db::clinical::patient_chronicle_startup_for_patient(
            self.pool(),
            &patient,
            CHRONICLE_STARTUP_SUMMARY_LIMIT,
            page.fetch_limit(),
            page.cursor,
            filters,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "patient_chronicle_load_failed",
                "Patient Chronicle could not be loaded.",
            )
        })?;

        let response = patient_chronicle_startup_from_read(
            &patient,
            startup,
            page.limit,
            Utc::now(),
            decision.source,
            permissions.clone(),
        );

        let response = CachedChronicleStartup {
            response: CachedJsonBytes::new(&object(response))?,
            permissions,
            access_source: decision.source,
            patient_updated_at: patient.updated_at,
            include_unverified_lab_values,
        };
        access.check_grant_deadline()?;
        if cacheable_startup {
            self.state.put_cached_patient_chronicle_startup(
                ctx,
                id,
                page.limit,
                response.clone(),
                generation,
            );
            access.check_grant_deadline()?;
        }
        Ok(response)
    }

    pub async fn list_patient_chronicle_timeline(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        query: ChronicleTimelineQuery,
    ) -> Result<ListResponse<PatientChronicleTimelineEntry>, ApiError> {
        let (patient, access) = load_patient_for_chronicle_access(&self.state, ctx, id).await?;
        let page = chronicle_timeline_page_request(&query)?;
        let fetch_limit = page.fetch_limit();
        let filters = chronicle_timeline_filters(&query, ctx, self.facility_id())?;
        let rows = hms_db::clinical::patient_chronicle_timeline(
            self.pool(),
            patient.facility_id,
            patient.id,
            page.cursor,
            fetch_limit,
            filters,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "patient_chronicle_timeline_load_failed",
                "Patient Chronicle timeline could not be loaded.",
            )
        })?;

        let response = cursor_list::page_response(
            rows.into_iter()
                .map(patient_chronicle_timeline_entry_from_read)
                .collect(),
            page.limit,
            |entry| cursor_list::encode_cursor(entry.occurred_at, entry.id),
        );
        access.check_grant_deadline()?;
        Ok(response)
    }

    pub async fn get_patient_chronicle_summary(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
    ) -> Result<ObjectResponse<PatientChronicleSummary>, ApiError> {
        let (patient, access) = load_patient_for_chronicle_access(&self.state, ctx, id).await?;

        let summary = hms_db::clinical::patient_chronicle_summary_for_patient(
            self.pool(),
            patient,
            CHRONICLE_SUMMARY_LIMIT,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "patient_chronicle_load_failed",
                "Patient Chronicle could not be loaded.",
            )
        })?;

        access.check_grant_deadline()?;
        Ok(object(summary))
    }

    pub async fn current_break_glass_status(
        &self,
        ctx: &hms_access::RequestContext,
        patient_id: Uuid,
    ) -> Result<ObjectResponse<CurrentBreakGlassStatus>, ApiError> {
        hms_access::require_feature(ctx, FeatureKey::Patients).map_err(|_| {
            ApiError::forbidden("feature_disabled", "Patient workflows are not enabled.")
        })?;
        hms_access::require_patient_workflow_access(
            ctx,
            self.facility_id(),
            PermissionCode::PatientBreakGlassInvoke,
        )
        .map_err(|_| {
            ApiError::forbidden(
                "permission_denied",
                "Dedicated emergency access and patient identity permissions are required.",
            )
        })?;
        let status = hms_db::auth::current_break_glass_status_for_patient(
            self.pool(),
            self.facility_id(),
            ctx.user_id,
            patient_id,
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "break_glass_status_failed",
                "Emergency access status could not be checked.",
            )
        })?
        .ok_or_else(|| ApiError::not_found("patient_not_found", "Patient was not found."))?;
        Ok(object(status))
    }

    pub async fn start_break_glass_grant(
        &self,
        ctx: &hms_access::RequestContext,
        patient_id: Uuid,
        payload: StartBreakGlassGrantRequest,
    ) -> Result<ObjectResponse<BreakGlassGrant>, ApiError> {
        hms_access::require_feature(ctx, FeatureKey::Patients)?;
        hms_access::require_patient_workflow_access(
            ctx,
            self.facility_id(),
            PermissionCode::PatientBreakGlassInvoke,
        )?;
        hms_access::require_high_risk_facility_permission(
            ctx,
            self.facility_id(),
            PermissionCode::PatientBreakGlassInvoke,
            Utc::now(),
        )?;
        let reason_text = normalize_break_glass_reason(payload.reason_text)?;
        let outcome = hms_db::auth::start_break_glass_grant_authorized(
            self.pool(),
            StartBreakGlassGrant {
                id: Uuid::new_v4(),
                facility_id: self.facility_id(),
                user_id: ctx.user_id,
                patient_id,
                category: payload.category,
                reason_text,
                request_id: Some(ctx.request_id.clone()),
                now: Utc::now(),
                reauth_verified_at: ctx.reauth.verified_at,
            },
            crate::services::auth_factor::privileged_actor(ctx)?,
        )
        .await
        .map_err(|error| {
            if crate::services::auth_factor::is_authority_error(&error) {
                return crate::services::auth_factor::error(error);
            }
            ApiError::conflict(
                "break_glass_grant_write_unconfirmed",
                "The emergency access outcome could not be confirmed. Review its current status before requesting another grant.",
            )
        })?;

        match outcome {
            BreakGlassGrantOutcome::Granted(grant) => {
                self.state.invalidate_patient_chronicle_cache();
                Ok(object(grant))
            }
            BreakGlassGrantOutcome::Denied(reason) => Err(break_glass_denied(reason)),
        }
    }

    pub async fn end_break_glass_grants(
        &self,
        ctx: &hms_access::RequestContext,
        patient_id: Uuid,
    ) -> Result<ObjectResponse<EndBreakGlassGrantsResponse>, ApiError> {
        let ended_count = hms_db::auth::end_break_glass_grants(
            self.pool(),
            EndBreakGlassGrants {
                facility_id: self.facility_id(),
                user_id: ctx.user_id,
                patient_id,
                ended_by_user_id: ctx.user_id,
                request_id: Some(ctx.request_id.clone()),
                now: Utc::now(),
            },
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "break_glass_end_write_unconfirmed",
                "Ending emergency access could not be confirmed. Refresh its current status before requesting access again.",
            )
        })?;

        self.state.invalidate_patient_chronicle_cache();
        Ok(object(EndBreakGlassGrantsResponse { ended_count }))
    }

    pub async fn update_patient(
        &self,
        ctx: &hms_access::RequestContext,
        id: Uuid,
        payload: UpdatePatientRequest,
    ) -> Result<ObjectResponse<PatientDetail>, ApiError> {
        let existing = load_patient_for_access(
            &self.state,
            ctx,
            id,
            "You do not have access to this patient.",
        )
        .await?;

        hms_access::can_update_patient(ctx, &existing).map_err(|_| {
            ApiError::forbidden(
                "patient_access_denied",
                "You do not have permission to update this patient.",
            )
        })?;
        validate_update_payload(&payload)?;
        validate_superseded_patient_update(&self.state, ctx, &existing, &payload).await?;

        let first_name = payload
            .first_name
            .map(|value| normalize_name(value, "first_name"))
            .transpose()?;
        let last_name = payload
            .last_name
            .map(|value| normalize_name(value, "last_name"))
            .transpose()?;

        let patient = hms_db::patients::update_patient(
            self.pool(),
            PatientUpdate {
                id,
                facility_id: self.facility_id(),
                first_name,
                last_name,
                date_of_birth: payload.date_of_birth,
                sex: payload.sex,
                status: payload.status,
                record_status: payload.record_status,
                vital_status: payload.vital_status,
                superseded_by_patient_id: payload.superseded_by_patient_id,
                status_reason_code: payload.status_reason_code,
                status_reason_note: payload.status_reason_note,
                actor_user_id: ctx.user_id,
                request_id: Some(ctx.request_id.clone()),
            },
        )
        .await
        .map_err(|error| {
            if error.is::<InvalidCanonicalPatient>() {
                return invalid_canonical_patient();
            }
            ApiError::conflict("patient_update_failed", "Patient could not be updated.")
        })?
        .ok_or_else(|| ApiError::not_found("patient_not_found", "Patient was not found."))?;

        self.state.invalidate_patient_registry_cache();
        self.state.invalidate_ward_board_cache();
        hms_access::require_patient_demographics_access(ctx, &patient).map_err(|_| {
            ApiError::forbidden(
                "patient_access_denied",
                "You do not have access to this patient.",
            )
        })?;

        Ok(object(PatientDetail::from(&patient)))
    }
}

impl AppState {
    pub fn patients_service(&self) -> PatientsService {
        PatientsService::new(self.clone())
    }
}

async fn load_patient_for_access(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    patient_id: Uuid,
    denied_message: &'static str,
) -> Result<PatientRecord, ApiError> {
    let patient = hms_db::patients::get_patient(state.db_pool(), state.facility_id(), patient_id)
        .await
        .map_err(|_| ApiError::conflict("patient_load_failed", "Patient could not be loaded."))?
        .ok_or_else(|| ApiError::not_found("patient_not_found", "Patient was not found."))?;

    hms_access::require_patient_demographics_access(ctx, &patient)
        .map_err(|_| ApiError::forbidden("patient_access_denied", denied_message))?;
    Ok(patient)
}

// Keep the audited grant's original deadline on this request only. A cache
// lock or a database read can outlast the grant even after a successful audit.
struct ChronicleAccess {
    decision: ClinicalPatientAccessDecision,
    grant_deadline: Option<(AuthorizationClock, DateTime<Utc>)>,
}

impl ChronicleAccess {
    fn check_grant_deadline(&self) -> Result<(), ApiError> {
        if let Some((clock, expires_at)) = self.grant_deadline {
            if clock.now().ok_or_else(ApiError::unauthorized)? >= expires_at {
                return Err(ApiError::forbidden(
                    "patient_access_denied",
                    "You do not have access to this patient Chronicle.",
                ));
            }
        }
        Ok(())
    }
}

async fn load_patient_for_chronicle_access(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    patient_id: Uuid,
) -> Result<(PatientRecord, ChronicleAccess), ApiError> {
    let clock = ctx.authorization_clock.ok_or_else(ApiError::unauthorized)?;
    let (patient, mut evidence) = hms_db::patients::get_patient_for_chronicle_access(
        state.db_pool(),
        state.facility_id(),
        ctx.user_id,
        patient_id,
        clock.now().ok_or_else(ApiError::unauthorized)?,
    )
    .await
    .map_err(|_| {
        ApiError::conflict(
            "patient_access_check_failed",
            "Patient access could not be checked.",
        )
    })?
    .ok_or_else(|| ApiError::not_found("patient_not_found", "Patient was not found."))?;
    hms_access::require_patient_demographics_access(ctx, &patient).map_err(|_| {
        ApiError::forbidden(
            "patient_access_denied",
            "You do not have access to this patient Chronicle.",
        )
    })?;
    // Aged database time conservatively checks expiry. A future grant may
    // only become eligible after a new database observation admits its start.
    let now = clock.now().ok_or_else(ApiError::unauthorized)?;
    if evidence
        .break_glass_grant
        .as_ref()
        .is_some_and(|grant| !clock.admits_verified_at(grant.started_at))
    {
        evidence.break_glass_grant = None;
    }
    // Referral consultation is a separate ordinary read purpose. Its real actor
    // evidence applies only here; global auth facts and clinical writers keep
    // their existing policies. Intake overrides never substitute for Full or
    // actual documentation read authority.
    if hms_access::evaluate_clinical_patient_access(ctx, &patient, &evidence, now).is_err()
        && ctx.has_patient_visibility(hms_domain::auth::PatientDataVisibility::FullClinical)
        && ctx.has_feature(hms_domain::deployment::FeatureKey::Referrals)
        && hms_access::require_chronicle_read_access(ctx, state.facility_id()).is_ok()
        && ctx.has_permission(PermissionCode::EncounterView)
    {
        let deadline = ctx.authorization_deadline.ok_or_else(|| {
            ApiError::forbidden(
                "patient_access_denied",
                "Current Chronicle authority is required.",
            )
        })?;
        let allowed = hms_db::referral_consultations::chronicle_access::ordinary_evidence(
            state.db_pool(),
            hms_db::referral_consultations::ConsultationActor {
                facility_id: ctx.facility_id,
                user_id: ctx.user_id,
                request_id: Some(ctx.request_id.clone()),
                authorization: crate::services::clinical::prescription_courses::authorization(
                    ctx, deadline,
                ),
            },
            patient.id,
        )
        .await
        .map_err(|error| {
            if let Some(error) = ApiError::network_publication(&error) {
                return error;
            }
            if error.is::<hms_db::referral_consultations::ConsultationError>()
                && error.downcast_ref::<hms_db::referral_consultations::ConsultationError>()
                    != Some(&hms_db::referral_consultations::ConsultationError::Busy)
                || error.is::<hms_db::clinical::prescription_courses::PrescriptionCourseError>()
                || error.is::<hms_db::clinical::medication_access::MedicationAccessError>()
            {
                ApiError::forbidden(
                    "patient_access_denied",
                    "Current full clinical and documentation read authority is required.",
                )
            } else {
                ApiError::conflict(
                    "patient_access_check_failed",
                    "Patient Chronicle access could not be checked.",
                )
            }
        })?;
        if allowed {
            evidence.workflow_reason =
                Some(hms_domain::auth::ClinicalPatientAccessReason::ActiveClinicalRelationship);
        }
    }
    let decision = hms_access::evaluate_clinical_patient_access(ctx, &patient, &evidence, now)
        .map_err(|_| {
            ApiError::forbidden(
                "patient_access_denied",
                "You do not have access to this patient Chronicle.",
            )
        })?;
    let grant_deadline = if decision.source == ClinicalPatientAccessSource::BreakGlass {
        let grant = evidence.break_glass_grant.as_ref().ok_or_else(|| {
            ApiError::conflict(
                "patient_chronicle_audit_failed",
                "Patient Chronicle access could not be audited.",
            )
        })?;
        let grant_is_still_active = hms_db::auth::audit_break_glass_chronicle_view_once(
            state.db_pool(),
            AuditBreakGlassChronicleView {
                grant_id: grant.id,
                facility_id: state.facility_id(),
                user_id: ctx.user_id,
                patient_id: patient.id,
                request_id: Some(ctx.request_id.clone()),
                now,
            },
        )
        .await
        .map_err(|_| {
            ApiError::conflict(
                "patient_chronicle_audit_failed",
                "Patient Chronicle access could not be audited.",
            )
        })?;
        if !grant_is_still_active
            || !grant.is_active_at(clock.now().ok_or_else(ApiError::unauthorized)?)
        {
            state.invalidate_patient_chronicle_cache();
            return Err(ApiError::forbidden(
                "patient_access_denied",
                "You do not have access to this patient Chronicle.",
            ));
        }
        Some((clock, grant.expires_at))
    } else {
        None
    };
    Ok((
        patient,
        ChronicleAccess {
            decision,
            grant_deadline,
        },
    ))
}

fn require_patient_registry_access(
    ctx: &hms_access::RequestContext,
    facility_id: Uuid,
) -> Result<(), ApiError> {
    hms_access::require_patient_workflow_access(
        ctx,
        facility_id,
        PermissionCode::PatientDemographicsView,
    )
    .map_err(|error| match error {
        hms_access::AccessError::PatientWorkflowAccessDenied => ApiError::forbidden(
            "patient_access_denied",
            "You do not have access to the patient registry.",
        ),
        hms_access::AccessError::MissingPermission => ApiError::forbidden(
            "patient_access_denied",
            "You do not have access to the patient registry.",
        ),
        other => ApiError::from(other),
    })
}

fn require_patient_context_list_access(
    ctx: &hms_access::RequestContext,
    facility_id: Uuid,
) -> Result<(), ApiError> {
    hms_access::require_patient_workflow_access(
        ctx,
        facility_id,
        PermissionCode::PatientDemographicsView,
    )
    .map_err(|error| match error {
        hms_access::AccessError::PatientWorkflowAccessDenied => ApiError::forbidden(
            "patient_access_denied",
            "You do not have access to patient context lists.",
        ),
        hms_access::AccessError::MissingPermission => ApiError::forbidden(
            "patient_access_denied",
            "You do not have access to patient context lists.",
        ),
        other => ApiError::from(other),
    })
}

fn require_patient_validation_rule_access(
    ctx: &hms_access::RequestContext,
    facility_id: Uuid,
) -> Result<(), ApiError> {
    hms_access::require_feature(ctx, FeatureKey::Patients)?;
    hms_access::require_any_facility_permission(
        ctx,
        facility_id,
        &[PermissionCode::PatientCreate, PermissionCode::PatientUpdate],
    )
    .map_err(|_| {
        ApiError::forbidden(
            "permission_denied",
            "You do not have permission to use patient registration rules.",
        )
    })
}

fn patient_identity_lookup_filters(
    payload: PatientIdentityLookupRequest,
) -> Result<PatientIdentityLookupFilters, ApiError> {
    let patient_code = normalize_identity_lookup_text(payload.patient_code, "patient_code")?;
    let first_name = normalize_identity_lookup_text(payload.first_name, "first_name")?;
    let last_name = normalize_identity_lookup_text(payload.last_name, "last_name")?;
    let limit = payload
        .limit
        .map(i64::from)
        .unwrap_or(DEFAULT_IDENTITY_LOOKUP_LIMIT)
        .clamp(1, MAX_IDENTITY_LOOKUP_LIMIT);

    let has_patient_code = patient_code.is_some();
    let has_demographic_lookup =
        payload.date_of_birth.is_some() && (first_name.is_some() || last_name.is_some());
    if !has_patient_code && !has_demographic_lookup {
        return Err(ApiError::bad_request(
            "invalid_identity_lookup",
            "Lookup requires a patient code or date of birth plus a first or last name.",
        ));
    }

    Ok(PatientIdentityLookupFilters {
        patient_code,
        first_name,
        last_name,
        date_of_birth: payload.date_of_birth,
        sex: payload.sex,
        limit,
    })
}

fn normalize_identity_lookup_text(
    value: Option<String>,
    field: &'static str,
) -> Result<Option<String>, ApiError> {
    let Some(value) = value else {
        return Ok(None);
    };
    let value = value.trim();
    if value.is_empty() {
        return Ok(None);
    }
    if value.len() > MAX_IDENTITY_LOOKUP_TEXT_LEN {
        return Err(ApiError::bad_request(
            "invalid_identity_lookup",
            match field {
                "patient_code" => "Patient code is too long.",
                "first_name" => "First name is too long.",
                "last_name" => "Last name is too long.",
                _ => "Lookup field is too long.",
            },
        ));
    }
    Ok(Some(value.to_owned()))
}

fn validate_duplicate_review(
    review: &hms_domain::patients::DuplicateReviewSubmission,
) -> Result<(), ApiError> {
    match review.decision {
        DuplicateReviewDecision::NewDistinctPatient => {}
    }
    normalize_duplicate_reason_code(&review.reason_code)?;
    if let Some(reason_note) = review.reason_note.as_deref() {
        if reason_note.trim().len() > MAX_DUPLICATE_REASON_LEN {
            return Err(ApiError::bad_request(
                "invalid_duplicate_review",
                "Duplicate review reason note is too long.",
            ));
        }
    }
    Ok(())
}

fn normalize_duplicate_reason_code(reason_code: &str) -> Result<String, ApiError> {
    let reason_code = reason_code.trim();
    if reason_code.is_empty() || reason_code.len() > 64 {
        return Err(ApiError::bad_request(
            "invalid_duplicate_review",
            "Duplicate review reason code is required.",
        ));
    }
    Ok(reason_code.to_owned())
}

fn patient_identity_lookup_fingerprint(filters: &PatientIdentityLookupFilters) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"hms.patient_identity_lookup.v1");
    update_fingerprint_part(&mut hasher, filters.patient_code.as_deref());
    update_fingerprint_part(&mut hasher, filters.first_name.as_deref());
    update_fingerprint_part(&mut hasher, filters.last_name.as_deref());
    update_fingerprint_part(
        &mut hasher,
        filters
            .date_of_birth
            .map(|value| value.to_string())
            .as_deref(),
    );
    update_fingerprint_part(&mut hasher, filters.sex.map(sex_fingerprint_label));
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(hasher.finalize())
}

fn update_fingerprint_part(hasher: &mut Sha256, value: Option<&str>) {
    hasher.update([0]);
    if let Some(value) = value {
        hasher.update(value.trim().to_lowercase().as_bytes());
    }
}

fn sex_fingerprint_label(sex: Sex) -> &'static str {
    match sex {
        Sex::Female => "female",
        Sex::Male => "male",
        Sex::Other => "other",
        Sex::Unknown => "unknown",
    }
}

fn patient_duplicate_review_required(response: PatientIdentityLookupResponse) -> ApiError {
    ApiError {
        status: StatusCode::CONFLICT,
        code: "patient_duplicate_review_required",
        message:
            "Possible existing patient records must be reviewed before creating a new patient.",
        details: serde_json::to_value(response).unwrap_or_else(|_| json!({})),
    }
}

fn patient_page_request(
    query: &PatientListQuery,
) -> Result<cursor_list::CursorPage<PatientCursor>, ApiError> {
    Ok(cursor_list::page_request(
        query.cursor.as_deref(),
        query.limit,
        DEFAULT_LIMIT,
        MAX_LIMIT,
        |created_at, id| PatientCursor { created_at, id },
    )?)
}

fn patient_registry_filters(query: &PatientListQuery) -> Result<PatientRegistryFilters, ApiError> {
    validate_patient_registry_date_range(query.admission_start, query.admission_end)?;
    validate_patient_registry_age_range(query.age_min, query.age_max)?;

    let today = Utc::now().date_naive();
    let date_of_birth_on_or_before = query
        .age_min
        .map(|age| date_years_before(today, age))
        .transpose()?;
    let date_of_birth_on_or_after = query
        .age_max
        .map(|age| {
            let next_age = age.checked_add(1).ok_or_else(|| invalid_patient_filter())?;
            date_years_before(today, next_age)?
                .checked_add_days(Days::new(1))
                .ok_or_else(invalid_patient_filter)
        })
        .transpose()?;
    let admission_start_at = query.admission_start.map(date_at_start_of_day_utc);
    let admission_end_before = query
        .admission_end
        .map(|date| {
            date.checked_add_days(Days::new(1))
                .map(date_at_start_of_day_utc)
                .ok_or_else(invalid_patient_filter)
        })
        .transpose()?;

    Ok(PatientRegistryFilters {
        search: query
            .search
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToOwned::to_owned),
        patient_id: query.patient_id,
        status: query.status.clone(),
        record_status: query.record_status,
        vital_status: query.vital_status,
        admission_start_at,
        admission_end_before,
        ward_id: query.ward_id,
        admission_status: query.admission_status,
        attending_id: query.attending_id,
        date_of_birth_on_or_after,
        date_of_birth_on_or_before,
    })
}

fn validate_patient_registry_date_range(
    start: Option<NaiveDate>,
    end: Option<NaiveDate>,
) -> Result<(), ApiError> {
    if matches!((start, end), (Some(start), Some(end)) if start > end) {
        return Err(ApiError::bad_request(
            "invalid_patient_registry_filter",
            "Admission start must be on or before admission end.",
        ));
    }
    Ok(())
}

fn validate_patient_registry_age_range(min: Option<u16>, max: Option<u16>) -> Result<(), ApiError> {
    if min
        .into_iter()
        .chain(max)
        .any(|age| age > MAX_PATIENT_REGISTRY_AGE_FILTER)
    {
        return Err(ApiError::bad_request(
            "invalid_patient_registry_filter",
            "Patient age filter is outside the supported range.",
        ));
    }
    if matches!((min, max), (Some(min), Some(max)) if min > max) {
        return Err(ApiError::bad_request(
            "invalid_patient_registry_filter",
            "Minimum age must be less than or equal to maximum age.",
        ));
    }
    Ok(())
}

fn has_extended_patient_registry_filters(filters: &PatientRegistryFilters) -> bool {
    filters.admission_start_at.is_some()
        || filters.admission_end_before.is_some()
        || filters.ward_id.is_some()
        || filters.admission_status.is_some()
        || filters.attending_id.is_some()
        || filters.record_status.is_some()
        || filters.vital_status.is_some()
        || filters.date_of_birth_on_or_after.is_some()
        || filters.date_of_birth_on_or_before.is_some()
}

fn date_years_before(date: NaiveDate, years: u16) -> Result<NaiveDate, ApiError> {
    let target_year = date
        .year()
        .checked_sub(i32::from(years))
        .ok_or_else(invalid_patient_filter)?;
    date.with_year(target_year)
        .or_else(|| {
            date.with_day(28)
                .and_then(|fallback| fallback.with_year(target_year))
        })
        .ok_or_else(invalid_patient_filter)
}

fn date_at_start_of_day_utc(date: NaiveDate) -> DateTime<Utc> {
    date.and_hms_opt(0, 0, 0)
        .expect("midnight is a valid time")
        .and_utc()
}

fn invalid_patient_filter() -> ApiError {
    ApiError::bad_request(
        "invalid_patient_registry_filter",
        "Patient registry filter is invalid.",
    )
}

fn patient_list_ordering(query: &PatientListQuery) -> Result<PatientListOrdering, ApiError> {
    PatientListOrdering::parse(query.ordering.as_deref()).map_err(|_| {
        ApiError::bad_request(
            "invalid_patient_ordering",
            "Patient registry ordering is invalid.",
        )
    })
}

fn patient_context_page_request(
    query: &PatientContextListQuery,
) -> Result<cursor_list::CursorPage<PatientContextCursor>, ApiError> {
    Ok(cursor_list::page_request(
        query.cursor.as_deref(),
        query.limit,
        DEFAULT_CONTEXT_LIMIT,
        MAX_LIMIT,
        |updated_at, patient_id| PatientContextCursor {
            updated_at,
            patient_id,
        },
    )?)
}

fn patient_list_item_from_record(value: &hms_db::patients::PatientListRecord) -> PatientListItem {
    let mut item = PatientListItem::from(&value.patient);
    item.patient_location = value.patient_location.clone();
    item
}

fn chronicle_timeline_page_request(
    query: &ChronicleTimelineQuery,
) -> Result<cursor_list::CursorPage<hms_db::clinical::ClinicalCursor>, ApiError> {
    Ok(cursor_list::page_request(
        query.cursor.as_deref(),
        query.limit,
        CHRONICLE_TIMELINE_DEFAULT_LIMIT,
        CHRONICLE_TIMELINE_MAX_LIMIT,
        |occurred_at, id| hms_db::clinical::ClinicalCursor { occurred_at, id },
    )?)
}

fn chronicle_timeline_filters(
    query: &ChronicleTimelineQuery,
    ctx: &hms_access::RequestContext,
    facility_id: Uuid,
) -> Result<hms_db::clinical::ChronicleTimelineFilters, ApiError> {
    Ok(hms_db::clinical::ChronicleTimelineFilters {
        include_note_previews: chronicle_full_clinical(ctx, facility_id),
        include_unverified_lab_values: hms_access::require_lab_list_access(ctx, facility_id)
            .is_ok(),
        entry_type: normalize_chronicle_entry_filter(query.entry_type.as_deref())?,
        search: query
            .search
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned),
        encounter_id: query.encounter_id,
    })
}

fn chronicle_startup_cacheable(query: &ChronicleTimelineQuery) -> bool {
    query.cursor.is_none()
        && query.entry_type.is_none()
        && query.encounter_id.is_none()
        && query
            .search
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .is_none()
}

fn normalize_chronicle_entry_filter(value: Option<&str>) -> Result<Option<String>, ApiError> {
    let Some(value) = value.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    let normalized = match value {
        "all" => None,
        "note" | "notes" | "note_amendment" | "doctor_note" | "nursing_note"
        | "allied_health_note" | "progress_note" | "soap_note" | "admission_note"
        | "discharge_note" | "consult_note" | "consultation_note" => Some("note"),
        "vital" | "vitals" => Some("vitals"),
        "medication" | "medications" | "prescription" | "prescriptions" => Some("prescription"),
        "lab" | "labs" | "lab_order" | "lab_result" | "laboratory" => Some("lab_result"),
        "problem" | "problems" => Some("problem"),
        "allergy" | "allergies" => Some("allergy"),
        "ward_round" | "ward_rounds" => Some("ward_round"),
        _ => {
            return Err(ApiError::bad_request(
                "invalid_chronicle_filter",
                "Chronicle type filter is invalid.",
            ))
        }
    };

    Ok(normalized.map(str::to_owned))
}

fn patient_chronicle_startup_from_read(
    patient: &PatientRecord,
    read: hms_db::clinical::PatientChronicleStartupRead,
    timeline_page_size: u8,
    generated_at: DateTime<Utc>,
    access_source: ClinicalPatientAccessSource,
    permissions: PatientChronicleActionAvailability,
) -> PatientChronicleStartup {
    let encounter = read
        .active_encounter
        .map(patient_chronicle_encounter_from_read);
    let admission = read
        .active_admission
        .map(patient_chronicle_admission_from_read);
    let timeline = cursor_list::page_response(
        read.timeline_entries
            .into_iter()
            .map(patient_chronicle_timeline_entry_from_read)
            .collect(),
        timeline_page_size,
        |entry| cursor_list::encode_cursor(entry.occurred_at, entry.id),
    );

    PatientChronicleStartup {
        access_source,
        patient: PatientDetail::from(patient),
        generated_at,
        active_context: PatientChronicleActiveContext {
            encounter,
            admission,
        },
        encounters: read
            .encounters
            .into_iter()
            .map(patient_chronicle_encounter_from_read)
            .collect(),
        care_team: read
            .care_team
            .into_iter()
            .map(patient_chronicle_care_team_from_read)
            .collect(),
        summaries: PatientChronicleSummarySlices {
            problems: read.problems,
            allergies: read.allergies,
            medications: read.active_medications,
            labs: read
                .lab_results
                .into_iter()
                .map(patient_chronicle_lab_from_read)
                .collect(),
            vitals: read.chart_entries,
        },
        timeline,
        permissions,
        notes: read.notes,
        prescriptions: read.prescriptions,
    }
}

fn patient_chronicle_encounter_from_read(
    read: hms_db::clinical::ChronicleEncounterRead,
) -> PatientChronicleEncounterSummary {
    PatientChronicleEncounterSummary {
        id: read.id,
        patient_id: read.patient_id,
        visit_id: read.visit_id,
        encounter_type: read.encounter_type,
        status: read.status,
        started_at: read.started_at,
        ended_at: read.ended_at,
        admission: read.admission.map(patient_chronicle_admission_from_read),
        admission_link_ambiguous: read.admission_link_ambiguous,
    }
}

fn patient_chronicle_admission_from_read(
    read: hms_db::clinical::ChronicleAdmissionRead,
) -> PatientChronicleAdmissionSummary {
    PatientChronicleAdmissionSummary {
        admission_id: read.admission_id,
        encounter_id: read.encounter_id,
        placement_revision: read.placement_revision,
        patient_id: read.patient_id,
        ward_id: read.ward_id,
        ward_name: read.ward_name,
        bed_id: read.bed_id,
        bed_code: read.bed_code,
        status: read.status,
        admitted_at: read.admitted_at,
        discharged_at: read.discharged_at,
    }
}

fn patient_chronicle_care_team_from_read(
    read: hms_db::clinical::ChronicleCareTeamMemberRead,
) -> PatientChronicleCareTeamMember {
    PatientChronicleCareTeamMember {
        assignment_id: read.assignment_id,
        encounter_id: read.encounter_id,
        user_id: read.user_id,
        display_name: read.display_name,
        role: read.role,
        is_active: read.is_active,
        created_at: read.created_at,
    }
}

fn patient_chronicle_lab_from_read(
    read: hms_db::clinical::ChronicleLabResultRead,
) -> PatientChronicleLabSummary {
    PatientChronicleLabSummary {
        investigation_total: read.investigation_total,
        is_critical: read.is_critical,
        panels: read.panels,
        previous: read.previous,
        ordered_definition: read.ordered_definition,
        id: read.id,
        order_id: read.order_id,
        specimen_id: read.specimen_id,
        patient_id: read.patient_id,
        patient_code: read.patient_code,
        test_id: read.test_id,
        test_name: read.test_name,
        value: read.value,
        unit: read.unit,
        status: read.status,
        entered_at: read.entered_at,
        verified_at: read.verified_at,
    }
}

fn patient_chronicle_timeline_entry_from_read(
    read: hms_db::clinical::ChronicleTimelineEntryRead,
) -> PatientChronicleTimelineEntry {
    PatientChronicleTimelineEntry {
        id: read.entry_id,
        r#type: read.entry_type,
        occurred_at: read.occurred_at,
        encounter_id: read.encounter_id,
        title: read.title,
        summary: read.summary,
        data: read.data,
    }
}

fn chronicle_full_clinical(ctx: &hms_access::RequestContext, facility_id: Uuid) -> bool {
    ctx.has_patient_visibility(hms_domain::auth::PatientDataVisibility::FullClinical)
        && hms_access::require_clinical_list_access(ctx, facility_id).is_ok()
}

fn chronicle_permissions(
    ctx: &hms_access::RequestContext,
    facility_id: Uuid,
    decision: &ClinicalPatientAccessDecision,
) -> PatientChronicleActionAvailability {
    let full_visibility =
        ctx.has_patient_visibility(hms_domain::auth::PatientDataVisibility::FullClinical);
    let can_write_clinical = full_visibility
        && !decision.read_only
        && hms_access::require_clinical_write_access(ctx, facility_id).is_ok();
    let can_record_vitals = full_visibility
        && !decision.read_only
        && hms_access::require_patient_workflow_access(
            ctx,
            facility_id,
            PermissionCode::NursingTaskManage,
        )
        .is_ok()
        && hms_access::require_offsite_write_allowed(ctx).is_ok();

    PatientChronicleActionAvailability {
        can_view_chronicle: true,
        can_view_full_clinical: chronicle_full_clinical(ctx, facility_id),
        can_add_note: can_write_clinical,
        can_record_vitals,
        can_prescribe: can_write_clinical,
        can_order_labs: !decision.read_only
            && hms_access::require_lab_access(
                ctx,
                facility_id,
                PermissionCode::LaboratoryOrderManage,
            )
            .is_ok(),
        can_manage_admission: !decision.read_only
            && hms_access::require_patient_workflow_access(
                ctx,
                facility_id,
                PermissionCode::AdmissionManage,
            )
            .is_ok(),
        can_request_break_glass: ctx.has_permission(PermissionCode::PatientBreakGlassInvoke),
        read_only: decision.read_only,
    }
}

fn validate_update_payload(payload: &UpdatePatientRequest) -> Result<(), ApiError> {
    if payload.first_name.is_none()
        && payload.last_name.is_none()
        && payload.date_of_birth.is_none()
        && payload.sex.is_none()
        && payload.status.is_none()
        && payload.record_status.is_none()
        && payload.vital_status.is_none()
        && payload.superseded_by_patient_id.is_none()
        && payload.status_reason_code.is_none()
        && payload.status_reason_note.is_none()
    {
        return Err(ApiError::bad_request(
            "invalid_patient_update",
            "At least one patient field must be supplied.",
        ));
    }

    Ok(())
}

async fn validate_superseded_patient_update(
    state: &AppState,
    ctx: &hms_access::RequestContext,
    existing: &PatientRecord,
    payload: &UpdatePatientRequest,
) -> Result<(), ApiError> {
    let setting_superseded = matches!(payload.record_status, Some(PatientRecordStatus::Superseded));
    let transitioning_to_superseded =
        setting_superseded && existing.record_status != PatientRecordStatus::Superseded;

    if transitioning_to_superseded && payload.superseded_by_patient_id.is_none() {
        return Err(ApiError::bad_request(
            "invalid_superseded_patient",
            "Merged patient records require a canonical patient record.",
        ));
    }

    if payload.superseded_by_patient_id.is_some() && !setting_superseded {
        return Err(ApiError::bad_request(
            "invalid_superseded_patient",
            "Canonical patient records can only be set when marking a record as merged.",
        ));
    }

    let Some(canonical_id) = payload.superseded_by_patient_id else {
        return Ok(());
    };
    if canonical_id == existing.id {
        return Err(ApiError::bad_request(
            "invalid_superseded_patient",
            "A patient record cannot be merged into itself.",
        ));
    }

    let canonical = load_patient_for_access(
        state,
        ctx,
        canonical_id,
        "You do not have access to the canonical patient record.",
    )
    .await?;
    if canonical.facility_id != existing.facility_id {
        return Err(ApiError::forbidden(
            "patient_access_denied",
            "Canonical patient record must belong to this facility.",
        ));
    }
    if canonical.record_status != PatientRecordStatus::Registered {
        return Err(invalid_canonical_patient());
    }

    Ok(())
}

fn invalid_canonical_patient() -> ApiError {
    ApiError::conflict(
        "invalid_canonical_patient",
        "Canonical patient record must be a registered patient record.",
    )
}

fn normalize_name(value: String, field: &'static str) -> Result<String, ApiError> {
    let value = value.trim();
    if value.is_empty() {
        let mut error = ApiError::bad_request("invalid_patient", "Patient request is invalid.");
        error.details = json!({ field: ["This field is required."] });
        return Err(error);
    }
    Ok(value.to_owned())
}

fn normalize_break_glass_reason(value: Option<String>) -> Result<Option<String>, ApiError> {
    let Some(value) = value else {
        return Ok(None);
    };
    let value = value.trim();
    if value.is_empty() {
        return Ok(None);
    }
    if value.chars().count() > MAX_BREAK_GLASS_REASON_LEN {
        return Err(ApiError::bad_request(
            "invalid_break_glass_reason",
            "Break-glass reason is too long.",
        ));
    }
    Ok(Some(value.to_owned()))
}

fn break_glass_denied(reason: BreakGlassGrantDenialReason) -> ApiError {
    match reason {
        BreakGlassGrantDenialReason::MissingDedicatedPermission => ApiError::forbidden(
            "permission_denied",
            "Dedicated break-glass permission is required.",
        ),
        BreakGlassGrantDenialReason::ReauthRequired => ApiError::forbidden(
            "reauth_required",
            "Fresh reauthentication is required for break-glass access.",
        ),
        BreakGlassGrantDenialReason::PatientNotActive => ApiError::conflict(
            "break_glass_patient_not_active",
            "Break-glass access is only available for registered, non-deceased patient records.",
        ),
        BreakGlassGrantDenialReason::ActiveGrantAlreadyExists => ApiError::conflict(
            "break_glass_grant_exists",
            "An active break-glass grant already exists for this patient.",
        ),
        BreakGlassGrantDenialReason::TooManyActiveGrants => ApiError::conflict(
            "break_glass_grant_limit",
            "Too many active break-glass grants are already open.",
        ),
    }
}
