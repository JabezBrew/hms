-- Facility category metadata groups service records without changing prices or billing evidence.
CREATE TABLE billing_service_categories (
    id uuid PRIMARY KEY,
    facility_id uuid NOT NULL REFERENCES facilities(id) ON DELETE RESTRICT,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    description text CHECK (length(description) BETWEEN 1 AND 1000),
    active boolean NOT NULL,
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (facility_id, id)
);
CREATE INDEX billing_service_categories_page_idx
    ON billing_service_categories (facility_id, created_at DESC, id DESC);
CREATE INDEX billing_service_categories_active_page_idx
    ON billing_service_categories (facility_id, active, created_at DESC, id DESC);

ALTER TABLE service_catalog
    ADD COLUMN category_id uuid,
    ADD COLUMN description text CHECK (length(description) BETWEEN 1 AND 1000),
    ADD COLUMN catalog_version integer NOT NULL DEFAULT 1 CHECK (catalog_version > 0),
    ADD COLUMN catalog_updated_at timestamptz,
    ADD CONSTRAINT billing_service_catalog_category_scope FOREIGN KEY (facility_id, category_id)
        REFERENCES billing_service_categories(facility_id, id) ON DELETE RESTRICT;
CREATE INDEX billing_service_catalog_category_members_idx
    ON service_catalog (facility_id, category_id, active) WHERE category_id IS NOT NULL;

CREATE TABLE billing_catalog_changes (
    facility_id uuid NOT NULL,
    actor_user_id uuid NOT NULL,
    client_request_id uuid NOT NULL CHECK (client_request_id <> '00000000-0000-0000-0000-000000000000'),
    result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
    PRIMARY KEY (facility_id, actor_user_id, client_request_id),
    FOREIGN KEY (facility_id, actor_user_id) REFERENCES users(facility_id, id) ON DELETE RESTRICT
);

CREATE FUNCTION billing_catalog_changes_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'billing_catalog_changes_immutable' USING ERRCODE = '23514';
END
$$;
CREATE TRIGGER billing_catalog_changes_immutable
    BEFORE UPDATE OR DELETE ON billing_catalog_changes
    FOR EACH ROW EXECUTE FUNCTION billing_catalog_changes_immutable();
CREATE TRIGGER billing_catalog_changes_no_truncate
    BEFORE TRUNCATE ON billing_catalog_changes
    FOR EACH STATEMENT EXECUTE FUNCTION billing_catalog_changes_immutable();

CREATE FUNCTION protect_billing_service_category() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'UPDATE' THEN
        RAISE EXCEPTION 'billing_service_category_identity' USING ERRCODE = '23514';
    END IF;
    IF (OLD.id, OLD.facility_id, OLD.created_at) IS DISTINCT FROM (NEW.id, NEW.facility_id, NEW.created_at) THEN
        RAISE EXCEPTION 'billing_service_category_identity' USING ERRCODE = '23514';
    END IF;
    IF OLD.active AND NOT NEW.active AND EXISTS (
        SELECT 1 FROM public.service_catalog AS service
        WHERE service.facility_id=OLD.facility_id AND service.category_id=OLD.id AND service.active
    ) THEN
        RAISE EXCEPTION 'billing_service_category_in_use'
            USING ERRCODE = '23514', CONSTRAINT = 'billing_service_category_in_use';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER protect_billing_service_category
    BEFORE UPDATE OR DELETE ON billing_service_categories
    FOR EACH ROW EXECUTE FUNCTION protect_billing_service_category();
CREATE TRIGGER protect_billing_service_category_truncate
    BEFORE TRUNCATE ON billing_service_categories
    FOR EACH STATEMENT EXECUTE FUNCTION protect_billing_service_category();

CREATE FUNCTION retain_billing_service_category() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.category_id IS NULL THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' AND (NEW.facility_id, NEW.category_id) = (OLD.facility_id, OLD.category_id)
        AND (OLD.active OR NOT NEW.active) THEN
        RETURN NEW;
    END IF;
    PERFORM 1 FROM public.billing_service_categories AS category
        WHERE category.facility_id=NEW.facility_id AND category.id=NEW.category_id AND category.active
        FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'billing_service_category_unavailable'
            USING ERRCODE = '23514', CONSTRAINT = 'billing_service_category_unavailable';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER retain_billing_service_category
    BEFORE INSERT OR UPDATE OF facility_id, category_id, active ON service_catalog
    FOR EACH ROW EXECUTE FUNCTION retain_billing_service_category();
