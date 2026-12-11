ALTER TABLE inventory_standing_order_templates
    ADD COLUMN automatic_retry_at timestamptz;

CREATE INDEX standing_stock_scheduler_due_idx
    ON inventory_standing_order_templates (
        (GREATEST(next_run_on::timestamp AT TIME ZONE 'UTC',
                  COALESCE(automatic_retry_at, '-infinity'::timestamptz))), id
    ) WHERE status = 'active';

-- A new reviewed version or due date starts its own scheduling window. The
-- trigger also covers existing writers during an additive rollout.
CREATE FUNCTION reset_standing_stock_scheduler_retry() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (NEW.version, NEW.next_run_on, NEW.status)
        IS DISTINCT FROM (OLD.version, OLD.next_run_on, OLD.status) THEN
        NEW.automatic_retry_at := NULL;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER standing_stock_scheduler_retry_reset
    BEFORE UPDATE OF version, next_run_on, status ON inventory_standing_order_templates
    FOR EACH ROW EXECUTE FUNCTION reset_standing_stock_scheduler_retry();

CREATE UNIQUE INDEX jobs_standing_stock_snapshot_idx
    ON jobs ((payload ->> 'facility_id'), (payload ->> 'template_id'),
             (payload ->> 'version'), (payload ->> 'scheduled_for'))
    WHERE kind = 'standing_stock_requisition';

CREATE INDEX jobs_standing_stock_lease_idx
    ON jobs (available_at, created_at, id)
    WHERE kind = 'standing_stock_requisition' AND status IN ('queued', 'running');
