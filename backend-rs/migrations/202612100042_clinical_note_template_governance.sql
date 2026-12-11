ALTER TABLE clinical_note_templates
    ADD COLUMN visibility text NOT NULL DEFAULT 'facility_shared',
    ADD CONSTRAINT clinical_note_template_visibility_check CHECK (
        visibility = 'facility_shared' OR (visibility = 'private' AND owner_user_id IS NOT NULL)
    );

-- A public source can be copied into a new private identity. Changing an
-- existing root's visibility would change access to its entire revision history.
CREATE FUNCTION clinical_note_template_visibility_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.visibility IS DISTINCT FROM OLD.visibility THEN
        RAISE EXCEPTION 'clinical_note_template_visibility_immutable';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER clinical_note_template_visibility_immutable
    BEFORE UPDATE OF visibility ON clinical_note_templates
    FOR EACH ROW EXECUTE FUNCTION clinical_note_template_visibility_immutable();

CREATE TABLE clinical_note_template_proposals (
    id uuid PRIMARY KEY,
    facility_id uuid NOT NULL,
    template_id uuid NOT NULL,
    base_revision_id uuid NOT NULL,
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
    note_type text NOT NULL CHECK (note_type IN ('doctor_note','nursing_note','allied_health_note')),
    body_template text NOT NULL CHECK (length(body_template) BETWEEN 1 AND 20000),
    is_active boolean NOT NULL,
    change_summary text NOT NULL CHECK (length(change_summary) <= 500),
    created_by_user_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    submitted_by_user_id uuid,
    submitted_at timestamptz,
    resolved_by_user_id uuid,
    resolved_at timestamptz,
    resolution text,
    published_revision_id uuid,
    FOREIGN KEY (facility_id, template_id) REFERENCES clinical_note_templates(facility_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, base_revision_id) REFERENCES clinical_note_template_revisions(facility_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, published_revision_id) REFERENCES clinical_note_template_revisions(facility_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, created_by_user_id) REFERENCES users(facility_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, submitted_by_user_id) REFERENCES users(facility_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (facility_id, resolved_by_user_id) REFERENCES users(facility_id, id) ON DELETE RESTRICT,
    CHECK ((submitted_by_user_id IS NULL) = (submitted_at IS NULL)),
    CHECK ((resolved_by_user_id IS NULL) = (resolved_at IS NULL)),
    CHECK ((resolution IS NULL) = (resolved_at IS NULL)),
    CHECK (resolution IS NULL OR resolution IN ('withdrawn','published')),
    CHECK ((resolution IS NOT DISTINCT FROM 'published') = (published_revision_id IS NOT NULL)),
    CHECK (published_revision_id IS NULL OR submitted_at IS NOT NULL)
);
CREATE UNIQUE INDEX clinical_note_template_open_proposal_idx
    ON clinical_note_template_proposals(facility_id, template_id) WHERE resolved_at IS NULL;

CREATE FUNCTION clinical_note_template_proposal_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'clinical_note_template_proposal_immutable';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW.submitted_at IS NOT NULL OR NEW.resolved_at IS NOT NULL OR NOT EXISTS (
            SELECT 1 FROM clinical_note_templates t
            WHERE t.facility_id = NEW.facility_id AND t.id = NEW.template_id
              AND t.current_revision_id = NEW.base_revision_id
        ) THEN
            RAISE EXCEPTION 'clinical_note_template_proposal_invalid_source';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD.resolved_at IS NOT NULL OR
       (NEW.id, NEW.facility_id, NEW.template_id, NEW.base_revision_id, NEW.title, NEW.note_type,
        NEW.body_template, NEW.is_active, NEW.change_summary, NEW.created_by_user_id, NEW.created_at)
       IS DISTINCT FROM
       (OLD.id, OLD.facility_id, OLD.template_id, OLD.base_revision_id, OLD.title, OLD.note_type,
        OLD.body_template, OLD.is_active, OLD.change_summary, OLD.created_by_user_id, OLD.created_at) THEN
        RAISE EXCEPTION 'clinical_note_template_proposal_immutable';
    END IF;
    IF NEW.resolved_at IS NULL THEN
        IF OLD.submitted_at IS NOT NULL OR NEW.submitted_at IS NULL THEN
            RAISE EXCEPTION 'clinical_note_template_proposal_invalid_transition';
        END IF;
    ELSIF (NEW.submitted_by_user_id, NEW.submitted_at) IS DISTINCT FROM
          (OLD.submitted_by_user_id, OLD.submitted_at) THEN
        RAISE EXCEPTION 'clinical_note_template_proposal_invalid_transition';
    ELSIF NEW.resolution = 'published' AND NOT EXISTS (
        SELECT 1 FROM clinical_note_template_revisions r
        JOIN clinical_note_templates t ON t.facility_id = r.facility_id AND t.id = r.template_id
        JOIN clinical_note_template_revisions base ON base.facility_id = r.facility_id AND base.template_id = t.id
        WHERE r.facility_id = NEW.facility_id AND r.template_id = NEW.template_id
          AND r.id = NEW.published_revision_id AND t.current_revision_id = r.id
          AND base.id = NEW.base_revision_id AND r.version = base.version + 1
          AND (r.title, r.note_type, r.body_template, r.is_active, r.change_summary, r.created_by_user_id)
              IS NOT DISTINCT FROM
              (NEW.title, NEW.note_type, NEW.body_template, NEW.is_active, NEW.change_summary, NEW.resolved_by_user_id)
    ) THEN
        RAISE EXCEPTION 'clinical_note_template_proposal_invalid_publication';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER clinical_note_template_proposal_transition
    BEFORE INSERT OR UPDATE OR DELETE ON clinical_note_template_proposals
    FOR EACH ROW EXECUTE FUNCTION clinical_note_template_proposal_transition();
CREATE TRIGGER clinical_note_template_proposal_no_truncate
    BEFORE TRUNCATE ON clinical_note_template_proposals
    FOR EACH STATEMENT EXECUTE FUNCTION clinical_note_evidence_immutable();

ALTER TABLE clinical_note_template_commands
    DROP CONSTRAINT clinical_note_template_commands_command_kind_check,
    ADD CONSTRAINT clinical_note_template_commands_command_kind_check CHECK (
        command_kind IN ('record','change','propose','submit','publish','withdraw')
    );
