#[path = "../support/mod.rs"]
mod support;

mod admin_access_contract;
mod admin_authority_contract;
mod admin_contract;
mod admin_factor_lifetime_contract;
mod admin_identity_scope_contract;
mod admin_network_publication_contract;
mod admin_reference_scope_contract;
mod admin_write_outcome_contract;
#[cfg(feature = "mfa")]
mod auth_assurance_lifecycle_contract;
mod auth_clock_contract;
mod auth_factor_contract;
mod auth_factor_lifetime_contract;
mod auth_fixture_contract;
mod auth_mutation_order_contract;
mod auth_network_probe_contract;
mod break_glass_contract;
mod controlled_factor_context_contract;
mod edge_lan_contract;
mod facility_session_booking_contract;
mod network_policy_contract;
mod network_policy_expiry_contract;
mod network_policy_version_contract;
mod network_publication_contract;
mod ops_factor_lifetime_contract;
#[cfg(not(feature = "mfa"))]
mod password_only_contract;
mod password_reset_delivery_contract;
mod preview_lock_order_contract;
mod privileged_clinical_lock_contract;
mod roster_contract;
#[cfg(feature = "mfa")]
mod webauthn_crypto_contract;
