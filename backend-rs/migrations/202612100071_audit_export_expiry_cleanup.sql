-- Find expired audit payloads by age across all facilities and actors.
CREATE INDEX audit_export_results_expiry_idx
    ON audit_export_results (expires_at, facility_id, actor_user_id, request_id);
