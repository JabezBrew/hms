-- Only order producers with explicit selection input can record a snapshot.
-- NULL preserves the unknown history of earlier and imported orders.
ALTER TABLE lab_orders ADD COLUMN selected_panels jsonb;

CREATE FUNCTION laboratory_order_selected_panels_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    selection uuid[];
    snapshot jsonb;
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.selected_panels IS NOT NULL THEN
            RAISE EXCEPTION 'laboratory_order_selected_panels_immutable';
        END IF;
        RETURN OLD;
    END IF;
    IF TG_OP = 'UPDATE' THEN
        IF NEW.selected_panels IS DISTINCT FROM OLD.selected_panels
            OR (OLD.selected_panels IS NOT NULL AND
                ROW(NEW.id, NEW.facility_id, NEW.patient_id) IS DISTINCT FROM
                ROW(OLD.id, OLD.facility_id, OLD.patient_id)) THEN
            RAISE EXCEPTION 'laboratory_order_selected_panels_immutable';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW.selected_panels IS NULL THEN
        RETURN NEW;
    END IF;
    -- On INSERT, the field accepts only the selected IDs. The persisted
    -- panel definitions and member sets are derived under the catalogue gates.
    IF jsonb_typeof(NEW.selected_panels) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'laboratory_catalog_invalid';
    END IF;
    IF jsonb_array_length(NEW.selected_panels) > 100 OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(NEW.selected_panels) AS element(id)
        WHERE jsonb_typeof(element.id) IS DISTINCT FROM 'string'
    ) THEN
        RAISE EXCEPTION 'laboratory_catalog_invalid';
    END IF;
    SELECT ARRAY(SELECT DISTINCT id::uuid
        FROM jsonb_array_elements_text(NEW.selected_panels) AS element(id)
        ORDER BY id::uuid)
    INTO selection;
    IF cardinality(selection) = 0 THEN
        NEW.selected_panels := '{"test_ids":[],"panels":[]}'::jsonb;
        RETURN NEW;
    END IF;

    PERFORM laboratory_catalog_panel_gates(selection, true);
    WITH retained AS MATERIALIZED (
        SELECT id, code, name, version, membership_generation
        FROM lab_panels
        WHERE facility_id = NEW.facility_id AND id = ANY(selection) AND is_active
        ORDER BY id FOR SHARE NOWAIT
    ), members AS MATERIALIZED (
        SELECT panel.id AS panel_id, member.test_id
        FROM retained panel
        CROSS JOIN LATERAL (
            SELECT test_id FROM lab_panel_tests
            WHERE panel_id = panel.id ORDER BY test_id LIMIT 501
        ) member
    ), tests AS MATERIALIZED (
        SELECT DISTINCT test_id FROM members ORDER BY test_id LIMIT 501
    ), valid AS MATERIALIZED (
        SELECT (SELECT count(*) FROM retained) = cardinality(selection)
            AND (SELECT count(*) FROM tests) BETWEEN 1 AND 500
            AND NOT EXISTS (
                SELECT 1 FROM retained panel LEFT JOIN members m ON m.panel_id = panel.id
                GROUP BY panel.id HAVING count(m.test_id) NOT BETWEEN 1 AND 500
            ) AS complete
    ), membership_bits AS (
        -- All panels share the same ordered test dictionary. The bit at
        -- position n is set exactly when test_ids[n] came from that panel.
        SELECT panel.id,
            string_agg(CASE WHEN m.test_id IS NULL THEN '0' ELSE '1' END, ''
                       ORDER BY t.test_id) AS bits
        FROM valid CROSS JOIN retained panel CROSS JOIN tests t
        LEFT JOIN members m ON m.panel_id = panel.id AND m.test_id = t.test_id
        WHERE valid.complete
        GROUP BY panel.id
    )
    SELECT jsonb_build_object(
        'test_ids', ARRAY(SELECT test_id FROM tests ORDER BY test_id),
        'panels', jsonb_agg(jsonb_build_object(
            'id', panel.id, 'code', panel.code, 'name', panel.name,
            'catalog_version', panel.version::text,
            'membership_generation', panel.membership_generation::text,
            'member_bits', membership.bits
        ) ORDER BY panel.id)
    )
    INTO snapshot
    FROM retained panel JOIN membership_bits membership ON panel.id = membership.id;
    IF snapshot->'panels' = 'null'::jsonb THEN
        RAISE EXCEPTION 'laboratory_order_source_unavailable';
    END IF;
    NEW.selected_panels := snapshot;
    RETURN NEW;
END $$;

CREATE TRIGGER laboratory_order_selected_panels_guard
    BEFORE INSERT OR UPDATE OF selected_panels, id, facility_id, patient_id OR DELETE ON lab_orders
    FOR EACH ROW EXECUTE FUNCTION laboratory_order_selected_panels_guard();

CREATE FUNCTION laboratory_order_selected_panels_require_bindings()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements_text(NEW.selected_panels->'test_ids') AS selected(id)
        WHERE NOT EXISTS (
            SELECT 1 FROM lab_order_tests binding
            WHERE binding.order_id = NEW.id AND binding.test_id = selected.id::uuid
        )
    ) THEN
        RAISE EXCEPTION 'laboratory_order_source_unavailable';
    END IF;
    RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER laboratory_order_selected_panels_require_bindings
    AFTER INSERT ON lab_orders DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    EXECUTE FUNCTION laboratory_order_selected_panels_require_bindings();
