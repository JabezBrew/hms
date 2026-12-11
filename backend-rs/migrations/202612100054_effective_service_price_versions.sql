CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE service_prices
    ADD COLUMN effective_from date,
    ADD COLUMN effective_until date,
    ADD COLUMN baseline_price_id uuid REFERENCES service_prices(id) ON DELETE RESTRICT,
    ADD COLUMN published_by_user_id uuid,
    ADD COLUMN client_request_id uuid,
    ADD COLUMN review_reason text,
    ADD CONSTRAINT service_price_version_author_fk FOREIGN KEY (facility_id, published_by_user_id)
        REFERENCES users(facility_id, id) ON DELETE RESTRICT,
    ADD CONSTRAINT service_price_version_shape CHECK (
        (effective_from IS NULL AND effective_until IS NULL AND baseline_price_id IS NULL
            AND published_by_user_id IS NULL AND client_request_id IS NULL AND review_reason IS NULL)
        OR (effective_from IS NOT NULL AND effective_until IS NOT NULL AND baseline_price_id IS NOT NULL
            AND published_by_user_id IS NOT NULL AND client_request_id IS NOT NULL AND review_reason IS NOT NULL
            AND effective_until > effective_from AND effective_until - effective_from <= 366
            AND amount_minor BETWEEN 0 AND 99999999999 AND active
            AND octet_length(review_reason) BETWEEN 1 AND 500)
    );

ALTER TABLE service_prices DROP CONSTRAINT service_prices_facility_id_service_id_currency_key;
CREATE UNIQUE INDEX service_prices_baseline_key ON service_prices(facility_id, service_id, currency)
    WHERE effective_from IS NULL;
CREATE UNIQUE INDEX service_prices_original_actor_request_key
    ON service_prices(facility_id, published_by_user_id, client_request_id) WHERE effective_from IS NOT NULL;
CREATE INDEX service_prices_version_history_idx
    ON service_prices(facility_id, service_id, created_at DESC, id DESC) WHERE effective_from IS NOT NULL;
ALTER TABLE service_prices ADD CONSTRAINT service_prices_nonoverlapping_versions
    EXCLUDE USING gist (facility_id WITH =, service_id WITH =, currency WITH =,
        daterange(effective_from, effective_until, '[)') WITH &&) WHERE (effective_from IS NOT NULL);

CREATE FUNCTION protect_service_price_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'TRUNCATE' THEN
        RAISE EXCEPTION 'published service prices are immutable' USING ERRCODE = '23514';
    END IF;
    IF TG_OP <> 'INSERT' THEN
        IF OLD.effective_from IS NOT NULL THEN
            RAISE EXCEPTION 'published service prices are immutable' USING ERRCODE = '23514';
        END IF;
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        IF NEW.effective_from IS NOT NULL THEN
            RAISE EXCEPTION 'publish a new service price row' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW.effective_from IS NOT NULL THEN
        PERFORM 1 FROM public.service_catalog AS catalog
        JOIN public.service_prices AS baseline ON baseline.facility_id = catalog.facility_id
            AND baseline.service_id = catalog.id
        WHERE catalog.facility_id = NEW.facility_id AND catalog.id = NEW.service_id AND catalog.active
            AND baseline.id = NEW.baseline_price_id AND baseline.effective_from IS NULL
            AND baseline.currency = NEW.currency AND baseline.active
        FOR SHARE OF catalog, baseline;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'service price version requires an active same-scope baseline' USING ERRCODE = '23514';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER service_price_version_guard BEFORE INSERT OR UPDATE OR DELETE ON service_prices
    FOR EACH ROW EXECUTE FUNCTION protect_service_price_version();
CREATE TRIGGER service_price_version_truncate_guard BEFORE TRUNCATE ON service_prices
    FOR EACH STATEMENT EXECUTE FUNCTION protect_service_price_version();

CREATE FUNCTION confirm_service_price_start_day() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.effective_from < (clock_timestamp() AT TIME ZONE 'UTC')::date THEN
        RAISE EXCEPTION 'service price start date elapsed at publication'
            USING ERRCODE = '23514', CONSTRAINT = 'service_price_version_publication_day';
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER service_price_version_publication_day AFTER INSERT ON service_prices
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.effective_from IS NOT NULL)
    EXECUTE FUNCTION confirm_service_price_start_day();

CREATE FUNCTION effective_service_prices(target_facility uuid, target_service uuid, effective_day date,
    target_currency text DEFAULT NULL) RETURNS SETOF public.service_prices LANGUAGE sql STABLE AS $$
    SELECT DISTINCT ON (price.currency) price.*
    FROM public.service_prices AS price
    WHERE price.facility_id = target_facility AND price.service_id = target_service AND price.active
        AND (target_currency IS NULL OR price.currency = target_currency)
        AND (price.effective_from IS NULL OR (price.effective_from <= effective_day AND effective_day < price.effective_until))
    ORDER BY price.currency, price.effective_from DESC NULLS LAST, price.created_at DESC, price.id DESC
$$;
